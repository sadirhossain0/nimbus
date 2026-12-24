package app.nimbus.preview

import android.content.res.Configuration
import androidx.compose.foundation.Image
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.luminance
import androidx.compose.ui.platform.LocalContext

/** The logo, light or dark like the app, which can be another than the phone's. */
@Composable
fun Logo(modifier: Modifier) {
    val c = LocalContext.current
    val dark = MaterialTheme.colorScheme.background.luminance() < 0.5f
    val picture = remember(dark) {
        val look = Configuration(c.resources.configuration)
        look.uiMode = look.uiMode and Configuration.UI_MODE_NIGHT_MASK.inv() or if (dark) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
        android.graphics.BitmapFactory.decodeResource(c.createConfigurationContext(look).resources, R.mipmap.ic_launcher_fg).asImageBitmap()
    }
    Image(picture, null, modifier)
}
