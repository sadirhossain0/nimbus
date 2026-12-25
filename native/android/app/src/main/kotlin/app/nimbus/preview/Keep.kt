package app.nimbus.preview

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import app.nimbus.core.Engine
import org.json.JSONObject
import java.io.File
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Keeps the sign-in, locked with a key that never leaves the phone's Keystore. */
class Keep(private val context: Context) {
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

    /** What the app this one replaces kept, opened: it's the same app to Android, so its key is this one's too. */
    fun earlier(name: String): JSONObject? {
        val kept = context.getSharedPreferences("nimbus_secure", Context.MODE_PRIVATE)
        fun open(n: String) = runCatching {
            val all = Base64.decode(kept.getString(n, null) ?: return null, Base64.NO_WRAP)
            val key = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }.getKey("nimbus_secure_store", null)
            String(Cipher.getInstance(KIND).apply { init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, all, 0, 12)) }.doFinal(all, 12, all.size - 12))
        }.getOrNull()
        return JSONObject().put("signIn", open("$name-telegram") ?: return null).put("note", open("$name-carry-telegram"))
    }
    /** Takes over the sign-in, settings and the rest of the app this one replaces. The engine has the settings' place already. */
    suspend fun takeOver(cache: String): String? {
        if (Engine.ask("carryOver", "app" to "nimbus") != true) return null
        return Engine.ask("carryOver", "app" to "nimbus", "earlier" to (earlier("nimbus") ?: return null), "cache" to cache) as? String
    }

    /** What the earlier app left, its downloads too, once this one has all it takes from there. A later start, so nothing's lost if the first one stopped. */
    suspend fun clearEarlier() {
        val left = listOf(File(context.dataDir, "app_webview"), File(context.filesDir, "screens-update")).filter(File::exists)
        if (left.isEmpty() || Engine.ask("carryOver", "app" to "nimbus") == true) return
        left.forEach(File::deleteRecursively)
        context.getSharedPreferences("nimbus_secure", Context.MODE_PRIVATE).edit().clear().apply()
    }

    private companion object {
        const val NAME = "sign-in"
        const val KIND = "AES/GCM/NoPadding"
    }
}
