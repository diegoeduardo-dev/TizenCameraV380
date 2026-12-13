"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    let runtime;

    function createRuntimeError(code, message) {
        const error = new Error(message);
        error.runtimeCode = code;
        return error;
    }

    function loadWasmBytes() {
        return new Promise((resolve, reject) => {
            const request = new XMLHttpRequest();
            request.open("GET", "./tizen_camera_v380.wasm");
            request.responseType = "arraybuffer";
            request.timeout = 10000;

            request.onload = () => {
                const loaded = request.status === 0 || (request.status >= 200 && request.status < 300);
                if (loaded && request.response && request.response.byteLength > 0) {
                    resolve(request.response);
                } else {
                    reject(createRuntimeError("wasm-load-failed", "Unable to load tizen_camera_v380.wasm."));
                }
            };
            request.onerror = () => reject(createRuntimeError("wasm-load-failed", "Unable to load tizen_camera_v380.wasm."));
            request.ontimeout = () => reject(createRuntimeError("wasm-load-timeout", "Timed out loading tizen_camera_v380.wasm."));
            request.send();
        });
    }

    async function instantiate() {
        if (typeof WebAssembly === "undefined") {
            throw createRuntimeError("wasm-unsupported", "WebAssembly is unavailable on this device.");
        }

        const bytes = await loadWasmBytes();
        let instance;
        try {
            const instantiated = await WebAssembly.instantiate(bytes);
            instance = instantiated.instance;
        } catch (error) {
            if (error && typeof error === "object") {
                error.runtimeCode = "wasm-invalid-binary";
                throw error;
            }
            throw createRuntimeError("wasm-invalid-binary", "Unable to initialize tizen_camera_v380.wasm.");
        }

        const versionFn = instance.exports.tizen_camera_v380_version;

        if (typeof versionFn !== "function") {
            throw createRuntimeError("wasm-missing-export", "Module does not export tizen_camera_v380_version.");
        }

        const version = versionFn();
        if (version !== 1) {
            throw createRuntimeError("wasm-incompatible-version", "Incompatible Rust module version. Expected: 1.");
        }

        return { version, exports: instance.exports };
    }

    function start() {
        if (!runtime) {
            runtime = instantiate();
        }
        return runtime;
    }

    app.wasmRuntime = {
        start
    };
})();
