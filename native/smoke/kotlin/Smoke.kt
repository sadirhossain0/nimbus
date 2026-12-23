// Calls the engine from Kotlin. Run by .github/workflows/native.yml.
package app.nimbus.core

object Engine {
    init { System.loadLibrary("nimbus_core") }
    @JvmStatic external fun call(request: String): String
}

fun main() {
    val caption = Engine.call("""{"call":"buildCaption","app":"nimbus","name":"ünï 😀.pdf","meta":{"v":1,"p":"/日本"}}""")
    println(caption)
    check(caption.contains("📄 ünï 😀.pdf") && caption.contains("📂 /日本")) { "text was damaged on the way" }
    check(Engine.call("nonsense").contains("\"error\"")) { "a bad call must answer with an error" }
}
