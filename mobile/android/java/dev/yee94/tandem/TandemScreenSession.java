package dev.yee94.tandem;

import android.content.*;
import android.graphics.*;
import android.media.*;
import android.os.*;
import android.system.Os;
import android.system.OsConstants;
import android.view.Surface;
import java.io.*;
import java.nio.*;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.*;
import static dev.yee94.tandem.TandemRemoteDesktopBridge.*;

/** One screen-v1 socket. Ordered writes never block the UI or the video reader. */
final class TandemScreenSession {
    final String owner;
    Stage stage;
    private final ParcelFileDescriptor socket;
    private final ClipboardManager board;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayBlockingQueue<byte[]> writes = new ArrayBlockingQueue<>(256);
    private final Thread writer = new Thread(this::writeLoop, "tandem-input");
    private volatile boolean stopped;
    private Surface surface;
    private MediaCodec codec;
    private HandlerThread callbacks;
    private final BlockingQueue<Integer> inputs = new LinkedBlockingQueue<>();
    private int width, height;
    private long sequence;
    private boolean waiting;
    private String lastVideo;
    private int serial;
    private long deadline;
    private ByteBuffer clipboard;

    static TandemScreenSession connect(Context context, String owner, String peer) throws IOException {
        TandemAndroidBridge.Lease lease = TandemAndroidBridge.lease;
        if (!lease.valid()) throw new IOException();
        int fd = TandemAndroidBridge.screen(lease.config, peer, lease.expires);
        if (fd < 0) throw new IOException();
        return new TandemScreenSession(context, owner, ParcelFileDescriptor.adoptFd(fd));
    }

    TandemScreenSession(Context context, String owner, ParcelFileDescriptor socket) {
        this.owner = owner;
        board = context.getSystemService(ClipboardManager.class);
        this.socket = socket;
        writer.start();
    }

    void start(Stage view) {
        if (stage != null) return;
        stage = view;
        surface = new Surface(view.video.getSurfaceTexture());
        new Thread(this::readLoop, "tandem-screen").start();
    }

    void stop() {
        stop(null);
    }

    void stop(byte[] finalPacket) {
        if (stage != null) stage.jpeg.setImageDrawable(null);
        if (finalPacket != null) {
            writes.clear();
            writes.offer(finalPacket);
            stopped = true;
            return;
        }
        stopped = true;
        writer.interrupt();
        closeSocket();
    }

    private void closeSocket() {
        try { Os.shutdown(socket.getFileDescriptor(), OsConstants.SHUT_RDWR); } catch (Exception ignored) {}
        try { socket.close(); } catch (IOException ignored) {}
    }

    private void fail(String reason) {
        main.post(() -> { if (current == this) disconnect(reason); });
    }

    void send(byte[] packet) {
        if (!stopped && !writes.offer(packet)) fail("backpressure");
    }

    private void writeLoop() {
        try {
            DataOutputStream out = new DataOutputStream(new BufferedOutputStream(new FileOutputStream(socket.getFileDescriptor())));
            while (!stopped || !writes.isEmpty()) {
                byte[] packet = stopped ? writes.poll() : writes.take();
                if (packet == null) break;
                out.writeInt(Integer.reverseBytes(packet.length));
                out.write(packet);
                out.flush();
                if (stopped) break;
            }
        } catch (Exception e) { if (!stopped) fail("disconnected"); }
        finally {
            if (stopped) closeSocket();
        }
    }

    static byte[] readPacket(DataInputStream in) throws IOException {
        int n = Integer.reverseBytes(in.readInt());
        if (n < 1 || n > 1048577) throw new IOException();
        byte[] packet = new byte[n];
        in.readFully(packet);
        return packet;
    }

    private void readLoop() {
        try {
            DataInputStream in = new DataInputStream(new FileInputStream(socket.getFileDescriptor()));
            while (!stopped) {
                byte[] packet = readPacket(in);
                switch (packet[0]) {
                    case 1: jpeg(packet); break;
                    case 2: h264(packet); break;
                    case 21: main.post(() -> receive(packet)); break;
                    default: throw new IOException();
                }
            }
        } catch (EOFException e) { fail("disconnected"); }
        catch (Exception e) { fail("decode"); }
        finally {
            if (codec != null) codec.release();
            if (callbacks != null) callbacks.quitSafely();
            surface.release();
        }
    }

    private void video(int w, int h, String format) {
        String description = owner + "\tvideo\t" + w + "\t" + h + "\t" + format;
        if (!description.equals(lastVideo)) {
            lastVideo = description;
            TandemAndroidBridge.emit("rd.event", description);
        }
    }

    private void jpeg(byte[] b) throws IOException {
        if (b.length < 5 || b.length > 524289 || b[1] != -1 || b[2] != -40) throw new IOException();
        BitmapFactory.Options bounds = new BitmapFactory.Options();
        bounds.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(b, 1, b.length-1, bounds);
        dimensions(bounds.outWidth, bounds.outHeight);
        Bitmap image = BitmapFactory.decodeByteArray(b, 1, b.length-1);
        if (image == null) throw new IOException();
        main.post(() -> {
            if (current != this) return;
            stage.jpeg.setImageBitmap(image);
            video(image.getWidth(), image.getHeight(), "jpeg");
            send(new byte[]{16});
        });
    }

    private static void dimensions(int w, int h) throws IOException {
        if (w < 1 || w > 4096 || h < 1 || h > 4096) throw new IOException();
    }

    static long header(byte[] b) throws IOException {
        if (b.length < 22 || b[0] != 2 || b[1] != 84 || b[2] != 82 || b[3] != 1 || b[4] != 1
                || (b[5] & 255) > 7 || ByteBuffer.wrap(b).getInt(17) != 1) throw new IOException();
        dimensions(SplitDnsEngine.readU16BE(b,7), SplitDnsEngine.readU16BE(b,9));
        return SplitDnsEngine.readU32BE(b,11) & 0xffffffffL;
    }

    private void h264(byte[] b) throws Exception {
        long seq = header(b);
        if (seq <= sequence) return;
        int w = SplitDnsEngine.readU16BE(b,7), h = SplitDnsEngine.readU16BE(b,9);
        boolean key = (b[5] & 1) != 0;
        if (!key && (waiting || seq != sequence + 1 || width != w || height != h)) {
            if (!waiting) send(new byte[]{17});
            waiting = true;
            return;
        }
        waiting = false;
        sequence = seq;
        if (width != w || height != h) decoder(w,h);
        Integer index = inputs.poll(3, TimeUnit.SECONDS);
        if (index == null || stopped) throw new IOException();
        ByteBuffer buf = codec.getInputBuffer(index);
        if (buf == null || buf.capacity() < b.length-17) throw new IOException();
        buf.clear();
        buf.put(b,17,b.length-17);
        codec.queueInputBuffer(index,0,b.length-17,System.nanoTime()/1000,key ? MediaCodec.BUFFER_FLAG_KEY_FRAME : 0);
    }

    private volatile MediaCodec active;
    private volatile int renderedWidth, renderedHeight;
    private void decoder(int w, int h) throws IOException {
        active = null;
        if (codec != null) codec.release();
        if (callbacks == null) {
            callbacks = new HandlerThread("tandem-decoder");
            callbacks.start();
        }
        inputs.clear();
        width = w; height = h;
        MediaFormat format = MediaFormat.createVideoFormat(MediaFormat.MIMETYPE_VIDEO_AVC, w,h);
        format.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE,1048577);
        codec = MediaCodec.createDecoderByType(MediaFormat.MIMETYPE_VIDEO_AVC);
        active = codec;
        codec.setCallback(new MediaCodec.Callback() {
            public void onInputBufferAvailable(MediaCodec c,int index) { if (active == c) inputs.offer(index); }
            public void onError(MediaCodec c, MediaCodec.CodecException e) { if (active == c) fail("decode"); }
            public void onOutputFormatChanged(MediaCodec c,MediaFormat f) {
                if (active == c) main.post(() -> { if (current == TandemScreenSession.this) stage.aspect(w,h); });
            }
            public void onOutputBufferAvailable(MediaCodec c,int index,MediaCodec.BufferInfo info) {
                if (active != c || stopped) return;
                try {
                    renderedWidth = w; renderedHeight = h;
                    c.releaseOutputBuffer(index,true);
                } catch (IllegalStateException ex) { if (active == c) fail("decode"); }
            }
        }, new Handler(callbacks.getLooper()));
        codec.configure(format,surface,null,0);
        codec.start();
    }

    // TextureView notifies after consuming a real decoder output, including a lone first IDR.
    void rendered() {
        if (renderedWidth <= 0 || renderedHeight <= 0) return;
        stage.jpeg.setImageDrawable(null);
        video(renderedWidth,renderedHeight,"h264");
    }

    void clipboard(String args) {
        serial++;
        clipboard = null;
        deadline = 0;
        if (args.startsWith("copy\t")) {
            deadline = SystemClock.elapsedRealtime()+10000;
            send(ByteBuffer.allocate(7).order(ByteOrder.LITTLE_ENDIAN).put(new byte[]{20,8,8}).putInt(serial).array());
            send(new byte[]{12,0,8,8,0});
        } else if (args.startsWith("paste\t")) {
            ClipData data = board.getPrimaryClip();
            if (data == null || data.getItemCount() == 0 || data.getItemAt(0).getText() == null) return;
            byte[] bytes = data.getItemAt(0).getText().toString().getBytes(StandardCharsets.UTF_8);
            if (bytes.length > 65536) throw new IllegalArgumentException();
            for (int i = 0; i < bytes.length; i += 49152) {
                int n = Math.min(49152,bytes.length-i);
                send(ByteBuffer.allocate(n+15).order(ByteOrder.LITTLE_ENDIAN).put(new byte[]{21,0,8})
                        .putInt(serial).putInt(bytes.length).putInt(i).put(bytes,i,n).array());
            }
        }
    }
    private void receive(byte[] b) {
        if (current != this || deadline <= SystemClock.elapsedRealtime() || b.length <= 15 || b.length > 49167
                || b[1] != 0 || b[2] != 0) return;
        ByteBuffer packet = ByteBuffer.wrap(b).order(ByteOrder.LITTLE_ENDIAN);
        int size = packet.getInt(7), offset = packet.getInt(11);
        if (packet.getInt(3) != serial || size <= 0 || size > 65536) return;
        if (offset == 0) clipboard = ByteBuffer.allocate(size);
        if (clipboard == null || clipboard.capacity() != size || offset != clipboard.position() || b.length-15 > clipboard.remaining()) return;
        clipboard.put(b,15,b.length-15);
        if (!clipboard.hasRemaining()) {
            deadline = 0;
            try { board.setPrimaryClip(ClipData.newPlainText("Tandem",new String(clipboard.array(),StandardCharsets.UTF_8))); }
            catch (SecurityException ignored) {}
        }
    }
}
