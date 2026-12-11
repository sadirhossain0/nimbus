package app.nimbus.cloud;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.nio.charset.StandardCharsets;
import java.security.KeyStore;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Small secrets (the Telegram login) kept encrypted with a key that never leaves the Android
 * Keystore. What's on disk is useless without this device's Keystore, so a copied app folder or
 * backup doesn't carry a working login. AES-256-GCM; stored as base64(iv ‖ ciphertext ‖ tag).
 */
final class SecureStore {
    private static final String ALIAS = "nimbus_secure_store";
    private static final String PREFS = "nimbus_secure";

    private SecureStore() {}

    /** Only these names can be stored (the page asks by name). */
    static boolean allowed(String name) {
        return name != null && name.matches("[A-Za-z0-9_-]{1,40}-telegram");
    }

    private static SecretKey key() throws Exception {
        KeyStore ks = KeyStore.getInstance("AndroidKeyStore");
        ks.load(null);
        if (ks.containsAlias(ALIAS)) return ((KeyStore.SecretKeyEntry) ks.getEntry(ALIAS, null)).getSecretKey();
        KeyGenerator g = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        g.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build());
        return g.generateKey();
    }

    private static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    /** True if it was stored encrypted; false if the Keystore isn't usable (the caller keeps its old storage). */
    static boolean set(Context c, String name, String value) {
        if (!allowed(name)) return false;
        try {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            byte[] iv = cipher.getIV();
            byte[] ct = cipher.doFinal(value.getBytes(StandardCharsets.UTF_8));
            byte[] all = new byte[iv.length + ct.length];
            System.arraycopy(iv, 0, all, 0, iv.length);
            System.arraycopy(ct, 0, all, iv.length, ct.length);
            return prefs(c).edit().putString(name, Base64.encodeToString(all, Base64.NO_WRAP)).commit();
        } catch (Throwable e) {
            return false;
        }
    }

    /** The stored value, or null if there is none or it can't be opened on this device. */
    static String get(Context c, String name) {
        if (!allowed(name)) return null;
        try {
            String b64 = prefs(c).getString(name, null);
            if (b64 == null) return null;
            byte[] all = Base64.decode(b64, Base64.NO_WRAP);
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, all, 0, 12));
            return new String(cipher.doFinal(all, 12, all.length - 12), StandardCharsets.UTF_8);
        } catch (Throwable e) {
            return null;
        }
    }

    static void remove(Context c, String name) {
        try {
            if (allowed(name)) prefs(c).edit().remove(name).commit();
        } catch (Throwable e) {
            // nothing to remove
        }
    }

    /**
     * Whether the Keystore works here (the key can be made or loaded). Every method here catches
     * everything: they run while the app starts, and some TVs' Keystores fail in odd ways.
     */
    static boolean available(Context c) {
        try {
            key();
            return true;
        } catch (Throwable e) {
            return false;
        }
    }
}
