import dev.yee94.tandem.TandemRemoteDesktopBridge;

/**
 * Pure JVM verification for Android Remote Desktop adaptive viewport parity & screen-v1 encoders.
 */
public final class AndroidRemoteDesktopTest {
    private static int passed = 0;

    private static void check(boolean cond, String msg) {
        if (!cond) {
            throw new AssertionError("FAIL: " + msg);
        }
        passed++;
    }

    public static void main(String[] args) {
        // 1. Adaptive viewport parity with Blood transport/screen.blood & Swift TandemRdWire
        TandemRemoteDesktopBridge.Viewport desk =
                TandemRemoteDesktopBridge.computeViewport(TandemRemoteDesktopBridge.DEVICE_DESKTOP, 1441, 901, 200, TandemRemoteDesktopBridge.QUALITY_AUTO);
        check(desk.width == 1440 && desk.height == 900 && desk.scale == 2 && desk.pixelsH == 1440 && desk.pixelsW <= 2560,
                "Desktop 1441x901@2x viewport mismatch: " + desk.width + "x" + desk.height);

        TandemRemoteDesktopBridge.Viewport tablet =
                TandemRemoteDesktopBridge.computeViewport(TandemRemoteDesktopBridge.DEVICE_TABLET, 820, 1180, 200, TandemRemoteDesktopBridge.QUALITY_SAVER);
        check(tablet.width == 1024 && tablet.pixelsH <= 1080 && tablet.pixelsW % 2 == 0,
                "Tablet 820x1180@2x Saver mismatch");

        TandemRemoteDesktopBridge.Viewport phonePortrait =
                TandemRemoteDesktopBridge.computeViewport(TandemRemoteDesktopBridge.DEVICE_PHONE, 360, 800, 300, TandemRemoteDesktopBridge.QUALITY_AUTO);
        check(phonePortrait.width == 800 && phonePortrait.height == 1280 && phonePortrait.pixelsW == 1600 && phonePortrait.pixelsH == 2560,
                "Phone portrait 360x800@3x mismatch");

        TandemRemoteDesktopBridge.Viewport phoneLandscape =
                TandemRemoteDesktopBridge.computeViewport(TandemRemoteDesktopBridge.DEVICE_PHONE, 844, 390, 300, TandemRemoteDesktopBridge.QUALITY_AUTO);
        check(phoneLandscape.width == 1280 && phoneLandscape.height == 720 && phoneLandscape.pixelsW == 2560 && phoneLandscape.pixelsH == 1440,
                "Phone landscape 844x390@3x mismatch");

        // 2. Wire encoders (resize type=10, pointer type=11, scroll type=13, cursorMode type=23)
        byte[] resize = TandemRemoteDesktopBridge.encodeResize(2, 2, 0, 800, 1280);
        check(resize.length == 12 && resize[0] == 10 && resize[1] == 2 && resize[2] == 2 && resize[3] == 0,
                "resize packet header mismatch");
        int wLe = (resize[4] & 0xFF) | ((resize[5] & 0xFF) << 8) | ((resize[6] & 0xFF) << 16) | ((resize[7] & 0xFF) << 24);
        int hLe = (resize[8] & 0xFF) | ((resize[9] & 0xFF) << 8) | ((resize[10] & 0xFF) << 16) | ((resize[11] & 0xFF) << 24);
        check(wLe == 800 && hLe == 1280, "resize dimensions mismatch");

        byte[] ptr = TandemRemoteDesktopBridge.encodePointer(1, 0, 8, 32768, 16384);
        check(ptr.length == 12 && ptr[0] == 11 && ptr[1] == 1 && ptr[3] == 8, "pointer packet mismatch");

        byte[] scr = TandemRemoteDesktopBridge.encodeScroll(0, -12, 24, 32768, 32768);
        check(scr.length == 12 && scr[0] == 13 && scr[2] == -12 && scr[3] == 24, "scroll packet mismatch");

        byte[] cmLocal = TandemRemoteDesktopBridge.encodeCursorMode(true);
        byte[] cmHost = TandemRemoteDesktopBridge.encodeCursorMode(false);
        check(cmLocal.length == 2 && cmLocal[0] == 23 && cmLocal[1] == 1, "cursorMode local mismatch");
        check(cmHost.length == 2 && cmHost[0] == 23 && cmHost[1] == 0, "cursorMode host mismatch");

        byte[][] click = TandemRemoteDesktopBridge.encodeInput("right\t65535\t17");
        check(click.length == 2 && click[0][1] == 1 && click[1][1] == 2 && click[0][2] == 2,
                "right click must send down and up");
        byte[][] key = TandemRemoteDesktopBridge.encodeInput("key\t36\t8");
        check(java.util.Arrays.equals(key[0], new byte[]{12,1,36,8,0}) && key[1][1] == 0, "key combo");
        String value = "a".repeat(1023) + "🚀\ttext\n";
        byte[][] chunks = TandemRemoteDesktopBridge.encodeInput("text\t" + value);
        StringBuilder roundTrip = new StringBuilder();
        for (byte[] part : chunks) {
            check(part[0] == 14 && part.length <= 4097, "text packet bounds");
            roundTrip.append(new String(part, 1, part.length-1, java.nio.charset.StandardCharsets.UTF_8));
        }
        check(value.contentEquals(roundTrip), "UTF-8 and embedded tabs must survive chunk boundary");
        check(java.util.Arrays.equals(resize, TandemRemoteDesktopBridge.encodeInput("resize\t2\t800\t1280\t2\t0")[0]), "resize TSV");

        System.out.println("RD_PARITY desktop=" + desk.width + "x" + desk.height + "@" + desk.scale);
        System.out.println("RD_PARITY phone_portrait=" + phonePortrait.width + "x" + phonePortrait.height + "@" + phonePortrait.scale);
        System.out.println("RD_PARITY phone_landscape=" + phoneLandscape.width + "x" + phoneLandscape.height + "@" + phoneLandscape.scale);
        System.out.println("Android RemoteDesktop tests: " + passed + " passed");
    }
}
