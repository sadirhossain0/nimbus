package app.nimbus.cloud;

/**
 * Optional: a part of the app that shows video in a small window (picture-in-picture) when the user
 * leaves the app while it plays (Nimbus TV's native player on phones).
 */
public interface PipListener {
    /** The user is leaving the app (Home, or switching apps): the moment to go into the small window. */
    void onHostUserLeave();

    /** The small window opened (true) or closed (false). */
    void onHostPipChanged(boolean inPip);

    /** The app is no longer visible at all (also when the small window is swiped away). */
    void onHostStop();
}
