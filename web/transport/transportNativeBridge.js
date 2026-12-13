"use strict";

(function (root) {
    const shared = root.TizenCameraTransportShared || (typeof require === "function" ? require("./transportShared.js") : null);
    const { LIMITS } = shared;

    const IO_BUFFER_BYTES = 65536;

    function createEmscriptenNative(module) {
        const ioBuffer = module._malloc(IO_BUFFER_BYTES);
        const addressBuffer = module._malloc(8);
        if (!ioBuffer || !addressBuffer) {
            throw new shared.TransportError("native-unavailable", "Unable to allocate native buffers.", { operation: "create" });
        }

        function view() {
            return new DataView(module.HEAPU8.buffer);
        }

        return {
            abiVersion: () => module._ct_abi_version(),
            sdkVersion: () => module.UTF8ToString(module._ct_sdk_version()),
            lastErrno: () => module._ct_last_errno(),
            tcpOpen: () => module._ct_tcp_open(),
            udpOpen: () => module._ct_udp_open(),
            close: (fd) => module._ct_close(fd),
            bind: (fd, ipv4, port) => module._ct_bind(fd, ipv4 >>> 0, port),
            connect: (fd, ipv4, port) => module._ct_connect(fd, ipv4 >>> 0, port),
            socketError: (fd) => module._ct_socket_error(fd),
            isConnected: (fd) => module._ct_is_connected(fd),
            setBroadcast: (fd, enabled) => module._ct_set_broadcast(fd, enabled),
            setMulticast: (fd, ttl, loopback) => module._ct_set_multicast(fd, ttl, loopback),
            setNoDelay: (fd, enabled) => module._ct_set_no_delay(fd, enabled),
            localPort: (fd) => module._ct_local_port(fd),

            send(fd, bytes, offset) {
                const length = Math.min(bytes.byteLength - offset, IO_BUFFER_BYTES);
                module.HEAPU8.set(bytes.subarray(offset, offset + length), ioBuffer);
                return module._ct_send(fd, ioBuffer, length);
            },

            receive(fd, capacity) {
                const code = module._ct_receive(fd, ioBuffer, Math.min(capacity, IO_BUFFER_BYTES));
                return { code, data: code > 0 ? module.HEAPU8.slice(ioBuffer, ioBuffer + code) : null };
            },

            sendTo(fd, bytes, ipv4, port) {
                module.HEAPU8.set(bytes.subarray(0, Math.min(bytes.byteLength, LIMITS.udpPayloadMax)), ioBuffer);
                return module._ct_send_to(fd, ioBuffer, Math.min(bytes.byteLength, LIMITS.udpPayloadMax), ipv4 >>> 0, port);
            },

            receiveFrom(fd, capacity) {
                const code = module._ct_receive_from(fd, ioBuffer, Math.min(capacity, IO_BUFFER_BYTES), addressBuffer, addressBuffer + 4);
                if (code < 0) {
                    return { code, data: null, address: 0, port: 0 };
                }
                const memory = view();
                return {
                    code,
                    data: module.HEAPU8.slice(ioBuffer, ioBuffer + code),
                    address: memory.getUint32(addressBuffer, true),
                    port: memory.getUint16(addressBuffer + 4, true)
                };
            }
        };
    }

    const bridge = { createEmscriptenNative };
    root.TizenCameraTransportBridge = bridge;
    if (typeof module === "object" && module.exports) {
        module.exports = bridge;
    }
})(typeof self !== "undefined" ? self : globalThis);
