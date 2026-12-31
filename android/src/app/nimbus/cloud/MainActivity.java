package app.nimbus.cloud;

import android.app.Activity;
import android.content.ClipData;
import android.content.ComponentName;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.database.Cursor;
import android.graphics.Color;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.os.Environment;
import android.os.SystemClock;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.util.Log;
import android.view.HapticFeedbackConstants;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/**
 * Hosts the Nimbus web app (bundled in assets/www) in a WebView and adds what a
 * browser tab can't do inside an app: file picking, saving downloads, full-screen
 * video, fingerprint unlock and receiving files from Android's Share menu.
 *
 * The app is served from https://appassets.androidplatform.net (a reserved domain
 * that never hits the network) so it runs as a secure origin with a service worker.
 */
public class MainActivity extends Activity {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String HOME = "https://" + HOST + "/index.html";
    /** When the page's process last ended by itself (see onRenderProcessGone); it outlives this screen. */
    private static long pageGoneAt;
    private static final String SHARED_PREFIX = "/__android_shared/";
    private static final int PICK_FILES = 1;
    private static final int SNAP = 31;
    /**
     * What this app offers the page (bridge calls, served paths, bundled engines). Raise it, and
     * "nativeLevel" in package.json with it, for ANY change to the Java or the engines that people must
     * get: after an update over the air the page reports the new version, so a change here that keeps
     * the same level never reaches them. A release whose level is above what an installed app has comes
     * as a new APK instead. Keep it in step with NATIVE_LEVEL in desktop/main.js.
     */
    static final int NATIVE_LEVEL = 6;
    /** New screens over the air (WebUpdate.java). */
    private WebUpdate screens;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private final Runnable watchdog = new Runnable() {
        @Override
        public void run() {
            // The new screens never said they started: back to the ones before.
            if (screens == null || !screens.onTrial()) return;
            screens.rollback();
            if (web != null) web.reload();
            main.postDelayed(this, 45000);
        }
    };

    private WebView web;
    private FrameLayout root;
    private ValueCallback<Uri[]> fileCallback;
    /** Uploads or other long jobs are running, and whether the app is in front. */
    private boolean working;
    private boolean onScreen;
    /** Where the photo being taken for the scanner goes. */
    private Uri snapUri;
    private View customView;
    private WebChromeClient.CustomViewCallback customViewCallback;
    private int orientationBefore = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED;
    private volatile String fullscreenOrientation = "landscape";
    private volatile boolean lightBars = false;
    private HostListener host;
    private CameraRoll camera;

    private final Map<String, Uri> sharedUris = new HashMap<>();
    private final Map<String, byte[]> sharedTexts = new HashMap<>();
    private final List<JSONObject> pendingShares = new ArrayList<>();
    /** A screen to open, from a notification ("backup-health"); the page takes it with takeOpen(). */
    private volatile String pendingOpen;
    private static final int ASK_NOTIFY = 4102;
    private final Map<String, Download> downloads = new HashMap<>();

    private static class Download {
        Uri uri;
        File file;
        OutputStream out;
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        root = new FrameLayout(this);
        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#0F1318"));
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setAllowFileAccess(false);
        s.setSupportMultipleWindows(false);
        s.setUserAgentString(s.getUserAgentString() + " NimbusAndroid/1.0");

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serve(request.getUrl(), request.getRequestHeaders());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (HOST.equals(u.getHost())) return false;
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, u)); // e.g. my.telegram.org opens in the browser
                } catch (Exception ignored) {
                }
                return true;
            }

            /** The page's own process ended: it crashed, or Android needed its memory. Without this the whole app closes. */
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                long now = SystemClock.elapsedRealtime();
                boolean again = pageGoneAt != 0 && now - pageGoneAt < 20000;
                Log.w("Nimbus", "The page's process ended (" + (detail.didCrash() ? "crash" : "memory") + ")" + (again ? " again" : ""));
                pageGoneAt = now;
                // One that keeps ending can't be helped by starting it over and over.
                if (again) return false;
                if (view == web && !isFinishing()) recreate();
                return true;
            }
        });
        if (Build.VERSION.SDK_INT >= 24) {
            // Requests made by the service worker itself (its script, cached app files).
            ServiceWorkerController.getInstance().setServiceWorkerClient(new ServiceWorkerClient() {
                @Override
                public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                    return serve(request.getUrl(), request.getRequestHeaders());
                }
            });
        }
        web.setWebChromeClient(new Chrome());
        camera = new CameraRoll(this, web);
        web.addJavascriptInterface(new Bridge(), "NimbusAndroid");
        // Nimbus TV only: the native video player (its class is only in that app).
        boolean tvApp = false;
        try {
            Object np = Class.forName("app.nimbus.cloud.NativePlayer")
                    .getConstructor(Activity.class, WebView.class, FrameLayout.class).newInstance(this, web, root);
            web.addJavascriptInterface(np, "NimbusPlayer");
            tvApp = true;
            if (np instanceof HostListener) host = (HostListener) np;
        } catch (Throwable ignored) {
            // Nimbus: no native player
        }
        handleShareIntent(getIntent());
        takeOpenExtra(getIntent());
        startScreens(tvApp);
        web.loadUrl(HOME);
    }

    // ---- serving the bundled app ------------------------------------------------

    /** Puts newly downloaded screens in place (or rolls back ones that never started). Never stops the app. */
    private void startScreens(boolean tv) {
        try {
            String version = getPackageManager().getPackageInfo(getPackageName(), 0).versionName;
            screens = new WebUpdate(new File(getFilesDir(), "screens-update"), tv ? "sadirhossain0/nimbus-tv" : "sadirhossain0/nimbus",
                    tv, NATIVE_LEVEL, version, null);
            screens.boot();
            if (screens.onTrial()) main.postDelayed(watchdog, 45000);
        } catch (Throwable e) {
            screens = null;
        }
    }

    /** A file of the app from the new screens (over the air), else from the APK. */
    private InputStream appFile(String path) throws IOException {
        File f = screens != null ? screens.file(path) : null;
        if (f != null) return new java.io.FileInputStream(f);
        return getAssets().open("www" + path);
    }

    private WebResourceResponse serve(Uri url, Map<String, String> requestHeaders) {
        if (url == null || !HOST.equals(url.getHost())) return null;
        String path = url.getPath();
        if (path == null || path.isEmpty() || path.equals("/")) path = "/index.html";
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-cache");
        try {
            if (path.startsWith(SHARED_PREFIX)) {
                String token = path.substring(SHARED_PREFIX.length());
                byte[] text;
                Uri src;
                synchronized (pendingShares) {
                    text = sharedTexts.get(token);
                    src = sharedUris.get(token);
                }
                if (text != null) {
                    return new WebResourceResponse("text/plain", "utf-8", 200, "OK", headers, new ByteArrayInputStream(text));
                }
                if (src == null) return notFound(headers);
                String type = getContentResolver().getType(src);
                InputStream in = getContentResolver().openInputStream(src);
                return new WebResourceResponse(type != null ? type : "application/octet-stream", null, 200, "OK", headers, in);
            }
            if (path.startsWith(CameraRoll.PREFIX)) {
                // Camera backup reads a photo or video (in pieces, with Range).
                WebResourceResponse r = camera.serve(path, requestHeaders, headers);
                return r != null ? r : notFound(headers);
            }
            if (path.startsWith("/__stream/")) return null; // answered by the service worker
            InputStream in = appFile(path);
            String mime = mimeFor(path);
            boolean text = mime.startsWith("text/") || mime.endsWith("json") || mime.endsWith("javascript") || mime.endsWith("+xml");
            return new WebResourceResponse(mime, text ? "utf-8" : null, 200, "OK", headers, in);
        } catch (IOException | SecurityException e) {
            return notFound(headers);
        }
    }

    private static WebResourceResponse notFound(Map<String, String> headers) {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", headers, new ByteArrayInputStream(new byte[0]));
    }

    private static String mimeFor(String path) {
        String p = path.toLowerCase();
        if (p.endsWith(".html")) return "text/html";
        if (p.endsWith(".js") || p.endsWith(".mjs")) return "text/javascript";
        if (p.endsWith(".css")) return "text/css";
        if (p.endsWith(".json")) return "application/json";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        if (p.endsWith(".svg")) return "image/svg+xml";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".jpg") || p.endsWith(".jpeg")) return "image/jpeg";
        if (p.endsWith(".wasm")) return "application/wasm";
        if (p.endsWith(".woff2")) return "font/woff2";
        return "application/octet-stream";
    }

    // ---- file picker, full-screen video -----------------------------------------

    private class Chrome extends WebChromeClient {
        @Override
        public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
            if (fileCallback != null) fileCallback.onReceiveValue(null);
            fileCallback = callback;
            if (params.isCaptureEnabled() && snap()) return true;
            Intent pick = new Intent(Intent.ACTION_GET_CONTENT);
            pick.addCategory(Intent.CATEGORY_OPENABLE);
            pick.setType("*/*");
            if (params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE) pick.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true);
            try {
                startActivityForResult(Intent.createChooser(pick, "Choose files"), PICK_FILES);
            } catch (Exception e) {
                fileCallback = null;
                return false;
            }
            return true;
        }

        @Override
        public void onShowCustomView(View view, CustomViewCallback callback) {
            if (customView != null) {
                callback.onCustomViewHidden();
                return;
            }
            customView = view;
            customViewCallback = callback;
            orientationBefore = getRequestedOrientation();
            root.addView(view, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
            web.setVisibility(View.GONE);
            Smooth.video(MainActivity.this, true);
            getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            getWindow().getDecorView().setSystemUiVisibility(View.SYSTEM_UI_FLAG_FULLSCREEN | View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
                    | View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY | View.SYSTEM_UI_FLAG_LAYOUT_STABLE);
            setRequestedOrientation("portrait".equals(fullscreenOrientation)
                    ? ActivityInfo.SCREEN_ORIENTATION_SENSOR_PORTRAIT : ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE);
        }

        @Override
        public void onHideCustomView() {
            exitFullscreen();
        }
    }

    private void exitFullscreen() {
        if (customView == null) return;
        root.removeView(customView);
        customView = null;
        web.setVisibility(View.VISIBLE);
        Smooth.video(this, false);
        getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        applyBars();
        setRequestedOrientation(orientationBefore);
        if (customViewCallback != null) customViewCallback.onCustomViewHidden();
        customViewCallback = null;
    }

    /** Tells the web app whether the person allowed the delete ("Free up space"). */
    private void freed(boolean ok) {
        web.evaluateJavascript("window.__nimbusFreed && window.__nimbusFreed(" + ok + ")", null);
    }

    /** The document scanner's "Take a photo": the phone's own camera app, writing into SnapFile. */
    private boolean snap() {
        try {
            snapUri = SnapFile.fresh(this);
            Intent camera = new Intent(MediaStore.ACTION_IMAGE_CAPTURE);
            camera.putExtra(MediaStore.EXTRA_OUTPUT, snapUri);
            camera.setClipData(ClipData.newRawUri("", snapUri)); // so the camera app may write there
            camera.addFlags(Intent.FLAG_GRANT_WRITE_URI_PERMISSION | Intent.FLAG_GRANT_READ_URI_PERMISSION);
            startActivityForResult(camera, SNAP);
            return true;
        } catch (Exception e) {
            snapUri = null;
            return false; // no camera app: choose a photo instead
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == SNAP && fileCallback != null) {
            boolean taken = resultCode == RESULT_OK && snapUri != null && SnapFile.size(this, snapUri) > 0;
            fileCallback.onReceiveValue(taken ? new Uri[]{snapUri} : null);
            fileCallback = null;
            snapUri = null;
            return;
        }
        if (requestCode == PICK_FILES && fileCallback != null) {
            Uri[] result = null;
            if (resultCode == RESULT_OK && data != null) {
                ClipData clip = data.getClipData();
                if (clip != null) {
                    result = new Uri[clip.getItemCount()];
                    for (int i = 0; i < clip.getItemCount(); i++) result[i] = clip.getItemAt(i).getUri();
                } else if (data.getData() != null) {
                    result = new Uri[]{data.getData()};
                }
            }
            fileCallback.onReceiveValue(result);
            fileCallback = null;
            return;
        }
        if (requestCode == CameraRoll.FREE) {
            freed(resultCode == RESULT_OK);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    // ---- Share menu → Quick Save --------------------------------------------------

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (handleShareIntent(intent)) {
            web.evaluateJavascript("window.dispatchEvent(new Event('nimbus-shared'))", null);
        }
        if (takeOpenExtra(intent)) {
            web.evaluateJavascript("window.dispatchEvent(new Event('nimbus-open'))", null);
        }
    }

    private boolean takeOpenExtra(Intent intent) {
        String open = intent == null ? null : intent.getStringExtra("open");
        if (open == null) return false;
        pendingOpen = open;
        intent.removeExtra("open");
        return true;
    }

    @SuppressWarnings("deprecation")
    private boolean handleShareIntent(Intent intent) {
        if (intent == null) return false;
        String action = intent.getAction();
        ArrayList<Uri> uris = new ArrayList<>();
        if (Intent.ACTION_SEND.equals(action)) {
            Uri u = intent.getParcelableExtra(Intent.EXTRA_STREAM);
            if (u != null) uris.add(u);
        } else if (Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            ArrayList<Uri> list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
            if (list != null) uris.addAll(list);
        } else {
            return false;
        }
        // "Save to Nimbus" (an alias of this activity) asks for a folder; "Quick Save" goes to Saved Messages.
        ComponentName via = intent.getComponent();
        boolean pick = via != null && via.getClassName().endsWith(".SaveToNimbus");
        intent.setAction(null); // don't handle the same share twice
        synchronized (pendingShares) {
            try {
                for (Uri u : uris) {
                    String token = UUID.randomUUID().toString();
                    sharedUris.put(token, u);
                    JSONObject o = new JSONObject();
                    o.put("url", SHARED_PREFIX + token);
                    o.put("name", displayName(u));
                    String type = getContentResolver().getType(u);
                    o.put("type", type != null ? type : "");
                    o.put("pick", pick);
                    pendingShares.add(o);
                }
                if (uris.isEmpty()) {
                    CharSequence text = intent.getCharSequenceExtra(Intent.EXTRA_TEXT);
                    if (text != null) {
                        String token = UUID.randomUUID().toString();
                        sharedTexts.put(token, text.toString().getBytes(StandardCharsets.UTF_8));
                        JSONObject o = new JSONObject();
                        o.put("url", SHARED_PREFIX + token);
                        o.put("name", "Shared note.txt");
                        o.put("type", "text/plain");
                        o.put("pick", pick);
                        pendingShares.add(o);
                    }
                }
            } catch (Exception ignored) {
            }
            return !pendingShares.isEmpty();
        }
    }

    private String displayName(Uri uri) {
        String name = null;
        if (ContentResolver.SCHEME_CONTENT.equals(uri.getScheme())) {
            try (Cursor c = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null)) {
                if (c != null && c.moveToFirst()) name = c.getString(0);
            } catch (Exception ignored) {
            }
        }
        if (name == null) name = uri.getLastPathSegment();
        return name != null ? name : "shared-file";
    }

    // ---- status / navigation bar colours ----------------------------------------

    private void applyBars() {
        int flags = 0;
        if (lightBars && Build.VERSION.SDK_INT >= 23) flags |= View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR;
        if (lightBars && Build.VERSION.SDK_INT >= 26) flags |= View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
        getWindow().getDecorView().setSystemUiVisibility(flags);
    }

    // ---- JavaScript bridge (window.NimbusAndroid) --------------------------------

    private class Bridge {
        // The Telegram login, encrypted with a key kept in the Android Keystore (see SecureStore).
        @JavascriptInterface
        public boolean secureAvailable() {
            return SecureStore.available(MainActivity.this);
        }

        @JavascriptInterface
        public String secureGet(String name) {
            return SecureStore.get(MainActivity.this, name);
        }

        @JavascriptInterface
        public boolean secureSet(String name, String value) {
            return value != null && SecureStore.set(MainActivity.this, name, value);
        }

        @JavascriptInterface
        public void secureRemove(String name) {
            SecureStore.remove(MainActivity.this, name);
        }

        // ---- camera backup (see CameraRoll) ----
        @JavascriptInterface
        public String mediaAccess() {
            return camera.access();
        }

        @JavascriptInterface
        public void askMediaAccess() {
            runOnUiThread(() -> camera.ask());
        }

        @JavascriptInterface
        public String mediaList(double after, int limit) {
            return camera.list((long) after, Math.max(1, Math.min(limit, 2000)));
        }

        /** Free up space: whether this Android can delete photos (with its own confirmation). */
        @JavascriptInterface
        public boolean canFreeSpace() {
            return CameraRoll.canFree();
        }

        /** Asks Android to delete these backed-up photos and videos; the answer arrives as __nimbusFreed. */
        @JavascriptInterface
        public void mediaDelete(String json) {
            runOnUiThread(() -> {
                if (!camera.delete(json)) freed(false);
            });
        }

        /** Android's page for this app, where access to photos can be changed. */
        @JavascriptInterface
        public void openAppSettings() {
            try {
                startActivity(new Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:" + getPackageName())));
            } catch (Exception ignored) {
            }
        }

        // ---- stopped-backup notification (see BackupCheck) ----
        @JavascriptInterface
        public void backupState(boolean on, double last) {
            BackupCheck.setState(MainActivity.this, on, (long) last);
        }

        @JavascriptInterface
        public boolean notifyAllowed() {
            return Build.VERSION.SDK_INT < 33 || checkSelfPermission("android.permission.POST_NOTIFICATIONS") == android.content.pm.PackageManager.PERMISSION_GRANTED;
        }

        /** Android 13+: ask to show notifications (asked once; Android remembers a "no"). */
        @JavascriptInterface
        public void askNotify() {
            if (Build.VERSION.SDK_INT >= 33) runOnUiThread(() -> requestPermissions(new String[] { "android.permission.POST_NOTIFICATIONS" }, ASK_NOTIFY));
        }

        @JavascriptInterface
        public void notifyDone(String title, String text) {
            JobDone.show(MainActivity.this, title, text);
        }

        @JavascriptInterface
        public String takeOpen() {
            String o = pendingOpen;
            pendingOpen = null;
            return o == null ? "" : o;
        }

        /** The line the home-screen widget shows (what the backups are doing). */
        @JavascriptInterface
        public void widgetStatus(String status) {
            NimbusWidget.setStatus(getApplicationContext(), status);
        }

        @JavascriptInterface
        public boolean unmetered() {
            return camera.unmetered();
        }

        @JavascriptInterface
        public void watchMedia(final boolean on) {
            runOnUiThread(() -> camera.watch(on));
        }

        @JavascriptInterface
        public String takeShared() {
            synchronized (pendingShares) {
                JSONArray out = new JSONArray();
                for (JSONObject o : pendingShares) out.put(o);
                pendingShares.clear();
                return out.toString();
            }
        }

        /** Start saving a file to Downloads/Nimbus. Returns an id, or "" on failure. */
        @JavascriptInterface
        public String startDownload(String name, String mime) {
            try {
                Download d = new Download();
                if (Build.VERSION.SDK_INT >= 29) {
                    ContentValues v = new ContentValues();
                    v.put(MediaStore.Downloads.DISPLAY_NAME, name);
                    v.put(MediaStore.Downloads.MIME_TYPE, mime);
                    v.put(MediaStore.Downloads.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/Nimbus");
                    v.put(MediaStore.Downloads.IS_PENDING, 1);
                    d.uri = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
                    if (d.uri == null) return "";
                    d.out = getContentResolver().openOutputStream(d.uri);
                } else {
                    File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
                    if (dir == null) return "";
                    dir.mkdirs();
                    d.file = new File(dir, name.replace('/', '_'));
                    d.out = new FileOutputStream(d.file);
                }
                String id = UUID.randomUUID().toString();
                synchronized (downloads) {
                    downloads.put(id, d);
                }
                return id;
            } catch (Exception e) {
                return "";
            }
        }

        @JavascriptInterface
        public boolean writeChunk(String id, String base64) {
            Download d;
            synchronized (downloads) {
                d = downloads.get(id);
            }
            if (d == null) return false;
            try {
                d.out.write(Base64.decode(base64, Base64.NO_WRAP));
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        /** Finish (ok=true) or discard a download. Returns a content:// URI for sharing, or "". */
        @JavascriptInterface
        public String finishDownload(String id, boolean ok) {
            Download d;
            synchronized (downloads) {
                d = downloads.remove(id);
            }
            if (d == null) return "";
            try {
                d.out.close();
            } catch (IOException ignored) {
            }
            if (d.uri != null) {
                if (!ok) {
                    getContentResolver().delete(d.uri, null, null);
                    return "";
                }
                ContentValues v = new ContentValues();
                v.put(MediaStore.Downloads.IS_PENDING, 0);
                getContentResolver().update(d.uri, v, null, null);
                return d.uri.toString();
            }
            if (!ok && d.file != null) d.file.delete();
            return "";
        }

        @JavascriptInterface
        public String downloadsLocation() {
            if (Build.VERSION.SDK_INT >= 29) return "Downloads/Nimbus";
            File dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS);
            return dir != null ? dir.getAbsolutePath() : "app storage";
        }

        @JavascriptInterface
        public void share(final String uri, final String mime) {
            runOnUiThread(() -> {
                try {
                    Intent send = new Intent(Intent.ACTION_SEND);
                    send.setType(mime == null || mime.isEmpty() ? "*/*" : mime);
                    send.putExtra(Intent.EXTRA_STREAM, Uri.parse(uri));
                    send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                    startActivity(Intent.createChooser(send, "Share"));
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Can't share this file", Toast.LENGTH_SHORT).show();
                }
            });
        }

        @JavascriptInterface
        public void toast(final String message) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, message, Toast.LENGTH_LONG).show());
        }

        /** The system's own light touch feedback. Needs no permission, follows the phone's setting, and is nothing on a TV. */
        @JavascriptInterface
        public void haptic(final String kind) {
            runOnUiThread(() -> {
                int what = HapticFeedbackConstants.KEYBOARD_TAP;
                if ("hold".equals(kind)) what = HapticFeedbackConstants.LONG_PRESS;
                else if ("done".equals(kind)) what = Build.VERSION.SDK_INT >= 30 ? HapticFeedbackConstants.CONFIRM : HapticFeedbackConstants.VIRTUAL_KEY;
                web.performHapticFeedback(what);
            });
        }

        @JavascriptInterface
        public void setBars(final String color, final boolean light) {
            runOnUiThread(() -> {
                try {
                    int c = Color.parseColor(color);
                    getWindow().setStatusBarColor(c);
                    getWindow().setNavigationBarColor(c);
                    web.setBackgroundColor(c);
                } catch (Exception ignored) {
                }
                lightBars = light;
                if (customView == null) applyBars();
            });
        }

        @JavascriptInterface
        public void setFullscreenOrientation(String orientation) {
            fullscreenOrientation = orientation;
        }

        /**
         * Download a new APK from GitHub Releases and hand it to Android's installer.
         * The user still confirms the install (Android never allows silent installs).
         */
        @JavascriptInterface
        public void installUpdate(final String url, final String version) {
            runOnUiThread(() -> {
                try {
                    if (Build.VERSION.SDK_INT >= 26 && !getPackageManager().canRequestPackageInstalls()) {
                        Toast.makeText(MainActivity.this, "Allow Nimbus to install updates, then tap Update again", Toast.LENGTH_LONG).show();
                        startActivity(new Intent(android.provider.Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + getPackageName())));
                        return;
                    }
                    final android.app.DownloadManager dm = getSystemService(android.app.DownloadManager.class);
                    android.app.DownloadManager.Request req = new android.app.DownloadManager.Request(Uri.parse(url))
                            .setTitle("Nimbus " + version)
                            .setDescription("Downloading update")
                            .setMimeType("application/vnd.android.package-archive")
                            .setNotificationVisibility(android.app.DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
                            .setDestinationInExternalFilesDir(MainActivity.this, Environment.DIRECTORY_DOWNLOADS, "Nimbus-" + version.replaceAll("[^0-9A-Za-z.]", "") + ".apk");
                    final long id = dm.enqueue(req);
                    android.content.BroadcastReceiver done = new android.content.BroadcastReceiver() {
                        @Override
                        public void onReceive(android.content.Context ctx, Intent intent) {
                            if (intent.getLongExtra(android.app.DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                            try {
                                unregisterReceiver(this);
                            } catch (Exception ignored) {
                            }
                            Uri apk = dm.getUriForDownloadedFile(id);
                            if (apk == null) {
                                Toast.makeText(MainActivity.this, "Update download failed", Toast.LENGTH_LONG).show();
                                return;
                            }
                            Intent install = new Intent(Intent.ACTION_VIEW);
                            install.setDataAndType(apk, "application/vnd.android.package-archive");
                            install.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                            startActivity(install);
                        }
                    };
                    android.content.IntentFilter filter = new android.content.IntentFilter(android.app.DownloadManager.ACTION_DOWNLOAD_COMPLETE);
                    if (Build.VERSION.SDK_INT >= 33) registerReceiver(done, filter, android.content.Context.RECEIVER_EXPORTED);
                    else registerReceiver(done, filter);
                } catch (Exception e) {
                    Toast.makeText(MainActivity.this, "Couldn't start the update: " + e.getMessage(), Toast.LENGTH_LONG).show();
                }
            });
        }

        /** New screens over the air: fetched in the background; answers window.__nimbusOta(json). */
        @JavascriptInterface
        public void otaFetch() {
            final WebUpdate w = screens;
            new Thread(() -> {
                final String res = w != null ? w.fetch(p -> runOnUiThread(() -> web.evaluateJavascript("window.__nimbusOtaProgress&&window.__nimbusOtaProgress(" + p + ")", null)))
                        : "{\"ok\":false,\"error\":\"unsupported\"}";
                runOnUiThread(() -> web.evaluateJavascript("window.__nimbusOta&&window.__nimbusOta(" + JSONObject.quote(res) + ")", null));
            }, "screens-update").start();
        }

        @JavascriptInterface
        public String otaState() {
            return screens != null ? screens.state() : "{}";
        }

        /** The page started fine on the new screens: keep them. */
        @JavascriptInterface
        public void otaBooted() {
            main.removeCallbacks(watchdog);
            if (screens != null) screens.booted();
        }

        /** Starts again, so screens downloaded in the background are used. */
        @JavascriptInterface
        public void restartApp() {
            // A fresh start of the screen: onCreate puts the downloaded screens in place first.
            runOnUiThread(MainActivity.this::recreate);
        }

        /** What's running, for the notification while the app isn't on screen (see KeepGoing); "" for nothing. */
        @JavascriptInterface
        public void working(final String title, final String text, final int percent) {
            runOnUiThread(() -> {
                working = !title.isEmpty();
                if (working) KeepGoing.progress(title, text, percent);
                if (!working) KeepGoing.stop();
                else if (!onScreen) KeepGoing.start(MainActivity.this);
            });
        }

        /** Keep the screen on while uploads/downloads run and the app is in front. */
        @JavascriptInterface
        public void keepAwake(final boolean on) {
            runOnUiThread(() -> {
                if (on) getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                else if (customView == null) getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
            });
        }

        @JavascriptInterface
        @SuppressWarnings("deprecation")
        public boolean biometricAvailable() {
            if (Build.VERSION.SDK_INT < 29) return false;
            BiometricManager bm = getSystemService(BiometricManager.class);
            return bm != null && bm.canAuthenticate() == BiometricManager.BIOMETRIC_SUCCESS;
        }

        /** Shows the system fingerprint/face prompt; answers window.__nimbusBio(id, ok). */
        @JavascriptInterface
        public void authenticate(final String id, final String title) {
            if (Build.VERSION.SDK_INT < 28) {
                answerBio(id, false);
                return;
            }
            runOnUiThread(() -> {
                try {
                    BiometricPrompt prompt = new BiometricPrompt.Builder(MainActivity.this)
                            .setTitle(title == null || title.isEmpty() ? "Unlock Nimbus" : title)
                            .setNegativeButton("Use PIN", getMainExecutor(), (dialog, which) -> answerBio(id, false))
                            .build();
                    prompt.authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
                        @Override
                        public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                            answerBio(id, true);
                        }

                        @Override
                        public void onAuthenticationError(int code, CharSequence message) {
                            answerBio(id, false);
                        }
                    });
                } catch (Exception e) {
                    answerBio(id, false);
                }
            });
        }
    }

    private void answerBio(final String id, final boolean ok) {
        final String safeId = id.replaceAll("[^A-Za-z0-9_-]", "");
        runOnUiThread(() -> web.evaluateJavascript("window.__nimbusBio && window.__nimbusBio('" + safeId + "', " + ok + ")", null));
    }

    // ---- lifecycle ---------------------------------------------------------------

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (customView != null) {
            exitFullscreen();
        } else if (web.canGoBack()) {
            web.goBack();
        } else {
            moveTaskToBack(true); // keep running (music keeps playing) instead of closing
        }
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(code, permissions, results);
        if (code == CameraRoll.ASK) camera.result();
    }

    @Override
    protected void onResume() {
        super.onResume();
        onScreen = true;
        Smooth.apply(this); // also after a foldable was opened or another rate chosen in the settings
        KeepGoing.stop();
        // Access may have been changed in Android's settings meanwhile.
        if (camera != null) camera.result();
    }

    @Override
    protected void onPause() {
        super.onPause();
        onScreen = false;
        if (working && !isFinishing()) KeepGoing.start(this); // now: a moment later Android doesn't allow it
        if (host != null) host.onHostPause();
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        if (host instanceof PipListener) ((PipListener) host).onHostUserLeave();
    }

    @Override
    public void onPictureInPictureModeChanged(boolean inPip, android.content.res.Configuration config) {
        super.onPictureInPictureModeChanged(inPip, config);
        if (host instanceof PipListener) ((PipListener) host).onHostPipChanged(inPip);
    }

    @Override
    protected void onStop() {
        super.onStop();
        if (host instanceof PipListener) ((PipListener) host).onHostStop();
    }

    @Override
    protected void onDestroy() {
        main.removeCallbacks(watchdog);
        if (working && isFinishing()) KeepGoing.closed(this);
        else KeepGoing.stop();
        if (host != null) host.onHostDestroy();
        if (web != null) {
            root.removeView(web);
            web.destroy();
        }
        super.onDestroy();
    }
}
