import { ArrowForwardRounded, KeyRounded, PhoneAndroidRounded, ScienceRounded, SmsRounded } from "@mui/icons-material";
import { Alert, Box, Button, Card, CircularProgress, Divider, Link, TextField, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { APP_NAME, LOGIN_TAGLINE, NS } from "../config";
import { saveSession, startDemo, startTelegram, storedSession } from "../core/session";
import { makeClient } from "../core/telegramBackend";
import { TWO_STEP, isTwoStepSignal, signInWithPassword } from "../core/twoStep";

type Step = "creds" | "phone" | "code" | "password" | "working";
const RESEND = "\u0000resend";
const OTHER_NUMBER = "\u0000other-number";

function friendly(e: any): string {
  const m = String(e?.errorMessage || e?.message || e);
  if (m.includes("API_ID_INVALID") || m.includes("API_ID_PUBLISHED_FLOOD")) return "Telegram rejected the API ID / API hash. Copy them again from my.telegram.org.";
  if (m.includes("PHONE_NUMBER_INVALID")) return "That phone number isn't valid. Include the country code, e.g. +8801XXXXXXXXX.";
  if (m.includes("PHONE_NUMBER_BANNED")) return "This phone number is banned by Telegram.";
  if (m.includes("PHONE_CODE_INVALID")) return "Wrong code. Check the code Telegram sent you and try again.";
  if (m.includes("PHONE_CODE_EXPIRED")) return "The code expired. Go back and request a new one.";
  if (m.includes("PASSWORD_HASH_INVALID")) return "Wrong two-step verification password.";
  if (m.includes("SRP_ID_INVALID") || m.includes("SRP_PASSWORD_CHANGED")) return "The password check expired. Type the password again.";
  if (m.includes("FLOOD")) return `Too many attempts. Telegram asks you to wait${(e?.seconds && ` ${e.seconds} seconds`) || " a while"}.`;
  return m;
}

export function Login() {
  const prev = storedSession();
  const [apiId, setApiId] = useState(prev?.apiId ? String(prev.apiId) : localStorage.getItem(`${NS}-api-id`) || "");
  const [apiHash, setApiHash] = useState(prev?.apiHash || localStorage.getItem(`${NS}-api-hash`) || "");
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [hint, setHint] = useState("");
  const [step, setStep] = useState<Step>(apiId && apiHash ? "phone" : "creds");
  const [error, setError] = useState("");
  const waiter = useRef<{ kind: Step; resolve: (v: string) => void } | null>(null);
  const phoneUsed = useRef(false);
  const resend = useRef(false);
  const [viaApp, setViaApp] = useState(true);
  const [sentAt, setSentAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (step !== "code") return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [step]);
  const resendIn = Math.max(0, 30 - Math.floor((now - sentAt) / 1000));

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
    localStorage.setItem(`${NS}-api-id`, apiId);
    localStorage.setItem(`${NS}-api-hash`, apiHash);
    setStep("working");
    phoneUsed.current = false;
    // Telegram asks for the cloud password after the code; that step runs below (twoStep.ts).
    let twoStepHint: string | null = null;
    const client = makeClient(Number(apiId), apiHash.trim());
    // Back to the phone-number step (the library's own restart): to resend the code, or another number.
    const restart = () => Object.assign(new Error("RESTART_AUTH"), { errorMessage: "RESTART_AUTH" });
    const params: any = {
        phoneNumber: async () => {
          if (resend.current) {
            resend.current = false;
            return phone.trim();
          }
          if (!phoneUsed.current) {
            phoneUsed.current = true;
            return phone.trim();
          }
          return ask("phone");
        },
        phoneCode: async (isApp?: boolean) => {
          setViaApp(!!isApp);
          setSentAt(Date.now());
          setNow(Date.now());
          setCode("");
          const v = await ask("code");
          if (v === RESEND) {
            resend.current = true;
            params.forceSMS = true; // a second code goes by SMS
            throw restart();
          }
          if (v === OTHER_NUMBER) throw restart();
          return v;
        },
        password: async (h?: string) => {
          twoStepHint = h || "";
          throw new Error(TWO_STEP);
        },
        onError: async (e: any) => {
          if (isTwoStepSignal(e)) return true;
          setError(friendly(e));
          // Ask again only where that helps (a mistyped code or number); anything else stops here
          // with its message, instead of the library retrying it over and over.
          return !/PHONE_CODE_INVALID|PHONE_CODE_EMPTY|Code is empty|PHONE_NUMBER_INVALID/.test(String(e?.errorMessage || e?.message));
        },
    };
    try {
      await client.connect();
      await client.start(params);
    } catch (e: any) {
      if (twoStepHint === null) {
        // AUTH_USER_CANCEL means onError already showed the real reason.
        if (!String(e?.message || e).includes("AUTH_USER_CANCEL")) setError(friendly(e));
        setStep(/API_ID/.test(String(e?.errorMessage || e?.message)) ? "creds" : "phone");
        return;
      }
    }
    try {
      if (twoStepHint !== null) {
        setHint(twoStepHint);
        for (;;) {
          const pw = await ask("password");
          try {
            await signInWithPassword(client, pw);
            break;
          } catch (e: any) {
            setError(friendly(e));
            if (!/PASSWORD_HASH_INVALID|SRP_ID_INVALID|SRP_PASSWORD_CHANGED/.test(String(e?.errorMessage || e?.message))) throw e;
          }
        }
      }
      setError("");
      saveSession({ apiId: Number(apiId), apiHash: apiHash.trim(), session: client.session.save() as unknown as string });
      await startTelegram(client);
    } catch (e: any) {
      setError(friendly(e));
      setStep("phone");
    }
  }

  return (
    <Box component="main" sx={{ minHeight: "100dvh", display: "grid", placeItems: "center", p: 2 }}>
      <Box sx={{ width: "100%", maxWidth: 440 }}>
        <Box sx={{ textAlign: "center", mb: 3 }}>
          <Box component="img" src="./icon.svg" alt="" sx={{ width: 80, height: 80, borderRadius: 5 }} />
          <Typography variant="h4" component="h1" fontWeight={800} sx={{ mt: 1 }}>{APP_NAME}</Typography>
          <Typography color="text.secondary">{LOGIN_TAGLINE}</Typography>
        </Box>
        <Card sx={{ p: 3 }}>
          {error && <Alert severity="error" sx={{ mb: 2 }} data-testid="login-error">{error}</Alert>}
          {step === "creds" && (
            <>
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><KeyRounded /> Your Telegram API key</Typography>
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
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><PhoneAndroidRounded /> Log in to Telegram</Typography>
              <TextField fullWidth autoFocus label="Phone number" placeholder="+8801XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} inputProps={{ inputMode: "tel", autoComplete: "tel" }} sx={{ my: 2 }}
                onKeyDown={(e) => e.key === "Enter" && phone && (waiter.current ? answer(phone) : begin())} />
              <Button fullWidth variant="contained" size="large" onClick={() => (waiter.current ? answer(phone) : begin())} disabled={phone.replace(/\D/g, "").length < 7}>Send code</Button>
              <Button fullWidth sx={{ mt: 1 }} onClick={() => setStep("creds")}>Change API key</Button>
            </>
          )}
          {step === "code" && (
            <>
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><SmsRounded /> Enter the code</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1 }} data-testid="code-where">
                {viaApp ? `Telegram sent a login code to your Telegram app on another device (chat “Telegram”) for ${phone.trim()}.` : `Telegram sent a login code by SMS to ${phone.trim()}.`}
              </Typography>
              <TextField fullWidth autoFocus label="Code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} inputProps={{ inputMode: "numeric", autoComplete: "one-time-code" }} sx={{ my: 2 }}
                onKeyDown={(e) => e.key === "Enter" && code && answer(code)} />
              <Button fullWidth variant="contained" size="large" onClick={() => answer(code)} disabled={code.length < 4}>Log in</Button>
              <Box sx={{ display: "flex", justifyContent: "space-between", mt: 1 }}>
                <Button onClick={() => answer(OTHER_NUMBER)} data-testid="code-other-number">Change number</Button>
                <Button onClick={() => answer(RESEND)} disabled={resendIn > 0} data-testid="code-resend">
                  {resendIn > 0 ? `Resend code (${resendIn}s)` : viaApp ? "Send by SMS instead" : "Resend code"}
                </Button>
              </Box>
            </>
          )}
          {step === "password" && (
            <>
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><KeyRounded /> Two-step verification</Typography>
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
