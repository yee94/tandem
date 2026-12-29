package dev.yee94.tandem;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.VpnService;
import android.os.Build;
import android.os.ParcelFileDescriptor;
import android.util.Log;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.HashMap;
import java.util.Iterator;
import java.util.Locale;
import java.util.Map;

/**
 * Android Split-Tunnel VpnService for Tandem.
 *
 * Captures ONLY virtual CIDR 198.18.0.0/16 and answers root-zone DNS queries at
 * 198.18.0.1:53 via SplitDnsEngine. Public internet traffic is NEVER routed
 * through the VPN (no 0.0.0.0/0 default route).
 *
 * Targets pure Android framework API 28+ with zero external Gradle/AndroidX dependencies.
 */
public final class TandemVpnService extends VpnService {
    private static final String TAG = "TandemVpnService";

    public static final String PREFS_NAME = "tandem_mobile_prefs";
    public static final String KEY_ZONE = "tandem.zone";
    public static final String KEY_MODE = "tandem.mode";
    public static final String KEY_ROUTES = "tandem.routes";
    public static final String KEY_STATUS = "tandem.status";
    public static final String KEY_STATS = "tandem.stats";
    public static final String KEY_LAST_LOG = "tandem.last_log";

    public static final String ACTION_START = "dev.yee94.tandem.vpn.START";
    public static final String ACTION_STOP = "dev.yee94.tandem.vpn.STOP";
    public static final String ACTION_SYNC_ROUTES = "dev.yee94.tandem.vpn.SYNC_ROUTES";

    public static final String EXTRA_ZONE = "zone";
    public static final String EXTRA_MODE = "mode";
    public static final String EXTRA_ROUTES = "routes";

    private static final String NOTIFICATION_CHANNEL_ID = "tandem_vpn_channel";
    private static final int NOTIFICATION_ID = 4091;
    private static final int TUN_BUFFER_SIZE = 32768;
    private static final long FLOW_IDLE_TIMEOUT_NS = 60_000_000_000L;
    private static final long STATS_INTERVAL_NS = 1_000_000_000L;

    private static volatile boolean runningFlag = false;

    private final SplitDnsEngine engine = new SplitDnsEngine();
    private final Object tunnelLock = new Object();

    private volatile boolean active = false;
    private ParcelFileDescriptor tunInterface;
    private Thread readerThread;
    private String currentZone = SplitDnsEngine.DEFAULT_ZONE;
    private String currentMode = "split";

    private long startTimeNs = 0L;
    private long upTotalBytes = 0L;
    private long downTotalBytes = 0L;
    private long upBps = 0L;
    private long downBps = 0L;
    private int activeConnections = 0;

    public static boolean isRunning() {
        return runningFlag;
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureNotificationChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent != null ? intent.getAction() : ACTION_START;
        if (ACTION_STOP.equals(action)) {
            stopTunnel();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_SYNC_ROUTES.equals(action)) {
            handleSyncRoutes(intent);
            return active ? START_STICKY : START_NOT_STICKY;
        }
        handleStart(intent);
        return active ? START_STICKY : START_NOT_STICKY;
    }

    @Override
    public void onRevoke() {
        Log.i(TAG, "VPN permission revoked by system");
        stopTunnel();
        stopSelf();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        stopTunnel();
        super.onDestroy();
    }

    private void handleStart(Intent intent) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String zone = (intent != null && intent.hasExtra(EXTRA_ZONE))
                ? intent.getStringExtra(EXTRA_ZONE)
                : prefs.getString(KEY_ZONE, SplitDnsEngine.DEFAULT_ZONE);
        String mode = (intent != null && intent.hasExtra(EXTRA_MODE))
                ? intent.getStringExtra(EXTRA_MODE)
                : prefs.getString(KEY_MODE, "split");
        String routesTsv = (intent != null && intent.hasExtra(EXTRA_ROUTES))
                ? intent.getStringExtra(EXTRA_ROUTES)
                : prefs.getString(KEY_ROUTES, "");

        zone = SplitDnsEngine.normalizeZone(zone);
        mode = normalizeMode(mode);
        if (routesTsv == null) {
            routesTsv = "";
        }

        engine.updateConfig(zone, routesTsv);
        prefs.edit()
                .putString(KEY_ZONE, zone)
                .putString(KEY_MODE, mode)
                .putString(KEY_ROUTES, engine.serializeRoutes())
                .putString(KEY_STATUS, "starting")
                .apply();

        synchronized (tunnelLock) {
            if (active && currentZone.equals(zone) && tunInterface != null) {
                currentMode = mode;
                persistStatus("running");
                updateForegroundNotification();
                return;
            }
            teardownTunnelLocked();
            currentZone = zone;
            currentMode = mode;

            ParcelFileDescriptor pfd = establishSplitTunnel();
            if (pfd == null) {
                Log.w(TAG, "VpnService.Builder.establish() returned null");
                persistStatus("error:vpn_permission_required");
                runningFlag = false;
                stopSelf();
                return;
            }

            tunInterface = pfd;
            active = true;
            runningFlag = true;
            startTimeNs = System.nanoTime();
            upTotalBytes = 0L;
            downTotalBytes = 0L;
            upBps = 0L;
            downBps = 0L;
            activeConnections = 0;

            startForegroundSafe();
            persistStatus("running");
            persistStats(0L, 0L, 0L, 0L, 0L, 0);

            final ParcelFileDescriptor fdRef = pfd;
            readerThread = new Thread(() -> runPacketLoop(fdRef), "tandem-tun-reader");
            readerThread.start();
        }
    }

    private void handleSyncRoutes(Intent intent) {
        SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
        String zone = (intent != null && intent.hasExtra(EXTRA_ZONE))
                ? intent.getStringExtra(EXTRA_ZONE)
                : prefs.getString(KEY_ZONE, currentZone);
        String routesTsv = (intent != null && intent.hasExtra(EXTRA_ROUTES))
                ? intent.getStringExtra(EXTRA_ROUTES)
                : prefs.getString(KEY_ROUTES, "");

        zone = SplitDnsEngine.normalizeZone(zone);
        if (routesTsv == null) {
            routesTsv = "";
        }

        boolean zoneChanged = !zone.equals(currentZone);
        engine.updateConfig(zone, routesTsv);
        prefs.edit()
                .putString(KEY_ZONE, zone)
                .putString(KEY_ROUTES, engine.serializeRoutes())
                .apply();

        synchronized (tunnelLock) {
            if (!active) {
                currentZone = zone;
                return;
            }
            if (zoneChanged) {
                // Search domain changed: re-establish split-tunnel builder cleanly.
                Intent restart = new Intent(this, TandemVpnService.class);
                restart.setAction(ACTION_START);
                restart.putExtra(EXTRA_ZONE, zone);
                restart.putExtra(EXTRA_MODE, currentMode);
                restart.putExtra(EXTRA_ROUTES, engine.serializeRoutes());
                handleStart(restart);
            } else {
                updateForegroundNotification();
            }
        }
    }

    private ParcelFileDescriptor establishSplitTunnel() {
        SplitDnsEngine.SplitTunnelConfig config = engine.getSplitTunnelConfig();
        Builder builder = new Builder();
        builder.setSession("Tandem");
        builder.setMtu(config.mtu);
        builder.addAddress(config.interfaceAddress, config.prefixLength);
        // Split-tunnel ONLY: route 198.18.0.0/16, NEVER 0.0.0.0/0.
        builder.addRoute(config.routeNetwork, config.routePrefix);
        builder.addDnsServer(config.dnsServer);
        builder.addSearchDomain(config.searchDomain);

        try {
            builder.addDisallowedApplication(getPackageName());
        } catch (PackageManager.NameNotFoundException ignored) {
            // Package lookup should not fail for own app, ignore defensively.
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            builder.setMetered(false);
        }

        return builder.establish();
    }

    private void runPacketLoop(ParcelFileDescriptor pfd) {
        byte[] buffer = new byte[TUN_BUFFER_SIZE];
        Map<Long, Long> activeFlows = new HashMap<>();

        long lastStatsNs = System.nanoTime();
        long windowUpBytes = 0L;
        long windowDownBytes = 0L;

        try (FileInputStream in = new FileInputStream(pfd.getFileDescriptor());
             FileOutputStream out = new FileOutputStream(pfd.getFileDescriptor())) {

            while (active) {
                int len = in.read(buffer);
                if (len < 0) {
                    break;
                }
                if (len == 0) {
                    continue;
                }

                upTotalBytes += len;
                windowUpBytes += len;

                long nowNs = System.nanoTime();

                if (len >= 20 && ((buffer[0] >>> 4) & 0x0F) == 4) {
                    int ihl = (buffer[0] & 0x0F) * 4;
                    int proto = buffer[9] & 0xFF;
                    int dstIp = SplitDnsEngine.readU32BE(buffer, 16);

                    if (proto == 17 && dstIp == SplitDnsEngine.VIRTUAL_DNS_IP_INT && len >= ihl + 8) {
                        int dstPort = SplitDnsEngine.readU16BE(buffer, ihl + 2);
                        if (dstPort == SplitDnsEngine.DNS_PORT) {
                            byte[] dnsReply = engine.handleIPv4DnsPacket(buffer, len);
                            if (dnsReply != null) {
                                out.write(dnsReply);
                                downTotalBytes += dnsReply.length;
                                windowDownBytes += dnsReply.length;
                                recordDnsLog(buffer, ihl, len);
                            }
                        }
                    } else if (SplitDnsEngine.isVirtualIpv4(dstIp) && len >= ihl + 4) {
                        SplitDnsEngine.RouteEntry route = engine.lookupRouteByIp(dstIp);
                        if (route != null) {
                            int srcPort = SplitDnsEngine.readU16BE(buffer, ihl);
                            int dstPort = SplitDnsEngine.readU16BE(buffer, ihl + 2);
                            long flowKey = (((long) dstIp & 0xFFFFFFFFL) << 32)
                                    | (((long) srcPort & 0xFFFFL) << 16)
                                    | ((long) dstPort & 0xFFFFL);
                            activeFlows.put(flowKey, nowNs);
                        }
                    }
                }

                long elapsedNs = nowNs - lastStatsNs;
                if (elapsedNs >= STATS_INTERVAL_NS) {
                    pruneIdleFlows(activeFlows, nowNs);
                    double seconds = elapsedNs / 1_000_000_000.0;
                    upBps = (long) (windowUpBytes / seconds);
                    downBps = (long) (windowDownBytes / seconds);
                    activeConnections = activeFlows.size();
                    long uptimeSec = Math.max(0L, (nowNs - startTimeNs) / 1_000_000_000L);
                    persistStats(upBps, downBps, upTotalBytes, downTotalBytes, uptimeSec, activeConnections);
                    windowUpBytes = 0L;
                    windowDownBytes = 0L;
                    lastStatsNs = nowNs;
                }
            }
        } catch (IOException e) {
            if (active) {
                Log.w(TAG, "TUN packet loop stopped with IO error: " + e.getMessage());
                persistStatus("error:" + (e.getMessage() == null ? "io_error" : e.getMessage()));
            }
        } finally {
            long uptimeSec = startTimeNs > 0L ? Math.max(0L, (System.nanoTime() - startTimeNs) / 1_000_000_000L) : 0L;
            persistStats(0L, 0L, upTotalBytes, downTotalBytes, uptimeSec, 0);
        }
    }

    private void recordDnsLog(byte[] packet, int ihl, int len) {
        int udpLen = SplitDnsEngine.readU16BE(packet, ihl + 4);
        if (udpLen < 8 || ihl + udpLen > len) {
            return;
        }
        int dnsLen = udpLen - 8;
        byte[] dnsPayload = new byte[dnsLen];
        System.arraycopy(packet, ihl + 8, dnsPayload, 0, dnsLen);
        String domain = SplitDnsEngine.extractDnsQueryName(dnsPayload);
        if (domain == null) {
            return;
        }
        SplitDnsEngine.RouteEntry route = engine.lookupRouteByDomain(domain);
        String timestamp = new SimpleDateFormat("HH:mm:ss", Locale.US).format(new Date());
        String detail = route != null
                ? (route.routeKind + "\t" + route.virtualIpString + ":" + route.targetPort)
                : "dns\tmiss";
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_LAST_LOG, timestamp + "\t" + domain + "\t" + detail)
                .apply();
    }

    private static void pruneIdleFlows(Map<Long, Long> flows, long nowNs) {
        Iterator<Map.Entry<Long, Long>> it = flows.entrySet().iterator();
        while (it.hasNext()) {
            if (nowNs - it.next().getValue() > FLOW_IDLE_TIMEOUT_NS) {
                it.remove();
            }
        }
    }

    private void stopTunnel() {
        synchronized (tunnelLock) {
            teardownTunnelLocked();
            runningFlag = false;
            persistStatus("stopped");
            long uptimeSec = startTimeNs > 0L ? Math.max(0L, (System.nanoTime() - startTimeNs) / 1_000_000_000L) : 0L;
            persistStats(0L, 0L, upTotalBytes, downTotalBytes, uptimeSec, 0);
            try {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } catch (RuntimeException ignored) {
                // Ignore if service was not started in foreground.
            }
        }
    }

    private void teardownTunnelLocked() {
        active = false;
        ParcelFileDescriptor pfd = tunInterface;
        tunInterface = null;
        if (pfd != null) {
            try {
                pfd.close();
            } catch (IOException ignored) {
                // Closing TUN fd unblocks reader thread.
            }
        }
        Thread worker = readerThread;
        readerThread = null;
        if (worker != null && worker != Thread.currentThread()) {
            worker.interrupt();
            try {
                worker.join(500);
            } catch (InterruptedException ignored) {
                Thread.currentThread().interrupt();
            }
        }
    }

    private void ensureNotificationChannel() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                NOTIFICATION_CHANNEL_ID,
                "Tandem Split Tunnel",
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("Tandem private domain split-tunnel VPN status");
        channel.setShowBadge(false);
        manager.createNotificationChannel(channel);
    }

    private Notification buildNotification() {
        Intent stopIntent = new Intent(this, TandemVpnService.class);
        stopIntent.setAction(ACTION_STOP);
        PendingIntent stopPending = PendingIntent.getService(
                this,
                1,
                stopIntent,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        int routeCount = engine.getRoutes().size();
        String text = "*." + currentZone + " · " + routeCount + " routes (" + currentMode + ")";

        Notification.Builder builder = new Notification.Builder(this, NOTIFICATION_CHANNEL_ID)
                .setSmallIcon(android.R.drawable.ic_lock_lock)
                .setContentTitle("Tandem Split Tunnel")
                .setContentText(text)
                .setOngoing(true)
                .addAction(new Notification.Action.Builder(
                        null,
                        "Stop",
                        stopPending).build());

        return builder.build();
    }

    private void startForegroundSafe() {
        try {
            startForeground(NOTIFICATION_ID, buildNotification());
        } catch (RuntimeException e) {
            Log.w(TAG, "Unable to enter foreground notification state: " + e.getMessage());
        }
    }

    private void updateForegroundNotification() {
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager != null) {
            try {
                manager.notify(NOTIFICATION_ID, buildNotification());
            } catch (RuntimeException ignored) {
                // Notification permission may not be granted on API 33+.
            }
        }
    }

    private void persistStatus(String status) {
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_STATUS, status)
                .apply();
    }

    private void persistStats(
            long currentUpBps,
            long currentDownBps,
            long totalUp,
            long totalDown,
            long uptimeSec,
            int activeConns) {
        String encoded = currentUpBps + "\t"
                + currentDownBps + "\t"
                + totalUp + "\t"
                + totalDown + "\t"
                + uptimeSec + "\t"
                + activeConns;
        getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)
                .edit()
                .putString(KEY_STATS, encoded)
                .apply();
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
