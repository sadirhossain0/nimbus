/* The shared Nimbus engine. JSON text in, JSON text out (UTF-8): {"ok": ...} or {"error": "..."}.
   Safe to call from any thread. Calls and their fields: core/src/ffi.rs. */
#ifndef NIMBUS_CORE_H
#define NIMBUS_CORE_H
#ifdef __cplusplus
extern "C" {
#endif
/* Free the result with nimbus_free. Never returns NULL. */
char *nimbus_call(const char *request);
void nimbus_free(char *result);
#ifdef __cplusplus
}
#endif
#endif
