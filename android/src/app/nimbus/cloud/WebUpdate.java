package app.nimbus.cloud;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * Over-the-air updates of the app's screens (the web app), without a new APK. The same scheme as
 * the desktop app (desktop/ota.js):
 *
 * Each release carries Nimbus-web-&lt;version&gt;-n&lt;level&gt;.zip (Nimbus TV: Nimbus-TV-web-…), where
 * &lt;level&gt; is the native level that version needs. If it's above this app's NATIVE_LEVEL, it
 * comes as a full update (a new APK) instead.
 *
 * Folder: next/ (ready for the next start), live/ (in use; files it lacks come from the APK),
 * old/ (the one before, until the new one has started), bad.json (versions that never started).
 *
 * Only plain Java here (no Android classes), so it can be tested on a computer.
 */
public class WebUpdate {
    public interface Progress {
        void on(double p);
    }

    private static final long MAX_BYTES = 300L * 1024 * 1024;
    private static final int MAX_FILES = 5000;

    private final File dir;
    private final String repo;
    private final boolean tv;
    private final int level;
    private final String shellVersion;
    private final String api;
    private final String trustedPrefix; // tests only; else GitHub
    private volatile JSONObject live; // the bundle in use this run, or null
    private volatile File liveDir;

    public WebUpdate(File dir, String repo, boolean tv, int level, String shellVersion, String testBase) {
        this.dir = dir;
        this.repo = repo;
        this.tv = tv;
        this.level = level;
        this.shellVersion = shellVersion;
        this.api = testBase != null ? testBase : "https://api.github.com";
        this.trustedPrefix = testBase != null ? testBase + "/" : null;
    }

    public static boolean newer(String a, String b) {
        String[] pa = a.split("[.-]"), pb = b.split("[.-]");
        for (int i = 0; i < Math.max(pa.length, pb.length); i++) {
            int x = i < pa.length ? num(pa[i]) : 0, y = i < pb.length ? num(pb[i]) : 0;
            if (x != y) return x > y;
        }
        return false;
    }

    private static int num(String s) {
        try {
            return Integer.parseInt(s.replaceAll("[^0-9].*$", ""));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    // ---- files ---------------------------------------------------------------

    private File at(String n) {
        return new File(dir, n);
    }

    private static void rm(File f) {
        if (f.isDirectory()) {
            File[] list = f.listFiles();
            if (list != null) for (File c : list) rm(c);
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }

    private void rm(String n) {
        rm(at(n));
    }

    private JSONObject readJson(String n) {
        try (InputStream in = new FileInputStream(at(n))) {
            return new JSONObject(new String(readAll(in, 1 << 20), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return null;
        }
    }

    private JSONArray readBad() {
        try (InputStream in = new FileInputStream(at("bad.json"))) {
            return new JSONArray(new String(readAll(in, 1 << 20), StandardCharsets.UTF_8));
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void write(String n, String text) throws IOException {
        //noinspection ResultOfMethodCallIgnored
        dir.mkdirs();
        File tmp = at(n + ".tmp");
        try (OutputStream out = new FileOutputStream(tmp)) {
            out.write(text.getBytes(StandardCharsets.UTF_8));
        }
        if (!tmp.renameTo(at(n))) throw new IOException("Couldn't save " + n);
    }

    private static byte[] readAll(InputStream in, long max) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        byte[] buf = new byte[65536];
        int n;
        long total = 0;
        while ((n = in.read(buf)) > 0) {
            total += n;
            if (total > max) throw new IOException("Too big");
            b.write(buf, 0, n);
        }
        return b.toByteArray();
    }

    private void markBad(String version) {
        try {
            JSONArray bad = readBad();
            for (int i = 0; i < bad.length(); i++) if (version.equals(bad.optString(i))) return;
            bad.put(version);
            write("bad.json", bad.toString());
        } catch (Exception ignored) {
        }
    }

    private boolean isBad(String version) {
        JSONArray bad = readBad();
        for (int i = 0; i < bad.length(); i++) if (version.equals(bad.optString(i))) return true;
        return false;
    }

    // ---- start, confirm, roll back ------------------------------------------

    /** Once at start, before the page loads: puts a downloaded version in place, or rolls one back. */
    public synchronized void boot() {
        try {
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            rm("incoming");
            JSONObject next = readJson("next.json");
            if (next != null && at("next").isDirectory()) {
                rm("old");
                rm("old.json");
                if (at("live").isDirectory() && at("live.json").exists()) {
                    if (!at("live").renameTo(at("old")) || !at("live.json").renameTo(at("old.json"))) throw new IOException("rename");
                }
                if (!at("next").renameTo(at("live"))) throw new IOException("rename");
                JSONObject l = new JSONObject().put("version", next.getString("version")).put("native", next.getInt("native")).put("ok", false).put("tries", 0);
                write("live.json", l.toString());
            }
            rm("next");
            rm("next.json");
            JSONObject l = readJson("live.json");
            if (l == null || !at("live").isDirectory()) {
                clearLive();
                return;
            }
            // A full update brought a newer (or the same) app: what's built in wins.
            if (!newer(l.getString("version"), shellVersion) || l.getInt("native") > level) {
                clearLive();
                rm("old");
                rm("old.json");
                return;
            }
            if (!l.optBoolean("ok")) {
                // Started twice and never said it was fine (one quick quit isn't enough to give up on it).
                if (l.optInt("tries") >= 2) {
                    live = l;
                    rollback();
                    return;
                }
                l.put("tries", l.optInt("tries") + 1);
                write("live.json", l.toString());
            }
            setLive(l);
        } catch (Exception e) {
            live = null;
            liveDir = null;
        }
    }

    private void clearLive() {
        rm("live");
        rm("live.json");
        live = null;
        liveDir = null;
    }

    private void setLive(JSONObject l) {
        liveDir = l != null ? at("live") : null;
        live = l;
    }

    /** The page started fine on these screens: keep them. */
    public synchronized void booted() {
        JSONObject l = live;
        if (l == null || l.optBoolean("ok")) return;
        try {
            l.put("ok", true);
            write("live.json", l.toString());
            rm("old");
            rm("old.json");
        } catch (Exception ignored) {
        }
    }

    /** Back to the one before (or the built-in screens) after these failed to start. */
    public synchronized void rollback() {
        JSONObject l = readJson("live.json");
        if (l != null) markBad(l.optString("version"));
        clearLive();
        JSONObject old = readJson("old.json");
        if (old != null && old.optBoolean("ok") && at("old").isDirectory() && newer(old.optString("version"), shellVersion)
                && at("old").renameTo(at("live")) && at("old.json").renameTo(at("live.json"))) {
            setLive(old);
        } else {
            rm("old");
            rm("old.json");
        }
    }

    /** Started on new screens that haven't said they work yet. */
    public boolean onTrial() {
        JSONObject l = live;
        return l != null && !l.optBoolean("ok");
    }

    /** The file for a path inside the app from the live screens, or null for the built-in one. */
    public File file(String path) {
        File base = liveDir;
        if (base == null || path.contains("\0")) return null;
        try {
            File f = new File(base, path).getCanonicalFile();
            if (!f.getPath().startsWith(base.getCanonicalPath() + File.separator)) return null;
            return f.isFile() ? f : null;
        } catch (IOException e) {
            return null;
        }
    }

    public String version() {
        JSONObject l = live;
        return l != null ? l.optString("version", shellVersion) : shellVersion;
    }

    public String pending() {
        JSONObject n = readJson("next.json");
        return n != null && at("next").isDirectory() ? n.optString("version", null) : null;
    }

    public String state() {
        try {
            return new JSONObject().put("level", level).put("version", version()).put("pending", pending() == null ? JSONObject.NULL : pending()).toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    // ---- download -----------------------------------------------------------

    private boolean trusted(String u) {
        if (trustedPrefix != null) return u.startsWith(trustedPrefix);
        try {
            URL url = new URL(u);
            String h = url.getHost().toLowerCase();
            return "https".equals(url.getProtocol()) && (h.equals("github.com") || h.endsWith(".github.com") || h.equals("githubusercontent.com") || h.endsWith(".githubusercontent.com"));
        } catch (Exception e) {
            return false;
        }
    }

    private HttpURLConnection open(String u) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setUseCaches(false);
        return c;
    }

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x));
        return s.toString();
    }

    /**
     * Gets the newest version's screens ready for the next start. Returns JSON:
     * {ok, status: "ready"|"none"|"full", version} or {ok: false, error}.
     */
    public synchronized String fetch(Progress progress) {
        try {
            HttpURLConnection c = open(api + "/repos/" + repo + "/releases/latest");
            if (c.getResponseCode() != 200) throw new IOException("GitHub answered " + c.getResponseCode());
            JSONObject r;
            try (InputStream in = c.getInputStream()) {
                r = new JSONObject(new String(readAll(in, 4 << 20), StandardCharsets.UTF_8));
            }
            String v = r.optString("tag_name").replaceFirst("^v", "");
            String have = shellVersion;
            if (newer(version(), have)) have = version();
            String p = pending();
            if (p != null && newer(p, have)) have = p;
            if (!newer(v, have)) return p != null ? result("ready", p) : result("none", null);
            if (isBad(v)) return result("none", null);
            Pattern re = Pattern.compile("^Nimbus-" + (tv ? "TV-" : "") + "web-" + Pattern.quote(v) + "-n(\\d+)\\.zip$", Pattern.CASE_INSENSITIVE);
            JSONArray assets = r.optJSONArray("assets");
            JSONObject a = null;
            int needs = 0;
            for (int i = 0; assets != null && i < assets.length(); i++) {
                Matcher m = re.matcher(assets.getJSONObject(i).optString("name"));
                if (m.matches()) {
                    a = assets.getJSONObject(i);
                    needs = Integer.parseInt(m.group(1));
                    break;
                }
            }
            if (a == null || needs > level) return result("full", v);
            Matcher d = Pattern.compile("^sha256:([0-9a-fA-F]{64})$").matcher(a.optString("digest"));
            if (!d.matches()) throw new IOException("This release doesn't list a checksum, so it can't be checked.");
            String sha = d.group(1).toLowerCase();
            String url = a.optString("browser_download_url");
            if (!trusted(url)) throw new IOException("Unexpected download address.");

            File zip = at("download.zip");
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            HttpURLConnection dl = open(url);
            dl.setInstanceFollowRedirects(true);
            if (dl.getResponseCode() != 200) throw new IOException("Download failed (" + dl.getResponseCode() + ")");
            if (!trusted(dl.getURL().toString())) throw new IOException("Unexpected download address.");
            long total = dl.getContentLengthLong() > 0 ? dl.getContentLengthLong() : a.optLong("size");
            //noinspection ResultOfMethodCallIgnored
            dir.mkdirs();
            try (InputStream in = dl.getInputStream(); OutputStream out = new FileOutputStream(zip)) {
                byte[] buf = new byte[65536];
                long got = 0, last = 0;
                int n;
                while ((n = in.read(buf)) > 0) {
                    md.update(buf, 0, n);
                    out.write(buf, 0, n);
                    got += n;
                    if (got > MAX_BYTES) throw new IOException("The update is too big.");
                    long now = System.currentTimeMillis();
                    if (total > 0 && now - last > 200) {
                        last = now;
                        progress.on(Math.min(0.99, (double) got / total));
                    }
                }
            }
            try {
                if (!hex(md.digest()).equals(sha)) throw new IOException("The download didn't match its checksum, so it wasn't used.");
                rm("incoming");
                unzip(zip, at("incoming"));
                JSONObject meta;
                try (InputStream in = new FileInputStream(new File(at("incoming"), "bundle.json"))) {
                    meta = new JSONObject(new String(readAll(in, 1 << 20), StandardCharsets.UTF_8));
                }
                if (!v.equals(meta.optString("version")) || meta.optInt("native", -1) != needs) throw new IOException("The update doesn't match its release.");
                if (!new File(at("incoming"), "index.html").isFile()) throw new IOException("The update is incomplete.");
                rm("next");
                rm("next.json");
                if (!at("incoming").renameTo(at("next"))) throw new IOException("Couldn't save the update.");
                write("next.json", new JSONObject().put("version", v).put("native", needs).toString());
            } catch (Exception e) {
                rm("incoming");
                throw e;
            } finally {
                rm(zip);
            }
            progress.on(1);
            return result("ready", v);
        } catch (Exception e) {
            try {
                return new JSONObject().put("ok", false).put("error", e.getMessage() != null ? e.getMessage() : e.toString()).toString();
            } catch (Exception x) {
                return "{\"ok\":false}";
            }
        }
    }

    private static String result(String status, String version) {
        try {
            JSONObject o = new JSONObject().put("ok", true).put("status", status);
            if (version != null) o.put("version", version);
            return o.toString();
        } catch (Exception e) {
            return "{\"ok\":false}";
        }
    }

    /** Unpacks the zip; refuses any path that would land outside the folder. */
    static void unzip(File zip, File into) throws IOException {
        String root = into.getCanonicalPath() + File.separator;
        int count = 0;
        long total = 0;
        try (ZipInputStream z = new ZipInputStream(new FileInputStream(zip))) {
            ZipEntry e;
            byte[] buf = new byte[65536];
            while ((e = z.getNextEntry()) != null) {
                if (++count > MAX_FILES) throw new IOException("Too many files in the update.");
                String name = e.getName();
                File out = new File(into, name).getCanonicalFile();
                if (name.contains("\\") || name.startsWith("/") || !(out.getPath() + File.separator).startsWith(root) || out.getPath().equals(into.getCanonicalPath())) {
                    throw new IOException("Unsafe path in the update: " + name);
                }
                if (e.isDirectory()) {
                    //noinspection ResultOfMethodCallIgnored
                    out.mkdirs();
                    continue;
                }
                //noinspection ResultOfMethodCallIgnored
                out.getParentFile().mkdirs();
                try (OutputStream o = new FileOutputStream(out)) {
                    int n;
                    while ((n = z.read(buf)) > 0) {
                        total += n;
                        if (total > MAX_BYTES) throw new IOException("The update is too big.");
                        o.write(buf, 0, n);
                    }
                }
            }
        }
    }
}
