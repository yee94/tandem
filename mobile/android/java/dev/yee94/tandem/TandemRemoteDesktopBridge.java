package dev.yee94.tandem;

import android.media.MediaCodec;
import android.media.MediaFormat;
import android.view.MotionEvent;
import android.view.Surface;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;

/**
 * Android Remote Desktop bridge for Tandem Mobile:
 * - Adaptive virtual display viewport sizing (byte-exact with Blood `transport/screen.blood` & Swift).
 * - Tandem `screen-v1` wire encoders (including `type=23` cursorMode host/local switching).
 * - Two-finger MotionEvent tracker for Trackpad scroll/pinch/right-click disambiguation.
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

    /**
     * Converts Android multi-touch MotionEvents into normalized two-finger TSV messages
     * consumed by Blood's `RdGestureEngine` (`two_down`, `two_move`, `two_up`).
     */
    public static final class TwoFingerTracker {
        private boolean active;

        public String onTouchEvent(MotionEvent event) {
            if (event == null) {
                return null;
            }
            int action = event.getActionMasked();
            int count = event.getPointerCount();
            if (action == MotionEvent.ACTION_POINTER_DOWN && count >= 2 && !active) {
                active = true;
                return format("two_down", event);
            }
            if (action == MotionEvent.ACTION_MOVE && active && count >= 2) {
                return format("two_move", event);
            }
            if (active && (action == MotionEvent.ACTION_POINTER_UP || action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL)) {
                boolean cancelled = action == MotionEvent.ACTION_CANCEL;
                if (cancelled || count <= 2) {
                    active = false;
                    return cancelled ? "two_up\t1" : "two_up\t0";
                }
            }
            return null;
        }

        private static String format(String tag, MotionEvent ev) {
            float x0 = ev.getX(0), y0 = ev.getY(0);
            float x1 = ev.getX(1), y1 = ev.getY(1);
            float mx = (x0 + x1) * 0.5f;
            float my = (y0 + y1) * 0.5f;
            float dist = (float) Math.max(1.0, Math.hypot(x0 - x1, y0 - y1));
            return tag + "\t" + mx + "\t" + my + "\t" + dist;
        }
    }

    /**
     * Minimal zero-copy H.264 MediaCodec decoder helper targeting a SurfaceView / TextureView.
     */
    public static final class H264SurfaceDecoder {
        private MediaCodec codec;

        public void start(Surface surface, int width, int height) throws IOException {
            stop();
            MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, Math.max(2, width), Math.max(2, height));
            codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
            codec.configure(format, surface, null, 0);
            codec.start();
        }

        public boolean feedAnnexB(byte[] nal, long ptsUs) {
            if (codec == null || nal == null || nal.length == 0) {
                return false;
            }
            int inIdx = codec.dequeueInputBuffer(0);
            if (inIdx < 0) {
                return false;
            }
            ByteBuffer buf = codec.getInputBuffer(inIdx);
            if (buf == null || buf.capacity() < nal.length) {
                return false;
            }
            buf.clear();
            buf.put(nal);
            codec.queueInputBuffer(inIdx, 0, nal.length, ptsUs, 0);
            MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
            int outIdx = codec.dequeueOutputBuffer(info, 0);
            while (outIdx >= 0) {
                codec.releaseOutputBuffer(outIdx, true);
                outIdx = codec.dequeueOutputBuffer(info, 0);
            }
            return true;
        }

        public void stop() {
            if (codec != null) {
                try {
                    codec.stop();
                } catch (IllegalStateException ignored) {
                }
                codec.release();
                codec = null;
            }
        }
    }
}
