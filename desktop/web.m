#import <AppKit/AppKit.h>
#import <Network/Network.h>
#import <WebKit/WebKit.h>

// Keep the proxy and site data private to this window. Never change system proxies.
void tandem_open_web(const uint8_t *bytes, uint64_t length) {
    @autoreleasepool {
        NSString *address = [[NSString alloc] initWithBytes:bytes length:length encoding:NSUTF8StringEncoding];
        NSURL *url = [NSURL URLWithString:address];
        if (!url.host.length || ![@[@"http", @"https"] containsObject:url.scheme] || url.user || url.password) return;
        const char *port = getenv("TANDEM_SOCKS_PORT");
        nw_endpoint_t endpoint = nw_endpoint_create_host("127.0.0.1", port ?: "17890");
        nw_proxy_config_t proxy = nw_proxy_config_create_socksv5(endpoint);
        WKWebViewConfiguration *config = [[WKWebViewConfiguration alloc] init];
        config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
        config.websiteDataStore.proxyConfigurations = @[proxy];
        NSRect frame = NSMakeRect(0, 0, 1040, 720);
        NSWindow *window = [[NSWindow alloc] initWithContentRect:frame
            styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable
            backing:NSBackingStoreBuffered defer:NO];
        WKWebView *web = [[WKWebView alloc] initWithFrame:frame configuration:config];
        window.contentView = web;
        window.title = address;
        [window center];
        [window makeKeyAndOrderFront:nil];
        [web loadRequest:[NSURLRequest requestWithURL:url]];
#if !__has_feature(objc_arc)
        [web release];
        [config release];
        [address release];
        nw_release(proxy);
        nw_release(endpoint);
#endif
    }
}
