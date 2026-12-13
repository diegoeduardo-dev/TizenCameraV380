"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const STORAGE_CAMERAS_KEY = "tizen_camera_v380.cameras.v1";
    const STORAGE_MUTED_KEY = "tizen_camera_v380.muted.v1";

    function createId() {
        return "cam-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 7);
    }

    function toPersistedRecord(cam) {
        return {
            id: String(cam.id || createId()),
            name: String(cam.name || "Camera"),
            deviceId: String(cam.deviceId || ""),
            ip: String(cam.ip || ""),
            username: String(cam.username || "admin"),
            aspectRatio: cam.aspectRatio === "16:9" ? "16:9" : "1:1"
        };
    }

    function persistCameras(cameras) {
        try {
            if (cameras.length === 0) {
                window.localStorage.removeItem(STORAGE_CAMERAS_KEY);
                return;
            }
            const serializable = cameras.map(toPersistedRecord);
            window.localStorage.setItem(STORAGE_CAMERAS_KEY, JSON.stringify(serializable));
        } catch (error) {
            console.error("Failed to save camera list:", error);
        }
    }

    function loadSavedCameras() {
        try {
            const raw = window.localStorage.getItem(STORAGE_CAMERAS_KEY);
            if (!raw) {
                return [];
            }
            const parsed = JSON.parse(raw);
            if (!Array.isArray(parsed)) {
                window.localStorage.removeItem(STORAGE_CAMERAS_KEY);
                return [];
            }
            let needsSanitize = false;
            const cleaned = [];
            const migrations = [];
            for (let i = 0; i < parsed.length; i += 1) {
                const entry = parsed[i];
                if (!entry || typeof entry !== "object") {
                    needsSanitize = true;
                    continue;
                }
                const base = toPersistedRecord(entry);
                const legacyPassword = typeof entry.password === "string" ? entry.password : "";
                if (Object.prototype.hasOwnProperty.call(entry, "password")) {
                    needsSanitize = true;
                }
                if (legacyPassword !== "") {
                    migrations.push({ id: base.id, password: legacyPassword });
                }
                cleaned.push(
                    Object.assign({}, base, {
                        password: legacyPassword !== "" ? legacyPassword : app.secretStore.load(base.id)
                    })
                );
            }
            if (needsSanitize) {
                persistCameras(cleaned);
            }
            migrations.forEach((item) => {
                app.secretStore.save(item.id, item.password);
            });
            return cleaned;
        } catch (error) {
            try {
                window.localStorage.removeItem(STORAGE_CAMERAS_KEY);
            } catch (removeError) {
                return [];
            }
            return [];
        }
    }

    function loadMuted() {
        try {
            return window.localStorage.getItem(STORAGE_MUTED_KEY) === "true";
        } catch (error) {
            return false;
        }
    }

    function persistMuted(muted) {
        try {
            window.localStorage.setItem(STORAGE_MUTED_KEY, muted ? "true" : "false");
        } catch (error) {
            return;
        }
    }

    const listeners = new Set();

    const state = {
        screen: "cameras",
        language: app.i18n.getLanguage(),
        languageMenuOpen: false,
        cameras: loadSavedCameras(),
        wasmStatus: {
            state: "loading",
            version: null,
            errorCode: null,
            diagnostic: ""
        },
        discovery: {
            scanning: false,
            available: false,
            items: [],
            selectedKey: null,
            messageKey: ""
        },
        draftCamera: {
            name: "",
            deviceId: "",
            ip: "",
            discoveryIdentity: "",
            aspectRatio: "1:1"
        },
        loginContext: {
            mode: "create",
            returnScreen: "cameras",
            cameraId: null,
            showPassword: false,
            username: "admin",
            password: ""
        },
        activeCameraId: null,
        pendingRemoveId: null,
        muted: loadMuted(),
        hudHidden: false,
        viewer: {
            phase: "loading",
            stepKey: "viewer.stepConnecting",
            errorCode: null,
            errorTitleKey: "",
            errorMessageKey: "",
            errorDetailKey: "",
            audioAvailable: false
        }
    };

    function notify(reason) {
        listeners.forEach((listener) => listener(state, reason));
    }

    function subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    function getCameras() {
        return state.cameras;
    }

    function getCameraById(id) {
        const list = getCameras();
        for (let i = 0; i < list.length; i += 1) {
            if (list[i].id === id) {
                return list[i];
            }
        }
        return null;
    }

    function setWasmStatus(status) {
        state.wasmStatus = Object.assign({}, state.wasmStatus, status);
        notify("wasm");
    }

    function setLanguage(locale) {
        state.language = app.i18n.setLanguage(locale);
        state.languageMenuOpen = false;
        notify("language");
    }

    function setLanguageMenuOpen(open) {
        state.languageMenuOpen = Boolean(open);
        if (state.languageMenuOpen) {
            state.pendingRemoveId = null;
        }
        notify("language-menu");
    }

    function navigate(screen, reason) {
        state.screen = screen;
        state.pendingRemoveId = null;
        state.languageMenuOpen = false;
        if (screen !== "viewer") {
            state.hudHidden = false;
        }
        notify(reason || "navigate");
    }

    function setPendingRemove(cameraId) {
        state.pendingRemoveId = cameraId;
        if (cameraId) {
            state.languageMenuOpen = false;
        }
        notify("pending-remove");
    }

    function updateDraft(patch) {
        state.draftCamera = Object.assign({}, state.draftCamera, patch);
    }

    function resetDraft() {
        state.draftCamera = {
            name: "",
            deviceId: "",
            ip: "",
            discoveryIdentity: "",
            aspectRatio: "1:1"
        };
        state.discovery.selectedKey = null;
        state.discovery.scanning = false;
    }

    function setDiscovery(patch) {
        state.discovery = Object.assign({}, state.discovery, patch);
        notify("discovery");
    }

    function setLoginContext(patch) {
        state.loginContext = Object.assign({}, state.loginContext, patch);
    }

    function upsertCamera(cameraInput) {
        const targetList = state.cameras;
        const existingIndex = cameraInput.id
            ? targetList.findIndex((item) => item.id === cameraInput.id)
            : -1;

        const existing = existingIndex >= 0 ? targetList[existingIndex] : null;
        const record = {
            id: existing ? existing.id : createId(),
            name: String(cameraInput.name || "Camera").trim(),
            deviceId: String(cameraInput.deviceId || "").trim(),
            ip: String(cameraInput.ip || "").trim(),
            username: String(cameraInput.username || "admin").trim() || "admin",
            password: String(cameraInput.password || ""),
            aspectRatio: cameraInput.aspectRatio === "16:9" ? "16:9" : "1:1"
        };

        if (existing) {
            targetList[existingIndex] = Object.assign({}, existing, record);
        } else {
            targetList.push(record);
        }

        if (!existing || existing.password !== record.password) {
            if (record.password) {
                app.secretStore.save(record.id, record.password);
            } else {
                app.secretStore.remove(record.id);
            }
        }

        persistCameras(state.cameras);
        return record;
    }

    function removeCamera(cameraId) {
        const targetList = state.cameras;
        const nextList = targetList.filter((item) => item.id !== cameraId);
        app.secretStore.remove(cameraId);
        state.cameras = nextList;
        persistCameras(state.cameras);
        if (state.activeCameraId === cameraId) {
            state.activeCameraId = null;
        }
        state.pendingRemoveId = null;
        notify("camera-removed");
    }

    function setActiveCamera(cameraId) {
        state.activeCameraId = cameraId;
    }

    function setViewerState(patch) {
        state.viewer = Object.assign({}, state.viewer, patch);
        notify("viewer");
    }

    function toggleMuted() {
        state.muted = !state.muted;
        persistMuted(state.muted);
        notify("muted");
    }

    function setHudHidden(hidden, silent) {
        state.hudHidden = Boolean(hidden);
        if (!silent) {
            notify("hud");
        }
    }

    app.store = {
        state,
        subscribe,
        notify,
        getCameras,
        getCameraById,
        setWasmStatus,
        setLanguage,
        setLanguageMenuOpen,
        navigate,
        setPendingRemove,
        updateDraft,
        resetDraft,
        setDiscovery,
        setLoginContext,
        upsertCamera,
        removeCamera,
        setActiveCamera,
        setViewerState,
        toggleMuted,
        setHudHidden
    };
})();
