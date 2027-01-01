#import <AppKit/AppKit.h>
#include <assert.h>
#import "../cli/native/screen.m"

static NSEvent *shortcut(NSEventModifierFlags modifiers) {
    return [NSEvent keyEventWithType:NSEventTypeKeyDown location:NSZeroPoint modifierFlags:modifiers timestamp:0 windowNumber:window.windowNumber context:nil characters:@"`" charactersIgnoringModifiers:@"`" isARepeat:NO keyCode:50];
}

int main(int argc, char **argv) {
    @autoreleasepool {
        if (argc == 2) {
            assert(td_screen_open(4,(const uint8_t *)"fixture",7));
            assert(td_screen_pump());
            assert(tdWindowPeer(YES).processIdentifier == getppid());
            assert(!dispatchCanvasKey(shortcut(0)));
            assert(dispatchCanvasKey(shortcut(NSEventModifierFlagCommand)));
            picture = CGSizeMake(800, 600);
            [queue removeAllObjects];
            assert(dispatchCanvasKey(shortcut(NSEventModifierFlagCommand | NSEventModifierFlagShift)));
            assert(!queue.count);
            puts("ready"); fflush(stdout);
            getchar();
            td_screen_close();
            return 0;
        }
        [NSApplication sharedApplication];
        [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        [NSApp finishLaunching];
        assert(!tdCycleWindow(shortcut(NSEventModifierFlagCommand), NO));
        NSTask *viewer = [NSTask new];
        viewer.launchPath = [NSBundle.mainBundle.executablePath.stringByDeletingLastPathComponent stringByAppendingPathComponent:@"tandem"];
        viewer.arguments = @[@"viewer"];
        NSPipe *input = [NSPipe pipe], *output = [NSPipe pipe];
        viewer.standardInput = input;
        viewer.standardOutput = output;
        [viewer launch];
        assert(output.fileHandleForReading.availableData.length);
        // NSWorkspace refreshes its application list on the main run loop.
        for (int i = 0; i < 100 && !tdWindowPeer(NO); i++)
            [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
        assert(tdWindowPeer(NO).processIdentifier == viewer.processIdentifier);
        assert(!tdCycleWindow(shortcut(NSEventModifierFlagCommand | NSEventModifierFlagOption), NO));
        assert(tdCycleWindow(shortcut(NSEventModifierFlagCommand), NO));
        [input.fileHandleForWriting closeFile];
        [viewer waitUntilExit];
        assert(viewer.terminationStatus == 0);
    }
}
