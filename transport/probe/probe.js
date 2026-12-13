"use strict";

(function () {
    const output = document.getElementById("output");
    const summary = document.getElementById("summary");
    const config = window.TRANSPORT_PROBE_CONFIG || {};

    function line(text, status) {
        const element = document.createElement("div");
        element.className = "line " + (status || "");
        element.textContent = text;
        output.appendChild(element);
    }

    async function main() {
        line("Transport probe starting. No credentials are used and nothing is written to the camera.", "");
        let transport;
        try {
            transport = await window.TizenCameraV380.transport.create({ pollSliceMs: config.pollSliceMs });
        } catch (error) {
            const failure = { name: "create", status: "error", details: { code: error.code, message: error.message } };
            line("create: " + error.code + " - " + error.message, "error");
            console.log("TRANSPORT_PROBE_RESULT " + JSON.stringify({ summary: { passed: 0, failed: 1 }, results: [failure] }));
            window.__transportProbeResults = [failure];
            summary.textContent = "Probe could not start: " + error.code;
            return;
        }

        const suite = window.TizenCameraV380TransportProbe.createSuite({ transport, config });
        const results = await suite.run((entry) => {
            line(entry.name + ": " + entry.status + " " + JSON.stringify(entry.details), entry.status);
        });
        const counts = { passed: 0, failed: 0, skipped: 0 };
        for (const entry of results) {
            if (entry.status === "pass") {
                counts.passed += 1;
            } else if (entry.status === "skipped") {
                counts.skipped += 1;
            } else {
                counts.failed += 1;
            }
        }
        window.__transportProbeResults = results;
        console.log("TRANSPORT_PROBE_RESULT " + JSON.stringify({ summary: counts, results }));
        summary.textContent = "Passed " + counts.passed + ", failed " + counts.failed + ", skipped " + counts.skipped;
        summary.className = counts.failed === 0 ? "pass" : "fail";
        await transport.dispose();
    }

    main().catch((error) => {
        line("Probe crashed: " + error.message, "error");
    });
})();
