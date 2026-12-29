#import "../desktop/web.m"

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc != 2) return 2;
        [NSApplication sharedApplication];
        [NSApp finishLaunching];
        WKWebView *direct = nil;
        if (getenv("TANDEM_SYSTEM_TEST") && !strcmp(getenv("TANDEM_SYSTEM_TEST"), "1")) {
            WKWebViewConfiguration *config = [WKWebViewConfiguration new];
            config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
            direct = [[WKWebView alloc] initWithFrame:NSMakeRect(0, 0, 800, 600) configuration:config];
            [direct loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@(argv[1])]]];
        } else {
            tandem_open_web((const uint8_t *)argv[1], strlen(argv[1]));
        }
        NSDate *deadline = [NSDate dateWithTimeIntervalSinceNow:15];
        while (deadline.timeIntervalSinceNow > 0) {
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.05]];
            if ([direct.title isEqual:@"Tandem HTTP fixture"]) return 0;
            for (NSWindow *window in NSApp.windows) {
                WKWebView *web = (WKWebView *)window.contentView;
                if ([web isKindOfClass:WKWebView.class] && [web.title isEqual:@"Tandem HTTP fixture"]) return 0;
            }
        }
        return 1;
    }
}
