#import "../desktop/controls.m"

static NSWindow *window;
void *blood_mac_nswindow(uint64_t host) { return (__bridge void *)window; }

static id control(NSView *view, Class type) {
    if (view.hidden) return nil;
    if ([view isKindOfClass:type]) return view;
    for (NSView *child in view.subviews) {
        id found = control(child, type);
        if (found) return found;
    }
    return nil;
}

static void settle(void) {
    [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.25]];
}

static NSEvent *navMouse(NSTableView *nav, NSEventType type, NSInteger row) {
    NSRect rect = [nav rectOfRow:row];
    NSPoint point = [nav convertPoint:NSMakePoint(68,NSMidY(rect)) toView:nil];
    return [NSEvent mouseEventWithType:type location:point modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1];
}

int main(void) {
    @autoreleasepool {
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,740,580)
            styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
        assert(tandem_controls_open(1));
        const char *locale_spec = "Actualiser\tTout\tLAN\tIPv6\tUDP\tRelais\tÉchec";
        tandem_controls_locale((const uint8_t *)locale_spec, strlen(locale_spec));
        tandem_controls_sync(1,10,580,10,124,44);
        settle();
        NSButton *refresh = control(pane, NSButton.class);
        assert(refresh && refresh.enabled && [refresh.title isEqual:@"Actualiser"]);
        [refresh performClick:nil];
        settle();
        assert(tandem_controls_event() == 1);
        tandem_controls_sync(2,2,220,72,504,44);
        settle();
        NSSegmentedControl *routes = control(pane, NSSegmentedControl.class);
        assert(routes && routes.segmentCount == 6 && routes.selectedSegment == 2);
        assert([[routes labelForSegment:0] isEqual:@"Tout"] && [[routes labelForSegment:4] isEqual:@"Relais"] && [[routes labelForSegment:5] isEqual:@"Échec"]);
        assert(routes.segmentDistribution == NSSegmentDistributionFillEqually && routes.controlSize == NSControlSizeLarge);
        if ([routes respondsToSelector:@selector(setRole:)]) assert([[routes valueForKey:@"role"] integerValue] == 1);
        assert(NSContainsRect(pane.bounds, [routes convertRect:routes.bounds toView:pane]));
        routes.selectedSegment = 3;
        [routes sendAction:routes.action to:routes.target];
        settle();
        assert(tandem_controls_event() == 13);
        tandem_controls_sync(0,0,0,0,0,0);
        assert(pane.hidden);
        const char *renameSpec = "Rename\tSync across devices\tApply\tCancel\tStudio\t.tandem";
        uint8_t result[256];
        assert(tandem_rename_sheet((const uint8_t *)renameSpec, strlen(renameSpec), result, sizeof result) == 0);
        settle();
        assert([renameInput.stringValue isEqual:@"Studio"]);
        NSTextField *suffix = ((NSStackView *)renameSheet.accessoryView).arrangedSubviews.lastObject;
        for (NSString *value in @[@"", @"a", [@"x" stringByPaddingToLength:63 withString:@"x" startingAtIndex:0]]) {
            renameInput.stringValue = value;
            [renameSheet.window.contentView layoutSubtreeIfNeeded];
            assert(NSWidth(renameInput.frame) >= 210 && NSMaxX(renameInput.frame) <= NSMinX(suffix.frame));
            assert(!suffix.editable && [suffix.stringValue isEqual:@".tandem"]);
        }
        [renameSheet.buttons.lastObject performClick:nil];
        settle();
        assert(tandem_rename_sheet((const uint8_t *)renameSpec, strlen(renameSpec), result, sizeof result) == -1);
        tandem_widgets_begin(0,0,0,0,0);
        const char *pencil = "icon\npencil\nRename";
        tandem_widget(39, (const uint8_t *)pencil, strlen(pencil), NULL, 0, 1, 320,100,24,24, 0,0,0,0);
        tandem_widgets_end();
        NSButton *edit = (id)widgets[@39].control;
        assert(edit.image && edit.bordered && edit.showsBorderOnlyWhileMouseInside);
        assert(edit.image == actionIcon(@"pencil") && edit.image.isTemplate);
        assert(actionIcon(@"trash").isTemplate);
        tandem_widgets_begin(0,0,0,0,0);
        const char *spec = "appearance\n1\nApparence\tSystème\tClair\tSombre";
        tandem_widget(40, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 460,100,256,36, 0,0,0,0);
        spec = "switch\n1\n菜单栏速率";
        tandem_widget(41, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 656,154,44,26, 0,0,0,0);
        spec = "popup\n2\nLanguage\tFollow System (English)\tEnglish\t简体中文\t日本語\t한국어\tFrançais";
        tandem_widget(46, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 460,52,240,32, 0,0,0,0);
        tandem_widgets_end();
        NSSegmentedControl *modes = (id)widgets[@40].control;
        NSSwitch *menu = (id)widgets[@41].control;
        NSPopUpButton *lang = (id)widgets[@46].control;
        assert(modes && modes.segmentCount == 3 && modes.selectedSegment == 1);
        assert([modes.accessibilityLabel isEqual:@"Apparence"] && [[modes labelForSegment:0] isEqual:@"Système"] && [[modes labelForSegment:2] isEqual:@"Sombre"]);
        assert(menu && menu.state == NSControlStateValueOn);
        assert([lang isKindOfClass:NSPopUpButton.class] && lang.numberOfItems == 6 && lang.indexOfSelectedItem == 2);
        assert([lang.accessibilityLabel isEqual:@"Language"] && [[lang itemTitleAtIndex:5] isEqual:@"Français"]);
        assert(!NSIntersectsRect(menu.superview.frame, modes.superview.frame));
        assert(!NSIntersectsRect(lang.superview.frame, modes.superview.frame));
        uint8_t text[64];
        [menu performClick:nil];
        settle();
        assert(tandem_widget_event() == 41 && tandem_widget_text(text,sizeof text) == 0);
        modes.selectedSegment = 2;
        [modes sendAction:modes.action to:modes.target];
        settle();
        assert(tandem_widget_event() == 40 && tandem_widget_text(text,sizeof text) == 1 && text[0] == '2');
        [lang selectItemAtIndex:5];
        [lang sendAction:lang.action to:lang.target];
        settle();
        assert(tandem_widget_event() == 46 && tandem_widget_text(text,sizeof text) == 1 && text[0] == '5');
        tandem_widgets_begin(0,0,0,0,0);
        spec = "primary\nplus\n分配域名";
        tandem_widget(42, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 220,80,120,36, 220,90,120,90);
        tandem_widgets_end();
        NSButton *add = (id)widgets[@42].control;
        assert([add isKindOfClass:NSButton.class] && [add.title isEqual:@"分配域名"]);
        assert(NSHeight(widgets[@42].bounds) == 26);
        if (@available(macOS 26, *)) assert(add.bezelStyle == NSBezelStyleGlass && add.borderShape == NSControlBorderShapeCapsule);
        [add performClick:nil];
        assert(tandem_widget_event() == 42);
        assert(tandem_widget_text(text, sizeof text) == 0);
        NSRect original = add.superview.frame;
        tandem_widgets_begin(280,60,320,180,22);
        tandem_widget(42, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 220,80,120,36, 220,90,120,90);
        tandem_widget(50, (const uint8_t *)spec, strlen(spec), NULL, 0, 3, 310,120,120,36, 0,0,0,0);
        tandem_widgets_end();
        assert(widgets[@42].control == add && add.enabled && NSEqualRects(original, add.superview.frame));
        assert(pageControls.layer.mask && ![pageControls hitTest:NSMakePoint(230,480)]);
        CGPathRef mask = ((CAShapeLayer *)pageControls.layer.mask).path;
        assert(CGPathContainsPoint(mask, NULL, NSMakePoint(230,480), YES));
        assert(!CGPathContainsPoint(mask, NULL, NSMakePoint(310,480), YES));
        assert(widgets[@50].superview == window.contentView);
        [add performClick:nil];
        assert(!tandem_widget_event());
        [(NSButton *)widgets[@50].control performClick:nil];
        assert(tandem_widget_event() == 50 && tandem_widget_text(text,sizeof text) == 0);
        tandem_widgets_begin(0,0,0,0,0);
        assert(!pageControls.layer.mask && pageControls.alphaValue == 1);
        tandem_widget(42, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 220,80,120,36, 220,90,120,90);
        tandem_widgets_end();
        [add performClick:nil];
        assert(tandem_widget_event() == 42 && tandem_widget_text(text,sizeof text) == 0);
        tandem_widgets_begin(0,0,0,0,0);
        spec = "icon\ntrash\n移除设备";
        tandem_widget(45, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 220,80,32,32, 0,0,0,0);
        tandem_widgets_end();
        NSButton *remove = (id)widgets[@45].control;
        assert(remove.image && !remove.bordered && remove.imagePosition == NSImageOnly);
        assert(NSHeight(remove.frame) == 32 && [remove.toolTip isEqual:@"移除设备"]);
        tandem_widgets_begin(0,0,0,0,0);
        spec = "search\n\n搜索";
        tandem_widget(43, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 220,80,140,36, 0,0,0,0);
        tandem_widgets_end();
        assert(!widgets[@42]);
        NSSearchField *search = (id)widgets[@43].control;
        assert([search isKindOfClass:NSSearchField.class]);
        search.stringValue = @"预览";
        [NSNotificationCenter.defaultCenter postNotificationName:NSControlTextDidChangeNotification object:search];
        assert(tandem_widget_event() == 43);
        assert(tandem_widget_text(text, sizeof text) == strlen("预览") && !memcmp(text,"预览",strlen("预览")));
        tandem_widgets_begin(0,0,0,0,0);
        spec = "navigation\n2\n3\tNavigation\tAppareils\tDomaines\tTrafic\tIdentité\tRéglages";
        tandem_widget(44, (const uint8_t *)spec, strlen(spec), NULL, 0, 1, 14,90,180,470, 0,0,0,0);
        tandem_widgets_end();
        TandemNavigation *nav = (id)widgets[@44].control;
        assert(nav.selectedRow == 2 && !nav.allowsMultipleSelection && !tandem_widget_event());
        assert([nav.accessibilityLabel isEqual:@"Navigation"] && [nav.titles[0] isEqual:@"Appareils"] && [nav.titles[5] isEqual:@"Réglages"]);
        assert(![nav tableView:nav shouldSelectRow:4]);
        assert(NSMaxY([nav rectOfRow:5]) == 470);
        if (@available(macOS 26, *)) {
            assert([nav.indicator isKindOfClass:NSGlassEffectView.class]);
            NSRect resting = nav.indicator.frame;
            [nav mouseDown:navMouse(nav,NSEventTypeLeftMouseDown,2)];
            NSRect pressed = NSInsetRect(resting,-1,-1);
            assert(NSEqualRects(nav.indicator.frame,pressed));
            assert(nav.superview.subviews.lastObject == nav.indicator);
            assert(nav.indicator.alphaValue == 0.5);
            assert([(NSGlassEffectView *)nav.indicator style] == NSGlassEffectViewStyleClear);
            NSPoint jitter = navMouse(nav,NSEventTypeLeftMouseDragged,2).locationInWindow;
            jitter.y += 2;
            [nav mouseDragged:[NSEvent mouseEventWithType:NSEventTypeLeftMouseDragged location:jitter modifierFlags:0 timestamp:0 windowNumber:window.windowNumber context:nil eventNumber:0 clickCount:1 pressure:1]];
            assert(!nav.draggingSelection && NSEqualRects(nav.indicator.frame,pressed));
            [nav cancelOperation:nil];
            settle();
            assert(nav.indicator.alphaValue == 1 && NSEqualRects(nav.indicator.frame,resting));
            [nav mouseDown:navMouse(nav,NSEventTypeLeftMouseDown,2)];
            [nav mouseDragged:navMouse(nav,NSEventTypeLeftMouseDragged,1)];
            assert(nav.indicator.alphaValue > 0.5 && nav.indicator.alphaValue < 0.7);
            assert(nav.superview.subviews.lastObject == nav.indicator);
            assert([(NSGlassEffectView *)nav.indicator style] == NSGlassEffectViewStyleClear);
            assert(![nav.indicator hitTest:NSMakePoint(68,NSMidY(nav.indicator.frame))]);
            assert(NSMidY(nav.indicator.frame) == NSMidY([nav rectOfRow:1]));
            assert(nav.selectedRow == 2 && !tandem_widget_event());
            [nav mouseUp:navMouse(nav,NSEventTypeLeftMouseUp,1)];
            assert(nav.indicator.alphaValue == 1);
            assert(nav.superview.subviews.firstObject == nav.indicator);
            settle();
            assert(nav.superview.subviews.firstObject == nav.indicator);
            assert([(NSGlassEffectView *)nav.indicator style] == NSGlassEffectViewStyleRegular);
            assert(nav.selectedRow == 1 && tandem_widget_event() == 44 && tandem_widget_text(text,sizeof text) == 1 && text[0] == '1');
            [nav mouseDown:navMouse(nav,NSEventTypeLeftMouseDown,1)];
            [nav mouseUp:navMouse(nav,NSEventTypeLeftMouseUp,4)];
            settle();
            assert(nav.selectedRow == 1 && !tandem_widget_event());
            assert(NSEqualRects(nav.indicator.frame,NSInsetRect([nav rectOfRow:1],0,3)));
            [nav mouseDown:navMouse(nav,NSEventTypeLeftMouseDown,2)];
            [nav mouseUp:navMouse(nav,NSEventTypeLeftMouseUp,2)];
            assert(nav.superview.subviews.firstObject == nav.indicator);
            assert(nav.selectedRow == 2 && tandem_widget_event() == 44 && tandem_widget_text(text,sizeof text) == 1 && text[0] == '2');
        }
        [nav selectRowIndexes:[NSIndexSet indexSetWithIndex:5] byExtendingSelection:NO];
        assert(nav.numberOfSelectedRows == 1 && nav.selectedRow == 5);
        assert(tandem_widget_event() == 44 && tandem_widget_text(text,sizeof text) == 1 && text[0] == '5');
        [nav fitViewport:NSMakeSize(180,600)];
        assert(NSMaxY([nav rectOfRow:5]) == 600);
        puts("Vein AppKit controls passed");
    }
}
