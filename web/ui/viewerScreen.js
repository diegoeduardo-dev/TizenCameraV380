"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});

    let liveCanvas;

    function createLiveCanvas() {
        liveCanvas = document.createElement("canvas");
        liveCanvas.className = "viewer-canvas";
        return liveCanvas;
    }
    function createStatusBadge(viewer) {
        const { createBadge } = app.chrome;
        const { t } = app.i18n;
        if (viewer.phase === "live") {
            return [
                createBadge(t("badge.live"), "live", true, true),
            ];
        }
        if (viewer.phase === "reconnecting") {
            return [createBadge(t("badge.reconnecting"), "warn", true, true)];
        }
        if (viewer.phase === "error") {
            const label = viewer.errorCode === "auth-error"
                ? t("badge.loginRequired")
                : viewer.errorCode === "backend-unavailable"
                    ? t("badge.backendUnavailable")
                    : t("badge.connectionError");
            return [createBadge(label, "error", true, false)];
        }
        return [createBadge(t("badge.connecting"), "warn", true, true)];
    }

    function createStateOverlay(camera, viewer, actions) {
        const { el, createButton } = app.chrome;
        const { t, resolveCameraName } = app.i18n;
        const cameraName = resolveCameraName(camera);
        const meta = t("common.deviceIdValue", { id: camera.deviceId }) + " · " + camera.ip;

        if (viewer.phase === "live") {
            return null;
        }

        if (viewer.phase === "loading") {
            return el("section", { className: "viewer-state-layer", role: "status", "aria-live": "polite" }, [
                app.icons.create("wifi", "icon-lg"),
                el("h2", { className: "viewer-state-title", text: t("viewer.loadingTitle") }),
                el("p", { className: "viewer-state-copy", text: t(viewer.stepKey || "viewer.stepConnecting") }),
                el("div", { className: "skeleton-bar-group", "aria-hidden": "true" }, [
                    el("div", { className: "skeleton-bar" }),
                    el("div", { className: "skeleton-bar skeleton-bar-short" })
                ]),
                el("p", { className: "viewer-state-meta", text: cameraName + " · " + meta }),
                el("div", { className: "viewer-state-actions" }, [
                    createButton({
                        label: t("viewer.cancelAndGoBack"),
                        icon: "back",
                        variant: "secondary",
                        focusId: "viewer-loading-back",
                        defaultFocus: true,
                        onClick: actions.goBack
                    })
                ])
            ]);
        }

        if (viewer.phase === "reconnecting") {
            return el("section", { className: "viewer-state-layer", role: "status", "aria-live": "polite" }, [
                app.icons.create("refresh", "icon-lg"),
                el("h2", { className: "viewer-state-title", text: t("viewer.reconnectingTitle") }),
                el("p", {
                    className: "viewer-state-copy",
                    text: t(viewer.stepKey || "viewer.stepReconnecting")
                }),
                el("div", { className: "skeleton-bar-group", "aria-hidden": "true" }, [
                    el("div", { className: "skeleton-bar" }),
                    el("div", { className: "skeleton-bar skeleton-bar-short" })
                ]),
                el("div", { className: "viewer-state-actions" }, [
                    createButton({
                        label: t("viewer.tryAgain"),
                        icon: "refresh",
                        variant: "primary",
                        focusId: "viewer-reconnect-retry",
                        defaultFocus: true,
                        onClick: actions.retry
                    }),
                    createButton({
                        label: t("viewer.backToCameras"),
                        icon: "back",
                        variant: "secondary",
                        focusId: "viewer-reconnect-back",
                        onClick: actions.goBack
                    })
                ])
            ]);
        }

        const authPrimary = viewer.errorCode === "auth-error";
        const errorButtons = authPrimary
            ? [
                createButton({
                    label: t("viewer.updateCameraLogin"),
                    icon: "lock",
                    variant: "primary",
                    focusId: "viewer-error-login",
                    defaultFocus: true,
                    onClick: actions.openLogin
                }),
                createButton({
                    label: t("viewer.tryAgain"),
                    icon: "refresh",
                    variant: "secondary",
                    focusId: "viewer-error-retry",
                    onClick: actions.retry
                }),
                createButton({
                    label: t("viewer.backToCameras"),
                    icon: "back",
                    variant: "ghost",
                    focusId: "viewer-error-back",
                    onClick: actions.goBack
                })
            ]
            : [
                createButton({
                    label: t("viewer.tryAgain"),
                    icon: "refresh",
                    variant: "primary",
                    focusId: "viewer-error-retry",
                    defaultFocus: true,
                    onClick: actions.retry
                }),
                createButton({
                    label: t("cameras.cameraLogin"),
                    icon: "lock",
                    variant: "secondary",
                    focusId: "viewer-error-login",
                    onClick: actions.openLogin
                }),
                createButton({
                    label: t("viewer.backToCameras"),
                    icon: "back",
                    variant: "ghost",
                    focusId: "viewer-error-back",
                    onClick: actions.goBack
                })
            ];

        const errorTitle = viewer.errorTitleKey ? t(viewer.errorTitleKey) : t("viewer.errorFallbackTitle");
        const errorMessage = formatViewerErrorMessage(viewer);

        return el("section", { className: "viewer-state-layer", role: "alert" }, [
            app.icons.create("alert", "icon-lg"),
            el("h2", { id: "viewer-error-title", className: "viewer-state-title", text: errorTitle }),
            el("p", { id: "viewer-error-copy", className: "viewer-state-copy", text: errorMessage }),
            el("p", { className: "viewer-state-meta", text: cameraName + " · " + meta }),
            el("div", { className: "viewer-state-actions" }, errorButtons)
        ]);
    }

    function render(container, state, actions) {
        const { el, createButton, formatTime, formatDate } = app.chrome;
        const { t, resolveCameraName } = app.i18n;
        const camera = app.store.getCameraById(state.activeCameraId);
        if (!camera) {
            actions.goBack();
            return;
        }

        const viewer = state.viewer;
        const now = new Date();
        const hudHidden = state.hudHidden && viewer.phase === "live";
        const cameraName = resolveCameraName(camera);

        const stageChildren = [];
        if (liveCanvas && (viewer.phase === "live" || viewer.phase === "reconnecting")) {
            liveCanvas.setAttribute("aria-label", t("viewer.liveCanvasAria"));
            liveCanvas.classList.toggle("viewer-canvas-dimmed", viewer.phase === "reconnecting");
            stageChildren.push(el("div", { className: "viewer-canvas-frame" }, [liveCanvas]));
        }

        const overlayState = createStateOverlay(camera, viewer, actions);
        if (overlayState) {
            stageChildren.push(overlayState);
        }

        const topHud = el(
            "header",
            {
                className: "viewer-hud-top",
                "data-focus-hidden": hudHidden ? "true" : null
            },
            [
                el("div", { className: "viewer-hud-identity" }, [
                    el("h1", { className: "viewer-camera-title", text: cameraName }),
                    ...createStatusBadge(viewer, false)
                ]),
                el("div", { className: "viewer-clock-group" }, [
                    el("span", {
                        className: "viewer-clock-time tabular",
                        "data-clock": "hms",
                        text: formatTime(now, true)
                    }),
                    el("span", {
                        className: "viewer-clock-date tabular",
                        "data-clock": "date",
                        text: formatDate(now)
                    })
                ])
            ]
        );

        const soundLabel = !viewer.audioAvailable
            ? t("viewer.audioUnavailable")
            : state.muted
                ? t("viewer.muted")
                : t("viewer.soundOn");
        const soundIcon = !viewer.audioAvailable || state.muted ? "volumeMuted" : "volumeOn";

        const controlButtons = [
            createButton({
                label: t("viewer.backToCameras"),
                icon: "back",
                variant: "secondary",
                size: "sm",
                focusId: "viewer-hud-back",
                defaultFocus: viewer.phase === "live",
                onClick: actions.goBack
            }),
            createButton({
                label: t("viewer.hideOverlay"),
                icon: "overlay",
                variant: "ghost",
                size: "sm",
                focusId: "viewer-hud-hide",
                disabled: viewer.phase !== "live",
                onClick: actions.hideHud
            }),
            createButton({
                label: soundLabel,
                icon: soundIcon,
                variant: state.muted || !viewer.audioAvailable ? "ghost" : "secondary",
                size: "sm",
                focusId: "viewer-hud-mute",
                disabled: !viewer.audioAvailable,
                onClick: actions.toggleMute
            }),
            createButton({
                label: t("viewer.reconnect"),
                icon: "refresh",
                variant: "ghost",
                size: "sm",
                focusId: "viewer-hud-retry",
                onClick: actions.retry
            }),

        ];

        const bottomChildren = [el("div", { className: "viewer-controls-row" }, controlButtons)];


        const bottomHud = el(
            "footer",
            {
                className: "viewer-hud-bottom",
                "data-focus-hidden": hudHidden ? "true" : null
            },
            bottomChildren
        );

        const screenChildren = [
            el("div", { className: "viewer-stage" }, stageChildren),
            topHud,
            bottomHud
        ];

        if (hudHidden) {
            screenChildren.push(
                el("div", {
                    className: "viewer-hidden-pill",
                    text: t("viewer.hiddenPill")
                })
            );
        }

        container.replaceChildren(
            el("div", { className: hudHidden ? "viewer-screen is-hud-hidden" : "viewer-screen" }, screenChildren)
        );
    }

    function formatViewerErrorMessage(viewer) {
        if (!viewer || !viewer.errorMessageKey) {
            return "";
        }
        if (viewer.errorDetailKey) {
            return app.i18n.t(viewer.errorMessageKey, {
                reason: app.i18n.t(viewer.errorDetailKey)
            });
        }
        return app.i18n.t(viewer.errorMessageKey);
    }

    app.viewerScreen = {
        render,
        createLiveCanvas
    };
})();
