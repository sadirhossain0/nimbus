package app.nimbus.preview

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.os.Build
import android.util.LruCache
import androidx.compose.runtime.Composable
import androidx.compose.runtime.State
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import app.nimbus.core.Engine
import java.io.File
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

/** Small pictures: from memory at once, from the phone or Telegram a moment later. */
object Pictures {
    private val seen = object : LruCache<String, Bitmap>((Runtime.getRuntime().maxMemory() / 6).toInt()) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }
    fun forget() = seen.evictAll()
    fun known(key: String): ImageBitmap? = seen.get(key)?.asImageBitmap()

    suspend fun small(key: String): ImageBitmap? {
        known(key)?.let { return it }
        // Only for what stays in view: flicking past a thousand photos shouldn't fetch them all.
        delay(60)
        val path = runCatching { Engine.ask("thumb", "key" to key) }.getOrNull() as? String ?: return null
        val b = withContext(Dispatchers.IO) { BitmapFactory.decodeFile(path) } ?: return null
        seen.put(key, b)
        return b.asImageBitmap()
    }

    /** A whole photo, turned the right way and no larger than a screen can show. */
    suspend fun whole(file: File, most: Int = 2560): ImageBitmap? = withContext(Dispatchers.IO) {
        runCatching {
            if (Build.VERSION.SDK_INT >= 28) {
                ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { d, info, _ ->
                    val large = maxOf(info.size.width, info.size.height)
                    if (large > most) d.setTargetSize(maxOf(1, info.size.width * most / large), maxOf(1, info.size.height * most / large))
                }
            } else {
                val o = BitmapFactory.Options().apply { inJustDecodeBounds = true }
                BitmapFactory.decodeFile(file.path, o)
                o.inSampleSize = (maxOf(o.outWidth, o.outHeight) / most).coerceAtLeast(1)
                o.inJustDecodeBounds = false
                BitmapFactory.decodeFile(file.path, o)
            }
        }.getOrNull()?.asImageBitmap()
    }
}

@Composable
fun smallPicture(f: Item): State<ImageBitmap?> = produceState(if (f.thumb) Pictures.known(f.key) else null, f.key) {
    value = if (f.thumb) Pictures.small(f.key) else null
}
