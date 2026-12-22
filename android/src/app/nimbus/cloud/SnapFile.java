package app.nimbus.cloud;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.database.Cursor;
import android.database.MatrixCursor;
import android.net.Uri;
import android.os.ParcelFileDescriptor;
import android.provider.OpenableColumns;

import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;

/**
 * Photos taken for the document scanner. The camera app writes each one into Nimbus's own cache
 * through this, so they don't end up in the gallery. Only an address the app hands out works (it
 * isn't exported), and the photos are deleted a day later at the next scan.
 */
public class SnapFile extends ContentProvider {
    private static final String AUTHORITY = "app.nimbus.cloud.snap";
    private static final long DAY = 24 * 60 * 60 * 1000L;

    private static File dir(Context c) {
        return new File(c.getCacheDir(), "snaps");
    }

    /** An address for one new photo. */
    static Uri fresh(Context c) throws IOException {
        File dir = dir(c);
        dir.mkdirs();
        File[] old = dir.listFiles();
        if (old != null) for (File f : old) if (System.currentTimeMillis() - f.lastModified() > DAY) f.delete();
        File f = new File(dir, "scan-" + System.currentTimeMillis() + ".jpg");
        if (!f.createNewFile()) throw new IOException("Can't make " + f);
        return new Uri.Builder().scheme("content").authority(AUTHORITY).appendPath(f.getName()).build();
    }

    static long size(Context c, Uri uri) {
        return new File(dir(c), String.valueOf(uri.getLastPathSegment())).length();
    }

    private File file(Uri uri) throws FileNotFoundException {
        String name = uri.getLastPathSegment();
        if (name == null || !name.matches("scan-\\d+\\.jpg")) throw new FileNotFoundException(String.valueOf(uri));
        return new File(dir(getContext()), name);
    }

    @Override
    public ParcelFileDescriptor openFile(Uri uri, String mode) throws FileNotFoundException {
        return ParcelFileDescriptor.open(file(uri), ParcelFileDescriptor.parseMode(mode));
    }

    @Override
    public Cursor query(Uri uri, String[] columns, String where, String[] args, String order) {
        File f;
        try {
            f = file(uri);
        } catch (FileNotFoundException e) {
            return null;
        }
        String[] want = columns != null ? columns : new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE};
        MatrixCursor out = new MatrixCursor(want, 1);
        Object[] row = new Object[want.length];
        for (int i = 0; i < want.length; i++) {
            if (OpenableColumns.DISPLAY_NAME.equals(want[i])) row[i] = f.getName();
            else if (OpenableColumns.SIZE.equals(want[i])) row[i] = f.length();
        }
        out.addRow(row);
        return out;
    }

    @Override
    public String getType(Uri uri) {
        return "image/jpeg";
    }

    @Override
    public boolean onCreate() {
        return true;
    }

    @Override
    public Uri insert(Uri uri, ContentValues values) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int delete(Uri uri, String where, String[] args) {
        throw new UnsupportedOperationException();
    }

    @Override
    public int update(Uri uri, ContentValues values, String where, String[] args) {
        throw new UnsupportedOperationException();
    }
}
