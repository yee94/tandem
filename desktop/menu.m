#import <AppKit/AppKit.h>
#import <UserNotifications/UserNotifications.h>

void tandem_notify_request(const uint8_t *bytes, size_t length) {
    if (!NSBundle.mainBundle.bundleIdentifier || ![NSBundle.mainBundle.bundlePath hasSuffix:@".app"]) return;
    NSString *host = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
    UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
    [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                        completionHandler:^(BOOL granted, NSError *error) {
        if (!granted || error) return;
        UNMutableNotificationContent *content = [UNMutableNotificationContent new];
        content.title = @"新设备申请加入 Tandem";
        content.body = [NSString stringWithFormat:@"请前往设备页核对 %@ 的指纹并处理申请。", host];
        content.sound = UNNotificationSound.defaultSound;
        [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:@"tandem.admission" content:content trigger:nil]
                 withCompletionHandler:nil];
    }];
}

static NSStatusItem *item;
static BOOL clicked;

@interface TandemQuitHint : NSVisualEffectView
@end

@implementation TandemQuitHint
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

static TandemQuitHint *quitHint;
static NSTimeInterval quitDeadline;

static void cancelQuit(void) {
    [quitHint removeFromSuperview];
    quitDeadline = 0;
}

static void showQuitHint(NSWindow *window) {
    if (!quitHint) {
        NSTextField *label = [NSTextField labelWithString:@"再按一次 ⌘Q 退出 Tandem"];
        label.font = [NSFont systemFontOfSize:16 weight:NSFontWeightSemibold];
        [label sizeToFit];
        label.frameOrigin = NSMakePoint(22, 15);
        quitHint = [[TandemQuitHint alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(label.frame)+44, NSHeight(label.frame)+30)];
        quitHint.material = NSVisualEffectMaterialHUDWindow;
        quitHint.state = NSVisualEffectStateActive;
        quitHint.wantsLayer = YES;
        quitHint.layer.cornerRadius = 14;
        quitHint.layer.masksToBounds = YES;
        quitHint.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
        [quitHint addSubview:label];
    }
    NSRect bounds = window.contentView.bounds;
    [quitHint setFrameOrigin:NSMakePoint(NSMidX(bounds)-NSWidth(quitHint.frame)/2, NSMidY(bounds)-NSHeight(quitHint.frame)/2)];
    [window.contentView addSubview:quitHint];
    NSTimeInterval deadline = NSProcessInfo.processInfo.systemUptime + 2;
    quitDeadline = deadline;
    dispatch_after(dispatch_time(DISPATCH_TIME_NOW, 2 * NSEC_PER_SEC), dispatch_get_main_queue(), ^{
        if (quitDeadline == deadline) cancelQuit();
    });
}

static void installQuitShortcut(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResignKeyNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
            if (note.object == quitHint.window) cancelQuit();
        }];
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
            NSEventModifierFlags mask = NSEventModifierFlagCommand | NSEventModifierFlagShift | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagFunction;
            if ((event.modifierFlags & mask) != NSEventModifierFlagCommand ||
                (event.keyCode != 12 && ![event.charactersIgnoringModifiers.lowercaseString isEqualToString:@"q"])) {
                cancelQuit();
                return event;
            }
            if (event.isARepeat) return nil;
            NSWindow *owner = NSApp.keyWindow ?: NSApp.mainWindow;
            BOOL confirmed = owner == quitHint.window && NSProcessInfo.processInfo.systemUptime < quitDeadline;
            cancelQuit();
            if (confirmed || !owner.visible) [NSApp terminate:nil];
            else showQuitHint(owner);
            return nil;
        }];
    });
}

@interface TandemMenu : NSObject
@end

@implementation TandemMenu
+ (void)showServices:(id)sender {
    clicked = YES;
    [NSApp activate];
    for (NSWindow *window in NSApp.windows) {
        if ([window.title isEqualToString:@"Tandem"]) {
            if (window.miniaturized) [window deminiaturize:nil];
            [window makeKeyAndOrderFront:nil];
            break;
        }
    }
}
@end

static NSString *rate(uint64_t bytes) {
    NSArray *units = @[@"B", @"K", @"M", @"G", @"T"];
    double value = bytes;
    NSUInteger unit = 0;
    while (value >= 999.5 && unit + 1 < units.count) {
        value /= 1000;
        unit++;
    }
    return [NSString stringWithFormat:unit && value < 99.95 ? @"%.1f %@/s" : @"%.0f %@/s", value, units[unit]];
}

static NSImage *menuImage(NSString *up, NSString *down) {
    NSImage *image = [NSImage imageWithSize:NSMakeSize(74, 20) flipped:YES drawingHandler:^BOOL(NSRect rect) {
        [NSColor.blackColor set];
        NSBezierPath *screens = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(6, 2.5, 12, 9) xRadius:2 yRadius:2];
        screens.lineWidth = 1.5;
        [screens stroke];
        NSBezierPath *front = [NSBezierPath bezierPathWithRoundedRect:NSMakeRect(1, 7.5, 12, 9) xRadius:2 yRadius:2];
        [NSGraphicsContext saveGraphicsState];
        NSGraphicsContext.currentContext.compositingOperation = NSCompositingOperationClear;
        [front fill];
        [NSGraphicsContext restoreGraphicsState];
        front.lineWidth = 1.5;
        [front stroke];
        [[NSBezierPath bezierPathWithRoundedRect:NSMakeRect(4, 18, 6, 1.5) xRadius:0.75 yRadius:0.75] fill];
        NSDictionary *style = @{ NSFontAttributeName: [NSFont monospacedDigitSystemFontOfSize:9.5 weight:NSFontWeightSemibold] };
        for (int i = 0; i < 2; i++) {
            CGFloat y = 5 + 10 * i, d = i ? -1 : 1;
            NSBezierPath *arrow = [NSBezierPath bezierPath];
            arrow.lineWidth = 1.35;
            arrow.lineCapStyle = NSLineCapStyleRound;
            arrow.lineJoinStyle = NSLineJoinStyleRound;
            [arrow moveToPoint:NSMakePoint(25, y + 3*d)];
            [arrow lineToPoint:NSMakePoint(25, y - 3*d)];
            [arrow moveToPoint:NSMakePoint(22.5, y - 0.5*d)];
            [arrow lineToPoint:NSMakePoint(25, y - 3*d)];
            [arrow lineToPoint:NSMakePoint(27.5, y - 0.5*d)];
            [arrow stroke];
            [(i ? down : up) drawAtPoint:NSMakePoint(30, y - 6) withAttributes:style];
        }
        return YES;
    }];
    image.template = YES;
    return image;
}

void tandem_menu_rate(uint64_t up, uint64_t down) {
    @autoreleasepool {
        NSString *send = rate(up), *receive = rate(down);
        item.button.image = menuImage(send, receive);
        NSString *label = [NSString stringWithFormat:@"Tandem · 上传 %@ · 下载 %@ · 查看同账号服务", send, receive];
        item.button.toolTip = label;
        item.button.accessibilityLabel = label;
    }
}

int32_t tandem_system_dark(void) {
    CFPropertyListRef style = CFPreferencesCopyAppValue(CFSTR("AppleInterfaceStyle"), kCFPreferencesAnyApplication);
    int32_t dark = 0;
    if (style) {
        if (CFGetTypeID(style) == CFStringGetTypeID()) {
            dark = CFStringCompare((CFStringRef)style, CFSTR("Dark"), kCFCompareCaseInsensitive) == kCFCompareEqualTo ? 1 : 0;
        }
        CFRelease(style);
    }
    return dark;
}

int32_t tandem_menu_enabled(void) {
    return ![NSUserDefaults.standardUserDefaults boolForKey:@"HideTandemMenu"];
}

int32_t tandem_menu_clicked(void) {
    BOOL value = clicked;
    clicked = NO;
    return value;
}

void tandem_menu_set(int32_t enabled) {
    installQuitShortcut();
    if (enabled != tandem_menu_enabled()) [NSUserDefaults.standardUserDefaults setBool:!enabled forKey:@"HideTandemMenu"];
    clicked = NO;
    if (enabled && !item) {
        item = [NSStatusBar.systemStatusBar statusItemWithLength:NSVariableStatusItemLength];
#if !__has_feature(objc_arc)
        [item retain];
#endif
        item.button.target = TandemMenu.class;
        item.button.action = @selector(showServices:);
        tandem_menu_rate(0, 0);
    } else if (!enabled && item) {
        [NSStatusBar.systemStatusBar removeStatusItem:item];
#if !__has_feature(objc_arc)
        [item release];
#endif
        item = nil;
    }
}
