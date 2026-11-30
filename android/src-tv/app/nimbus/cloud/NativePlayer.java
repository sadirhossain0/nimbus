package app.nimbus.cloud;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.pm.ActivityInfo;
import android.content.res.Configuration;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.view.Gravity;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.datasource.BaseDataSource;
import androidx.media3.datasource.DataSource;
import androidx.media3.datasource.DataSourceException;
import androidx.media3.datasource.DataSpec;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.IOException;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Nimbus TV's native player (window.NimbusPlayer): ExoPlayer draws the video on a surface behind the
 * (transparent) web page, which keeps showing its own controls. Plays what Android's decoders can
 * (HEVC, MKV, multiple audio tracks), unlike the WebView's video element.
 *
 * Bytes come from Telegram through the page: the player asks window.__nimbusRange(id, key, start, end),
 * the page answers rangeData(id, base64) — the same reader, cache and offline copies as the web player.
 */
public class NativePlayer implements HostListener {
    private static final int CHUNK = 1024 * 1024;
    private static final String PAGE_BG = "#0B0A10";

    private final Activity activity;
    private final WebView web;
    private final FrameLayout root;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final AtomicInteger nextId = new AtomicInteger(1);
    private final ConcurrentHashMap<Integer, Pending> pending = new ConcurrentHashMap<>();

    private ExoPlayer player;
    private FrameLayout frame; // black, fills the screen; the picture sits centred in it
    private SurfaceView surface;
    private float aspect = 0f;
    private int orientationBefore = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private int uiFlagsBefore = 0;
    private final View.OnLayoutChangeListener relayout = new View.OnLayoutChangeListener() {
        public void onLayoutChange(View v, int l, int t, int r, int b, int ol, int ot, int or, int ob) {
            if (r - l != or - ol || b - t != ob - ot) layoutSurface();
        }
    };
    private volatile String state = "{\"open\":false}";
    private volatile String error = null;
    private volatile int session = 0;

    private static class Pending {
        final CountDownLatch done = new CountDownLatch(1);
        byte[] data;
        String error;
    }

    public NativePlayer(Activity activity, WebView web, FrameLayout root) {
        this.activity = activity;
        this.web = web;
        this.root = root;
    }

    // ---- called by the page -------------------------------------------------------------

    @JavascriptInterface
    public boolean available() {
        return true;
    }

    /** Start playing a stored file. key: the page's file key; size: bytes; startSec: where to begin. */
    @JavascriptInterface
    public void open(final String key, final double size, final double startSec) {
        main.post(new Runnable() {
            public void run() {
                openNow(key, (long) size, (long) (startSec * 1000));
            }
        });
    }

    @JavascriptInterface
    public void play() {
        main.post(new Runnable() {
            public void run() {
                if (player != null) player.play();
                publish();
            }
        });
    }

    @JavascriptInterface
    public void pause() {
        main.post(new Runnable() {
            public void run() {
                if (player != null) player.pause();
                publish();
            }
        });
    }

    @JavascriptInterface
    public void seek(final double sec) {
        main.post(new Runnable() {
            public void run() {
                if (player != null) player.seekTo(Math.max(0, (long) (sec * 1000)));
                publish();
            }
        });
    }

    /** Switch to the audio track group with this index (as listed in state().audio). */
    @JavascriptInterface
    public void setAudio(final int group) {
        main.post(new Runnable() {
            public void run() {
                if (player == null) return;
                List<Tracks.Group> groups = player.getCurrentTracks().getGroups();
                if (group < 0 || group >= groups.size()) return;
                Tracks.Group g = groups.get(group);
                if (g.getType() != C.TRACK_TYPE_AUDIO) return;
                player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
                        .setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), 0))
                        .build());
                publish();
            }
        });
    }

    @JavascriptInterface
    public void close() {
        main.post(new Runnable() {
            public void run() {
                release();
            }
        });
    }

    /** Snapshot as JSON: open, pos, dur, buf (s), playing, buffering, ended, error, audio[], w, h. */
    @JavascriptInterface
    public String state() {
        return state;
    }

    @JavascriptInterface
    public void rangeData(int id, String base64) {
        Pending p = pending.remove(id);
        if (p == null) return;
        try {
            p.data = Base64.decode(base64, Base64.DEFAULT);
        } catch (IllegalArgumentException e) {
            p.error = "Bad data from the page";
        }
        p.done.countDown();
    }

    @JavascriptInterface
    public void rangeError(int id, String message) {
        Pending p = pending.remove(id);
        if (p == null) return;
        p.error = message == null ? "Read failed" : message;
        p.done.countDown();
    }

    // ---- player ---------------------------------------------------------------------------

    private void openNow(final String key, final long size, long startMs) {
        release();
        final int mySession = ++session;
        error = null;
        aspect = 0f;
        frame = new FrameLayout(activity);
        frame.setBackgroundColor(Color.BLACK);
        frame.setFocusable(false);
        surface = new SurfaceView(activity);
        surface.setFocusable(false);
        surface.setKeepScreenOn(true);
        frame.addView(surface, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT, Gravity.CENTER));
        frame.addOnLayoutChangeListener(relayout);
        root.addView(frame, 0, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.setBackgroundColor(Color.TRANSPARENT);
        enterFullscreen();

        DefaultRenderersFactory renderers = new DefaultRenderersFactory(activity).setEnableDecoderFallback(true);
        player = new ExoPlayer.Builder(activity, renderers)
                .setTrackSelector(new DefaultTrackSelector(activity))
                .setAudioAttributes(AudioAttributes.DEFAULT, true)
                .build();
        DataSource.Factory factory = new DataSource.Factory() {
            public DataSource createDataSource() {
                return new BridgeSource(key, size);
            }
        };
        player.setMediaSource(new ProgressiveMediaSource.Factory(factory)
                .createMediaSource(MediaItem.fromUri(Uri.parse("nimbus-stream://file/" + Uri.encode(key)))));
        player.setVideoSurfaceView(surface);
        player.addListener(new Player.Listener() {
            @Override
            public void onPlayerError(PlaybackException e) {
                error = e.getErrorCodeName() + (e.getMessage() != null ? ": " + e.getMessage() : "");
                publish();
            }

            @Override
            public void onTracksChanged(Tracks tracks) {
                publish();
            }

            @Override
            public void onVideoSizeChanged(VideoSize size) {
                if (size.width > 0 && size.height > 0) {
                    aspect = size.width * size.pixelWidthHeightRatio / size.height;
                    layoutSurface();
                    // Phones: turn sideways for wide videos (TVs are always landscape).
                    if (!isTv()) {
                        activity.setRequestedOrientation(aspect >= 1f
                                ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
                                : ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT);
                    }
                }
            }
        });
        player.prepare();
        if (startMs > 0) player.seekTo(startMs);
        player.setPlayWhenReady(true);
        tick(mySession);
    }

    private void tick(final int mySession) {
        if (mySession != session || player == null) return;
        publish();
        main.postDelayed(new Runnable() {
            public void run() {
                tick(mySession);
            }
        }, 250);
    }

    private void publish() {
        if (player == null) {
            state = "{\"open\":false}";
            return;
        }
        try {
            JSONObject o = new JSONObject();
            o.put("open", true);
            o.put("pos", player.getCurrentPosition() / 1000.0);
            long d = player.getDuration();
            o.put("dur", d == C.TIME_UNSET ? 0 : d / 1000.0);
            o.put("buf", player.getBufferedPosition() / 1000.0);
            o.put("playing", player.isPlaying());
            o.put("playWhenReady", player.getPlayWhenReady());
            o.put("buffering", player.getPlaybackState() == Player.STATE_BUFFERING);
            o.put("ended", player.getPlaybackState() == Player.STATE_ENDED);
            if (error != null) o.put("error", error);
            JSONArray audio = new JSONArray();
            List<Tracks.Group> groups = player.getCurrentTracks().getGroups();
            int n = 0;
            for (int i = 0; i < groups.size(); i++) {
                Tracks.Group g = groups.get(i);
                if (g.getType() != C.TRACK_TYPE_AUDIO) continue;
                n++;
                Format f = g.getTrackFormat(0);
                String label = f.label;
                if ((label == null || label.isEmpty()) && f.language != null && !"und".equals(f.language)) {
                    label = new Locale(f.language).getDisplayLanguage(Locale.ENGLISH);
                }
                if (label == null || label.isEmpty()) label = "Track " + n;
                JSONObject t = new JSONObject();
                t.put("i", i);
                t.put("label", label);
                t.put("lang", f.language == null ? "und" : f.language);
                t.put("sel", g.isSelected());
                t.put("ok", g.isTrackSupported(0));
                audio.put(t);
            }
            o.put("audio", audio);
            if (player.getVideoSize() != null) {
                o.put("w", player.getVideoSize().width);
                o.put("h", player.getVideoSize().height);
            }
            state = o.toString();
        } catch (Exception ignored) {
        }
    }

    /** Letterbox: the largest rectangle with the video's shape that fits the screen. */
    private void layoutSurface() {
        if (frame == null || surface == null || aspect <= 0f) return;
        int w = frame.getWidth();
        int h = frame.getHeight();
        if (w == 0 || h == 0) return;
        int vw = w;
        int vh = Math.round(w / aspect);
        if (vh > h) {
            vh = h;
            vw = Math.round(h * aspect);
        }
        surface.setLayoutParams(new FrameLayout.LayoutParams(vw, vh, Gravity.CENTER));
    }

    private boolean isTv() {
        UiModeManager m = (UiModeManager) activity.getSystemService(Context.UI_MODE_SERVICE);
        return m != null && m.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    /** The page's own full screen would cover the picture, so the player hides the bars itself. */
    @SuppressWarnings("deprecation")
    private void enterFullscreen() {
        View decor = activity.getWindow().getDecorView();
        orientationBefore = activity.getRequestedOrientation();
        uiFlagsBefore = decor.getSystemUiVisibility();
        decor.setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
    }

    @SuppressWarnings("deprecation")
    private void exitFullscreen() {
        activity.getWindow().getDecorView().setSystemUiVisibility(uiFlagsBefore);
        activity.setRequestedOrientation(orientationBefore);
    }

    private void release() {
        session++;
        if (player != null) {
            player.release();
            player = null;
        }
        if (frame != null) {
            frame.removeOnLayoutChangeListener(relayout);
            root.removeView(frame);
            frame = null;
            surface = null;
            exitFullscreen();
        }
        web.setBackgroundColor(Color.parseColor(PAGE_BG));
        for (Pending p : pending.values()) {
            p.error = "Closed";
            p.done.countDown();
        }
        pending.clear();
        state = "{\"open\":false}";
    }

    @Override
    public void onHostPause() {
        main.post(new Runnable() {
            public void run() {
                if (player != null) player.pause();
            }
        });
    }

    @Override
    public void onHostDestroy() {
        release();
    }

    // ---- bytes through the page ----------------------------------------------------------

    /** Blocks the loading thread until the page has read the range (or fails). */
    private byte[] readRange(String key, long start, long end) throws IOException {
        final int id = nextId.getAndIncrement();
        Pending p = new Pending();
        pending.put(id, p);
        final String js = "window.__nimbusRange&&window.__nimbusRange(" + id + "," + JSONObject.quote(key) + "," + start + "," + end + ")";
        main.post(new Runnable() {
            public void run() {
                web.evaluateJavascript(js, null);
            }
        });
        try {
            if (!p.done.await(60, TimeUnit.SECONDS)) {
                pending.remove(id);
                throw new IOException("Telegram took too long to answer");
            }
        } catch (InterruptedException e) {
            pending.remove(id);
            throw new java.io.InterruptedIOException();
        }
        if (p.error != null) throw new IOException(p.error);
        return p.data;
    }

    private class BridgeSource extends BaseDataSource {
        private final String key;
        private final long size;
        private Uri uri;
        private long pos;
        private long remaining;
        private byte[] buf;
        private int bufPos;
        private boolean opened;

        BridgeSource(String key, long size) {
            super(true);
            this.key = key;
            this.size = size;
        }

        @Override
        public long open(DataSpec spec) throws IOException {
            uri = spec.uri;
            transferInitializing(spec);
            pos = spec.position;
            if (pos > size) throw new DataSourceException(PlaybackException.ERROR_CODE_IO_READ_POSITION_OUT_OF_RANGE);
            remaining = spec.length != C.LENGTH_UNSET ? Math.min(spec.length, size - pos) : size - pos;
            buf = null;
            bufPos = 0;
            opened = true;
            transferStarted(spec);
            return remaining;
        }

        @Override
        public int read(byte[] target, int offset, int length) throws IOException {
            if (length == 0) return 0;
            if (remaining <= 0) return C.RESULT_END_OF_INPUT;
            if (buf == null || bufPos >= buf.length) {
                long want = Math.min(remaining, CHUNK);
                buf = readRange(key, pos, pos + want);
                bufPos = 0;
                if (buf == null || buf.length == 0) return C.RESULT_END_OF_INPUT;
            }
            int n = (int) Math.min(Math.min(length, buf.length - bufPos), remaining);
            System.arraycopy(buf, bufPos, target, offset, n);
            bufPos += n;
            pos += n;
            remaining -= n;
            bytesTransferred(n);
            return n;
        }

        @Override
        public Uri getUri() {
            return uri;
        }

        @Override
        public void close() {
            buf = null;
            if (opened) {
                opened = false;
                transferEnded();
            }
        }
    }
}
