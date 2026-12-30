#pragma once
#include <stdint.h>
#include <string.h>

// H.264 user_data_unregistered SEI. Hex digits never form an Annex B start
// code. Older decoders can ignore this NAL without a protocol upgrade.
static const uint8_t td_caret_prefix[] = {
    0,0,0,1,6,5,24,'T','a','n','d','e','m','C','a','r','e','t','P','o','s','0','1'
};
enum { TD_CARET_SIZE = sizeof(td_caret_prefix)+9, TD_CARET_LINE_SIZE = TD_CARET_SIZE+4 };
static inline void td_write_caret(uint8_t *out, uint32_t point) {
    memcpy(out,td_caret_prefix,sizeof(td_caret_prefix));
    for (int i=0;i<8;i++) out[sizeof(td_caret_prefix)+i]="0123456789abcdef"[(point>>(28-i*4))&15];
    out[TD_CARET_SIZE-1]=0x80;
}
// Version 2 also carries the insertion line height normalized to the display.
static inline void td_write_caret_line(uint8_t *out,uint32_t point,uint16_t height) {
    td_write_caret(out,point);
    out[6]+=4;
    out[sizeof(td_caret_prefix)-1]='2';
    for (int i=0;i<4;i++) out[TD_CARET_SIZE-1+i]="0123456789abcdef"[(height>>(12-i*4))&15];
    out[TD_CARET_LINE_SIZE-1]=0x80;
}
static inline size_t td_parse_caret(const uint8_t *p,size_t n,uint32_t *point,uint16_t *height) {
    *point=0; *height=0;
    if (n<TD_CARET_SIZE+5 || memcmp(p,td_caret_prefix,6) || memcmp(p+7,td_caret_prefix+7,15)) return 0;
    int extended=p[sizeof(td_caret_prefix)-1]=='2';
    size_t size=extended ? TD_CARET_LINE_SIZE : TD_CARET_SIZE;
    if ((!extended && p[sizeof(td_caret_prefix)-1]!='1') || p[6]!=size-8 || n<size+5 || p[size-1]!=0x80) return 0;
    uint64_t value=0;
    for (size_t i=0;i<size-sizeof(td_caret_prefix)-1;i++) {
        uint8_t c=p[sizeof(td_caret_prefix)+i];
        if (c>='0' && c<='9') c-='0';
        else if (c>='a' && c<='f') c=c-'a'+10;
        else return 0;
        value=(value<<4)|c;
    }
    if (extended) { *height=(uint16_t)value; value>>=16; }
    *point=(uint32_t)value;
    return size;
}
