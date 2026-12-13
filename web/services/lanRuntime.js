"use strict";

(function () {
    const app = window.TizenCameraV380;
    const text = new TextDecoder();
    const aborted = Symbol("aborted");
    let connection = null;
    let rust;

    function transportConnection() {
        if (connection && connection.transport && !connection.transport.usable) {
            connection = null;
        }
        if (!connection) {
            const entry = { transport: null, promise: null };
            entry.promise = app.transport.create().then((transport) => {
                entry.transport = transport;
                return transport;
            }, (error) => {
                if (connection === entry) {
                    connection = null;
                }
                throw error;
            });
            connection = entry;
        }
        return connection.promise;
    }

    async function open() {
        const runtime = await app.wasmRuntime.start();
        if (runtime.exports.v380_abi_version?.() !== 1) {
            const error = new Error("The V380 runtime is unavailable.");
            error.runtimeCode = "wasm-incompatible-abi";
            throw error;
        }
        rust = runtime.exports;
        return { rust, transport: await transportConnection() };
    }

    function unlessAborted(promise, signal) {
        return new Promise((resolve, reject) => {
            const onAbort = () => resolve(aborted);
            promise.then((value) => {
                signal.removeEventListener("abort", onAbort);
                resolve(value);
            }, (error) => {
                signal.removeEventListener("abort", onAbort);
                if (signal.aborted) {
                    resolve(aborted);
                } else {
                    reject(error);
                }
            });
            if (signal.aborted) {
                resolve(aborted);
            } else {
                signal.addEventListener("abort", onAbort, { once: true });
            }
        });
    }

    function view(pointer, length) {
        return new Uint8Array(rust.memory.buffer, pointer, length);
    }

    function check(result) {
        if (result < 0 && result !== -4) {
            const error = new Error("The V380 runtime rejected the operation.");
            error.runtimeResult = result;
            throw error;
        }
        return result;
    }

    function allocate(input, use) {
        const length = typeof input === "number" ? input : input.length;
        if (length === 0) {
            return use(0);
        }
        const pointer = rust.v380_alloc(length);
        if (!pointer) {
            throw new Error("Could not allocate V380 runtime memory.");
        }
        try {
            if (typeof input !== "number") {
                view(pointer, length).set(input);
            }
            return use(pointer);
        } finally {
            view(pointer, length).fill(0);
            rust.v380_free(pointer, length);
        }
    }

    function output(capacity, use) {
        return allocate(capacity, (pointer) => {
            const length = check(use(pointer));
            if (length < 0 || length > capacity) {
                throw new Error("The V380 runtime returned an invalid buffer.");
            }
            return view(pointer, length).slice();
        });
    }

    function randomBytes() {
        return crypto.getRandomValues(new Uint8Array(16));
    }

    function ipAddress(bytes) {
        return Array.from(bytes).join(".");
    }

    function ipv4(host) {
        if (!/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)) {
            return null;
        }
        const numbers = host.split(".").map(Number);
        return numbers.every((octet) => octet <= 255) ? Uint8Array.from(numbers) : null;
    }

    function probe(kind) {
        const payload = allocate(randomBytes(), (seed) =>
            output(1472, (pointer) => rust.v380_probe_encode(kind, seed, pointer, 1472)));
        const target = output(8, (pointer) => rust.v380_probe_target(kind, pointer));
        const ports = new DataView(target.buffer);
        return {
            mode: kind === 1 ? "broadcast" : "multicast",
            destinations: [{ host: ipAddress(target.subarray(0, 4)), port: ports.getUint16(4, true) }],
            localPort: ports.getUint16(6, true),
            payload,
            timeoutMs: 2200,
            sendCount: 2
        };
    }

    function candidate(record) {
        const isV380 = record[1] === 1;
        const ip = ipAddress(record.subarray(3, 7));
        const flags = record[2];
        const fields = [];
        let cursor = 23;
        for (let field = 3; field <= 6; field += 1) {
            if (flags & (1 << field)) {
                const length = record[cursor++];
                fields.push(text.decode(record.subarray(cursor, cursor + length)));
                cursor += length;
            } else {
                fields.push("");
            }
        }
        const deviceId = flags & 1 ? String(new DataView(record.buffer).getUint32(9, true)) : "";
        const identity = fields[0];
        const mac = flags & 2 ? Array.from(record.subarray(13, 19)).join("-") : "";
        return {
            ip,
            deviceId,
            identity,
            suggestedName: fields[2] || fields[3],
            protocol: isV380 ? "V380" : "ONVIF",
            discoveryKey: isV380 ? "v380-" + (mac || ip + "-" + deviceId) : "onvif-" + (identity || ip)
        };
    }

    async function discover(signal) {
        if (signal.aborted) {
            return [];
        }
        const opened = await unlessAborted(open(), signal);
        if (opened === aborted || signal.aborted) {
            return [];
        }
        const { transport } = opened;
        const handle = check(rust.v380_discovery_new());
        try {
            const results = await unlessAborted(Promise.allSettled([1, 2].map((kind) =>
                transport.udpExchange(Object.assign(probe(kind), { signal })))), signal);
            if (results === aborted || signal.aborted) {
                return [];
            }
            const batches = results.filter((result) => result.status === "fulfilled");
            if (batches.length === 0) {
                throw results[0].reason;
            }
            for (const { value } of batches) {
                for (const datagram of value.datagrams) {
                    const address = ipv4(datagram.address);
                    if (address) {
                        allocate(address, (ip) => allocate(datagram.data, (payload) =>
                            check(rust.v380_discovery_feed(handle, ip, datagram.port, payload, datagram.data.length))));
                    }
                }
            }
            const cameras = new Map();
            const count = check(rust.v380_discovery_count(handle));
            for (let index = 0; index < count; index += 1) {
                const item = candidate(output(1100, (pointer) =>
                    rust.v380_discovery_get(handle, index, pointer, 1100)));
                const known = cameras.get(item.ip);
                if (!known) {
                    cameras.set(item.ip, item);
                } else {
                    const v380 = item.protocol === "V380" ? item : known;
                    cameras.set(item.ip, Object.assign({}, v380, {
                        identity: item.identity || known.identity,
                        suggestedName: item.suggestedName || known.suggestedName
                    }));
                }
            }
            return Array.from(cameras.values());
        } finally {
            rust.v380_discovery_free(handle);
        }
    }

    app.lanRuntime = { open, check, allocate, output, randomBytes, ipv4, ipAddress, view, discover };
})();
