// Uses only a generated local image. No network, screen recording or input injection.
#import "../cli/native/screen.m"
#include <assert.h>

static unsigned drainAcks(void) {
    uint8_t out[65537];
    unsigned acks = 0;
    for (int i = 0; i < 4; i++) {
        assert(td_screen_pump());
        uint64_t size;
        while ((size = td_screen_take(out,sizeof out))) {
            if (out[0] == 16) { assert(size == 1); acks++; }
        }
    }
    return acks;
}

int main(void) {
    @autoreleasepool {
        uint8_t out[1024];
        assert(td_screen_open(4,(const uint8_t *)"fixture",7));
        assert(td_screen_pump());
        assert(!connecting.hidden);
        assert(td_screen_take(out,sizeof out)==12 && out[0]==10);
        assert(OSReadLittleInt32(out,4)>0 && OSReadLittleInt32(out,8)>0);
        NSButton *toggle = bar.arrangedSubviews[1];
        BOOL original = folded;
        [toggle performClick:nil];
        assert(folded != original);
        [toggle performClick:nil];
        assert(folded == original);
        NSBitmapImageRep *image = [[NSBitmapImageRep alloc] initWithBitmapDataPlanes:NULL pixelsWide:16 pixelsHigh:10 bitsPerSample:8 samplesPerPixel:3 hasAlpha:NO isPlanar:NO colorSpaceName:NSDeviceRGBColorSpace bytesPerRow:0 bitsPerPixel:0];
        memset(image.bitmapData,120,image.bytesPerRow*image.pixelsHigh);
        NSMutableData *packet = [NSMutableData dataWithBytes:(uint8_t[]){1} length:1];
        [packet appendData:[image representationUsingType:NSBitmapImageFileTypeJPEG properties:@{}]];
        assert(td_screen_apply(packet.bytes,packet.length));
        assert(connecting.hidden);
        assert(drainAcks()==1);
        assert(!td_screen_apply((uint8_t[]){1,0,1},3));
        assert(drainAcks()==0);
        [window close];
        assert(!td_screen_pump());
        td_screen_close();
    }
}
