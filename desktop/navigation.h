#import <AppKit/AppKit.h>

static const CGFloat navHeight = 44;

API_AVAILABLE(macos(26.0))
@interface TandemSelectionGlass : NSGlassEffectView
@end

@implementation TandemSelectionGlass
- (NSView *)hitTest:(NSPoint)point { return nil; }
@end

@interface TandemNavigationRow : NSTableRowView
@property(nonatomic) BOOL hovered;
@end

@implementation TandemNavigationRow
- (void)updateTrackingAreas {
    [super updateTrackingAreas];
    for (NSTrackingArea *area in self.trackingAreas) if (area.owner == self && area.userInfo[@"nav"]) [self removeTrackingArea:area];
    if (NSHeight(self.bounds) != navHeight) return;
    NSTrackingArea *area = [[NSTrackingArea alloc] initWithRect:NSZeroRect options:NSTrackingMouseEnteredAndExited | NSTrackingActiveInKeyWindow | NSTrackingInVisibleRect owner:self userInfo:@{@"nav":@YES}];
    [self addTrackingArea:area];
#if !__has_feature(objc_arc)
    [area release];
#endif
}
- (void)mouseEntered:(NSEvent *)event { self.hovered = YES; self.needsDisplay = YES; }
- (void)mouseExited:(NSEvent *)event { self.hovered = NO; self.needsDisplay = YES; }
- (void)drawBackgroundInRect:(NSRect)dirtyRect {
    if (!self.hovered || self.selected) return;
    [[NSColor.labelColor colorWithAlphaComponent:0.035] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,0,3) xRadius:19 yRadius:19] fill];
}
- (NSBackgroundStyle)interiorBackgroundStyle { return NSBackgroundStyleNormal; }
- (void)drawSelectionInRect:(NSRect)dirtyRect {
    if (@available(macOS 26, *)) return;
    [[NSColor.labelColor colorWithAlphaComponent:0.10] setFill];
    [[NSBezierPath bezierPathWithRoundedRect:NSInsetRect(self.bounds,0,3) xRadius:19 yRadius:19] fill];
}
@end

// A single selection model includes Settings below a flexible, non-selectable spacer.
@interface TandemNavigation : NSTableView <NSTableViewDelegate, NSTableViewDataSource>
@property(nonatomic,copy) NSString *badge;
@property(nonatomic,copy) NSArray<NSString *> *titles;
@property(nonatomic) BOOL syncing;
@property(nonatomic) NSSize viewport;
@property(nonatomic,strong) NSView *indicator;
@property(nonatomic) CGFloat pressY;
@property(nonatomic) BOOL draggingSelection;
@property(nonatomic) BOOL trackingSelection;
@property(nonatomic) CGFloat grabOffset;
@end

@implementation TandemNavigation
- (instancetype)initWithFrame:(NSRect)frame {
    if ((self = [super initWithFrame:frame])) {
        self.syncing = YES;
        self.headerView = nil;
        self.style = NSTableViewStylePlain;
        self.backgroundColor = NSColor.clearColor;
        self.intercellSpacing = NSZeroSize;
        self.allowsMultipleSelection = NO;
        self.allowsEmptySelection = NO;
        self.focusRingType = NSFocusRingTypeNone;
        self.accessibilityLabel = @"Navigation";
        self.titles = @[@"Devices", @"Domains", @"Traffic", @"Identity", @"", @"Settings"];
        NSTableColumn *column = [[NSTableColumn alloc] initWithIdentifier:@"page"];
        [self addTableColumn:column];
#if !__has_feature(objc_arc)
        [column release];
#endif
        self.delegate = self;
        self.dataSource = self;
    }
    return self;
}
- (NSInteger)numberOfRowsInTableView:(NSTableView *)table { return 6; }
- (BOOL)tableView:(NSTableView *)table shouldSelectRow:(NSInteger)row { return row != 4; }
- (CGFloat)tableView:(NSTableView *)table heightOfRow:(NSInteger)row {
    return row == 4 ? MAX(1,self.viewport.height-5*navHeight) : navHeight;
}
- (void)setGlassPressed:(BOOL)pressed {
    if (@available(macOS 26, *)) {
        NSGlassEffectView *glass = (id)self.indicator;
        // Blend the native lens with the sharp labels underneath it.
        glass.alphaValue = pressed ? (self.draggingSelection ? 0.65 : 0.5) : 1.0;
        if ((self.superview.subviews.lastObject == glass) == pressed) return;
        glass.style = pressed ? NSGlassEffectViewStyleClear : NSGlassEffectViewStyleRegular;
        [self.superview addSubview:glass positioned:pressed ? NSWindowAbove : NSWindowBelow relativeTo:self];
    }
}
- (void)placeIndicator:(BOOL)animated {
    if (!self.indicator || self.trackingSelection || self.selectedRow < 0) return;
    self.draggingSelection = NO;
    [self setGlassPressed:NO];
    NSRect frame = NSInsetRect([self rectOfRow:self.selectedRow], 0, 3);
    if (animated && NSEqualRects(frame,self.indicator.frame)) return;
    if (!animated || !(self.window.occlusionState & NSWindowOcclusionStateVisible) || NSWorkspace.sharedWorkspace.accessibilityDisplayShouldReduceMotion) {
        self.indicator.frame = frame;
        return;
    }
    [NSAnimationContext runAnimationGroup:^(NSAnimationContext *context) {
        context.duration = 0.19;
        self.indicator.animator.frame = frame;
    } completionHandler:nil];
}
- (void)mouseDown:(NSEvent *)event {
    if (!self.indicator) { [super mouseDown:event]; return; }
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
    NSInteger row = [self rowAtPoint:point];
    if (!self.enabled || row < 0 || row == 4) return;
    [self.window makeFirstResponder:self];
    self.trackingSelection = YES;
    self.pressY = point.y;
    self.grabOffset = point.y - NSMidY([self rectOfRow:row]);
    if (row == self.selectedRow) {
        [self setGlassPressed:YES];
        self.indicator.frame = NSInsetRect([self rectOfRow:row], -1, 2);
    }
}
- (void)mouseDragged:(NSEvent *)event {
    if (!self.trackingSelection) return;
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
    if (!self.draggingSelection) {
        if (fabs(point.y - self.pressY) < 4) return;
        self.draggingSelection = YES;
        [self setGlassPressed:YES];
    }
    CGFloat center = MAX(22,MIN(self.viewport.height-22,point.y-self.grabOffset));
    self.indicator.frame = NSMakeRect(-1,center-20,self.viewport.width+2,40);
}
- (void)mouseUp:(NSEvent *)event {
    if (!self.indicator) { [super mouseUp:event]; return; }
    if (!self.trackingSelection) return;
    self.trackingSelection = NO;
    NSPoint point = [self convertPoint:event.locationInWindow fromView:nil];
    NSInteger row = [self rowAtPoint:point];
    if (NSPointInRect(point,self.bounds) && row >= 0 && row != 4 && row != self.selectedRow) {
        [self selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
    }
    [self placeIndicator:YES];
}
- (void)cancelOperation:(id)sender {
    self.trackingSelection = NO;
    [self placeIndicator:YES];
}
- (void)fitViewport:(NSSize)size {
    if (NSEqualSizes(self.viewport,size)) return;
    self.viewport = size;
    self.tableColumns.firstObject.width = size.width;
    self.syncing = YES;
    NSInteger row = self.selectedRow;
    [self reloadData];
    if (row >= 0) [self selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
    self.syncing = NO;
    // The resting selection stays behind the labels at full opacity.
    if (@available(macOS 26, *)) {
        if (!self.indicator) {
            NSGlassEffectView *glass = [TandemSelectionGlass new];
            glass.cornerRadius = 21;
            glass.style = NSGlassEffectViewStyleRegular;
            if (@available(macOS 27, *)) [glass setValue:@YES forKey:@"effectIsInteractive"];
            [self.superview addSubview:glass positioned:NSWindowBelow relativeTo:self];
            self.indicator = glass;
#if !__has_feature(objc_arc)
            [glass release];
#endif
        }
        [self placeIndicator:NO];
    }
}
- (NSTableRowView *)tableView:(NSTableView *)table rowViewForRow:(NSInteger)row {
    TandemNavigationRow *view = [TandemNavigationRow new];
#if !__has_feature(objc_arc)
    [view autorelease];
#endif
    return view;
}
- (NSView *)tableView:(NSTableView *)table viewForTableColumn:(NSTableColumn *)column row:(NSInteger)row {
    if (row == 4) return nil;
    NSArray<NSString *> *defaults = @[@"Devices", @"Domains", @"Traffic", @"Identity", @"", @"Settings"];
    NSString *name = (self.titles.count == 6 && row < 6) ? self.titles[row] : defaults[row];
    NSString *symbol = @[@"laptopcomputer",@"globe",@"waveform.path.ecg",@"key.horizontal",@"",@"gearshape"][row];
    NSTableCellView *cell = [[NSTableCellView alloc] initWithFrame:NSMakeRect(0,0,column.width,navHeight)];
#if !__has_feature(objc_arc)
    [cell autorelease];
#endif
    NSImageView *glyph = [NSImageView imageViewWithImage:[NSImage imageWithSystemSymbolName:symbol accessibilityDescription:nil]];
    glyph.symbolConfiguration = [NSImageSymbolConfiguration configurationWithPointSize:15 weight:NSFontWeightRegular];
    glyph.contentTintColor = NSColor.labelColor;
    glyph.frame = NSMakeRect(12,12,20,20);
    [cell addSubview:glyph];
    NSTextField *title = [NSTextField labelWithString:name];
    title.font = [NSFont systemFontOfSize:14 weight:self.selectedRow == row ? NSFontWeightSemibold : NSFontWeightRegular];
    CGFloat titleW = MAX(40, column.width - (row == 0 ? 92 : 52));
    title.frame = NSMakeRect(40, 13, titleW, 18);
    title.lineBreakMode = NSLineBreakByTruncatingTail;
    [cell addSubview:title];
    cell.textField = title;
    if (row == 0) {
        NSTextField *count = [NSTextField labelWithString:self.badge ?: @""];
        count.frame = NSMakeRect(column.width-50,14,36,16);
        count.autoresizingMask = NSViewMinXMargin;
        count.font = [NSFont systemFontOfSize:12];
        count.textColor = NSColor.secondaryLabelColor;
        count.alignment = NSTextAlignmentRight;
        [cell addSubview:count];
    }
    return cell;
}
- (void)tableViewSelectionDidChange:(NSNotification *)note {
    if (!self.syncing) [self placeIndicator:YES];
    if (!self.syncing && self.selectedRow >= 0) [self sendAction:@selector(send:) to:self.target];
}
- (void)syncRow:(NSInteger)row badge:(NSString *)badge label:(NSString *)a11y titles:(NSArray<NSString *> *)titles {
    self.syncing = YES;
    self.badge = badge;
    if (a11y.length) self.accessibilityLabel = a11y;
    if (titles.count == 6) self.titles = titles;
    [self selectRowIndexes:[NSIndexSet indexSetWithIndex:row] byExtendingSelection:NO];
    [self reloadDataForRowIndexes:[NSIndexSet indexSetWithIndexesInRange:NSMakeRange(0,6)] columnIndexes:[NSIndexSet indexSetWithIndex:0]];
    self.syncing = NO;
    [self placeIndicator:YES];
}
- (void)syncRow:(NSInteger)row badge:(NSString *)badge {
    [self syncRow:row badge:badge label:nil titles:nil];
}
#if !__has_feature(objc_arc)
- (void)dealloc { [_indicator release]; [_badge release]; [_titles release]; [super dealloc]; }
#endif
@end
