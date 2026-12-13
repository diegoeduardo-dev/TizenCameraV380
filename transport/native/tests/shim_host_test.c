#include "../tizen_camera_socket_shim.c"

#include <arpa/inet.h>
#include <poll.h>
#include <stdio.h>
#include <stdlib.h>

static int failures;
static int checks;

#define CHECK(condition)                                                          \
    do {                                                                          \
        checks++;                                                                 \
        if (!(condition)) {                                                       \
            failures++;                                                           \
            fprintf(stderr, "FAIL %s:%d %s\n", __FILE__, __LINE__, #condition);   \
        }                                                                         \
    } while (0)

#define CT_POLL_IN POLLIN
#define CT_POLL_OUT POLLOUT

static int wait_for(int fd, int events, int timeout_ms, int *revents)
{
    struct pollfd entry = { fd, (short)events, 0 };
    int ready = poll(&entry, 1, timeout_ms);
    if (revents) {
        *revents = entry.revents;
    }
    return ready;
}

static int open_listener(struct sockaddr_in *address)
{
    int fd = socket(AF_INET, SOCK_STREAM, 0);
    socklen_t length = sizeof(*address);
    int reuse = 1;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &reuse, sizeof(reuse));
    memset(address, 0, sizeof(*address));
    address->sin_family = AF_INET;
    address->sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(fd, (struct sockaddr *)address, sizeof(*address));
    listen(fd, 4);
    getsockname(fd, (struct sockaddr *)address, &length);
    return fd;
}

static void test_tcp_round_trip(void)
{
    struct sockaddr_in address;
    int listener = open_listener(&address);
    int client = ct_tcp_open();
    int result;
    int revents = 0;
    uint8_t buffer[32];
    int server;

    CHECK(client >= 0);
    result = ct_connect(client, INADDR_LOOPBACK, ntohs(address.sin_port));
    CHECK(result == CT_OK || result == CT_ERR_IN_PROGRESS);
    CHECK(wait_for(client, CT_POLL_OUT, 2000, &revents) == 1);
    CHECK(revents & CT_POLL_OUT);
    CHECK(ct_socket_error(client) == CT_OK);
    CHECK(ct_is_connected(client) == CT_OK);
    CHECK(ct_set_no_delay(client, 1) == CT_OK);

    server = accept(listener, NULL, NULL);
    CHECK(server >= 0);
    CHECK(ct_receive(client, buffer, sizeof(buffer)) == CT_ERR_WOULD_BLOCK);

    CHECK(ct_send(client, (const uint8_t *)"hello", 5) == 5);
    CHECK(recv(server, buffer, sizeof(buffer), 0) == 5);
    CHECK(memcmp(buffer, "hello", 5) == 0);

    CHECK(send(server, "camera", 6, 0) == 6);
    CHECK(wait_for(client, CT_POLL_IN, 2000, &revents) == 1);
    CHECK(revents & CT_POLL_IN);
    CHECK(ct_receive(client, buffer, 4) == 4);
    CHECK(ct_receive(client, buffer, sizeof(buffer)) == 2);

    close(server);
    CHECK(wait_for(client, CT_POLL_IN, 2000, &revents) == 1);
    CHECK(ct_receive(client, buffer, sizeof(buffer)) == 0);

    CHECK(ct_close(client) == CT_OK);
    CHECK(ct_close(client) == CT_ERR_INVALID);
    close(listener);
}

static void test_tcp_refused(void)
{
    struct sockaddr_in address;
    int listener = open_listener(&address);
    int client;
    int result;
    int revents = 0;

    close(listener);
    client = ct_tcp_open();
    result = ct_connect(client, INADDR_LOOPBACK, ntohs(address.sin_port));
    if (result == CT_ERR_IN_PROGRESS) {
        CHECK(wait_for(client, CT_POLL_OUT, 2000, &revents) == 1);
        CHECK(ct_is_connected(client) == CT_ERR_NOT_CONNECTED);
        CHECK(ct_socket_error(client) == CT_ERR_REFUSED);
        CHECK(ct_socket_error(client) == CT_OK);
    } else {
        CHECK(result == CT_ERR_REFUSED);
    }
    CHECK(ct_close(client) == CT_OK);
}

static void test_tcp_connect_pending_uses_error_code(void)
{
    int client = ct_tcp_open();
    int result = ct_connect(client, 0x0A000001u, 9);
    CHECK(result == CT_ERR_IN_PROGRESS || result == CT_ERR_UNREACHABLE || result == CT_ERR_PERMISSION);
    CHECK(ct_close(client) == CT_OK);
}

static void test_udp_unicast_exchange(void)
{
    int responder = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in address;
    struct sockaddr_in peer;
    socklen_t length = sizeof(address);
    socklen_t peer_length = sizeof(peer);
    uint8_t buffer[64];
    int client = ct_udp_open();
    uint32_t source_address = 0;
    uint16_t source_port = 0;
    int revents = 0;

    memset(&address, 0, sizeof(address));
    address.sin_family = AF_INET;
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    bind(responder, (struct sockaddr *)&address, sizeof(address));
    getsockname(responder, (struct sockaddr *)&address, &length);

    CHECK(ct_receive_from(client, buffer, sizeof(buffer), &source_address, &source_port) == CT_ERR_WOULD_BLOCK);
    CHECK(ct_send_to(client, (const uint8_t *)"probe", 5, INADDR_LOOPBACK, ntohs(address.sin_port)) == 5);
    CHECK(ct_local_port(client) > 0);
    CHECK(recvfrom(responder, buffer, sizeof(buffer), 0, (struct sockaddr *)&peer, &peer_length) == 5);
    CHECK(sendto(responder, "match", 5, 0, (struct sockaddr *)&peer, peer_length) == 5);

    CHECK(wait_for(client, CT_POLL_IN, 2000, &revents) == 1);
    CHECK(ct_receive_from(client, buffer, sizeof(buffer), &source_address, &source_port) == 5);
    CHECK(memcmp(buffer, "match", 5) == 0);
    CHECK(source_address == INADDR_LOOPBACK);
    CHECK(source_port == ntohs(address.sin_port));
    CHECK(ct_local_port(client) == ntohs(peer.sin_port));

    CHECK(ct_close(client) == CT_OK);
    close(responder);
}

static void test_udp_bind_conflict(void)
{
    int first = ct_udp_open();
    int second = ct_udp_open();
    int port;

    CHECK(ct_bind(first, 0, 0) == CT_OK);
    port = ct_local_port(first);
    CHECK(port > 0);
    CHECK(ct_bind(second, 0, (uint16_t)port) == CT_ERR_ADDRESS_IN_USE);
    CHECK(ct_close(first) == CT_OK);
    CHECK(ct_close(second) == CT_OK);
}

static void test_broadcast_option(void)
{
    int fd = ct_udp_open();
    int denied = ct_send_to(fd, (const uint8_t *)"x", 1, 0xFFFFFFFFu, 9);
    CHECK(denied == CT_ERR_PERMISSION || denied == CT_ERR_UNREACHABLE);
    CHECK(ct_set_broadcast(fd, 1) == CT_OK);
    {
        int allowed = ct_send_to(fd, (const uint8_t *)"x", 1, 0xFFFFFFFFu, 9);
        CHECK(allowed == 1 || allowed == CT_ERR_UNREACHABLE);
    }
    CHECK(ct_close(fd) == CT_OK);
}

static void test_multicast_loopback(void)
{
    uint32_t group = 0xEFFFFFFAu;
    int receiver = ct_udp_open();
    int sender = ct_udp_open();
    uint8_t buffer[16];
    uint32_t source_address = 0;
    uint16_t source_port = 0;
    int port;
    int revents = 0;

    CHECK(ct_set_reuse_address(receiver, 1) == CT_OK);
    CHECK(ct_bind(receiver, 0, 0) == CT_OK);
    port = ct_local_port(receiver);
    CHECK(ct_set_multicast(sender, 1, 1) == CT_OK);
    if (ct_join_multicast(receiver, group) != CT_OK) {
        fprintf(stderr, "SKIP multicast loopback: group join unavailable on this host\n");
    } else {
        int sent = ct_send_to(sender, (const uint8_t *)"mc", 2, group, (uint16_t)port);
        if (sent != 2) {
            fprintf(stderr, "SKIP multicast loopback: no multicast route on this host\n");
        } else if (wait_for(receiver, CT_POLL_IN, 1000, &revents) == 1) {
            CHECK(ct_receive_from(receiver, buffer, sizeof(buffer), &source_address, &source_port) == 2);
            CHECK(memcmp(buffer, "mc", 2) == 0);
        } else {
            fprintf(stderr, "SKIP multicast loopback: datagram not delivered on this host\n");
        }
    }
    CHECK(ct_close(receiver) == CT_OK);
    CHECK(ct_close(sender) == CT_OK);
}

static void test_metadata(void)
{
    CHECK(ct_abi_version() == 2);
    CHECK(strlen(ct_sdk_version()) > 0);
    CHECK(ct_close(9999) == CT_ERR_INVALID);
    CHECK(ct_send(9999, (const uint8_t *)"x", 1) == CT_ERR_INVALID);
    CHECK(ct_is_connected(9999) == CT_ERR_INVALID);
}

int main(void)
{
    test_tcp_round_trip();
    test_tcp_refused();
    test_tcp_connect_pending_uses_error_code();
    test_udp_unicast_exchange();
    test_udp_bind_conflict();
    test_broadcast_option();
    test_multicast_loopback();
    test_metadata();
    printf("%d checks, %d failures\n", checks, failures);
    return failures == 0 ? 0 : 1;
}
