// Keeps a made-up sign-in the way the current app does (desktop/main.js: secureIpc), for the native apps to take over in the checks.
// electron native/smoke/earlier --out=FOLDER   (NIMBUS_FLAVOR=tv: Nimbus TV's)
const { app, safeStorage } = require("electron");
const fs = require("fs");
const path = require("path");
const TV = process.env.NIMBUS_FLAVOR === "tv";
app.setName(TV ? "Nimbus TV" : "Nimbus");
const out = process.argv.find((a) => a.startsWith("--out=")).slice(6);
fs.mkdirSync(out, { recursive: true });
app.setPath("userData", out);
app.whenReady().then(() => {
  // Server 2, its address, port 443, and a key of 256 bytes that opens nothing.
  const addr = Buffer.from("venus.web.telegram.org");
  const session = "1" + Buffer.concat([Buffer.from([2, 0, addr.length]), addr, Buffer.from([1, 187]), Buffer.alloc(256, 7)]).toString("base64");
  const ns = TV ? "nimbustv" : "nimbus";
  const lock = (v) => safeStorage.encryptString(JSON.stringify(v)).toString("base64");
  if (!safeStorage.isEncryptionAvailable()) throw new Error("No key store here");
  const all = {
    [`${ns}-telegram`]: lock({ apiId: 12345, apiHash: "made-up", session }),
    [`${ns}-carry-telegram`]: lock({ v: 1, app: TV ? "tv" : "nimbus", account: "1", dest: "channel", channel: { id: "42", hash: "-7", title: "Nimbus Cloud" }, prefs: { app: TV ? "tv" : "nimbus", s: { theme: "light" }, l: {} } }),
  };
  fs.writeFileSync(path.join(out, "secure.json"), JSON.stringify(all));
  console.log("kept with", process.platform === "linux" ? safeStorage.getSelectedStorageBackend() : process.platform);
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
