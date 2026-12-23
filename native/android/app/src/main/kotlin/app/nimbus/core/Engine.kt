package app.nimbus.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

/** The shared engine (native/core). The name and package are what jni_bridge.rs looks for. */
object Engine {
    init { System.loadLibrary("nimbus_core") }

    @JvmStatic private external fun call(request: String): String

    class Problem(message: String, val code: String, val signedOut: Boolean) : Exception(message)

    /** Null values are left out. Returns what's under "ok". */
    suspend fun ask(call: String, vararg fields: Pair<String, Any?>): Any? = withContext(Dispatchers.IO) { now(call, *fields) }

    /** Only for what doesn't wait for anything, before there's a screen. */
    fun now(call: String, vararg fields: Pair<String, Any?>): Any? {
        val request = JSONObject().put("call", call)
        for ((k, v) in fields) {
            // Anything else would arrive as text that means nothing there.
            if (!(v == null || v is String || v is Number || v is Boolean || v is JSONObject || v is JSONArray)) throw Problem("Something went wrong inside Nimbus.", "FIELD $call $k", false)
            request.put(k, v)
        }
        val answer = JSONObject(call(request.toString()))
        if (answer.has("error")) throw Problem(answer.getString("error"), answer.optString("code"), answer.optBoolean("signedOut"))
        return answer.opt("ok").takeUnless { it == JSONObject.NULL }
    }
}
