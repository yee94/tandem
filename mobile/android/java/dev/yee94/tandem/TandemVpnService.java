package dev.yee94.tandem;

import android.app.*;
import android.content.Intent;
import android.net.*;
import android.os.*;
import android.system.*;
import java.io.*;
import java.net.*;
import java.util.*;
import java.util.concurrent.*;
import static dev.yee94.tandem.TandemAndroidBridge.*;
import static dev.yee94.tandem.SplitDnsEngine.*;

/** The packet thread exclusively owns the adapter and the TUN descriptor. */
public final class TandemVpnService extends VpnService {
    private final Handler main = new Handler(Looper.getMainLooper());
    private Thread worker;
    private static final String CHANNEL = "tandem_vpn_channel";

    @Override public int onStartCommand(Intent intent, int flags, int id) {
        try {
            NotificationManager manager = getSystemService(NotificationManager.class);
            manager.createNotificationChannel(new NotificationChannel(CHANNEL, "Tandem VPN", NotificationManager.IMPORTANCE_LOW));
            PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, getClass()).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
            startForeground(4091, new Notification.Builder(this, CHANNEL).setSmallIcon(android.R.drawable.ic_lock_lock)
                    .setContentTitle("Tandem VPN").setContentText("*." + zone).setOngoing(true)
                    .addAction(new Notification.Action.Builder(null, getString(android.R.string.cancel), stop).build()).build());
            if (intent == null || "stop".equals(intent.getAction()) || !wanted) finish("stopped");
            else if (!lease.valid()) finish("error:expired");
            else {
                if (worker != null) worker.interrupt();
                String root = zone;
                Builder b = new Builder().setSession("Tandem").setMtu(DEFAULT_MTU).setBlocking(false)
                        .addAddress(VIRTUAL_INTERFACE_IP, VIRTUAL_PREFIX_LENGTH).addRoute(VIRTUAL_NETWORK, VIRTUAL_PREFIX_LENGTH)
                        .addDnsServer(VIRTUAL_DNS_IP).addSearchDomain(root).allowFamily(OsConstants.AF_INET6)
                        .addDisallowedApplication(getPackageName());
                if (Build.VERSION.SDK_INT >= 29) b.setMetered(false);
                ParcelFileDescriptor fd = b.establish();
                if (fd == null) finish("error:vpn_permission_required");
                else {
                    worker = new Thread(() -> runTunnel(fd, root), "tandem-tun");
                    worker.start();
                }
            }
        } catch (Exception failure) { finish("error:vpn_start"); }
        return START_NOT_STICKY;
    }

    private void finish(String status) {
        if (worker != null) worker.interrupt();
        worker = null;
        state(status);
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }
    @Override public void onRevoke() { main.post(() -> finish("error:vpn_revoked")); }
    @Override public void onDestroy() {
        if (worker != null) {
            worker.interrupt();
            worker = null;
            if (wanted) state("stopped");
        }
        super.onDestroy();
    }

    private void runTunnel(ParcelFileDescriptor descriptor, String root) {
        Thread self = Thread.currentThread();
        long tun = 0;
        ThreadPoolExecutor dns = new ThreadPoolExecutor(4, 4, 0, TimeUnit.SECONDS,
                new ArrayBlockingQueue<>(64), new ThreadPoolExecutor.DiscardPolicy());
        ArrayBlockingQueue<byte[]> replies = new ArrayBlockingQueue<>(128);
        SplitDnsEngine engine = new SplitDnsEngine(root);
        try (ParcelFileDescriptor owned = descriptor) {
            tun = create();
            if (tun == 0) throw new IOException();
            FileDescriptor fd = owned.getFileDescriptor();
            StructPollfd poll = new StructPollfd();
            poll.fd = fd;
            poll.events = (short) OsConstants.POLLIN;
            StructPollfd[] watches = {poll};
            byte[] packet = new byte[65535];
            long start = SystemClock.elapsedRealtime(), last = start, up = 0, down = 0, prevUp = 0, prevDown = 0;
            Lease current = null;
            String table = null;
            while (!self.isInterrupted()) {
                Lease next = lease;
                String tsv = routes;
                if (!next.valid()) break;
                if (current != next || table != tsv) {
                    if (table != tsv) engine.setRoutesTsv(tsv);
                    configure(tun, next.config, tsv, next.expires);
                    if (current == null) main.post(() -> { if (worker == self && wanted) state("running"); });
                    current = next;
                    table = tsv;
                }
                int ready = Os.poll(watches, 10);
                if (self.isInterrupted()) break;
                if (ready > 0) {
                    if ((poll.revents & OsConstants.POLLIN) == 0) throw new IOException();
                    int n = Os.read(fd, packet, 0, packet.length);
                    if (n <= 0) throw new IOException();
                    up += n;
                    if (n >= 20 && packet[9] == 6) input(tun, packet, n);
                    else {
                        byte[] reply = engine.handleIPv4DnsPacket(packet, n);
                        if (reply != null && (reply[31] & 15) == RCODE_REFUSED) {
                            int offset = (packet[0] & 15) * 4 + 8;
                            byte[] query = Arrays.copyOfRange(packet, offset, offset + readU16BE(packet, offset - 4) - 8);
                            if (!engine.isInRootZone(extractDnsQueryName(query)))
                                dns.execute(() -> replies.offer(resolve(query, reply)));
                        } else if (reply != null) replies.offer(reply);
                    }
                }
                for (byte[] p; (p = replies.poll()) != null;) down += write(fd, p, p.length);
                for (int i = 0; i < 128; i++) {
                    int n = output(tun, packet);
                    if (n <= 0) break;
                    down += write(fd, packet, n);
                }
                long now = SystemClock.elapsedRealtime(), ms = now - last;
                if (ms >= 1000) {
                    String value = (up-prevUp)*1000/ms + "\t" + (down-prevDown)*1000/ms + "\t" + up + "\t" + down
                            + "\t" + (now-start)/1000 + "\t" + count(tun) + "\t" + paths();
                    main.post(() -> { if (worker == self && wanted) stats(value); });
                    last = now; prevUp = up; prevDown = down;
                }
            }
        } catch (Exception | LinkageError failure) {
            // Surface a fixed error code only. Transport data must never reach logs.
        } finally {
            dns.shutdownNow();
            if (tun != 0) destroy(tun);
            main.post(() -> { if (worker == self) finish(lease.valid() ? "error:vpn_io" : "error:expired"); });
        }
    }

    private static int write(FileDescriptor fd, byte[] p, int n) throws Exception {
        try { return Os.write(fd, p, 0, n); }
        catch (ErrnoException e) {
            if (e.errno == OsConstants.EAGAIN) return 0;
            throw e;
        }
    }

    // The app UID is excluded from the VPN. Bind explicitly as well to prevent recursion.
    private byte[] resolve(byte[] query, byte[] fallback) {
        try {
            ConnectivityManager cm = getSystemService(ConnectivityManager.class);
            Network net = cm.getActiveNetwork();
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            if (caps == null || !caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_NOT_VPN)) throw new IOException();
            byte[] answer;
            if (Build.VERSION.SDK_INT >= 29) {
                CompletableFuture<byte[]> result = new CompletableFuture<>();
                CancellationSignal cancel = new CancellationSignal();
                try {
                    DnsResolver.getInstance().rawQuery(net, query, 0, Runnable::run, cancel, new DnsResolver.Callback<byte[]>() {
                        public void onAnswer(byte[] bytes, int rcode) { result.complete(bytes); }
                        public void onError(DnsResolver.DnsException error) { result.completeExceptionally(error); }
                    });
                    answer = result.get(4, TimeUnit.SECONDS);
                } finally { cancel.cancel(); }
            } else {
                LinkProperties link = cm.getLinkProperties(net);
                if (link == null) throw new IOException();
                if (link.isPrivateDnsActive()) {
                    String host = extractDnsQueryName(query);
                    InetAddress[] addresses;
                    try { addresses = net.getAllByName(host); }
                    catch (UnknownHostException missing) { addresses = new InetAddress[0]; }
                    answer = addressReply(Arrays.copyOfRange(fallback,28,fallback.length), addresses);
                } else try (DatagramSocket socket = new DatagramSocket()) {
                    if (!protect(socket)) throw new IOException();
                    net.bindSocket(socket);
                    socket.connect(link.getDnsServers().get(0), 53);
                    socket.setSoTimeout(3000);
                    socket.send(new DatagramPacket(query, query.length));
                    DatagramPacket response = new DatagramPacket(new byte[65535], 65535);
                    socket.receive(response);
                    answer = Arrays.copyOf(response.getData(), response.getLength());
                    if (readU16BE(answer, 0) != readU16BE(query, 0)) throw new IOException();
                }
            }
            if (answer.length < 12 || answer.length > 65507 || (answer[2] & 128) == 0
                    || !extractDnsQueryName(query).equals(extractDnsQueryName(answer))) throw new IOException();
            answer[0] = query[0]; answer[1] = query[1];
            return wrapDnsReply(readU32BE(fallback, 16), readU16BE(fallback, 22), answer);
        } catch (Exception failure) {
            byte[] error = Arrays.copyOfRange(fallback, 28, fallback.length);
            error[2] &= ~4; error[3] = (byte)0x82;
            return wrapDnsReply(readU32BE(fallback, 16), readU16BE(fallback, 22), error);
        }
    }

    // API 28 has no rawQuery. Preserve Private DNS for A/AAAA via the network resolver.
    static byte[] addressReply(byte[] question, InetAddress[] addresses) throws IOException {
        int type = readU16BE(question, question.length-4);
        if (type != DNS_TYPE_A && type != DNS_TYPE_AAAA) throw new IOException();
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        DataOutputStream out = new DataOutputStream(bytes);
        question[2] &= ~4;
        question[3] = (byte)(addresses.length == 0 ? 0x83 : 0x80);
        out.write(question);
        int count = 0;
        for (InetAddress address : addresses) {
            byte[] raw = address.getAddress();
            if (raw.length != (type == DNS_TYPE_A ? 4 : 16)) continue;
            out.writeShort(0xc00c);
            out.writeShort(type);
            out.writeShort(DNS_CLASS_IN);
            out.writeInt(30);
            out.writeShort(raw.length);
            out.write(raw);
            if (++count == 32) break;
        }
        byte[] reply = bytes.toByteArray();
        writeU16BE(reply,6,count);
        return reply;
    }
}
