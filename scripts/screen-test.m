// Uses only a generated local image. No network, screen recording or input injection.
#import "../cli/native/screen.m"
#include <assert.h>

@interface TestHost : TandemRemoteDesktopSession
@property NSUInteger lockRequests;
@end
@implementation TestHost
- (void)lockOnDisconnect { self.lockRequests++; }
- (void)restorePhysicalDisplays {}
@end

static void testDisconnect(void) {
    for (int started=0;started<=1;started++) {
        TestHost *host=[[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:NO cursorMode:0 qualityPreset:0 logicalW:1280 logicalH:720 hiDPI:NO maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:NULL videoCb:NULL endedCb:NULL userData:NULL];
        if (started) [host beginStreamingWithH264:NO];
        [host notifyEnded:"local_disconnected"];
        [host stop];
        [host stop];
        assert(host.lockRequests==started);
    }
}

@implementation TandemRemoteDesktopSession (SyntheticFrames)
- (void)testEncode:(CVPixelBufferRef)buffer {
    dispatch_sync(_encodeQueue, ^{
        self->_streaming=YES;
        assert([self encodeH264BufferOnEncodeQueue:buffer quality:self->_qualityPreset]);
        assert(VTCompressionSessionCompleteFrames(self->_vtSession,kCMTimeInvalid)==noErr);
    });
}
@end

static void testCompression(void) {
    CVPixelBufferRef pixel=NULL;
    assert(CVPixelBufferCreate(NULL,1280,720,kCVPixelFormatType_32BGRA,(__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey:@{}},&pixel)==0);
    CVPixelBufferLockBaseAddress(pixel,0);
    for (int y=0;y<720;y++) {
        uint32_t *row=(uint32_t *)((uint8_t *)CVPixelBufferGetBaseAddress(pixel)+CVPixelBufferGetBytesPerRow(pixel)*y);
        for (int x=0;x<1280;x++) row[x]=0xff000000 | ((x/5)<<16) | ((y/3)<<8) | ((x^y)&255);
    }
    CVPixelBufferUnlockBaseAddress(pixel,0);
    NSMutableData *packet=[NSMutableData dataWithLength:1048577];
    for (uint8_t preset=0;preset<3;preset++) {
        TandemRemoteDesktopSession *session=[[TandemRemoteDesktopSession alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:YES cursorMode:0 qualityPreset:preset logicalW:1280 logicalH:720 hiDPI:NO maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:onJPEG videoCb:onVideo endedCb:NULL userData:&role];
        [session testEncode:pixel];
        uint8_t *p=packet.mutableBytes;
        size_t n=td_screen_take(p,packet.length);
        fprintf(stderr,"H.264 preset %d: %zu bytes from %zu BGRA bytes\n",preset,n,CVPixelBufferGetDataSize(pixel));
        assert(n>21 && n<CVPixelBufferGetDataSize(pixel) && p[0]==2 && (p[5]&3)==3 && p[6]==1);
        assert(td_screen_apply(p,n) && picture.width==1280 && picture.height==720 && extended);
    }
    CVPixelBufferRelease(pixel);
}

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

static NSEvent *mouse(NSEventType type, CGFloat x, CGFloat y) {
    return [NSEvent mouseEventWithType:type location:NSMakePoint(x,y) modifierFlags:NSEventModifierFlagShift timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1];
}

static void testDrag(void) {
    TDCanvas *canvas=(TDCanvas *)window.contentView;
    uint8_t b[32];
    CGFloat y=NSMidY(canvas.bounds), x=NSMidX(canvas.bounds);
    [canvas mouseDown:mouse(NSEventTypeLeftMouseDown,x,y)];
    for (int i=1;i<=100;i++) [canvas mouseDragged:mouse(NSEventTypeLeftMouseDragged,x+i,y)];
    [canvas mouseDragged:mouse(NSEventTypeLeftMouseDragged,-20,y)];
    [canvas mouseUp:mouse(NSEventTypeLeftMouseUp,-20,y)];
    assert(td_screen_take(b,sizeof b)==12 && b[1]==1 && b[3]==1);
    assert(td_screen_take(b,sizeof b)==12 && !b[1] && OSReadLittleInt32(b,4)>32768);
    int last=OSReadLittleInt32(b,4);
    assert(td_screen_take(b,sizeof b)==12 && b[1]==2 && OSReadLittleInt32(b,4)==last);
    [canvas mouseDown:mouse(NSEventTypeLeftMouseDown,-1,y)];
    [canvas mouseUp:mouse(NSEventTypeLeftMouseUp,x,y)];
    assert(!td_screen_take(b,sizeof b));
    [canvas rightMouseDown:mouse(NSEventTypeRightMouseDown,x,y)];
    [canvas rightMouseDragged:mouse(NSEventTypeRightMouseDragged,x+10,y)];
    [canvas windowDidResignKey:[NSNotification notificationWithName:NSWindowDidResignKeyNotification object:window]];
    [canvas rightMouseUp:mouse(NSEventTypeRightMouseUp,x,y)];
    assert(td_screen_take(b,sizeof b)==12 && b[2]==2 && b[1]==1);
    assert(td_screen_take(b,sizeof b)==12 && b[2]==2 && !b[1]);
    assert(td_screen_take(b,sizeof b)==1 && b[0]==15);
    assert(!td_screen_take(b,sizeof b));
    [canvas otherMouseDown:mouse(NSEventTypeOtherMouseDown,x,y)];
    [canvas otherMouseDragged:mouse(NSEventTypeOtherMouseDragged,x+20,y)];
    [canvas otherMouseUp:mouse(NSEventTypeOtherMouseUp,x+20,y)];
    for (int action=0;action<3;action++) {
        assert(td_screen_take(b,sizeof b)==12 && b[2]==1 && b[1]==(action==0 ? 1 : action==1 ? 0 : 2));
    }
    for (int i=0;i<3;i++) {
        [canvas mouseDown:mouse(NSEventTypeLeftMouseDown,x,y)];
        [canvas mouseUp:mouse(NSEventTypeLeftMouseUp,x,y)];
    }
    for (int i=0;i<6;i++) assert(td_screen_take(b,sizeof b)==12 && b[1]==1+i%2);
}

static void testClipboard(NSBitmapImageRep *image) {
    board=[NSPasteboard pasteboardWithUniqueName];
    NSPasteboard *local=board, *remote=[NSPasteboard pasteboardWithUniqueName];
    uint8_t b[65537];
    NSEvent *copy=[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand timestamp:0 windowNumber:window.windowNumber context:nil characters:@"c" charactersIgnoringModifiers:@"c" isARepeat:NO keyCode:8];
    assert([window.contentView performKeyEquivalent:copy]);
    assert(td_screen_take(b,sizeof b)==7 && b[0]==20);
    board=remote;
    NSString *text=[@"中文🙂" stringByPaddingToLength:51000 withString:@"a" startingAtIndex:0];
    [board setString:text forType:NSPasteboardTypeString];
    assert(sendBoard(serial,0));
    board=local;
    for (int i=0;i<2;i++) {
        size_t n=td_screen_take(b,sizeof b);
        assert(n>15 && b[0]==21 && td_screen_apply(b,n));
    }
    assert([[local stringForType:NSPasteboardTypeString] isEqual:text]);
    requestBoard(0,0);
    assert(td_screen_take(b,sizeof b)==5 && b[0]==22);
    board=remote;
    NSData *png=[image representationUsingType:NSBitmapImageFileTypePNG properties:@{}];
    [remote clearContents]; [remote setData:png forType:NSPasteboardTypePNG];
    assert(sendBoard(serial,0));
    board=local;
    size_t n=td_screen_take(b,sizeof b);
    assert(n>15 && b[1]==1 && td_screen_apply(b,n));
    assert([[local dataForType:NSPasteboardTypePNG] isEqual:png]);
    requestBoard(0,0); assert(td_screen_take(b,sizeof b)==5);
    assert(sendBoard(serial,0));
    [local clearContents]; [local setString:@"new" forType:NSPasteboardTypeString];
    n=td_screen_take(b,sizeof b); assert(td_screen_apply(b,n));
    assert([[local stringForType:NSPasteboardTypeString] isEqual:@"new"]);
    NSEvent *paste=[NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:NSEventModifierFlagCommand timestamp:0 windowNumber:window.windowNumber context:nil characters:@"v" charactersIgnoringModifiers:@"v" isARepeat:NO keyCode:9];
    assert([window.contentView performKeyEquivalent:paste]);
    assert(td_screen_take(b,sizeof b)==18 && b[0]==21 && b[2]==8 && !memcmp(b+15,"new",3));
    [local releaseGlobally]; [remote releaseGlobally];
}

int main(void) {
    @autoreleasepool {
        uint8_t out[1024];
        assert(td_screen_open(4,(const uint8_t *)"fixture",7));
        assert(td_screen_pump());
        assert(!connecting.hidden);
        assert(td_screen_take(out,sizeof out)==12 && out[0]==10);
        assert(OSReadLittleInt32(out,4)>0 && OSReadLittleInt32(out,8)>0);
        NSButton *toggle = (NSButton *)bar.subviews[1];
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
        NSEvent *click = [NSEvent mouseEventWithType:NSEventTypeLeftMouseDown location:NSMakePoint(NSMidX(window.contentView.bounds),NSMidY(window.contentView.bounds)) modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:1 clickCount:1 pressure:1];
        for (int i=0;i<180;i++) enqueue((uint8_t[]){13,0,0,1,0,128,0,0,0,128,0,0},12);
        [window.contentView mouseDown:click];
        [window.contentView mouseUp:click];
        int packets = 0, scroll = 0;
        while (td_screen_take(out,sizeof out) && out[0]==13) { packets++; scroll+=(int8_t)out[3]; }
        fprintf(stderr,"scroll packets before click: %d, accepts first click: %d\n",packets,[window.contentView acceptsFirstMouse:click]);
        assert(scroll==180 && packets<64 && out[0]==11 && out[1]==1);
        assert(td_screen_take(out,sizeof out)==12 && out[1]==2);
        assert([window.contentView acceptsFirstMouse:click]);
        testDrag();
        testCompression();
        testClipboard(image);
        folded=YES; [(TDCanvas *)window.contentView fold]; [window.contentView layoutSubtreeIfNeeded];
        assert(NSWidth(capsule.frame)==36 && NSHeight(capsule.frame)<64 && !health.hidden && toggle.hidden);
        folded=NO; [(TDCanvas *)window.contentView fold]; [window.contentView layoutSubtreeIfNeeded];
        assert(NSWidth(capsule.frame)==44 && NSHeight(capsule.frame)>300);
        for (NSButton *b in bar.subviews) {
            assert(NSHeight(b.frame)>0 && NSContainsRect(bar.bounds,b.frame));
            if ([b isKindOfClass:NSButton.class] && b.tag!=2) assert(b.image);
            NSPoint center=[b convertPoint:NSMakePoint(NSMidX(b.bounds),NSMidY(b.bounds)) toView:window.contentView];
            assert([window.contentView hitTest:center]==b);
        }
        uint8_t delta[21]={0}, key[21]={0}; key[4]=1;
        enqueue((uint8_t[]){15},1);
        for (int i=0;i<4;i++) onVideo(NULL,delta,sizeof delta);
        assert(waitingKey && needSync && !video.count);
        assert(td_screen_take(out,sizeof out)==1 && out[0]==15);
        assert(td_screen_pump()); drainAcks(); onVideo(NULL,delta,sizeof delta);
        assert(!video.count && waitingKey);
        onVideo(NULL,key,sizeof key);
        assert(td_screen_take(out,sizeof out)==22 && out[5]==1 && out[6]==1);
        [window close];
        assert(!td_screen_pump());
        td_screen_close();
        testDisconnect();
    }
}
