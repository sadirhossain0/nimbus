package app.nimbus.cloud;

import android.app.Activity;
import android.content.ContentUris;
import android.content.pm.PackageManager;
import android.database.ContentObserver;
import android.database.Cursor;
import android.net.ConnectivityManager;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.ParcelFileDescriptor;
import android.provider.MediaStore;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.FileInputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;

/**
 * Camera backup, the phone's side: asks for access to photos and videos, lists them page by page,
 * serves one at a time to the web app (with Range, so multi-GB videos are read in pieces), and
 * says when something new was taken. Deciding what to upload, and uploading, happens in the web app
 * (src/core/cameraRoll.ts). Used by Nimbus only; Nimbus TV's manifest doesn't ask for these permissions.
 */
class CameraRoll {
    static final String PREFIX = "/__media/";
    static final int ASK = 77;
    static final int FREE = 78;

    private final Activity activity;
    private final WebView web;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ContentObserver observer;
    private final Runnable changed = new Runnable() {
        @Override
        public void run() {
            web.evaluateJavascript("window.dispatchEvent(new Event('nimbus-media-changed'))", null);
        }
    };

    CameraRoll(Activity activity, WebView web) {
        this.activity = activity;
        this.web = web;
    }

    private boolean has(String permission) {
        return Build.VERSION.SDK_INT < 23 || activity.checkSelfPermission(permission) == PackageManager.PERMISSION_GRANTED;
    }

    /** "all", "partial" (Android 14: only photos the person picked) or "none". */
    String access() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (has("android.permission.READ_MEDIA_IMAGES") || has("android.permission.READ_MEDIA_VIDEO")) return "all";
            if (Build.VERSION.SDK_INT >= 34 && has("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return "partial";
            return "none";
        }
        return has("android.permission.READ_EXTERNAL_STORAGE") ? "all" : "none";
    }

    void ask() {
        if (Build.VERSION.SDK_INT < 23) {
            result();
            return;
        }
        List<String> p = new ArrayList<>();
        if (Build.VERSION.SDK_INT >= 33) {
            p.add("android.permission.READ_MEDIA_IMAGES");
            p.add("android.permission.READ_MEDIA_VIDEO");
            if (Build.VERSION.SDK_INT >= 34) p.add("android.permission.READ_MEDIA_VISUAL_USER_SELECTED");
        } else {
            p.add("android.permission.READ_EXTERNAL_STORAGE");
        }
        // Without this, Android removes the location from photos it hands to apps (the photo map needs it).
        if (Build.VERSION.SDK_INT >= 29) p.add("android.permission.ACCESS_MEDIA_LOCATION");
        activity.requestPermissions(p.toArray(new String[0]), ASK);
    }

    /** Called from MainActivity.onRequestPermissionsResult. */
    void result() {
        final String state = access();
        main.post(new Runnable() {
            @Override
            public void run() {
                web.evaluateJavascript("window.__nimbusMedia && window.__nimbusMedia('" + state + "')", null);
            }
        });
    }

    /** Wi-Fi or another network that isn't charged by the amount used. */
    boolean unmetered() {
        try {
            ConnectivityManager cm = (ConnectivityManager) activity.getSystemService(Activity.CONNECTIVITY_SERVICE);
            return cm != null && cm.getActiveNetworkInfo() != null && cm.getActiveNetworkInfo().isConnected() && !cm.isActiveNetworkMetered();
        } catch (Exception e) {
            return false;
        }
    }

    /**
     * Photos and videos with an id above `after`, oldest id first, at most `limit` of them:
     * [{id, video, name, size, taken, mime, dir}], where dir is the folder on the phone, e.g. "DCIM/Camera/".
     */
    String list(long after, int limit) {
        JSONArray out = new JSONArray();
        if (access().equals("none")) return out.toString();
        Uri files = MediaStore.Files.getContentUri("external");
        boolean q = Build.VERSION.SDK_INT >= 29;
        String[] cols = q
                ? new String[]{"_id", "media_type", "_display_name", "_size", "datetaken", "date_modified", "mime_type", "relative_path"}
                : new String[]{"_id", "media_type", "_display_name", "_size", "datetaken", "date_modified", "mime_type", "_data"};
        String where = "_id > ? AND media_type IN (1, 3)" + (q ? " AND is_pending = 0" : "");
        String root = Environment.getExternalStorageDirectory().getAbsolutePath() + "/";
        try (Cursor c = activity.getContentResolver().query(files, cols, where, new String[]{String.valueOf(after)}, "_id ASC")) {
            if (c == null) return out.toString();
            while (c.moveToNext() && out.length() < limit) {
                long size = c.getLong(3);
                String name = c.getString(2);
                if (size <= 0 || name == null) continue;
                String dir = c.getString(7);
                if (!q && dir != null) {
                    // Before Android 10 there's only the full path: make it relative like relative_path.
                    dir = dir.startsWith(root) ? dir.substring(root.length()) : dir;
                    int slash = dir.lastIndexOf('/');
                    dir = slash >= 0 ? dir.substring(0, slash + 1) : "";
                }
                long taken = c.isNull(4) ? 0 : c.getLong(4);
                if (taken <= 0) taken = c.getLong(5) * 1000L;
                JSONObject o = new JSONObject();
                o.put("id", c.getLong(0));
                o.put("video", c.getInt(1) == 3);
                o.put("name", name);
                o.put("size", size);
                o.put("taken", taken);
                o.put("mime", c.isNull(6) ? "" : c.getString(6));
                o.put("dir", dir == null ? "" : dir);
                out.put(o);
            }
        } catch (Exception ignored) {
            // e.g. access was taken away while listing: return what we have
        }
        return out.toString();
    }

    /** Tell the web app (at most every few seconds) when photos or videos are added. */
    void watch(boolean on) {
        if (on && observer == null && !access().equals("none")) {
            observer = new ContentObserver(main) {
                @Override
                public void onChange(boolean selfChange) {
                    main.removeCallbacks(changed);
                    main.postDelayed(changed, 4000);
                }
            };
            try {
                activity.getContentResolver().registerContentObserver(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, true, observer);
                activity.getContentResolver().registerContentObserver(MediaStore.Video.Media.EXTERNAL_CONTENT_URI, true, observer);
            } catch (Exception e) {
                observer = null;
            }
        } else if (!on && observer != null) {
            activity.getContentResolver().unregisterContentObserver(observer);
            observer = null;
        }
    }

    /** GET /__media/<image|video>/<id>, honouring a Range header. */
    WebResourceResponse serve(String path, Map<String, String> requestHeaders, Map<String, String> headers) throws IOException {
        String[] p = path.substring(PREFIX.length()).split("/");
        if (p.length < 2 || access().equals("none")) return null;
        long id;
        try {
            id = Long.parseLong(p[1]);
        } catch (NumberFormatException e) {
            return null;
        }
        Uri uri = ContentUris.withAppendedId("video".equals(p[0]) ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
        if (Build.VERSION.SDK_INT >= 29 && has("android.permission.ACCESS_MEDIA_LOCATION")) {
            try {
                uri = MediaStore.setRequireOriginal(uri);
            } catch (Exception ignored) {
            }
        }
        String type = activity.getContentResolver().getType(uri);
        if (type == null) type = "application/octet-stream";
        ParcelFileDescriptor fd = activity.getContentResolver().openFileDescriptor(uri, "r");
        if (fd == null) return null;
        long total = fd.getStatSize();
        FileInputStream in = new ParcelFileDescriptor.AutoCloseInputStream(fd);
        headers.put("Accept-Ranges", "bytes");
        String range = null;
        if (requestHeaders != null) {
            for (Map.Entry<String, String> e : requestHeaders.entrySet()) if ("range".equalsIgnoreCase(e.getKey())) range = e.getValue();
        }
        if (range == null || !range.startsWith("bytes=") || total < 0) {
            if (total >= 0) headers.put("Content-Length", String.valueOf(total));
            return new WebResourceResponse(type, null, 200, "OK", headers, in);
        }
        long start, end;
        try {
            String[] r = range.substring(6).split(",")[0].trim().split("-", -1);
            if (r[0].isEmpty()) { // the last N bytes
                start = Math.max(0, total - Long.parseLong(r[1]));
                end = total - 1;
            } else {
                start = Long.parseLong(r[0]);
                end = r.length > 1 && !r[1].isEmpty() ? Math.min(Long.parseLong(r[1]), total - 1) : total - 1;
            }
        } catch (Exception e) {
            start = 0;
            end = total - 1;
        }
        if (start >= total || start > end) {
            in.close();
            headers.put("Content-Range", "bytes */" + total);
            return new WebResourceResponse(type, null, 416, "Range Not Satisfiable", headers, new java.io.ByteArrayInputStream(new byte[0]));
        }
        in.getChannel().position(start);
        long length = end - start + 1;
        headers.put("Content-Range", "bytes " + start + "-" + end + "/" + total);
        headers.put("Content-Length", String.valueOf(length));
        return new WebResourceResponse(type, null, 206, "Partial Content", headers, new Limited(in, length));
    }

    /** Free up space: Android 11+ has a delete request that the person confirms in a system dialog. */
    static boolean canFree() {
        return Build.VERSION.SDK_INT >= 30;
    }

    /**
     * Asks Android to delete these photos and videos ([{id, video}]). Android shows its own
     * confirmation; the answer comes back to MainActivity.onActivityResult with FREE. Returns false
     * when the request couldn't be made (then nothing was shown and nothing deleted).
     */
    boolean delete(String json) {
        if (!canFree()) return false;
        try {
            JSONArray a = new JSONArray(json);
            List<Uri> uris = new ArrayList<>();
            for (int i = 0; i < a.length(); i++) {
                JSONObject o = a.getJSONObject(i);
                Uri base = o.optBoolean("video") ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI;
                uris.add(ContentUris.withAppendedId(base, o.getLong("id")));
            }
            if (uris.isEmpty()) return false;
            android.app.PendingIntent pi = MediaStore.createDeleteRequest(activity.getContentResolver(), uris);
            activity.startIntentSenderForResult(pi.getIntentSender(), FREE, null, 0, 0, 0);
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** Reads at most `left` bytes from the stream. */
    private static class Limited extends FilterInputStream {
        private long left;

        Limited(InputStream in, long left) {
            super(in);
            this.left = left;
        }

        @Override
        public int read() throws IOException {
            if (left <= 0) return -1;
            int b = super.read();
            if (b >= 0) left--;
            return b;
        }

        @Override
        public int read(byte[] b, int off, int len) throws IOException {
            if (left <= 0) return -1;
            int n = super.read(b, off, (int) Math.min(len, left));
            if (n > 0) left -= n;
            return n;
        }

        @Override
        public long skip(long n) throws IOException {
            long s = super.skip(Math.min(n, left));
            left -= s;
            return s;
        }

        @Override
        public int available() throws IOException {
            return (int) Math.min(super.available(), left);
        }
    }
}
