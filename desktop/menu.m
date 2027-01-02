#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>
#import <UserNotifications/UserNotifications.h>
#import "../cli/native/window_switch.h"

static NSString *const admissionNotification = @"tandem.admission";
static NSUInteger admissionRevision;

void tandem_notify_request(const uint8_t *bytes, size_t length) {
    @autoreleasepool {
        if (!NSBundle.mainBundle.bundleIdentifier || ![NSBundle.mainBundle.bundlePath hasSuffix:@".app"]) return;
        UNUserNotificationCenter *center = UNUserNotificationCenter.currentNotificationCenter;
        NSUInteger revision = ++admissionRevision;
        [center removePendingNotificationRequestsWithIdentifiers:@[admissionNotification]];
        [center removeDeliveredNotificationsWithIdentifiers:@[admissionNotification]];
        if (!length) return;
        NSString *raw = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        if (!raw) return;
        NSArray<NSString *> *parts = [raw componentsSeparatedByString:@"\t"];
        NSString *title = parts.count >= 2 ? parts[0] : @"New device requesting to join Tandem";
        NSString *body = parts.count >= 2 ? parts[1] : [NSString stringWithFormat:@"Open Devices to verify %@'s fingerprint and respond.", raw];
        [center requestAuthorizationWithOptions:UNAuthorizationOptionAlert | UNAuthorizationOptionSound
                            completionHandler:^(BOOL granted, NSError *error) {
            if (!granted || error) return;
            dispatch_async(dispatch_get_main_queue(), ^{
                if (revision != admissionRevision) return;
                UNMutableNotificationContent *content = [UNMutableNotificationContent new];
                content.title = title;
                content.body = body;
                content.sound = UNNotificationSound.defaultSound;
                [center addNotificationRequest:[UNNotificationRequest requestWithIdentifier:admissionNotification content:content trigger:nil]
                         withCompletionHandler:nil];
#if !__has_feature(objc_arc)
                [content release];
#endif
            });
        }];
#if !__has_feature(objc_arc)
        [raw release];
#endif
    }
}

void tandem_admission_badge(int32_t unread) {
    NSApp.dockTile.badgeLabel = unread ? @"•" : nil;
}

int32_t tandem_window_focused(void) {
    return NSApp.active && [NSApp.keyWindow.title isEqualToString:@"Tandem"];
}

static NSStatusItem *item;
static BOOL clicked;
static BOOL reopenRequested, admissionOpened;
static BOOL windowHidden;
static uint64_t lastUp;
static uint64_t lastDown;
static NSString *menuQuitHint;
static NSString *menuUploadLabel;
static NSString *menuDownloadLabel;
static NSString *menuViewServicesLabel;

static NSString *currentQuitHint(void) { return menuQuitHint.length ? menuQuitHint : @"Press ⌘Q again to quit Tandem"; }
static NSString *currentUploadLabel(void) { return menuUploadLabel.length ? menuUploadLabel : @"Up"; }
static NSString *currentDownloadLabel(void) { return menuDownloadLabel.length ? menuDownloadLabel : @"Down"; }
static NSString *currentViewServicesLabel(void) { return menuViewServicesLabel.length ? menuViewServicesLabel : @"View account services"; }

@interface TandemQuitHint : NSVisualEffectView
@end

@implementation TandemQuitHint
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

static TandemQuitHint *quitHint;
static NSTextField *quitLabel;
static NSTimeInterval quitDeadline;

static void cancelQuit(void) {
    [quitHint removeFromSuperview];
    quitDeadline = 0;
}

static void layoutQuitHint(void) {
    if (!quitHint || !quitLabel) return;
    quitLabel.stringValue = currentQuitHint();
    [quitLabel sizeToFit];
    quitLabel.frameOrigin = NSMakePoint(22, 15);
    NSRect frame = quitHint.frame;
    frame.size = NSMakeSize(NSWidth(quitLabel.frame)+44, NSHeight(quitLabel.frame)+30);
    quitHint.frame = frame;
}

static void showQuitHint(NSWindow *window) {
    if (!quitHint) {
        quitLabel = [NSTextField labelWithString:currentQuitHint()];
#if !__has_feature(objc_arc)
        [quitLabel retain];
#endif
        quitLabel.font = [NSFont systemFontOfSize:16 weight:NSFontWeightSemibold];
        [quitLabel sizeToFit];
        quitLabel.frameOrigin = NSMakePoint(22, 15);
        quitHint = [[TandemQuitHint alloc] initWithFrame:NSMakeRect(0, 0, NSWidth(quitLabel.frame)+44, NSHeight(quitLabel.frame)+30)];
        quitHint.material = NSVisualEffectMaterialHUDWindow;
        quitHint.state = NSVisualEffectStateActive;
        quitHint.wantsLayer = YES;
        quitHint.layer.cornerRadius = 14;
        quitHint.layer.masksToBounds = YES;
        quitHint.autoresizingMask = NSViewMinXMargin | NSViewMaxXMargin | NSViewMinYMargin | NSViewMaxYMargin;
        [quitHint addSubview:quitLabel];
    } else {
        layoutQuitHint();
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

static void installWindowShortcuts(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        [NSNotificationCenter.defaultCenter addObserverForName:NSWindowDidResignKeyNotification object:nil queue:nil usingBlock:^(NSNotification *note) {
            if (note.object == quitHint.window) cancelQuit();
        }];
        [NSEvent addLocalMonitorForEventsMatchingMask:NSEventMaskKeyDown handler:^NSEvent *(NSEvent *event) {
            if (tdCycleWindow(event, NO)) { cancelQuit(); return nil; }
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

@interface TandemMenu : NSObject <UNUserNotificationCenterDelegate>
@end

static TandemMenu *menuDelegate;

static void wakeApp(void) {
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined
                                        location:NSZeroPoint
                                   modifierFlags:0
                                       timestamp:0
                                    windowNumber:0
                                         context:nil
                                         subtype:0
                                           data1:0
                                           data2:0] atStart:NO];
}

static void requestReopen(void) {
    reopenRequested = YES;
    wakeApp();
}

@implementation TandemMenu
+ (void)showServices:(id)sender {
    (void)sender;
    clicked = YES;
    requestReopen();
}
+ (void)handleReopen:(NSAppleEventDescriptor *)event withReplyEvent:(NSAppleEventDescriptor *)replyEvent {
    (void)event;
    (void)replyEvent;
    requestReopen();
}
- (void)userNotificationCenter:(UNUserNotificationCenter *)center
didReceiveNotificationResponse:(UNNotificationResponse *)response
         withCompletionHandler:(void (^)(void))completionHandler {
    (void)center;
    if ([response.actionIdentifier isEqualToString:UNNotificationDefaultActionIdentifier]) {
        dispatch_async(dispatch_get_main_queue(), ^{
            admissionOpened = [response.notification.request.identifier isEqualToString:admissionNotification];
            requestReopen();
        });
    }
    if (completionHandler) completionHandler();
}
@end

static void installWindowLifecycle(void) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        [[NSAppleEventManager sharedAppleEventManager]
            setEventHandler:TandemMenu.class
                andSelector:@selector(handleReopen:withReplyEvent:)
              forEventClass:kCoreEventClass
                 andEventID:kAEReopenApplication];
        [NSNotificationCenter.defaultCenter addObserverForName:NSApplicationDidBecomeActiveNotification
                                                        object:NSApp
                                                         queue:nil
                                                    usingBlock:^(NSNotification *note) {
            (void)note;
            if (windowHidden) requestReopen();
        }];
        if (NSBundle.mainBundle.bundleIdentifier && [NSBundle.mainBundle.bundlePath hasSuffix:@".app"]) {
            menuDelegate = [TandemMenu new];
            UNUserNotificationCenter.currentNotificationCenter.delegate = menuDelegate;
        }
    });
}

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
        lastUp = up;
        lastDown = down;
        if (!item) return;
        NSString *send = rate(up), *receive = rate(down);
        item.button.image = menuImage(send, receive);
        NSString *label = [NSString stringWithFormat:@"Tandem · %@ %@ · %@ %@ · %@", currentUploadLabel(), send, currentDownloadLabel(), receive, currentViewServicesLabel()];
        item.button.toolTip = label;
        item.button.accessibilityLabel = label;
    }
}

uint64_t tandem_system_locale(uint8_t *out, uint64_t capacity) {
    @autoreleasepool {
        NSArray<NSString *> *langs = NSLocale.preferredLanguages;
        NSString *joined = langs.count ? [langs componentsJoinedByString:@","] : @"";
        uint64_t length = [joined lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
        if (out && capacity >= length && length) memcpy(out, joined.UTF8String, length);
        return length;
    }
}

void tandem_menu_locale(const uint8_t *bytes, uint64_t len) {
    @autoreleasepool {
        NSString *spec = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
        if (!spec) return;
        NSArray<NSString *> *parts = [spec componentsSeparatedByString:@"\t"];
        if (parts.count >= 4) {
#if !__has_feature(objc_arc)
            [menuQuitHint release];
            [menuUploadLabel release];
            [menuDownloadLabel release];
            [menuViewServicesLabel release];
#endif
            menuQuitHint = [parts[0] copy];
            menuUploadLabel = [parts[1] copy];
            menuDownloadLabel = [parts[2] copy];
            menuViewServicesLabel = [parts[3] copy];
            layoutQuitHint();
            if (item) tandem_menu_rate(lastUp, lastDown);
        }
#if !__has_feature(objc_arc)
        [spec release];
#endif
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

int32_t tandem_window_reopened(void) {
    int32_t value = admissionOpened ? 2 : reopenRequested;
    admissionOpened = NO;
    reopenRequested = NO;
    return value;
}

void tandem_window_hidden(int32_t hidden) {
    windowHidden = hidden != 0;
    if (windowHidden) cancelQuit();
}

void tandem_window_show(void) {
    @autoreleasepool {
        windowHidden = NO;
        if (NSApp.activationPolicy != NSApplicationActivationPolicyRegular) {
            [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        }
        for (NSWindow *window in NSApp.windows) {
            if ([window.title isEqualToString:@"Tandem"]) {
                if (window.miniaturized) [window deminiaturize:nil];
                [window makeKeyAndOrderFront:nil];
                break;
            }
        }
        [NSApp activateIgnoringOtherApps:YES];
    }
}

void tandem_menu_set(int32_t enabled) {
    installWindowShortcuts();
    installWindowLifecycle();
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
