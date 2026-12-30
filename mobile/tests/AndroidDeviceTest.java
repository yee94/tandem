package dev.yee94.tandem;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Bitmap;
import android.os.*;
import android.util.Log;
import java.io.*;
import java.util.Arrays;
import static dev.yee94.tandem.TandemRemoteDesktopBridge.*;

/** Disposable emulator test activity. The build must supply libveinapp.so and a test-only manifest. */
public final class AndroidDeviceTest extends Activity {
    private TandemAndroidBridge.Reply consent;
    private Runnable unsubscribe;
    private java.util.function.Function<File, android.net.Uri> uriFor;
    private void ask(String name, String payload) {
        TandemAndroidBridge.call(this, name, payload, (intent, reply) -> {
            consent = reply;
            startActivityForResult(intent, 1);
        }, uriFor, (ok, value) -> Log.i("TandemDeviceTest", name + " " + ok + " " + value));
    }
    @Override protected void onActivityResult(int request, int result, Intent data) {
        if (request == 1) consent.finish(result == RESULT_OK, "");
    }
    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        System.loadLibrary("veinapp");
        if (getIntent().hasExtra("digest")) {
            uriFor = file -> new android.net.Uri.Builder().scheme("content").authority(getPackageName()+".vein.files")
                    .appendPath(file.getAbsolutePath()).build();
            ask("updater.apply", "https://localhost:18443/test.apk\tsha256:" + getIntent().getStringExtra("digest"));
            return;
        }
        unsubscribe = TandemAndroidBridge.listen((name, value) -> Log.i("TandemDeviceTest", name+" "+value));
        try {
            ParcelFileDescriptor[] pair = ParcelFileDescriptor.createSocketPair();
            current = new TandemScreenSession(this,"test",pair[0]);
            Stage view = new Stage(this);
            view.bind("test\t1\ttrackpad\t64\t64");
            setContentView(view);
            call(this,"rd.input","test\tright\t100\t200");
            new Thread(() -> screen(pair[1])).start();
        } catch (Exception e) { throw new AssertionError(e); }
        ask("transport.config",(System.currentTimeMillis()/1000+120) + "\nlocalhost\tpin\taccount\tissuer\tanchor\tlocal\t"
                + new String(new char[64]).replace('\0','0') + "\tsplit\npeer");
        ask("tunnel.sync","nas.tandem\t198.18.0.33\tnas\t80\tlan\tpeer\tmachine");
        ask("tunnel.start","tandem\tsplit");
    }
    private void screen(ParcelFileDescriptor peer) {
        try (ParcelFileDescriptor socket = peer) {
            DataOutputStream out = new DataOutputStream(new FileOutputStream(socket.getFileDescriptor()));
            DataInputStream in = new DataInputStream(new FileInputStream(socket.getFileDescriptor()));
            for (byte[] packet : encodeInput("right\t100\t200")) {
                if (!Arrays.equals(packet,TandemScreenSession.readPacket(in))) throw new AssertionError();
            }
            Log.i("TandemDeviceTest","input OK");
            ByteArrayOutputStream jpeg = new ByteArrayOutputStream();
            jpeg.write(1);
            Bitmap bitmap = Bitmap.createBitmap(64,64,Bitmap.Config.ARGB_8888);
            bitmap.eraseColor(0xff112244);
            bitmap.compress(Bitmap.CompressFormat.JPEG,90,jpeg);
            out.writeInt(Integer.reverseBytes(jpeg.size()));
            jpeg.writeTo(out);
            if (!Arrays.equals(TandemScreenSession.readPacket(in),new byte[]{16})) throw new AssertionError();
            if (Arrays.asList(getAssets().list("")).contains("frame.h264")) {
                ByteArrayOutputStream frame = new ByteArrayOutputStream();
                frame.write(new byte[]{2,84,82,1,1,1,0,0,64,0,64,0,0,0,1,0,0});
                try (InputStream data = getAssets().open("frame.h264")) {
                    byte[] buffer = new byte[4096];
                    for (int n; (n = data.read(buffer)) > 0;) frame.write(buffer,0,n);
                }
                out.writeInt(Integer.reverseBytes(frame.size()));
                frame.writeTo(out);
            }
            Thread.sleep(8000);
        } catch (Exception e) { throw new AssertionError(e); }
    }
    @Override protected void onDestroy() {
        if (unsubscribe == null) return;
        unsubscribe.run();
        disconnect(null);
        ask("transport.config", "");
        super.onDestroy();
    }
}
