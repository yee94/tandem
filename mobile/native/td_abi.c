// Minimal POSIX / pthread / Blood-runtime C ABI glue for mobile/core/*.blood.
// All protocol, crypto, lease, framing, and IPv4/TCP logic lives in Blood.
#ifndef _DEFAULT_SOURCE
#define _DEFAULT_SOURCE
#endif
#include "td_mobile.h"
#include <arpa/inet.h>
#include <errno.h>
#include <fcntl.h>
#include <netdb.h>
#include <netinet/tcp.h>
#include <poll.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdlib.h>
#include <string.h>
#include <sys/socket.h>
#include <time.h>
#include <unistd.h>

extern int32_t td_mob_rt_thread_enter(void);
extern void td_mob_rt_thread_leave(void);

extern uint64_t td_core_registry_new(void);
extern int32_t td_core_lease(const uint8_t *cfg, size_t cfg_len, const uint8_t *dig, size_t dig_len,
                             uint8_t *pkt, size_t pkt_len, const uint8_t *rep, size_t rep_len, int32_t has_rep);
extern int32_t td_core_connect_target(uint64_t reg, const uint8_t *cfg, size_t cfg_len,
                                      const uint8_t *peer, size_t peer_len,
                                      const uint8_t *host, size_t host_len, int32_t port, int64_t expires);
extern void td_core_refresh(uint64_t reg, const uint8_t *cfg, size_t cfg_len, int32_t has_cfg, int64_t expires);
extern void td_core_worker(uint64_t reg, uint64_t handle);
extern uint64_t td_core_tun_new(void);
extern void td_core_tun_config(uint64_t handle, const uint8_t *cfg, size_t cfg_len, int32_t has_cfg,
                               const uint8_t *rts, size_t rts_len, int32_t has_rts, int64_t expires);
extern void td_core_tun_input(uint64_t handle, const uint8_t *pkt, size_t len);
extern int32_t td_core_tun_read(uint64_t handle, uint8_t *pkt, size_t cap);
extern int32_t td_core_tun_count(uint64_t handle);
extern int32_t td_core_paths(uint64_t registry, uint8_t *out, size_t capacity);
extern void td_core_tun_free(uint64_t handle);

static pthread_mutex_t reg_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_mutex_t dns_lock = PTHREAD_MUTEX_INITIALIZER;
static pthread_once_t rt_once = PTHREAD_ONCE_INIT;
static pthread_key_t rt_key;
static uint64_t shared_registry;

static void rt_thread_exit(void *value) {
    if (value) td_mob_rt_thread_leave();
}

static void rt_init(void) {
    pthread_key_create(&rt_key, rt_thread_exit);
}

static void ensure_rt(void) {
    pthread_once(&rt_once, rt_init);
    if (!pthread_getspecific(rt_key)) {
        if (td_mob_rt_thread_enter() == 0) {
            pthread_setspecific(rt_key, (void *)1);
        }
    }
}

static uint64_t get_registry(void) {
    ensure_rt();
    pthread_mutex_lock(&reg_lock);
    if (!shared_registry) shared_registry = td_core_registry_new();
    uint64_t reg = shared_registry;
    pthread_mutex_unlock(&reg_lock);
    return reg;
}

static bool prepare_fd(int fd) {
#ifdef SO_NOSIGPIPE
    int one = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one) != 0) return false;
#endif
    return fcntl(fd, F_SETFD, FD_CLOEXEC) == 0;
}

void td_sys_lock(void) { pthread_mutex_lock(&reg_lock); }
void td_sys_unlock(void) { pthread_mutex_unlock(&reg_lock); }

int64_t td_sys_monotonic_ms(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

int64_t td_sys_unix_sec(void) {
    return (int64_t)time(NULL);
}

int32_t td_sys_socketpair(int32_t *a, int32_t *b) {
    int pair[2];
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) return -1;
    if (!prepare_fd(pair[0]) || !prepare_fd(pair[1])) {
        close(pair[0]);
        close(pair[1]);
        return -1;
    }
    *a = pair[0];
    *b = pair[1];
    return 0;
}

int32_t td_sys_set_nonblock(int32_t fd) {
    int flags = fcntl(fd, F_GETFL);
    if (flags < 0) return -1;
#ifdef SO_NOSIGPIPE
    int one = 1;
    if (setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, sizeof one) != 0) return -1;
#endif
    return fcntl(fd, F_SETFL, flags | O_NONBLOCK);
}

void td_sys_close(int32_t fd) {
    if (fd >= 0) close(fd);
}

int32_t td_sys_shutdown(int32_t fd, int32_t how) {
    int h = how == 1 ? SHUT_WR : SHUT_RDWR;
    if (shutdown(fd, h) < 0 && errno != ENOTCONN) return -1;
    return 0;
}

int64_t td_sys_send(int32_t fd, const uint8_t *data, size_t len) {
    int flags = 0;
#ifdef MSG_NOSIGNAL
    flags = MSG_NOSIGNAL;
#endif
    ssize_t n = send(fd, data, len, flags);
    if (n >= 0) return (int64_t)n;
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return -1;
    return -2;
}

int64_t td_sys_recv(int32_t fd, uint8_t *buf, size_t len) {
    ssize_t n = recv(fd, buf, len, 0);
    if (n >= 0) return (int64_t)n;
    if (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR) return -1;
    return -2;
}

int32_t td_sys_poll(const int32_t *fds, size_t fd_len,
                    const int32_t *events, size_t ev_len,
                    int32_t *revents, size_t rev_len, int32_t timeout_ms) {
    if (fd_len == 0 || fd_len > 3 || ev_len < fd_len || rev_len < fd_len) return -2;
    struct pollfd p[3];
    for (size_t i = 0; i < fd_len; i++) {
        p[i].fd = fds[i];
        p[i].events = (short)(((events[i] & 1) ? POLLIN : 0) | ((events[i] & 2) ? POLLOUT : 0));
        p[i].revents = 0;
    }
    int n = poll(p, (nfds_t)fd_len, timeout_ms);
    if (n < 0) return errno == EINTR ? -1 : -2;
    for (size_t i = 0; i < fd_len; i++) {
        int r = 0;
        if (p[i].revents & POLLIN) r |= 1;
        if (p[i].revents & POLLOUT) r |= 2;
        if (p[i].revents & (POLLERR | POLLHUP | POLLNVAL)) r |= 4;
        revents[i] = r;
    }
    return n;
}

typedef struct {
    char host[256];
    char service[8];
    struct addrinfo *result;
    int notify;
    bool abandoned;
} DnsLookup;

static void *dns_thread(void *arg) {
    DnsLookup *q = arg;
    struct addrinfo hints = { .ai_socktype = SOCK_STREAM, .ai_flags = AI_NUMERICSERV };
    struct addrinfo *list = NULL;
    if (getaddrinfo(q->host, q->service, &hints, &list) != 0) list = NULL;
    pthread_mutex_lock(&dns_lock);
    if (q->abandoned) {
        if (list) freeaddrinfo(list);
        free(q);
    } else {
        q->result = list;
        close(q->notify);
        q->notify = -1;
    }
    pthread_mutex_unlock(&dns_lock);
    return NULL;
}

int32_t td_sys_resolve_wait(const uint8_t *host, size_t host_len,
                            const uint8_t *service, size_t svc_len,
                            int32_t app_fd, int32_t timeout_ms,
                            uint8_t *out, size_t out_len) {
    if (!host_len || host_len >= 256 || !svc_len || svc_len >= 8 || out_len < 19) return 0;
    int pair[2];
    pthread_t tid;
    DnsLookup *q = calloc(1, sizeof *q);
    if (!q) return 0;
    memcpy(q->host, host, host_len);
    memcpy(q->service, service, svc_len);
    if (socketpair(AF_UNIX, SOCK_STREAM, 0, pair) != 0) { free(q); return 0; }
    q->notify = pair[1];
    if (!prepare_fd(pair[0]) || !prepare_fd(pair[1]) || pthread_create(&tid, NULL, dns_thread, q) != 0) {
        close(pair[0]);
        close(pair[1]);
        free(q);
        return 0;
    }
    pthread_detach(tid);
    int64_t until = td_sys_monotonic_ms() + timeout_ms;
    struct pollfd p[2] = { { pair[0], POLLIN, 0 }, { app_fd, 0, 0 } };
    while (true) {
        int64_t left = until - td_sys_monotonic_ms();
        if (left <= 0) break;
        int n = poll(p, 2, left > 100 ? 100 : (int)left);
        if (n < 0 && errno == EINTR) continue;
        if (n < 0 || p[1].revents || n > 0) break;
    }
    close(pair[0]);
    pthread_mutex_lock(&dns_lock);
    struct addrinfo *list = q->result;
    if (q->notify < 0) free(q);
    else { q->abandoned = true; close(q->notify); }
    pthread_mutex_unlock(&dns_lock);
    if (!list) return 0;
    int32_t count = 0;
    size_t max_items = out_len / 19;
    for (struct addrinfo *a = list; a && (size_t)count < max_items; a = a->ai_next) {
        uint8_t *slot = out + (size_t)count * 19;
        memset(slot, 0, 19);
        if (a->ai_family == AF_INET) {
            const struct sockaddr_in *s = (const struct sockaddr_in *)a->ai_addr;
            slot[0] = 0;
            memcpy(slot + 1, &s->sin_addr, 4);
            memcpy(slot + 17, &s->sin_port, 2);
            count++;
        } else if (a->ai_family == AF_INET6) {
            const struct sockaddr_in6 *s = (const struct sockaddr_in6 *)a->ai_addr;
            slot[0] = 1;
            memcpy(slot + 1, &s->sin6_addr, 16);
            memcpy(slot + 17, &s->sin6_port, 2);
            count++;
        }
    }
    freeaddrinfo(list);
    return count;
}

int32_t td_sys_dial_addr(int32_t is_v6, const uint8_t *ip, size_t ip_len,
                         int32_t port, int32_t app_fd, int32_t timeout_ms) {
    if (port <= 0 || port > 65535 || ip_len < (is_v6 ? 16u : 4u)) return -1;
    struct sockaddr_storage ss;
    socklen_t slen;
    memset(&ss, 0, sizeof ss);
    if (!is_v6) {
        struct sockaddr_in *a = (struct sockaddr_in *)&ss;
        a->sin_family = AF_INET;
        a->sin_port = htons((uint16_t)port);
        memcpy(&a->sin_addr, ip, 4);
        slen = sizeof *a;
    } else {
        struct sockaddr_in6 *a = (struct sockaddr_in6 *)&ss;
        a->sin6_family = AF_INET6;
        a->sin6_port = htons((uint16_t)port);
        memcpy(&a->sin6_addr, ip, 16);
        slen = sizeof *a;
    }
    int fd = socket(is_v6 ? AF_INET6 : AF_INET, SOCK_STREAM, 0);
    if (fd < 0) return -1;
    int err = 0, one = 1;
    socklen_t elen = sizeof err;
    if (prepare_fd(fd) && fcntl(fd, F_SETFL, O_NONBLOCK) == 0) {
        int rc = connect(fd, (const struct sockaddr *)&ss, slen);
        bool ok = (rc == 0);
        if (!ok && errno == EINPROGRESS) {
            int64_t until = td_sys_monotonic_ms() + timeout_ms;
            struct pollfd p[2] = { { fd, POLLOUT, 0 }, { app_fd, 0, 0 } };
            while (true) {
                int64_t left = until - td_sys_monotonic_ms();
                if (left <= 0) break;
                int n = poll(p, 2, left > 100 ? 100 : (int)left);
                if (n < 0 && errno == EINTR) continue;
                if (n < 0 || p[1].revents) break;
                if (n > 0) {
                    ok = (p[0].revents & POLLOUT) &&
                         getsockopt(fd, SOL_SOCKET, SO_ERROR, &err, &elen) == 0 && err == 0;
                    break;
                }
            }
        }
        if (ok) {
            setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, sizeof one);
            return fd;
        }
    }
    close(fd);
    return -1;
}

typedef struct {
    uint64_t registry;
    uint64_t handle;
} WorkerArg;

static void *worker_entry(void *arg) {
    WorkerArg w = *(WorkerArg *)arg;
    free(arg);
    if (td_mob_rt_thread_enter() == 0) {
        td_core_worker(w.registry, w.handle);
        td_mob_rt_thread_leave();
    }
    return NULL;
}

int32_t td_sys_spawn_worker(uint64_t registry, uint64_t handle) {
    WorkerArg *arg = malloc(sizeof *arg);
    if (!arg) return -1;
    arg->registry = registry;
    arg->handle = handle;
    pthread_t tid;
    if (pthread_create(&tid, NULL, worker_entry, arg) != 0) {
        free(arg);
        return -1;
    }
    pthread_detach(tid);
    return 0;
}

int32_t td_sys_dial_peer(const uint8_t *cfg, size_t cfg_len,
                         const uint8_t *card, size_t card_len,
                         const uint8_t *host, size_t host_len,
                         int32_t port, int64_t expires) {
    char *c_cfg = malloc(cfg_len + 1);
    char *c_card = malloc(card_len + 1);
    char *c_host = host_len ? malloc(host_len + 1) : NULL;
    if (!c_cfg || !c_card || (host_len && !c_host)) {
        free(c_cfg); free(c_card); free(c_host);
        return -1;
    }
    if (cfg_len) memcpy(c_cfg, cfg, cfg_len);
    c_cfg[cfg_len] = 0;
    if (card_len) memcpy(c_card, card, card_len);
    c_card[card_len] = 0;
    if (host_len) { memcpy(c_host, host, host_len); c_host[host_len] = 0; }
    int fd = c_host ? td_connect_target(c_cfg, c_card, c_host, port, expires)
                    : td_connect(c_cfg, c_card, port, expires);
    memset(c_cfg, 0, cfg_len);
    free(c_cfg);
    free(c_card);
    free(c_host);
    return fd;
}

// Public C ABI entrypoints declared in td_mobile.h

int td_lease(const char *config, const char *digest, unsigned char *packet, const char *reply) {
    if (!config || !digest || !packet) return 0;
    ensure_rt();
    return td_core_lease((const uint8_t *)config, strlen(config),
                         (const uint8_t *)digest, strlen(digest),
                         packet, 2048,
                         reply ? (const uint8_t *)reply : NULL, reply ? strlen(reply) : 0,
                         reply != NULL);
}

#ifndef TD_TUN_MOCK_CONNECT
__attribute__((noinline))
int td_connect_target(const char *config, const char *peer_card, const char *host, int port, int64_t expires) {
    if (!config || !peer_card) return -1;
    uint64_t reg = get_registry();
    return td_core_connect_target(reg,
                                  (const uint8_t *)config, strlen(config),
                                  (const uint8_t *)peer_card, strlen(peer_card),
                                  (host && *host) ? (const uint8_t *)host : NULL,
                                  (host && *host) ? strlen(host) : 0,
                                  port, expires);
}

__attribute__((noinline))
int td_connect(const char *config, const char *peer_card, int port, int64_t expires) {
    return td_connect_target(config, peer_card, NULL, port, expires);
}
#endif

void td_refresh(const char *config, int64_t expires) {
    uint64_t reg = get_registry();
    td_core_refresh(reg,
                    config ? (const uint8_t *)config : NULL,
                    config ? strlen(config) : 0,
                    config != NULL, expires);
}

td_tun *td_tun_new(void) {
    ensure_rt();
    return (td_tun *)(uintptr_t)td_core_tun_new();
}

void td_tun_config(td_tun *t, const char *config, const char *routes, int64_t expires) {
    if (!t) return;
    ensure_rt();
    td_core_tun_config((uint64_t)(uintptr_t)t,
                       config ? (const uint8_t *)config : NULL, config ? strlen(config) : 0, config != NULL,
                       routes ? (const uint8_t *)routes : NULL, routes ? strlen(routes) : 0, routes != NULL,
                       expires);
}

void td_tun_input(td_tun *t, const uint8_t *packet, int len) {
    if (!t || !packet || len <= 0) return;
    ensure_rt();
    td_core_tun_input((uint64_t)(uintptr_t)t, packet, (size_t)len);
}

int td_tun_read(td_tun *t, uint8_t *packet, int capacity) {
    if (!t || !packet || capacity < 40) return 0;
    ensure_rt();
    return td_core_tun_read((uint64_t)(uintptr_t)t, packet, (size_t)capacity);
}

int td_paths(char *out, int capacity) {
    if (!out || capacity < 1) return 0;
    int n = td_core_paths(get_registry(), (uint8_t *)out, (size_t)capacity - 1);
    out[n] = 0;
    return n;
}

int td_tun_count(td_tun *t) {
    if (!t) return 0;
    ensure_rt();
    return td_core_tun_count((uint64_t)(uintptr_t)t);
}

void td_tun_free(td_tun *t) {
    if (!t) return;
    ensure_rt();
    td_core_tun_free((uint64_t)(uintptr_t)t);
}
