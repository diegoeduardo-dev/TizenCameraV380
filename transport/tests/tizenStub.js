"use strict";

const { NATIVE } = require("../../web/transport/transportCore.js");
const shared = require("../../web/transport/transportShared.js");

const POLL = { POLLIN: 1, POLLRDNORM: 2, POLLRDBAND: 4, POLLPRI: 8, POLLOUT: 16, POLLWRNORM: 32, POLLWRBAND: 64, POLLERR: 128, POLLHUP: 256, POLLNVAL: 512 };

const LINUX_ERRNO = new Map([
    [NATIVE.OK, 0],
    [NATIVE.REFUSED, 111],
    [NATIVE.TIMED_OUT, 110],
    [NATIVE.UNREACHABLE, 101],
    [NATIVE.RESET, 104]
]);

const ERROR_NAME_BY_NATIVE = new Map([
    [NATIVE.WOULD_BLOCK, "EAGAIN"],
    [NATIVE.IN_PROGRESS, "EINPROGRESS"],
    [NATIVE.REFUSED, "ECONNREFUSED"],
    [NATIVE.TIMED_OUT, "ETIMEDOUT"],
    [NATIVE.UNREACHABLE, "ENETUNREACH"],
    [NATIVE.RESET, "ECONNRESET"],
    [NATIVE.PERMISSION, "EACCES"],
    [NATIVE.INVALID, "EINVAL"],
    [NATIVE.NOT_CONNECTED, "ENOTCONN"],
    [NATIVE.ADDRESS_IN_USE, "EADDRINUSE"],
    [NATIVE.OTHER, "EIO"]
]);

function createTizenStub(fake) {
    const errorIds = new Map();
    const ErrorCodes = new Proxy({}, {
        get(target, name) {
            if (typeof name !== "string") {
                return undefined;
            }
            if (!errorIds.has(name)) {
                errorIds.set(name, errorIds.size + 1);
            }
            return errorIds.get(name);
        }
    });
    let lastError = 0;
    const calls = [];

    function fail(code) {
        lastError = ErrorCodes[ERROR_NAME_BY_NATIVE.get(code) || "EIO"];
        throw new Error("socket call failed");
    }

    function checked(code) {
        if (code < 0) {
            fail(code);
        }
        return code;
    }

    class NetAddress {
        constructor(family, bytes, port) {
            this.family = family;
            this.bytes = Uint8Array.from(bytes);
            this.port = port;
        }
    }

    class PollFd {
        constructor(fd, events) {
            this.fd = fd;
            this.events = events;
            this.revents = 0;
        }
    }

    function addressNumber(address) {
        return ((address.bytes[0] << 24) | (address.bytes[1] << 16) | (address.bytes[2] << 8) | address.bytes[3]) >>> 0;
    }

    function netAddressFor(ipv4, port) {
        return new NetAddress("af_inet", Uint8Array.from([ipv4 >>> 24, (ipv4 >>> 16) & 255, (ipv4 >>> 8) & 255, ipv4 & 255]), port);
    }

    const manager = {
        create(family, type) {
            calls.push("create:" + family + ":" + type);
            return checked(type === "sock_stream" ? fake.tcpOpen() : fake.udpOpen());
        },
        close(handle) {
            calls.push("close");
            checked(fake.close(handle));
        },
        bind(handle, address) {
            calls.push("bind");
            checked(fake.bind(handle, addressNumber(address), address.port));
        },
        connect(handle, address) {
            calls.push("connect");
            checked(fake.connect(handle, addressNumber(address), address.port));
        },
        send(handle, data) {
            calls.push("send");
            return checked(fake.send(handle, data, 0));
        },
        recv(handle, data) {
            calls.push("recv");
            const result = fake.receive(handle, data.length);
            checked(result.code);
            if (result.data) {
                data.set(result.data);
            }
            return result.code;
        },
        sendTo(handle, data, flags, address) {
            calls.push("sendTo");
            return checked(fake.sendTo(handle, data, addressNumber(address), address.port));
        },
        recvFrom(handle, data) {
            calls.push("recvFrom");
            const result = fake.receiveFrom(handle, data.length);
            checked(result.code);
            data.set(result.data);
            return { bytesRead: result.code, peerAddress: netAddressFor(result.address, result.port) };
        },
        setSockOpt(handle, level, option, value) {
            calls.push("setSockOpt:" + level + ":" + option);
            if (level === "sol_socket" && option === "so_broadcast") {
                checked(fake.setBroadcast(handle, value));
            } else if (level === "ipproto_ip" && option === "ip_multicast_ttl") {
                checked(fake.setMulticast(handle, value));
            } else if (level === "ipproto_tcp" && option === "tcp_nodelay") {
                checked(fake.setNoDelay(handle, value));
            } else if (level === "ipproto_ip" && option === "ip_multicast_loop") {
                return;
            } else {
                fail(NATIVE.UNSUPPORTED);
            }
        },
        getSockOpt(handle, level, option) {
            calls.push("getSockOpt:" + level + ":" + option);
            if (level === "sol_socket" && option === "so_error") {
                const code = fake.socketError(handle);
                return code === NATIVE.IN_PROGRESS ? 0 : LINUX_ERRNO.get(code) || 0;
            }
            fail(NATIVE.UNSUPPORTED);
            return 0;
        },
        getPeerName(handle) {
            calls.push("getPeerName");
            if (fake.isConnected(handle) !== NATIVE.OK) {
                fail(NATIVE.NOT_CONNECTED);
            }
            return netAddressFor(0xC0A80132, 8800);
        },
        getSockName(handle) {
            calls.push("getSockName");
            return netAddressFor(0, checked(fake.localPort(handle)));
        },
        getErrorCode() {
            return lastError;
        }
    };

    return {
        calls,
        ErrorCodes,
        SocketsManager: manager,
        NetAddress,
        PollFd,
        InetAddress: class InetAddress {},
        IpMreq: class IpMreq {},
        IpMreqSource: class IpMreqSource {},
        SockOptTimeVal: class SockOptTimeVal {},
        SockOptSoLinger: class SockOptSoLinger {},
        SockFlags: { SOCK_CLOEXEC: 1, SOCK_NONBLOCK: 2 },
        PollFlags: POLL,
        MsgFlags: { MSG_OOB: 1, MSG_PEEK: 2, MSG_EOR: 4, MSG_WAITALL: 8, MSG_NOSIGNAL: 16 },
        sockFd: shared.formatIpv4
    };
}

module.exports = { createTizenStub };
