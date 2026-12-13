"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { FakeNative } = require("./fakeNative.js");

const TRANSPORT_DIR = path.resolve(__dirname, "../../web/transport");

function evaluate(source, scope, label) {
    const runner = new Function("self", "importScripts", "module", "exports", "require", source + "\n//# sourceURL=" + label);
    runner.call(scope, scope, (...urls) => scope.importScripts(...urls), undefined, undefined, undefined);
}

function createWorkerScope(options) {
    const channel = new MessageChannel();
    const native = options.native || new FakeNative({ realTime: true });
    const scope = {
        MessageChannel,
        AbortController,
        URL,
        performance,
        console,
        setTimeout,
        clearTimeout,
        postMessage: (message, transfer) => channel.port1.postMessage(message, transfer),
        onmessage: null
    };

    scope.importScripts = (...urls) => {
        for (const url of urls) {
            const name = path.basename(url);
            if (name === "transportNativeBridge.js") {
                scope.TizenCameraTransportBridge = { createEmscriptenNative: () => native };
            } else if (name === "tizenCameraSockets.js") {
                if (options.missingNative) {
                    throw new Error("Failed to load " + url);
                }
                scope.createTizenCameraSocketModule = (config) => {
                    setImmediate(() => config.onRuntimeInitialized());
                    return config;
                };
            } else {
                evaluate(fs.readFileSync(path.join(TRANSPORT_DIR, name), "utf8"), scope, name);
            }
        }
    };
    if (!options.withoutSockets) {
        scope.tizentvwasm = {};
    }

    channel.port1.onmessage = (event) => {
        if (scope.onmessage) {
            scope.onmessage(event);
        }
    };
    evaluate(fs.readFileSync(path.join(TRANSPORT_DIR, "transportWorker.js"), "utf8"), scope, "transportWorker.js");
    return { scope, channel, native };
}

function installFakeWorker(options) {
    const created = [];
    globalThis.Worker = class FakeWorker {
        constructor() {
            const parts = createWorkerScope(options);
            this.parts = parts;
            this.native = parts.native;
            this.terminated = false;
            created.push(this);
        }

        postMessage(message, transfer) {
            this.parts.channel.port2.postMessage(message, transfer);
        }

        set onmessage(handler) {
            this.parts.channel.port2.onmessage = handler;
        }

        set onerror(handler) {
            this.errorHandler = handler;
        }

        start() {}

        terminate() {
            this.terminated = true;
            this.parts.channel.port1.close();
            this.parts.channel.port2.close();
        }
    };
    return created;
}

module.exports = { installFakeWorker };
