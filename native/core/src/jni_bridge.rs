//! For Kotlin: `package app.nimbus.core; object Engine { @JvmStatic external fun call(request: String): String }`
use jni::objects::{JClass, JString};
use jni::sys::jstring;
use jni::JNIEnv;

#[no_mangle]
extern "system" fn Java_app_nimbus_core_Engine_call(mut env: JNIEnv, _: JClass, request: JString) -> jstring {
    let answer = match env.get_string(&request) {
        Ok(text) => crate::ffi::call(&String::from(text)),
        Err(_) => r#"{"error":"The call isn't valid text."}"#.into(),
    };
    // Fails only when memory has run out; Java then already has its own error waiting.
    env.new_string(answer).map_or(std::ptr::null_mut(), JString::into_raw)
}
