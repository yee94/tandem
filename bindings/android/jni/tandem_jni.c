#include <jni.h>
#include <stdlib.h>
#include <string.h>
#include "tandem.h"

JNIEXPORT jint JNICALL Java_dev_yee94_tandem_TandemNative_threadEnter(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    return (jint)tandem_rt_thread_enter();
}

JNIEXPORT void JNICALL Java_dev_yee94_tandem_TandemNative_threadLeave(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    tandem_rt_thread_leave();
}

JNIEXPORT jint JNICALL Java_dev_yee94_tandem_TandemNative_abiMajor(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    return (jint)tandem_abi_major();
}

JNIEXPORT jlong JNICALL Java_dev_yee94_tandem_TandemNative_capabilities(JNIEnv *env, jclass cls) {
    (void)env; (void)cls;
    return (jlong)tandem_capabilities();
}

JNIEXPORT jlong JNICALL Java_dev_yee94_tandem_TandemNative_networkOpen(JNIEnv *env, jclass cls, jbyteArray cfg) {
    (void)cls;
    if (!cfg) return 0;
    jsize len = (*env)->GetArrayLength(env, cfg);
    jbyte *bytes = (*env)->GetByteArrayElements(env, cfg, NULL);
    tandem_handle_t h = 0;
    int32_t rc = tandem_network_open((const uint8_t *)bytes, (size_t)len, &h);
    (*env)->ReleaseByteArrayElements(env, cfg, bytes, JNI_ABORT);
    return (rc == TANDEM_OK && tandem_rt_last_trap_code() == 0) ? (jlong)h : 0;
}

JNIEXPORT jbyteArray JNICALL Java_dev_yee94_tandem_TandemNative_networkOp(JNIEnv *env, jclass cls, jlong handle, jbyteArray req) {
    (void)cls;
    if (!req || handle == 0) return NULL;
    jsize len = (*env)->GetArrayLength(env, req);
    jbyte *bytes = (*env)->GetByteArrayElements(env, req, NULL);
    uint64_t needed = 0;
    size_t cap = 4096;
    uint8_t *out = malloc(cap);
    if (!out) {
        (*env)->ReleaseByteArrayElements(env, req, bytes, JNI_ABORT);
        return NULL;
    }
    int32_t rc = tandem_network_op((tandem_handle_t)handle, (const uint8_t *)bytes, (size_t)len, out, cap, &needed);
    if (rc == TANDEM_ERR_BUFFER_TOO_SMALL) {
        uint8_t *grown = realloc(out, (size_t)needed);
        if (!grown) {
            free(out);
            (*env)->ReleaseByteArrayElements(env, req, bytes, JNI_ABORT);
            return NULL;
        }
        out = grown;
        rc = tandem_network_op((tandem_handle_t)handle, (const uint8_t *)bytes, (size_t)len, out, (size_t)needed, &needed);
    }
    (*env)->ReleaseByteArrayElements(env, req, bytes, JNI_ABORT);
    if (rc != TANDEM_OK || tandem_rt_last_trap_code() != 0) {
        free(out);
        return NULL;
    }
    jbyteArray arr = (*env)->NewByteArray(env, (jsize)needed);
    if (arr && needed > 0) {
        (*env)->SetByteArrayRegion(env, arr, 0, (jsize)needed, (const jbyte *)out);
    }
    free(out);
    return arr;
}

JNIEXPORT jint JNICALL Java_dev_yee94_tandem_TandemNative_networkClose(JNIEnv *env, jclass cls, jlong handle) {
    (void)env; (void)cls;
    return (jint)tandem_network_close((tandem_handle_t)handle);
}
