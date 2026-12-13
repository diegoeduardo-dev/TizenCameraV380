"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createHarness } = require("./harness.js");

const CAMERA = "192.168.1.50";

function bytes(...values) {
    return Uint8Array.from(values);
}

test("tcp connect, read and write round trip", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([1, 2, 3], 30) });
    const client = openSession();

    const connection = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    assert.equal(connection.remoteAddress, CAMERA);
    assert.equal(connection.remotePort, 8800);

    const read = await client.ok("tcpRead", { socketId: connection.socketId, options: { maxBytes: 16 } });
    assert.deepEqual(Array.from(read.data), [1, 2, 3]);

    await client.ok("tcpWrite", { socketId: connection.socketId, data: bytes(9, 8, 7) });
    const socket = Array.from(native.sockets.values())[0];
    assert.deepEqual(socket.received.map((chunk) => Array.from(chunk)), [[9, 8, 7]]);

    await client.ok("tcpClose", { socketId: connection.socketId });
    assert.equal(core.openDescriptorCount(), 0);
    assert.equal(native.openCount(), 0);
});

test("tcp connect refused releases the descriptor", async () => {
    const { native, core, openSession } = createHarness();
    const client = openSession();
    const reply = await client.call("tcpConnect", { host: CAMERA, port: 8800 });
    assert.equal(reply.ok, false);
    assert.equal(reply.error.code, "connection-refused");
    assert.equal(core.openDescriptorCount(), 0);
    assert.equal(native.openCount(), 0);
});

test("tcp connect times out on a silent host", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { blackhole: true });
    const client = openSession();
    const reply = await client.call("tcpConnect", { host: CAMERA, port: 8800, timeoutMs: 200 });
    assert.equal(reply.error.code, "timeout");
    assert.ok(native.now() >= 200 && native.now() < 260, String(native.now()));
    assert.equal(core.openDescriptorCount(), 0);
});

test("aborting a pending connect closes the half open socket", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { blackhole: true });
    const client = openSession();
    const controller = new AbortController();
    const pending = client.call("tcpConnect", { host: CAMERA, port: 8800, timeoutMs: 5000 }, controller);
    setImmediate(() => controller.abort());
    const reply = await pending;
    assert.equal(reply.error.code, "aborted");
    assert.equal(core.openDescriptorCount(), 0);
});

test("read timeout keeps the connection usable and loses no data", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([5, 6], 500) });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });

    const first = await client.call("tcpRead", { socketId, options: { timeoutMs: 100 } });
    assert.equal(first.error.code, "timeout");
    const second = await client.ok("tcpRead", { socketId, options: { timeoutMs: 1000 } });
    assert.deepEqual(Array.from(second.data), [5, 6]);
});

test("read reports end of stream as null and keeps partial reads ordered", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {
        onConnect: (peer) => {
            peer.push([1, 2, 3, 4, 5], 5);
            peer.close(10);
        }
    });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const head = await client.ok("tcpRead", { socketId, options: { maxBytes: 2 } });
    const tail = await client.ok("tcpRead", { socketId, options: { maxBytes: 16 } });
    const end = await client.ok("tcpRead", { socketId, options: { maxBytes: 16 } });
    assert.deepEqual(Array.from(head.data), [1, 2]);
    assert.deepEqual(Array.from(tail.data), [3, 4, 5]);
    assert.equal(end.data, null);
});

test("connection reset surfaces once and closes the socket", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.reset(20) });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const reply = await client.call("tcpRead", { socketId });
    assert.equal(reply.error.code, "connection-reset");
    assert.equal(core.openDescriptorCount(), 0);
    const again = await client.call("tcpRead", { socketId });
    assert.equal(again.error.code, "closed");
});

test("write handles partial sends and back pressure in order", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, { sendLimit: 3, sendBlockEveryCall: 25 });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const payload = Uint8Array.from({ length: 10 }, (_, index) => index);
    await client.ok("tcpWrite", { socketId, data: payload });
    const socket = Array.from(native.sockets.values())[0];
    const joined = Array.from(socket.received.flatMap((chunk) => Array.from(chunk)));
    assert.deepEqual(joined, Array.from(payload));
    assert.ok(native.now() >= 75);
});

test("write timeout destroys the connection", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {});
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    Array.from(native.sockets.values())[0].sendBlockedUntil = native.now() + 10000;
    const reply = await client.call("tcpWrite", { socketId, data: bytes(1), options: { timeoutMs: 100 } });
    assert.equal(reply.error.code, "timeout");
    assert.equal(core.openDescriptorCount(), 0);
});

test("concurrent reads are served in order and a queued read can be aborted", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {
        onConnect: (peer) => {
            peer.push([1], 50);
            peer.push([2], 100);
        }
    });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const abortSecond = new AbortController();
    const first = client.call("tcpRead", { socketId });
    const second = client.call("tcpRead", { socketId }, abortSecond);
    const third = client.call("tcpRead", { socketId });
    setImmediate(() => abortSecond.abort());
    const [one, two, three] = await Promise.all([first, second, third]);
    assert.deepEqual(Array.from(one.result.data), [1]);
    assert.equal(two.error.code, "aborted");
    assert.deepEqual(Array.from(three.result.data), [2]);
});

test("closing a connection rejects pending reads and is idempotent", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {});
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const pending = client.call("tcpRead", { socketId });
    setImmediate(() => client.session.handle({ kind: "request", id: 900, op: "tcpClose", args: { socketId } }));
    const reply = await pending;
    assert.equal(reply.error.code, "closed");
    await client.ok("tcpClose", { socketId });
    assert.equal(core.openDescriptorCount(), 0);
});

test("address policy rejects public hosts and hostnames", async () => {
    const strict = createHarness();
    const client = strict.openSession();
    const publicHost = await client.call("tcpConnect", { host: "8.8.8.8", port: 53 });
    assert.equal(publicHost.error.code, "address-not-allowed");
    const hostname = await client.call("tcpConnect", { host: "camera.local", port: 8800 });
    assert.equal(hostname.error.code, "invalid-argument");
    const loopback = await client.call("tcpConnect", { host: "127.0.0.1", port: 8800 });
    assert.equal(loopback.error.code, "address-not-allowed");

    const relaxed = createHarness({ core: { allowLoopback: true } });
    relaxed.native.listenTcp("127.0.0.1", 9000, {});
    const allowed = await relaxed.openSession().call("tcpConnect", { host: "127.0.0.1", port: 9000 });
    assert.equal(allowed.ok, true);
});

test("sessions cannot touch each other's sockets and dispose closes their own", async () => {
    const { native, core, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {});
    const first = openSession();
    const second = openSession();
    const { socketId } = await first.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const foreign = await second.call("tcpRead", { socketId });
    assert.equal(foreign.error.code, "closed");
    assert.equal(core.openDescriptorCount(), 1);
    await first.ok("dispose", {});
    assert.equal(core.openDescriptorCount(), 0);
    const afterDispose = await first.call("tcpRead", { socketId });
    assert.equal(afterDispose.error.code, "closed");
});

test("socket limit is enforced", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {});
    const client = openSession();
    const opened = [];
    for (let index = 0; index < 32; index += 1) {
        opened.push(await client.ok("tcpConnect", { host: CAMERA, port: 8800 }));
    }
    const overflow = await client.call("tcpConnect", { host: CAMERA, port: 8800 });
    assert.equal(overflow.error.code, "limit-exceeded");
});

test("udp multicast exchange collects raw datagrams with source addresses", async () => {
    const { native, core, openSession } = createHarness();
    native.respondUdp("239.255.255.250", 3702, (probe, reply) => {
        reply(40, bytes(1, 1), "192.168.1.50", 3702);
        reply(120, bytes(2, 2, 2), "192.168.1.77", 40001);
    });
    const client = openSession();
    const result = await client.ok("udpExchange", {
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: bytes(7, 7, 7),
        timeoutMs: 1000
    });
    assert.deepEqual(result.datagrams.map((entry) => [entry.address, entry.port, Array.from(entry.data)]), [
        ["192.168.1.50", 3702, [1, 1]],
        ["192.168.1.77", 40001, [2, 2, 2]]
    ]);
    assert.equal(result.timedOut, true);
    assert.equal(result.sentCount, 1);
    assert.ok(result.localPort > 0);
    assert.equal(native.sentDatagrams[0].ttl, 1);
    assert.equal(native.sentDatagrams[0].broadcast, false);
    assert.equal(core.openDescriptorCount(), 0);
});

test("udp broadcast sets SO_BROADCAST and finishes early when replies go idle", async () => {
    const { native, openSession } = createHarness();
    native.respondUdp("255.255.255.255", 10009, (probe, reply) => reply(30, bytes(4), "192.168.1.50", 10009));
    const client = openSession();
    const result = await client.ok("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: bytes(1),
        timeoutMs: 5000,
        idleMs: 100
    });
    assert.equal(result.datagrams.length, 1);
    assert.equal(result.timedOut, false);
    assert.equal(native.sentDatagrams[0].broadcast, true);
    assert.ok(native.now() < 1000);
});

test("udp silence is a normal outcome", async () => {
    const { native, openSession } = createHarness();
    const client = openSession();
    const result = await client.ok("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: bytes(1),
        timeoutMs: 700
    });
    assert.deepEqual(result.datagrams, []);
    assert.equal(result.timedOut, true);
    assert.ok(result.elapsedMs >= 700);
    assert.equal(native.openCount(), 0);
});

test("udp repeats the probe and stops at maxDatagrams", async () => {
    const { native, openSession } = createHarness();
    native.respondUdp("239.255.255.250", 3702, (probe, reply) => {
        reply(10, bytes(1), "192.168.1.50", 3702);
        reply(20, bytes(2), "192.168.1.51", 3702);
    });
    const client = openSession();
    const result = await client.ok("udpExchange", {
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: bytes(1),
        timeoutMs: 2000,
        sendCount: 3,
        sendIntervalMs: 100,
        maxDatagrams: 4
    });
    assert.equal(result.datagrams.length, 4);
    assert.equal(result.timedOut, false);
    assert.ok(result.sentCount >= 2);
    assert.deepEqual(native.sentDatagrams.slice(0, 2).map((entry) => entry.at), [0, 100]);
});

test("udp abort releases the socket", async () => {
    const { native, core, openSession } = createHarness();
    const client = openSession();
    const controller = new AbortController();
    const pending = client.call("udpExchange", {
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: bytes(1),
        timeoutMs: 10000
    }, controller);
    setImmediate(() => controller.abort());
    const reply = await pending;
    assert.equal(reply.error.code, "aborted");
    assert.equal(core.openDescriptorCount(), 0);
    assert.equal(native.openCount(), 0);
});

test("udp rejects unicast targets in multicast mode and oversize payloads", async () => {
    const { openSession } = createHarness();
    const client = openSession();
    const unicast = await client.call("udpExchange", {
        mode: "multicast",
        destinations: [{ host: "192.168.1.50", port: 3702 }],
        payload: bytes(1)
    });
    assert.equal(unicast.error.code, "address-not-allowed");
    const publicBroadcast = await client.call("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "8.8.8.8", port: 53 }],
        payload: bytes(1)
    });
    assert.equal(publicBroadcast.error.code, "address-not-allowed");
    const oversize = await client.call("udpExchange", {
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: new Uint8Array(1473)
    });
    assert.equal(oversize.error.code, "invalid-argument");
    const manyDestinations = await client.call("udpExchange", {
        mode: "broadcast",
        destinations: Array.from({ length: 5 }, () => ({ host: "255.255.255.255", port: 10009 })),
        payload: bytes(1)
    });
    assert.equal(manyDestinations.error.code, "invalid-argument");
});

test("idle connections do not probe the network", async () => {
    const { native, openSession } = createHarness();
    native.listenTcp(CAMERA, 8800, {});
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const before = await client.ok("stats", {});
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = await client.ok("stats", {});
    assert.equal(after.probes, before.probes);
    assert.equal(after.pauses, before.pauses);
    assert.equal(after.openDescriptors, 1);
    await client.ok("tcpClose", { socketId });
});

test("a pending read probes at the configured interval only", async () => {
    const { native, openSession } = createHarness({ core: { pollSliceMs: 20 } });
    native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([1], 400) });
    const client = openSession();
    const { socketId } = await client.ok("tcpConnect", { host: CAMERA, port: 8800 });
    const before = await client.ok("stats", {});
    const read = await client.ok("tcpRead", { socketId });
    const after = await client.ok("stats", {});
    assert.deepEqual(Array.from(read.data), [1]);
    assert.ok(after.probes - before.probes <= 25, "probes: " + (after.probes - before.probes));
    assert.ok(after.probes - before.probes >= 15);
});
