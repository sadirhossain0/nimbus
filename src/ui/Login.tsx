import { ArrowForwardRounded, KeyRounded, PhoneAndroidRounded, ScienceRounded, SmsRounded } from "@mui/icons-material";
import { Alert, Box, Button, Card, CircularProgress, Divider, Link, TextField, Typography } from "@mui/material";
import { useRef, useState } from "react";
import { APP_NAME } from "../config";
import { saveSession, startDemo, startTelegram, storedSession } from "../core/session";
import { makeClient } from "../core/telegramBackend";

type Step = "creds" | "phone" | "code" | "password" | "working";

function friendly(e: any): string {
  const m = String(e?.errorMessage || e?.message || e);
  if (m.includes("API_ID_INVALID") || m.includes("API_ID_PUBLISHED_FLOOD")) return "Telegram rejected the API ID / API hash. Copy them again from my.telegram.org.";
  if (m.includes("PHONE_NUMBER_INVALID")) return "That phone number isn't valid. Include the country code, e.g. +8801XXXXXXXXX.";
  if (m.includes("PHONE_NUMBER_BANNED")) return "This phone number is banned by Telegram.";
  if (m.includes("PHONE_CODE_INVALID")) return "Wrong code. Check the code Telegram sent you and try again.";
  if (m.includes("PHONE_CODE_EXPIRED")) return "The code expired. Go back and request a new one.";
  if (m.includes("PASSWORD_HASH_INVALID")) return "Wrong two-step verification password.";
  if (m.includes("FLOOD")) return `Too many attempts. Telegram asks you to wait${(e?.seconds && ` ${e.seconds} seconds`) || " a while"}.`;
  return m;
}

export function Login() {
  const prev = storedSession();
  const [apiId, setApiId] = useState(prev?.apiId ? String(prev.apiId) : localStorage.getItem("nimbus-api-id") || "");
  const [apiHash, setApiHash] = useState(prev?.apiHash || localStorage.getItem("nimbus-api-hash") || "");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [hint, setHint] = useState("");
  const [step, setStep] = useState<Step>(apiId && apiHash ? "phone" : "creds");
  const [error, setError] = useState("");
  const waiter = useRef<{ kind: Step; resolve: (v: string) => void } | null>(null);
  const phoneUsed = useRef(false);

  const ask = (kind: Step) =>
    new Promise<string>((resolve) => {
      waiter.current = { kind, resolve };
      setStep(kind);
    });
  const answer = (value: string) => {
    setError("");
    const w = waiter.current;
    waiter.current = null;
    setStep("working");
    w?.resolve(value);
  };

  async function begin() {
    setError("");
    if (!/^\d+$/.test(apiId) || apiHash.length < 20) return setError("Enter a numeric API ID and the 32-character API hash.");
    localStorage.setItem("nimbus-api-id", apiId);
    localStorage.setItem("nimbus-api-hash", apiHash);
    setStep("working");
    phoneUsed.current = false;
    try {
      const client = makeClient(Number(apiId), apiHash.trim());
      await client.connect();
      await client.start({
        phoneNumber: async () => {
          if (!phoneUsed.current) {
            phoneUsed.current = true;
            return phone.trim();
          }
          return ask("phone");
        },
        phoneCode: async () => ask("code"),
        password: async (h?: string) => {
          setHint(h || "");
          return ask("password");
        },
        onError: async (e: any) => {
          setError(friendly(e));
          return /API_ID|BANNED/.test(String(e?.errorMessage || e?.message));
        },
      });
      saveSession({ apiId: Number(apiId), apiHash: apiHash.trim(), session: client.session.save() as unknown as string });
      await startTelegram(client);
    } catch (e: any) {
      // AUTH_USER_CANCEL means onError already showed the real reason.
      if (!String(e?.message || e).includes("AUTH_USER_CANCEL")) setError(friendly(e));
      setStep(/API_ID/.test(String(e?.errorMessage || e?.message)) ? "creds" : "phone");
    }
  }

  return (
    <Box sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", p: 2 }}>
      <Box sx={{ width: "100%", maxWidth: 440 }}>
        <Box sx={{ textAlign: "center", mb: 3 }}>
          <Box component="img" src="./icon.svg" alt="" sx={{ width: 80, height: 80, borderRadius: 5 }} />
          <Typography variant="h4" fontWeight={800} sx={{ mt: 1 }}>{APP_NAME}</Typography>
          <Typography color="text.secondary">Turn your Telegram into personal cloud storage</Typography>
        </Box>
        <Card sx={{ p: 3 }}>
          {error && <Alert severity="error" sx={{ mb: 2 }} data-testid="login-error">{error}</Alert>}
          {step === "creds" && (
            <>
              <Typography variant="subtitle1" sx={{ display: "flex", gap: 1, alignItems: "center" }}><KeyRounded /> Your Telegram API key</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ my: 1.5 }}>
                One-time setup: open <Link href="https://my.telegram.org/apps" target="_blank" rel="noopener">my.telegram.org</Link>, log in, choose
                <b> API development tools</b>, create an app (any name), and copy the two values here. They stay on this device.
              </Typography>
              <TextField fullWidth label="API ID" value={apiId} onChange={(e) => setApiId(e.target.value.trim())} inputProps={{ inputMode: "numeric" }} sx={{ mb: 2 }} />
              <TextField fullWidth label="API hash" value={apiHash} onChange={(e) => setApiHash(e.target.value.trim())} sx={{ mb: 2 }} />
              <Button fullWidth variant="contained" size="large" endIcon={<ArrowForwardRounded />} onClick={() => setStep("phone")} disabled={!apiId || !apiHash}>Continue</Button>
            </>
          )}
          {step === "phone" && (
            <>
              <Typography variant="subtitle1" sx={{ display: "flex", gap: 1, alignItems: "center" }}><PhoneAndroidRounded /> Log in to Telegram</Typography>
              <TextField fullWidth autoFocus label="Phone number" placeholder="+8801XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} inputProps={{ inputMode: "tel", autoComplete: "tel" }} sx={{ my: 2 }}
                onKeyDown={(e) => e.key === "Enter" && phone && (waiter.current ? answer(phone) : begin())} />
              <Button fullWidth variant="contained" size="large" onClick={() => (waiter.current ? answer(phone) : begin())} disabled={phone.replace(/\D/g, "").length < 7}>Send code</Button>
              <Button fullWidth sx={{ mt: 1 }} onClick={() => setStep("creds")}>Change API key</Button>
            </>
          )}
          {step === "code" && (
            <>
              <Typography variant="subtitle1" sx={{ display: "flex", gap: 1, alignItems: "center" }}><SmsRounded /> Enter the code</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }}>Telegram sent a login code to your Telegram app (or by SMS).</Typography>
              <TextField fullWidth autoFocus label="Code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} inputProps={{ inputMode: "numeric", autoComplete: "one-time-code" }} sx={{ my: 2 }}
                onKeyDown={(e) => e.key === "Enter" && code && answer(code)} />
              <Button fullWidth variant="contained" size="large" onClick={() => answer(code)} disabled={code.length < 4}>Log in</Button>
            </>
          )}
          {step === "password" && (
            <>
              <Typography variant="subtitle1" sx={{ display: "flex", gap: 1, alignItems: "center" }}><KeyRounded /> Two-step verification</Typography>
              <TextField fullWidth autoFocus type="password" label="Cloud password" helperText={hint ? `Hint: ${hint}` : undefined} value={password}
                onChange={(e) => setPassword(e.target.value)} sx={{ my: 2 }} onKeyDown={(e) => e.key === "Enter" && password && answer(password)} />
              <Button fullWidth variant="contained" size="large" onClick={() => answer(password)} disabled={!password}>Unlock</Button>
            </>
          )}
          {step === "working" && <Box sx={{ textAlign: "center", py: 3 }}><CircularProgress /><Typography sx={{ mt: 1 }}>Talking to Telegram…</Typography></Box>}
          <Divider sx={{ my: 2.5 }}>or</Divider>
          <Button fullWidth variant="outlined" startIcon={<ScienceRounded />} onClick={startDemo} data-testid="demo-button">Try the demo (files stay in this browser)</Button>
        </Card>
        <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 2, textAlign: "center", px: 2 }}>
          Your login stays on this device and the app connects straight to Telegram. Anyone with access to this browser profile can use your Telegram session, so only use a device you trust.
        </Typography>
      </Box>
    </Box>
  );
}
