"use strict";

(function () {
    const app = (window.TizenCameraV380 = window.TizenCameraV380 || {});
    const ALIAS_PREFIX = "tizen_camera_v380_pw_";

    let queue = Promise.resolve();

    function keyManager() {
        try {
            const api = window.tizen && window.tizen.keymanager;
            if (api && typeof api.saveData === "function" && typeof api.getData === "function") {
                return api;
            }
        } catch (error) {
            return null;
        }
        return null;
    }

    function aliasName(cameraId) {
        return ALIAS_PREFIX + String(cameraId).replace(/[^A-Za-z0-9_-]/g, "_");
    }

    function isAvailable() {
        return keyManager() !== null;
    }

    function load(cameraId) {
        const api = keyManager();
        if (!api) {
            return "";
        }
        try {
            const value = api.getData({ name: aliasName(cameraId) });
            return typeof value === "string" ? value : "";
        } catch (error) {
            if (!error || error.name !== "NotFoundError") {
                console.warn("Could not read the saved camera password.", error && error.name);
            }
            return "";
        }
    }

    function removeNow(api, alias) {
        try {
            api.removeData({ name: alias });
        } catch (error) {
            if (!error || error.name !== "NotFoundError") {
                console.warn("Could not remove the saved camera password.", error && error.name);
            }
        }
    }

    function enqueue(task) {
        queue = queue.then(task, task);
        return queue;
    }

    function save(cameraId, password) {
        const api = keyManager();
        const value = String(password || "");
        if (!api || value === "") {
            return Promise.resolve(false);
        }
        const alias = aliasName(cameraId);
        return enqueue(() => new Promise((resolve) => {
            try {
                removeNow(api, alias);
                api.saveData(alias, value, null,
                    () => resolve(true),
                    (error) => {
                        console.warn("Could not save the camera password.", error && error.name);
                        resolve(false);
                    });
            } catch (error) {
                console.warn("Could not save the camera password.", error && error.name);
                resolve(false);
            }
        }));
    }

    function remove(cameraId) {
        const api = keyManager();
        if (!api) {
            return Promise.resolve();
        }
        const alias = aliasName(cameraId);
        return enqueue(() => {
            removeNow(api, alias);
        });
    }

    app.secretStore = { isAvailable, load, save, remove };
})();
