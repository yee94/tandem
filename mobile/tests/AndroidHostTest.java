package dev.yee94.tandem;

import java.io.*;
import java.util.Arrays;

/** Runs on a JVM with android.jar or via app_process with an absolute JNI library path. */
public final class AndroidHostTest {
    private static String request(String name, String arg, boolean success) {
        String[] response = {null};
        TandemAndroidBridge.call(null, name, arg, null, null, (ok, result) -> {
            if (ok != success || response[0] != null) throw new AssertionError(name);
            response[0] = result;
        });
        if (response[0] == null) throw new AssertionError(name);
        return response[0];
    }
    public static void main(String[] args) throws Exception {
        if (!request("tunnel.status", "", true).equals("stopped\tandroid\t0\t0\t0\t0\t0")) throw new AssertionError();
        String route = "nas.home\t198.18.0.33\tnas\t443\tlan\tpeer\talias";
        if (!request("tunnel.sync", route, true).equals("ok:1") || !route.equals(TandemAndroidBridge.routes)) throw new AssertionError();
        request("tunnel.sync", "bad\trow", false);
        request("tunnel.start", "home\tsplit", false);
        request("updater.apply", "https://example.org/app.apk\tsha256:abc", false);
        String[] event = {null};
        Runnable cancel = TandemAndroidBridge.listen((name, value) -> event[0] = name + "\t" + value);
        request("rd.open", "owner\tnas\t2\t800\t1280\t2\t0\t0\tpeer", false);
        if (!"rd.event\towner\tstate\tclosed\tunavailable".equals(event[0])) throw new AssertionError();
        cancel.run();
        byte[] question = {0,1,(byte)0x85,5,0,1,0,0,0,0,0,0,1,97,0,0,1,0,1};
        byte[] reply = TandemVpnService.addressReply(question, new java.net.InetAddress[]{
                java.net.InetAddress.getByAddress(new byte[]{1,2,3,4}), java.net.InetAddress.getByAddress(new byte[16])});
        if (reply[7] != 1 || SplitDnsEngine.readU32BE(reply,reply.length-4) != 0x01020304) throw new AssertionError();
        byte[] wire = {22,0,0,0,2,84,82,1,1,1,0,5,0,2,(byte)208,0,0,0,9,0,0,0,0,0,1,103};
        byte[] frame = TandemScreenSession.readPacket(new DataInputStream(new ByteArrayInputStream(wire)));
        if (TandemScreenSession.header(frame) != 9) throw new AssertionError();
        frame[20] = 2;
        try { TandemScreenSession.header(frame); throw new AssertionError(); } catch (IOException expected) {}
        for (byte[] invalid : new byte[][]{new byte[4], {2,0,16,0}, Arrays.copyOf(wire, 22)}) {
            try { TandemScreenSession.readPacket(new DataInputStream(new ByteArrayInputStream(invalid))); throw new AssertionError(); }
            catch (IOException expected) {}
        }
        if (args.length > 0) {
            System.load(args[0]);
            long tun = TandemAndroidBridge.create();
            if (tun == 0) throw new AssertionError();
            try {
                TandemAndroidBridge.refresh(null,0);
                TandemAndroidBridge.configure(tun,null,"",0);
                byte[] packet = new byte[1500];
                TandemAndroidBridge.input(tun,packet,20);
                if (TandemAndroidBridge.output(tun,packet) != 0 || TandemAndroidBridge.count(tun) != 0
                        || TandemAndroidBridge.screen("invalid","peer",0) != -1) throw new AssertionError();
            } finally { TandemAndroidBridge.destroy(tun); }
        }
        System.out.println("Android host and screen framing OK, JNI=" + (args.length > 0));
    }
}
