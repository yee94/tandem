// Deterministic capture backend for the real macOS CLI in connect.py.
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int ready;
static int sent;
static int pair_test, viewer, keys, received;
int32_t td_screen_open(uint32_t role, const uint8_t *name, size_t n) {
    pair_test = getenv("TD_TEST_DESKTOP_PAIR") != NULL;
    if (pair_test && role==4 && n==3 && !memcmp(name,"Bob",3)) {
        viewer=1;
        ready=1;
        return 1;
    }
    return role==1 && n==5 && !memcmp(name,"Alice",5);
}
int32_t td_screen_pump(void) { return 1; }
uint64_t td_screen_take_input(uint8_t *out,size_t cap) { (void)out; (void)cap; return 0; }
int32_t td_screen_resize(uint32_t w,uint32_t h,uint32_t scale,uint32_t pw,uint32_t ph,uint8_t quality) {
    if (pair_test) ready=1;
    return w==1280 && h==720 && scale==1 && pw==1280 && ph==720 && quality==0;
}
int32_t td_screen_apply(const uint8_t *p,size_t n) {
    if (!viewer && n==2 && p[0]==26) return 1;
    if (pair_test) {
        if (viewer) {
            if (n!=12288 || p[0]!=2 || p[14]!=p[n-1] || p[14]!=++received) return 0;
            if (received==2) ready=1;
            if (received==3 && sent==12) { puts("pair-ok"); fflush(stdout); }
            return 1;
        }
        if (sent==1 && n==1 && p[0]==24) { ready=1; return 1; }
        const uint8_t expected[]={0,49,11};
        if (keys<6 && n==5 && p[0]==12 && p[1]==1-keys%2 && p[2]==expected[keys/2] && !p[3] && !p[4]) { ++keys; return 1; }
        if (keys==6 && n==7 && p[0]==14 && !memcmp(p+1,"你好",6)) { ++keys; return 1; }
        if ((keys==7 || keys==8) && n==5 && p[0]==12 && p[1]==8-keys && p[2]==49 && !p[3] && !p[4]) { ++keys; return 1; }
        if (keys==9 && n==2 && p[0]==14 && p[1]=='b') { ++keys; return 1; }
        if (keys==10 && n==1 && p[0]==15) { ready=1; return 1; }
        return 0;
    }
    return ready=(n==1 && p[0]==17);
}
uint64_t td_screen_take(uint8_t *out,size_t cap) {
    if (!ready || cap<524289) return 0;
    ready=0;
    if (pair_test) {
        if (viewer) {
            if (!sent++) {
                const uint8_t size[]={10,0,1,0,0,5,0,0,208,2,0,0};
                memcpy(out,size,sizeof size);
                return sizeof size;
            }
            if (sent==8) { out[0]=14; memcpy(out+1,"你好",6); ready=1; return 7; }
            if (sent==9 || sent==10) { memcpy(out,(uint8_t[]){12,sent==9,49,0,0},5); ready=1; return 5; }
            if (sent==11) { out[0]=14; out[1]='b'; ready=1; return 2; }
            if (sent==12) { out[0]=15; return 1; }
            const uint8_t key[]={12,sent%2==0,sent<4?0:sent<6?49:11,0,0};
            ready=1;
            memcpy(out,key,sizeof key);
            return sizeof key;
        }
        ++sent;
        const uint8_t frame[]={2,'T','R',1,1,3,1,5,0,2,208,0,0,0,(uint8_t)sent,1,0,0,0,0,1,103};
        memset(out,sent,12288);
        memcpy(out,frame,sizeof frame);
        return 12288;
    }
    if (sent++) {
        const uint8_t key[] = {2,'T','R',1,1,3,1,5,0,2,208,0,0,0,1,1,0,0,0,0,1,103};
        memcpy(out,key,sizeof key);
        return sizeof key;
    }
    memcpy(out,"\1\xff\xd8",3);
    memset(out+3,42,524286);
    return 524289;
}
void td_screen_close(void) {}
