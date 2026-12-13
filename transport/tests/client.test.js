"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { installFakeWorker } = require("./workerHarness.js");

const transportApi = require("../../web/transport/transportClient.js");

const CAMERA = "192.168.1.50";
const WORKER_URL = "file:///app/transport/transportWorker.js";

function configure(options) {
    return installFakeWorker(options || {});
}

test("create fails with native-unavailable when the native module is not packaged", async () => {
    configure({ missingNative: true });
    await assert.rejects(transportApi.create({ workerUrl: WORKER_URL }), (error) => {
        assert.equal(error.code, "native-unavailable");
        assert.ok(error instanceof transportApi.TransportError);
        return true;
    });
});

test("create fails with sockets-unavailable outside the Tizen worker", async () => {
    configure({ withoutSockets: true });
    await assert.rejects(transportApi.create({ workerUrl: WORKER_URL }), (error) => error.code === "sockets-unavailable");
});

test("tcp connection round trip through the worker boundary", async () => {
    const workers = configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL, allowLoopback: false });
    const native = workers[0].native;
    native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([10, 20, 30], 20) });

    assert.equal(transport.info.abi, 2);
    const connection = await transport.tcpConnect({ host: CAMERA, port: 8800, timeoutMs: 2000 });
    assert.equal(connection.remoteAddress, CAMERA);
    const chunk = await connection.read({ maxBytes: 8, timeoutMs: 2000 });
    assert.ok(chunk instanceof Uint8Array);
    assert.deepEqual(Array.from(chunk), [10, 20, 30]);

    const outgoing = Uint8Array.from([1, 2, 3, 4]);
    await connection.write(outgoing);
    assert.equal(outgoing.byteLength, 4);
    const socket = Array.from(native.sockets.values())[0];
    assert.deepEqual(Array.from(socket.received[0]), [1, 2, 3, 4]);

    await connection.close();
    assert.equal(connection.isClosed, true);
    await connection.close();
    await transport.dispose();
    assert.equal(workers[0].terminated, true);
});

test("abort signal cancels a pending read without losing the connection", async () => {
    const workers = configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    workers[0].native.listenTcp(CAMERA, 8800, { onConnect: (peer) => peer.push([9], 300) });
    const connection = await transport.tcpConnect({ host: CAMERA, port: 8800 });
    const controller = new AbortController();
    const pending = connection.read({ signal: controller.signal });
    setTimeout(() => controller.abort(), 20);
    await assert.rejects(pending, (error) => error.code === "aborted" && error.name === "AbortError");
    assert.equal(connection.isClosed, false);
    const data = await connection.read({ timeoutMs: 2000 });
    assert.deepEqual(Array.from(data), [9]);
    await transport.dispose();
});

test("an already aborted signal rejects without reaching the worker", async () => {
    const workers = configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    workers[0].native.listenTcp(CAMERA, 8800, {});
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(transport.tcpConnect({ host: CAMERA, port: 8800, signal: controller.signal }), (error) => error.code === "aborted");
    assert.equal(workers[0].native.openCount(), 0);
    await transport.dispose();
});

test("client side validation rejects bad arguments before posting", async () => {
    configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    await assert.rejects(transport.tcpConnect({ host: "example.com", port: 80 }), (error) => error.code === "invalid-argument");
    await assert.rejects(transport.tcpConnect({ host: "8.8.8.8", port: 80 }), (error) => error.code === "address-not-allowed");
    await assert.rejects(
        transport.udpExchange({ mode: "multicast", destinations: [{ host: "239.255.255.250", port: 3702 }], payload: new Uint8Array(0) }),
        (error) => error.code === "invalid-argument"
    );
    await transport.dispose();
});

test("udp exchange returns datagrams and transfers buffers", async () => {
    const workers = configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    workers[0].native.respondUdp("239.255.255.250", 3702, (probe, reply) => reply(15, [77, 78], "192.168.1.50", 3702));
    const probe = Uint8Array.from([1, 2, 3]);
    const result = await transport.udpExchange({
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: probe,
        timeoutMs: 200
    });
    assert.equal(probe.byteLength, 3);
    assert.equal(result.datagrams.length, 1);
    assert.equal(result.datagrams[0].address, "192.168.1.50");
    assert.equal(result.datagrams[0].port, 3702);
    assert.deepEqual(Array.from(result.datagrams[0].data), [77, 78]);
    await transport.dispose();
});

test("udp exchange abort rejects with aborted", async () => {
    configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    const controller = new AbortController();
    const pending = transport.udpExchange({
        mode: "broadcast",
        destinations: [{ host: "255.255.255.255", port: 10009 }],
        payload: Uint8Array.from([1]),
        timeoutMs: 10000,
        signal: controller.signal
    });
    setTimeout(() => controller.abort(), 30);
    await assert.rejects(pending, (error) => error.code === "aborted");
    await transport.dispose();
});

test("a port handed to another endpoint gives an independent session", async () => {
    const workers = configure();
    const owner = await transportApi.create({ workerUrl: WORKER_URL });
    workers[0].native.listenTcp(CAMERA, 8800, {});
    const port = owner.createPort();
    const peer = await transportApi.attach(port);
    const ownerConnection = await owner.tcpConnect({ host: CAMERA, port: 8800 });
    const peerConnection = await peer.tcpConnect({ host: CAMERA, port: 8800 });
    assert.notEqual(ownerConnection.id, peerConnection.id);
    assert.equal(workers[0].native.openCount(), 2);
    await peer.dispose();
    assert.equal(workers[0].native.openCount(), 1);
    assert.throws(() => peer.createPort(), (error) => error.code === "invalid-argument");
    await owner.dispose();
    assert.equal(workers[0].native.openCount(), 0);
});

test("dispose closes every socket and later calls fail with closed", async () => {
    const workers = configure();
    const transport = await transportApi.create({ workerUrl: WORKER_URL });
    workers[0].native.listenTcp(CAMERA, 8800, {});
    await transport.tcpConnect({ host: CAMERA, port: 8800 });
    await transport.dispose();
    assert.equal(workers[0].native.openCount(), 0);
    await assert.rejects(transport.tcpConnect({ host: CAMERA, port: 8800 }), (error) => error.code === "closed");
});
