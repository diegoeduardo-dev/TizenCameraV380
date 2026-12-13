"use strict";

(function () {
    const app = window.TizenCameraV380;
    const encoder = new TextEncoder();

    function start(rust, transport, camera, events) {
        const { allocate, output, check, randomBytes, ipv4, ipAddress, view } = app.lanRuntime;
        const address = ipv4(camera.ip);
        if (!address) {
            events.failure("address");
            return () => {};
        }

        const username = encoder.encode(camera.username);
        const password = encoder.encode(camera.password);
        let handle;
        try {
            const deviceId = Number(camera.deviceId);
            handle = allocate(address, (ip) =>
                allocate(username, (user) =>
                    allocate(password, (pass) =>
                        allocate(randomBytes(), (seed) =>
                            check(rust.v380_session_new(ip, 8800, deviceId, user, username.length,
                                pass, password.length, seed, 8000, performance.now()))))));
        } catch (error) {
            if ([-11, -12, -13].includes(error.runtimeResult)) {
                events.failure("credentials");
                return () => {};
            }
            throw error;
        } finally {
            password.fill(0);
        }

        const sockets = new Map();
        let deadline;
        let stopped = false;

        function close(conn) {
            const socket = sockets.get(conn);
            if (!socket) {
                return;
            }
            sockets.delete(conn);
            socket.controller.abort();
            if (socket.connection) {
                socket.connection.close().catch(() => {});
            }
        }

        function stop() {
            if (stopped) {
                return;
            }
            stopped = true;
            window.clearTimeout(deadline);
            for (const conn of sockets.keys()) {
                close(conn);
            }
            rust.v380_session_cancel(handle);
            rust.v380_session_free(handle);
        }

        function fail(reason) {
            stop();
            events.failure(reason);
        }

        function update(action) {
            if (stopped) {
                return;
            }
            try {
                check(action());
                drain();
            } catch (error) {
                console.error("V380 session failed.", error.runtimeResult || error.name);
                fail("protocol");
            }
        }

        async function read(conn, socket) {
            try {
                while (sockets.get(conn) === socket) {
                    const bytes = await socket.connection.read({
                        maxBytes: 16384,
                        timeoutMs: 12000,
                        signal: socket.controller.signal
                    });
                    if (sockets.get(conn) !== socket) {
                        return;
                    }
                    if (!bytes) {
                        update(() => rust.v380_session_closed(handle, conn, performance.now()));
                        return;
                    }
                    update(() => allocate(bytes, (pointer) =>
                        rust.v380_session_receive(handle, conn, pointer, bytes.length, performance.now())));
                }
            } catch {
                if (sockets.get(conn) === socket) {
                    update(() => rust.v380_session_closed(handle, conn, performance.now()));
                }
            }
        }

        async function connect(conn, host, port, timeoutMs) {
            const controller = new AbortController();
            const socket = { controller, connection: null };
            sockets.set(conn, socket);
            try {
                socket.connection = await transport.tcpConnect({ host, port, timeoutMs, signal: controller.signal });
            } catch (error) {
                if (sockets.get(conn) === socket) {
                    const reason = error.code === "timeout" ? 1 : error.code === "connection-refused" ? 2 : 0;
                    update(() => rust.v380_session_connect_failed(handle, conn, reason, performance.now()));
                }
                return;
            }
            if (sockets.get(conn) !== socket) {
                socket.connection.close().catch(() => {});
                return;
            }
            update(() => rust.v380_session_connected(handle, conn, performance.now()));
            read(conn, socket);
        }

        function send(conn, bytes) {
            const socket = sockets.get(conn);
            if (!socket?.connection) {
                throw new Error("The camera socket is unavailable.");
            }
            socket.connection.write(bytes, { signal: socket.controller.signal, timeoutMs: 5000 }).catch(() => {
                if (sockets.get(conn) === socket) {
                    update(() => rust.v380_session_closed(handle, conn, performance.now()));
                }
            });
        }

        function emitFrame(tag, data) {
            const meta = new DataView(data.buffer, data.byteOffset, data.byteLength);
            const timestampUs = Math.round(meta.getFloat64(18, true) * 1000);
            const payload = data.subarray(26);
            if (tag === 6) {
                events.video(payload, { timestampUs, key: data[1] === 1 });
            } else if (payload.length === 256 && data[0] === 0x16) {
                view(rust.tizen_camera_v380_audio_input_ptr(), payload.length).set(payload);
                const count = rust.tizen_camera_v380_audio_decode(data[0], payload.length);
                if (count > 0) {
                    const samples = new Int16Array(rust.memory.buffer, rust.tizen_camera_v380_audio_output_ptr(), count);
                    events.audio(samples, rust.tizen_camera_v380_audio_sample_rate(), timestampUs);
                }
            }
        }

        function dispatch(tag, data) {
            switch (tag) {
            case 1: {
                const meta = new DataView(data.buffer, data.byteOffset, data.byteLength);
                connect(data[0], ipAddress(data.subarray(1, 5)), meta.getUint16(5, true), meta.getUint32(7, true));
                break;
            }
            case 2:
                send(data[0], data.subarray(1));
                break;
            case 3:
                close(data[0]);
                break;
            case 4:
                if (data[0] === 6) {
                    fail(data[1]);
                } else {
                    events.state(data[0]);
                }
                break;
            case 6:
            case 7:
                emitFrame(tag, data);
                break;
            }
        }

        function drain() {
            let length;
            while (!stopped && (length = check(rust.v380_session_next_len(handle))) > 0) {
                const item = output(length, (pointer) => rust.v380_session_poll(handle, pointer, length));
                dispatch(item[0], item.subarray(5));
            }
            window.clearTimeout(deadline);
            if (!stopped) {
                const next = rust.v380_session_deadline(handle);
                if (next >= 0) {
                    deadline = window.setTimeout(() =>
                        update(() => rust.v380_session_tick(handle, performance.now())),
                    Math.max(1, Math.ceil(next - performance.now())));
                }
            }
        }

        update(() => 0);
        return stop;
    }

    app.lanSession = { start };
})();
