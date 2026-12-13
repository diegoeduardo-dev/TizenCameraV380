"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    let discoveryRunId = 0;
    let discoveryController;

    function cancelDiscovery() {
        discoveryRunId += 1;
        if (discoveryController) {
            discoveryController.abort();
            discoveryController = null;
        }
    }

    function getWasmErrorDetailKey(errorCode) {
        if (errorCode === "wasm-load-failed") {
            return "viewer.wasmErrorLoadFailed";
        }
        if (errorCode === "wasm-load-timeout") {
            return "viewer.wasmErrorTimeout";
        }
        if (errorCode === "wasm-unsupported") {
            return "viewer.wasmErrorUnsupported";
        }
        if (errorCode === "wasm-invalid-binary") {
            return "viewer.wasmErrorInvalidBinary";
        }
        if (errorCode === "wasm-missing-export") {
            return "viewer.wasmErrorMissingExport";
        }
        if (errorCode === "wasm-incompatible-version") {
            return "viewer.wasmErrorIncompatibleVersion";
        }
        if (errorCode === "wasm-incompatible-abi") {
            return "viewer.wasmErrorIncompatibleAbi";
        }
        return "viewer.wasmErrorUnknown";
    }

    function buildUnavailableState(runtimeErrorCode) {
        return {
            phase: "error",
            stepKey: "",
            errorCode: "backend-unavailable",
            errorTitleKey: "viewer.errorPlaybackTitle",
            errorMessageKey: runtimeErrorCode ? "viewer.errorPlaybackFailedWithReason" : "viewer.errorPlaybackMissingComponents",
            errorDetailKey: runtimeErrorCode ? getWasmErrorDetailKey(runtimeErrorCode) : "",
            audioAvailable: false
        };
    }


    function discoverCameras() {
        cancelDiscovery();
        const currentRun = discoveryRunId;
        const controller = new AbortController();
        discoveryController = controller;
        return app.lanRuntime.discover(controller.signal).then((items) => {
            if (currentRun !== discoveryRunId) return null;
            return { available: true, items, messageKey: items.length ? "addCamera.discoveryResults" : "addCamera.discoveryNoResults" };
        }).catch((error) => {
            if (currentRun !== discoveryRunId) return null;
            console.warn("Camera discovery failed.", error.code || error.name);
            return { available: false, items: [], messageKey: "addCamera.discoveryUnavailable" };
        }).finally(() => {
            if (discoveryController === controller) discoveryController = null;
        });
    }

    function openStream(camera, options, onUpdate) {
        if (!window.TizenCameraMedia) {
            onUpdate(buildUnavailableState());
            return { cancel() {} };
        }
        return app.liveCamera.open(camera, options, onUpdate);
    }

    app.cameraBackend = {
        buildUnavailableState,
        cancelDiscovery,
        discoverCameras,
        openStream
    };
})();
