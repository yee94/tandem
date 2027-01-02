#include <jni.h>
#include "td_mobile.h"

#define JNI(name) JNIEXPORT JNICALL Java_dev_yee94_tandem_TandemAndroidBridge_##name
#define ARGS JNIEnv *env, jclass cls __attribute__((unused))
#define TUN ((td_tun *)(intptr_t)handle)

static const char *chars(JNIEnv *env, jstring s) {
    return s ? (*env)->GetStringUTFChars(env, s, NULL) : NULL;
}
static void drop(JNIEnv *env, jstring s, const char *p) {
    if (p) (*env)->ReleaseStringUTFChars(env, s, p);
}

void JNI(refresh)(ARGS, jstring config, jlong expiry) {
    const char *c = chars(env, config);
    td_refresh(c, expiry);
    drop(env, config, c);
}

jint JNI(renew)(ARGS, jstring config, jstring digest, jbyteArray packet, jstring reply) {
    if ((*env)->GetArrayLength(env,packet)!=2048) return 0;
    const char *c=chars(env,config), *d=chars(env,digest), *r=chars(env,reply);
    jbyte *p=(*env)->GetByteArrayElements(env,packet,NULL);
    int result=p && (!reply || r) ? td_lease(c,d,(unsigned char *)p,r) : 0;
    if (p) (*env)->ReleaseByteArrayElements(env,packet,p,0);
    drop(env,reply,r);
    drop(env,digest,d);
    drop(env,config,c);
    return result;
}

jint JNI(screen)(ARGS, jstring config, jstring peer, jlong expiry) {
    const char *c = chars(env, config);
    const char *p = c ? chars(env, peer) : NULL;
    int fd = p ? td_connect(c, p, 0, expiry) : -1;
    drop(env, peer, p);
    drop(env, config, c);
    return fd;
}

jlong JNI(create)(ARGS) {
    (void)env;
    return (jlong)(intptr_t)td_tun_new();
}
void JNI(configure)(ARGS, jlong handle, jstring config, jstring routes, jlong expiry) {
    const char *c = chars(env, config);
    const char *r = c ? chars(env, routes) : NULL;
    td_tun_config(TUN, c, r ? r : "", expiry);
    drop(env, routes, r);
    drop(env, config, c);
}
void JNI(input)(ARGS, jlong handle, jbyteArray data, jint len) {
    if (len < 1 || len > (*env)->GetArrayLength(env, data)) return;
    jbyte *p = (*env)->GetByteArrayElements(env, data, NULL);
    if (!p) return;
    td_tun_input(TUN, (uint8_t *)p, len);
    (*env)->ReleaseByteArrayElements(env, data, p, JNI_ABORT);
}
jint JNI(output)(ARGS, jlong handle, jbyteArray data) {
    uint8_t packet[65535];
    int cap = (*env)->GetArrayLength(env, data);
    int n = td_tun_read(TUN, packet, cap < 65535 ? cap : 65535);
    if (n > 0) (*env)->SetByteArrayRegion(env, data, 0, n, (jbyte *)packet);
    return n;
}
jstring JNI(paths)(ARGS) {
    char text[512];
    td_paths(text, sizeof(text));
    return (*env)->NewStringUTF(env, text);
}

jint JNI(count)(ARGS, jlong handle) {
    (void)env;
    return td_tun_count(TUN);
}
void JNI(destroy)(ARGS, jlong handle) {
    (void)env;
    td_tun_free(TUN);
}
