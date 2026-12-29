package dev.yee94.tandem;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.VpnService;
import java.util.List;
import java.util.Locale;

/**
 * Static host bridge callable from Vein's Android Activity / JNI layer.
 *
 * Targets pure Android framework API 28+ with zero external dependencies.
 */
public final class TandemAndroidBridge {
    private static final String DEFAULT_STATS = "0\t0\t0\t0\t0\t0";

    private TandemAndroidBridge() {}

    /**
     * Checks whether the system VPN consent has already been granted.
     * Returns null when ready to start immediately, or a consent Intent to pass to
     * {@code activity.startActivityForResult(...)}.
     */
    public static Intent prepareVpn(Activity activity) {
        if (activity == null) {
            return null;
        }
        return VpnService.prepare(activity);
    }

    /** Returns true if VPN consent is already granted for this context. */
    public static boolean isVpnPrepared(Context context) {
        return context != null && VpnService.prepare(context) == null;
    }

    /**
     * Persists zone, routing mode, and routes TSV to SharedPreferences and starts
     * {@link TandemVpnService} in foreground split-tunnel mode.
     */
    public static void startTunnel(Context context, String zone, String mode, String routesTsv) {
        if (context == null) {
            return;
        }
        String normZone = SplitDnsEngine.normalizeZone(zone);
        String normMode = normalizeMode(mode);
        String safeRoutes = routesTsv == null ? "" : routesTsv;

        List<SplitDnsEngine.RouteEntry> parsed = SplitDnsEngine.parseRoutesTsv(safeRoutes);
        String canonicalRoutes = SplitDnsEngine.serializeRoutesTsv(parsed);

        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(TandemVpnService.PREFS_NAME, Context.MODE_PRIVATE);
        prefs.edit()
                .putString(TandemVpnService.KEY_ZONE, normZone)
                .putString(TandemVpnService.KEY_MODE, normMode)
                .putString(TandemVpnService.KEY_ROUTES, canonicalRoutes)
                .putString(TandemVpnService.KEY_STATUS, "starting")
                .apply();

        Intent intent = new Intent(context.getApplicationContext(), TandemVpnService.class);
        intent.setAction(TandemVpnService.ACTION_START);
        intent.putExtra(TandemVpnService.EXTRA_ZONE, normZone);
        intent.putExtra(TandemVpnService.EXTRA_MODE, normMode);
        intent.putExtra(TandemVpnService.EXTRA_ROUTES, canonicalRoutes);
        context.getApplicationContext().startForegroundService(intent);
    }

    /** Stops the running {@link TandemVpnService} split-tunnel cleanly. */
    public static void stopTunnel(Context context) {
        if (context == null) {
            return;
        }
        Context app = context.getApplicationContext();
        Intent intent = new Intent(app, TandemVpnService.class);
        intent.setAction(TandemVpnService.ACTION_STOP);
        try {
            app.startService(intent);
        } catch (IllegalStateException ignored) {
            // Service not running and app is in background; update stored status directly.
            app.getSharedPreferences(TandemVpnService.PREFS_NAME, Context.MODE_PRIVATE)
                    .edit()
                    .putString(TandemVpnService.KEY_STATUS, "stopped")
                    .apply();
        }
    }

    /**
     * Persists updated root zone and routes TSV and pushes them to the active VPN service.
     * Returns the number of valid routes synced.
     */
    public static int syncRoutes(Context context, String zone, String routesTsv) {
        if (context == null) {
            return 0;
        }
        String normZone = SplitDnsEngine.normalizeZone(zone);
        String safeRoutes = routesTsv == null ? "" : routesTsv;
        List<SplitDnsEngine.RouteEntry> parsed = SplitDnsEngine.parseRoutesTsv(safeRoutes);
        String canonicalRoutes = SplitDnsEngine.serializeRoutesTsv(parsed);

        Context app = context.getApplicationContext();
        app.getSharedPreferences(TandemVpnService.PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(TandemVpnService.KEY_ZONE, normZone)
                .putString(TandemVpnService.KEY_ROUTES, canonicalRoutes)
                .apply();

        if (TandemVpnService.isRunning()) {
            Intent intent = new Intent(app, TandemVpnService.class);
            intent.setAction(TandemVpnService.ACTION_SYNC_ROUTES);
            intent.putExtra(TandemVpnService.EXTRA_ZONE, normZone);
            intent.putExtra(TandemVpnService.EXTRA_ROUTES, canonicalRoutes);
            try {
                app.startService(intent);
            } catch (IllegalStateException ignored) {
                // Stored in SharedPreferences; will be loaded on next start.
            }
        }
        return parsed.size();
    }

    /**
     * Reads current tunnel status in exact mobile/CONTRACT.md Section 3 TSV format:
     * {@code <status>\tandroid\t<uptime>\t<upBps>\t<downBps>\t<upTotal>\t<downTotal>}
     */
    public static String readStatus(Context context) {
        if (context == null) {
            return "stopped\tandroid\t0\t0\t0\t0\t0";
        }
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(TandemVpnService.PREFS_NAME, Context.MODE_PRIVATE);
        String status = prefs.getString(TandemVpnService.KEY_STATUS, "stopped");
        if (status == null || status.isEmpty()) {
            status = "stopped";
        }
        String stats = prefs.getString(TandemVpnService.KEY_STATS, DEFAULT_STATS);
        String[] parts = (stats == null ? DEFAULT_STATS : stats).split("\t", -1);

        long upBps = parseLongField(parts, 0);
        long downBps = parseLongField(parts, 1);
        long upTotal = parseLongField(parts, 2);
        long downTotal = parseLongField(parts, 3);
        long uptimeSec = parseLongField(parts, 4);

        return status + "\tandroid\t" + uptimeSec + "\t" + upBps + "\t" + downBps + "\t" + upTotal + "\t" + downTotal;
    }

    /** Reads raw tandem.stats TSV: {@code <up_bps>\t<down_bps>\t<up_total>\t<down_total>\t<uptime_sec>\t<active_conns>}. */
    public static String readStats(Context context) {
        if (context == null) {
            return DEFAULT_STATS;
        }
        SharedPreferences prefs = context.getApplicationContext()
                .getSharedPreferences(TandemVpnService.PREFS_NAME, Context.MODE_PRIVATE);
        String stats = prefs.getString(TandemVpnService.KEY_STATS, DEFAULT_STATS);
        return (stats == null || stats.isEmpty()) ? DEFAULT_STATS : stats;
    }

    /** Convenience helper returning deterministic virtual IPv4 string for a domain. */
    public static String computeVirtualIp(String domain) {
        return SplitDnsEngine.virtualIpStringForDomain(domain);
    }

    private static long parseLongField(String[] parts, int idx) {
        if (idx >= parts.length) {
            return 0L;
        }
        try {
            return Long.parseLong(parts[idx].trim());
        } catch (NumberFormatException e) {
            return 0L;
        }
    }

    private static String normalizeMode(String mode) {
        if (mode == null) {
            return "split";
        }
        String trimmed = mode.trim().toLowerCase(Locale.ROOT);
        if ("direct".equals(trimmed) || "relay".equals(trimmed) || "split".equals(trimmed)) {
            return trimmed;
        }
        return "split";
    }
}
