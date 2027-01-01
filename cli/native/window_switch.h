#import <AppKit/AppKit.h>
#import <libproc.h>

// The desktop launches one viewer as a direct child. AppKit's window cycle
// only sees windows in the current process, even inside the same bundle.
static NSRunningApplication *tdWindowPeer(BOOL fromViewer) {
    NSString *directory = NSBundle.mainBundle.executablePath.stringByDeletingLastPathComponent;
    NSString *path = [directory stringByAppendingPathComponent:fromViewer ? @"tandem-ui" : @"tandem"];
    if (fromViewer) {
        NSRunningApplication *parent = [NSRunningApplication runningApplicationWithProcessIdentifier:getppid()];
        return [parent.executableURL.path isEqualToString:path] ? parent : nil;
    }
    for (NSRunningApplication *app in NSWorkspace.sharedWorkspace.runningApplications) {
        if (app.activationPolicy != NSApplicationActivationPolicyRegular || ![app.executableURL.path isEqualToString:path]) continue;
        struct proc_bsdinfo info;
        if (proc_pidinfo(app.processIdentifier, PROC_PIDTBSDINFO, 0, &info, sizeof info) == sizeof info && info.pbi_ppid == getpid()) return app;
    }
    return nil;
}

static BOOL tdCycleWindow(NSEvent *event, BOOL fromViewer) {
    if (event.type != NSEventTypeKeyDown || event.keyCode != 50) return NO;
    NSEventModifierFlags mask = NSEventModifierFlagCommand | NSEventModifierFlagControl | NSEventModifierFlagOption | NSEventModifierFlagFunction;
    if ((event.modifierFlags & mask) != NSEventModifierFlagCommand) return NO;
    NSRunningApplication *peer = tdWindowPeer(fromViewer);
    if (!peer) return NO;
    if (!event.isARepeat) [peer activateWithOptions:0];
    return YES;
}
