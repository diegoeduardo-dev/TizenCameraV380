"use strict";

const { NATIVE } = require("../../web/transport/transportCore.js");
const shared = require("../../web/transport/transportShared.js");

class FakeNative {
    constructor(options) {
        this.realTime = Boolean(options && options.realTime);
        this.clock = 0;
        this.events = [];
        this.sockets = new Map();
        this.nextFd = 3;
        this.tcpServers = new Map();
        this.udpResponders = new Map();
        this.errnoValue = 0;
        this.sentDatagrams = [];
    }

    now() {
        return this.realTime ? performance.now() : this.clock;
    }

    delay(callback, delayMs) {
        this.schedule(delayMs, callback);
    }

    schedule(delayMs, action) {
        this.events.push({ at: this.now() + delayMs, action });
        this.events.sort((left, right) => left.at - right.at);
    }

    advance() {
        if (this.events.length === 0) {
            return false;
        }
        const event = this.events.shift();
        this.clock = Math.max(this.clock, event.at);
        event.action();
        return true;
    }

    sync() {
        if (!this.realTime) {
            return;
        }
        while (this.events.length > 0 && this.events[0].at <= this.now()) {
            this.events.shift().action();
        }
    }

    key(address, port) {
        return address + ":" + port;
    }

    listenTcp(address, port, behavior) {
        this.tcpServers.set(this.key(address, port), Object.assign({ connectDelayMs: 1 }, behavior));
    }

    respondUdp(address, port, handler) {
        this.udpResponders.set(this.key(address, port), handler);
    }

    openCount() {
        return this.sockets.size;
    }

    abiVersion() {
        return NATIVE.ABI_VERSION;
    }

    sdkVersion() {
        return "fake";
    }

    lastErrno() {
        return this.errnoValue;
    }

    allocate(kind) {
        const fd = this.nextFd;
        this.nextFd += 1;
        const socket = {
            fd,
            kind,
            state: "new",
            inbox: [],
            peerClosed: false,
            pendingError: 0,
            sendBlockedUntil: 0,
            sendLimit: Infinity,
            received: [],
            broadcast: false,
            multicastTtl: null,
            localPort: 0,
            server: null
        };
        this.sockets.set(fd, socket);
        return socket;
    }

    tcpOpen() {
        return this.allocate("tcp").fd;
    }

    udpOpen() {
        return this.allocate("udp").fd;
    }

    close(fd) {
        return this.sockets.delete(fd) ? NATIVE.OK : NATIVE.INVALID;
    }

    bind(fd, address, port) {
        const socket = this.sockets.get(fd);
        socket.localPort = port;
        return NATIVE.OK;
    }

    setNoDelay() {
        return NATIVE.OK;
    }

    setBroadcast(fd, enabled) {
        this.sockets.get(fd).broadcast = Boolean(enabled);
        return NATIVE.OK;
    }

    setMulticast(fd, ttl) {
        this.sockets.get(fd).multicastTtl = ttl;
        return NATIVE.OK;
    }

    localPort(fd) {
        const socket = this.sockets.get(fd);
        if (!socket) {
            return NATIVE.INVALID;
        }
        if (socket.localPort === 0) {
            socket.localPort = 40000 + fd;
        }
        return socket.localPort;
    }

    connect(fd, ipv4, port) {
        const socket = this.sockets.get(fd);
        const server = this.tcpServers.get(this.key(shared.formatIpv4(ipv4), port));
        socket.state = "connecting";
        socket.server = server || null;
        if (!server) {
            this.schedule(2, () => {
                socket.pendingError = NATIVE.REFUSED;
                socket.state = "failed";
            });
        } else if (server.blackhole) {
            return NATIVE.IN_PROGRESS;
        } else {
            this.schedule(server.connectDelayMs, () => {
                if (!this.sockets.has(fd)) {
                    return;
                }
                socket.state = "connected";
                socket.sendLimit = server.sendLimit || Infinity;
                if (server.onConnect) {
                    server.onConnect({
                        push: (data, delayMs) => this.schedule(delayMs || 0, () => socket.inbox.push(Uint8Array.from(data))),
                        close: (delayMs) => this.schedule(delayMs || 0, () => {
                            socket.peerClosed = true;
                        }),
                        reset: (delayMs) => this.schedule(delayMs || 0, () => {
                            socket.pendingError = NATIVE.RESET;
                        })
                    });
                }
            });
        }
        return NATIVE.IN_PROGRESS;
    }

    socketError(fd) {
        this.sync();
        const socket = this.sockets.get(fd);
        return socket.state === "failed" ? socket.pendingError : NATIVE.OK;
    }

    isConnected(fd) {
        this.sync();
        return this.sockets.get(fd).state === "connected" ? NATIVE.OK : NATIVE.NOT_CONNECTED;
    }

    receive(fd, capacity) {
        this.sync();
        const socket = this.sockets.get(fd);
        if (!socket) {
            return { code: NATIVE.INVALID, data: null };
        }
        if (socket.pendingError !== 0 && socket.inbox.length === 0) {
            this.errnoValue = 104;
            return { code: socket.pendingError, data: null };
        }
        if (socket.inbox.length > 0) {
            const head = socket.inbox[0];
            const chunk = head.subarray(0, capacity);
            if (chunk.length === head.length) {
                socket.inbox.shift();
            } else {
                socket.inbox[0] = head.subarray(capacity);
            }
            return { code: chunk.length, data: Uint8Array.from(chunk) };
        }
        if (socket.peerClosed) {
            return { code: 0, data: null };
        }
        return { code: NATIVE.WOULD_BLOCK, data: null };
    }

    send(fd, bytes, offset) {
        this.sync();
        const socket = this.sockets.get(fd);
        if (!socket) {
            return NATIVE.INVALID;
        }
        if (socket.pendingError !== 0) {
            return socket.pendingError;
        }
        if (this.now() < socket.sendBlockedUntil) {
            return NATIVE.WOULD_BLOCK;
        }
        const count = Math.min(bytes.byteLength - offset, socket.sendLimit);
        socket.received.push(Uint8Array.from(bytes.subarray(offset, offset + count)));
        if (socket.server && socket.server.sendBlockEveryCall) {
            socket.sendBlockedUntil = this.now() + socket.server.sendBlockEveryCall;
        }
        return count;
    }

    sendTo(fd, bytes, ipv4, port) {
        this.sync();
        const socket = this.sockets.get(fd);
        const address = shared.formatIpv4(ipv4);
        if (address === "255.255.255.255" || address.endsWith(".255")) {
            if (!socket.broadcast) {
                return NATIVE.PERMISSION;
            }
        }
        this.sentDatagrams.push({ fd, address, port, data: Uint8Array.from(bytes), at: this.now(), broadcast: socket.broadcast, ttl: socket.multicastTtl });
        const handler = this.udpResponders.get(this.key(address, port));
        if (handler) {
            handler(Uint8Array.from(bytes), (delayMs, data, fromAddress, fromPort) => {
                this.schedule(delayMs, () => {
                    if (this.sockets.has(fd)) {
                        socket.inbox.push({ data: Uint8Array.from(data), address: shared.parseIpv4(fromAddress), port: fromPort });
                    }
                });
            });
        }
        return bytes.byteLength;
    }

    receiveFrom(fd, capacity) {
        this.sync();
        const socket = this.sockets.get(fd);
        if (!socket || socket.inbox.length === 0) {
            return { code: NATIVE.WOULD_BLOCK, data: null, address: 0, port: 0 };
        }
        const datagram = socket.inbox.shift();
        const data = datagram.data.subarray(0, capacity);
        return { code: data.length, data: Uint8Array.from(data), address: datagram.address, port: datagram.port };
    }
}

module.exports = { FakeNative };
