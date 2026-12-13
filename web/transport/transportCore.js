"use strict";

(function (root) {
    const shared = root.TizenCameraTransportShared || (typeof require === "function" ? require("./transportShared.js") : null);
    const { LIMITS, TransportError } = shared;

    const NATIVE = Object.freeze({
        OK: 0,
        WOULD_BLOCK: -1,
        IN_PROGRESS: -2,
        REFUSED: -3,
        TIMED_OUT: -4,
        UNREACHABLE: -5,
        RESET: -6,
        PERMISSION: -7,
        INVALID: -8,
        NOT_CONNECTED: -9,
        ADDRESS_IN_USE: -10,
        UNSUPPORTED: -11,
        TOO_MANY_OPEN: -12,
        OTHER: -13,
        ABI_VERSION: 2
    });

    const ERROR_CODE_BY_NATIVE = new Map([
        [NATIVE.REFUSED, "connection-refused"],
        [NATIVE.TIMED_OUT, "timeout"],
        [NATIVE.UNREACHABLE, "unreachable"],
        [NATIVE.RESET, "connection-reset"],
        [NATIVE.NOT_CONNECTED, "connection-reset"],
        [NATIVE.PERMISSION, "permission-denied"],
        [NATIVE.INVALID, "invalid-argument"],
        [NATIVE.ADDRESS_IN_USE, "address-in-use"],
        [NATIVE.TOO_MANY_OPEN, "limit-exceeded"]
    ]);

    const REQUEST_OPERATIONS = Object.freeze(["tcpConnect", "tcpRead", "tcpWrite", "tcpClose", "udpExchange", "stats", "dispose"]);

    function defaultNow() {
        return typeof performance !== "undefined" && typeof performance.now === "function" ? performance.now() : Date.now();
    }

    function abortedError(operation) {
        return new TransportError("aborted", "Operation aborted.", { operation });
    }

    function closedError(operation) {
        return new TransportError("closed", "Connection is closed.", { operation });
    }

    function timeoutError(operation) {
        return new TransportError("timeout", "Operation timed out.", { operation });
    }

    function createLane() {
        return { running: false, queue: [] };
    }

    function drainLane(lane) {
        if (lane.running) {
            return;
        }
        const entry = lane.queue.shift();
        if (!entry) {
            return;
        }
        lane.running = true;
        if (entry.signal && entry.onAbort) {
            entry.signal.removeEventListener("abort", entry.onAbort);
        }
        Promise.resolve()
            .then(entry.task)
            .then(entry.resolve, entry.reject)
            .then(() => {
                lane.running = false;
                drainLane(lane);
            });
    }

    function runInLane(lane, signal, operation, task) {
        return new Promise((resolve, reject) => {
            const entry = { task, signal, resolve, reject, onAbort: null };
            if (signal) {
                if (signal.aborted) {
                    reject(abortedError(operation));
                    return;
                }
                entry.onAbort = () => {
                    const index = lane.queue.indexOf(entry);
                    if (index >= 0) {
                        lane.queue.splice(index, 1);
                        reject(abortedError(operation));
                    }
                };
                signal.addEventListener("abort", entry.onAbort, { once: true });
            }
            lane.queue.push(entry);
            drainLane(lane);
        });
    }

    function createTransportCore(dependencies) {
        const native = dependencies.native;
        const now = dependencies.now || defaultNow;
        const delay = dependencies.delay || ((callback, delayMs) => setTimeout(callback, delayMs));
        const pollSliceMs = shared.validatePollSlice(dependencies.pollSliceMs);
        const policy = { allowLoopback: Boolean(dependencies.allowLoopback) };
        const sockets = new Map();
        const sessions = new Set();
        const counters = { probes: 0, pauses: 0 };
        let nextSocketId = 1;
        let openDescriptors = 0;

        function nativeError(code, operation) {
            const errorCode = ERROR_CODE_BY_NATIVE.get(code) || "socket-error";
            return new TransportError(errorCode, "Native socket call failed (" + errorCode + ").", {
                errno: native.lastErrno(),
                operation
            });
        }

        function pause(maxMs, signal, operation, owner) {
            counters.pauses += 1;
            return new Promise((resolve, reject) => {
                if (signal && signal.aborted) {
                    reject(abortedError(operation));
                    return;
                }
                let onAbort = null;
                const finish = (error) => {
                    if (signal && onAbort) {
                        signal.removeEventListener("abort", onAbort);
                    }
                    if (error) {
                        reject(error);
                    } else {
                        resolve();
                    }
                };
                if (signal) {
                    onAbort = () => finish(abortedError(operation));
                    signal.addEventListener("abort", onAbort, { once: true });
                }
                delay(() => finish(null), Math.max(0, Math.min(pollSliceMs, maxMs)));
            }).then(() => {
                if (owner && owner.closed) {
                    throw closedError(operation);
                }
            });
        }

        function remaining(deadline) {
            return deadline === null ? Infinity : deadline - now();
        }

        function ensureWithin(deadline, operation) {
            if (deadline !== null && now() >= deadline) {
                throw timeoutError(operation);
            }
        }

        function openDescriptor(opener, operation) {
            if (openDescriptors >= LIMITS.socketsMax) {
                throw new TransportError("limit-exceeded", "Too many open sockets.", { operation });
            }
            const fd = opener();
            if (fd < 0) {
                throw nativeError(fd, operation);
            }
            openDescriptors += 1;
            return fd;
        }

        function releaseDescriptor(fd) {
            native.close(fd);
            openDescriptors -= 1;
        }

        function destroySocket(socket) {
            if (socket.closed) {
                return;
            }
            socket.closed = true;
            sockets.delete(socket.id);
            socket.session.sockets.delete(socket.id);
            releaseDescriptor(socket.fd);
        }

        async function tcpConnect(session, rawArgs, signal) {
            const target = shared.validateTcpConnect(rawArgs, policy);
            const fd = openDescriptor(() => native.tcpOpen(), "tcpConnect");
            const socket = {
                id: nextSocketId,
                fd,
                session,
                closed: false,
                readLane: createLane(),
                writeLane: createLane()
            };
            nextSocketId += 1;
            sockets.set(socket.id, socket);
            session.sockets.set(socket.id, socket);
            try {
                native.setNoDelay(fd, 1);
                const deadline = now() + target.timeoutMs;
                const started = native.connect(fd, target.hostNumber, target.port);
                if (started !== NATIVE.OK && started !== NATIVE.IN_PROGRESS && started !== NATIVE.WOULD_BLOCK) {
                    throw nativeError(started, "tcpConnect");
                }
                let connected = started === NATIVE.OK;
                while (!connected) {
                    await pause(remaining(deadline), signal, "tcpConnect", socket);
                    const failure = native.socketError(fd);
                    if (failure < 0 && failure !== NATIVE.IN_PROGRESS && failure !== NATIVE.WOULD_BLOCK) {
                        throw nativeError(failure, "tcpConnect");
                    }
                    connected = native.isConnected(fd) === NATIVE.OK;
                    if (!connected) {
                        ensureWithin(deadline, "tcpConnect");
                    }
                }
            } catch (error) {
                destroySocket(socket);
                throw error;
            }
            return { socketId: socket.id, remoteAddress: target.host, remotePort: target.port };
        }

        function findSocket(session, socketId, operation) {
            const socket = session.sockets.get(socketId);
            if (!socket || socket.closed) {
                throw closedError(operation);
            }
            return socket;
        }

        function tcpRead(session, rawArgs, signal) {
            const socket = findSocket(session, rawArgs.socketId, "tcpRead");
            const options = shared.validateTcpRead(rawArgs.options);
            return runInLane(socket.readLane, signal, "tcpRead", async () => {
                const deadline = options.timeoutMs === null ? null : now() + options.timeoutMs;
                for (;;) {
                    if (socket.closed) {
                        throw closedError("tcpRead");
                    }
                    if (signal && signal.aborted) {
                        throw abortedError("tcpRead");
                    }
                    counters.probes += 1;
                    const received = native.receive(socket.fd, options.maxBytes);
                    if (received.code > 0) {
                        return { data: received.data };
                    }
                    if (received.code === 0) {
                        return { data: null };
                    }
                    if (received.code !== NATIVE.WOULD_BLOCK) {
                        destroySocket(socket);
                        throw nativeError(received.code, "tcpRead");
                    }
                    ensureWithin(deadline, "tcpRead");
                    await pause(remaining(deadline), signal, "tcpRead", socket);
                }
            });
        }

        function tcpWrite(session, rawArgs, signal) {
            const socket = findSocket(session, rawArgs.socketId, "tcpWrite");
            const options = shared.validateTcpWrite(rawArgs.data, rawArgs.options);
            return runInLane(socket.writeLane, signal, "tcpWrite", async () => {
                const deadline = options.timeoutMs === null ? null : now() + options.timeoutMs;
                const bytes = options.bytes;
                let offset = 0;
                try {
                    while (offset < bytes.byteLength) {
                        if (socket.closed) {
                            throw closedError("tcpWrite");
                        }
                        if (signal && signal.aborted) {
                            throw abortedError("tcpWrite");
                        }
                        counters.probes += 1;
                        const sent = native.send(socket.fd, bytes, offset);
                        if (sent > 0) {
                            offset += sent;
                        } else if (sent === NATIVE.WOULD_BLOCK || sent === 0) {
                            ensureWithin(deadline, "tcpWrite");
                            await pause(remaining(deadline), signal, "tcpWrite", socket);
                        } else {
                            throw nativeError(sent, "tcpWrite");
                        }
                    }
                } catch (error) {
                    destroySocket(socket);
                    throw error;
                }
                return {};
            });
        }

        function tcpClose(session, rawArgs) {
            const socket = session.sockets.get(rawArgs.socketId);
            if (socket) {
                destroySocket(socket);
            }
            return Promise.resolve({});
        }

        function sendRound(fd, config) {
            let delivered = 0;
            let failure = null;
            for (const destination of config.destinations) {
                const code = native.sendTo(fd, config.payload, destination.hostNumber, destination.port);
                if (code >= 0) {
                    delivered += 1;
                } else {
                    failure = failure || nativeError(code, "udpExchange");
                }
            }
            if (delivered === 0 && failure) {
                throw failure;
            }
        }

        async function udpExchange(session, rawArgs, signal) {
            const config = shared.validateUdpExchange(rawArgs, policy);
            const fd = openDescriptor(() => native.udpOpen(), "udpExchange");
            const owner = { fd, session, closed: false };
            session.transient.add(owner);
            try {
                if (config.localPort !== 0) {
                    const bound = native.bind(fd, 0, config.localPort);
                    if (bound < 0) {
                        throw nativeError(bound, "udpExchange");
                    }
                }
                const configured = config.mode === "broadcast" ? native.setBroadcast(fd, 1) : native.setMulticast(fd, config.multicastTtl, 0);
                if (configured < 0) {
                    throw nativeError(configured, "udpExchange");
                }

                const startedAt = now();
                const endAt = startedAt + config.timeoutMs;
                const datagrams = [];
                let sentCount = 0;
                let nextSendAt = startedAt;
                let lastReceiveAt = null;
                let timedOut = false;

                for (;;) {
                    if (signal && signal.aborted) {
                        throw abortedError("udpExchange");
                    }
                    if (owner.closed) {
                        throw closedError("udpExchange");
                    }
                    const current = now();
                    if (sentCount < config.sendCount && current >= nextSendAt) {
                        sendRound(fd, config);
                        sentCount += 1;
                        nextSendAt = current + config.sendIntervalMs;
                    }

                    while (datagrams.length < config.maxDatagrams) {
                        counters.probes += 1;
                        const received = native.receiveFrom(fd, LIMITS.udpReceiveBytes);
                        if (received.code < 0) {
                            break;
                        }
                        datagrams.push({ data: received.data, address: shared.formatIpv4(received.address), port: received.port });
                        lastReceiveAt = current;
                    }

                    if (datagrams.length >= config.maxDatagrams) {
                        break;
                    }
                    const sendsDone = sentCount >= config.sendCount;
                    const idleAt = config.idleMs !== null && sendsDone && lastReceiveAt !== null ? lastReceiveAt + config.idleMs : null;
                    if (idleAt !== null && current >= idleAt) {
                        break;
                    }
                    if (current >= endAt) {
                        timedOut = true;
                        break;
                    }

                    let wakeAt = endAt;
                    if (!sendsDone) {
                        wakeAt = Math.min(wakeAt, nextSendAt);
                    }
                    if (idleAt !== null) {
                        wakeAt = Math.min(wakeAt, idleAt);
                    }
                    await pause(wakeAt - now(), signal, "udpExchange", owner);
                }

                const portResult = native.localPort(fd);
                return {
                    datagrams,
                    sentCount,
                    localPort: portResult > 0 ? portResult : 0,
                    timedOut,
                    elapsedMs: Math.round(now() - startedAt)
                };
            } finally {
                session.transient.delete(owner);
                if (!owner.closed) {
                    owner.closed = true;
                    releaseDescriptor(fd);
                }
            }
        }

        function stats() {
            return Promise.resolve({ ...counters, openDescriptors });
        }

        const handlers = { tcpConnect, tcpRead, tcpWrite, tcpClose, udpExchange, stats };

        function transferListFor(result) {
            const buffers = [];
            if (result && result.data) {
                buffers.push(result.data.buffer);
            }
            if (result && result.datagrams) {
                for (const datagram of result.datagrams) {
                    buffers.push(datagram.data.buffer);
                }
            }
            return buffers;
        }

        function releaseSessionResources(session) {
            for (const controller of session.pending.values()) {
                controller.abort();
            }
            for (const socket of Array.from(session.sockets.values())) {
                destroySocket(socket);
            }
            for (const owner of Array.from(session.transient)) {
                if (!owner.closed) {
                    owner.closed = true;
                    releaseDescriptor(owner.fd);
                }
            }
        }

        function createSession(post) {
            const session = {
                sockets: new Map(),
                transient: new Set(),
                pending: new Map(),
                disposed: false
            };
            sessions.add(session);

            function disposeSession() {
                if (session.disposed) {
                    return;
                }
                session.disposed = true;
                sessions.delete(session);
                releaseSessionResources(session);
            }

            function respond(id, outcome, operation) {
                if (outcome.error) {
                    post({ kind: "response", id, ok: false, error: shared.serializeError(outcome.error, operation) }, []);
                } else {
                    post({ kind: "response", id, ok: true, result: outcome.result }, transferListFor(outcome.result));
                }
            }

            function handle(message) {
                if (!message || typeof message !== "object") {
                    return;
                }
                if (message.kind === "cancel") {
                    const controller = session.pending.get(message.id);
                    if (controller) {
                        controller.abort();
                    }
                    return;
                }
                if (message.kind === "close") {
                    disposeSession();
                    post({ kind: "closed" }, []);
                    return;
                }
                if (message.kind !== "request") {
                    return;
                }
                const { id, op } = message;
                if (session.disposed) {
                    respond(id, { error: closedError(op) }, op);
                    return;
                }
                if (op === "dispose") {
                    disposeSession();
                    respond(id, { result: {} }, op);
                    return;
                }
                const handler = handlers[op];
                if (!handler || !REQUEST_OPERATIONS.includes(op)) {
                    respond(id, { error: new TransportError("invalid-argument", "Unknown operation.", { operation: String(op) }) }, String(op));
                    return;
                }
                const controller = new AbortController();
                session.pending.set(id, controller);
                Promise.resolve()
                    .then(() => handler(session, message.args || {}, controller.signal))
                    .then(
                        (result) => ({ result }),
                        (error) => ({ error })
                    )
                    .then((outcome) => {
                        session.pending.delete(id);
                        respond(id, outcome, op);
                    });
            }

            return { handle, dispose: disposeSession };
        }

        function shutdown() {
            for (const session of Array.from(sessions)) {
                session.disposed = true;
                releaseSessionResources(session);
            }
            sessions.clear();
        }

        return {
            info: { abi: NATIVE.ABI_VERSION, emscripten: native.sdkVersion(), allowLoopback: policy.allowLoopback, limits: LIMITS },
            createSession,
            shutdown,
            openDescriptorCount: () => openDescriptors
        };
    }

    const core = { NATIVE, createTransportCore };
    root.TizenCameraTransportCore = core;
    if (typeof module === "object" && module.exports) {
        module.exports = core;
    }
})(typeof self !== "undefined" ? self : globalThis);
