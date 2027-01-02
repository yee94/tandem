// Uses only a generated local image. No network, screen recording or input injection.
#import "../cli/native/screen.m"
#include <assert.h>

static unsigned drainAcks(void);

@interface TestHost : TandemRemoteDesktopSession
@property NSUInteger lockRequests;
@end
@implementation TestHost
- (void)lockOnDisconnect { self.lockRequests++; }
- (void)restorePhysicalDisplays {}
@end

static NSEvent *fixtureKey(NSEventType type, uint16_t code, NSString *text, NSEventModifierFlags mods, BOOL repeat) {
    return [NSEvent keyEventWithType:type location:NSZeroPoint modifierFlags:mods timestamp:NSProcessInfo.processInfo.systemUptime windowNumber:window.windowNumber context:nil characters:text charactersIgnoringModifiers:text isARepeat:repeat keyCode:code];
}

static void testRemoteTyping(void) {
    uint8_t b[16];
    assert(window.firstResponder == ((TDCanvas *)window.contentView).input);
    // Focus returned while Command was held. Its first event here is a release.
    [window.contentView flagsChanged:fixtureKey(NSEventTypeFlagsChanged,55,@"",0,NO)];
    if (td_screen_take(b,sizeof b)) assert(b[0]==12 && !b[1] && b[2]==55);
    [window.contentView flagsChanged:fixtureKey(NSEventTypeFlagsChanged,55,@"",NSEventModifierFlagCommand,NO)];
    assert(td_screen_take(b,sizeof b)==5 && b[1]==1 && b[2]==55 && b[3]==8);
    // A missed modifier release is reconciled before the next ordinary key.
    [window.contentView keyDown:fixtureKey(NSEventTypeKeyDown,49,@" ",0,NO)];
    [window.contentView keyUp:fixtureKey(NSEventTypeKeyUp,49,@" ",0,NO)];
    assert(td_screen_take(b,sizeof b)==5 && b[1]==0 && b[2]==55);
    CGEventSourceRef source = CGEventSourceCreate(kCGEventSourceStatePrivate);
    assert(tandem_rd_key_tap(0)==kCGHIDEventTap);
    for (int down=1;down>=0;--down) {
        assert(td_screen_take(b,sizeof b)==5 && b[1]==down && b[2]==49 && !b[3]);
        assert(tandem_rd_key_tap(b[2])==kCGSessionEventTap);
        CGEventRef ev = tandem_rd_keyboard_event(source,b[1],b[2],b[3],b[4]);
        assert(ev && CGEventGetType(ev)==(down?kCGEventKeyDown:kCGEventKeyUp));
        assert(CGEventGetIntegerValueField(ev,kCGKeyboardEventKeycode)==49 && !CGEventGetFlags(ev));
        assert(CGEventGetIntegerValueField(ev,kCGEventSourceUserData)==TANDEM_RD_INJECTED_EVENT_TAG);
        CFRelease(ev);
    }
    CFRelease(source);
    for (int i=0;i<3;i++) {
        uint8_t code = ((uint8_t[]){51,49,36})[i];
        NSString *text = @[@"\x7f",@" ",@"\r"][i];
        assert(dispatchCanvasKey(fixtureKey(NSEventTypeKeyDown,code,text,0,NO)));
        if (code==49) assert(dispatchCanvasKey(fixtureKey(NSEventTypeKeyDown,code,text,0,YES)));
        assert(dispatchCanvasKey(fixtureKey(NSEventTypeKeyUp,code,text,0,NO)));
        assert(td_screen_take(b,sizeof b)==5 && !memcmp(b,(uint8_t[]){12,1,code,0,0},5));
        if (code==49) {
            assert(td_screen_take(b,sizeof b)==5 && !memcmp(b,(uint8_t[]){12,1,49,0,1},5));
            assert(tandem_rd_key_tap(b[2])==kCGSessionEventTap);
        }
        assert(td_screen_take(b,sizeof b)==5 && !memcmp(b,(uint8_t[]){12,0,code,0,0},5));
    }
    TDCanvas *canvas=(TDCanvas *)window.contentView;
    assert(canvas.input.inputContext);
    assert([window makeFirstResponder:canvas]);
    [canvas windowDidBecomeKey:[NSNotification notificationWithName:NSWindowDidBecomeKeyNotification object:window]];
    assert(window.firstResponder==canvas.input);
    NSRange none=NSMakeRange(NSNotFound,0);
    [canvas.input setMarkedText:@"nihao" selectedRange:NSMakeRange(5,0) replacementRange:none];
    assert(canvas.input.hasMarkedText && !queue.count);
    [canvas.input insertText:@"你好" replacementRange:none];
    assert(!canvas.input.hasMarkedText && td_screen_take(b,sizeof b)==7 && b[0]==14 && !memcmp(b+1,"你好",6));
    assert(dispatchCanvasKey(fixtureKey(NSEventTypeKeyUp,49,@" ",0,NO)) && !queue.count);
    for (int i=0;i<3;i++) {
        [canvas.input setMarkedText:@"ni" selectedRange:NSMakeRange(2,0) replacementRange:none];
        [canvas.input setMarkedText:@"nihao" selectedRange:NSMakeRange(5,0) replacementRange:none];
        assert(canvas.input.hasMarkedText && [canvas.input.string isEqualToString:@"nihao"] && !queue.count);
        [canvas.input insertText:@"你好" replacementRange:none];
        assert(!canvas.input.string.length && td_screen_take(b,sizeof b)==7 && !memcmp(b+1,"你好",6) && !queue.count);
    }
    [canvas.input setMarkedText:@"ni" selectedRange:NSMakeRange(2,0) replacementRange:none];
    [canvas releaseInput];
    assert(!canvas.input.hasMarkedText && td_screen_take(b,sizeof b)==1 && b[0]==15 && !queue.count);
    uint8_t sei[TD_CARET_LINE_SIZE+5]={0};
    uint32_t point;
    uint16_t height;
    td_write_caret(sei,0x40008000);
    assert(!td_parse_caret(sei,TD_CARET_SIZE,&point,&height));
    assert(td_parse_caret(sei,sizeof sei,&point,&height)==TD_CARET_SIZE && point==0x40008000 && !height);
    [canvas updateCaret:point height:height];
    NSRect frame=AVMakeRectWithAspectRatioInsideRect(picture,canvas.bounds);
    [canvas.input setMarkedText:@"zhe" selectedRange:NSMakeRange(3,0) replacementRange:none];
    NSRect initial=canvas.compositionRect;
    assert(fabs(NSMinX(initial)-NSMinX(frame)-NSWidth(frame)/4)<5);
    assert(fabs(NSMidY(initial)-NSMidY(frame)-9)<2);
    [canvas updateCaret:0 height:0];
    TDMarkedText *overlay=nil;
    for (NSView *view in canvas.subviews) if ([view isKindOfClass:TDMarkedText.class]) overlay=(TDMarkedText *)view;
    assert(overlay && overlay==window.firstResponder && ![overlay hitTest:NSZeroPoint]);
    [canvas.input setMarkedText:@"" selectedRange:NSMakeRange(0,0) replacementRange:none];
    assert(!canvas.input.hasMarkedText && !overlay.string.length);
    [canvas.input setMarkedText:@"zhe'y" selectedRange:NSMakeRange(5,0) replacementRange:none];
    assert([overlay.string isEqualToString:@"zhe'y"] && !overlay.hidden);
    assert(NSMinX(canvas.compositionRect)==NSMinX(initial) && NSMidY(canvas.compositionRect)==NSMidY(initial));
    td_write_caret_line(sei,0xc0004000,2048);
    assert(td_parse_caret(sei,sizeof sei,&point,&height)==TD_CARET_LINE_SIZE && point==0xc0004000 && height==2048);
    [canvas updateCaret:point height:height];
    assert(NSMinX(canvas.compositionRect)==NSMinX(initial));
    NSSize original=canvas.bounds.size;
    [canvas setBoundsSize:NSMakeSize(original.width*0.75,original.height*0.75)];
    assert(fabs(NSMidY(canvas.compositionRect)-NSMidY(initial)*0.75)<1);
    [canvas setBoundsSize:original];
    [canvas.input cancelComposition];
    assert(!overlay.string.length && !overlay.layer.backgroundColor);
    assert(NSMinX(canvas.compositionRect)>NSMidX(frame));
    assert(fabs(NSMidY(canvas.compositionRect)-(NSMaxY(frame)-NSHeight(frame)*(0.25-1.0/64)))<1);
    [canvas releaseInput];
    assert(td_screen_take(b,sizeof b)==1 && b[0]==15);
}

static void testInputPriority(void) {
    assert(role == 4 && !queue.count);
    uint8_t b[32];
    for (int i=0;i<171;i++) enqueue((uint8_t[]){21,1,(uint8_t)i},3);
    enqueue((uint8_t[]){12,1,7,0,0},5);
    enqueue((uint8_t[]){12,0,7,0,0},5);
    enqueue((uint8_t[]){15},1);
    enqueue((uint8_t[]){14,65},2);
    enqueue((uint8_t[]){15},1);
    assert(td_screen_take_input(b,sizeof b)==5 && b[1]==1);
    assert(td_screen_take_input(b,sizeof b)==5 && b[1]==0);
    assert(td_screen_take_input(b,sizeof b)==1 && b[0]==15);
    assert(!td_screen_take_input(b,sizeof b));
    for (int i=0;i<171;i++) assert(td_screen_take(b,sizeof b)==3 && b[2]==i);
    assert(td_screen_take(b,sizeof b)==2 && b[0]==14);
    assert(td_screen_take(b,sizeof b)==1 && b[0]==15);
    assert(!queue.count);
}

static void testDisconnect(void) {
    for (int started=0;started<=1;started++) {
        TestHost *host=[[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:NO cursorMode:0 qualityPreset:0 logicalW:1280 logicalH:720 hiDPI:NO maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:NULL videoCb:NULL endedCb:NULL userData:NULL];
        if (started) [host beginStreamingWithH264:NO];
        [host notifyEnded:"local_disconnected"];
        [host stop];
        [host stop];
        assert(host.lockRequests==started);
    }
    // Remote viewer disconnect choice (type 27): 0 skips lock, 1 locks as default.
    for (uint8_t lockChoice=0; lockChoice<=1; lockChoice++) {
        TestHost *host=[[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:NO cursorMode:0 qualityPreset:0 logicalW:1280 logicalH:720 hiDPI:NO maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:NULL videoCb:NULL endedCb:NULL userData:NULL];
        [host beginStreamingWithH264:NO];
        role = 1;
        capture = (__bridge void *)host;
        streaming = YES;
        ended = false;
        assert(!td_screen_apply((uint8_t[]){27}, 1));
        assert(!td_screen_apply((uint8_t[]){27, 2}, 2));
        assert(!ended);
        assert(td_screen_apply((uint8_t[]){27, lockChoice}, 2) == 1);
        assert(ended);
        capture = NULL;
        role = 0;
        streaming = NO;
        [host stop];
        assert(host.lockRequests == lockChoice);
    }
}

static void testViewerDisconnectChoice(void) {
    uint8_t out[32];
    for (int lockChoice=0; lockChoice<=1; lockChoice++) {
        closingUntil = 0;
        disconnectPromptOpen = NO;
        ended = false;
        enqueue((uint8_t[]){11, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0}, 12);
        finishDisconnect(lockChoice != 0);
        assert(closingUntil > 0 && !ended);
        assert(td_screen_pump() == 1);
        assert(td_screen_take(out, sizeof out) == 2 && out[0] == 27 && out[1] == (uint8_t)lockChoice);
        assert(td_screen_take(out, sizeof out) == 0);
        // In-flight frames arriving while closing are ignored cleanly.
        assert(td_screen_apply((uint8_t[]){1, 0, 1}, 3) == 1);
        closingUntil = CACurrentMediaTime() - 0.1;
        assert(!td_screen_pump() && ended);
        closingUntil = 0;
        ended = false;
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
- (void)testPushFrame:(CVPixelBufferRef)buffer {
    [_stateLock lock];
    if (_latestBuffer) CVPixelBufferRelease(_latestBuffer);
    _latestBuffer = CVPixelBufferRetain(buffer);
    _latestBufferRevision = _viewRevision;
    _contentSeq += 1;
    _streaming = YES;
    _encoding = YES;
    [_stateLock unlock];
    dispatch_sync(_encodeQueue, ^{
        [self encodeAndEmitLatest];
        if (self->_useH264 && self->_vtSession) {
            VTCompressionSessionCompleteFrames(self->_vtSession, kCMTimeInvalid);
        }
    });
}
- (void)testTriggerStaticRefine {
    dispatch_sync(_encodeQueue, ^{
        [self runStaticRefineOnEncodeQueue];
        if (self->_useH264 && self->_vtSession) {
            VTCompressionSessionCompleteFrames(self->_vtSession, kCMTimeInvalid);
        }
    });
}
- (void)testTriggerKeepalive {
    dispatch_sync(_encodeQueue, ^{
        [self maybeSendKeepalive];
        if (self->_useH264 && self->_vtSession) {
            VTCompressionSessionCompleteFrames(self->_vtSession, kCMTimeInvalid);
        }
    });
}
@end

typedef struct {
    VTDecompressionSessionRef dec;
    CMVideoFormatDescriptionRef fmt;
    CVPixelBufferRef lastDecoded;
} TestH264Decoder;

static void testH264DecCb(void *refCon, void *srcRef, OSStatus status, VTDecodeInfoFlags flags, CVImageBufferRef img, CMTime pts, CMTime dur) {
    (void)srcRef; (void)flags; (void)pts; (void)dur;
    TestH264Decoder *d = (TestH264Decoder *)refCon;
    if (status == noErr && img) {
        if (d->lastDecoded) CVPixelBufferRelease(d->lastDecoded);
        d->lastDecoded = CVPixelBufferRetain(img);
    }
}

static BOOL testH264DecodePacket(TestH264Decoder *d, const uint8_t *pkt, size_t len) {
    if (!d || len <= 21 || pkt[0] != 2) return NO;
    const uint8_t *annexB = pkt + 17;
    size_t n = len - 17;
    NSData *sps = nil, *pps = nil;
    NSMutableData *avcc = [NSMutableData dataWithCapacity:n + 16];
    size_t pos = 0;
    while (pos < n) {
        size_t sc = 0;
        if (!tandem_rd_is_start_code(annexB, n, pos, &sc)) { pos++; continue; }
        size_t start = pos + sc, end = start;
        while (end < n) {
            size_t nextSc = 0;
            if (tandem_rd_is_start_code(annexB, n, end, &nextSc)) break;
            end++;
        }
        size_t nalLen = end - start;
        if (nalLen > 0) {
            uint8_t nt = annexB[start] & 0x1F;
            if (nt == 7) sps = [NSData dataWithBytes:annexB + start length:nalLen];
            else if (nt == 8) pps = [NSData dataWithBytes:annexB + start length:nalLen];
            else if (nt != 9 && nt != 6) {
                uint32_t be = CFSwapInt32HostToBig((uint32_t)nalLen);
                [avcc appendBytes:&be length:4];
                [avcc appendBytes:annexB + start length:nalLen];
            }
        }
        pos = end;
    }
    if (sps && pps) {
        const uint8_t *sets[2] = { sps.bytes, pps.bytes };
        size_t lens[2] = { sps.length, pps.length };
        CMVideoFormatDescriptionRef nextFmt = NULL;
        if (CMVideoFormatDescriptionCreateFromH264ParameterSets(NULL, 2, sets, lens, 4, &nextFmt) == noErr && nextFmt) {
            if (d->dec) { VTDecompressionSessionInvalidate(d->dec); CFRelease(d->dec); d->dec = NULL; }
            if (d->fmt) CFRelease(d->fmt);
            d->fmt = nextFmt;
            VTDecompressionOutputCallbackRecord cb = { testH264DecCb, d };
            NSDictionary *attrs = @{ (__bridge NSString *)kCVPixelBufferPixelFormatTypeKey: @(kCVPixelFormatType_32BGRA) };
            assert(VTDecompressionSessionCreate(NULL, d->fmt, NULL, (__bridge CFDictionaryRef)attrs, &cb, &d->dec) == noErr);
        }
    }
    if (!d->dec || !d->fmt || !avcc.length) return NO;
    CMBlockBufferRef bb = NULL;
    assert(CMBlockBufferCreateWithMemoryBlock(NULL, NULL, avcc.length, NULL, NULL, 0, avcc.length, 0, &bb) == kCMBlockBufferNoErr);
    assert(CMBlockBufferReplaceDataBytes(avcc.bytes, bb, 0, avcc.length) == kCMBlockBufferNoErr);
    CMSampleTimingInfo ti = { CMTimeMake(1, 60), CMTimeMake(0, 60), kCMTimeInvalid };
    size_t sz = avcc.length;
    CMSampleBufferRef sb = NULL;
    assert(CMSampleBufferCreateReady(NULL, bb, d->fmt, 1, 1, &ti, 1, &sz, &sb) == noErr);
    CFRelease(bb);
    VTDecodeInfoFlags df = 0;
    OSStatus st = VTDecompressionSessionDecodeFrame(d->dec, sb, 0, NULL, &df);
    VTDecompressionSessionWaitForAsynchronousFrames(d->dec);
    CFRelease(sb);
    return st == noErr && d->lastDecoded != NULL;
}

static void testH264DecoderFree(TestH264Decoder *d) {
    if (d->lastDecoded) { CVPixelBufferRelease(d->lastDecoded); d->lastDecoded = NULL; }
    if (d->dec) { VTDecompressionSessionInvalidate(d->dec); CFRelease(d->dec); d->dec = NULL; }
    if (d->fmt) { CFRelease(d->fmt); d->fmt = NULL; }
}

static CVPixelBufferRef makeSharpDesktopBGRA(size_t w, size_t h, int shift) {
    CVPixelBufferRef pb = NULL;
    assert(CVPixelBufferCreate(NULL, w, h, kCVPixelFormatType_32BGRA,
        (__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{}}, &pb) == 0);
    CVPixelBufferLockBaseAddress(pb, 0);
    uint8_t *base = (uint8_t *)CVPixelBufferGetBaseAddress(pb);
    size_t stride = CVPixelBufferGetBytesPerRow(pb);
    for (size_t y = 0; y < h; y++) {
        uint32_t *row = (uint32_t *)(base + y * stride);
        size_t sy = (y + (size_t)shift) % h;
        for (size_t x = 0; x < w; x++) {
            uint8_t v = 240;
            if (x < w / 5) {
                v = 36;
                if ((sy % 28) >= 10 && (sy % 28) <= 18 && x >= 16 && x <= w / 5 - 24 && ((x + (sy / 28) * 7) % 5 != 0)) v = 210;
            } else {
                size_t line = sy / 22, ly = sy % 22;
                size_t col = (x - w / 5) / 10, lx = (x - w / 5) % 10;
                size_t lineLen = 20 + ((line * 37) % 55);
                if (col >= 4 && col < lineLen && ly >= 4 && ly <= 16) {
                    size_t hval = (line * 131 + col * 17) & 15;
                    if (lx == 2 || ly == 5 || (ly == 11 && (hval & 1)) || ((lx + ly + hval) % 7 == 0)) v = 30;
                }
            }
            if (y < 32) v = 50;
            row[x] = 0xff000000u | ((uint32_t)v << 16) | ((uint32_t)v << 8) | (uint32_t)v;
        }
    }
    CVPixelBufferUnlockBaseAddress(pb, 0);
    return pb;
}

static double bgraLumaPsnr(CVPixelBufferRef refPb, CVPixelBufferRef decPb) {
    CVPixelBufferLockBaseAddress(refPb, kCVPixelBufferLock_ReadOnly);
    CVPixelBufferLockBaseAddress(decPb, kCVPixelBufferLock_ReadOnly);
    size_t w = CVPixelBufferGetWidth(refPb), h = CVPixelBufferGetHeight(refPb);
    const uint8_t *rBase = (const uint8_t *)CVPixelBufferGetBaseAddress(refPb);
    size_t rStride = CVPixelBufferGetBytesPerRow(refPb);
    const uint8_t *dBase = (const uint8_t *)CVPixelBufferGetBaseAddress(decPb);
    size_t dStride = CVPixelBufferGetBytesPerRow(decPb);
    double sse = 0.0;
    for (size_t y = 0; y < h; y++) {
        const uint8_t *rr = rBase + y * rStride;
        const uint8_t *dr = dBase + y * dStride;
        for (size_t x = 0; x < w; x++) {
            double ry = 0.299 * rr[x * 4 + 2] + 0.587 * rr[x * 4 + 1] + 0.114 * rr[x * 4];
            double dy = 0.299 * dr[x * 4 + 2] + 0.587 * dr[x * 4 + 1] + 0.114 * dr[x * 4];
            double diff = ry - dy;
            sse += diff * diff;
        }
    }
    CVPixelBufferUnlockBaseAddress(decPb, kCVPixelBufferLock_ReadOnly);
    CVPixelBufferUnlockBaseAddress(refPb, kCVPixelBufferLock_ReadOnly);
    double mse = sse / ((double)w * (double)h);
    return mse < 1e-9 ? 99.0 : 10.0 * log10((255.0 * 255.0) / mse);
}

static void testH264StaticHDRecovery(void) {
    CVPixelBufferRef sharp = makeSharpDesktopBGRA(1280, 720, 100);
    NSMutableData *pkt = [NSMutableData dataWithLength:1048577];
    uint8_t *p = pkt.mutableBytes;

    TestHost *host = [[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:YES cursorMode:0
                                        qualityPreset:TANDEM_RD_QUALITY_SAVER logicalW:1280 logicalH:720 hiDPI:NO
                                            maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:onJPEG videoCb:onVideo
                                              endedCb:NULL userData:&role];
    // Simulate a degraded low-QP-floor / congested motion frame before going static.
    dispatch_sync(host->_encodeQueue, ^{
        host->_streaming = YES;
        assert([host ensureVtSessionForWidth:1280 height:720 quality:TANDEM_RD_QUALITY_SAVER]);
        if (@available(macOS 13.0, *)) {
            VTSessionSetProperty(host->_vtSession, kVTCompressionPropertyKey_MinAllowedFrameQP, (__bridge CFTypeRef)@42);
        }
    });
    [host testPushFrame:sharp];
    size_t n1 = td_screen_take(p, pkt.length);
    assert(n1 > 21 && n1 <= 1048577 && p[0] == 2 && p[6] == 1 && !memcmp(p + 1, "TR\x01\x01", 4));
    assert(td_screen_apply(p, n1));

    TestH264Decoder dec = {0};
    assert(testH264DecodePacket(&dec, p, n1));
    double beforePsnr = bgraLumaPsnr(sharp, dec.lastDecoded);

    // Backpressure must suppress static HD refinement until the link drains.
    [host setVideoPending:YES delay:0];
    [host testTriggerStaticRefine];
    assert(td_screen_take(p, pkt.length) == 0);

    // Drain backpressure and verify automatic static HD refinement timer fires cleanly.
    [host setRelayVideo:YES];
    [host setVideoPending:NO delay:0.01];
    usleep(500000);
    assert(td_screen_take(p,pkt.length) == 0);
    size_t nRef = 0;
    for (int i = 0; i < 65 && !nRef; i++) {
        usleep(20000);
        nRef = td_screen_take(p, pkt.length);
    }
    assert(nRef > 21 && nRef <= 1048577 && p[0] == 2 && p[5] < 8 && p[6] == 1 && !memcmp(p + 1, "TR\x01\x01", 4));
    assert(td_screen_apply(p, nRef));
    assert(testH264DecodePacket(&dec, p, nRef));
    double afterPsnr = bgraLumaPsnr(sharp, dec.lastDecoded);
    fprintf(stderr, "H.264 static HD recovery: before=%.2f dB (%zu B) -> after=%.2f dB (%zu B)\n",
            beforePsnr, n1, afterPsnr, nRef);
    assert(afterPsnr >= beforePsnr + 8.0 && afterPsnr >= 36.0);

    // Static keepalive after 4s must preserve crisp static HD quality instead of reverting to blur.
    [host->_stateLock lock];
    host->_lastVideoTime = NSProcessInfo.processInfo.systemUptime - 5.0;
    [host->_stateLock unlock];
    [host testTriggerKeepalive];
    size_t nKeep = td_screen_take(p, pkt.length);
    assert(nKeep > 21 && p[0] == 2);
    assert(testH264DecodePacket(&dec, p, nKeep));
    double keepPsnr = bgraLumaPsnr(sharp, dec.lastDecoded);
    fprintf(stderr, "H.264 static keepalive: %.2f dB (%zu B)\n", keepPsnr, nKeep);
    assert(keepPsnr >= afterPsnr - 1.0);

    // Subsequent motion frames right after static refine must encode without drops.
    for (int i = 1; i <= 3; i++) {
        CVPixelBufferRef m = makeSharpDesktopBGRA(1280, 720, 100 + i * 19);
        [host testPushFrame:m];
        size_t nm = td_screen_take(p, pkt.length);
        assert(nm > 21 && p[0] == 2 && td_screen_apply(p, nm));
        CVPixelBufferRelease(m);
    }

    testH264DecoderFree(&dec);
    [host stop];

    // Also verify the healthy-bitrate in-place P-frame static HD refinement path (QUALITY_AUTO).
    TestHost *autoHost = [[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:YES cursorMode:0
                                            qualityPreset:TANDEM_RD_QUALITY_AUTO logicalW:1280 logicalH:720 hiDPI:NO
                                                maxPixelW:1280 maxPixelH:720 readyCb:NULL frameCb:onJPEG videoCb:onVideo
                                                  endedCb:NULL userData:&role];
    dispatch_sync(autoHost->_encodeQueue, ^{
        autoHost->_streaming = YES;
        assert([autoHost ensureVtSessionForWidth:1280 height:720 quality:TANDEM_RD_QUALITY_AUTO]);
        if (@available(macOS 13.0, *)) {
            VTSessionSetProperty(autoHost->_vtSession, kVTCompressionPropertyKey_MinAllowedFrameQP, (__bridge CFTypeRef)@42);
        }
    });
    [autoHost testPushFrame:sharp];
    size_t nAuto1 = td_screen_take(p, pkt.length);
    assert(nAuto1 > 21 && p[0] == 2 && td_screen_apply(p, nAuto1));
    TestH264Decoder dec2 = {0};
    assert(testH264DecodePacket(&dec2, p, nAuto1));
    double autoBefore = bgraLumaPsnr(sharp, dec2.lastDecoded);
    [autoHost testTriggerStaticRefine];
    size_t nAutoRef = td_screen_take(p, pkt.length);
    assert(nAutoRef > 21 && p[0] == 2 && (p[5] & 3) == 3 && td_screen_apply(p, nAutoRef));
    assert(testH264DecodePacket(&dec2, p, nAutoRef));
    double autoAfter = bgraLumaPsnr(sharp, dec2.lastDecoded);
    fprintf(stderr, "H.264 auto static HD: before=%.2f dB (%zu B) -> after=%.2f dB (%zu B)\n",
            autoBefore, nAuto1, autoAfter, nAutoRef);
    assert(autoAfter >= autoBefore + 10.0 && autoAfter >= 38.0);
    for (int i = 1; i <= 3; i++) {
        CVPixelBufferRef nextM = makeSharpDesktopBGRA(1280, 720, 140 + i * 17);
        [autoHost testPushFrame:nextM];
        size_t nAutoNext = td_screen_take(p, pkt.length);
        assert(nAutoNext > 21 && p[0] == 2 && td_screen_apply(p, nAutoNext));
        CVPixelBufferRelease(nextM);
    }
    testH264DecoderFree(&dec2);
    [autoHost stop];
    CVPixelBufferRelease(sharp);
}

static void fillRectBGRA(CVPixelBufferRef pb, size_t x0, size_t y0, size_t rw, size_t rh, uint8_t r, uint8_t g, uint8_t b) {
    CVPixelBufferLockBaseAddress(pb, 0);
    uint8_t *base = (uint8_t *)CVPixelBufferGetBaseAddress(pb);
    size_t stride = CVPixelBufferGetBytesPerRow(pb);
    uint32_t px = 0xff000000u | ((uint32_t)r << 16) | ((uint32_t)g << 8) | (uint32_t)b;
    for (size_t y = y0; y < y0 + rh; y++) {
        uint32_t *row = (uint32_t *)(base + y * stride);
        for (size_t x = x0; x < x0 + rw; x++) row[x] = px;
    }
    CVPixelBufferUnlockBaseAddress(pb, 0);
}

static void assertCanvasRGB(size_t x, size_t y, int er, int eg, int eb) {
    uint8_t r = 0, g = 0, b = 0;
    assert([surface copyJpegCanvasPixelAtX:x y:y r:&r g:&g b:&b]);
    assert(abs((int)r - er) <= 18 && abs((int)g - eg) <= 18 && abs((int)b - eb) <= 18);
}

static void testJpegDirtyRectsAndConsistency(void) {
    const size_t W = 640, H = 360;
    CVPixelBufferRef pb = NULL;
    assert(CVPixelBufferCreate(NULL, W, H, kCVPixelFormatType_32BGRA,
        (__bridge CFDictionaryRef)@{(__bridge NSString *)kCVPixelBufferIOSurfacePropertiesKey: @{}}, &pb) == 0);
    // Asymmetric 4-quadrant baseline verifies top-left origin and exact RGB channel order.
    fillRectBGRA(pb, 0,   0,   W/2, H/2, 230, 30,  30);  // TL = Red
    fillRectBGRA(pb, W/2, 0,   W/2, H/2, 30,  220, 30);  // TR = Green
    fillRectBGRA(pb, 0,   H/2, W/2, H/2, 30,  30,  230); // BL = Blue
    fillRectBGRA(pb, W/2, H/2, W/2, H/2, 230, 220, 30);  // BR = Yellow

    TestHost *host = [[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:NO cursorMode:0
                                        qualityPreset:TANDEM_RD_QUALITY_AUTO logicalW:(uint32_t)W logicalH:(uint32_t)H hiDPI:NO
                                            maxPixelW:(uint32_t)W maxPixelH:(uint32_t)H readyCb:NULL frameCb:onJPEG videoCb:onVideo
                                              endedCb:NULL userData:&role];
    [host setRectCb:onJPEGRect];

    NSMutableData *pkt = [NSMutableData dataWithLength:1048577];
    uint8_t *p = pkt.mutableBytes;

    // 1. Old viewer (without Screen.apply([24])): never emits type 25.
    [host testPushFrame:pb];
    size_t nFull = td_screen_take(p, pkt.length);
    assert(nFull > 4 && nFull <= 524289 && p[0] == 1 && p[1] == 0xff && p[2] == 0xd8);
    assert(td_screen_apply(p, nFull) && picture.width == W && picture.height == H);
    assert(drainAcks() == 1);
    [host ackWithRttMs:10.0];
    assertCanvasRGB(40, 40, 230, 30, 30);
    assertCanvasRGB(W - 40, 40, 30, 220, 30);
    assertCanvasRGB(40, H - 40, 30, 30, 230);
    assertCanvasRGB(W - 40, H - 40, 230, 220, 30);

    fillRectBGRA(pb, 48, 48, 32, 32, 240, 240, 240);
    [host testPushFrame:pb];
    size_t nOldDelta = td_screen_take(p, pkt.length);
    assert(nOldDelta > 4 && p[0] == 1); // Old peer must still receive full type 1.
    assert(td_screen_apply(p, nOldDelta) && drainAcks() == 1);
    [host ackWithRttMs:10.0];

    // 2. Verify Screen.apply([24]) negotiation contract.
    assert(!td_screen_apply((uint8_t[]){24}, 1)); // Viewer rejects type 24.
    uint32_t savedRole = role;
    void *savedCapture = capture;
    role = 1; capture = NULL; jpegDirtyEnabled = NO;
    assert(!td_screen_apply((uint8_t[]){24, 0}, 2));
    assert(td_screen_apply((uint8_t[]){24}, 1) && jpegDirtyEnabled); // Works before capture exists.
    capture = (__bridge void *)host;
    assert(td_screen_apply((uint8_t[]){24}, 1)); // Propagates to active host session.
    role = savedRole; capture = savedCapture;

    // 3. Identical frame produces 0 bytes (duplicate skip).
    [host testPushFrame:pb];
    assert(td_screen_take(p, pkt.length) == 0);

    // 4. Localized top-left change emits type 25 dirty rect and composites cleanly.
    fillRectBGRA(pb, 64, 32, 32, 32, 20, 220, 230); // Cyan in TL
    [host testPushFrame:pb];
    size_t nRect1 = td_screen_take(p, pkt.length);
    assert(nRect1 >= 13 && nRect1 <= 524297 && p[0] == 25 && p[9] == 0xff && p[10] == 0xd8);
    assert(OSReadLittleInt16(p, 1) == 64 && OSReadLittleInt16(p, 3) == 32 &&
           OSReadLittleInt16(p, 5) == 32 && OSReadLittleInt16(p, 7) == 32);
    assert(nRect1 < nFull);
    assert(td_screen_apply(p, nRect1) && drainAcks() == 1);
    [host ackWithRttMs:10.0];
    assertCanvasRGB(80, 48, 20, 220, 230);         // Updated TL patch = Cyan
    assertCanvasRGB(W - 40, 40, 30, 220, 30);      // Untouched TR = Green
    assertCanvasRGB(40, H - 40, 30, 30, 230);      // Untouched BL = Blue
    assertCanvasRGB(W - 40, H - 40, 230, 220, 30); // Untouched BR = Yellow

    // 5. Localized bottom-right change emits type 25 with exact Y orientation.
    fillRectBGRA(pb, 560, 304, 32, 32, 230, 30, 220); // Magenta in BR
    [host testPushFrame:pb];
    size_t nRect2 = td_screen_take(p, pkt.length);
    assert(nRect2 >= 13 && p[0] == 25 && p[9] == 0xff && p[10] == 0xd8);
    assert(OSReadLittleInt16(p, 1) == 560 && OSReadLittleInt16(p, 3) == 304 &&
           OSReadLittleInt16(p, 5) == 32 && OSReadLittleInt16(p, 7) == 32);
    assert(td_screen_apply(p, nRect2) && drainAcks() == 1);
    [host ackWithRttMs:10.0];
    assertCanvasRGB(576, 320, 230, 30, 220);       // Updated BR patch = Magenta
    assertCanvasRGB(80, 48, 20, 220, 230);         // Previous TL patch still Cyan
    fprintf(stderr, "JPEG dirty rects: full=%zu B, TL 32x32=%zu B, BR 32x32=%zu B\n", nFull, nRect1, nRect2);

    // 6. Large change (>= 65% area) automatically falls back to full type 1.
    fillRectBGRA(pb, 0, 0, W, (H * 3) / 4, 180, 180, 180);
    [host testPushFrame:pb];
    size_t nBig = td_screen_take(p, pkt.length);
    assert(nBig > 4 && p[0] == 1 && td_screen_apply(p, nBig) && drainAcks() == 1);
    [host ackWithRttMs:10.0];

    // 7. Packet loss recovery: dropped type 25 (no ACK) + forceKeyframe (17) -> host resends full type 1.
    fillRectBGRA(pb, 16, 16, 32, 32, 10, 240, 10);
    [host testPushFrame:pb];
    size_t nLost = td_screen_take(p, pkt.length);
    assert(nLost >= 13 && p[0] == 25);
    NSData *savedValidPatch = [NSData dataWithBytes:p length:nLost];
    // Simulate loss: do NOT deliver nLost and do NOT ack. Host receives forceKeyframe (17).
    [host forceKeyframe];
    dispatch_sync(host->_encodeQueue, ^{});
    size_t nRecover = td_screen_take(p, pkt.length);
    assert(nRecover > 4 && p[0] == 1); // Full frame resync!
    assert(td_screen_apply(p, nRecover) && drainAcks() == 1);
    [host ackWithRttMs:10.0];
    assertCanvasRGB(32, 32, 10, 240, 10);

    // 8. Viewer rejects corrupt/mismatched type 25 packets (returns 0, no ACK).
    assert(!td_screen_apply((uint8_t[]){25, 0, 0, 0, 0, 16, 0, 16, 0, 0xff, 0xd8}, 11));
    assert(!td_screen_apply((uint8_t[]){25, 0, 0, 0, 0, 16, 0, 16, 0, 0xff, 0xd8, 0, 0}, 13));
    NSMutableData *badDimPatch = [savedValidPatch mutableCopy];
    OSWriteLittleInt16(badDimPatch.mutableBytes, 5, 64); // Header says 64x32, JPEG is 32x32.
    assert(!td_screen_apply(badDimPatch.bytes, badDimPatch.length));
    assert(drainAcks() == 0);

    // 9. Viewer missing baseline or out-of-bounds valid patch requests type 17 without disconnecting.
    NSMutableData *oobPatch = [savedValidPatch mutableCopy];
    OSWriteLittleInt16(oobPatch.mutableBytes, 1, (uint16_t)W); // x=640, w=32 -> out of 640x360 canvas, <= 4096.
    assert(td_screen_apply(oobPatch.bytes, oobPatch.length) == 1);
    uint8_t ctrl[64];
    assert(td_screen_take(ctrl, sizeof ctrl) == 1 && ctrl[0] == 17);
    assert(drainAcks() == 0);

    [surface flushSurface];
    assert(td_screen_pump());
    assert(td_screen_apply(savedValidPatch.bytes, savedValidPatch.length) == 1);
    assert(td_screen_take(ctrl, sizeof ctrl) == 1 && ctrl[0] == 17);
    assert(drainAcks() == 0);

    // 10. JPEG static HD recovery in SAVER mode upgrades full frame & localized patch quality, and ACK timeout resyncs full.
    CVPixelBufferRef sharpJpeg = makeSharpDesktopBGRA(W, H, 50);
    TestHost *saverHost = [[TestHost alloc] initWithZoomed:NO virtualDisplayMode:0 preferH264:NO cursorMode:0
                                             qualityPreset:TANDEM_RD_QUALITY_SAVER logicalW:(uint32_t)W logicalH:(uint32_t)H hiDPI:NO
                                                 maxPixelW:(uint32_t)W maxPixelH:(uint32_t)H readyCb:NULL frameCb:onJPEG videoCb:onVideo
                                                   endedCb:NULL userData:&role];
    [saverHost setRectCb:onJPEGRect];
    [saverHost setJpegDirtyEnabled:YES];
    [saverHost testPushFrame:sharpJpeg];
    size_t nSaver = td_screen_take(p, pkt.length);
    assert(nSaver > 4 && p[0] == 1 && td_screen_apply(p, nSaver) && drainAcks() == 1);
    [saverHost ackWithRttMs:20.0];
    [saverHost testTriggerStaticRefine];
    size_t nHd = td_screen_take(p, pkt.length);
    assert(nHd > nSaver && p[0] == 1 && td_screen_apply(p, nHd) && drainAcks() == 1);
    [saverHost ackWithRttMs:20.0];
    fprintf(stderr, "JPEG static HD recovery: saver=%zu B -> HD=%zu B\n", nSaver, nHd);

    // Localized dirty rect in SAVER mode upgrades only that patch to HD when settled.
    CVPixelBufferRef sharpPatch = makeSharpDesktopBGRA(W, H, 50);
    // Copy sharp high-frequency text stripes into a 96x64 patch so JPEG quality difference is substantial.
    CVPixelBufferLockBaseAddress(sharpPatch, 0);
    uint8_t *spBase = (uint8_t *)CVPixelBufferGetBaseAddress(sharpPatch);
    size_t spStride = CVPixelBufferGetBytesPerRow(sharpPatch);
    for (size_t y = 64; y < 128; y++) {
        uint32_t *row = (uint32_t *)(spBase + y * spStride);
        for (size_t x = 96; x < 192; x++) {
            uint8_t v = ((x + y) & 1) ? 25 : 235;
            row[x] = 0xff000000u | ((uint32_t)v << 16) | ((uint32_t)((x * 3) & 255) << 8) | (uint32_t)v;
        }
    }
    CVPixelBufferUnlockBaseAddress(sharpPatch, 0);
    [saverHost testPushFrame:sharpPatch];
    size_t nPatchLow = td_screen_take(p, pkt.length);
    assert(nPatchLow >= 13 && p[0] == 25 && td_screen_apply(p, nPatchLow) && drainAcks() == 1);
    [saverHost ackWithRttMs:20.0];
    [saverHost testTriggerStaticRefine];
    size_t nPatchHd = td_screen_take(p, pkt.length);
    assert(nPatchHd > nPatchLow && p[0] == 25 && td_screen_apply(p, nPatchHd) && drainAcks() == 1);
    fprintf(stderr, "JPEG dirty-rect static HD: low=%zu B -> HD=%zu B\n", nPatchLow, nPatchHd);

    // Simulate ACK timeout (no ackWithRttMs sent for nPatchHd, backdate _lastSentTime by 5s): keepalive forces full type 1 resync.
    [saverHost->_stateLock lock];
    saverHost->_lastSentTime = NSProcessInfo.processInfo.systemUptime - 5.0;
    [saverHost->_stateLock unlock];
    [saverHost testTriggerKeepalive];
    dispatch_sync(saverHost->_encodeQueue, ^{});
    size_t nTimeoutResync = td_screen_take(p, pkt.length);
    assert(nTimeoutResync > 4 && p[0] == 1 && td_screen_apply(p, nTimeoutResync) && drainAcks() == 1);

    [saverHost stop];
    [host stop];
    CVPixelBufferRelease(sharpPatch);
    CVPixelBufferRelease(sharpJpeg);
    CVPixelBufferRelease(pb);
}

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
        assert(window.isVisible && !window.parentWindow && window.canBecomeMainWindow);
        assert([window.title containsString:@"fixture"]);
        assert(NSApp.activationPolicy == NSApplicationActivationPolicyRegular);
        assert(!connecting.hidden);
        assert(td_screen_take(out,sizeof out)==12 && out[0]==10);
        testInputPriority();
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
        testRemoteTyping();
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
        testH264StaticHDRecovery();
        testJpegDirtyRectsAndConsistency();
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
        testViewerDisconnectChoice();
        [window close];
        assert(!td_screen_pump());
        td_screen_close();
        testDisconnect();
    }
}
