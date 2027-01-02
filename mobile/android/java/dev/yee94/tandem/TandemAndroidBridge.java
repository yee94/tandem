package dev.yee94.tandem;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.net.VpnService;
import java.io.File;
import java.util.function.Function;

/** Vein calls and lifecycle changes run on the main thread. No credentials in intents or preferences. */
public final class TandemAndroidBridge {
    private TandemAndroidBridge() {}
    static native void refresh(String config, long expires);
    static native int renew(String config, String digest, byte[] packet, String reply);
    static native int screen(String config, String peer, long expires);
    static native long create();
    static native void configure(long tun, String config, String routes, long expires);
    static native void input(long tun, byte[] packet, int length);
    static native int output(long tun, byte[] packet);
    static native int count(long tun);
    static native String paths();
    static native void destroy(long tun);

    public interface Events { void emit(String name, String value); }
    public interface Reply { void finish(boolean ok, String value); }
    public interface Consent { void ask(Intent intent, Reply reply); }
    private static Events listener;
    public static Runnable listen(Events events) {
        listener = events;
        return () -> { if (listener == events) listener = null; };
    }
    static void emit(String name, String value) {
        if (listener != null) listener.emit(name, value);
    }

    static final class Lease {
        final String config;
        final long expires;
        final String[] meta;
        Lease(String config, long expires, String... meta) { this.config = config; this.expires = expires; this.meta = meta; }
        boolean renewed() {
            java.net.HttpURLConnection http = null;
            try {
                byte[] packet = new byte[2048];
                int size = renew(config, meta[2], packet, null);
                java.net.URL url = new java.net.URL(meta[1]);
                if (size <= 0 || !url.getProtocol().equals("https") && !url.getHost().equals("127.0.0.1")) return false;
                http = (java.net.HttpURLConnection) url.openConnection();
                http.setInstanceFollowRedirects(false);
                http.setConnectTimeout(4000);
                http.setReadTimeout(5000);
                http.setDoOutput(true);
                http.setRequestProperty("Content-Type", "application/octet-stream");
                http.setFixedLengthStreamingMode(size);
                try (java.io.OutputStream out = http.getOutputStream()) { out.write(packet, 1024, size); }
                if (http.getResponseCode() != 200) return false;
                try (java.io.InputStream in = http.getInputStream()) {
                    java.io.ByteArrayOutputStream body = new java.io.ByteArrayOutputStream();
                    byte[] chunk = new byte[8192];
                    for (int n; (n = in.read(chunk)) != -1;) {
                        if (body.size() + n > 4194304) return false;
                        body.write(chunk, 0, n);
                    }
                    return renew(config, meta[2], packet, body.toString("US-ASCII")) == 1;
                }
            } catch (java.io.IOException | RuntimeException e) { return false; }
            finally { if (http != null) http.disconnect(); }
        }
        boolean valid() { return config != null && expires > System.currentTimeMillis() / 1000; }
    }
    static volatile Lease lease = new Lease(null, 0);
    static volatile String routes = "";
    static String zone = SplitDnsEngine.DEFAULT_ZONE;
    static boolean wanted;
    private static Reply pending;
    private static final class Expiry {
        static final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
        static Runnable task;
        static boolean renewing;
        static void watch(Context app) {
            if (task != null) main.removeCallbacks(task);
            task = () -> {
                if (!lease.valid()) transport(app, "");
                else {
                    Lease prev = lease;
                    if (wanted && !renewing && prev.meta.length == 3 && prev.expires - System.currentTimeMillis()/1000 <= 23) {
                        renewing = true;
                        new Thread(() -> {
                            boolean ok = prev.renewed();
                            main.post(() -> {
                                renewing = false;
                                if (ok && wanted && lease == prev && prev.valid()) {
                                    lease = new Lease(prev.config, System.currentTimeMillis()/1000+45, prev.meta);
                                    refresh(lease.config, lease.expires);
                                }
                            });
                        }, "TandemRenew").start();
                    }
                    main.postDelayed(task, 1000);
                }
            };
            if (lease.config != null) main.postDelayed(task, 1000);
        }
    }
    private static String state = "stopped";
    private static String counters = "0\t0\t0\t0\t0\t0";

    static void stats(String value) {
        counters = value;
        emit("tunnel.stats", value);
    }
    static void state(String next) {
        state = next;
        if (!next.equals("starting")) {
            wanted = next.equals("running");
            Reply reply = pending;
            pending = null;
            if (!wanted) stats("0\t0\t0\t0\t0\t0");
            if (reply != null) reply.finish(wanted, wanted ? "ok:android" : next);
        }
        emit("tunnel.state", next + "\tandroid");
    }
    private static void stop(Context app) {
        state("stopped");
        app.stopService(new Intent(app, TandemVpnService.class));
    }
    private static boolean transport(Context app, String payload) {
        int i = payload.indexOf('\n');
        long expiry = 0;
        String[] meta = payload.substring(0, Math.max(0,i)).split("\t", -1);
        if (i > 0) {
            try { expiry = Long.parseLong(meta[0]); }
            catch (NumberFormatException ignored) { }
        }
        String config = payload.substring(i + 1);
        int line = config.indexOf('\n');
        String[] header = config.substring(0, line < 0 ? config.length() : line).split("\t", -1);
        if (expiry <= System.currentTimeMillis() / 1000 || config.indexOf('\0') >= 0
                || header.length != 8 || java.util.Arrays.asList(header).contains("") || !header[6].matches("[a-fA-F0-9]{64}")) {
            lease = new Lease(null, 0);
            Expiry.watch(app.getApplicationContext());
            routes = "";
            refresh(null, 0);
            TandemRemoteDesktopBridge.disconnect("unavailable");
            stop(app);
            return payload.isEmpty();
        }
        lease = new Lease(config, expiry, meta);
        Expiry.watch(app.getApplicationContext());
        refresh(config, expiry);
        return true;
    }

    private static void start(Activity activity, String text, Consent consent, Reply reply) {
        if (!lease.valid() || routes.isEmpty() || pending != null) { reply.finish(false, "unavailable"); return; }
        Context app = activity.getApplicationContext();
        Intent prompt = VpnService.prepare(activity);
        zone = SplitDnsEngine.normalizeZone(text.split("\t", 2)[0]);
        pending = reply;
        state("starting");
        Reply granted = (ok, ignored) -> {
            if (pending != reply) return;
            try {
                if (!ok || VpnService.prepare(app) != null) { state("error:vpn_permission_required"); return; }
                if (!lease.valid()) { state("error:expired"); return; }
                wanted = true;
                app.startForegroundService(new Intent(app, TandemVpnService.class));
            } catch (RuntimeException failure) { state("error:vpn_start"); }
        };
        if (prompt == null) granted.finish(true, "");
        else consent.ask(prompt, granted);
    }

    public static void call(Activity activity, String name, String text, Consent consent, Function<File, Uri> uriFor, Reply reply) {
        try {
            switch (name) {
                case "transport.config":
                    boolean ok = transport(activity, text);
                    reply.finish(ok, ok ? "ok" : "invalid_config"); return;
                case "tunnel.sync":
                    java.util.List<SplitDnsEngine.RouteEntry> parsed = SplitDnsEngine.parseRoutesTsv(text);
                    int rows = 0;
                    for (String row : text.split("\r?\n")) if (!row.isEmpty()) rows++;
                    if (text.indexOf('\0') >= 0 || rows != parsed.size() || parsed.stream().anyMatch(route ->
                            route.kind.isEmpty() || route.card.isEmpty() || route.deviceHost.isEmpty()
                                    || (route.kind.equals("alias") && route.targetPort == 0))) {
                        reply.finish(false, "invalid_routes"); return;
                    }
                    routes = SplitDnsEngine.serializeRoutesTsv(parsed);
                    reply.finish(true, "ok:" + parsed.size()); return;
                case "tunnel.start": start(activity, text, consent, reply); return;
                case "tunnel.stop": stop(activity); break;
                case "tunnel.status":
                    String[] f = counters.split("\t");
                    reply.finish(true, state + "\tandroid\t" + f[4] + "\t" + f[0] + "\t" + f[1] + "\t" + f[2] + "\t" + f[3]); return;
                case "tunnel.open_web":
                    Uri uri = Uri.parse(text);
                    if (!("http".equals(uri.getScheme()) || "https".equals(uri.getScheme()))) throw new IllegalArgumentException();
                    activity.startActivity(new Intent(Intent.ACTION_VIEW, uri)); break;
                case "updater.info":
                    PackageInfo info = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0);
                    reply.finish(true, info.versionName + "\t" + info.getLongVersionCode()); return;
                case "updater.apply": apply(activity, text, consent, uriFor, reply); return;
                default:
                    if (!name.startsWith("rd.")) { reply.finish(false, "unsupported"); return; }
                    TandemRemoteDesktopBridge.call(activity, name, text);
            }
            reply.finish(true, "ok");
        } catch (Exception | LinkageError failure) {
            if (pending == reply) state("error:vpn_start");
            else reply.finish(false, "unavailable");
        }
    }

    private static boolean updating;
    private static void apply(Activity activity, String text, Consent consent, Function<File, Uri> uriFor, Reply reply) {
        String[] parts = text.split("\t", -1);
        if (updating || parts.length != 2 || !TandemUpdaterBridge.isValidHttpsUrl(parts[0])
                || !TandemUpdaterBridge.isValidSha256(parts[1])) { reply.finish(false, "invalid_update"); return; }
        updating = true;
        Reply done = (ok, message) -> { updating = false; reply.finish(ok, message); };
        new Thread(() -> {
            try {
                File apk = TandemUpdaterBridge.downloadAndVerifyApk(activity, parts[0], parts[1], null);
                PackageInfo info = activity.getPackageManager().getPackageArchiveInfo(apk.getPath(), 0);
                if (info == null || !activity.getPackageName().equals(info.packageName)) throw new IllegalArgumentException();
                activity.runOnUiThread(() -> {
                    Reply install = (ignored, result) -> {
                        try {
                            if (!TandemUpdaterBridge.canInstallPackages(activity)) { done.finish(false, "install_permission_required"); return; }
                            Intent intent = new Intent(Intent.ACTION_INSTALL_PACKAGE, java.util.Objects.requireNonNull(uriFor.apply(apk)))
                                    .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION).putExtra(Intent.EXTRA_RETURN_RESULT, true);
                            consent.ask(intent, (ok, reason) -> done.finish(ok, ok ? "ok:android" : "install_failed"));
                        } catch (RuntimeException e) { done.finish(false, "install_failed"); }
                    };
                    try {
                        if (TandemUpdaterBridge.canInstallPackages(activity)) install.finish(true, "");
                        else consent.ask(TandemUpdaterBridge.buildInstallPermissionIntent(activity).setFlags(0), install);
                    } catch (RuntimeException e) { done.finish(false, "install_permission_required"); }
                });
            } catch (Exception e) { activity.runOnUiThread(() -> done.finish(false, "download_or_verify_failed")); }
        }, "tandem-update").start();
    }
}
