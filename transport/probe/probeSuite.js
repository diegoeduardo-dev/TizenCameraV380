"use strict";

(function (root) {
    const WS_DISCOVERY_GROUP = "239.255.255.250";
    const WS_DISCOVERY_PORT = 3702;

    function randomUuid() {
        const hex = "0123456789abcdef";
        let value = "";
        for (let index = 0; index < 32; index += 1) {
            value += hex[Math.floor(Math.random() * 16)];
        }
        return [value.slice(0, 8), value.slice(8, 12), value.slice(12, 16), value.slice(16, 20), value.slice(20)].join("-");
    }

    function buildWsDiscoveryProbe() {
        const xml =
            '<?xml version="1.0" encoding="UTF-8"?>' +
            '<e:Envelope xmlns:e="http://www.w3.org/2003/05/soap-envelope" ' +
            'xmlns:w="http://schemas.xmlsoap.org/ws/2004/08/addressing" ' +
            'xmlns:d="http://schemas.xmlsoap.org/ws/2005/04/discovery" ' +
            'xmlns:dn="http://www.onvif.org/ver10/network/wsdl">' +
            "<e:Header><w:MessageID>uuid:" + randomUuid() + "</w:MessageID>" +
            "<w:To>urn:schemas-xmlsoap-org:ws:2005:04:discovery</w:To>" +
            "<w:Action>http://schemas.xmlsoap.org/ws/2005/04/discovery/Probe</w:Action></e:Header>" +
            "<e:Body><d:Probe><d:Types>dn:NetworkVideoTransmitter</d:Types></d:Probe></e:Body></e:Envelope>";
        return new TextEncoder().encode(xml);
    }

    function hexToBytes(hex) {
        const clean = String(hex).replace(/[^0-9a-fA-F]/g, "");
        const bytes = new Uint8Array(Math.floor(clean.length / 2));
        for (let index = 0; index < bytes.length; index += 1) {
            bytes[index] = parseInt(clean.slice(index * 2, index * 2 + 2), 16);
        }
        return bytes;
    }

    function maskAddress(address, reveal) {
        if (reveal) {
            return address;
        }
        const parts = String(address).split(".");
        return parts.length === 4 ? "x.x." + parts[2] + "." + parts[3] : "x";
    }

    function describeError(error) {
        return { code: error && error.code ? error.code : "unknown", errno: error && error.errno !== undefined ? error.errno : null, message: error && error.message ? error.message : String(error) };
    }

    function nowMs() {
        return typeof performance !== "undefined" ? performance.now() : Date.now();
    }

    async function measure(action) {
        const startedAt = nowMs();
        const value = await action();
        return { value, elapsedMs: Math.round(nowMs() - startedAt) };
    }

    function createSuite(context) {
        const config = context.config;
        const reveal = Boolean(config.revealAddresses);
        const transport = context.transport;
        const decoder = new TextDecoder();
        const tests = [];

        function add(name, enabled, run) {
            tests.push({ name, enabled, run });
        }

        add("environment", true, async () => {
            const stats = await transport.stats();
            return { pass: true, details: { abi: transport.info.abi, emscripten: transport.info.emscripten, pollSliceMs: config.pollSliceMs || 5, openDescriptors: stats.openDescriptors } };
        });

        add("udp-silence-timing", true, async () => {
            const result = await measure(() => transport.udpExchange({
                mode: "multicast",
                destinations: [{ host: "239.255.255.249", port: 9 }],
                payload: new Uint8Array([0]),
                timeoutMs: 1500
            }));
            const elapsed = result.elapsedMs;
            return {
                pass: result.value.datagrams.length === 0 && result.value.timedOut === true && elapsed >= 1450 && elapsed <= 2000,
                details: { elapsedMs: elapsed, datagrams: result.value.datagrams.length, timedOut: result.value.timedOut, localPort: result.value.localPort }
            };
        });

        add("udp-cancel-latency", true, async () => {
            const controller = new AbortController();
            const startedAt = nowMs();
            const pending = transport.udpExchange({
                mode: "multicast",
                destinations: [{ host: "239.255.255.249", port: 9 }],
                payload: new Uint8Array([0]),
                timeoutMs: 10000,
                signal: controller.signal
            });
            setTimeout(() => controller.abort(), 300);
            let outcome = "resolved";
            try {
                await pending;
            } catch (error) {
                outcome = error.code;
            }
            const elapsed = Math.round(nowMs() - startedAt);
            return { pass: outcome === "aborted" && elapsed < 600, details: { outcome, elapsedMs: elapsed } };
        });

        add("onvif-ws-discovery", true, async () => {
            const result = await measure(() => transport.udpExchange({
                mode: "multicast",
                destinations: [{ host: WS_DISCOVERY_GROUP, port: WS_DISCOVERY_PORT }],
                payload: buildWsDiscoveryProbe(),
                timeoutMs: 4000,
                sendCount: 2,
                sendIntervalMs: 500,
                idleMs: 1500
            }));
            const datagrams = result.value.datagrams;
            const probeMatches = datagrams.filter((entry) => decoder.decode(entry.data).includes("ProbeMatches"));
            return {
                pass: config.expectOnvif ? probeMatches.length >= 1 : true,
                details: {
                    elapsedMs: result.elapsedMs,
                    datagrams: datagrams.length,
                    probeMatches: probeMatches.length,
                    sources: datagrams.map((entry) => maskAddress(entry.address, reveal) + ":" + entry.port),
                    sizes: datagrams.map((entry) => entry.data.byteLength),
                    sentCount: result.value.sentCount,
                    expectOnvif: Boolean(config.expectOnvif)
                }
            };
        });

        add("udp-broadcast-exchange", Boolean(config.broadcast), async () => {
            const target = config.broadcast;
            const result = await measure(() => transport.udpExchange({
                mode: "broadcast",
                destinations: [{ host: target.host || "255.255.255.255", port: target.port }],
                payload: hexToBytes(target.payloadHex),
                timeoutMs: target.timeoutMs || 3000,
                sendCount: target.sendCount || 2
            }));
            return {
                pass: true,
                details: {
                    elapsedMs: result.elapsedMs,
                    datagrams: result.value.datagrams.length,
                    sources: result.value.datagrams.map((entry) => maskAddress(entry.address, reveal) + ":" + entry.port),
                    sizes: result.value.datagrams.map((entry) => entry.data.byteLength),
                    timedOut: result.value.timedOut
                }
            };
        });

        add("tcp-connect-read-close", Boolean(config.cameraHost), async () => {
            const connected = await measure(() => transport.tcpConnect({ host: config.cameraHost, port: config.cameraPort || 8800, timeoutMs: 3000 }));
            const connection = connected.value;
            const before = await transport.stats();
            const first = await measure(async () => {
                try {
                    const data = await connection.read({ timeoutMs: 1500 });
                    return { outcome: data === null ? "eof" : "data", bytes: data === null ? 0 : data.byteLength };
                } catch (error) {
                    return { outcome: error.code, bytes: 0 };
                }
            });
            const after = await transport.stats();
            const second = await (async () => {
                try {
                    const data = await connection.read({ timeoutMs: 400 });
                    return data === null ? "eof" : "data";
                } catch (error) {
                    return error.code;
                }
            })();
            const usableAfterTimeout = first.value.outcome === "timeout" ? second === "timeout" && !connection.isClosed : true;
            await connection.close();
            const closedStats = await transport.stats();
            return {
                pass: closedStats.openDescriptors === 0 && connection.isClosed && usableAfterTimeout,
                details: {
                    connectMs: connected.elapsedMs,
                    firstRead: first.value,
                    firstReadMs: first.elapsedMs,
                    secondRead: second,
                    probesDuringFirstRead: after.probes - before.probes,
                    pausesDuringFirstRead: after.pauses - before.pauses,
                    openDescriptorsAfterClose: closedStats.openDescriptors
                }
            };
        });

        add("tcp-connect-refused", Boolean(config.cameraHost && config.refusedPort), async () => {
            let outcome = "connected";
            let detail = null;
            try {
                const connection = await transport.tcpConnect({ host: config.cameraHost, port: config.refusedPort, timeoutMs: 3000 });
                await connection.close();
            } catch (error) {
                outcome = error.code;
                detail = describeError(error);
            }
            return { pass: outcome === "connection-refused", details: { outcome, error: detail } };
        });

        add("tcp-connect-cycles", Boolean(config.cameraHost), async () => {
            const cycles = config.cycles || 5;
            const durations = [];
            for (let index = 0; index < cycles; index += 1) {
                const connected = await measure(() => transport.tcpConnect({ host: config.cameraHost, port: config.cameraPort || 8800, timeoutMs: 3000 }));
                await connected.value.close();
                durations.push(connected.elapsedMs);
            }
            const stats = await transport.stats();
            return { pass: stats.openDescriptors === 0, details: { cycles, connectMs: durations, openDescriptors: stats.openDescriptors } };
        });

        async function run(onResult) {
            const results = [];
            for (const test of tests) {
                const entry = { name: test.name, status: "skipped", details: {} };
                if (test.enabled) {
                    const startedAt = nowMs();
                    try {
                        const outcome = await test.run();
                        entry.status = outcome.pass ? "pass" : "fail";
                        entry.details = outcome.details;
                    } catch (error) {
                        entry.status = "error";
                        entry.details = describeError(error);
                    }
                    entry.totalMs = Math.round(nowMs() - startedAt);
                }
                results.push(entry);
                if (onResult) {
                    onResult(entry);
                }
            }
            return results;
        }

        return { run, names: tests.map((test) => test.name) };
    }

    const suite = { createSuite, buildWsDiscoveryProbe, hexToBytes, maskAddress };
    root.TizenCameraV380TransportProbe = suite;
    if (typeof module === "object" && module.exports) {
        module.exports = suite;
    }
})(typeof self !== "undefined" ? self : globalThis);
