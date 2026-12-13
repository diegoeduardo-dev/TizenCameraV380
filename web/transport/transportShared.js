"use strict";

(function (root, factory) {
    const shared = factory();
    root.TizenCameraTransportShared = shared;
    if (typeof module === "object" && module.exports) {
        module.exports = shared;
    }
})(typeof self !== "undefined" ? self : globalThis, function () {
    const LIMITS = Object.freeze({
        connectTimeoutDefaultMs: 5000,
        connectTimeoutMaxMs: 30000,
        readBytesDefault: 16384,
        readBytesMax: 65536,
        writeBytesMax: 1048576,
        udpPayloadMax: 1472,
        udpDestinationsMax: 4,
        udpTimeoutDefaultMs: 2500,
        udpTimeoutMaxMs: 15000,
        udpDatagramsDefault: 16,
        udpDatagramsMax: 128,
        udpSendCountMax: 5,
        udpSendIntervalDefaultMs: 250,
        udpSendIntervalMaxMs: 2000,
        udpMulticastTtlMax: 8,
        udpReceiveBytes: 16384,
        socketsMax: 32,
        pollSliceDefaultMs: 5,
        pollSliceMinMs: 1,
        pollSliceMaxMs: 100,
        initTimeoutDefaultMs: 8000,
        requestOverheadDefaultMs: 2000,
        controlDeadlineDefaultMs: 3000,
        cancelGraceDefaultMs: 1000,
        teardownDefaultMs: 500,
        timingMinMs: 10,
        timingMaxMs: 60000
    });

    const ERROR_CODES = Object.freeze([
        "aborted",
        "timeout",
        "closed",
        "connection-refused",
        "unreachable",
        "connection-reset",
        "permission-denied",
        "address-not-allowed",
        "invalid-argument",
        "limit-exceeded",
        "address-in-use",
        "native-unavailable",
        "sockets-unavailable",
        "worker-failed",
        "worker-timeout",
        "socket-error"
    ]);

    class TransportError extends Error {
        constructor(code, message, details) {
            super(message || code);
            this.name = code === "aborted" ? "AbortError" : "TransportError";
            this.code = code;
            this.errno = details && typeof details.errno === "number" ? details.errno : null;
            this.operation = details && details.operation ? details.operation : "";
        }
    }

    function serializeError(error, fallbackOperation) {
        if (error instanceof TransportError) {
            return {
                code: error.code,
                message: error.message,
                errno: error.errno,
                operation: error.operation || fallbackOperation || ""
            };
        }
        return {
            code: "socket-error",
            message: error && error.message ? String(error.message) : "Unexpected transport failure.",
            errno: null,
            operation: fallbackOperation || ""
        };
    }

    function deserializeError(wire) {
        const code = wire && ERROR_CODES.includes(wire.code) ? wire.code : "socket-error";
        return new TransportError(code, wire && wire.message, {
            errno: wire ? wire.errno : null,
            operation: wire ? wire.operation : ""
        });
    }

    function invalid(message, operation) {
        return new TransportError("invalid-argument", message, { operation });
    }

    function parseIpv4(text) {
        if (typeof text !== "string") {
            return null;
        }
        const parts = text.split(".");
        if (parts.length !== 4) {
            return null;
        }
        let value = 0;
        for (const part of parts) {
            if (!/^(0|[1-9][0-9]{0,2})$/.test(part)) {
                return null;
            }
            const octet = Number(part);
            if (octet > 255) {
                return null;
            }
            value = value * 256 + octet;
        }
        return value;
    }

    function formatIpv4(value) {
        return [
            Math.floor(value / 16777216) % 256,
            Math.floor(value / 65536) % 256,
            Math.floor(value / 256) % 256,
            value % 256
        ].join(".");
    }

    function inRange(value, base, prefixLength) {
        const size = Math.pow(2, 32 - prefixLength);
        return value >= base && value < base + size;
    }

    function isLocalUnicast(value, allowLoopback) {
        if (inRange(value, parseIpv4("10.0.0.0"), 8)) {
            return true;
        }
        if (inRange(value, parseIpv4("172.16.0.0"), 12)) {
            return true;
        }
        if (inRange(value, parseIpv4("192.168.0.0"), 16)) {
            return true;
        }
        if (inRange(value, parseIpv4("169.254.0.0"), 16)) {
            return true;
        }
        return Boolean(allowLoopback) && inRange(value, parseIpv4("127.0.0.0"), 8);
    }

    function isAllowedMulticast(value) {
        return inRange(value, parseIpv4("224.0.0.0"), 24) || inRange(value, parseIpv4("239.0.0.0"), 8);
    }

    function isAllowedBroadcast(value, allowLoopback) {
        return value === parseIpv4("255.255.255.255") || isLocalUnicast(value, allowLoopback);
    }

    function requireInteger(value, name, minimum, maximum, operation) {
        if (!Number.isInteger(value) || value < minimum || value > maximum) {
            throw invalid(name + " must be an integer between " + minimum + " and " + maximum + ".", operation);
        }
        return value;
    }

    function optionalInteger(value, fallback, name, minimum, maximum, operation) {
        if (value === undefined || value === null) {
            return fallback;
        }
        return requireInteger(value, name, minimum, maximum, operation);
    }

    function requireObject(value, operation) {
        if (value === null || typeof value !== "object") {
            throw invalid("Options object is required.", operation);
        }
        return value;
    }

    function validateHostPort(host, port, allowLoopback, operation, predicate) {
        const hostNumber = parseIpv4(host);
        if (hostNumber === null) {
            throw invalid("host must be an IPv4 address literal.", operation);
        }
        requireInteger(port, "port", 1, 65535, operation);
        if (!predicate(hostNumber, allowLoopback)) {
            throw new TransportError("address-not-allowed", "Address is outside the allowed local network ranges.", { operation });
        }
        return { host: formatIpv4(hostNumber), hostNumber, port };
    }

    function validateTcpConnect(options, policy) {
        requireObject(options, "tcpConnect");
        const target = validateHostPort(options.host, options.port, policy.allowLoopback, "tcpConnect", isLocalUnicast);
        target.timeoutMs = optionalInteger(
            options.timeoutMs,
            LIMITS.connectTimeoutDefaultMs,
            "timeoutMs",
            1,
            LIMITS.connectTimeoutMaxMs,
            "tcpConnect"
        );
        return target;
    }

    function validateTcpRead(options) {
        const source = options === undefined || options === null ? {} : requireObject(options, "tcpRead");
        return {
            maxBytes: optionalInteger(source.maxBytes, LIMITS.readBytesDefault, "maxBytes", 1, LIMITS.readBytesMax, "tcpRead"),
            timeoutMs: optionalInteger(source.timeoutMs, null, "timeoutMs", 1, 3600000, "tcpRead")
        };
    }

    function toBytes(data, operation) {
        if (data instanceof Uint8Array) {
            return data;
        }
        if (data instanceof ArrayBuffer) {
            return new Uint8Array(data);
        }
        if (ArrayBuffer.isView(data)) {
            return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
        }
        throw invalid("data must be a Uint8Array or ArrayBuffer.", operation);
    }

    function validateTcpWrite(data, options) {
        const bytes = toBytes(data, "tcpWrite");
        if (bytes.byteLength > LIMITS.writeBytesMax) {
            throw new TransportError("limit-exceeded", "Write exceeds " + LIMITS.writeBytesMax + " bytes.", { operation: "tcpWrite" });
        }
        const source = options === undefined || options === null ? {} : requireObject(options, "tcpWrite");
        return {
            bytes,
            timeoutMs: optionalInteger(source.timeoutMs, null, "timeoutMs", 1, 3600000, "tcpWrite")
        };
    }

    function validateUdpExchange(options, policy) {
        requireObject(options, "udpExchange");
        if (options.mode !== "multicast" && options.mode !== "broadcast") {
            throw invalid("mode must be multicast or broadcast.", "udpExchange");
        }
        if (!Array.isArray(options.destinations) || options.destinations.length < 1 || options.destinations.length > LIMITS.udpDestinationsMax) {
            throw invalid("destinations must hold between 1 and " + LIMITS.udpDestinationsMax + " entries.", "udpExchange");
        }
        const predicate = options.mode === "multicast" ? isAllowedMulticast : isAllowedBroadcast;
        const destinations = options.destinations.map((entry) => {
            requireObject(entry, "udpExchange");
            return validateHostPort(entry.host, entry.port, policy.allowLoopback, "udpExchange", predicate);
        });
        const payload = toBytes(options.payload, "udpExchange");
        if (payload.byteLength < 1 || payload.byteLength > LIMITS.udpPayloadMax) {
            throw invalid("payload must hold between 1 and " + LIMITS.udpPayloadMax + " bytes.", "udpExchange");
        }
        const localPort = optionalInteger(options.localPort, 0, "localPort", 0, 65535, "udpExchange");
        if (localPort !== 0 && localPort < 1024) {
            throw invalid("localPort must be 0 or at least 1024.", "udpExchange");
        }
        return {
            mode: options.mode,
            destinations,
            payload,
            localPort,
            timeoutMs: optionalInteger(options.timeoutMs, LIMITS.udpTimeoutDefaultMs, "timeoutMs", 1, LIMITS.udpTimeoutMaxMs, "udpExchange"),
            maxDatagrams: optionalInteger(options.maxDatagrams, LIMITS.udpDatagramsDefault, "maxDatagrams", 1, LIMITS.udpDatagramsMax, "udpExchange"),
            idleMs: optionalInteger(options.idleMs, null, "idleMs", 1, LIMITS.udpTimeoutMaxMs, "udpExchange"),
            sendCount: optionalInteger(options.sendCount, 1, "sendCount", 1, LIMITS.udpSendCountMax, "udpExchange"),
            sendIntervalMs: optionalInteger(
                options.sendIntervalMs,
                LIMITS.udpSendIntervalDefaultMs,
                "sendIntervalMs",
                1,
                LIMITS.udpSendIntervalMaxMs,
                "udpExchange"
            ),
            multicastTtl: optionalInteger(options.multicastTtl, 1, "multicastTtl", 1, LIMITS.udpMulticastTtlMax, "udpExchange")
        };
    }

    function validatePollSlice(value) {
        return optionalInteger(
            value,
            LIMITS.pollSliceDefaultMs,
            "pollSliceMs",
            LIMITS.pollSliceMinMs,
            LIMITS.pollSliceMaxMs,
            "create"
        );
    }

    function validateTiming(options, operation) {
        const source = options || {};
        const field = (name, fallback) =>
            optionalInteger(source[name], fallback, name, LIMITS.timingMinMs, LIMITS.timingMaxMs, operation);
        return {
            initTimeoutMs: field("initTimeoutMs", LIMITS.initTimeoutDefaultMs),
            requestOverheadMs: field("requestOverheadMs", LIMITS.requestOverheadDefaultMs),
            controlDeadlineMs: field("controlDeadlineMs", LIMITS.controlDeadlineDefaultMs),
            cancelGraceMs: field("cancelGraceMs", LIMITS.cancelGraceDefaultMs),
            teardownMs: field("teardownMs", LIMITS.teardownDefaultMs)
        };
    }

    return {
        LIMITS,
        ERROR_CODES,
        TransportError,
        serializeError,
        deserializeError,
        parseIpv4,
        formatIpv4,
        isLocalUnicast,
        isAllowedMulticast,
        isAllowedBroadcast,
        validateTcpConnect,
        validateTcpRead,
        validateTcpWrite,
        validateUdpExchange,
        validatePollSlice,
        validateTiming
    };
});
