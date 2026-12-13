"use strict";

const { createTransportCore } = require("../../web/transport/transportCore.js");
const { FakeNative } = require("./fakeNative.js");

const STEP_LIMIT = 200000;

function createHarness(options) {
    const native = (options && options.native) || new FakeNative();
    const core = createTransportCore(Object.assign({
        native,
        now: () => native.now(),
        delay: (callback, delayMs) => native.delay(callback, delayMs),
        pollSliceMs: 5,
        allowLoopback: false
    }, options && options.core));

    let outstanding = 0;
    let driving = false;

    function drive() {
        if (driving) {
            return;
        }
        driving = true;
        let steps = 0;
        const step = () => {
            if (outstanding === 0) {
                driving = false;
                return;
            }
            steps += 1;
            if (steps > STEP_LIMIT) {
                driving = false;
                throw new Error("Virtual clock driver exceeded its step limit.");
            }
            native.advance();
            setImmediate(step);
        };
        setImmediate(step);
    }

    function openSession() {
        const waiting = new Map();
        let nextId = 1;
        const session = core.createSession((message) => {
            if (message.kind !== "response") {
                return;
            }
            const entry = waiting.get(message.id);
            if (entry) {
                waiting.delete(message.id);
                outstanding -= 1;
                entry(message);
            }
        });

        function call(op, args, abortController) {
            const id = nextId;
            nextId += 1;
            if (abortController) {
                abortController.signal.addEventListener("abort", () => session.handle({ kind: "cancel", id }), { once: true });
            }
            outstanding += 1;
            const reply = new Promise((resolve) => waiting.set(id, resolve));
            session.handle({ kind: "request", id, op, args });
            drive();
            return reply;
        }

        async function ok(op, args, abortController) {
            const message = await call(op, args, abortController);
            if (!message.ok) {
                const error = new Error(message.error.code + ": " + message.error.message);
                error.code = message.error.code;
                throw error;
            }
            return message.result;
        }

        return { session, call, ok };
    }

    return { native, core, openSession };
}

module.exports = { createHarness };
