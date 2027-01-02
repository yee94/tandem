#import <AppKit/AppKit.h>
#import <QuartzCore/QuartzCore.h>
#import <dlfcn.h>

extern void *blood_mac_nswindow(uint64_t host);
static NSView *pane;
static void (*tell)(NSString *, NSString *);
static NSString *controlsLocale;
static int page, value;
static NSMutableArray<NSNumber *> *pending;

// Metal draws the panel below AppKit. Cut its footprint out of the page controls
// while leaving the panel's own controls in the window above this view.
@interface TandemPageControls : NSView
@property(nonatomic) NSRect panel;
@property(nonatomic) CGFloat radius;
@end

@implementation TandemPageControls
- (NSView *)hitTest:(NSPoint)point {
    if (!NSIsEmptyRect(self.panel)) return nil;
    NSView *hit = [super hitTest:point];
    return hit == self ? nil : hit;
}
- (void)coverPanel:(NSRect)rect radius:(CGFloat)radius {
    if (NSEqualRects(rect, self.panel) && radius == self.radius &&
        (NSIsEmptyRect(rect) || NSEqualRects(self.layer.mask.frame, self.bounds))) return;
    if (NSIsEmptyRect(self.panel) && !NSIsEmptyRect(rect)) {
        id focus = self.window.firstResponder;
        if ([focus isKindOfClass:NSView.class] && [focus isDescendantOf:self]) [self.window makeFirstResponder:nil];
    }
    self.panel = rect;
    self.radius = radius;
    self.alphaValue = NSIsEmptyRect(rect) ? 1 : 0.76;
    if (NSIsEmptyRect(rect)) { self.layer.mask = nil; return; }
    NSBezierPath *path = [NSBezierPath bezierPathWithRect:self.bounds];
    [path appendBezierPathWithRoundedRect:rect xRadius:radius yRadius:radius];
    CAShapeLayer *mask = [CAShapeLayer layer];
    mask.frame = self.bounds;
    mask.fillRule = kCAFillRuleEvenOdd;
    mask.path = path.CGPath;
    self.layer.mask = mask;
}
@end
static TandemPageControls *pageControls;

// Vein owns the toolbar views. Apply the same AppKit sizing and tab role as BetterMac.
static void styleToolbar(NSView *view) {
    if ([view isKindOfClass:NSSegmentedControl.class]) {
        NSSegmentedControl *tabs = (id)view;
        if ([tabs respondsToSelector:@selector(setRole:)]) [tabs setValue:@1 forKey:@"role"];
        tabs.segmentDistribution = NSSegmentDistributionFillEqually;
        tabs.trackingMode = NSSegmentSwitchTrackingSelectOne;
        tabs.controlSize = NSControlSizeLarge;
        if (@available(macOS 26, *)) tabs.borderShape = NSControlBorderShapeCapsule;
        return;
    }
    if ([view isKindOfClass:NSButton.class]) {
        if (@available(macOS 26, *)) [(NSButton *)view setBorderShape:NSControlBorderShapeCapsule];
        return;
    }
    for (NSView *child in view.subviews) styleToolbar(child);
}

// One embedded Vein app per process. Only load the signed framework inside Tandem.app.
int32_t tandem_controls_open(uint64_t host) {
    NSWindow *window = (__bridge NSWindow *)blood_mac_nswindow(host);
    NSString *dir = NSBundle.mainBundle.privateFrameworksPath;
    if (!window.contentView || !dir || ![NSBundle.mainBundle.bundleIdentifier isEqual:@"dev.yee94.tandem"]) return 0;
    NSString *path = [dir stringByAppendingPathComponent:@"TandemControls.framework/TandemControls"];
    void *lib = dlopen(path.fileSystemRepresentation, RTLD_LOCAL | RTLD_NOW);
    if (!lib) { NSLog(@"TandemControls: library unavailable"); return 0; }
    NSView *(*make)(void) = dlsym(lib, "VeinMakeView");
    void (*listen)(void (^)(NSString *, NSString *)) = dlsym(lib, "VeinSetTold");
    tell = dlsym(lib, "VeinTell");
    if (!make || !listen || !tell || !(pane = make())) return 0;
    pending = [NSMutableArray new];
    listen(^(NSString *name, NSString *text) {
        if (pane.hidden || !NSIsEmptyRect(pageControls.panel)) return;
        if (page == 1 && [name isEqual:@"refresh"]) [pending addObject:@1];
        else if (page == 2 && [name isEqual:@"traffic"]) [pending addObject:@(10 + text.intValue)];
        else return;
        [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint
            modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
    });
    pane.hidden = YES;
    pane.frame = NSMakeRect(0, 0, 480, 44);
    pageControls = [[TandemPageControls alloc] initWithFrame:window.contentView.bounds];
    pageControls.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
    pageControls.wantsLayer = YES;
    [window.contentView addSubview:pageControls];
    [pageControls addSubview:pane];
    if (controlsLocale.length) tell(@"labels", controlsLocale);
    return 1;
}

void tandem_controls_locale(const uint8_t *bytes, uint64_t len) {
    @autoreleasepool {
        NSString *spec = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
        if (!spec) return;
#if !__has_feature(objc_arc)
        [controlsLocale release];
        controlsLocale = [spec copy];
        [spec release];
#else
        controlsLocale = [spec copy];
#endif
        if (tell) {
            tell(@"labels", controlsLocale);
            dispatch_async(dispatch_get_main_queue(), ^{ if (pane) styleToolbar(pane); });
        }
    }
}

int32_t tandem_controls_event(void) {
    if (!pending.count) return 0;
    int event = pending.firstObject.intValue;
    [pending removeObjectAtIndex:0];
    return event;
}

void tandem_controls_sync(int32_t next, int32_t state, float x, float y, float w, float h) {
    if (!next) { pane.hidden = YES; page = 0; return; }
    NSView *root = pane.superview;
    NSRect frame = NSMakeRect(x, root.isFlipped ? y : NSHeight(root.bounds) - y - h, w, h);
    if (!NSEqualRects(frame, pane.frame)) pane.frame = frame;
    if (page != next || value != state) {
        page = next;
        value = state;
        tell(@[@"", @"devices", @"traffic"][page], @(value).stringValue);
        dispatch_async(dispatch_get_main_queue(), ^{ styleToolbar(pane); });
    }
    pane.hidden = NO;
}

#import "navigation.h"

@interface TandemSearchField : NSSearchField
@property(nonatomic) NSRect searchSlot;
@end

@implementation TandemSearchField
- (void)layoutFocused:(BOOL)focused animated:(BOOL)animated {
    NSRect frame = self.searchSlot;
    if (!focused && !self.stringValue.length) {
        CGFloat inset = MIN(52, MAX(0, frame.size.width - 160));
        frame.origin.x += inset;
        frame.size.width -= inset;
    }
    if (NSEqualRects(frame, self.frame)) return;
    if (!animated || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        self.frame = frame;
        return;
    }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = 0.18;
        [[self animator] setFrame:frame];
    } completionHandler:nil];
}
- (BOOL)becomeFirstResponder {
    BOOL accepted = [super becomeFirstResponder];
    if (accepted) [self layoutFocused:YES animated:YES];
    return accepted;
}
- (void)mouseDown:(NSEvent *)event {
    [super mouseDown:event];
    [self layoutFocused:self.currentEditor != nil animated:YES];
}
- (void)textDidEndEditing:(NSNotification *)note {
    [super textDidEndEditing:note];
    [self layoutFocused:self.currentEditor != nil animated:YES];
}
@end

@interface TandemControl : NSView <NSTextFieldDelegate>
@property(nonatomic,strong) NSControl *control;
@property(nonatomic,copy) NSString *spec;
@property(nonatomic) uint64_t key;
@property(nonatomic) BOOL seen;
@end

static NSMutableDictionary<NSNumber *,TandemControl *> *widgets;
static NSMutableArray<NSArray *> *actions;

// Keep AppKit's sheet asynchronous so discovery and existing connections keep running.
static NSAlert *renameSheet;
static NSTextField *renameInput;
static NSInteger renameResponse;

int32_t tandem_rename_sheet(const uint8_t *bytes, uint64_t len, uint8_t *out, uint64_t capacity) {
    @autoreleasepool {
        if (!renameSheet) {
            if (!len || !pageControls.window || pageControls.window.attachedSheet) return 0;
            NSString *spec = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
            NSArray<NSString *> *parts = [spec componentsSeparatedByString:@"\t"];
#if !__has_feature(objc_arc)
            [spec release];
#endif
            if (parts.count < 6) return -1;
            renameSheet = [NSAlert new];
            renameSheet.alertStyle = NSAlertStyleInformational;
            renameSheet.messageText = parts[0];
            renameSheet.informativeText = parts[1];
            [renameSheet addButtonWithTitle:parts[2]];
            [renameSheet addButtonWithTitle:parts[3]].keyEquivalent = @"\033";
            renameInput = [NSTextField textFieldWithString:parts[4]];
            renameInput.usesSingleLineMode = YES;
            renameInput.cell.scrollable = YES;
            renameInput.accessibilityLabel = parts[0];
            NSTextField *zone = [NSTextField labelWithString:parts[5]];
            zone.textColor = NSColor.secondaryLabelColor;
            zone.lineBreakMode = NSLineBreakByTruncatingMiddle;
            zone.toolTip = parts[5];
            [zone.widthAnchor constraintLessThanOrEqualToConstant:160].active = YES;
            [renameInput.widthAnchor constraintEqualToConstant:220].active = YES;
            NSStackView *row = [NSStackView stackViewWithViews:@[renameInput, zone]];
            row.orientation = NSUserInterfaceLayoutOrientationHorizontal;
            row.alignment = NSLayoutAttributeFirstBaseline;
            row.spacing = 6;
            [row setFrameSize:row.fittingSize];
            renameSheet.accessoryView = row;
            renameSheet.window.initialFirstResponder = renameInput;
            [renameSheet beginSheetModalForWindow:pageControls.window completionHandler:^(NSModalResponse response) {
                renameResponse = response == NSAlertFirstButtonReturn ? 1 : -1;
                [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
            }];
            [renameInput selectText:nil];
            return 0;
        }
        if (!len && !renameResponse) [pageControls.window endSheet:renameSheet.window returnCode:NSModalResponseCancel];
        if (!renameResponse) return 0;
        NSData *data = [renameInput.stringValue dataUsingEncoding:NSUTF8StringEncoding];
        int32_t result = -1;
        if (renameResponse > 0 && len) {
            if (data.length <= capacity) [data getBytes:out length:data.length];
            result = data.length <= capacity ? (int32_t)data.length + 1 : 1;
        }
        renameResponse = 0;
        renameInput = nil;
#if !__has_feature(objc_arc)
        [renameSheet release];
#endif
        renameSheet = nil;
        return result;
    }
}

static NSImage *actionIcon(NSString *symbol) {
    static NSImage *pencil, *trash;
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        NSBundle *bundle = NSBundle.mainBundle;
        pencil = [[NSImage alloc] initWithContentsOfFile:[bundle pathForResource:@"pencil" ofType:@"svg" inDirectory:@"svg"]];
        trash = [[NSImage alloc] initWithContentsOfFile:[bundle pathForResource:@"trash-2" ofType:@"svg" inDirectory:@"svg"]];
        pencil.template = YES;
        trash.template = YES;
    });
    if ([symbol isEqual:@"pencil"]) return pencil;
    if ([symbol isEqual:@"trash"]) return trash;
    return nil;
}

@implementation TandemControl
#if !__has_feature(objc_arc)
- (void)dealloc {
    [_control release];
    [_spec release];
    [super dealloc];
}
#endif
- (BOOL)isFlipped { return YES; }
- (void)send:(id)sender {
    if (!self.seen || !self.control.enabled || (self.superview == pageControls && !NSIsEmptyRect(pageControls.panel))) return;
    NSString *text = [sender isKindOfClass:NSTextField.class] ? [sender stringValue] : @"";
    if ([sender isKindOfClass:NSPopUpButton.class]) text = @([(NSPopUpButton *)sender indexOfSelectedItem]).stringValue;
    if ([sender isKindOfClass:NSSegmentedControl.class]) text = @([sender selectedSegment]).stringValue;
    if ([sender isKindOfClass:TandemNavigation.class]) text = @([sender selectedRow]).stringValue;
    [actions addObject:@[@(self.key),text]];
    [NSApp postEvent:[NSEvent otherEventWithType:NSEventTypeApplicationDefined location:NSZeroPoint modifierFlags:0 timestamp:0 windowNumber:0 context:nil subtype:0 data1:0 data2:0] atStart:NO];
}
- (void)controlTextDidChange:(NSNotification *)note {
    if (![(NSTextView *)[self.control currentEditor] hasMarkedText]) [self send:note.object];
}
- (void)configure:(NSString *)spec {
    if ([self.spec isEqual:spec]) return;
    self.spec = spec;
    NSArray *parts = [spec componentsSeparatedByString:@"\n"];
    NSString *kind = parts[0], *symbol = parts[1], *label = parts[2];
    if ([kind isEqual:@"spinner"]) {
        NSProgressIndicator *spinner = [[NSProgressIndicator alloc] initWithFrame:self.bounds];
        spinner.style = NSProgressIndicatorStyleSpinning;
        spinner.controlSize = NSControlSizeSmall;
        spinner.indeterminate = YES;
        spinner.autoresizingMask = NSViewWidthSizable | NSViewHeightSizable;
        [self addSubview:spinner];
        [spinner startAnimation:nil];
#if !__has_feature(objc_arc)
        [spinner release];
#endif
        return;
    }
    BOOL toggle = [kind isEqual:@"switch"], check = [kind isEqual:@"check"];
    BOOL search = [kind isEqual:@"search"], secure = [kind isEqual:@"secure"];
    BOOL field = search || secure || [kind isEqual:@"field"];
    BOOL nav = [kind isEqual:@"navigation"], popup = [kind isEqual:@"popup"];
    if (!self.control) {
        if (nav) _control = [[TandemNavigation alloc] initWithFrame:NSZeroRect];
        else if (popup) {
            NSPopUpButton *btn = [NSPopUpButton new];
            btn.pullsDown = NO;
            btn.controlSize = NSControlSizeRegular;
            self.control = btn;
#if !__has_feature(objc_arc)
            [btn release];
#endif
        } else if ([kind isEqual:@"appearance"]) {
            self.control = [NSSegmentedControl segmentedControlWithLabels:@[@"System", @"Light", @"Dark"] trackingMode:NSSegmentSwitchTrackingSelectOne target:self action:@selector(send:)];
            styleToolbar(self.control);
        } else if (toggle) _control = [NSSwitch new];
        else if (check) self.control = [NSButton checkboxWithTitle:label target:self action:@selector(send:)];
        else if (field) {
            NSTextField *input = secure ? [NSSecureTextField new] : search ? [TandemSearchField new] : [NSTextField textFieldWithString:@""];
            input.delegate = self;
            input.bezelStyle = NSTextFieldRoundedBezel;
            input.usesSingleLineMode = YES;
            input.controlSize = NSControlSizeLarge;
            if (@available(macOS 26.1, *)) {
                if (!search) input.controlSize = NSControlSizeExtraLarge;
                [input setValue:@(NSControlBorderShapeCapsule) forKey:@"borderShape"];
            }
            input.font = [NSFont systemFontOfSize:14];
            input.focusRingType = NSFocusRingTypeExterior;
            self.control = input;
#if !__has_feature(objc_arc)
            if (secure || search) [input release];
#endif
        } else self.control = [NSButton buttonWithTitle:@"" target:self action:@selector(send:)];
        if (!field && !nav) { self.control.target = self; self.control.action = @selector(send:); }
        [self addSubview:self.control];
    }
    if (nav) {
        TandemNavigation *list = (id)self.control;
        list.target = self;
        NSArray<NSString *> *items = [label componentsSeparatedByString:@"\t"];
        NSString *badge = items.count > 0 ? items[0] : @"";
        NSString *a11y = items.count >= 7 ? items[1] : nil;
        NSArray<NSString *> *titles = items.count >= 7 ? @[items[2], items[3], items[4], items[5], @"", items[6]] : nil;
        [list syncRow:symbol.integerValue badge:badge label:a11y titles:titles];
        return;
    }
    if (popup) {
        NSPopUpButton *btn = (id)self.control;
        NSArray<NSString *> *items = [label componentsSeparatedByString:@"\t"];
        self.control.accessibilityLabel = items.count > 0 ? items[0] : @"";
        [btn removeAllItems];
        for (NSUInteger i = 1; i < items.count; i++) [btn addItemWithTitle:items[i]];
        NSInteger idx = symbol.integerValue;
        if (idx >= 0 && idx < btn.numberOfItems) [btn selectItemAtIndex:idx];
        return;
    }
    if ([kind isEqual:@"appearance"]) {
        NSSegmentedControl *seg = (id)self.control;
        NSArray<NSString *> *items = [label componentsSeparatedByString:@"\t"];
        if (items.count >= 4) {
            self.control.accessibilityLabel = items[0];
            for (NSInteger i = 0; i < 3; i++) [seg setLabel:items[i + 1] forSegment:i];
        } else {
            self.control.accessibilityLabel = label;
        }
        [seg setSelectedSegment:symbol.integerValue];
        return;
    }
    self.control.accessibilityLabel = label;
    if (field) {
        NSTextField *input = (id)self.control;
        input.placeholderString = label;
        input.textColor = [symbol isEqual:@"invalid"] ? NSColor.systemRedColor : NSColor.labelColor;
    } else if (toggle || check) {
        NSInteger state = symbol.boolValue ? NSControlStateValueOn : NSControlStateValueOff;
        if (toggle) { NSSwitch *sw = (id)self.control; sw.controlSize = NSControlSizeSmall; if (sw.state != state) sw.state = state; }
        else { NSButton *cb = (id)self.control; cb.title = label; cb.state = state; }
    } else {
        NSButton *button = (id)self.control;
        BOOL icon = [kind isEqual:@"icon"];
        NSImage *lucide = icon ? actionIcon(symbol) : nil;
        NSImage *image = lucide ?: (symbol.length ? [NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil] : nil);
        button.title = icon ? @"" : label;
        button.image = image;
        button.imagePosition = icon ? NSImageOnly : button.image ? NSImageLeading : NSNoImage;
        BOOL edit = icon && [symbol isEqual:@"pencil"];
        button.bordered = edit || (!icon && ![kind isEqual:@"link"]);
        button.showsBorderOnlyWhileMouseInside = edit;
        if (icon) {
            if (edit) button.bezelStyle = NSBezelStyleAccessoryBarAction;
            button.symbolConfiguration = lucide ? nil : [NSImageSymbolConfiguration configurationWithPointSize:[symbol isEqual:@"xmark"] ? 12 : 15 weight:NSFontWeightRegular];
            button.contentTintColor = NSColor.secondaryLabelColor;
        } else if (@available(macOS 26, *)) {
            button.bezelStyle = NSBezelStyleGlass;
            button.borderShape = NSControlBorderShapeCapsule;
        } else button.bezelStyle = NSBezelStylePush;
        button.bezelColor = [kind isEqual:@"primary"] ? NSColor.controlAccentColor : [kind isEqual:@"danger"] ? NSColor.systemRedColor : nil;
        button.toolTip = icon ? label : nil;
    }
}
@end

void tandem_widgets_begin(float x, float y, float w, float h, float radius) {
    NSRect panel = w > 0 && h > 0 ? NSMakeRect(x, NSHeight(pageControls.bounds)-y-h, w, h) : NSZeroRect;
    [pageControls coverPanel:panel radius:radius];
    if (!widgets) { widgets = [NSMutableDictionary new]; actions = [NSMutableArray new]; }
    for (TandemControl *w in widgets.allValues) w.seen = NO;
}

void tandem_widget(uint64_t key, const uint8_t *bytes, uint64_t len, const uint8_t *valueBytes, uint64_t valueLen,
                   int32_t flags, float x, float y, float width, float height, float cx, float cy, float cw, float ch) {
    NSView *root = (flags & 2) ? pageControls.superview : pageControls;
    NSRect rect = NSMakeRect(x,y,width,height);
    NSRect clip = cw > 0 && ch > 0 ? NSIntersectionRect(rect, NSMakeRect(cx,cy,cw,ch)) : rect;
    if (!root || NSIsEmptyRect(clip)) return;
    TandemControl *w = widgets[@(key)];
    if (!w) {
        w = [TandemControl new];
        w.key = key;
        w.wantsLayer = YES;
        widgets[@(key)] = w;
        [root addSubview:w];
#if !__has_feature(objc_arc)
        [w release];
#endif
    }
    w.seen = YES;
    w.clipsToBounds = !NSEqualRects(rect, clip);
    w.frame = NSMakeRect(clip.origin.x, root.isFlipped ? clip.origin.y : NSHeight(root.bounds)-NSMaxY(clip),clip.size.width,clip.size.height);
    NSString *spec = [[NSString alloc] initWithBytes:bytes length:len encoding:NSUTF8StringEncoding];
    [w configure:spec];
#if !__has_feature(objc_arc)
    [spec release];
#endif
    NSControl *c = w.control;
    if (!c) return;
    c.enabled = flags & 1;
    if ([c isKindOfClass:NSTextField.class]) {
        NSString *text = [[NSString alloc] initWithBytes:valueBytes length:valueLen encoding:NSUTF8StringEncoding];
        if (![(NSTextView *)c.currentEditor hasMarkedText] && ![c.stringValue isEqual:text]) c.stringValue = text;
#if !__has_feature(objc_arc)
        [text release];
#endif
    } else if ([c isKindOfClass:NSButton.class] && ![c isKindOfClass:NSPopUpButton.class]) {
        c.controlSize = height >= 34 ? NSControlSizeLarge : height < 28 ? NSControlSizeSmall : NSControlSizeRegular;
    }
    CGFloat h = MIN(height, c.intrinsicContentSize.height);
    if (h <= 0 || [c isKindOfClass:TandemNavigation.class] || [w.spec hasPrefix:@"icon\n"]) h = height;
    NSRect frame = NSMakeRect(x-NSMinX(clip), y-NSMinY(clip)+round((height-h)/2), width,h);
    if ([c isKindOfClass:TandemSearchField.class]) {
        TandemSearchField *search = (id)c;
        BOOL resized = !NSEqualRects(search.searchSlot, frame);
        search.searchSlot = frame;
        if (resized || !search.currentEditor) [search layoutFocused:search.currentEditor != nil animated:NO];
    } else c.frame = frame;
    if ([c isKindOfClass:TandemNavigation.class]) [(TandemNavigation *)c fitViewport:NSMakeSize(width,height)];
}

void tandem_widgets_end(void) {
    for (NSNumber *key in widgets.allKeys) {
        TandemControl *w = widgets[key];
        if (!w.seen) { [w removeFromSuperview]; [widgets removeObjectForKey:key]; }
    }
}

uint64_t tandem_widget_event(void) { return [actions.firstObject.firstObject unsignedLongLongValue]; }
uint64_t tandem_widget_text(uint8_t *out, uint64_t capacity) {
    NSString *text = actions.firstObject.lastObject;
    uint64_t length = [text lengthOfBytesUsingEncoding:NSUTF8StringEncoding];
    if (capacity >= length && length) memcpy(out, text.UTF8String, length);
    if (actions.count) [actions removeObjectAtIndex:0];
    return length;
}
