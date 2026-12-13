"use strict";

(function (root) {
    const shared = root.TizenCameraTransportShared || (typeof require === "function" ? require("./transportShared.js") : null);
    const { TransportError } = shared;
    const app = (root.TizenCameraV380 = root.TizenCameraV380 || {});

    const scriptUrl = (function () {
        if (typeof document !== "undefined" && document.currentScript && document.currentScript.src) {
            return document.currentScript.src;
        }
        return typeof self !== "undefined" && self.location ? self.location.href : "";
    })();

    function aborted(operation) {
        return new TransportError("aborted", "Operation aborted.", { operation });
    }

    const documentUrl = (function () {
        if (typeof document !== "undefined" && document.baseURI) {
            return document.baseURI;
        }
        return typeof self !== "undefined" && self.location ? self.location.href : "";
    })();

    function resolveUrl(relative, base) {
        return base ? new URL(relative, base).href : relative;
    }

    function copyBytes(data) {
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data.slice(0));
        }
        if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
        }
        return data;
    }

    function workerFailure(message, operation) {
        return new TransportError("worker-failed", message, { operation });
    }

    function workerTimeout(message, operation) {
        return new TransportError("worker-timeout", message, { operation });
    }

    class Endpoint {
        constructor(port, ownedWorker, info, timing) {
            this.port = port;
            this.ownedWorker = ownedWorker;
            this.info = info;
            this.timing = timing;
            this.pending = new Map();
            this.nextId = 1;
            this.state = "open";
            this.failure = null;
            this.port.onmessage = (event) => this.dispatch(event.data);
            this.port.onerror = () => this.invalidate(workerFailure("Transport worker failed.", "worker"));
            this.port.onmessageerror = () => this.invalidate(workerFailure("Transport worker sent an unreadable message.", "worker"));
            if (typeof this.port.start === "function") {
                this.port.start();
            }
        }

        get usable() {
            return this.state === "open";
        }

        dispatch(message) {
            if (!message || message.kind !== "response") {
                return;
            }
            const entry = this.pending.get(message.id);
            if (!entry) {
                return;
            }
            this.pending.delete(message.id);
            entry.cleanup();
            if (message.ok) {
                entry.resolve(message.result);
            } else {
                entry.reject(shared.deserializeError(message.error));
            }
        }

        failAll(error) {
            const entries = Array.from(this.pending.values());
            this.pending.clear();
            for (const entry of entries) {
                entry.cleanup();
                entry.reject(new TransportError(error.code, error.message, { errno: error.errno, operation: entry.operation }));
            }
        }

        invalidate(error) {
            if (this.state !== "open") {
                return;
            }
            this.state = "failed";
            this.failure = error;
            this.failAll(error);
            this.shutdown();
        }

        shutdown() {
            let timer = null;
            const finish = () => {
                if (timer === null) {
                    return;
                }
                clearTimeout(timer);
                timer = null;
                this.release();
            };
            this.completeTeardown = finish;
            timer = setTimeout(finish, this.timing.teardownMs);
            this.port.onmessage = (event) => {
                if (event.data && event.data.kind === "closed") {
                    finish();
                }
            };
            this.port.onerror = finish;
            this.port.onmessageerror = finish;
            try {
                this.port.postMessage({ kind: "close" });
            } catch (error) {
                finish();
            }
        }

        release() {
            this.port.onmessage = null;
            this.port.onerror = null;
            this.port.onmessageerror = null;
            if (this.ownedWorker) {
                this.port.terminate();
            } else if (typeof this.port.close === "function") {
                this.port.close();
            }
        }

        retire() {
            if (this.state === "failed" && this.completeTeardown) {
                this.completeTeardown();
            }
            if (this.state !== "open") {
                return;
            }
            this.state = "disposed";
            this.failAll(new TransportError("closed", "Transport is disposed.", { operation: "dispose" }));
            this.release();
        }

        inactiveError(operation) {
            if (this.state === "failed") {
                return new TransportError(this.failure.code, this.failure.message, { operation });
            }
            return new TransportError("closed", "Transport is disposed.", { operation });
        }

        request(operation, args, signal, deadlineMs) {
            if (this.state !== "open") {
                return Promise.reject(this.inactiveError(operation));
            }
            if (signal && signal.aborted) {
                return Promise.reject(aborted(operation));
            }
            return new Promise((resolve, reject) => {
                const id = this.nextId;
                this.nextId += 1;
                let onAbort = null;
                const entry = {
                    operation,
                    resolve,
                    reject,
                    deadlineTimer: null,
                    cancelTimer: null,
                    cleanup: () => {
                        clearTimeout(entry.deadlineTimer);
                        clearTimeout(entry.cancelTimer);
                        if (signal && onAbort) {
                            signal.removeEventListener("abort", onAbort);
                        }
                    }
                };
                if (typeof deadlineMs === "number") {
                    entry.deadlineTimer = setTimeout(
                        () => this.invalidate(workerTimeout("Transport worker did not answer in time.", operation)),
                        deadlineMs
                    );
                }
                if (signal) {
                    onAbort = () => {
                        if (this.pending.get(id) !== entry) {
                            return;
                        }
                        try {
                            this.port.postMessage({ kind: "cancel", id });
                        } catch (error) {
                            void error;
                        }
                        entry.cancelTimer = setTimeout(() => {
                            if (this.pending.get(id) !== entry) {
                                return;
                            }
                            this.pending.delete(id);
                            entry.cleanup();
                            reject(aborted(operation));
                            this.invalidate(workerTimeout("Transport worker did not acknowledge cancellation.", operation));
                        }, this.timing.cancelGraceMs);
                    };
                    signal.addEventListener("abort", onAbort, { once: true });
                }
                this.pending.set(id, entry);
                try {
                    this.port.postMessage({ kind: "request", id, op: operation, args });
                } catch (error) {
                    this.invalidate(workerFailure("Transport worker is unreachable.", operation));
                }
            });
        }

        deadlineFor(timeoutMs) {
            return timeoutMs === null || timeoutMs === undefined ? null : timeoutMs + this.timing.requestOverheadMs;
        }
    }

    class TcpConnection {
        constructor(endpoint, details) {
            this.endpoint = endpoint;
            this.id = details.socketId;
            this.remoteAddress = details.remoteAddress;
            this.remotePort = details.remotePort;
            this.closedLocally = false;
        }

        get isClosed() {
            return this.closedLocally || !this.endpoint.usable;
        }

        async read(options) {
            const settings = options || {};
            const validated = shared.validateTcpRead(settings);
            try {
                const result = await this.endpoint.request(
                    "tcpRead",
                    { socketId: this.id, options: { maxBytes: validated.maxBytes, timeoutMs: validated.timeoutMs } },
                    settings.signal,
                    this.endpoint.deadlineFor(validated.timeoutMs)
                );
                return result.data;
            } catch (error) {
                if (error.code !== "timeout" && error.code !== "aborted") {
                    this.closedLocally = true;
                }
                throw error;
            }
        }

        async write(data, options) {
            const settings = options || {};
            const validated = shared.validateTcpWrite(data, settings);
            try {
                await this.endpoint.request(
                    "tcpWrite",
                    { socketId: this.id, data: copyBytes(validated.bytes), options: { timeoutMs: validated.timeoutMs } },
                    settings.signal,
                    this.endpoint.deadlineFor(validated.timeoutMs)
                );
            } catch (error) {
                if (error.code !== "invalid-argument") {
                    this.closedLocally = true;
                }
                throw error;
            }
        }

        async close() {
            if (this.isClosed) {
                return;
            }
            this.closedLocally = true;
            try {
                await this.endpoint.request("tcpClose", { socketId: this.id }, undefined, this.endpoint.timing.controlDeadlineMs);
            } catch (error) {
                if (error.code !== "closed" && error.code !== "worker-failed" && error.code !== "worker-timeout") {
                    throw error;
                }
            }
        }
    }

    class Transport {
        constructor(endpoint) {
            this.endpoint = endpoint;
            this.info = endpoint.info;
        }

        get usable() {
            return this.endpoint.usable;
        }

        async tcpConnect(options) {
            const policy = { allowLoopback: this.info.allowLoopback };
            const settings = options || {};
            const validated = shared.validateTcpConnect(settings, policy);
            const details = await this.endpoint.request(
                "tcpConnect",
                { host: validated.host, port: validated.port, timeoutMs: validated.timeoutMs },
                settings.signal,
                this.endpoint.deadlineFor(validated.timeoutMs)
            );
            const connection = new TcpConnection(this.endpoint, details);
            if (settings.signal && settings.signal.aborted) {
                await connection.close().catch(() => {});
                throw aborted("tcpConnect");
            }
            return connection;
        }

        async udpExchange(options) {
            const policy = { allowLoopback: this.info.allowLoopback };
            const settings = options || {};
            const validated = shared.validateUdpExchange(settings, policy);
            return this.endpoint.request(
                "udpExchange",
                {
                    mode: validated.mode,
                    destinations: settings.destinations.map((entry) => ({ host: entry.host, port: entry.port })),
                    payload: copyBytes(validated.payload),
                    localPort: settings.localPort,
                    timeoutMs: settings.timeoutMs,
                    maxDatagrams: settings.maxDatagrams,
                    idleMs: settings.idleMs,
                    sendCount: settings.sendCount,
                    sendIntervalMs: settings.sendIntervalMs,
                    multicastTtl: settings.multicastTtl
                },
                settings.signal,
                this.endpoint.deadlineFor(validated.timeoutMs)
            );
        }

        stats() {
            return this.endpoint.request("stats", {}, undefined, this.endpoint.timing.controlDeadlineMs);
        }

        createPort() {
            if (!this.endpoint.ownedWorker) {
                throw new TransportError("invalid-argument", "createPort is only available on the transport that owns the worker.", {
                    operation: "createPort"
                });
            }
            if (!this.endpoint.usable) {
                throw this.endpoint.inactiveError("createPort");
            }
            const channel = new MessageChannel();
            this.endpoint.port.postMessage({ kind: "port", port: channel.port1 }, [channel.port1]);
            return channel.port2;
        }

        async dispose() {
            const endpoint = this.endpoint;
            if (!endpoint.usable) {
                return;
            }
            try {
                await endpoint.request("dispose", {}, undefined, endpoint.timing.controlDeadlineMs);
            } catch (error) {
                void error;
            }
            endpoint.retire();
        }
    }

    function handshake(port, ownedWorker, timing) {
        return new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            const settle = (outcome) => {
                if (settled) {
                    return;
                }
                settled = true;
                clearTimeout(timer);
                port.onmessage = null;
                port.onerror = null;
                port.onmessageerror = null;
                outcome();
            };
            timer = setTimeout(
                () => settle(() => reject(workerTimeout("Transport worker did not become ready in time.", "create"))),
                timing.initTimeoutMs
            );
            port.onmessage = (event) => {
                const message = event.data;
                if (!message) {
                    return;
                }
                if (message.kind === "ready") {
                    settle(() => resolve(new Endpoint(port, ownedWorker, message.info, timing)));
                } else if (message.kind === "failed") {
                    settle(() => reject(shared.deserializeError(message.error)));
                }
            };
            port.onerror = () => settle(() => reject(workerFailure("Transport worker could not start.", "create")));
            port.onmessageerror = () => settle(() => reject(workerFailure("Transport worker sent an unreadable message.", "create")));
            if (typeof port.start === "function") {
                port.start();
            }
        });
    }

    async function create(options) {
        const settings = options || {};
        const pollSliceMs = shared.validatePollSlice(settings.pollSliceMs);
        const timing = shared.validateTiming(settings, "create");
        const workerUrl = settings.workerUrl ? resolveUrl(settings.workerUrl, documentUrl) : resolveUrl("transportWorker.js", scriptUrl);
        const nativeUrl = settings.nativeUrl ? resolveUrl(settings.nativeUrl, documentUrl) : resolveUrl("native/tizenCameraSockets.js", workerUrl);
        let worker;
        try {
            worker = new Worker(workerUrl);
        } catch (error) {
            throw new TransportError("worker-failed", "Unable to start the transport worker.", { operation: "create" });
        }
        const ready = handshake(worker, true, timing);
        ready.catch(() => {});
        try {
            worker.postMessage({ kind: "init", nativeUrl, pollSliceMs, allowLoopback: Boolean(settings.allowLoopback) });
            return new Transport(await ready);
        } catch (error) {
            worker.terminate();
            throw error instanceof TransportError ? error : workerFailure("Transport worker could not start.", "create");
        }
    }

    async function attach(port, options) {
        const timing = shared.validateTiming(options, "attach");
        try {
            return new Transport(await handshake(port, false, timing));
        } catch (error) {
            if (typeof port.close === "function") {
                port.close();
            }
            throw error;
        }
    }

    const transport = { create, attach, TransportError, limits: shared.LIMITS };
    app.transport = transport;
    if (typeof module === "object" && module.exports) {
        module.exports = transport;
    }
})(typeof self !== "undefined" ? self : globalThis);
