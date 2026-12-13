"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { installFakeWorker } = require("./workerHarness.js");
const transportApi = require("../../web/transport/transportClient.js");
const probe = require("../probe/probeSuite.js");

const CAMERA = "192.168.1.50";

test("probe suite passes against a simulated camera network", async () => {
    const workers = installFakeWorker({});
    const transport = await transportApi.create({ workerUrl: "file:///app/transport/transportWorker.js" });
    const native = workers[0].native;
    native.listenTcp(CAMERA, 8800, {});
    native.listenTcp(CAMERA, 9, { refuse: true });
    native.respondUdp("239.255.255.250", 3702, (payload, reply) => {
        assert.match(new TextDecoder().decode(payload), /Probe/);
        reply(80, new TextEncoder().encode("<ProbeMatches/>"), "192.168.1.50", 3702);
    });
    native.respondUdp("255.255.255.255", 10009, (payload, reply) => reply(40, payload, "192.168.1.50", 10009));

    const suite = probe.createSuite({
        transport,
        config: {
            cameraHost: CAMERA,
            cameraPort: 8800,
            expectOnvif: true,
            broadcast: { host: "255.255.255.255", port: 10009, payloadHex: "0a0b0c", timeoutMs: 600 },
            cycles: 3
        }
    });
    const results = await suite.run();
    const byName = Object.fromEntries(results.map((entry) => [entry.name, entry]));
    for (const entry of results) {
        assert.ok(entry.status === "pass" || entry.status === "skipped", entry.name + " " + entry.status + " " + JSON.stringify(entry.details));
    }
    assert.equal(byName["tcp-connect-read-close"].status, "pass");
    assert.equal(byName["tcp-connect-refused"].status, "skipped");
    assert.equal(byName["onvif-ws-discovery"].details.probeMatches, 2);
    assert.deepEqual(byName["onvif-ws-discovery"].details.sources, ["x.x.1.50:3702", "x.x.1.50:3702"]);
    assert.equal(byName["udp-broadcast-exchange"].details.datagrams, 2);
    await transport.dispose();
});

test("masking hides the network prefix unless requested", () => {
    assert.equal(probe.maskAddress("192.168.1.50", false), "x.x.1.50");
    assert.equal(probe.maskAddress("192.168.1.50", true), "192.168.1.50");
    assert.deepEqual(Array.from(probe.hexToBytes("0a0B ff")), [10, 11, 255]);
});
