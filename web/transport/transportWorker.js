"use strict";

importScripts("transportShared.js", "transportCore.js", "transportNativeBridge.js");

(function () {
    const shared = self.TizenCameraTransportShared;
    const { TransportError } = shared;

    let core = null;
    let initialization = null;
    let mainSession = null;

    function failureMessage(error) {
        return { kind: "failed", error: shared.serializeError(error, "create") };
    }

    function loadNativeModule(nativeUrl) {
        try {
            importScripts(nativeUrl);
        } catch (error) {
            throw new TransportError("native-unavailable", "Native socket module is not packaged. Use scripts/build-tv.sh.", {
                operation: "create"
            });
        }
        if (typeof self.createTizenCameraSocketModule !== "function") {
            throw new TransportError("native-unavailable", "Native socket module did not load.", { operation: "create" });
        }
        if (typeof self.tizentvwasm === "undefined") {
            throw new TransportError("sockets-unavailable", "Tizen Sockets Extension is not available in this worker.", {
                operation: "create"
            });
        }
        return new Promise((resolve, reject) => {
            const config = {
                noInitialRun: true,
                print: () => {},
                printErr: (text) => console.warn(text),
                onAbort: () => reject(new TransportError("native-unavailable", "Native module aborted.", { operation: "create" })),
                onRuntimeInitialized: () => resolve({ instance: config })
            };
            try {
                self.createTizenCameraSocketModule(config);
            } catch (error) {
                reject(new TransportError("native-unavailable", "Native module failed to start.", { operation: "create" }));
            }
        });
    }

    async function initialize(options) {
        const loaded = await loadNativeModule(options.nativeUrl);
        const native = self.TizenCameraTransportBridge.createEmscriptenNative(loaded.instance);
        if (native.abiVersion() !== self.TizenCameraTransportCore.NATIVE.ABI_VERSION) {
            throw new TransportError("native-unavailable", "Native module ABI mismatch.", { operation: "create" });
        }
        core = self.TizenCameraTransportCore.createTransportCore({
            native,
            pollSliceMs: options.pollSliceMs,
            allowLoopback: options.allowLoopback
        });
    }

    function attachPort(port) {
        const session = core.createSession((message, transfer) => port.postMessage(message, transfer));
        port.onmessage = (event) => session.handle(event.data);
        port.postMessage({ kind: "ready", info: core.info });
        port.start();
    }

    self.onmessage = function (event) {
        const message = event.data;
        if (!message) {
            return;
        }
        if (message.kind === "init") {
            initialization = initialize(message).then(
                () => {
                    mainSession = core.createSession((reply, transfer) => self.postMessage(reply, transfer));
                    self.postMessage({ kind: "ready", info: core.info });
                },
                (error) => self.postMessage(failureMessage(error))
            );
            return;
        }
        if (message.kind === "port") {
            Promise.resolve(initialization).then(() => {
                if (core) {
                    attachPort(message.port);
                } else {
                    message.port.postMessage(failureMessage(new TransportError("worker-failed", "Transport worker is not initialized.", { operation: "create" })));
                }
            });
            return;
        }
        if (mainSession) {
            mainSession.handle(message);
            if (message.kind === "close" || (message.kind === "request" && message.op === "dispose")) {
                core.shutdown();
            }
        }
    };
})();
