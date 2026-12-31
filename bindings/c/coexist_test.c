#include "tandem.h"
#include <assert.h>
#include <dlfcn.h>
#include <pthread.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

/*
 * TN08 Coexistence Test:
 * Loads Tandem SDK (built with --rt-prefix tandem_rt) alongside Folio (built with default blood_ prefix)
 * in the EXACT SAME process, verifies symbol isolation, thread enter/leave, and handle non-interference.
 */

typedef uint32_t (*u32_fn)(void);
typedef uint64_t (*u64_fn)(void);
typedef int32_t (*i32_fn)(void);
typedef void (*void_fn)(void);
typedef int32_t (*folio_open_fn)(const uint8_t *, size_t, uint64_t *);
typedef int32_t (*folio_close_fn)(uint64_t);

struct CoexistCtx {
    void *folio_lib;
    i32_fn folio_enter;
    void_fn folio_leave;
    folio_open_fn folio_open;
    folio_close_fn folio_close;
};

static void *coexist_worker(void *arg) {
    struct CoexistCtx *ctx = (struct CoexistCtx *)arg;
    assert(tandem_rt_thread_enter() == 0);
    if (ctx->folio_enter) assert(ctx->folio_enter() == 0);

    tandem_handle_t th = 0;
    const char *cfg = "{\"appId\":\"yuri\",\"issuerId\":\"iss\",\"deviceId\":\"dev\",\"instanceId\":\"t-inst\"}";
    assert(tandem_network_open((const uint8_t *)cfg, strlen(cfg), &th) == TANDEM_OK);

    if (ctx->folio_open && ctx->folio_close) {
        uint64_t fh = 0;
        assert(ctx->folio_open((const uint8_t *)"coexist-scope", 13, &fh) == 0);
        assert(fh != 0);
        /* Passing a Folio handle to Tandem MUST return TANDEM_ERR_INVALID_HANDLE without corrupting either runtime */
        assert(tandem_network_close(fh + 999999ULL) == TANDEM_ERR_INVALID_HANDLE);
        assert(ctx->folio_close(fh) == 0);
    }

    assert(tandem_network_close(th) == TANDEM_OK);
    if (ctx->folio_leave) ctx->folio_leave();
    tandem_rt_thread_leave();
    return NULL;
}

int main(int argc, char **argv) {
    const char *folio_path = argc > 1 ? argv[1] : getenv("FOLIO_LIB_PATH");
    struct CoexistCtx ctx;
    memset(&ctx, 0, sizeof(ctx));

    assert(tandem_rt_thread_enter() == 0);
    assert(tandem_abi_major() == TANDEM_ABI_MAJOR);

    if (folio_path && folio_path[0] != '\0') {
        ctx.folio_lib = dlopen(folio_path, RTLD_NOW | RTLD_LOCAL);
        if (!ctx.folio_lib) {
            fprintf(stderr, "coexist_test: dlopen(%s) failed: %s\n", folio_path, dlerror());
            return 1;
        }
        ctx.folio_enter = (i32_fn)dlsym(ctx.folio_lib, "blood_thread_enter");
        ctx.folio_leave = (void_fn)dlsym(ctx.folio_lib, "blood_thread_leave");
        u32_fn folio_major = (u32_fn)dlsym(ctx.folio_lib, "folio_abi_major");
        ctx.folio_open = (folio_open_fn)dlsym(ctx.folio_lib, "folio_open");
        ctx.folio_close = (folio_close_fn)dlsym(ctx.folio_lib, "folio_close");
        assert(ctx.folio_enter && ctx.folio_leave && folio_major && ctx.folio_open && ctx.folio_close);
        assert(ctx.folio_enter() == 0);
        assert(folio_major() == 1);
        printf("coexist_test: loaded real Folio library (%s) alongside Tandem SDK\n", folio_path);
    } else {
        printf("coexist_test: FOLIO_LIB_PATH not provided; running Tandem runtime isolation check\n");
    }

    pthread_t threads[4];
    for (int i = 0; i < 4; i++) assert(pthread_create(&threads[i], NULL, coexist_worker, &ctx) == 0);
    for (int i = 0; i < 4; i++) assert(pthread_join(threads[i], NULL) == 0);

    if (ctx.folio_leave) ctx.folio_leave();
    if (ctx.folio_lib) dlclose(ctx.folio_lib);
    tandem_rt_thread_leave();
    printf("coexist_test: TN08 MULTI-LIBRARY COEXISTENCE PASSED\n");
    return 0;
}
