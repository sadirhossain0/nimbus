package app.nimbus.preview

import androidx.compose.ui.graphics.asAndroidBitmap
import android.app.Application
import android.content.ClipboardManager
import android.content.Intent
import android.graphics.Bitmap
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.system.ErrnoException
import android.system.Os
import android.system.OsConstants
import android.util.Size
import java.io.File
import java.io.IOException
import org.json.JSONArray
import org.json.JSONObject

/** An upload that stopped half-way. */
class Unfinished(val fields: JSONObject, val there: Boolean) {
    val name: String get() = fields.getString("name")
    val size get() = fields.getLong("size")
    val done get() = fields.getLong("done")
}

/** Files of other apps, by the links Android gives to them. All of this waits for them, so not on the main thread. */
class Outside(private val app: Application) {
    private val from get() = app.contentResolver

    /** What someone picked, for the engine to plan with: files, and those inside folders. */
    fun found(uris: List<Uri>) = JSONArray().also { out ->
        for (uri in uris) {
            // Stays allowed after a restart, for going on with what stopped. Not every app allows that.
            runCatching { from.takePersistableUriPermission(uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) }
            if (DocumentsContract.isTreeUri(uri)) {
                val top = DocumentsContract.getTreeDocumentId(uri)
                inside(uri, top, about(DocumentsContract.buildDocumentUriUsingTree(uri, top)).first.replace('/', '-'), 0, out)
            } else {
                val (name, size) = about(uri)
                out.put(JSONObject().put("path", uri.toString()).put("name", name).put("size", size))
            }
        }
    }

    private fun inside(tree: Uri, folder: String, path: String, depth: Int, out: JSONArray) {
        if (depth > 40) return
        val columns = arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME, DocumentsContract.Document.COLUMN_MIME_TYPE, DocumentsContract.Document.COLUMN_SIZE)
        val folders = mutableListOf<Pair<String, String>>()
        from.query(DocumentsContract.buildChildDocumentsUriUsingTree(tree, folder), columns, null, null, null)?.use { c ->
            while (c.moveToNext()) {
                val (id, name) = c.getString(0) to (c.getString(1) ?: continue)
                if (c.getString(2) == DocumentsContract.Document.MIME_TYPE_DIR) folders += id to "$path/${name.replace('/', '-')}"
                else out.put(JSONObject().put("path", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString()).put("name", name).put("folder", path).put("size", if (c.isNull(3)) null else c.getLong(3)))
            }
        } ?: throw IOException()
        folders.forEach { (id, name) -> inside(tree, id, name, depth + 1, out) }
    }

    /** Its name and its size, if it's known. */
    private fun about(uri: Uri): Pair<String, Long?> = runCatching {
        from.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE), null, null, null)?.use {
            if (it.moveToFirst()) (it.getString(0) ?: "file") to (if (it.isNull(1)) null else it.getLong(1)) else null
        }
    }.getOrNull() ?: ("file" to null)

    /** Whether the file can still be read, and is as long as it was. */
    fun there(path: String, size: Long) = runCatching { from.openFileDescriptor(Uri.parse(path), "r")!!.use { it.statSize == size } }.getOrDefault(false)

    /** Nothing is waiting to go on: the app doesn't need to keep reading those files. */
    fun letGo() = from.persistedUriPermissions.forEach { runCatching { from.releasePersistableUriPermission(it.uri, Intent.FLAG_GRANT_READ_URI_PERMISSION) } }

    /** An open file for the engine, which closes it. Null for one that comes in a stream, like from an online drive. */
    fun open(uri: Uri): Int? {
        val f = from.openFileDescriptor(uri, "r") ?: throw IOException()
        val whole = try { OsConstants.S_ISREG(Os.fstat(f.fileDescriptor).st_mode) && Os.lseek(f.fileDescriptor, 0, OsConstants.SEEK_SET) == 0L } catch (e: ErrnoException) { false }
        return if (whole) f.detachFd() else { f.close(); null }
    }
    fun copy(uri: Uri, to: File) = (from.openInputStream(uri) ?: throw IOException()).use { i -> to.outputStream().use { i.copyTo(it) } }

    /** Any picture Android can read, as a JPEG the engine can. */
    suspend fun drawn(uri: Uri): File? {
        val copy = File.createTempFile("scan", null, app.cacheDir)
        return try {
            copy(uri, copy)
            val picture = Pictures.whole(copy, 4096)?.asAndroidBitmap() ?: return null
            File.createTempFile("scan", ".jpg", app.cacheDir).also { f -> f.outputStream().use { (if (Build.VERSION.SDK_INT >= 26 && picture.config == Bitmap.Config.HARDWARE) picture.copy(Bitmap.Config.ARGB_8888, false) else picture).compress(Bitmap.CompressFormat.JPEG, 95, it) } }
        } catch (e: IOException) { null } catch (e: SecurityException) { null } finally { copy.delete() }
    }

    /** A small picture of a film, with its width, height and length. Also of photos the engine can't read by itself, like HEIC. */
    fun film(uri: Uri): Pair<File?, JSONArray?> {
        val type = from.getType(uri).orEmpty()
        val film = type.startsWith("video/")
        if (!film && type !in listOf("image/heic", "image/heif", "image/avif")) return null to null
        var about: JSONArray? = null
        // Without these it's uploaded all the same.
        val picture = runCatching {
            if (!film) return@runCatching if (Build.VERSION.SDK_INT >= 29) from.loadThumbnail(uri, Size(320, 320), null) else null
            val r = MediaMetadataRetriever()
            try {
                r.setDataSource(app, uri)
                fun of(key: Int) = r.extractMetadata(key)?.toLongOrNull() ?: 0
                val (w, h) = of(MediaMetadataRetriever.METADATA_KEY_VIDEO_WIDTH) to of(MediaMetadataRetriever.METADATA_KEY_VIDEO_HEIGHT)
                val length = of(MediaMetadataRetriever.METADATA_KEY_DURATION)
                val turned = of(MediaMetadataRetriever.METADATA_KEY_VIDEO_ROTATION) % 180 != 0L
                if (w > 0 && h > 0) about = JSONArray(listOf(if (turned) h else w, if (turned) w else h, length / 1000.0))
                // Films often start black.
                val at = if (length > 2000) minOf(length * 100, 5_000_000) else 0
                if (Build.VERSION.SDK_INT >= 27) r.getScaledFrameAtTime(at, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 320, 320) else r.getFrameAtTime(at)
            } finally { r.release() }
        }.getOrNull()
        val file = picture?.let { p -> runCatching { File.createTempFile("film", ".png", app.cacheDir).also { f -> f.outputStream().use { p.compress(Bitmap.CompressFormat.PNG, 100, it) } } }.getOrNull() }
        return file to about
    }

    /** Files or pictures copied in another app. */
    fun copied(): List<Uri> = runCatching {
        app.getSystemService(ClipboardManager::class.java).primaryClip?.let { c -> (0 until c.itemCount).mapNotNull { c.getItemAt(it).uri } }
    }.getOrNull().orEmpty().filter { it.scheme == "content" && it.authority != "${app.packageName}.files" }
}
