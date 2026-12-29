#import <AppKit/AppKit.h>

static NSStatusItem *item;
static BOOL clicked;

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

int32_t tandem_menu_enabled(void) {
    return ![NSUserDefaults.standardUserDefaults boolForKey:@"HideTandemMenu"];
}

int32_t tandem_menu_clicked(void) {
    BOOL value = clicked;
    clicked = NO;
    return value;
}

void tandem_menu_set(int32_t enabled) {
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
