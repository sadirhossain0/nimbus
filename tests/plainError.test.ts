import { fmtWait, plainError, plainText, rawText, waitSeconds } from "../src/core/plainError";

let failed = 0;
const ok = (c: boolean, m: string) => {
  console.log(`${c ? "ok  " : "FAIL"} ${m}`);
  if (!c) failed++;
};
const rpc = (errorMessage: string, extra: object = {}) => Object.assign(new Error(`400: ${errorMessage} (caused by messages.GetHistory)`), { errorMessage, ...extra });

ok(fmtWait(1) === "1 second" && fmtWait(45) === "45 seconds", "wait: seconds");
ok(fmtWait(60) === "1 minute" && fmtWait(61) === "2 minutes", "wait: minutes, rounded up");
ok(fmtWait(3600) === "1 hour" && fmtWait(3900) === "1 hour 5 minutes", "wait: hours");

ok(waitSeconds(rpc("FLOOD_WAIT_120")) === 120, "FLOOD_WAIT_120 → 120 s");
ok(waitSeconds(new Error("A wait of 37 seconds is required (caused by FLOOD_WAIT_37)")) === 37, "GramJS's own wording");
ok(waitSeconds(rpc("FLOOD_PREMIUM_WAIT_9")) === 9, "premium flood wait");
ok(waitSeconds(rpc("SLOWMODE_WAIT_30")) === 30, "slow mode");
ok(waitSeconds(new Error("FLOOD")) === 0, "flood without a number → 0 (unknown)");
ok(waitSeconds(new Error("nope")) === null, "not a wait");

const w = plainError(rpc("FLOOD_WAIT_120"));
ok(w.kind === "wait" && w.seconds === 120 && w.text.includes("2 minutes") && !w.text.includes("FLOOD"), "wait: plain sentence with the time");
ok(plainError(new Error("FLOOD")).text.includes("few minutes"), "wait without a time");

for (const code of ["AUTH_KEY_UNREGISTERED", "SESSION_REVOKED", "SESSION_EXPIRED", "AUTH_KEY_INVALID", "USER_DEACTIVATED"])
  ok(plainError(rpc(code)).kind === "signin", `${code} → sign in again`);
ok(plainText(rpc("SESSION_REVOKED")).includes("Sign in again"), "sign-in text says what to do");

const quota = Object.assign(new Error("The quota has been exceeded."), { name: "QuotaExceededError" });
ok(plainError(quota).kind === "space", "browser QuotaExceededError → out of space");
ok(plainError(new Error("ENOSPC: no space left on device, write")).kind === "space", "desktop ENOSPC → out of space");

ok(plainError(rpc("MESSAGE_ID_INVALID")).kind === "gone", "MESSAGE_ID_INVALID → deleted in Telegram");
ok(plainError(rpc("CHANNEL_PRIVATE")).kind === "access", "CHANNEL_PRIVATE → no access");
ok(plainError(rpc("FILE_PARTS_INVALID")).kind === "too-big", "FILE_PARTS_INVALID → too big");

for (const m of ["timeout", "Not connected", "Failed to fetch", "WebSocket connection failed", "TypeError: NetworkError when attempting to fetch resource."])
  ok(plainError(new Error(m)).kind === "offline", `"${m}" → can't reach Telegram`);
ok(plainError(new Error("Request timed out")).kind === "offline", "timed out → offline");

const other = plainError(rpc("PHOTO_CROP_SIZE_SMALL"));
ok(other.kind === "other" && other.text === "PHOTO_CROP_SIZE_SMALL", "unknown codes: the code without the 400:/caused-by wrapping");
ok(plainText(new Error("Folder names can't contain /")) === "Folder names can't contain /", "our own messages pass through untouched");
ok(plainText("just a string") === "just a string", "strings pass through");
ok(plainText(undefined) === "Something went wrong.", "nothing at all → a sentence");
ok(rawText(quota) === "The quota has been exceeded.", "rawText is the message alone");
ok(plainText(new TypeError("x is not a function")) === "x is not a function", "an unknown error shows its message, not \"TypeError:\"");

if (failed) {
  console.log(`\n${failed} failed`);
  process.exit(1);
}
