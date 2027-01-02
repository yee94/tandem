// One authenticated link per process. Only the main thread touches AppKit.
#import "capture.m"
#import "screen_caret.h"
#import "window_switch.h"
#import <stdatomic.h>
#import <sys/file.h>
#import <IOKit/hidsystem/IOLLEvent.h>

static uint32_t role;
static void *capture;
static int displayLock = -1;
static atomic_bool ended, ready, needSync;
// Negative results are mapped to fixed SCREEN_ERROR values by the host.
static atomic_int screenFailure;
static int missingPermission = -1;
static atomic_uchar codecReady;
static BOOL streaming;
static NSMutableArray<NSData *> *queue;
static NSMutableArray<NSData *> *video;
static double pendingSince;
static BOOL waitingKey, extended, jpegDirtyEnabled;
static NSWindow *window;
static TandemRdSurfaceView *surface;
static NSView *bar;
static NSTextField *connecting;
static NSStatusItem *sharing;
static const TandemRdStrings *strings;
static CGSize picture;
static double resizeDue, jpegSent;
static uint8_t quality;
static BOOL folded, zoomed;
static BOOL disconnectPromptOpen;
static double closingUntil;
static id<NSApplicationDelegate> appDelegate;
static NSView *capsule;
static NSButton *health, *clipboardButton, *wakeButton;
static double sampleStart, lastFrame;
static NSUInteger sampleBytes, sampleFrames;
static NSString *codec;
static atomic_uint_fast64_t hostCaret;

static inline const TandemRdStrings *td_strings(void) {
    return strings ? strings : tandem_rd_strings(TD_LOCALE_EN);
}

static void enqueue(const void *bytes, size_t count) {
    @synchronized (queue) {
        const uint8_t *p = bytes;
        const uint8_t *last = queue.lastObject.bytes;
        if (p[0] == 13 && last && last[0] == 13 && p[1] == last[1] && !memcmp(p+4,last+4,8)) {
            int x = (int8_t)p[2]+(int8_t)last[2], y = (int8_t)p[3]+(int8_t)last[3];
            if (abs(x)<=127 && abs(y)<=127 && (int8_t)p[2]*(int8_t)last[2]>=0 && (int8_t)p[3]*(int8_t)last[3]>=0) {
                NSMutableData *merged = [queue.lastObject mutableCopy];
                ((uint8_t *)merged.mutableBytes)[2] = x;
                ((uint8_t *)merged.mutableBytes)[3] = y;
                queue[queue.count-1] = merged;
                return;
            }
        }
        if (p[0] == 11 && !p[1] && last && last[0] == 11 && !last[1]) [queue removeLastObject];
        if (queue.count >= 256) { ended = true; return; }
        [queue addObject:[NSData dataWithBytes:bytes length:count]];
    }
}

#import "screen_clipboard.m"

// Old viewers ignore the reserved H.264 byte and the JPEG application marker.
static const uint8_t jpegExtension[] = {0xff,0xef,0,6,'T','D','R',1};
static const uint8_t cursorExtension[] = {0xff,0xef,0,6,'T','D','C',1};

static void frame(uint8_t type, const uint8_t *data, size_t len) {
    @synchronized (queue) {
        if (type == 2 && video.count >= 3) {
            [video removeAllObjects];
            waitingKey = YES;
            needSync = true;
        }
        if (type == 2 && waitingKey && !(data[4] & 1)) {
            [(__bridge TandemRemoteDesktopSession *)capture setVideoPending:NO delay:0.1];
            return;
        }
        if (type == 1) {
            [video removeAllObjects];
        }
        NSMutableData *item = [NSMutableData dataWithBytes:&type length:1];
        uint64_t caret=atomic_load(&hostCaret);
        if (type == 1 && len+sizeof jpegExtension <= TANDEM_RD_MAX_JPEG_BYTES) {
            [item appendBytes:data length:2]; [item appendBytes:jpegExtension length:sizeof jpegExtension];
            if (len+sizeof jpegExtension+sizeof cursorExtension <= TANDEM_RD_MAX_JPEG_BYTES)
                [item appendBytes:cursorExtension length:sizeof cursorExtension];
            [item appendBytes:data+2 length:len-2];
        } else if (type==2 && len>=16 && len+TD_CARET_LINE_SIZE<=TANDEM_RD_MAX_VIDEO_FRAME_BYTES && caret) {
            uint8_t sei[TD_CARET_LINE_SIZE];
            td_write_caret_line(sei,(uint32_t)caret,caret>>32);
            [item appendBytes:data length:16]; [item appendBytes:sei length:sizeof sei];
            [item appendBytes:data+16 length:len-16];
        } else [item appendBytes:data length:len];
        if (type == 2) {
            ((uint8_t *)item.mutableBytes)[6] = 1;
            ((uint8_t *)item.mutableBytes)[15] = 1;
            waitingKey = NO; needSync = false;
            if (!video.count) {
                pendingSince = CACurrentMediaTime();
                [(__bridge TandemRemoteDesktopSession *)capture setVideoPending:YES delay:0];
            }
        }
        [video addObject:item];
    }
}
static void onVideo(void *ctx, const uint8_t *data, size_t len) { frame(2,data,len); }
static void onJPEG(void *ctx, const uint8_t *data, size_t len) { frame(1,data,len); }
static void onJPEGRect(void *ctx, uint16_t x, uint16_t y, uint16_t w, uint16_t h, const uint8_t *data, size_t len) {
    if (!data || len < 4 || len > TANDEM_RD_MAX_JPEG_BYTES || !w || !h || (uint32_t)x+w > 4096 || (uint32_t)y+h > 4096) return;
    @synchronized (queue) {
        uint8_t header[9] = {25};
        OSWriteLittleInt16(header,1,x);
        OSWriteLittleInt16(header,3,y);
        OSWriteLittleInt16(header,5,w);
        OSWriteLittleInt16(header,7,h);
        NSMutableData *item = [NSMutableData dataWithCapacity:9+len];
        [item appendBytes:header length:9];
        [item appendBytes:data length:len];
        [video addObject:item];
    }
}
static void onEnd(void *ctx, const char *code) {
    if (code && !strcmp(code, "permission_required")) screenFailure = -1;
    else if (code && (!strcmp(code, "capture_failed") || !strcmp(code, "virtual_display_unavailable") || !strcmp(code, "curtain_unavailable"))) screenFailure = -2;
    NSLog(@"Tandem: session ended");
    ended = true;
}
static void onReady(void *ctx, uint32_t w, uint32_t h, uint32_t lw, uint32_t lh, double scale, uint8_t codec, uint8_t virt) {
    if (!virt) { screenFailure = -2; ended = true; }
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

// A window can regain focus halfway through a modifier chord. The first
// flagsChanged event may be a release, including when both sides were held.
static const struct { uint8_t mask; NSUInteger side, pair; } modifierKeys[] = {
    {8,NX_DEVICERCMDKEYMASK,NX_DEVICELCMDKEYMASK|NX_DEVICERCMDKEYMASK},
    {8,NX_DEVICELCMDKEYMASK,NX_DEVICELCMDKEYMASK|NX_DEVICERCMDKEYMASK},
    {1,NX_DEVICELSHIFTKEYMASK,NX_DEVICELSHIFTKEYMASK|NX_DEVICERSHIFTKEYMASK},
    {16,0,0},
    {4,NX_DEVICELALTKEYMASK,NX_DEVICELALTKEYMASK|NX_DEVICERALTKEYMASK},
    {2,NX_DEVICELCTLKEYMASK,NX_DEVICELCTLKEYMASK|NX_DEVICERCTLKEYMASK},
    {1,NX_DEVICERSHIFTKEYMASK,NX_DEVICELSHIFTKEYMASK|NX_DEVICERSHIFTKEYMASK},
    {4,NX_DEVICERALTKEYMASK,NX_DEVICELALTKEYMASK|NX_DEVICERALTKEYMASK},
    {2,NX_DEVICERCTLKEYMASK,NX_DEVICELCTLKEYMASK|NX_DEVICERCTLKEYMASK},
};

@interface TDMarkedText : NSTextView
- (void)cancelComposition;
@end
@interface TDCanvas : NSView <NSWindowDelegate> {
    unsigned pressed;
    BOOL keys[128];
    NSPoint lastPoint[3];
    NSPoint clickAnchor, caretAnchor, compositionAnchor;
    CGFloat caretHeight, compositionHeight;
    double caretSeen;
    BOOL anchored;
    BOOL hasClick, hasCaret;
}
@property(nonatomic,strong) TDMarkedText *input;
- (void)releaseInput;
- (void)key:(NSEvent *)event down:(BOOL)down;
- (void)anchorComposition;
- (NSRect)compositionRect;
- (void)positionComposition;
@end
static void requestDisconnect(void);
#import "screen_ime.m"
- (BOOL)acceptsFirstResponder { return YES; }
- (BOOL)acceptsFirstMouse:(NSEvent *)event { return YES; }
- (BOOL)mouseDownCanMoveWindow { return NO; }
- (BOOL)windowShouldClose:(NSWindow *)sender {
    if (closingUntil > 0 || ended || !picture.width) return YES;
    requestDisconnect();
    return NO;
}
- (void)windowWillClose:(NSNotification *)n {
    if (!closingUntil) ended = true;
}
- (void)releaseInput {
    [self.input cancelComposition];
    hasCaret=hasClick=NO;
    pressed = 0;
    memset(keys,0,sizeof keys);
    enqueue((uint8_t[]){15},1);
}
- (void)windowDidResignKey:(NSNotification *)n {
    if (closingUntil > 0 || ended) return;
    [self releaseInput];
}
- (void)windowDidBecomeKey:(NSNotification *)n {
    if (window.firstResponder!=self.input) [window makeFirstResponder:self.input];
}
- (void)windowDidResize:(NSNotification *)n { resizeDue = CACurrentMediaTime()+0.24; }
- (void)windowDidChangeBackingProperties:(NSNotification *)n { [self windowDidResize:n]; }
- (void)windowDidDeminiaturize:(NSNotification *)n { enqueue((uint8_t[]){17},1); }
- (void)key:(NSEvent *)e down:(BOOL)down {
    if (!picture.width || e.keyCode >= 128) return;
    uint8_t code = e.keyCode, mods = flags(e);
    if (e.type == NSEventTypeKeyDown) {
        for (uint8_t k=54; k<=62; ++k) {
            if (keys[k] && !(mods & modifierKeys[k-54].mask)) {
                keys[k] = NO;
                enqueue((uint8_t[]){12,0,k,mods,0},5);
            }
        }
    }
    BOOL repeat = e.type == NSEventTypeKeyDown && e.isARepeat;
    if (!down && !keys[code]) return;
    if (extended && down && (mods & ~1)==8 && (code==7 || code==8 || code==9)) {
        if (repeat) return;
        if (code!=9) { requestBoard(code,mods); keys[code]=YES; return; }
        if (board.changeCount!=remoteRevision && !(requestedUntil>CACurrentMediaTime()+8 && board.changeCount==requestedRevision)) {
            requestedUntil = 0;
            if (!sendBoard(++serial,mods)) NSBeep();
            return;
        }
    }
    keys[code] = down;
    enqueue((uint8_t[]){12,down,code,mods,repeat},5);
}
- (void)flagsChanged:(NSEvent *)e {
    if (e.keyCode<54 || e.keyCode>62) return;
    NSUInteger i = e.keyCode-54;
    BOOL down = (flags(e) & modifierKeys[i].mask) != 0;
    if (e.modifierFlags & modifierKeys[i].pair) down = (e.modifierFlags & modifierKeys[i].side) != 0;
    if (down != keys[e.keyCode]) [self key:e down:down];
}
- (BOOL)performKeyEquivalent:(NSEvent *)e {
    if (window.firstResponder!=self.input || !picture.width || !(e.modifierFlags & NSEventModifierFlagCommand)) return NO;
    [self key:e down:YES]; return YES;
}
- (void)keyDown:(NSEvent *)e { [self.input keyDown:e]; }
- (void)keyUp:(NSEvent *)e { [self key:e down:NO]; }
- (void)point:(NSEvent *)e action:(uint8_t)action {
    if (disconnectPromptOpen || closingUntil > 0 || !picture.width || !picture.height) return;
    NSRect r = AVMakeRectWithAspectRatioInsideRect(picture,self.bounds);
    NSPoint p = [self convertPoint:e.locationInWindow fromView:nil];
    if (!r.size.width || !r.size.height) return;
    uint8_t button = 0;
    switch (e.type) {
        case NSEventTypeRightMouseDown: case NSEventTypeRightMouseUp: case NSEventTypeRightMouseDragged:
            button=2; break;
        case NSEventTypeOtherMouseDown: case NSEventTypeOtherMouseUp: case NSEventTypeOtherMouseDragged:
            if (e.buttonNumber>2) return;
            button=1; break;
        default: break;
    }
    unsigned mask = 1u<<button;
    BOOL drag = action==0 && e.type!=NSEventTypeMouseMoved;
    if ((drag || action==2) && !(pressed & mask)) return;
    if (action==0 && !drag && pressed) return;
    if (!NSPointInRect(p,r)) {
        if (action!=2) return;
        p = lastPoint[button];
    }
    if (action==1) {
        if (pressed & mask) return;
        [self.input cancelComposition];
        [window makeFirstResponder:self.input];
        hasClick = YES; hasCaret = NO;
        clickAnchor = NSMakePoint((p.x-NSMinX(r))/r.size.width,(NSMaxY(r)-p.y)/r.size.height);
        [self positionComposition];
        pressed |= mask;
    }
    if (action==1 || drag) lastPoint[button]=p;
    if (action==2) pressed &= ~mask;
    uint8_t b[12] = {11,action,button,flags(e)};
    if (action == 3) {
        b[0] = 13; b[1] = flags(e);
        double scale = e.hasPreciseScrollingDeltas ? -1 : -12;
        b[2] = (int8_t)round(fmax(-127,fmin(127,e.scrollingDeltaX*scale)));
        b[3] = (int8_t)round(fmax(-127,fmin(127,e.scrollingDeltaY*scale)));
        if (!b[2] && !b[3]) return;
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
    CGFloat width = folded ? 36 : 44;
    CGFloat height = 6;
    for (NSView *view in bar.subviews) if (!view.hidden) height+=view.intrinsicContentSize.height+2;
    capsule.frame = NSMakeRect(NSWidth(self.bounds)-width-12,round(NSMidY(self.bounds)-height/2),width,height);
    if (@available(macOS 26,*)) ((NSGlassEffectView *)capsule).cornerRadius = width/2;
    else capsule.layer.cornerRadius = width/2;
    bar.frame = capsule.bounds;
    CGFloat top=height-4;
    for (NSView *view in bar.subviews) if (!view.hidden) {
        NSSize size=view.intrinsicContentSize;
        top-=size.height;
        view.frame=NSMakeRect((width-size.width)/2,top,size.width,size.height);
        top-=2;
    }
    [self positionComposition];
}
- (void)fold {
    const TandemRdStrings *s = td_strings();
    for (NSView *b in bar.subviews) {
        if (b.tag>=0) b.hidden = folded || (!picture.width && (b.tag==2 || b.tag==3 || b.tag==4));
    }
    health.toolTip = td_ns(folded ? s->expand_bar : s->connection_status);
    self.needsLayout = YES;
}
- (void)action:(NSButton *)button {
    const TandemRdStrings *s = td_strings();
    switch (button.tag) {
        case -2: if (!folded) { enqueue((uint8_t[]){17},1); break; }
            // fall through
        case 0:
            folded = !folded;
            [NSUserDefaults.standardUserDefaults setBool:folded forKey:@"TandemScreenFolded"];
            [self fold]; break;
        case 1: [window toggleFullScreen:nil]; break;
        case 2: {
            quality = (quality+1)%3;
            button.title = @[@"A",@"HD",@"SD"][quality];
            const char *tips[3] = { s->quality_auto_tip, s->quality_hd_tip, s->quality_saver_tip };
            button.toolTip = td_ns(tips[quality]);
            [button setAccessibilityLabel:button.toolTip];
            sendSize(); break;
        }
        case 3:
            zoomed = !zoomed;
            button.toolTip = td_ns(zoomed ? s->zoom_fit_tip : s->zoom_native_tip);
            [button setAccessibilityLabel:button.toolTip];
            button.contentTintColor = zoomed ? NSColor.systemBlueColor : NSColor.whiteColor;
            enqueue((uint8_t[]){18,zoomed},2); break;
        case 4: {
            if (extended) {
                requestedUntil=0; remoteRevision=-1;
                if ((NSApp.currentEvent.modifierFlags & NSEventModifierFlagOption) || !sendBoard(++serial,0)) requestBoard(0,0);
                break;
            }
            NSString *text = [NSPasteboard.generalPasteboard stringForType:NSPasteboardTypeString];
            if (!text.length || [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding] > 65536) { NSBeep(); break; }
            NSData *data = [text dataUsingEncoding:NSUTF8StringEncoding];
            if (!data.length) break;
            NSMutableData *msg = [NSMutableData dataWithBytes:(uint8_t[]){14} length:1];
            [msg appendData:data]; enqueue(msg.bytes,msg.length);
            break;
        }
        case 5: requestDisconnect(); break;
        case 6: [window miniaturize:nil]; break;
        case 7: enqueue((uint8_t[]){extended ? 19 : 17},1); break;
    }
    if (!disconnectPromptOpen && !closingUntil) [window makeFirstResponder:self.input];
}
@end

static void finishDisconnect(BOOL lockRemote) {
    if (closingUntil > 0 || ended) return;
    if (!picture.width) {
        ended = true;
        return;
    }
    closingUntil = CACurrentMediaTime() + 1.5;
    [surface setSurfaceActive:NO];
    [window orderOut:nil];
    @synchronized (queue) {
        [queue removeAllObjects];
        uint8_t msg[2] = {27, lockRemote ? 1 : 0};
        [queue addObject:[NSData dataWithBytes:msg length:sizeof msg]];
    }
}

static void requestDisconnect(void) {
    if (closingUntil > 0 || ended) return;
    if (!picture.width) {
        ended = true;
        return;
    }
    if (disconnectPromptOpen) return;
    disconnectPromptOpen = YES;
    [(TDCanvas *)window.contentView releaseInput];
    const TandemRdStrings *s = td_strings();
    NSAlert *alert = [NSAlert new];
    alert.alertStyle = NSAlertStyleInformational;
    alert.messageText = td_ns(s->disconnect_title);
    alert.informativeText = td_ns(s->disconnect_info);
    [alert addButtonWithTitle:td_ns(s->disconnect_lock)];
    [alert addButtonWithTitle:td_ns(s->disconnect_only)];
    NSButton *cancelBtn = [alert addButtonWithTitle:td_ns(s->disconnect_cancel)];
    cancelBtn.keyEquivalent = @"\033";
    [alert beginSheetModalForWindow:window completionHandler:^(NSModalResponse resp) {
        disconnectPromptOpen = NO;
        if (resp == NSAlertFirstButtonReturn) {
            finishDisconnect(YES);
        } else if (resp == NSAlertSecondButtonReturn) {
            finishDisconnect(NO);
        } else if (!ended && !closingUntil) {
            [window makeFirstResponder:((TDCanvas *)window.contentView).input];
        }
    }];
}

@interface TDGrip : NSView
@end
@implementation TDGrip
- (NSSize)intrinsicContentSize { return NSMakeSize(28,18); }
- (void)drawRect:(NSRect)rect {
    [[NSColor colorWithWhite:1 alpha:0.36] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(NSMidX(self.bounds)-8,7,16,3) xRadius:1.5 yRadius:1.5] fill];
}
- (void)mouseDown:(NSEvent *)event { [self.window performWindowDragWithEvent:event]; }
@end

@interface TDTool : NSButton
@end
@implementation TDTool
- (NSSize)intrinsicContentSize { return self.tag==-2 ? NSMakeSize(30,22) : NSMakeSize(36,36); }
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    for (NSTrackingArea *area in self.trackingAreas) if (area.owner==self) [self removeTrackingArea:area];
    [self addTrackingArea:[[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingInVisibleRect|NSTrackingActiveInKeyWindow|NSTrackingMouseEnteredAndExited owner:self userInfo:nil]];
}
- (void)mouseEntered:(NSEvent *)e { self.layer.backgroundColor=[NSColor colorWithWhite:1 alpha:0.14].CGColor; }
- (void)mouseExited:(NSEvent *)e { self.layer.backgroundColor=nil; }
@end

static NSButton *tool(NSInteger tag, NSString *symbol, NSString *label) {
    TDTool *b = [[TDTool alloc] initWithFrame:NSZeroRect];
    b.target=window.contentView; b.action=@selector(action:); b.tag=tag;
    b.toolTip=label; [b setAccessibilityLabel:label];
    b.bordered=NO; b.wantsLayer=YES; b.layer.cornerRadius=16;
    b.title = symbol ? @"" : @"A";
    b.font=[NSFont boldSystemFontOfSize:11];
    if (symbol) {
        b.image=[[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:label] imageWithSymbolConfiguration:[NSImageSymbolConfiguration configurationWithPointSize:tag==-2 ? 7 : 15 weight:NSFontWeightMedium]];
        b.imagePosition=NSImageOnly;
    }
    b.contentTintColor=NSColor.whiteColor;
    [bar addSubview:b];
    return b;
}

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
    window.contentMinSize = NSMakeSize(560,420);
    for (int i=0;i<3;i++) [window standardWindowButton:i].hidden=YES;
    TDCanvas *canvas = [[TDCanvas alloc] initWithFrame:rect];
    window.contentView = canvas; window.delegate = canvas;
    surface = [[TandemRdSurfaceView alloc] initWithFrame:rect];
    surface.autoresizingMask = NSViewWidthSizable|NSViewHeightSizable;
    [canvas addSubview:surface];
    canvas.input=[[TDMarkedText alloc] initWithFrame:NSMakeRect(0,0,80,26)];
    [canvas addSubview:canvas.input];
    connecting = [NSTextField labelWithString:[NSString stringWithFormat:td_ns(s->waiting_fmt),host]];
    connecting.textColor = NSColor.whiteColor;
    connecting.alignment = NSTextAlignmentCenter;
    connecting.frame = NSMakeRect(0,NSMidY(rect)-12,rect.size.width,24);
    connecting.autoresizingMask = NSViewWidthSizable|NSViewMinYMargin|NSViewMaxYMargin;
    [canvas addSubview:connecting];
    bar = [NSView new];
    if (@available(macOS 26,*)) {
        NSGlassEffectView *glass = [NSGlassEffectView new];
        glass.style=NSGlassEffectViewStyleRegular;
        glass.tintColor=[NSColor colorWithSRGBRed:18/255.0 green:18/255.0 blue:22/255.0 alpha:0.34];
        glass.contentView=bar;
        capsule=glass;
    } else {
        NSVisualEffectView *blur = [NSVisualEffectView new];
        blur.material = NSVisualEffectMaterialHUDWindow;
        blur.blendingMode = NSVisualEffectBlendingModeWithinWindow;
        blur.state = NSVisualEffectStateActive;
        blur.wantsLayer = YES; blur.layer.masksToBounds=YES;
        [blur addSubview:bar];
        capsule=blur;
    }
    capsule.appearance = [NSAppearance appearanceNamed:NSAppearanceNameDarkAqua];
    [canvas addSubview:capsule];
    TDGrip *grip = [TDGrip new];
    [bar addSubview:grip];
    tool(0,@"arrow.down.right.and.arrow.up.left",td_ns(s->collapse_bar));
    health=tool(-2,@"circle.fill",td_ns(s->waiting_video)); health.contentTintColor=NSColor.systemGrayColor;
    tool(2,nil,td_ns(s->quality_auto_tip));
    tool(3,@"viewfinder",td_ns(s->zoom_native_tip));
    wakeButton=tool(7,@"sun.max",td_ns(s->refresh_screen));
    clipboardButton=tool(4,@"clipboard",td_ns(s->toolbar_paste));
    tool(1,@"arrow.up.left.and.arrow.down.right",td_ns(s->toggle_fullscreen));
    tool(6,@"minus",td_ns(s->minimize));
    tool(5,@"xmark",td_ns(s->disconnect));
    folded = [NSUserDefaults.standardUserDefaults boolForKey:@"TandemScreenFolded"];
    [canvas fold];
    window.initialFirstResponder=canvas.input;
    [window center]; [window makeKeyAndOrderFront:nil]; [window makeFirstResponder:canvas.input];
    [NSApp activateIgnoringOtherApps:YES];
    sendSize();
}

@interface TDStop : NSObject
@end
@implementation TDStop
+ (void)stop:(id)sender { ended = true; }
@end

@interface TDAppDelegate : NSObject <NSApplicationDelegate>
@end
@implementation TDAppDelegate
- (NSApplicationTerminateReply)applicationShouldTerminate:(NSApplication *)sender {
    if (role == 4 && picture.width && !closingUntil && !ended) {
        requestDisconnect();
        return NSTerminateCancel;
    }
    return NSTerminateNow;
}
@end

int32_t td_screen_open(uint32_t mode, const uint8_t *name, size_t len) {
    @autoreleasepool {
        if (![NSThread isMainThread] || mode<1 || mode>4 || role) return 0;
        [NSApplication sharedApplication];
        // Only the viewer needs its own Dock and Command-Tab entry.
        [NSApp setActivationPolicy:mode == 4 ? NSApplicationActivationPolicyRegular : NSApplicationActivationPolicyAccessory];
        if (mode == 4) {
            appDelegate = [TDAppDelegate new];
            NSApp.delegate = appDelegate;
        }
        [NSApp finishLaunching];
        NSString *host = [[NSString alloc] initWithBytes:name length:len encoding:NSUTF8StringEncoding];
        queue = [NSMutableArray array];
        video = [NSMutableArray array];
        jpegDirtyEnabled = NO;
        disconnectPromptOpen = NO;
        closingUntil = 0;
        board = NSPasteboard.generalPasteboard;
        role = mode;
        strings = tandem_rd_strings(tandem_rd_resolve_locale());
        if (role == 4) viewer(host);
        else {
            // Several authenticated peers can reach this machine concurrently.
            // Only one process may change the display topology at a time.
            NSString *directory = [NSHomeDirectory() stringByAppendingPathComponent:@".tandem"];
            displayLock = open(directory.fileSystemRepresentation,O_RDONLY|O_DIRECTORY|O_CLOEXEC|O_NOFOLLOW);
            if (displayLock < 0) return 0;
            if (flock(displayLock,LOCK_EX|LOCK_NB) != 0) return errno == EWOULDBLOCK ? -3 : 0;
            uint8_t screen=0, input=0;
            tandem_rd_check_permissions(&screen,&input);
            if (!screen || !input) {
                // Report the failure to the viewer before a local dialog blocks the main thread.
                missingPermission = screen ? 1 : 0;
                return -1;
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
        if (capture) {
            tandem_rd_session_set_rect_cb(capture,onJPEGRect);
            if (jpegDirtyEnabled) tandem_rd_session_set_jpeg_dirty(capture,1);
        }
    } else {
        tandem_rd_session_set_quality(capture,preset,pw,ph);
        tandem_rd_session_resize(capture,w,h,scale==2,pw,ph);
    }
    return capture != NULL && !ended;
}

static void noteFrame(const uint8_t *b,size_t n) {
    if (!extended && (b[0]==2 ? b[6]==1 : b[0]==25 ? YES : n>=3+sizeof jpegExtension && !memcmp(b+3,jpegExtension,sizeof jpegExtension))) {
        extended = YES;
        const TandemRdStrings *s = td_strings();
        clipboardButton.toolTip=td_ns(s->clipboard_sync_tip);
        [clipboardButton setAccessibilityLabel:clipboardButton.toolTip];
        wakeButton.toolTip=td_ns(s->wake_refresh_tip);
        [wakeButton setAccessibilityLabel:wakeButton.toolTip];
    }
    codec = b[0]==2 ? @"H.264" : @"JPEG";
    lastFrame=CACurrentMediaTime();
    if (!sampleStart) sampleStart=lastFrame;
    sampleFrames++; sampleBytes+=n;
    if (!connecting.hidden) {
        connecting.hidden=YES;
        [(TDCanvas *)window.contentView fold];
    }
    if (health.contentTintColor!=NSColor.systemGreenColor) health.contentTintColor=NSColor.systemGreenColor;
}

static void updateStatus(void) {
    double now=CACurrentMediaTime(), elapsed=now-sampleStart;
    if (!lastFrame || elapsed<1) return;
    if (now-lastFrame>6) {
        health.contentTintColor=NSColor.systemOrangeColor;
        enqueue((uint8_t[]){17},1);
    }
    const TandemRdStrings *s = td_strings();
    health.toolTip=[NSString stringWithFormat:@"%@ · %.0f × %.0f · %.0f fps · %.2f Mbps\n%@",codec,picture.width,picture.height,sampleFrames/elapsed,sampleBytes*8e-6/elapsed,td_ns(folded ? s->expand_bar : s->click_refresh_screen)];
    sampleStart=now; sampleFrames=sampleBytes=0;
}

// Only the focused canvas routes input to the remote desktop.
static BOOL dispatchCanvasKey(NSEvent *e) {
    if (role!=4 || e.window!=window) return NO;
    if (disconnectPromptOpen || closingUntil > 0) return NO;
    if (tdCycleWindow(e, YES)) return YES;
    if (!picture.width) return NO;
    TDCanvas *canvas=(TDCanvas *)window.contentView;
    if (window.firstResponder!=canvas.input) return NO;
    switch (e.type) {
        case NSEventTypeKeyDown: [canvas.input keyDown:e]; return YES;
        case NSEventTypeKeyUp: [canvas.input keyUp:e]; return YES;
        case NSEventTypeFlagsChanged: [canvas.input flagsChanged:e]; return YES;
        default: return NO;
    }
}

int32_t td_screen_pump(void) {
    @autoreleasepool {
        for (int i=0;i<64;i++) {
            NSEvent *e = [NSApp nextEventMatchingMask:NSEventMaskAny untilDate:NSDate.distantPast inMode:NSDefaultRunLoopMode dequeue:YES];
            if (!e) break;
            if (!dispatchCanvasKey(e)) [NSApp sendEvent:e];
        }
        [NSApp updateWindows];
        if (ended) return screenFailure;
        if (closingUntil > 0) {
            if (CACurrentMediaTime() >= closingUntil) {
                ended = true;
                return screenFailure;
            }
            return 1;
        }
        if (role==4) updateStatus(); else {
            pollCopy();
            if (streaming && capture) [(__bridge TandemRemoteDesktopSession *)capture sampleCaret:&hostCaret];
        }
        if (resizeDue && CACurrentMediaTime() >= resizeDue) sendSize();
        if (atomic_exchange(&ready,false) && !streaming) {
            streaming = YES;
            tandem_rd_session_begin_streaming(capture,codecReady == TANDEM_RD_CODEC_H264);
        }
        if (atomic_exchange(&needSync,false)) tandem_rd_session_force_keyframe(capture);
        return 1;
    }
}

// Bypass queued clipboard chunks only. Keep text and resize events ordered.
uint64_t td_screen_take_input(uint8_t *out,size_t cap) {
    if (role != 4 || !out || cap < 12) return 0;
    @synchronized (queue) {
        for (NSUInteger i=0; i<queue.count; ++i) {
            NSData *item = queue[i];
            const uint8_t *p = item.bytes;
            if (p[0] == 21) continue;
            if (item.length > cap || (p[0]!=11 && p[0]!=12 && p[0]!=13 && p[0]!=15)) break;
            memcpy(out,p,item.length);
            [queue removeObjectAtIndex:i];
            return item.length;
        }
    }
    return 0;
}

uint64_t td_screen_take(uint8_t *out,size_t cap) {
    @autoreleasepool {
        @synchronized (queue) {
            NSMutableArray *source = queue.count ? queue : video;
            NSData *item = source.firstObject;
            if (!item || item.length > cap) return 0;
            [source removeObjectAtIndex:0];
            memcpy(out,item.bytes,item.length);
            if (out[0]==2 && !video.count) [(__bridge TandemRemoteDesktopSession *)capture setVideoPending:NO delay:CACurrentMediaTime()-pendingSince];
            if (out[0] == 1 || out[0] == 25) jpegSent = CACurrentMediaTime();
            return item.length;
        }
    }
}

// Blood checks direction, exact packet sizes and bounds before dispatch.
int32_t td_screen_apply(const uint8_t *b,size_t n) {
    @autoreleasepool {
        if (!n || ended) return 0;
        if (role == 4 && closingUntil > 0) return 1;
        if (b[0]==21) {
            if (role==4 || streaming) receiveBoard(b,n);
            return 1;
        }
        if (role == 4) {
            if (b[0] == 1) {
                [(TDCanvas *)window.contentView updateCaret:0 height:0];
                CGSize sz = CGSizeZero;
                if (![surface pushJpegFullBytes:b+1 length:n-1 outSize:&sz]) return 0;
                picture = sz;
                noteFrame(b,n);
                dispatch_async(dispatch_get_main_queue(), ^{ enqueue((uint8_t[]){16},1); });
                return 1;
            }
            if (b[0] == 25) {
                if (n < 13 || n > 9+TANDEM_RD_MAX_JPEG_BYTES) return 0;
                uint16_t rx = OSReadLittleInt16(b,1);
                uint16_t ry = OSReadLittleInt16(b,3);
                uint16_t rw = OSReadLittleInt16(b,5);
                uint16_t rh = OSReadLittleInt16(b,7);
                int status = [surface pushJpegRectBytes:b+9 length:n-9 x:rx y:ry w:rw h:rh];
                if (status == 0) return 0;
                if (status < 0) {
                    enqueue((uint8_t[]){17},1);
                    return 1;
                }
                noteFrame(b,n);
                dispatch_async(dispatch_get_main_queue(), ^{ enqueue((uint8_t[]){16},1); });
                return 1;
            }
            if (b[0] != 2 || n <= 17) return 0;
            picture = CGSizeMake(OSReadBigInt16(b,7),OSReadBigInt16(b,9));
            if (!picture.width || !picture.height) return 0;
            noteFrame(b,n);
            uint32_t point;
            uint16_t height;
            size_t start=17+td_parse_caret(b+17,n-17,&point,&height);
            [(TDCanvas *)window.contentView updateCaret:point height:height];
            [surface pushH264AnnexB:[NSData dataWithBytes:b+start length:n-start] width:picture.width height:picture.height isKeyframe:b[5]&1];
            return 1;
        }
        if (b[0] == 26 && n == 2 && capture) {
            [(__bridge TandemRemoteDesktopSession *)capture setRelayVideo:b[1] != 0];
            return 1;
        }
        if (b[0] == 24) {
            if (n != 1 || !role) return 0;
            jpegDirtyEnabled = YES;
            if (capture) tandem_rd_session_set_jpeg_dirty(capture,1);
            return 1;
        }
        if (!capture) return 0;
        if (!streaming && b[0]!=15 && b[0]!=17 && b[0]!=19 && b[0]!=27) return 1;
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
            case 19: [(__bridge TandemRemoteDesktopSession *)capture requestWake]; break;
            case 20:
                copyRevision=board.changeCount; copyID=OSReadLittleInt32(b,3);
                copyUntil=CACurrentMediaTime()+2;
                tandem_rd_session_inject_key_event(capture,1,b[1],b[2],0); break;
            case 22: sendBoard(OSReadLittleInt32(b,1),0); break;
            case 23: tandem_rd_session_set_cursor_mode(capture,b[1]); break;
            case 27:
                if (n != 2 || b[1] >= 2) return 0;
                tandem_rd_session_set_lock_on_disconnect(capture, b[1]);
                ended = true;
                break;
            default: return 0;
        }
        return 1;
    }
}

void td_screen_close(void) {
    @autoreleasepool {
        ended = true;
        disconnectPromptOpen = NO;
        closingUntil = 0;
        if (NSApp.delegate == appDelegate) NSApp.delegate = nil;
        appDelegate = nil;
        if (capture) { tandem_rd_session_stop(capture); capture = NULL; }
        if (displayLock >= 0) { close(displayLock); displayLock = -1; }
        if (sharing) [NSStatusBar.systemStatusBar removeStatusItem:sharing];
        [surface setSurfaceActive:NO]; [surface flushSurface]; [window close];
        [queue removeAllObjects];
        [video removeAllObjects];
        jpegDirtyEnabled = NO;
        if (missingPermission >= 0) {
            int kind = missingPermission;
            missingPermission = -1;
            tandem_rd_request_permission(kind);
            const TandemRdStrings *s = td_strings();
            NSAlert *alert = [NSAlert new];
            alert.messageText = td_ns(kind ? s->perm_accessibility_title : s->perm_screen_title);
            alert.informativeText = td_ns(s->perm_info);
            [alert runModal];
        }
    }
}
