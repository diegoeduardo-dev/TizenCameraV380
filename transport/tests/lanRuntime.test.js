"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const SOURCE = fs.readFileSync(path.resolve(__dirname, "../../web/services/lanRuntime.js"), "utf8");

function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createExports(overrides) {
    const memory = new WebAssembly.Memory({ initial: 4 });
    let next = 1024;
    const counters = { discoveryCreated: 0, discoveryFreed: 0 };
    const exports = {
        memory,
        counters,
        v380_abi_version: () => 1,
        v380_alloc: (length) => {
            const pointer = next;
            next += length + 8;
            return pointer;
        },
        v380_free: () => {},
        v380_probe_encode: () => 4,
        v380_probe_target: (kind, pointer) => {
            new Uint8Array(memory.buffer, pointer, 8).set([239, 255, 255, 250, 0, 0, 0, 0]);
            return 8;
        },
        v380_discovery_new: () => {
            counters.discoveryCreated += 1;
            return counters.discoveryCreated;
        },
        v380_discovery_free: () => {
            counters.discoveryFreed += 1;
        },
        v380_discovery_feed: () => 0,
        v380_discovery_count: () => 0,
        v380_discovery_get: () => 0
    };
    return Object.assign(exports, overrides);
}

function load(options) {
    const settings = options || {};
    const created = [];
    const exports = settings.exports || createExports();
    const transportApi = {
        create: settings.create || (async () => {
            const transport = {
                usable: true,
                udpExchange: async () => ({ datagrams: [] })
            };
            created.push(transport);
            return transport;
        })
    };
    const window = {
        TizenCameraV380: {
            transport: transportApi,
            wasmRuntime: { start: async () => ({ exports }) }
        }
    };
    new Function("window", "TextDecoder", "crypto", SOURCE)(window, TextDecoder, globalThis.crypto);
    return { runtime: window.TizenCameraV380.lanRuntime, created, exports, transportApi };
}

test("open tags a missing ABI export as an incompatible runtime", async () => {
    const { runtime } = load({ exports: createExports({ v380_abi_version: undefined }) });
    await assert.rejects(runtime.open(), (error) => error.runtimeCode === "wasm-incompatible-abi");
});

test("open tags a mismatched ABI version as an incompatible runtime", async () => {
    const { runtime } = load({ exports: createExports({ v380_abi_version: () => 2 }) });
    await assert.rejects(runtime.open(), (error) => error.runtimeCode === "wasm-incompatible-abi");
});

test("open reuses a healthy transport", async () => {
    const { runtime, created } = load();
    const first = await runtime.open();
    const second = await runtime.open();
    assert.equal(first.transport, second.transport);
    assert.equal(created.length, 1);
});

test("open recreates the transport after it became unusable", async () => {
    const { runtime, created } = load();
    const first = await runtime.open();
    first.transport.usable = false;
    const second = await runtime.open();
    assert.notEqual(first.transport, second.transport);
    assert.equal(created.length, 2);
});

test("open retries creation after a failed worker start", async () => {
    let attempts = 0;
    const { runtime } = load({
        create: async () => {
            attempts += 1;
            if (attempts === 1) {
                const error = new Error("silent");
                error.code = "worker-timeout";
                throw error;
            }
            return { usable: true, udpExchange: async () => ({ datagrams: [] }) };
        }
    });
    await assert.rejects(runtime.open(), (error) => error.code === "worker-timeout");
    const opened = await runtime.open();
    assert.equal(opened.transport.usable, true);
    assert.equal(attempts, 2);
});

test("concurrent opens share one pending creation", async () => {
    let attempts = 0;
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const { runtime } = load({
        create: async () => {
            attempts += 1;
            await gate;
            return { usable: true, udpExchange: async () => ({ datagrams: [] }) };
        }
    });
    const first = runtime.open();
    const second = runtime.open();
    release();
    const [a, b] = await Promise.all([first, second]);
    assert.equal(a.transport, b.transport);
    assert.equal(attempts, 1);
});

test("discover frees its Rust handle when the scan is cancelled while the worker is silent", async () => {
    const { runtime, exports } = load({
        create: async () => ({ usable: true, udpExchange: () => new Promise(() => {}) })
    });
    const controller = new AbortController();
    const scan = runtime.discover(controller.signal);
    await sleep(10);
    assert.equal(exports.counters.discoveryCreated, 1);
    assert.equal(exports.counters.discoveryFreed, 0);
    controller.abort();
    assert.deepEqual(await scan, []);
    assert.equal(exports.counters.discoveryFreed, 1);
});

test("discover frees its Rust handle when the transport rejects", async () => {
    const { runtime, exports } = load({
        create: async () => ({
            usable: true,
            udpExchange: async () => {
                const error = new Error("failed");
                error.code = "worker-failed";
                throw error;
            }
        })
    });
    await assert.rejects(runtime.discover(new AbortController().signal), (error) => error.code === "worker-failed");
    assert.equal(exports.counters.discoveryCreated, exports.counters.discoveryFreed);
});

test("a pre-aborted scan never starts a worker", async () => {
    const { runtime, created, transportApi } = load();
    let attempts = 0;
    const original = transportApi.create;
    transportApi.create = (...args) => {
        attempts += 1;
        return original(...args);
    };
    const controller = new AbortController();
    controller.abort();
    assert.deepEqual(await runtime.discover(controller.signal), []);
    assert.equal(attempts, 0);
    assert.equal(created.length, 0);
});

test("a cancelled scan swallows a later worker start failure", async () => {
    const unhandled = [];
    const listener = (reason) => unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
        let fail;
        const gate = new Promise((resolve, reject) => {
            fail = reject;
        });
        const { runtime } = load({ create: () => gate });
        const controller = new AbortController();
        const scan = runtime.discover(controller.signal);
        await sleep(5);
        controller.abort();
        assert.deepEqual(await scan, []);
        fail(new Error("late failure"));
        await sleep(20);
        assert.equal(unhandled.length, 0);
    } finally {
        process.off("unhandledRejection", listener);
    }
});

test("after a failed worker the next scan recreates it and succeeds", async () => {
    let attempts = 0;
    const transports = [];
    const { runtime, exports } = load({
        create: async () => {
            attempts += 1;
            const transport = {
                usable: true,
                udpExchange: async () => {
                    if (attempts === 1) {
                        transport.usable = false;
                        const error = new Error("crashed");
                        error.code = "worker-failed";
                        throw error;
                    }
                    return { datagrams: [] };
                }
            };
            transports.push(transport);
            return transport;
        }
    });
    await assert.rejects(runtime.discover(new AbortController().signal));
    assert.deepEqual(await runtime.discover(new AbortController().signal), []);
    assert.equal(attempts, 2);
    assert.equal(exports.counters.discoveryCreated, exports.counters.discoveryFreed);
});
