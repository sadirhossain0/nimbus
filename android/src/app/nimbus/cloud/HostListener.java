package app.nimbus.cloud;

/** Optional parts of the app (Nimbus TV's native player) that follow the activity's lifecycle. */
public interface HostListener {
    void onHostPause();

    void onHostDestroy();
}
