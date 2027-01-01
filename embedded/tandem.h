/*
 * Tandem Embedded Network SDK C ABI (v1.0, contract: tandem.network/1)
 *
 * Strictly isolated from system VPN / TUN / PacketTunnel / VpnService.
 * Built with `--rt-prefix tandem_rt` so it can be loaded alongside other
 * Blood libraries (such as Folio) in the same host process without symbol
 * or thread-runtime collisions.
 */
#ifndef TANDEM_H
#define TANDEM_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

/* ABI versioning */
#define TANDEM_ABI_MAJOR 1u
#define TANDEM_ABI_MINOR 1u

/* Capability bitmask returned by tandem_capabilities() */
#define TANDEM_CAP_ACCOUNT         (1ULL << 0)
#define TANDEM_CAP_SERVICES        (1ULL << 1)
#define TANDEM_CAP_STREAM          (1ULL << 2)
#define TANDEM_CAP_OBSERVE         (1ULL << 3)
#define TANDEM_CAP_MEDIA           (1ULL << 4)
#define TANDEM_CAP_OFFLINE_DIRECT  (1ULL << 5)
#define TANDEM_CAP_BASE            (0x3FULL)
#define TANDEM_CAP_ADAPTIVE_ROUTING (1ULL << 6)
#define TANDEM_CAP_RELAY_SET       (1ULL << 7)
#define TANDEM_CAP_RELAY_CHAIN     (1ULL << 8)
#define TANDEM_CAP_ALL             (0x1FFULL)

/* Fixed-width status codes (int32_t) */
#define TANDEM_OK                                0
#define TANDEM_ERR_INVALID_ARG                  -1
#define TANDEM_ERR_BUFFER_TOO_SMALL             -2
#define TANDEM_ERR_INVALID_HANDLE               -3
#define TANDEM_ERR_BUSY                         -4
#define TANDEM_ERR_UNSUPPORTED                  -5
#define TANDEM_ERR_DENIED                       -6
#define TANDEM_ERR_REVOKED                      -7
#define TANDEM_ERR_STALE_MEMBERSHIP             -8
#define TANDEM_ERR_STALE_OFFER                  -9
#define TANDEM_ERR_UNAVAILABLE                 -10
#define TANDEM_ERR_CURSOR_EXPIRED              -11
#define TANDEM_ERR_WOULD_BLOCK                 -12
#define TANDEM_ERR_CANCELLED                   -13
#define TANDEM_ERR_DELIVERY_UNKNOWN            -14
#define TANDEM_ERR_TRANSPORT_BEFORE_DISPATCH   -15
#define TANDEM_ERR_INTERNAL                    -16

/* Multi-lane priorities */
#define TANDEM_LANE_CONTROL      0u
#define TANDEM_LANE_INTERACTIVE  1u
#define TANDEM_LANE_MEDIA        2u
#define TANDEM_LANE_BULK         3u

/* Opaque generation-checked handles (0 is always invalid) */
typedef uint64_t tandem_handle_t;

/* Version & capability negotiation */
extern uint32_t tandem_abi_major(void);
extern uint32_t tandem_abi_minor(void);
extern uint64_t tandem_capabilities(void);

/* Crypto & TDL1/TDP2 authenticated record primitives */
extern int32_t tandem_crypto_op(
    const uint8_t *req_ptr,
    size_t req_len,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_frame_seal(
    const uint8_t *tx_key_ptr,
    size_t tx_key_len,
    uint8_t kind,
    uint32_t stream_id,
    uint64_t seq,
    const uint8_t *payload_ptr,
    size_t payload_len,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_record_encode(uint8_t format, uint8_t kind, uint16_t seq,
    const uint8_t *payload, size_t len, uint8_t *out, size_t capacity);

/* format 0: TCP LE32, 1: service envelope v1. Zero six state words per stream:
 * buffered, consumed, kind, next sequence, total record size, borrowed from input.
 * WOULD_BLOCK consumes input. BUFFER_TOO_SMALL consumes nothing: grow scratch to
 * state[4], preserve state[0] bytes and retry. Successful slices expire on reuse. */
extern int32_t tandem_record_feed(uint8_t format, const uint8_t *input, size_t len,
    uint8_t *scratch, size_t capacity, uint32_t *state, size_t words);

extern int32_t tandem_frame_open(
    const uint8_t *rx_key_ptr,
    size_t rx_key_len,
    const uint8_t *wire_ptr,
    size_t wire_len,
    uint8_t *out_kind,
    uint32_t *out_stream_id,
    uint64_t *out_seq,
    uint8_t *out_payload_ptr,
    size_t out_payload_cap,
    uint64_t *out_needed
);

/* Authoritative Account & Service Directory Engine */
extern int32_t tandem_directory_open(
    const uint8_t *seed_hex_ptr,
    size_t seed_hex_len,
    tandem_handle_t *out_handle
);

/* ABI 1.1 directory/network JSON operations: on BUFFER_TOO_SMALL, supply
 * out_needed bytes and repeat the identical request before any other op on
 * this handle. The continuation copies the original result without applying
 * a mutation twice. Serialize this pair when sharing a handle across threads. */
extern int32_t tandem_directory_op(
    tandem_handle_t handle,
    const uint8_t *req_ptr,
    size_t req_len,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_directory_close(tandem_handle_t handle);

/* Client Embedded Network Handle */
extern int32_t tandem_network_open(
    const uint8_t *config_ptr,
    size_t config_len,
    tandem_handle_t *out_handle
);

extern int32_t tandem_network_op(
    tandem_handle_t handle,
    const uint8_t *req_ptr,
    size_t req_len,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_network_close(tandem_handle_t handle);

/* Stream Phase & Multi-Lane Scheduler Handle */
extern int32_t tandem_stream_open(
    const uint8_t *stream_id_ptr,
    size_t stream_id_len,
    const uint8_t *initial_path_ptr,
    size_t initial_path_len,
    tandem_handle_t *out_handle
);

extern int32_t tandem_stream_op(
    tandem_handle_t handle,
    const uint8_t *req_ptr,
    size_t req_len,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_stream_enqueue_lane(
    tandem_handle_t handle,
    uint8_t lane,
    uint64_t seq,
    const uint8_t *data_ptr,
    size_t data_len
);

extern int32_t tandem_stream_dequeue_lane(
    tandem_handle_t handle,
    uint8_t *out_lane,
    uint64_t *out_seq,
    uint8_t *out_data_ptr,
    size_t out_data_cap,
    uint64_t *out_needed
);

extern int32_t tandem_stream_close(tandem_handle_t handle);

/* Native Media & Ordered Input Handle */
extern int32_t tandem_media_open(tandem_handle_t *out_handle);

extern int32_t tandem_media_shard_counts(
    tandem_handle_t handle,
    uint64_t frame_len,
    uint64_t *out_data_shards,
    uint64_t *out_parity_shards
);

extern int32_t tandem_media_encode_shard(
    tandem_handle_t handle,
    const uint8_t *frame_ptr,
    size_t frame_len,
    uint64_t index,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_media_push_shard(
    tandem_handle_t handle,
    uint64_t seq,
    const uint8_t *shard_ptr,
    size_t shard_len,
    uint64_t now_ns
);

extern int32_t tandem_media_take_frame(
    tandem_handle_t handle,
    uint64_t now_ns,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_media_feedback(
    tandem_handle_t handle,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_media_prepare_input(
    tandem_handle_t handle,
    const uint8_t *raw_event_ptr,
    size_t raw_event_len,
    uint64_t *out_seq,
    uint8_t *out_reliable,
    uint8_t *out_payload_ptr,
    size_t out_payload_cap,
    uint64_t *out_needed
);

extern int32_t tandem_media_receive_input(
    tandem_handle_t handle,
    uint64_t seq,
    const uint8_t *payload_ptr,
    size_t payload_len,
    uint64_t now_ns,
    uint8_t *out_ptr,
    size_t out_cap,
    uint64_t *out_needed
);

extern int32_t tandem_media_close(tandem_handle_t handle);

/* Prefixed Blood embedding runtime hooks (`--rt-prefix tandem_rt`) */
extern int32_t tandem_rt_thread_enter(void);
extern void tandem_rt_thread_leave(void);
extern int32_t tandem_rt_last_trap_code(void);
extern const char *tandem_rt_last_trap_msg(void);
extern int32_t tandem_rt_cdylib_last_trap(void);

#ifdef __cplusplus
}
#endif

#endif /* TANDEM_H */
