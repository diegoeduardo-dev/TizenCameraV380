"use strict";

(function () {
    const app = window.TizenCameraV380;
    const networkFailures = new Set([1, 2, 3, 4, 9, 10, 11, 12, 13, 14]);
    const authRejected = 8;
    const videoStalled = "video-stalled";
    const videoStallTimeout = 8000;

    function open(camera, options, onUpdate) {
        const controller = new AbortController();
        const signal = controller.signal;
        let resetSession = () => {};
        let frameTimer;
        let retryTimer;
        let reconnects = 0;
        let authRetried = false;
        let live = false;
        let audioAvailable = false;
        let terminal = false;
        let lastFrameAt;
        let lastVideoTimestamp = 0;
        const savedAddress = camera.ip;
        const player = window.TizenCameraMedia.createLivePlayer(options.canvas, {
            onFrame() {
                if (signal.aborted || terminal) {
                    return;
                }
                lastFrameAt = performance.now();
                if (!live) {
                    live = true;
                    window.clearTimeout(frameTimer);
                    frameTimer = window.setTimeout(checkVideo, videoStallTimeout);
                    onUpdate({ phase: "live", stepKey: "", audioAvailable });
                }
            },
            onVideoError() {
                showError("playback");
            },
            onAudioError() {
                setAudioAvailable(false);
            }
        });

        function checkVideo() {
            const remaining = lastFrameAt + videoStallTimeout - performance.now();
            if (remaining > 0) {
                frameTimer = window.setTimeout(checkVideo, Math.ceil(remaining));
            } else {
                failed(videoStalled);
            }
        }

        function setAudioAvailable(value) {
            if (signal.aborted || terminal || audioAvailable === value) {
                return;
            }
            audioAvailable = value;
            if (live) {
                onUpdate({ audioAvailable });
            }
        }

        function showRuntimeError(runtimeErrorCode) {
            if (stopWithError()) {
                onUpdate(app.cameraBackend.buildUnavailableState(runtimeErrorCode));
            }
        }

        function stopWithError() {
            if (signal.aborted || terminal) {
                return false;
            }
            terminal = true;
            window.clearTimeout(frameTimer);
            window.clearTimeout(retryTimer);
            resetSession();
            player.close();
            return true;
        }

        function showError(reason) {
            if (!stopWithError()) {
                return;
            }
            const auth = [5, 6, 7, authRejected, "credentials"].includes(reason);
            const playback = [15, "playback", "protocol", videoStalled].includes(reason);
            const errorCode = auth ? "auth-error" : playback ? "playback-error" : "network-error";
            const message = reason === 7 ? "viewer.errorDeviceId"
                : reason === authRejected ? "viewer.errorAuthRejected"
                : reason === "address" ? "viewer.errorAddress"
                : reason === "credentials" ? "viewer.errorUnsupportedCredentials"
                : reason === videoStalled ? "viewer.errorVideoStalled"
                : auth ? "viewer.errorAuthMessage"
                : playback ? "viewer.errorLivePlayback"
                : "viewer.errorNetworkMessage";
            onUpdate({
                phase: "error",
                stepKey: "",
                errorCode,
                errorTitleKey: auth ? "viewer.errorAuthTitle" : playback ? "viewer.errorPlaybackTitle" : "viewer.errorNetworkTitle",
                errorMessageKey: message,
                errorDetailKey: "",
                audioAvailable: false
            });
        }

        async function locate() {
            try {
                const devices = await app.lanRuntime.discover(signal);
                const located = devices.find((device) => device.deviceId === String(Number(camera.deviceId)));
                if (located && !signal.aborted) {
                    camera = Object.assign({}, camera, { ip: located.ip });
                }
            } catch {
                return;
            }
        }

        function failed(reason) {
            if (signal.aborted || terminal) {
                return;
            }
            const rejected = reason === authRejected;
            const reconnect = networkFailures.has(reason) || reason === videoStalled;
            const canRetry = rejected ? !authRetried : reconnect && reconnects < 2;
            if (!canRetry) {
                showError(reason);
                return;
            }
            if (rejected) {
                authRetried = true;
            } else {
                reconnects += 1;
            }
            live = false;
            audioAvailable = false;
            window.clearTimeout(frameTimer);
            resetSession();
            player.reset();
            onUpdate({
                phase: rejected ? "loading" : "reconnecting",
                stepKey: rejected ? "viewer.stepAuthenticating" : "viewer.stepReconnecting",
                audioAvailable: false
            });
            retryTimer = window.setTimeout(async () => {
                if (reconnect) {
                    await locate();
                }
                attempt();
            }, (rejected ? 1 : reconnects) * 600);
        }

        async function attempt() {
            if (signal.aborted || terminal) {
                return;
            }
            try {
                await app.wasmRuntime.start();
                if (signal.aborted || terminal) {
                    return;
                }
                const { rust, transport } = await app.lanRuntime.open();
                if (signal.aborted || terminal) {
                    return;
                }
                resetSession = app.lanSession.start(rust, transport, camera, {
                    state(state) {
                        if (state === 5) {
                            onUpdate({ phase: "loading", stepKey: "viewer.stepWaitingKeyframe" });
                            frameTimer = window.setTimeout(() =>
                                failed(lastFrameAt === undefined ? "playback" : videoStalled), 12000);
                        } else if (state === 3 && camera.ip !== savedAddress) {
                            options.onAddressChanged?.(camera.ip);
                        } else if (state === 2) {
                            onUpdate({ phase: "loading", stepKey: "viewer.stepAuthenticating" });
                        }
                    },
                    failure: failed,
                    video(bytes, metadata) {
                        lastVideoTimestamp = Math.max(lastVideoTimestamp + 1, metadata.timestampUs);
                        player.pushVideo(bytes, { timestampUs: lastVideoTimestamp });
                    },
                    audio(samples, sampleRate) {
                        if (player.pushAudio(samples, sampleRate)) {
                            setAudioAvailable(true);
                        }
                    }
                });
            } catch (error) {
                if (!signal.aborted) {
                    console.warn("The camera connection could not start.", error.runtimeCode || error.code || error.name);
                    if (error.runtimeCode || error.code === "native-unavailable") {
                        showRuntimeError(error.runtimeCode);
                    } else {
                        showError("transport");
                    }
                }
            }
        }

        player.setMuted(options.muted);
        player.setAudioEnabled(true).catch(() => {});
        onUpdate({
            phase: "loading",
            stepKey: app.store.state.wasmStatus.state === "loading" ? "viewer.stepStartingPlayback" : "viewer.stepConnectingLan",
            errorCode: null,
            errorTitleKey: "",
            errorMessageKey: "",
            errorDetailKey: "",
            audioAvailable: false
        });
        attempt();

        return {
            setMuted(value) {
                player.setMuted(value);
                if (!value) {
                    player.setAudioEnabled(true).catch(() => {});
                }
            },
            cancel() {
                controller.abort();
                window.clearTimeout(frameTimer);
                window.clearTimeout(retryTimer);
                resetSession();
                player.close();
            }
        };
    }

    app.liveCamera = { open };
})();
