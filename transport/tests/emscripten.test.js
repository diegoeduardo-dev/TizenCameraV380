"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const { FakeNative } = require("./fakeNative.js");
const { createTizenStub } = require("./tizenStub.js");
const { createTransportCore } = require("../../web/transport/transportCore.js");
const { createEmscriptenNative } = require("../../web/transport/transportNativeBridge.js");

const modulePath = process.env.TIZEN_CAMERA_NATIVE_MODULE || path.resolve(__dirname, "../../dist/transport-native/tizenCameraSockets.js");
const available = fs.existsSync(modulePath);
const required = process.env.TIZEN_CAMERA_REQUIRE_SDK_TESTS === "1";

if (required && !available) {
    test("native module is present", () => assert.fail("Native module missing: " + modulePath));
}

const CAMERA = "192.168.1.50";

async function startStack() {
    const fake = new FakeNative();
    const stub = createTizenStub(fake);
    globalThis.self = globalThis;
    globalThis.tizentvwasm = stub;
    delete require.cache[require.resolve(modulePath)];
    const factory = require(modulePath);
    const config = { noInitialRun: true, print: () => {}, printErr: () => {} };
    await new Promise((resolve, reject) => {
        config.onRuntimeInitialized = resolve;
        config.onAbort = reject;
        factory(config);
    });
    const native = createEmscriptenNative(config);
    const core = createTransportCore({
        native,
        now: () => fake.now(),
        delay: (callback, delayMs) => fake.delay(callback, delayMs),
        pollSliceMs: 5
    });
    const waiting = new Map();
    let nextId = 1;
    const session = core.createSession((message) => waiting.get(message.id)(message));
    let outstanding = 0;
    const drive = () => {
        if (outstanding === 0) {
            return;
        }
        fake.advance();
        setImmediate(drive);
    };
    const call = (op, args) => new Promise((resolve) => {
        const id = nextId;
        nextId += 1;
        outstanding += 1;
        waiting.set(id, (message) => {
            outstanding -= 1;
            resolve(message);
        });
        session.handle({ kind: "request", id, op, args });
        setImmediate(drive);
    });
    return { fake, stub, native, core, call };
}

test("native module reports abi and sdk version", { skip: !available }, async () => {
    const { native } = await startStack();
    assert.equal(native.abiVersion(), 2);
    assert.equal(native.sdkVersion(), "1.39.4.7");
});

test("tcp round trip goes through the Samsung sockets layer", { skip: !available }, async () => {
    const { fake, stub, core, call } = await startStack();
    fake.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([1, 2, 3, 4], 25) });
    const connected = await call("tcpConnect", { host: CAMERA, port: 8800 });
    assert.equal(connected.ok, true, JSON.stringify(connected));
    const { socketId } = connected.result;

    const read = await call("tcpRead", { socketId, options: { maxBytes: 16 } });
    assert.deepEqual(Array.from(read.result.data), [1, 2, 3, 4]);

    const write = await call("tcpWrite", { socketId, data: Uint8Array.from([5, 6, 7]) });
    assert.equal(write.ok, true);
    assert.deepEqual(Array.from(Array.from(fake.sockets.values())[0].received[0]), [5, 6, 7]);

    const timeout = await call("tcpRead", { socketId, options: { timeoutMs: 60 } });
    assert.equal(timeout.error.code, "timeout");

    await call("tcpClose", { socketId });
    assert.equal(core.openDescriptorCount(), 0);
    assert.equal(fake.openCount(), 0);
    assert.ok(stub.calls.some((entry) => entry.startsWith("setSockOpt:ipproto_tcp:tcp_nodelay")));
    assert.ok(stub.calls.includes("connect"));
    assert.ok(stub.calls.includes("getPeerName"));
});

test("connection refused is translated end to end", { skip: !available }, async () => {
    const { fake, call } = await startStack();
    const reply = await call("tcpConnect", { host: CAMERA, port: 8800 });
    assert.equal(reply.error.code, "connection-refused");
    assert.equal(fake.openCount(), 0);
});

test("connection reset on read is translated end to end", { skip: !available }, async () => {
    const { fake, call } = await startStack();
    fake.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.reset(20) });
    const { result } = await call("tcpConnect", { host: CAMERA, port: 8800 });
    const reply = await call("tcpRead", { socketId: result.socketId });
    assert.equal(reply.error.code, "connection-reset");
});

test("end of stream is reported as null", { skip: !available }, async () => {
    const { fake, call } = await startStack();
    fake.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.close(15) });
    const { result } = await call("tcpConnect", { host: CAMERA, port: 8800 });
    const reply = await call("tcpRead", { socketId: result.socketId });
    assert.equal(reply.result.data, null);
});

test("multicast exchange returns datagrams with source addresses", { skip: !available }, async () => {
    const { fake, stub, core, call } = await startStack();
    fake.respondUdp("239.255.255.250", 3702, (probe, reply) => {
        reply(30, [9, 9], "192.168.1.50", 3702);
        reply(60, [8], "192.168.1.77", 41234);
    });
    const reply = await call("udpExchange", {
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: Uint8Array.from([1, 2, 3]),
        timeoutMs: 300
    });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.deepEqual(reply.result.datagrams.map((entry) => [entry.address, entry.port, Array.from(entry.data)]), [
        ["192.168.1.50", 3702, [9, 9]],
        ["192.168.1.77", 41234, [8]]
    ]);
    assert.equal(fake.sentDatagrams[0].ttl, 1);
    assert.equal(fake.sentDatagrams[0].broadcast, false);
    assert.deepEqual(Array.from(fake.sentDatagrams[0].data), [1, 2, 3]);
    assert.ok(reply.result.localPort > 0);
    assert.ok(stub.calls.some((entry) => entry.startsWith("setSockOpt:ipproto_ip:ip_multicast_ttl")));
    assert.equal(core.openDescriptorCount(), 0);
});

test("broadcast exchange enables SO_BROADCAST through the sockets layer", { skip: !available }, async () => {
    const { fake, stub, call } = await startStack();
    fake.respondUdp("255.255.255.255", 10009, (probe, reply) => reply(20, [4, 5], "192.168.1.50", 10009));
    const reply = await call("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: Uint8Array.from([1]),
        timeoutMs: 400,
        idleMs: 80
    });
    assert.equal(reply.ok, true, JSON.stringify(reply));
    assert.equal(reply.result.datagrams.length, 1);
    assert.equal(fake.sentDatagrams[0].broadcast, true);
    assert.ok(stub.calls.some((entry) => entry.startsWith("setSockOpt:sol_socket:so_broadcast")));
});

test("udp silence completes without datagrams", { skip: !available }, async () => {
    const { fake, call } = await startStack();
    const reply = await call("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: Uint8Array.from([1]),
        timeoutMs: 200
    });
    assert.deepEqual(reply.result.datagrams, []);
    assert.equal(reply.result.timedOut, true);
    assert.equal(fake.openCount(), 0);
});
