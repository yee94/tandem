package dev.yee94.tandem;

import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Locale;

/**
 * Pure Android Framework (API 28+, zero third-party deps) Auto-Updater for Tandem Mobile:
 * - Fetches public HTTPS `mobile-manifest.tsv` (Stable / Beta channels, zero `gh` dependency).
 * - SemVer + `-beta.N` + build comparison byte-compatible with Blood `mobile/updater.blood`.
 * - Downloads arm64 APK over HTTPS with streaming SHA-256 verification before launching installer.
 */
public final class TandemUpdaterBridge {
    public static final String RELEASES_BASE = "https://github.com/yee94/tandem/releases";
    public static final int MAX_MANIFEST_BYTES = 8192;
    public static final long MAX_APK_BYTES = 128L * 1024L * 1024L;

    private TandemUpdaterBridge() {}

    public static final class UpdateManifest {
        public final String version;
        public final int build;
        public final String channel;
        public final String androidUrl;
        public final String androidSha256;
        public final String iosUrl;
        public final String notes;

        public UpdateManifest(String version, int build, String channel, String androidUrl, String androidSha256, String iosUrl, String notes) {
            this.version = version;
            this.build = build;
            this.channel = channel;
            this.androidUrl = androidUrl;
            this.androidSha256 = androidSha256;
            this.iosUrl = iosUrl;
            this.notes = notes;
        }
    }

    public interface ProgressListener {
        void onProgress(int percent, long downloadedBytes, long totalBytes);
    }

    public static String manifestUrlForChannel(String channel) {
        if (channel != null && "beta".equalsIgnoreCase(channel.trim())) {
            return RELEASES_BASE + "/download/mobile-beta-latest/mobile-manifest.tsv";
        }
        return RELEASES_BASE + "/latest/download/mobile-manifest.tsv";
    }

    public static boolean isValidHttpsUrl(String url) {
        return url != null && url.startsWith("https://") && url.length() > 10
                && !url.contains(" ") && !url.contains("\n") && !url.contains("\r");
    }

    public static boolean isValidSha256(String digest) {
        if (digest == null || !digest.startsWith("sha256:") || digest.length() != 71) {
            return false;
        }
        for (int i = 7; i < 71; i++) {
            char c = digest.charAt(i);
            boolean ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
            if (!ok) return false;
        }
        return true;
    }

    private static int[] parseVersionTuple(String raw) {
        if (raw == null) return null;
        String s = raw.trim();
        if (s.startsWith("v") || s.startsWith("V")) {
            s = s.substring(1);
        }
        if (s.isEmpty() || s.contains("+")) return null;
        String core = s;
        int isPre = 0;
        int preNum = 0;
        String[] dash = s.split("-", -1);
        if (dash.length > 2) return null;
        if (dash.length == 2) {
            core = dash[0];
            isPre = 1;
            String[] preParts = dash[1].split("\\.", -1);
            if (preParts.length != 2 || preParts[0].isEmpty()) return null;
            try {
                preNum = Integer.parseInt(preParts[1]);
                if (preNum < 0) return null;
            } catch (NumberFormatException e) {
                return null;
            }
        }
        String[] nums = core.split("\\.", -1);
        if (nums.length != 3) return null;
        try {
            int maj = Integer.parseInt(nums[0]);
            int min = Integer.parseInt(nums[1]);
            int pat = Integer.parseInt(nums[2]);
            if (maj < 0 || min < 0 || pat < 0) return null;
            return new int[]{maj, min, pat, isPre, preNum};
        } catch (NumberFormatException e) {
            return null;
        }
    }

    /**
     * Exact parity with Blood `is_newer_mobile_version`.
     */
    public static boolean isNewerVersion(String currentVer, int currBuild, String candVer, int candBuild, boolean allowBeta) {
        int[] a = parseVersionTuple(currentVer);
        int[] b = parseVersionTuple(candVer);
        if (a == null || b == null) return false;
        if (!allowBeta && b[3] == 1) return false;
        for (int i = 0; i < 3; i++) {
            if (a[i] != b[i]) return b[i] > a[i];
        }
        if (a[3] == 1 && b[3] == 0) return true;
        if (a[3] == 0 && b[3] == 1) return false;
        if (a[3] == 1 && b[3] == 1 && a[4] != b[4]) return b[4] > a[4];
        return candBuild > currBuild;
    }

    public static UpdateManifest parseManifest(String raw) {
        if (raw == null) return null;
        String trimmed = raw.trim();
        if (trimmed.isEmpty()) return null;
        String firstLine = trimmed.split("\n", 2)[0].trim();
        String[] cols = firstLine.split("\t", -1);
        if (cols.length < 6) return null;
        String version = cols[0].trim();
        if (parseVersionTuple(version) == null) return null;
        int build;
        try {
            build = Integer.parseInt(cols[1].trim());
            if (build <= 0) return null;
        } catch (NumberFormatException e) {
            return null;
        }
        String channel = "beta".equalsIgnoreCase(cols[2].trim()) ? "beta" : "stable";
        String androidUrl = cols[3].trim();
        String androidSha = cols[4].trim();
        String iosUrl = cols[5].trim();
        String notes = cols.length >= 7 ? cols[6].trim() : "";
        if (!isValidHttpsUrl(androidUrl) || !isValidSha256(androidSha) || !isValidHttpsUrl(iosUrl)) {
            return null;
        }
        return new UpdateManifest(version, build, channel, androidUrl, androidSha, iosUrl, notes);
    }

    public static UpdateManifest fetchManifest(String channel) throws IOException {
        URL url = new URL(manifestUrlForChannel(channel));
        HttpURLConnection conn = (HttpURLConnection) url.openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(8000);
        conn.setReadTimeout(12000);
        conn.setRequestProperty("User-Agent", "TandemAndroid/1.0");
        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("Manifest HTTP " + code);
            }
            ByteArrayOutputStream bos = new ByteArrayOutputStream();
            try (InputStream in = new BufferedInputStream(conn.getInputStream())) {
                byte[] buf = new byte[1024];
                int n;
                while ((n = in.read(buf)) > 0) {
                    if (bos.size() + n > MAX_MANIFEST_BYTES) {
                        throw new IOException("Manifest exceeds 8KB limit");
                    }
                    bos.write(buf, 0, n);
                }
            }
            UpdateManifest manifest = parseManifest(bos.toString(StandardCharsets.UTF_8.name()));
            if (manifest == null) {
                throw new IOException("Invalid mobile-manifest.tsv payload");
            }
            return manifest;
        } finally {
            conn.disconnect();
        }
    }

    public static File downloadAndVerifyApk(Context context, String apkUrl, String expectedSha256, ProgressListener listener) throws IOException {
        if (!isValidHttpsUrl(apkUrl) || !isValidSha256(expectedSha256)) {
            throw new IOException("Untrusted APK URL or digest");
        }
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new IOException("Unable to create update cache dir");
        }
        File outFile = new File(dir, "tandem-update-arm64.apk");
        if (outFile.exists()) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
        }

        MessageDigest digest;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IOException("SHA-256 unavailable", e);
        }

        HttpURLConnection conn = (HttpURLConnection) new URL(apkUrl).openConnection();
        conn.setInstanceFollowRedirects(true);
        conn.setConnectTimeout(10000);
        conn.setReadTimeout(60000);
        conn.setRequestProperty("User-Agent", "TandemAndroid/1.0");
        try {
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new IOException("APK download HTTP " + code);
            }
            long total = conn.getContentLengthLong();
            long downloaded = 0;
            try (InputStream in = new BufferedInputStream(conn.getInputStream());
                 FileOutputStream fos = new FileOutputStream(outFile)) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) > 0) {
                    downloaded += n;
                    if (downloaded > MAX_APK_BYTES) {
                        throw new IOException("APK exceeds 128MB safety limit");
                    }
                    digest.update(buf, 0, n);
                    fos.write(buf, 0, n);
                    if (listener != null && total > 0) {
                        int pct = (int) Math.min(100L, (downloaded * 100L) / total);
                        listener.onProgress(pct, downloaded, total);
                    }
                }
            }
        } catch (IOException e) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            throw e;
        } finally {
            conn.disconnect();
        }

        String actual = "sha256:" + toLowerHex(digest.digest());
        if (!expectedSha256.equals(actual)) {
            //noinspection ResultOfMethodCallIgnored
            outFile.delete();
            throw new IOException("APK SHA-256 mismatch: expected " + expectedSha256 + ", got " + actual);
        }
        return outFile;
    }

    public static boolean canInstallPackages(Context context) {
        return Build.VERSION.SDK_INT < Build.VERSION_CODES.O || context.getPackageManager().canRequestPackageInstalls();
    }

    public static Intent buildInstallPermissionIntent(Context context) {
        return new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + context.getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    /**
     * Opens the verified APK via system installer or falls back to the HTTPS release URL.
     */
    public static void openFallbackDownload(Context context, String httpsUrl) {
        if (context == null || !isValidHttpsUrl(httpsUrl)) return;
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(httpsUrl));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        context.startActivity(intent);
    }

    private static String toLowerHex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) {
            sb.append(String.format(Locale.ROOT, "%02x", b & 0xFF));
        }
        return sb.toString();
    }
}
