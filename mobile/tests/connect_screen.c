// Deterministic capture backend for the real macOS CLI in connect.py.
#include <stdint.h>
#include <string.h>

static int ready;
int32_t td_screen_open(uint32_t role, const uint8_t *name, size_t n) {
    return role==1 && n==5 && !memcmp(name,"Alice",5);
}
int32_t td_screen_pump(void) { return 1; }
int32_t td_screen_resize(uint32_t w,uint32_t h,uint32_t scale,uint32_t pw,uint32_t ph,uint8_t quality) {
    return w==1280 && h==720 && scale==1 && pw==1280 && ph==720 && quality==0;
}
int32_t td_screen_apply(const uint8_t *p,size_t n) {
    return ready=(n==1 && p[0]==17);
}
uint64_t td_screen_take(uint8_t *out,size_t cap) {
    if (!ready || cap<524289) return 0;
    ready=0;
    memcpy(out,"\1\xff\xd8",3);
    memset(out+3,42,524286);
    return 524289;
}
void td_screen_close(void) {}
