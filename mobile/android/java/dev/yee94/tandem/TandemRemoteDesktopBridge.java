package dev.yee94.tandem;

import android.content.Context;
import android.graphics.SurfaceTexture;
import android.view.Gravity;
import android.view.TextureView;
import android.widget.FrameLayout;
import android.widget.ImageView;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;

/**
 * Android Remote Desktop bridge for Tandem Mobile:
 * - Adaptive virtual display viewport sizing (byte-exact with Blood `transport/screen.blood` & Swift).
 * - Tandem `screen-v1` wire encoders (including `type=23` cursorMode host/local switching).
 * - Vein forwards two-finger gestures to Blood's trackpad engine.
 * - Low-latency MediaCodec H.264 hardware decoder helper (pure Android API 28+, zero external deps).
 */
public final class TandemRemoteDesktopBridge {
    public static final int DEVICE_DESKTOP = 0;
    public static final int DEVICE_TABLET = 1;
    public static final int DEVICE_PHONE = 2;

    public static final int QUALITY_AUTO = 0;
    public static final int QUALITY_HIGH = 1;
    public static final int QUALITY_SAVER = 2;

    public static final int CURSOR_HOST = 0;
    public static final int CURSOR_LOCAL = 1;

    private TandemRemoteDesktopBridge() {}

    public static final class Viewport {
        public final int width;
        public final int height;
        public final int scale;
        public final int pixelsW;
        public final int pixelsH;

        public Viewport(int width, int height, int scale, int pixelsW, int pixelsH) {
            this.width = width;
            this.height = height;
            this.scale = scale;
            this.pixelsW = pixelsW;
            this.pixelsH = pixelsH;
        }
    }

    private static int clampEven(int n, int lo, int hi) {
        if (n < lo) return lo;
        if (n > hi) return hi;
        return n - (n % 2);
    }

    /**
     * Byte-exact parity with `transport.viewport` and `rd_recommended_viewport`.
     */
    public static Viewport computeViewport(int device, int width, int height, int scaleX100, int quality) {
        int w = clampEven(width, 1024, 3840);
        int h = clampEven(height, 640, 2160);
        int bw = (quality == QUALITY_SAVER) ? 1920 : ((quality == QUALITY_HIGH && device == DEVICE_DESKTOP) ? 3840 : 2560);
        int bh = (quality == QUALITY_SAVER) ? 1080 : ((quality == QUALITY_HIGH && device == DEVICE_DESKTOP) ? 2160 : (device == DEVICE_TABLET ? 1600 : 1440));
        if (device == DEVICE_TABLET) {
            w = clampEven(width, 1024, 2048);
            h = clampEven(height, 768, 1536);
        } else if (device == DEVICE_PHONE) {
            int x = clampEven(width, 2, 16384);
            int y = clampEven(height, 2, 16384);
            if (x >= y) {
                w = clampEven((720 * x + y / 2) / y, 1080, 1280);
                h = 720;
            } else {
                w = 800;
                h = clampEven((800 * y + x / 2) / x, 1080, 1280);
                bw = (quality == QUALITY_SAVER) ? 1080 : 1600;
                bh = (quality == QUALITY_SAVER) ? 1920 : 2560;
            }
        }
        int factor = (scaleX100 >= 150 && (device != DEVICE_DESKTOP || (w <= 2560 && h <= 1440))) ? 2 : 1;
        int pw = w * factor;
        int ph = h * factor;
        if (pw > bw) {
            ph = clampEven((int) ((long) ph * bw / pw), 2, bh * 4);
            pw = bw;
        }
        if (ph > bh) {
            pw = clampEven((int) ((long) pw * bh / ph), 2, bw);
            ph = bh;
        }
        return new Viewport(w, h, factor, pw, ph);
    }

    private static void putU32LE(byte[] out, int off, int value) {
        out[off] = (byte) (value & 0xFF);
        out[off + 1] = (byte) ((value >>> 8) & 0xFF);
        out[off + 2] = (byte) ((value >>> 16) & 0xFF);
        out[off + 3] = (byte) ((value >>> 24) & 0xFF);
    }

    public static byte[] encodeResize(int device, int scale, int quality, int width, int height) {
        byte[] b = new byte[12];
        b[0] = 10;
        b[1] = (byte) Math.max(0, Math.min(2, device));
        b[2] = (byte) Math.max(1, Math.min(4, scale));
        b[3] = (byte) Math.max(0, Math.min(2, quality));
        putU32LE(b, 4, Math.max(1, width));
        putU32LE(b, 8, Math.max(1, height));
        return b;
    }

    public static byte[] encodePointer(int action, int button, int mods, int nx, int ny) {
        byte[] b = new byte[12];
        b[0] = 11;
        b[1] = (byte) Math.max(0, Math.min(2, action));
        b[2] = (byte) Math.max(0, Math.min(2, button));
        b[3] = (byte) (mods & 31);
        putU32LE(b, 4, Math.max(0, Math.min(65535, nx)));
        putU32LE(b, 8, Math.max(0, Math.min(65535, ny)));
        return b;
    }

    public static byte[] encodeScroll(int mods, int dx, int dy, int nx, int ny) {
        byte[] b = new byte[12];
        b[0] = 13;
        b[1] = (byte) (mods & 31);
        b[2] = (byte) Math.max(-127, Math.min(127, dx));
        b[3] = (byte) Math.max(-127, Math.min(127, dy));
        putU32LE(b, 4, Math.max(0, Math.min(65535, nx)));
        putU32LE(b, 8, Math.max(0, Math.min(65535, ny)));
        return b;
    }

    public static byte[] encodeText(String text) {
        byte[] utf8 = (text == null ? "" : text).getBytes(StandardCharsets.UTF_8);
        byte[] b = new byte[1 + utf8.length];
        b[0] = 14;
        System.arraycopy(utf8, 0, b, 1, utf8.length);
        return b;
    }

    public static byte[] encodeCursorMode(boolean localCursor) {
        return new byte[]{23, (byte) (localCursor ? CURSOR_LOCAL : CURSOR_HOST)};
    }

    public static byte[] encodeRelease() {
        return new byte[]{15};
    }

    private static int num(String[] f, int i) { return Integer.parseInt(f[i]); }

    public static byte[][] encodeInput(String tsv) {
        String[] f = tsv.split("\t", -1);
        ArrayList<byte[]> out = new ArrayList<>();
        switch (f[0]) {
            case "move": case "down": case "up": case "click": case "right":
                int x = num(f,1), y = num(f,2);
                int button = f[0].equals("right") ? 2 : f.length > 3 ? num(f,3) : 0;
                if (f[0].equals("move")) out.add(encodePointer(0,0,0,x,y));
                else {
                    if (!f[0].equals("up")) out.add(encodePointer(1,button,0,x,y));
                    if (!f[0].equals("down")) out.add(encodePointer(2,button,0,x,y));
                }
                break;
            case "scroll": out.add(encodeScroll(0,num(f,1),num(f,2),num(f,3),num(f,4))); break;
            case "key":
                int code = num(f,1), mods = num(f,2);
                if (code < 0 || code > 127 || mods < 0 || mods > 31) throw new IllegalArgumentException();
                out.add(new byte[]{12,1,(byte)code,(byte)mods,0});
                out.add(new byte[]{12,0,(byte)code,(byte)mods,0}); break;
            case "text":
                if (tsv.length() > 65541) throw new IllegalArgumentException();
                for (int i = 5; i < tsv.length();) {
                    int end = Math.min(i + 1024, tsv.length());
                    if (end < tsv.length() && Character.isHighSurrogate(tsv.charAt(end-1))) end--;
                    out.add(encodeText(tsv.substring(i, end)));
                    i = end;
                }
                break;
            case "release": out.add(encodeRelease()); break;
            case "resize": out.add(encodeResize(num(f,1),num(f,4),num(f,5),num(f,2),num(f,3))); break;
            case "cursor_mode": case "cursor": out.add(encodeCursorMode(num(f,1) == 1)); break;
            case "keyframe": out.add(new byte[]{17}); break;
            case "zoomed": out.add(new byte[]{18, (byte)(num(f,1) == 1 ? 1 : 0)}); break;
            case "wake": out.add(new byte[]{19}); break;
            default: throw new IllegalArgumentException();
        }
        return out.toArray(new byte[0][]);
    }

    static TandemScreenSession current;
    private static Stage stage;
    static void disconnect(String reason) {
        disconnect(reason, null);
    }

    static void disconnect(String reason, byte[] finalPacket) {
        TandemScreenSession session = current;
        if (session == null) return;
        current = null;
        session.stop(finalPacket);
        if (reason != null) TandemAndroidBridge.emit("rd.event", session.owner + "\tstate\tclosed\t" + reason);
    }

    static void call(Context context, String name, String text) throws Exception {
        int sep = text.indexOf('\t');
        String owner = sep < 0 ? text : text.substring(0, sep);
        String args = sep < 0 ? "" : text.substring(sep+1);
        if (name.equals("rd.open")) {
            disconnect(null);
            try {
                String[] f = text.split("\t", -1);
                if (f.length != 9 || owner.isEmpty() || f[8].isEmpty()) throw new IllegalArgumentException();
                byte[] size = encodeResize(num(f,2), num(f,5), num(f,6), num(f,3), num(f,4));
                current = TandemScreenSession.connect(context.getApplicationContext(), owner, f[8]);
                current.send(size);
                current.send(encodeCursorMode(f[7].equals("1")));
                if (stage != null) stage.attach();
            } catch (Exception | LinkageError failure) {
                disconnect(null);
                TandemAndroidBridge.emit("rd.event", owner + "\tstate\tclosed\tunavailable");
                throw failure;
            }
            return;
        }
        if (current == null || !current.owner.equals(owner)) return;
        if (name.equals("rd.close")) {
            byte[] finalPacket = ("0".equals(args) || "1".equals(args))
                ? new byte[]{27, (byte) ("1".equals(args) ? 1 : 0)}
                : null;
            disconnect(null, finalPacket);
            return;
        }
        if (name.equals("rd.clipboard")) { current.clipboard(args); return; }
        String command = name.equals("rd.input") ? args : name.substring(3) + "\t" + args;
        for (byte[] packet : encodeInput(command)) current.send(packet);
    }

    /** Vein lays this out below its transparent gesture canvas. */
    public static final class Stage extends FrameLayout implements TextureView.SurfaceTextureListener {
        final TextureView video;
        final ImageView jpeg;
        private String owner = "";
        public static Stage forCanvas(android.view.View view) {
            return current != null && current.stage != null && current.stage.getParent() == view.getParent()
                    ? current.stage : null;
        }
        private int width, height;
        public Stage(Context context) {
            super(context);
            video = new TextureView(context);
            video.setSurfaceTextureListener(this);
            addView(video);
            jpeg = new ImageView(context);
            jpeg.setScaleType(ImageView.ScaleType.FIT_CENTER);
            addView(jpeg);
        }
        public void bind(String config) {
            owner = config.split("\t", 2)[0];
            attach();
        }
        void attach() {
            if (!isAttachedToWindow()) return;
            stage = this;
            if (current != null && current.owner.equals(owner) && video.isAvailable()) current.start(this);
        }
        void aspect(int w, int h) {
            width = w; height = h;
            float scale = Math.min(getWidth()/(float)w, getHeight()/(float)h);
            if (scale > 0) video.setLayoutParams(new LayoutParams(Math.round(w*scale), Math.round(h*scale), Gravity.CENTER));
        }
        @Override protected void onSizeChanged(int w,int h,int oldW,int oldH) {
            if (width > 0) aspect(width,height);
        }
        @Override protected void onAttachedToWindow() { super.onAttachedToWindow(); attach(); }
        @Override protected void onDetachedFromWindow() {
            if (stage == this) stage = null;
            super.onDetachedFromWindow();
        }
        public void onSurfaceTextureAvailable(SurfaceTexture t,int w,int h) { attach(); }
        public void onSurfaceTextureSizeChanged(SurfaceTexture t,int w,int h) {}
        public void onSurfaceTextureUpdated(SurfaceTexture t) {
            if (current != null && current.stage == this) current.rendered();
        }
        public boolean onSurfaceTextureDestroyed(SurfaceTexture t) {
            if (current != null && current.stage == this) disconnect("surface");
            return true;
        }
    }
}
