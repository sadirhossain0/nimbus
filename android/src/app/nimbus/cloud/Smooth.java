package app.nimbus.cloud;

import android.app.Activity;
import android.app.UiModeManager;
import android.content.Context;
import android.content.res.Configuration;
import android.view.Display;
import android.view.WindowManager;

/**
 * Asks for the screen's fastest rate (90, 120, 144 Hz) while the app is used: many phones keep an app at
 * 60 unless it asks. Only at the size the screen has now. Not on a TV, where changing the rate turns the
 * picture black for a moment, and not during a video, which picks a rate that suits its own frames.
 * The phone has the last word: with the battery saver on, or 60 Hz chosen in its settings, it stays there.
 */
final class Smooth {
    private Smooth() {
    }

    private static boolean video;

    /** A video starts or ends. */
    static void video(Activity a, boolean on) {
        video = on;
        apply(a);
    }

    static void apply(Activity a) {
        try {
            float want = video || tv(a) ? 0f : fastest(a.getWindowManager().getDefaultDisplay());
            WindowManager.LayoutParams p = a.getWindow().getAttributes();
            if (p.preferredRefreshRate == want) return;
            p.preferredRefreshRate = want;
            a.getWindow().setAttributes(p);
        } catch (RuntimeException ignored) {
            // A screen that won't say what it can do stays as it is.
        }
    }

    private static boolean tv(Activity a) {
        UiModeManager m = (UiModeManager) a.getSystemService(Context.UI_MODE_SERVICE);
        return m != null && m.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION;
    }

    /** The highest rate at the present size, or 0 (no wish) when there's nothing to choose. */
    private static float fastest(Display d) {
        if (d == null) return 0f;
        Display.Mode now = d.getMode();
        float low = now.getRefreshRate(), high = low;
        for (Display.Mode m : d.getSupportedModes()) {
            if (m.getPhysicalWidth() != now.getPhysicalWidth() || m.getPhysicalHeight() != now.getPhysicalHeight()) continue;
            low = Math.min(low, m.getRefreshRate());
            high = Math.max(high, m.getRefreshRate());
        }
        return high - low > 1f ? high : 0f;
    }
}
