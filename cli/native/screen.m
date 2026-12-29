// One authenticated link per process. Only the main thread touches AppKit.
#import "capture.m"
#import <stdatomic.h>
#import <sys/file.h>

static uint32_t role;
static void *capture;
static int displayLock = -1;
static atomic_bool ended, ready, needSync;
static atomic_uchar codecReady;
static BOOL streaming;
static NSMutableArray<NSData *> *queue;
static NSWindow *window;
static TandemRdSurfaceView *surface;
static NSStackView *bar;
static NSTextField *connecting;
static NSStatusItem *sharing;
static const TandemRdStrings *strings;
static CGSize picture;
static double resizeDue, jpegSent;
static uint8_t quality;
static BOOL folded, zoomed;

static inline const TandemRdStrings *td_strings(void) {
    return strings ? strings : tandem_rd_strings(TD_LOCALE_EN);
}

static void enqueue(const void *bytes, size_t count) {
    @synchronized (queue) {
        const uint8_t *p = bytes;
        const uint8_t *last = queue.lastObject.bytes;
        if (p[0] == 11 && !p[1] && last && last[0] == 11 && !last[1]) [queue removeLastObject];
        if (queue.count >= 256) { ended = true; return; }
        [queue addObject:[NSData dataWithBytes:bytes length:count]];
    }
}

static void frame(uint8_t type, const uint8_t *data, size_t len) {
    @synchronized (queue) {
        if (type == 2 && queue.count >= 3) {
            [queue removeAllObjects];
            needSync = true;
        }
        if (type == 2 && needSync && !(data[4] & 1)) return;
        if (type == 2) needSync = false;
        NSMutableData *item = [NSMutableData dataWithBytes:&type length:1];
        [item appendBytes:data length:len];
        [queue addObject:item];
    }
}
static void onVideo(void *ctx, const uint8_t *data, size_t len) { frame(2,data,len); }
static void onJPEG(void *ctx, const uint8_t *data, size_t len) { frame(1,data,len); }
static void onEnd(void *ctx, const char *code) { ended = true; }
static void onReady(void *ctx, uint32_t w, uint32_t h, uint32_t lw, uint32_t lh, double scale, uint8_t codec, uint8_t virt) {
    if (!virt) ended = true;
    else { codecReady = codec; ready = true; }
}

static void sendSize(void) {
    CGSize size = window.contentView.bounds.size;
    uint8_t b[12] = {10,0,(uint8_t)window.backingScaleFactor,quality};
    OSWriteLittleInt32(b,4,(uint32_t)size.width);
    OSWriteLittleInt32(b,8,(uint32_t)size.height);
    enqueue(b,sizeof b);
    resizeDue = 0;
}

static uint8_t flags(NSEvent *e) { return (e.modifierFlags >> 17 & 15) | ((e.modifierFlags & NSEventModifierFlagCapsLock) ? 16 : 0); }

@interface TDCanvas : NSView <NSWindowDelegate>
@end
@implementation TDCanvas
- (BOOL)acceptsFirstResponder { return YES; }
- (void)windowWillClose:(NSNotification *)n { ended = true; }
- (void)windowDidResignKey:(NSNotification *)n { enqueue((uint8_t[]){15},1); }
- (void)windowDidResize:(NSNotification *)n { resizeDue = CACurrentMediaTime()+0.24; }
- (void)windowDidChangeBackingProperties:(NSNotification *)n { [self windowDidResize:n]; }
- (void)windowDidDeminiaturize:(NSNotification *)n { enqueue((uint8_t[]){17},1); }
- (void)key:(NSEvent *)e down:(BOOL)down {
    if (e.keyCode < 128) enqueue((uint8_t[]){12,down,(uint8_t)e.keyCode,flags(e),down && e.isARepeat},5);
}
- (void)keyDown:(NSEvent *)e { [self key:e down:YES]; }
- (void)keyUp:(NSEvent *)e { [self key:e down:NO]; }
- (void)point:(NSEvent *)e action:(uint8_t)action {
    if (!picture.width || !picture.height) return;
    NSRect r = AVMakeRectWithAspectRatioInsideRect(picture,self.bounds);
    NSPoint p = [self convertPoint:e.locationInWindow fromView:nil];
    if (!NSPointInRect(p,r) && action != 2 && !NSEvent.pressedMouseButtons) return;
    if (!r.size.width || !r.size.height) return;
    uint8_t button = e.buttonNumber == 1 ? 2 : e.buttonNumber == 2 ? 1 : 0;
    uint8_t b[12] = {11,action,button,flags(e)};
    if (action == 3) {
        b[0] = 13; b[1] = flags(e);
        double scale = e.hasPreciseScrollingDeltas ? -1 : -12;
        b[2] = (int8_t)round(fmax(-127,fmin(127,e.scrollingDeltaX*scale)));
        b[3] = (int8_t)round(fmax(-127,fmin(127,e.scrollingDeltaY*scale)));
    }
    OSWriteLittleInt32(b,4,lround(65535*fmax(0,fmin(1,(p.x-NSMinX(r))/r.size.width))));
    OSWriteLittleInt32(b,8,lround(65535*fmax(0,fmin(1,(NSMaxY(r)-p.y)/r.size.height))));
    enqueue(b,sizeof b);
}
- (void)mouseMoved:(NSEvent *)e { [self point:e action:0]; }
- (void)mouseDown:(NSEvent *)e { [self point:e action:1]; }
- (void)mouseUp:(NSEvent *)e { [self point:e action:2]; }
- (void)mouseDragged:(NSEvent *)e { [self mouseMoved:e]; }
- (void)rightMouseDown:(NSEvent *)e { [self mouseDown:e]; }
- (void)rightMouseUp:(NSEvent *)e { [self mouseUp:e]; }
- (void)rightMouseDragged:(NSEvent *)e { [self mouseMoved:e]; }
- (void)otherMouseDown:(NSEvent *)e { [self mouseDown:e]; }
- (void)otherMouseUp:(NSEvent *)e { [self mouseUp:e]; }
- (void)otherMouseDragged:(NSEvent *)e { [self mouseMoved:e]; }
- (void)scrollWheel:(NSEvent *)e { [self point:e action:3]; }
- (void)layout {
    [super layout];
    NSSize size = bar.fittingSize;
    bar.frame = NSMakeRect(round((self.bounds.size.width-size.width)/2),self.bounds.size.height-size.height-10,size.width,size.height);
}
- (void)fold {
    const TandemRdStrings *s = td_strings();
    for (NSButton *b in bar.arrangedSubviews) {
        if (b.tag == 0) {
            b.title = td_ns(folded ? s->toolbar_expand : s->toolbar_collapse);
            [b sizeToFit];
        } else if (b.tag > 0) b.hidden = folded;
    }
    [bar layoutSubtreeIfNeeded];
    self.needsLayout = YES;
}
- (void)action:(NSButton *)button {
    const TandemRdStrings *s = td_strings();
    switch (button.tag) {
        case 0:
            folded = !folded;
            [NSUserDefaults.standardUserDefaults setBool:folded forKey:@"TandemScreenFolded"];
            [self fold]; break;
        case 1: [window toggleFullScreen:nil]; break;
        case 2: {
            quality = (quality+1)%3;
            const char *titles[3] = { s->quality_auto, s->quality_hd, s->quality_saver };
            button.title = td_ns(titles[quality]);
            [button sizeToFit];
            [bar layoutSubtreeIfNeeded];
            self.needsLayout = YES;
            sendSize(); break;
        }
        case 3:
            zoomed = !zoomed;
            button.title = td_ns(zoomed ? s->zoom_fit : s->zoom_native);
            [button sizeToFit];
            [bar layoutSubtreeIfNeeded];
            self.needsLayout = YES;
            enqueue((uint8_t[]){18,zoomed},2); break;
        case 4: {
            NSString *text = [NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString];
            if (!text.length || [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 65536) { NSBeep(); break; }
            NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
            if (!data.length) break;
            NSMutableData *msg = [NSMutableData dataWithBytes:(uint8_t[]){14} length:1];
            [msg appendData:data]; enqueue(msg.bytes,msg.length);
            break;
        }
        case 5: ended = true; break;
    }
    [window makeFirstResponder:self];
}
@end

@interface TDGrip : NSTextField
@end
@implementation TDGrip
- (void)mouseDown:(NSEvent *)event { [self.window performWindowDragWithEvent:event]; }
@end

static void viewer(NSString *host) {
    const TandemRdStrings *s = td_strings();
    NSRect rect = NSMakeRect(0,0,MIN(1280,NSScreen.mainScreen.visibleFrame.size.width),MIN(800,NSScreen.mainScreen.visibleFrame.size.height));
    window = [[NSWindow alloc] initWithContentRect:rect styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskFullSizeContentView|NSWindowStyleMaskClosable|NSWindowStyleMaskResizable|NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
    window.title = host;
    window.titleVisibility = NSWindowTitleHidden;
    window.titlebarAppearsTransparent = YES;
    window.backgroundColor = NSColor.blackColor;
    window.releasedWhenClosed = NO;
    window.acceptsMouseMovedEvents = YES;
    window.collectionBehavior = NSWindowCollectionBehaviorFullScreenPrimary;
    window.minSize = NSMakeSize(560,320);
    TDCanvas *canvas = [[TDCanvas alloc] initWithFrame:rect];
    window.contentView = canvas; window.delegate = canvas;
    surface = [[TandemRdSurfaceView alloc] initWithFrame:rect];
    surface.autoresizingMask = NSViewWidthSizable|NSViewHeightSizable;
    [canvas addSubview:surface];
    connecting = [NSTextField labelWithString:[NSString stringWithFormat:td_ns(s->waiting_fmt),host]];
    connecting.textColor = NSColor.whiteColor;
    connecting.alignment = NSTextAlignmentCenter;
    connecting.frame = NSMakeRect(0,NSMidY(rect)-12,rect.size.width,24);
    connecting.autoresizingMask = NSViewWidthSizable|NSViewMinYMargin|NSViewMaxYMargin;
    [canvas addSubview:connecting];
    bar = [NSStackView stackViewWithViews:@[]];
    bar.orientation = NSUserInterfaceLayoutOrientationHorizontal;
    bar.edgeInsets = NSEdgeInsetsMake(5,8,5,8);
    bar.wantsLayer = YES;
    bar.layer.backgroundColor = [NSColor colorWithWhite:0.12 alpha:0.88].CGColor;
    bar.layer.cornerRadius = 14;
    TDGrip *grip = [TDGrip labelWithString:@"⠿"];
    grip.tag = -1; grip.textColor = NSColor.whiteColor;
    [bar addArrangedSubview:grip];
    for (NSString *label in @[
        td_ns(s->toolbar_collapse),
        td_ns(s->toolbar_fullscreen),
        td_ns(s->quality_auto),
        td_ns(s->zoom_native),
        td_ns(s->toolbar_paste),
        td_ns(s->toolbar_disconnect)
    ]) {
        NSButton *b = [NSButton buttonWithTitle:label target:canvas action:@selector(action:)];
        b.tag = bar.arrangedSubviews.count-1;
        b.bezelStyle = NSBezelStyleAccessoryBarAction;
        [b setContentCompressionResistancePriority:NSLayoutPriorityRequired forOrientation:NSLayoutConstraintOrientationHorizontal];
        [b sizeToFit];
        [bar addArrangedSubview:b];
    }
    [canvas addSubview:bar];
    [bar layoutSubtreeIfNeeded];
    window.minSize = NSMakeSize(MAX(560, ceil(bar.fittingSize.width) + 24), 320);
    folded = [NSUserDefaults.standardUserDefaults boolForKey:@"TandemScreenFolded"];
    [canvas fold];
    [window center]; [window makeKeyAndOrderFront:nil]; [window makeFirstResponder:canvas];
    [NSApp activateIgnoringOtherApps:YES];
    sendSize();
}

@interface TDStop : NSObject
@end
@implementation TDStop
+ (void)stop:(id)sender { ended = true; }
@end

int32_t td_screen_open(uint32_t mode, const uint8_t *name, size_t len) {
    @autoreleasepool {
        if (![NSThread isMainThread] || mode<1 || mode>4 || role) return 0;
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [NSApp finishLaunching];
        NSString *host = [[NSString alloc] initWithBytes:name length:len encoding:NSUTF8StringEncoding];
        queue = [NSMutableArray array];
        role = mode;
        strings = tandem_rd_strings(tandem_rd_resolve_locale());
        if (role == 4) viewer(host);
        else {
            // Several authenticated peers can reach this machine concurrently.
            // Only one process may change the display topology at a time.
            NSString *directory = [NSHomeDirectory() stringByAppendingPathComponent:@".tandem"];
            displayLock = open(directory.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
            if (displayLock < 0 || flock(displayLock,LOCK_EX|LOCK_NB) != 0) return 0;
            uint8_t screen=0, input=0;
            tandem_rd_check_permissions(&screen,&input);
            if (!screen || !input) {
                tandem_rd_request_permission(screen ? 1 : 0);
                const TandemRdStrings *s = td_strings();
                NSAlert *alert = [NSAlert new];
                alert.messageText = td_ns(screen ? s->perm_accessibility_title : s->perm_screen_title);
                alert.informativeText = td_ns(s->perm_info);
                [alert runModal]; return 0;
            }
            const TandemRdStrings *s = td_strings();
            sharing = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
            sharing.button.title = [NSString stringWithFormat:td_ns(s->stop_sharing_fmt),host];
            sharing.button.target = TDStop.class;
            sharing.button.action = @selector(stop:);
        }
        return 1;
    }
}

int32_t td_screen_resize(uint32_t w,uint32_t h,uint32_t scale,uint32_t pw,uint32_t ph,uint8_t preset) {
    if (!role || role == 4 || ended) return 0;
    if (!capture) {
        capture = tandem_rd_session_start(0,role,1,0,preset,w,h,scale==2,pw,ph,onReady,onJPEG,onVideo,onEnd,&role);
    } else {
        tandem_rd_session_set_quality(capture,preset,pw,ph);
        tandem_rd_session_resize(capture,w,h,scale==2,pw,ph);
    }
    return capture != NULL && !ended;
}

int32_t td_screen_pump(void) {
    @autoreleasepool {
        for (int i=0;i<64;i++) {
            NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:NSDate.distantPast inMode:NSDefaultRunLoopMode dequeue:YES];
            if (!e) break;
            [NSApp sendEvent:e];
        }
        [NSApp updateWindows];
        if (ended) return 0;
        if (resizeDue && CACurrentMediaTime() >= resizeDue) sendSize();
        if (atomic_exchange(&ready,false) && !streaming) {
            streaming = YES;
            tandem_rd_session_begin_streaming(capture,codecReady == TANDEM_RD_CODEC_H264);
        }
        if (atomic_exchange(&needSync,false)) tandem_rd_session_force_keyframe(capture);
        return 1;
    }
}

uint64_t td_screen_take(uint8_t *out,size_t cap) {
    @autoreleasepool {
        @synchronized (queue) {
            NSData *item = queue.firstObject;
            if (!item || item.length > cap) return 0;
            [queue removeObjectAtIndex:0];
            memcpy(out,item.bytes,item.length);
            if (out[0] == 1) jpegSent = CACurrentMediaTime();
            return item.length;
        }
    }
}

// Blood checks direction, exact packet sizes and bounds before dispatch.
int32_t td_screen_apply(const uint8_t *b,size_t n) {
    @autoreleasepool {
        if (!n || ended) return 0;
        if (role == 4) {
            if (b[0] == 1) {
                NSData *data = [NSData dataWithBytes:b+1 length:n-1];
                NSBitmapImageRep *image = [NSBitmapImageRep imageRepWithData:data];
                if (!image || !image.bitmapData) return 0;
                picture = image.size;
                connecting.hidden = YES;
                [surface pushJpegData:data];
                dispatch_async(dispatch_get_main_queue(), ^{ enqueue((uint8_t[]){16},1); });
                return 1;
            }
            if (b[0] != 2 || n <= 17) return 0;
            picture = CGSizeMake(OSReadBigInt16(b,7),OSReadBigInt16(b,9));
            if (!picture.width || !picture.height) return 0;
            connecting.hidden = YES;
            [surface pushH264AnnexB:[NSData dataWithBytes:b+17 length:n-17] width:picture.width height:picture.height isKeyframe:b[5]&1];
            return 1;
        }
        if (!capture) return 0;
        if (!streaming && b[0] >= 11 && b[0] <= 14) return 1;
        double x = n == 12 ? OSReadLittleInt32(b,4)/65535.0 : 0;
        double y = n == 12 ? OSReadLittleInt32(b,8)/65535.0 : 0;
        switch (b[0]) {
            case 11: tandem_rd_session_inject_pointer(capture,b[1],x,y,b[2],b[3]); break;
            case 12: tandem_rd_session_inject_key_event(capture,b[1],b[2],b[3],b[4]); break;
            case 13: tandem_rd_session_inject_scroll(capture,(int8_t)b[2],(int8_t)b[3],1,x,y,b[1]); break;
            case 14: {
                NSString *text = [[NSString alloc] initWithBytes:b+1 length:n-1 encoding:NSUTF8StringEncoding];
                unichar chars[1024];
                if (!text.length || text.length > 1024) return 0;
                [text getCharacters:chars range:NSMakeRange(0,text.length)];
                tandem_rd_session_inject_text(capture,chars,text.length); break;
            }
            case 15: tandem_rd_session_inject_release(capture); break;
            case 16: tandem_rd_session_ack(capture,(CACurrentMediaTime()-jpegSent)*1000); break;
            case 17: tandem_rd_session_force_keyframe(capture); break;
            case 18: tandem_rd_session_set_zoomed(capture,b[1]); break;
            default: return 0;
        }
        return 1;
    }
}

void td_screen_close(void) {
    @autoreleasepool {
        ended = true;
        if (capture) { tandem_rd_session_stop(capture); capture = NULL; }
        if (displayLock >= 0) { close(displayLock); displayLock = -1; }
        if (sharing) [NSStatusBar.systemStatusBar removeStatusItem:sharing];
        [surface setSurfaceActive:NO]; [surface flushSurface]; [window close];
        [queue removeAllObjects];
    }
}
