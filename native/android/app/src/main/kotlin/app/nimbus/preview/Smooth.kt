package app.nimbus.preview

import android.app.Activity
import android.app.UiModeManager
import android.content.res.Configuration
import android.os.Build

/**
 * Asks for the screen's fastest rate (90, 120, 144 Hz) while the app is used: many phones keep an app at
 * 60 unless it asks. Only at the size the screen has now. Not on a TV, where changing the rate turns the
 * picture black for a moment, and not during a film, which picks a rate that suits its own frames.
 */
fun Activity.smooth(film: Boolean) {
    runCatching {
        val tv = getSystemService(UiModeManager::class.java)?.currentModeType == Configuration.UI_MODE_TYPE_TELEVISION
        @Suppress("DEPRECATION") val screen = if (Build.VERSION.SDK_INT >= 30) display else windowManager.defaultDisplay
        val rates = screen?.run { supportedModes.filter { it.physicalWidth == mode.physicalWidth && it.physicalHeight == mode.physicalHeight }.map { it.refreshRate } }.orEmpty()
        val high = rates.maxOrNull() ?: 0f
        val want = if (film || tv || high - (rates.minOrNull() ?: 0f) <= 1f) 0f else high
        if (window.attributes.preferredRefreshRate != want) window.attributes = window.attributes.apply { preferredRefreshRate = want }
    }
}
