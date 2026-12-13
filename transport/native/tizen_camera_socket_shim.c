#ifndef _GNU_SOURCE
#define _GNU_SOURCE
#endif
#include <errno.h>
#include <stdint.h>
#include <string.h>
#include <sys/socket.h>
#include <sys/types.h>
#include <unistd.h>
#include <netinet/in.h>
#include <netinet/tcp.h>

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define CT_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define CT_EXPORT
#endif

#ifndef MSG_NOSIGNAL
#define MSG_NOSIGNAL 0
#endif

#define CT_ABI_VERSION 2
#ifndef CT_SDK_VERSION
#define CT_SDK_VERSION "host"
#endif

enum {
    CT_OK = 0,
    CT_ERR_WOULD_BLOCK = -1,
    CT_ERR_IN_PROGRESS = -2,
    CT_ERR_REFUSED = -3,
    CT_ERR_TIMED_OUT = -4,
    CT_ERR_UNREACHABLE = -5,
    CT_ERR_RESET = -6,
    CT_ERR_PERMISSION = -7,
    CT_ERR_INVALID = -8,
    CT_ERR_NOT_CONNECTED = -9,
    CT_ERR_ADDRESS_IN_USE = -10,
    CT_ERR_UNSUPPORTED = -11,
    CT_ERR_TOO_MANY_OPEN = -12,
    CT_ERR_OTHER = -13
};

static int last_errno;

static int translate_errno(int value)
{
    last_errno = value;
    switch (value) {
    case EAGAIN:
#if defined(EWOULDBLOCK) && EWOULDBLOCK != EAGAIN
    case EWOULDBLOCK:
#endif
    case EINTR:
        return CT_ERR_WOULD_BLOCK;
    case EINPROGRESS:
    case EALREADY:
        return CT_ERR_IN_PROGRESS;
    case ECONNREFUSED:
        return CT_ERR_REFUSED;
    case ETIMEDOUT:
        return CT_ERR_TIMED_OUT;
    case ENETUNREACH:
    case EHOSTUNREACH:
    case ENETDOWN:
    case EHOSTDOWN:
        return CT_ERR_UNREACHABLE;
    case ECONNRESET:
    case ECONNABORTED:
    case EPIPE:
        return CT_ERR_RESET;
    case EACCES:
    case EPERM:
        return CT_ERR_PERMISSION;
    case EINVAL:
    case EBADF:
    case ENOTSOCK:
    case EFAULT:
    case EDESTADDRREQ:
    case EMSGSIZE:
        return CT_ERR_INVALID;
    case ENOTCONN:
    case EISCONN:
        return CT_ERR_NOT_CONNECTED;
    case EADDRINUSE:
    case EADDRNOTAVAIL:
        return CT_ERR_ADDRESS_IN_USE;
    case ENOSYS:
    case EOPNOTSUPP:
    case EPROTONOSUPPORT:
    case EAFNOSUPPORT:
    case ENOPROTOOPT:
        return CT_ERR_UNSUPPORTED;
    case EMFILE:
    case ENFILE:
    case ENOBUFS:
    case ENOMEM:
        return CT_ERR_TOO_MANY_OPEN;
    default:
        return CT_ERR_OTHER;
    }
}

static int fail(void)
{
    return translate_errno(errno);
}

static void fill_address(struct sockaddr_in *address, uint32_t ipv4, uint16_t port)
{
    memset(address, 0, sizeof(*address));
    address->sin_family = AF_INET;
    address->sin_port = htons(port);
    address->sin_addr.s_addr = htonl(ipv4);
}

static int set_option(int fd, int level, int name, const void *value, socklen_t length)
{
    if (setsockopt(fd, level, name, value, length) < 0) {
        return fail();
    }
    return CT_OK;
}

CT_EXPORT int ct_abi_version(void)
{
    return CT_ABI_VERSION;
}

CT_EXPORT const char *ct_sdk_version(void)
{
    return CT_SDK_VERSION;
}

CT_EXPORT int ct_last_errno(void)
{
    return last_errno;
}

CT_EXPORT int ct_tcp_open(void)
{
    int fd = socket(AF_INET, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    return fd < 0 ? fail() : fd;
}

CT_EXPORT int ct_udp_open(void)
{
    int fd = socket(AF_INET, SOCK_DGRAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    return fd < 0 ? fail() : fd;
}

CT_EXPORT int ct_close(int fd)
{
    return close(fd) < 0 ? fail() : CT_OK;
}

CT_EXPORT int ct_bind(int fd, uint32_t ipv4, uint16_t port)
{
    struct sockaddr_in address;
    fill_address(&address, ipv4, port);
    return bind(fd, (const struct sockaddr *)&address, sizeof(address)) < 0 ? fail() : CT_OK;
}

CT_EXPORT int ct_connect(int fd, uint32_t ipv4, uint16_t port)
{
    struct sockaddr_in address;
    fill_address(&address, ipv4, port);
    return connect(fd, (const struct sockaddr *)&address, sizeof(address)) < 0 ? fail() : CT_OK;
}

static int translate_host_errno(int value)
{
    last_errno = value;
    switch (value) {
    case 0:
        return CT_OK;
    case 11:
    case 4:
        return CT_ERR_WOULD_BLOCK;
    case 114:
    case 115:
        return CT_ERR_IN_PROGRESS;
    case 111:
        return CT_ERR_REFUSED;
    case 110:
        return CT_ERR_TIMED_OUT;
    case 101:
    case 113:
    case 100:
    case 112:
        return CT_ERR_UNREACHABLE;
    case 104:
    case 103:
    case 32:
        return CT_ERR_RESET;
    case 1:
    case 13:
        return CT_ERR_PERMISSION;
    default:
        return CT_ERR_OTHER;
    }
}

CT_EXPORT int ct_socket_error(int fd)
{
    int value = 0;
    socklen_t length = sizeof(value);
    if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &value, &length) < 0) {
        return fail();
    }
    return translate_host_errno(value);
}

CT_EXPORT int ct_is_connected(int fd)
{
    struct sockaddr_in address;
    socklen_t length = sizeof(address);
    return getpeername(fd, (struct sockaddr *)&address, &length) < 0 ? fail() : CT_OK;
}

CT_EXPORT int ct_set_reuse_address(int fd, int enabled)
{
    return set_option(fd, SOL_SOCKET, SO_REUSEADDR, &enabled, sizeof(enabled));
}

CT_EXPORT int ct_set_broadcast(int fd, int enabled)
{
    return set_option(fd, SOL_SOCKET, SO_BROADCAST, &enabled, sizeof(enabled));
}

CT_EXPORT int ct_set_no_delay(int fd, int enabled)
{
    return set_option(fd, IPPROTO_TCP, TCP_NODELAY, &enabled, sizeof(enabled));
}

CT_EXPORT int ct_set_multicast(int fd, int ttl, int loopback)
{
    unsigned char ttl_value = (unsigned char)ttl;
    unsigned char loop_value = loopback ? 1 : 0;
    int result = set_option(fd, IPPROTO_IP, IP_MULTICAST_TTL, &ttl_value, sizeof(ttl_value));
    if (result != CT_OK) {
        return result;
    }
    return set_option(fd, IPPROTO_IP, IP_MULTICAST_LOOP, &loop_value, sizeof(loop_value));
}

CT_EXPORT int ct_join_multicast(int fd, uint32_t group_ipv4)
{
    struct ip_mreq request;
    memset(&request, 0, sizeof(request));
    request.imr_multiaddr.s_addr = htonl(group_ipv4);
    request.imr_interface.s_addr = htonl(INADDR_ANY);
    return set_option(fd, IPPROTO_IP, IP_ADD_MEMBERSHIP, &request, sizeof(request));
}

CT_EXPORT int ct_send(int fd, const uint8_t *data, int length)
{
    ssize_t sent = send(fd, data, (size_t)length, MSG_NOSIGNAL);
    return sent < 0 ? fail() : (int)sent;
}

CT_EXPORT int ct_receive(int fd, uint8_t *buffer, int capacity)
{
    ssize_t received = recv(fd, buffer, (size_t)capacity, 0);
    return received < 0 ? fail() : (int)received;
}

CT_EXPORT int ct_send_to(int fd, const uint8_t *data, int length, uint32_t ipv4, uint16_t port)
{
    struct sockaddr_in address;
    ssize_t sent;
    fill_address(&address, ipv4, port);
    sent = sendto(fd, data, (size_t)length, MSG_NOSIGNAL, (const struct sockaddr *)&address, sizeof(address));
    return sent < 0 ? fail() : (int)sent;
}

CT_EXPORT int ct_receive_from(int fd, uint8_t *buffer, int capacity, uint32_t *ipv4, uint16_t *port)
{
    struct sockaddr_in address;
    socklen_t length = sizeof(address);
    ssize_t received;
    memset(&address, 0, sizeof(address));
    received = recvfrom(fd, buffer, (size_t)capacity, 0, (struct sockaddr *)&address, &length);
    if (received < 0) {
        return fail();
    }
    *ipv4 = address.sin_family == AF_INET ? ntohl(address.sin_addr.s_addr) : 0;
    *port = ntohs(address.sin_port);
    return (int)received;
}

CT_EXPORT int ct_local_port(int fd)
{
    struct sockaddr_in address;
    socklen_t length = sizeof(address);
    if (getsockname(fd, (struct sockaddr *)&address, &length) < 0) {
        return fail();
    }
    return ntohs(address.sin_port);
}
