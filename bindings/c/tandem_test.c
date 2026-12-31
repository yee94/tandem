#include "tandem.h"
#include <assert.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static void check_no_trap(const char *ctx) {
    int32_t code = tandem_rt_last_trap_code();
    if (code != 0) {
        const char *msg = tandem_rt_last_trap_msg();
        fprintf(stderr, "TRAP in %s (%d): %s\n", ctx, code, msg ? msg : "(null)");
        exit(1);
    }
}

static char *call_dir(tandem_handle_t h, const char *json) {
    uint64_t needed = 0;
    size_t cap = 4096;
    uint8_t *buf = malloc(cap);
    assert(buf != NULL);
    int32_t rc = TANDEM_ERR_BUSY;
    for (int attempt = 0; attempt < 1000 && rc == TANDEM_ERR_BUSY; attempt++) {
        rc = tandem_directory_op(h, (const uint8_t *)json, strlen(json), buf, cap, &needed);
        check_no_trap("tandem_directory_op");
        if (rc == TANDEM_ERR_BUFFER_TOO_SMALL) {
            buf = realloc(buf, (size_t)needed + 1);
            assert(buf != NULL);
            rc = tandem_directory_op(h, (const uint8_t *)json, strlen(json), buf, (size_t)needed, &needed);
            check_no_trap("tandem_directory_op resize");
        }
    }
    assert(rc == TANDEM_OK);
    buf[needed] = '\0';
    return (char *)buf;
}

static void *worker_thread(void *arg) {
    tandem_handle_t dir_h = *(tandem_handle_t *)arg;
    assert(tandem_rt_thread_enter() == 0);
    check_no_trap("worker thread_enter");

    for (int i = 0; i < 8; i++) {
        char *info = call_dir(dir_h, "{\"op\":\"issuer_info\"}");
        assert(strstr(info, "\"ok\":true") != NULL);
        free(info);
    }

    tandem_handle_t sh = 0;
    assert(tandem_stream_open((const uint8_t *)"c-str", 5, (const uint8_t *)"lan", 3, &sh) == TANDEM_OK);
    check_no_trap("tandem_stream_open");
    assert(tandem_stream_enqueue_lane(sh, TANDEM_LANE_BULK, 1, (const uint8_t *)"bulk", 4) == TANDEM_OK);
    assert(tandem_stream_enqueue_lane(sh, TANDEM_LANE_CONTROL, 2, (const uint8_t *)"ctrl", 4) == TANDEM_OK);
    uint8_t lane = 99;
    uint64_t seq = 0, needed = 0;
    uint8_t out[64];
    assert(tandem_stream_dequeue_lane(sh, &lane, &seq, out, sizeof(out), &needed) == TANDEM_OK);
    assert(lane == TANDEM_LANE_CONTROL && seq == 2 && needed == 4 && memcmp(out, "ctrl", 4) == 0);
    assert(tandem_stream_close(sh) == TANDEM_OK);
    /* Closed handle must return TANDEM_ERR_INVALID_HANDLE cleanly */
    assert(tandem_stream_close(sh) == TANDEM_ERR_INVALID_HANDLE);

    tandem_rt_thread_leave();
    return NULL;
}

int main(void) {
    assert(tandem_rt_thread_enter() == 0);
    check_no_trap("main thread_enter");

    assert(tandem_abi_major() == TANDEM_ABI_MAJOR);
    assert(tandem_abi_minor() == TANDEM_ABI_MINOR);
    assert((tandem_capabilities() & TANDEM_CAP_ALL) == TANDEM_CAP_ALL);

    /* Open authoritative directory handle */
    tandem_handle_t dir_h = 0;
    assert(tandem_directory_open(NULL, 0, &dir_h) == TANDEM_OK);
    check_no_trap("tandem_directory_open");
    assert(dir_h != 0);

    char *info = call_dir(dir_h, "{\"op\":\"issuer_info\"}");
    assert(strstr(info, "\"issuerId\":\"") != NULL);
    free(info);

    /* Verify binary TDL1/TDP2 XChaCha20-Poly1305 seal + open */
    uint8_t key[32];
    memset(key, 0x3a, sizeof(key));
    const char *msg = "hello-tandem-c-abi";
    uint8_t wire[256];
    uint64_t wire_len = 0;
    assert(tandem_frame_seal(key, sizeof(key), 2, 1, 7, (const uint8_t *)msg, strlen(msg), wire, sizeof(wire), &wire_len) == TANDEM_OK);
    check_no_trap("tandem_frame_seal");
    assert(wire_len == strlen(msg) + 65);

    uint8_t kind = 0;
    uint32_t sid = 0;
    uint64_t seq = 0, plain_len = 0;
    uint8_t plain[256];
    assert(tandem_frame_open(key, sizeof(key), wire, (size_t)wire_len, &kind, &sid, &seq, plain, sizeof(plain), &plain_len) == TANDEM_OK);
    check_no_trap("tandem_frame_open");
    assert(kind == 2 && sid == 1 && seq == 7 && plain_len == strlen(msg) && memcmp(plain, msg, strlen(msg)) == 0);

    /* Tampered ciphertext MUST be rejected */
    wire[wire_len - 1] ^= 0xff;
    assert(tandem_frame_open(key, sizeof(key), wire, (size_t)wire_len, &kind, &sid, &seq, plain, sizeof(plain), &plain_len) == TANDEM_ERR_DENIED);

    /* Multi-thread safety check (thread enter/leave + shared handles) */
    pthread_t threads[4];
    for (int i = 0; i < 4; i++) {
        assert(pthread_create(&threads[i], NULL, worker_thread, &dir_h) == 0);
    }
    for (int i = 0; i < 4; i++) {
        assert(pthread_join(threads[i], NULL) == 0);
    }

    assert(tandem_directory_close(dir_h) == TANDEM_OK);
    assert(tandem_directory_close(dir_h) == TANDEM_ERR_INVALID_HANDLE);

    tandem_rt_thread_leave();
    printf("tandem_test: ALL C ABI & MULTI-THREAD CHECKS PASSED\n");
    return 0;
}
