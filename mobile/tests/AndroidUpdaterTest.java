import dev.yee94.tandem.TandemUpdaterBridge;

public final class AndroidUpdaterTest {
    private static int passed = 0;

    private static void check(boolean cond, String msg) {
        if (!cond) {
            throw new AssertionError("FAIL: " + msg);
        }
        passed++;
    }

    public static void main(String[] args) {
        String sha = "sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

        check(TandemUpdaterBridge.manifestUrlForChannel("beta").endsWith("/download/mobile-beta-latest/mobile-manifest.tsv"),
                "beta manifest url");
        check(TandemUpdaterBridge.manifestUrlForChannel("stable").endsWith("/download/mobile-stable-latest/mobile-manifest.tsv"),
                "stable manifest url");

        check(TandemUpdaterBridge.isValidHttpsUrl("https://github.com/yee94/tandem/releases/download/v0.5.0/Tandem-0.5.0-android-arm64.apk"),
                "valid https url");
        check(!TandemUpdaterBridge.isValidHttpsUrl("http://github.com/yee94/tandem/releases/app.apk"),
                "reject plain http");
        check(TandemUpdaterBridge.isValidSha256(sha), "valid sha256");
        check(!TandemUpdaterBridge.isValidSha256("sha256:ABCDEF"), "reject uppercase/short sha256");

        // Exact parity with Blood is_newer_mobile_version
        check(TandemUpdaterBridge.isNewerVersion("0.5.0", 1, "0.5.1", 1, false), "patch bump");
        check(TandemUpdaterBridge.isNewerVersion("0.5.0", 1, "0.5.0", 2, false), "build bump");
        check(!TandemUpdaterBridge.isNewerVersion("0.5.0", 2, "0.5.0", 2, false), "same version/build");
        check(TandemUpdaterBridge.isNewerVersion("0.5.0-beta.1", 1, "0.5.0-beta.2", 2, true), "beta bump");
        check(TandemUpdaterBridge.isNewerVersion("0.5.0-beta.2", 2, "0.5.0", 2, true), "beta to stable");
        check(!TandemUpdaterBridge.isNewerVersion("0.5.0", 1, "0.5.1-beta.1", 2, false), "stable rejects beta");
        check(TandemUpdaterBridge.isNewerVersion("0.5.0", 1, "0.5.1-beta.1", 2, true), "beta accepts prerelease");

        String raw = "0.5.1-beta.3\t12\tbeta\thttps://github.com/yee94/tandem/releases/download/mobile-beta-latest/Tandem-0.5.1-beta.3-android-arm64.apk\t"
                + sha + "\thttps://testflight.apple.com/join/3tHM4kr7\tAndroid arm64 beta";
        TandemUpdaterBridge.UpdateManifest m = TandemUpdaterBridge.parseManifest(raw);
        check(m != null, "manifest parsed");
        check("0.5.1-beta.3".equals(m.version), "manifest version");
        check(m.build == 12, "manifest build");
        check("beta".equals(m.channel), "manifest channel");
        check(sha.equals(m.androidSha256), "manifest sha256");
        check("Android arm64 beta".equals(m.notes), "manifest notes");

        // Reject invalid payloads
        check(TandemUpdaterBridge.parseManifest("0.5.1\t0\tstable\thttps://example.com/a.apk\t" + sha + "\thttps://testflight.apple.com/join/x\tbad") == null,
                "reject zero build");
        check(TandemUpdaterBridge.parseManifest("0.5.1\t2\tstable\thttp://example.com/a.apk\t" + sha + "\thttps://testflight.apple.com/join/x\tbad") == null,
                "reject http apk url");

        System.out.println("AndroidUpdaterTest: " + passed + " checks passed");
    }
}
