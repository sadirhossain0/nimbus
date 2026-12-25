/* For the engine's C++ on Android 7, which can't set the time of a link itself by this name. */
#pragma once
#if defined(__ANDROID__) && __ANDROID_API__ < 26
#include <fcntl.h>
#include <sys/stat.h>
#include <sys/time.h>
static inline int nimbus_lutimes(const char *path, const struct timeval t[2]) {
  struct timespec n[2] = {{t[0].tv_sec, t[0].tv_usec * 1000}, {t[1].tv_sec, t[1].tv_usec * 1000}};
  return utimensat(AT_FDCWD, path, n, AT_SYMLINK_NOFOLLOW);
}
#define lutimes nimbus_lutimes
#endif
