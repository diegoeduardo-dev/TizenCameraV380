"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const WEB = path.resolve(__dirname, "../../web");
const SECRET_STORE = fs.readFileSync(path.join(WEB, "services/secretStore.js"), "utf8");
const STORE = fs.readFileSync(path.join(WEB, "state/store.js"), "utf8");

function sleep(milliseconds) {
    return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function createLocalStorage(initial) {
    const data = new Map(Object.entries(initial || {}));
    return {
        data,
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => { data.set(key, String(value)); },
        removeItem: (key) => { data.delete(key); }
    };
}

function createKeyManager() {
    const items = new Map();
    function notFound() {
        const error = new Error("not found");
        error.name = "NotFoundError";
        return error;
    }
    return {
        items,
        saveData(name, raw, password, onSuccess, onError) {
            setTimeout(() => {
                if (items.has(name)) {
                    onError({ name: "UnknownError" });
                    return;
                }
                items.set(name, raw);
                onSuccess();
            }, 2);
        },
        getData(alias) {
            if (!items.has(alias.name)) {
                throw notFound();
            }
            return items.get(alias.name);
        },
        removeData(alias) {
            if (!items.has(alias.name)) {
                throw notFound();
            }
            items.delete(alias.name);
        }
    };
}

function launch(persistent) {
    const window = {
        localStorage: persistent.localStorage,
        TizenCameraV380: { i18n: { getLanguage: () => "en" } }
    };
    if (persistent.keyManager) {
        window.tizen = { keymanager: persistent.keyManager };
    }
    new Function("window", SECRET_STORE)(window);
    new Function("window", STORE)(window);
    return window.TizenCameraV380;
}

const KEY = "tizen_camera_v380.cameras.v1";

function login(app, password) {
    return app.store.upsertCamera({
        name: "Front",
        deviceId: "123",
        ip: "192.168.1.9",
        username: "admin",
        password
    });
}

test("password survives a restart and is never written to localStorage", async () => {
    const persistent = { localStorage: createLocalStorage(), keyManager: createKeyManager() };
    const first = launch(persistent);
    const camera = login(first, "s3cret-pass");
    await sleep(20);

    assert.equal(persistent.localStorage.getItem(KEY).includes("s3cret-pass"), false);
    assert.equal(persistent.localStorage.getItem(KEY).includes("password"), false);

    const second = launch(persistent);
    const restored = second.store.getCameraById(camera.id);
    assert.equal(restored.password, "s3cret-pass");
    assert.equal(restored.ip, "192.168.1.9");
});

test("changing the password replaces the saved one", async () => {
    const persistent = { localStorage: createLocalStorage(), keyManager: createKeyManager() };
    const first = launch(persistent);
    const camera = login(first, "old-pass");
    await sleep(20);
    first.store.upsertCamera(Object.assign({}, camera, { password: "new-pass" }));
    await sleep(20);
    first.store.upsertCamera(Object.assign({}, camera, { password: "newer-pass" }));
    await sleep(20);

    const second = launch(persistent);
    assert.equal(second.store.getCameraById(camera.id).password, "newer-pass");
    assert.equal(persistent.keyManager.items.size, 1);
});

test("removing a camera removes its saved password", async () => {
    const persistent = { localStorage: createLocalStorage(), keyManager: createKeyManager() };
    const first = launch(persistent);
    const camera = login(first, "pass-to-remove");
    await sleep(20);
    assert.equal(persistent.keyManager.items.size, 1);

    first.store.removeCamera(camera.id);
    await sleep(20);
    assert.equal(persistent.keyManager.items.size, 0);
});

test("a plain-text password left in localStorage is moved to the secret store", async () => {
    const legacy = [{
        id: "cam-legacy-1", name: "Legacy", deviceId: "9", ip: "192.168.1.7",
        username: "admin", password: "plain-legacy", aspectRatio: "1:1"
    }];
    const persistent = {
        localStorage: createLocalStorage({ [KEY]: JSON.stringify(legacy) }),
        keyManager: createKeyManager()
    };
    const first = launch(persistent);
    await sleep(20);

    assert.equal(first.store.getCameraById("cam-legacy-1").password, "plain-legacy");
    assert.equal(persistent.localStorage.getItem(KEY).includes("plain-legacy"), false);

    const second = launch(persistent);
    assert.equal(second.store.getCameraById("cam-legacy-1").password, "plain-legacy");
});

test("without a Key Manager the password stays in memory and is not persisted", async () => {
    const persistent = { localStorage: createLocalStorage(), keyManager: null };
    const first = launch(persistent);
    const camera = login(first, "memory-only");
    await sleep(10);

    assert.equal(first.store.getCameraById(camera.id).password, "memory-only");
    assert.equal(persistent.localStorage.getItem(KEY).includes("memory-only"), false);

    const second = launch(persistent);
    assert.equal(second.store.getCameraById(camera.id).password, "");
});

test("an empty password is never sent to the Key Manager", async () => {
    const persistent = { localStorage: createLocalStorage(), keyManager: createKeyManager() };
    const first = launch(persistent);
    login(first, "");
    await sleep(10);
    assert.equal(persistent.keyManager.items.size, 0);
});

test("a Key Manager failure does not break saving the camera", async () => {
    const keyManager = createKeyManager();
    keyManager.saveData = (name, raw, password, onSuccess, onError) => onError({ name: "UnknownError" });
    keyManager.getData = () => { throw Object.assign(new Error("boom"), { name: "UnknownError" }); };
    const persistent = { localStorage: createLocalStorage(), keyManager };
    const first = launch(persistent);
    const camera = login(first, "will-not-persist");
    await sleep(10);

    assert.equal(first.store.getCameraById(camera.id).password, "will-not-persist");
    const second = launch(persistent);
    assert.equal(second.store.getCameraById(camera.id).password, "");
    assert.equal(second.store.getCameraById(camera.id).name, "Front");
});
