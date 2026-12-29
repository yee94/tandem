#import <AppKit/AppKit.h>
#import <ApplicationServices/ApplicationServices.h>

static inline void tandem_rd_check_permissions(uint8_t *out_screen, uint8_t *out_accessibility) {
    @autoreleasepool {
        if (out_screen) {
            *out_screen = CGPreflightScreenCaptureAccess() ? 1 : 0;
        }
        if (out_accessibility) {
            *out_accessibility = AXIsProcessTrusted() ? 1 : 0;
        }
    }
}

void tandem_rd_request_permission(uint32_t kind) {
    @autoreleasepool {
        if (kind == 0) {
            // Screen Recording
            if (!CGPreflightScreenCaptureAccess()) {
                CGRequestScreenCaptureAccess();
            }
            NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture"];
            if (url) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    [[NSWorkspace sharedWorkspace] openURL:url];
                });
            }
        } else if (kind == 1) {
            // Accessibility
            NSDictionary *opts = @{(__bridge NSString *)kAXTrustedCheckOptionPrompt : @YES};
            AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)opts);
            NSURL *url = [NSURL URLWithString:@"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility"];
            if (url) {
                dispatch_async(dispatch_get_main_queue(), ^{
                    [[NSWorkspace sharedWorkspace] openURL:url];
                });
            }
        }
    }
}
