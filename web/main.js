"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const root = document.getElementById("app");

    let activeStreamSession = null;
    let preferredFocusSelector = null;

    function stopActiveStream() {
        if (activeStreamSession) {
            activeStreamSession.cancel();
            activeStreamSession = null;
        }
    }

    function runDiscovery() {
        app.store.setDiscovery({ scanning: true, messageKey: "addCamera.discoverySearching" });

        app.cameraBackend.discoverCameras().then((result) => {
            if (!result) {
                return;
            }
            app.store.setDiscovery({
                scanning: false,
                available: result.available,
                items: result.items,
                messageKey: result.messageKey
            });
        });
    }

    function startViewerSession(camera, options) {
        stopActiveStream();
        app.store.setActiveCamera(camera.id);
        app.store.setHudHidden(false, true);
        const streamOptions = Object.assign({
            canvas: app.viewerScreen.createLiveCanvas(),
            muted: app.store.state.muted,
            onAddressChanged(ip) {
                app.store.upsertCamera(Object.assign({}, camera, { ip }));
            }
        }, options);
        activeStreamSession = app.cameraBackend.openStream(camera, streamOptions, (patch) => {
            if (app.store.state.screen !== "viewer") {
                return;
            }
            if (!app.store.state.hudHidden && patch.phase === undefined && patch.audioAvailable !== undefined) {
                const focusId = app.remoteControl.getCurrentFocusId();
                if (focusId) {
                    preferredFocusSelector = "[data-focus-id='" + CSS.escape(focusId) + "']";
                }
            }
            app.store.setViewerState(patch);
        });
    }

    function openCamera(camera) {
        if (!camera.password) {
            app.store.setLoginContext({
                mode: "prompt",
                returnScreen: "cameras",
                cameraId: camera.id,
                showPassword: false,
                username: camera.username || "admin",
                password: ""
            });
            preferredFocusSelector = "[data-focus-id='field-login-pass']";
            app.store.navigate("camera-login");
            return;
        }
        preferredFocusSelector = null;
        app.store.setActiveCamera(camera.id);
        app.store.navigate("viewer");
        startViewerSession(camera, {});
    }

    const camerasActions = {
        openAddCamera() {
            app.store.resetDraft();
            preferredFocusSelector = null;
            app.store.navigate("add-camera");
            runDiscovery();
        },
        openCamera,
        editLogin(camera) {
            app.store.setLoginContext({
                mode: "edit",
                returnScreen: "cameras",
                cameraId: camera.id,
                showPassword: false,
                username: camera.username || "admin",
                password: camera.password || ""
            });
            preferredFocusSelector = "[data-focus-id='field-login-pass']";
            app.store.navigate("camera-login");
        },
        requestRemove(cameraId) {
            preferredFocusSelector = "[data-focus-id='confirm-remove-" + cameraId + "']";
            app.store.setPendingRemove(cameraId);
        },
        confirmRemove(cameraId) {
            preferredFocusSelector = null;
            app.store.removeCamera(cameraId);
        },
        cancelRemove(cameraId) {
            preferredFocusSelector = "[data-focus-id='remove-" + cameraId + "']";
            app.store.setPendingRemove(null);
        },
        toggleLanguageMenu() {
            if (app.store.state.languageMenuOpen) {
                preferredFocusSelector = "[data-focus-id='home-language-toggle']";
                app.store.setLanguageMenuOpen(false);
                return;
            }
            preferredFocusSelector = "[data-focus-id='lang-option-" + app.store.state.language + "']";
            app.store.setLanguageMenuOpen(true);
        },
        closeLanguageMenu() {
            preferredFocusSelector = "[data-focus-id='home-language-toggle']";
            app.store.setLanguageMenuOpen(false);
        },
        selectLanguage(locale) {
            preferredFocusSelector = "[data-focus-id='home-language-toggle']";
            app.store.setLanguage(locale);
        }
    };

    const addCameraActions = {
        goBack() {
            app.cameraBackend.cancelDiscovery();
            app.store.resetDraft();
            preferredFocusSelector = null;
            app.store.navigate("cameras");
        },
        searchAgain() {
            if (app.store.state.discovery.scanning) {
                return;
            }
            preferredFocusSelector = "[data-focus-id='discovery-search-again']";
            runDiscovery();
        },
        selectDiscovered(item) {
            const state = app.store.state;
            const draft = state.draftCamera;
            const key = item.discoveryKey || (item.ip + "-" + item.deviceId);
            const sameCamera = draft.ip === item.ip || (draft.discoveryIdentity && draft.discoveryIdentity === item.identity);
            const unassigned = !state.discovery.selectedKey && !draft.ip;
            app.store.updateDraft({
                name: (sameCamera || unassigned ? draft.name : "") || app.i18n.resolveDiscoveryName(item),
                deviceId: item.deviceId || (sameCamera || unassigned ? draft.deviceId : ""),
                ip: item.ip,
                discoveryIdentity: item.identity || "",
                aspectRatio: item.aspectRatio || "1:1"
            });
            app.addCameraScreen.syncFormFromDraft(state.draftCamera);
            preferredFocusSelector = "[data-focus-id='" + CSS.escape("discovered-" + key) + "']";
            app.store.setDiscovery({
                selectedKey: key
            });
        },
        continueToLogin() {
            app.store.setLoginContext({
                mode: "create",
                returnScreen: "add-camera",
                cameraId: null,
                showPassword: false,
                username: "admin",
                password: ""
            });
            preferredFocusSelector = "[data-focus-id='field-login-pass']";
            app.store.navigate("camera-login");
        }
    };

    const loginActions = {
        goBack() {
            const target = app.store.state.loginContext.returnScreen || "cameras";
            preferredFocusSelector = null;
            if (target === "viewer") {
                const cam = app.store.getCameraById(app.store.state.activeCameraId);
                if (cam) {
                    app.store.navigate("viewer");
                    startViewerSession(cam, {});
                    return;
                }
            }
            app.store.navigate(target === "add-camera" ? "add-camera" : "cameras");
        },
        submit(payload) {
            app.cameraBackend.cancelDiscovery();
            const saved = app.store.upsertCamera(payload);
            app.store.resetDraft();
            preferredFocusSelector = null;
            app.store.setActiveCamera(saved.id);
            app.store.navigate("viewer");
            startViewerSession(saved, {});
        }
    };

    const viewerActions = {
        goBack() {
            stopActiveStream();
            const activeId = app.store.state.activeCameraId;
            preferredFocusSelector = activeId ? "[data-focus-id='watch-" + activeId + "']" : null;
            app.store.navigate("cameras");
        },
        hideHud() {
            app.store.setHudHidden(true);
        },
        toggleMute() {
            preferredFocusSelector = "[data-focus-id='viewer-hud-mute']";
            app.store.toggleMuted();
            activeStreamSession?.setMuted?.(app.store.state.muted);
        },
        retry() {
            const cam = app.store.getCameraById(app.store.state.activeCameraId);
            if (!cam) {
                viewerActions.goBack();
                return;
            }
            preferredFocusSelector = null;
            startViewerSession(cam, {});
        },
        openLogin() {
            stopActiveStream();
            const cam = app.store.getCameraById(app.store.state.activeCameraId);
            if (!cam) {
                viewerActions.goBack();
                return;
            }
            app.store.setLoginContext({
                mode: "edit",
                returnScreen: "viewer",
                cameraId: cam.id,
                showPassword: false,
                username: cam.username || "admin",
                password: cam.password || ""
            });
            preferredFocusSelector = "[data-focus-id='field-login-pass']";
            app.store.navigate("camera-login");
        },
    };

    function bindScreenHandlers(state) {
        if (state.screen === "cameras") {
            app.remoteControl.setHandlers({
                onBack() {
                    if (app.store.state.languageMenuOpen) {
                        camerasActions.closeLanguageMenu();
                        return true;
                    }
                    if (app.store.state.pendingRemoveId) {
                        camerasActions.cancelRemove(app.store.state.pendingRemoveId);
                        return true;
                    }
                    try {
                        if (
                            window.tizen &&
                            window.tizen.application &&
                            typeof window.tizen.application.getCurrentApplication === "function"
                        ) {
                            window.tizen.application.getCurrentApplication().exit();
                            return true;
                        }
                    } catch (error) {
                        return false;
                    }
                    return false;
                }
            });
        } else if (state.screen === "add-camera") {
            app.remoteControl.setHandlers({
                onBack() {
                    addCameraActions.goBack();
                    return true;
                }
            });
        } else if (state.screen === "camera-login") {
            app.remoteControl.setHandlers({
                onBack() {
                    loginActions.goBack();
                    return true;
                }
            });
        } else if (state.screen === "viewer") {
            app.remoteControl.setHandlers({
                onBack() {
                    viewerActions.goBack();
                    return true;
                },
                onWakeOverlay(event) {
                    if (!app.store.state.hudHidden || app.store.state.viewer.phase !== "live") {
                        return false;
                    }
                    if (app.remoteControl.isBackKey(event) || event.key === "Backspace") {
                        return false;
                    }
                    event.preventDefault();
                    preferredFocusSelector = "[data-focus-id='viewer-hud-hide']";
                    app.store.setHudHidden(false);
                    return true;
                }
            });
        }
    }

    function render(state, reason) {
        if (!root) {
            return;
        }


        if (reason === "discovery") {
            if (state.screen !== "add-camera") {
                return;
            }
            const target = preferredFocusSelector;
            preferredFocusSelector = null;
            if (app.addCameraScreen.updateDiscoveryPanel(state, addCameraActions, target)) {
                return;
            }
        }

        const preservedFocusId = reason === "muted"
            ? app.remoteControl.getCurrentFocusId()
            : null;

        if (state.screen !== "viewer") {
            stopActiveStream();
        }

        if (state.screen === "cameras") {
            app.camerasScreen.render(root, state, camerasActions);
        } else if (state.screen === "add-camera") {
            app.addCameraScreen.render(root, state, addCameraActions);
        } else if (state.screen === "camera-login") {
            app.loginScreen.render(root, state, loginActions);
        } else if (state.screen === "viewer") {
            app.viewerScreen.render(root, state, viewerActions);
        }

        bindScreenHandlers(state);

        if (state.screen === "viewer" && state.hudHidden && state.viewer.phase === "live") {
            return;
        }

        const targetSelector = preferredFocusSelector || (preservedFocusId ? "[data-focus-id='" + preservedFocusId + "']" : null);
        preferredFocusSelector = null;
        app.remoteControl.focusDefault(targetSelector);
    }

    function startWasm() {
        app.wasmRuntime
            .start()
            .then((info) => {
                console.info("Rust runtime initialized (v" + info.version + ").");
                app.store.setWasmStatus({
                    state: "ready",
                    version: info.version,
                    errorCode: null,
                    diagnostic: "Rust runtime v" + info.version
                });
            })
            .catch((error) => {
                console.error("Rust runtime error:", error);
                app.store.setWasmStatus({
                    state: "error",
                    version: null,
                    errorCode: (error && error.runtimeCode) || "wasm-unknown",
                    diagnostic: error && error.message ? error.message : "Rust runtime unavailable."
                });
            });
    }

    app.remoteControl.init();
    app.store.subscribe(render);
    render(app.store.state, "init");
    startWasm();
    window.setInterval(app.chrome.updateClocks, 1000);
})();
