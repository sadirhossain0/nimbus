/**
 * Signing in to Nimbus TV without typing on a remote:
 *  - "Continue as …": uses the Nimbus login already on this device to approve a new, separate
 *    Telegram sign-in for Nimbus TV (the same thing as Telegram's "Link desktop device").
 *  - QR code: scan it with Telegram on your phone (Settings → Devices → Link Desktop Device).
 *  - Phone number, as in Nimbus.
 * Telegram requires an API ID + hash to start a sign-in; they come from Nimbus on this device,
 * from the build (your GitHub secrets), or are typed once.
 */
import { KeyRounded, PhoneIphoneRounded, QrCode2Rounded, ScienceRounded } from "@mui/icons-material";
import { Alert, Box, Button, Card, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from "@mui/material";
import { NS } from "@config";
import { saveSession, startDemo, startTelegram } from "@core/session";
import { makeClient } from "@core/telegramBackend";
import QRCode from "qrcode";
import { useEffect, useRef, useState } from "react";
import { Buffer } from "buffer";
import { Api } from "telegram";
import { Login } from "../../src/ui/Login";
import { ACCENT } from "./theme";

interface Keys {
  apiId: number;
  apiHash: string;
  from: "tv" | "build" | "nimbus";
}

interface NimbusLogin {
  apiId: number;
  apiHash: string;
  session: string;
  name: string;
}

const json = (k: string) => {
  try {
    return JSON.parse(localStorage.getItem(k) || "null");
  } catch {
    return null;
  }
};

/** The Nimbus app's login, when it lives on this device (same website or app). */
export function nimbusLogin(): NimbusLogin | null {
  const s = json("nimbus-telegram");
  if (!s?.session || !s.apiId || !s.apiHash) return null;
  const acct = json("nimbus-account");
  return { apiId: Number(s.apiId), apiHash: String(s.apiHash), session: String(s.session), name: acct?.name || "your Telegram account" };
}

function findKeys(): Keys | null {
  const tvId = Number(localStorage.getItem(`${NS}-api-id`));
  const tvHash = localStorage.getItem(`${NS}-api-hash`) || "";
  if (tvId && tvHash.length >= 20) return { apiId: tvId, apiHash: tvHash, from: "tv" };
  const env = (import.meta as any).env || {};
  if (Number(env.VITE_TG_API_ID) && String(env.VITE_TG_API_HASH || "").length >= 20) return { apiId: Number(env.VITE_TG_API_ID), apiHash: String(env.VITE_TG_API_HASH), from: "build" };
  const n = nimbusLogin();
  if (n) return { apiId: n.apiId, apiHash: n.apiHash, from: "nimbus" };
  const nid = Number(localStorage.getItem("nimbus-api-id"));
  const nhash = localStorage.getItem("nimbus-api-hash") || "";
  if (nid && nhash.length >= 20) return { apiId: nid, apiHash: nhash, from: "nimbus" };
  return null;
}

const b64url = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function friendly(e: any) {
  const m = String(e?.errorMessage || e?.message || e);
  if (/PASSWORD_HASH_INVALID/.test(m)) return "Wrong two-step verification password.";
  if (/API_ID/.test(m)) return "Telegram didn't accept the API ID / hash.";
  if (/AUTH_TOKEN_(EXPIRED|INVALID)/.test(m)) return "The code expired. A new one is shown.";
  if (/timeout|network|connect|WebSocket/i.test(m)) return "Can't reach Telegram. Check the internet connection.";
  return m;
}

export function SignIn() {
  const [keys, setKeys] = useState<Keys | null>(findKeys);
  const nimbus = useRef(nimbusLogin()).current;
  const [qr, setQr] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [phone, setPhone] = useState(false);
  const [pw, setPw] = useState<{ hint: string; resolve: (v: string) => void } | null>(null);
  const [pwValue, setPwValue] = useState("");
  const token = useRef<Uint8Array | null>(null);
  const autoAccept = useRef(false);

  const accept = async (t: Uint8Array) => {
    if (!nimbus) return;
    setStatus("Approving with your Nimbus login…");
    const helper = makeClient(nimbus.apiId, nimbus.apiHash, nimbus.session);
    try {
      await helper.connect();
      await helper.invoke(new Api.auth.AcceptLoginToken({ token: Buffer.from(t) as any }));
    } catch (e: any) {
      setError(friendly(e));
      setStatus("");
    } finally {
      helper.disconnect().catch(() => {});
    }
  };

  // The QR sign-in runs as long as this screen is open; each code lasts about 30 s.
  useEffect(() => {
    if (!keys || phone) return;
    let live = true;
    const client = makeClient(keys.apiId, keys.apiHash);
    (async () => {
      try {
        await client.connect();
        await client.signInUserWithQrCode(
          { apiId: keys.apiId, apiHash: keys.apiHash },
          {
            qrCode: async ({ token: t }: { token: Buffer }) => {
              if (!live) return;
              const bytes = new Uint8Array(t);
              token.current = bytes;
              setQr(await QRCode.toDataURL(`tg://login?token=${b64url(bytes)}`, { margin: 1, width: 560, errorCorrectionLevel: "M" }));
              if (autoAccept.current) await accept(bytes);
            },
            password: async (hint?: string) => new Promise<string>((resolve) => setPw({ hint: hint || "", resolve })),
            onError: async (e: any) => {
              setError(friendly(e));
              return !/PASSWORD_HASH_INVALID/.test(String(e?.errorMessage || e?.message));
            },
          } as any,
        );
        if (!live) return;
        setStatus("Signed in. Opening your library…");
        saveSession({ apiId: keys.apiId, apiHash: keys.apiHash, session: client.session.save() as unknown as string });
        await startTelegram(client);
      } catch (e: any) {
        if (live) setError(friendly(e));
      }
    })();
    return () => {
      live = false;
      client.disconnect().catch(() => {});
    };
  }, [keys, phone]);

  if (phone) {
    return (
      <Box>
        <Login />
        <Box sx={{ position: "fixed", top: 16, left: 16 }}>
          <Button data-nav onClick={() => setPhone(false)}>← Other ways to sign in</Button>
        </Box>
      </Box>
    );
  }

  return (
    <Box data-testid="tv-signin" sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", px: { xs: 2, md: 6 }, py: 4,
      background: "radial-gradient(70% 60% at 20% 10%, rgba(139,92,255,0.22), transparent 60%), radial-gradient(60% 60% at 90% 90%, rgba(255,77,125,0.16), transparent 60%)" }}>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "1fr", md: "1.1fr 0.9fr" }, gap: { xs: 4, md: 8 }, alignItems: "center", maxWidth: 1200, width: "100%" }}>
        <Box>
          <Box sx={{ display: "flex", alignItems: "center", gap: 2 }}>
            <Box component="img" src="./icon.svg" alt="" sx={{ width: 64, height: 64, borderRadius: 3 }} />
            <Typography sx={{ fontWeight: 900, fontSize: { xs: 32, md: 44 }, letterSpacing: "-0.02em" }}>Nimbus TV</Typography>
          </Box>
          <Typography sx={{ mt: 2, fontSize: { xs: 22, md: 32 }, fontWeight: 800, lineHeight: 1.15 }}>Your movies and shows, streamed from your own Telegram.</Typography>
          {error && <Alert severity="warning" sx={{ mt: 3 }} data-testid="signin-error">{error}</Alert>}
          {status && <Alert severity="info" sx={{ mt: 3 }}>{status}</Alert>}
          <Box sx={{ display: "flex", flexDirection: "column", gap: 1.5, mt: 4, maxWidth: 460 }}>
            {nimbus && (
              <Button data-nav data-nav-autofocus data-testid="continue-nimbus" size="large" onClick={() => {
                autoAccept.current = true;
                if (token.current) accept(token.current);
                else setStatus("Starting…");
              }} sx={{ background: ACCENT, color: "#fff", py: 1.75, fontSize: 18, justifyContent: "flex-start", px: 3 }}>
                <Box sx={{ textAlign: "left" }}>
                  Continue as {nimbus.name}
                  <Typography sx={{ fontSize: 13, opacity: 0.85, fontWeight: 500 }}>Uses your Nimbus login on this device</Typography>
                </Box>
              </Button>
            )}
            <Button data-nav data-nav-autofocus={!nimbus || undefined} size="large" startIcon={<PhoneIphoneRounded />} onClick={() => setPhone(true)}
              sx={{ bgcolor: "rgba(255,255,255,0.08)", color: "#fff", py: 1.4, justifyContent: "flex-start", px: 3 }}>
              Sign in with phone number
            </Button>
            <Button data-nav data-testid="demo-button" size="large" startIcon={<ScienceRounded />} onClick={() => startDemo()}
              sx={{ bgcolor: "rgba(255,255,255,0.04)", color: "rgba(255,255,255,0.8)", py: 1.4, justifyContent: "flex-start", px: 3 }}>
              Try the demo
            </Button>
          </Box>
        </Box>

        <Card sx={{ p: { xs: 3, md: 4 }, borderRadius: 5, bgcolor: "rgba(23,21,31,0.9)" }}>
          {keys ? (
            <>
              <Typography variant="h5" sx={{ display: "flex", alignItems: "center", gap: 1 }}><QrCode2Rounded /> Scan to sign in</Typography>
              <Box sx={{ mt: 2.5, mx: "auto", width: "min(100%, 300px)", aspectRatio: "1", borderRadius: 3, bgcolor: "#fff", display: "grid", placeItems: "center", overflow: "hidden" }}>
                {qr ? <Box component="img" src={qr} alt="Sign-in QR code" data-testid="signin-qr" sx={{ width: "100%", height: "100%" }} /> : <Typography sx={{ color: "#555" }}>Connecting to Telegram…</Typography>}
              </Box>
              <Typography sx={{ mt: 2.5 }}>On your phone, open <b>Telegram → Settings → Devices → Link Desktop Device</b> and point it at this code.</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>The code refreshes by itself. Nimbus TV gets its own sign-in, which you can end in Telegram any time.</Typography>
              {/API ID/.test(error) && keys.from === "tv" && (
                <Button data-nav sx={{ mt: 1.5 }} onClick={() => {
                  localStorage.removeItem(`${NS}-api-id`);
                  localStorage.removeItem(`${NS}-api-hash`);
                  setError("");
                  setQr(null);
                  setKeys(findKeys());
                }}>Enter different API keys</Button>
              )}
            </>
          ) : (
            <KeysForm onSave={(k) => setKeys(k)} />
          )}
        </Card>
      </Box>

      <Dialog open={!!pw} PaperProps={{ "data-nav-layer": true } as any}>
        <DialogTitle>Two-step verification</DialogTitle>
        <DialogContent>
          <Typography color="text.secondary" sx={{ mb: 2 }}>Your account has a password{pw?.hint ? ` (hint: ${pw.hint})` : ""}.</Typography>
          <TextField autoFocus fullWidth type="password" label="Password" value={pwValue} onChange={(e) => setPwValue(e.target.value)}
            inputProps={{ "data-nav": true }} onKeyDown={(e) => { if (e.key === "Enter" && pwValue) { pw?.resolve(pwValue); setPw(null); setPwValue(""); } }} />
        </DialogContent>
        <DialogActions>
          <Button data-nav variant="contained" disabled={!pwValue} onClick={() => { pw?.resolve(pwValue); setPw(null); setPwValue(""); }}>Sign in</Button>
        </DialogActions>
      </Dialog>
    </Box>
  );
}

function KeysForm({ onSave }: { onSave: (k: Keys) => void }) {
  const [id, setId] = useState("");
  const [hash, setHash] = useState("");
  const ok = /^\d+$/.test(id) && hash.trim().length >= 20;
  return (
    <>
      <Typography variant="h5" sx={{ display: "flex", alignItems: "center", gap: 1 }}><KeyRounded /> One-time setup for QR sign-in</Typography>
      <Typography color="text.secondary" sx={{ mt: 1.5, mb: 2 }}>
        Telegram needs the API ID and hash you made for Nimbus (my.telegram.org → API development tools). Enter them once; after that
        this device signs in with a QR code.
      </Typography>
      <TextField fullWidth label="API ID" value={id} onChange={(e) => setId(e.target.value)} sx={{ mb: 2 }} inputProps={{ "data-nav": true, inputMode: "numeric" }} />
      <TextField fullWidth label="API hash" value={hash} onChange={(e) => setHash(e.target.value)} sx={{ mb: 2 }} inputProps={{ "data-nav": true }} />
      <Button data-nav variant="contained" disabled={!ok} onClick={() => {
        localStorage.setItem(`${NS}-api-id`, id);
        localStorage.setItem(`${NS}-api-hash`, hash.trim());
        onSave({ apiId: Number(id), apiHash: hash.trim(), from: "tv" });
      }}>Show QR code</Button>
    </>
  );
}
