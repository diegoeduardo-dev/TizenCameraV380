"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const shared = require("../../web/transport/transportShared.js");

test("parseIpv4 accepts only canonical dotted quads", () => {
    assert.equal(shared.parseIpv4("192.168.1.50"), 3232235826);
    assert.equal(shared.formatIpv4(3232235826), "192.168.1.50");
    for (const value of ["192.168.1", "192.168.1.256", "01.2.3.4", "1.2.3.4.5", "0x7f.0.0.1", " 1.2.3.4", "", "::1", 5, null]) {
        assert.equal(shared.parseIpv4(value), null, String(value));
    }
});

test("local unicast ranges", () => {
    const allowed = ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "169.254.10.10"];
    const denied = ["172.15.255.255", "172.32.0.1", "192.169.0.1", "8.8.8.8", "0.0.0.0", "100.64.0.1", "224.0.0.1", "255.255.255.255", "127.0.0.1"];
    for (const host of allowed) {
        assert.equal(shared.isLocalUnicast(shared.parseIpv4(host), false), true, host);
    }
    for (const host of denied) {
        assert.equal(shared.isLocalUnicast(shared.parseIpv4(host), false), false, host);
    }
    assert.equal(shared.isLocalUnicast(shared.parseIpv4("127.0.0.1"), true), true);
});

test("multicast and broadcast ranges", () => {
    assert.equal(shared.isAllowedMulticast(shared.parseIpv4("239.255.255.250")), true);
    assert.equal(shared.isAllowedMulticast(shared.parseIpv4("224.0.0.251")), true);
    assert.equal(shared.isAllowedMulticast(shared.parseIpv4("224.1.0.1")), false);
    assert.equal(shared.isAllowedMulticast(shared.parseIpv4("238.1.1.1")), false);
    assert.equal(shared.isAllowedBroadcast(shared.parseIpv4("255.255.255.255"), false), true);
    assert.equal(shared.isAllowedBroadcast(shared.parseIpv4("192.168.1.255"), false), true);
    assert.equal(shared.isAllowedBroadcast(shared.parseIpv4("1.1.1.1"), false), false);
});

test("tcp option validation", () => {
    const policy = { allowLoopback: false };
    const normalized = shared.validateTcpConnect({ host: "192.168.1.50", port: 8800 }, policy);
    assert.equal(normalized.timeoutMs, 5000);
    assert.equal(normalized.hostNumber, 3232235826);
    for (const bad of [{ host: "192.168.1.50", port: 0 }, { host: "192.168.1.50", port: 65536 }, { host: "192.168.1.50", port: 1.5 }, { host: "192.168.1.50", port: 80, timeoutMs: 0 }, { host: "192.168.1.50", port: 80, timeoutMs: 30001 }]) {
        assert.throws(() => shared.validateTcpConnect(bad, policy), (error) => error.code === "invalid-argument");
    }
    assert.throws(() => shared.validateTcpConnect(null, policy), (error) => error.code === "invalid-argument");
    assert.equal(shared.validateTcpRead().maxBytes, 16384);
    assert.throws(() => shared.validateTcpRead({ maxBytes: 65537 }), (error) => error.code === "invalid-argument");
    assert.throws(() => shared.validateTcpWrite("text"), (error) => error.code === "invalid-argument");
    assert.throws(() => shared.validateTcpWrite(new Uint8Array(1048577)), (error) => error.code === "limit-exceeded");
    assert.equal(shared.validateTcpWrite(new ArrayBuffer(4)).bytes.byteLength, 4);
});

test("udp option validation applies defaults and bounds", () => {
    const policy = { allowLoopback: false };
    const normalized = shared.validateUdpExchange({
        mode: "multicast",
        destinations: [{ host: "239.255.255.250", port: 3702 }],
        payload: new Uint8Array(10)
    }, policy);
    assert.deepEqual(
        [normalized.timeoutMs, normalized.maxDatagrams, normalized.sendCount, normalized.multicastTtl, normalized.localPort, normalized.idleMs],
        [2500, 16, 1, 1, 0, null]
    );
    const base = { mode: "broadcast", destinations: [{ host: "255.255.255.255", port: 10009 }], payload: new Uint8Array(1) };
    for (const patch of [{ mode: "unicast" }, { localPort: 80 }, { timeoutMs: 15001 }, { maxDatagrams: 129 }, { sendCount: 6 }, { multicastTtl: 9 }, { destinations: [] }]) {
        assert.throws(() => shared.validateUdpExchange({ ...base, ...patch }, policy), (error) => error.code === "invalid-argument", JSON.stringify(patch));
    }
});

test("errors survive serialization", () => {
    const original = new shared.TransportError("connection-refused", "refused", { errno: 111, operation: "tcpConnect" });
    const restored = shared.deserializeError(shared.serializeError(original));
    assert.equal(restored.code, "connection-refused");
    assert.equal(restored.errno, 111);
    assert.equal(restored.operation, "tcpConnect");
    assert.equal(shared.deserializeError({ code: "made-up" }).code, "socket-error");
    assert.equal(new shared.TransportError("aborted").name, "AbortError");
});
