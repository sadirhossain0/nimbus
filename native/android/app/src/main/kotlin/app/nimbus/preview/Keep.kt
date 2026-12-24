package app.nimbus.preview

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Keeps the sign-in, locked with a key that never leaves the phone's Keystore. */
class Keep(context: Context) {
    private val prefs = context.getSharedPreferences("keep", Context.MODE_PRIVATE)

    private fun key(): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (store.getKey(NAME, null) as? SecretKey)?.let { return it }
        val spec = KeyGenParameterSpec.Builder(NAME, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply { init(spec) }.generateKey()
    }

    var signIn: String?
        get() = runCatching {
            val all = Base64.decode(prefs.getString(NAME, null) ?: return null, Base64.NO_WRAP)
            val c = Cipher.getInstance(KIND).apply { init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, all, 0, 12)) }
            String(c.doFinal(all, 12, all.size - 12))
        }.getOrNull()
        set(v) {
            if (v == null) return prefs.edit().remove(NAME).apply()
            fun lock() { val c = Cipher.getInstance(KIND).apply { init(Cipher.ENCRYPT_MODE, key()) }; prefs.edit().putString(NAME, Base64.encodeToString(c.iv + c.doFinal(v.toByteArray()), Base64.NO_WRAP)).apply() }
            // Some phones lose the key in an update: a new one then. Without any, it's asked again next time, and the app goes on.
            runCatching { lock() }.recoverCatching { KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.deleteEntry(NAME); lock() }
        }

    private companion object {
        const val NAME = "sign-in"
        const val KIND = "AES/GCM/NoPadding"
    }
}
