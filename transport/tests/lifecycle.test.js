"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { installFakeWorker } = require("./workerHarness.js");

const transportApi = require("../../web/transport/transportClient.js");

const CAMERA = "192.168.1.50";
const WORKER_URL = "file:///app/transport/transportWorker.js";
const FAST = { workerUrl: WORKER_URL, initTimeoutMs: 40, requestOverheadMs: 20, controlDeadlineMs: 40, cancelGraceMs: 30, teardownMs: 20 };

const READY = { kind: "ready", info: { abi: 2, emscripten: "test", allowLoopback: false, limits: {} } };

function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function installScriptedWorkers(script) {
    const created = [];
    globalThis.Worker = class ScriptedWorker {
        constructor() {
            this.index = created.length;
            this.messages = [];
            this.terminated = false;
            this.onmessage = null;
            this.onerror = null;
            this.onmessageerror = null;
            created.push(this);
        }

        postMessage(message) {
            this.messages.push(message);
            script(this, message);
        }

        emit(data) {
            if (this.onmessage) {
                this.onmessage({ data });
            }
        }

        crash() {
            if (this.onerror) {
                this.onerror(new Error("worker crashed"));
            }
        }

        corrupt() {
            if (this.onmessageerror) {
                this.onmessageerror({});
            }
        }

        terminate() {
            this.terminated = true;
        }

        kinds() {
            return this.messages.map((message) => message.kind + (message.op ? ":" + message.op : ""));
        }
    };
    return created;
}

function readyOnInit(extra) {
    return (worker, message) => {
        if (message.kind === "init") {
            queueMicrotask(() => worker.emit(READY));
        } else if (extra) {
            extra(worker, message);
        }
    };
}

function scanOptions(extra) {
    return Object.assign({
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: Uint8Array.from([1]),
        timeoutMs: 30
    }, extra);
}

test("a worker that never answers initialization fails within the init deadline and is terminated", async () => {
    const workers = installScriptedWorkers(() => {});
    const started = Date.now();
    await assert.rejects(transportApi.create(FAST), (error) => error.code === "worker-timeout" && error.operation === "create");
    assert.ok(Date.now() - started < 400);
    assert.equal(workers.length, 1);
    assert.equal(workers[0].terminated, true);
    assert.equal(workers[0].onmessage, null);
});

test("a retry after a silent initialization starts a fresh worker", async () => {
    let answer = false;
    const workers = installScriptedWorkers((worker, message) => {
        if (message.kind === "init" && answer) {
            queueMicrotask(() => worker.emit(READY));
        }
    });
    await assert.rejects(transportApi.create(FAST), (error) => error.code === "worker-timeout");
    answer = true;
    const transport = await transportApi.create(FAST);
    assert.equal(workers.length, 2);
    assert.equal(transport.usable, true);
    assert.equal(workers[0].terminated, true);
    assert.equal(workers[1].terminated, false);
});

test("a late ready after the init deadline is ignored", async () => {
    const workers = installScriptedWorkers(() => {});
    await assert.rejects(transportApi.create(FAST), (error) => error.code === "worker-timeout");
    assert.doesNotThrow(() => workers[0].emit(READY));
});

test("a worker error during initialization rejects creation", async () => {
    installScriptedWorkers((worker, message) => {
        if (message.kind === "init") {
            queueMicrotask(() => worker.crash());
        }
    });
    await assert.rejects(transportApi.create(FAST), (error) => error.code === "worker-failed");
});

test("a message error during initialization rejects creation", async () => {
    installScriptedWorkers((worker, message) => {
        if (message.kind === "init") {
            queueMicrotask(() => worker.corrupt());
        }
    });
    await assert.rejects(transportApi.create(FAST), (error) => error.code === "worker-failed");
});

test("a worker error after ready settles pending requests, invalidates the endpoint and tears the worker down", async () => {
    const workers = installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "request") {
            queueMicrotask(() => worker.crash());
        }
    }));
    const transport = await transportApi.create(FAST);
    const first = transport.udpExchange(scanOptions());
    const second = transport.udpExchange(scanOptions());
    const results = await Promise.allSettled([first, second]);
    for (const result of results) {
        assert.equal(result.status, "rejected");
        assert.equal(result.reason.code, "worker-failed");
    }
    assert.equal(transport.usable, false);
    assert.equal(transport.endpoint.pending.size, 0);
    assert.ok(workers[0].kinds().includes("close"));
    await assert.rejects(transport.udpExchange(scanOptions()), (error) => error.code === "worker-failed");
    await sleep(60);
    assert.equal(workers[0].terminated, true);
});

test("a worker that acknowledges the close message is terminated without waiting for the grace period", async () => {
    const workers = installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "request") {
            queueMicrotask(() => worker.crash());
        } else if (message.kind === "close") {
            queueMicrotask(() => worker.emit({ kind: "closed" }));
        }
    }));
    const transport = await transportApi.create(Object.assign({}, FAST, { teardownMs: 5000 }));
    await assert.rejects(transport.udpExchange(scanOptions()), (error) => error.code === "worker-failed");
    await sleep(20);
    assert.equal(workers[0].terminated, true);
});

test("a message error after ready invalidates the endpoint", async () => {
    const workers = installScriptedWorkers(readyOnInit());
    const transport = await transportApi.create(FAST);
    const pending = transport.udpExchange(scanOptions({ timeoutMs: 5000 }));
    workers[0].corrupt();
    await assert.rejects(pending, (error) => error.code === "worker-failed");
    assert.equal(transport.usable, false);
});

test("a silent request is bounded by its own timeout plus the worker overhead", async () => {
    const workers = installScriptedWorkers(readyOnInit());
    const transport = await transportApi.create(FAST);
    const started = Date.now();
    await assert.rejects(transport.udpExchange(scanOptions({ timeoutMs: 40 })), (error) => error.code === "worker-timeout");
    const elapsed = Date.now() - started;
    assert.ok(elapsed >= 55 && elapsed < 400, "elapsed " + elapsed);
    assert.equal(transport.usable, false);
    assert.equal(transport.endpoint.pending.size, 0);
    await sleep(40);
    assert.equal(workers[0].terminated, true);
});

test("silent connect, write and stats requests are all bounded", async () => {
    installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "request" && message.op === "tcpConnect") {
            queueMicrotask(() => worker.emit({
                kind: "response",
                id: message.id,
                ok: true,
                result: { socketId: 7, remoteAddress: CAMERA, remotePort: 8800 }
            }));
        }
    }));
    const transport = await transportApi.create(FAST);
    const connection = await transport.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 30 });
    await assert.rejects(connection.write(Uint8Array.from([1]), { timeoutMs: 20 }), (error) => error.code === "worker-timeout");
    assert.equal(transport.usable, false);

    installScriptedWorkers(readyOnInit());
    const second = await transportApi.create(FAST);
    await assert.rejects(second.stats(), (error) => error.code === "worker-timeout");

    installScriptedWorkers(readyOnInit());
    const third = await transportApi.create(FAST);
    await assert.rejects(third.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 20 }), (error) => error.code === "worker-timeout");
});

test("a read without a timeout has no host deadline and still settles on worker failure", async () => {
    const workers = installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "request" && message.op === "tcpConnect") {
            queueMicrotask(() => worker.emit({
                kind: "response",
                id: message.id,
                ok: true,
                result: { socketId: 3, remoteAddress: CAMERA, remotePort: 8800 }
            }));
        }
    }));
    const transport = await transportApi.create(FAST);
    const connection = await transport.tcpConnect({ host: CAMERA, port: 8800 });
    const pending = connection.read();
    await sleep(120);
    assert.equal(transport.usable, true);
    workers[0].crash();
    await assert.rejects(pending, (error) => error.code === "worker-failed");
    assert.equal(connection.isClosed, true);
});

test("an abort the worker never acknowledges rejects locally and invalidates the endpoint", async () => {
    const workers = installScriptedWorkers(readyOnInit());
    const transport = await transportApi.create(FAST);
    const controller = new AbortController();
    const pending = transport.udpExchange(scanOptions({ timeoutMs: 15000, signal: controller.signal }));
    await sleep(5);
    const started = Date.now();
    controller.abort();
    await assert.rejects(pending, (error) => error.code === "aborted" && error.name === "AbortError");
    assert.ok(Date.now() - started < 300);
    assert.ok(workers[0].kinds().includes("cancel"));
    assert.equal(transport.usable, false);
    assert.equal(transport.endpoint.pending.size, 0);
    await assert.rejects(transport.udpExchange(scanOptions()), (error) => error.code === "worker-timeout");
});

test("an abort the worker acknowledges keeps the endpoint usable", async () => {
    const workers = installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "cancel") {
            queueMicrotask(() => worker.emit({
                kind: "response",
                id: message.id,
                ok: false,
                error: { code: "aborted", message: "Operation aborted.", errno: null, operation: "udpExchange" }
            }));
        }
    }));
    const transport = await transportApi.create(FAST);
    const controller = new AbortController();
    const pending = transport.udpExchange(scanOptions({ timeoutMs: 15000, signal: controller.signal }));
    controller.abort();
    await assert.rejects(pending, (error) => error.code === "aborted");
    await sleep(60);
    assert.equal(transport.usable, true);
    assert.equal(workers[0].terminated, false);
});

test("a connection that completes after its signal aborted is closed and reported as aborted", async () => {
    const workers = installScriptedWorkers(readyOnInit((worker, message) => {
        if (message.kind === "request" && message.op === "tcpConnect") {
            setTimeout(() => worker.emit({
                kind: "response",
                id: message.id,
                ok: true,
                result: { socketId: 11, remoteAddress: CAMERA, remotePort: 8800 }
            }), 10);
        } else if (message.kind === "request" && message.op === "tcpClose") {
            queueMicrotask(() => worker.emit({ kind: "response", id: message.id, ok: true, result: {} }));
        }
    }));
    const transport = await transportApi.create(Object.assign({}, FAST, { cancelGraceMs: 500 }));
    const controller = new AbortController();
    const pending = transport.tcpConnect({ host: CAMERA, port: 8800, signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error) => error.code === "aborted");
    const closes = workers[0].messages.filter((message) => message.op === "tcpClose");
    assert.equal(closes.length, 1);
    assert.equal(closes[0].args.socketId, 11);
    assert.equal(transport.usable, true);
});

test("dispose of a silent worker resolves within the control deadline and terminates it", async () => {
    const workers = installScriptedWorkers(readyOnInit());
    const transport = await transportApi.create(FAST);
    const started = Date.now();
    await transport.dispose();
    assert.ok(Date.now() - started < 400);
    assert.equal(workers[0].terminated, true);
    assert.equal(transport.usable, false);
    await transport.dispose();
});

test("attach rejects when the port never answers and closes it", async () => {
    const channel = new MessageChannel();
    let closed = false;
    const port = {
        start() {},
        postMessage() {},
        close() {
            closed = true;
        },
        onmessage: null,
        onerror: null,
        onmessageerror: null
    };
    await assert.rejects(transportApi.attach(port, { initTimeoutMs: 30 }), (error) => error.code === "worker-timeout");
    assert.equal(closed, true);
    channel.port1.close();
    channel.port2.close();
});

test("an attached endpoint invalidated by a silent request sends close and releases its port", async () => {
    const messages = [];
    let closed = false;
    const port = {
        start() {},
        postMessage(message) {
            messages.push(message.kind);
        },
        close() {
            closed = true;
        },
        onmessage: null,
        onerror: null,
        onmessageerror: null
    };
    const attaching = transportApi.attach(port, { requestOverheadMs: 20, teardownMs: 20 });
    port.onmessage({ data: READY });
    const transport = await attaching;
    await assert.rejects(transport.udpExchange(scanOptions({ timeoutMs: 20 })), (error) => error.code === "worker-timeout");
    assert.ok(messages.includes("close"));
    await sleep(50);
    assert.equal(closed, true);
    assert.equal(transport.usable, false);
});

test("an invalidated endpoint closes every worker socket of its session", async () => {
    const workers = installScriptedRealWorkers();
    const transport = await transportApi.create(FAST);
    workers[0].native.listenTcp(CAMERA, 8800, {});
    await transport.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 1000 });
    assert.equal(workers[0].native.openCount(), 1);
    transport.endpoint.invalidate(new transportApi.TransportError("worker-failed", "forced", { operation: "test" }));
    await sleep(60);
    assert.equal(workers[0].native.openCount(), 0);
    assert.equal(workers[0].terminated, true);
});

test("an attached session closes its own sockets when its endpoint is invalidated and leaves the owner alone", async () => {
    const workers = installScriptedRealWorkers();
    const owner = await transportApi.create(FAST);
    workers[0].native.listenTcp(CAMERA, 8800, {});
    const peer = await transportApi.attach(owner.createPort(), FAST);
    await owner.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 1000 });
    await peer.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 1000 });
    assert.equal(workers[0].native.openCount(), 2);
    peer.endpoint.invalidate(new transportApi.TransportError("worker-timeout", "forced", { operation: "test" }));
    await sleep(60);
    assert.equal(workers[0].native.openCount(), 1);
    assert.equal(owner.usable, true);
    assert.equal(peer.usable, false);
    await owner.dispose();
    assert.equal(workers[0].native.openCount(), 0);
});

test("disposing the owner closes the sockets of attached sessions too", async () => {
    const workers = installScriptedRealWorkers();
    const owner = await transportApi.create(FAST);
    workers[0].native.listenTcp(CAMERA, 8800, {});
    const peer = await transportApi.attach(owner.createPort(), FAST);
    await peer.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 1000 });
    assert.equal(workers[0].native.openCount(), 1);
    await owner.dispose();
    assert.equal(workers[0].native.openCount(), 0);
    await peer.dispose();
    assert.equal(peer.usable, false);
});

function installScriptedRealWorkers() {
    return installFakeWorker({});
}
