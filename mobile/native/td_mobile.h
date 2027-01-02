#pragma once
#include <stdint.h>
#include <stddef.h>
// 2048-byte packet holds the signed challenge and sealed POST body at offset 1024.
// NULL reply returns POST length. A reply returns 1 only on a verified unchanged inbox.
int td_lease(const char *config, const char *digest, unsigned char *packet, const char *reply);
// Private in-memory configuration, never log. TSV first line:
// coordinatorHost TAB pin TAB account TAB issuer TAB anchor TAB myCard TAB deviceSeedHex TAB mode
// Then one verified peer card per line. The caller refreshes the lease after each verified inbox.
// td_connect returns a connected local socket fd immediately, -1 on invalid args.
// Worker closes it on handshake failure, EOF, expiry or shutdown. Caller owns returned fd.
// port=0 means screen-v1, messages in both directions are prefixed with uint32 little endian length.
// port>0 means host-v1 TCP byte stream. lease is Unix seconds, checked during connection too.
int td_connect(const char *config, const char *peer_card, int port, int64_t expires);
int td_connect_target(const char *config, const char *peer_card, const char *host, int port, int64_t expires);
void td_refresh(const char *config, int64_t expires); // update matching workers, close removed peers, NULL closes all

// Single-threaded IPv4 TCP adapter. Inject raw packets, pump on timer (10ms) and read output.
// routes TSV columns domain, virtualIP, deviceHost, port, path, card, kind(machine/alias)[, targetHost].
typedef struct td_tun td_tun;
td_tun *td_tun_new(void);
void td_tun_config(td_tun *t, const char *config, const char *routes, int64_t expires);
void td_tun_input(td_tun *t, const uint8_t *packet, int len);
int td_tun_read(td_tun *t, uint8_t *packet, int capacity); // 0 when drained
int td_tun_count(td_tun *t);
int td_paths(char *out, int capacity);
void td_tun_free(td_tun *t);
