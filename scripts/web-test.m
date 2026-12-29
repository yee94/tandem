#import "../desktop/web.m"

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        tandem_open_web((const uint8_t *)argv[1], strlen(argv[1]));
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:15];
        while (deadline.timeIntervalSinceNow > 0) {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
            for (NSWindow *window in NSApp.windows) {
                WKWebView *web = (WKWebView *)window.contentView;
                if ([web isKindOfClass:WKWebView.class] && [web.title isEqual:@"Tandem HTTP fixture"]) return 0;
            }
        }
        return 1;
    }
}
