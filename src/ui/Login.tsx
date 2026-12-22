import { fmtWait, plainText, waitSeconds } from "../core/plainError";
import { ArrowForwardRounded, KeyRounded, PhoneAndroidRounded, ScienceRounded, SmsRounded } from "@mui/icons-material";
import { Alert, Box, Button, Card, CircularProgress, Divider, Link, TextField, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { APP_NAME, LOGIN_TAGLINE, NS } from "../config";
import { saveSession, startDemo, startTelegram, storedSession } from "../core/session";
import { makeClient } from "../core/telegramBackend";
import { TWO_STEP, isTwoStepSignal, signInWithPassword } from "../core/twoStep";
import { TELEGRAM_APPS_URL, apiHashProblem, apiIdProblem, builtInKeys, findApiKeys, validApiHash, validApiId } from "../core/apiKeys";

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
  if (m.includes("FLOOD")) {
    const s = waitSeconds(e);
    return `Too many attempts. Telegram asks you to wait ${s ? fmtWait(s) : "a while"} before trying again.`;
  }
  return plainText(e);
}

/** Sign-in. With `other`, a second account signs in for one job (in a dialog): it isn't kept, and `other` ends it. */
export function Login({ other }: { other?: (client: any) => Promise<void> } = {}) {
  const prev = storedSession();
  // Which key to sign in with: the one used last time, then one typed on this device, then the
  // one built into the app. Only when there's none at all does the my.telegram.org step show.
  const built = builtInKeys();
  const own = localStorage.getItem(`${NS}-api-id`) && localStorage.getItem(`${NS}-api-hash`);
  const startKeys = prev?.apiId && prev.apiHash ? { id: String(prev.apiId), hash: prev.apiHash }
    : own ? { id: localStorage.getItem(`${NS}-api-id`) || "", hash: localStorage.getItem(`${NS}-api-hash`) || "" }
    : built ? { id: String(built.apiId), hash: built.apiHash } : { id: "", hash: "" };
  const [apiId, setApiId] = useState(startKeys.id);
  const [apiHash, setApiHash] = useState(startKeys.hash);
  const usingBuiltIn = !!built && apiId === String(built.apiId) && apiHash === built.apiHash;
  const [phone, setPhone] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [hint, setHint] = useState("");
  const [step, setStep] = useState<Step>(apiId && apiHash ? "phone" : "creds");
  const [error, setError] = useState("");
  /** Whatever was pasted (one value, both, or the whole my.telegram.org page) goes into the right box. */
  const fillKeys = (found: { apiId?: string; apiHash?: string }) => {
    if (found.apiId) setApiId(found.apiId);
    if (found.apiHash) setApiHash(found.apiHash);
  };
  const pasteKeys = (e: React.ClipboardEvent<HTMLDivElement>) => {
    const found = findApiKeys(e.clipboardData.getData("text"));
    if (!found.apiId && !found.apiHash) return;
    e.preventDefault();
    fillKeys(found);
  };
  // Some phone keyboards (a clipboard suggestion, say) put text in without a paste event.
  const keyChange = (own: (v: string) => void) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
    const v = e.target.value;
    if (/\s/.test(v.trim()) || v.length > 40) {
      const found = findApiKeys(v);
      if (found.apiId || found.apiHash) return fillKeys(found);
    }
    own(v.trim());
  };
  // Closed halfway: that connection ends too.
  const half = useRef<any>(null);
  const closed = useRef(false);
  useEffect(() => {
    closed.current = false;
    return () => {
      closed.current = true;
      if (other) half.current?.disconnect?.();
    };
  }, []);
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
    // A key the person typed is kept for next time; the built-in one needs no keeping.
    if (!usingBuiltIn) {
      localStorage.setItem(`${NS}-api-id`, apiId);
      localStorage.setItem(`${NS}-api-hash`, apiHash);
    }
    setStep("working");
    phoneUsed.current = false;
    // Telegram asks for the cloud password after the code; that step runs below (twoStep.ts).
    let twoStepHint: string | null = null;
    const client = makeClient(Number(apiId), apiHash.trim());
    half.current = client;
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
      if (other) {
        half.current = null; // signed in: `other` signs it out
        await other(client);
        return;
      }
      saveSession({ apiId: Number(apiId), apiHash: apiHash.trim(), session: client.session.save() as unknown as string });
      await startTelegram(client);
    } catch (e: any) {
      setError(friendly(e));
      setStep("phone");
    }
  }

  return (
    <Box component={other ? "div" : "main"} sx={other ? { pt: 1 } : { minHeight: "100dvh", display: "grid", placeItems: "center", p: 2 }}>
      <Box sx={{ width: "100%", maxWidth: 440 }}>
        {!other && <Box sx={{ textAlign: "center", mb: 3 }}>
          <Box component="img" src="./icon.svg" alt="" sx={{ width: 80, height: 80, borderRadius: 5 }} />
          <Typography variant="h4" component="h1" fontWeight={800} sx={{ mt: 1 }}>{APP_NAME}</Typography>
          <Typography color="text.secondary">{LOGIN_TAGLINE}</Typography>
        </Box>}
        <Card elevation={0} sx={other ? { bgcolor: "transparent", border: 0, overflow: "visible" } : { p: 3 }}>
          {error && <Alert severity="error" sx={{ mb: 2 }} data-testid="login-error">{error}</Alert>}
          {step === "creds" && (
            <>
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><KeyRounded /> Your Telegram API key</Typography>
              <Typography variant="body2" color="text.secondary" sx={{ mt: 1, mb: 1.5 }}>
                One-time setup, about two minutes. Telegram gives every app its own key; you make yours and it stays on this device.
              </Typography>
              <Box component="ol" data-testid="creds-steps" sx={{ pl: 2.5, my: 0, mb: 2, "& li": { mb: 1.25 }, typography: "body2" }}>
                <li>
                  Open <Link href={TELEGRAM_APPS_URL} target="_blank" rel="noopener">my.telegram.org/apps</Link> and log in with your phone number.
                  The code arrives in your Telegram app, not by SMS.
                </li>
                <li>
                  Fill in the form: App title <b>Nimbus</b>, Short name <b>nimbus</b>, any platform, then <b>Create application</b>.
                  <Typography variant="body2" color="text.secondary" component="span" sx={{ display: "block", mt: 0.5 }} data-testid="creds-error-tip">
                    If Telegram just says “ERROR”, turn off your VPN or ad blocker, or try another browser, and press Create again.
                  </Typography>
                </li>
                <li>
                  Copy <b>App api_id</b> and <b>App api_hash</b> into the boxes below. You can also copy the whole page and paste it into either box.
                </li>
              </Box>
              <TextField fullWidth label="API ID" value={apiId} onChange={keyChange(setApiId)} onPaste={pasteKeys}
                inputProps={{ inputMode: "numeric", "data-testid": "api-id" }} sx={{ mb: 2 }}
                error={!!apiIdProblem(apiId)} helperText={apiIdProblem(apiId) || " "} />
              <TextField fullWidth label="API hash" value={apiHash} onChange={keyChange(setApiHash)} onPaste={pasteKeys}
                inputProps={{ "data-testid": "api-hash", autoComplete: "off", spellCheck: false }} sx={{ mb: 1 }}
                error={!!apiHashProblem(apiHash)} helperText={apiHashProblem(apiHash) || " "} />
              <Button fullWidth variant="contained" size="large" endIcon={<ArrowForwardRounded />} data-testid="creds-continue"
                onClick={() => { setApiId(apiId.trim()); setApiHash(apiHash.trim().toLowerCase()); setStep("phone"); }}
                disabled={!validApiId(apiId) || !validApiHash(apiHash)}>Continue</Button>
              {built && (
                <Button fullWidth sx={{ mt: 1 }} data-testid="creds-use-built-in" onClick={() => {
                  localStorage.removeItem(`${NS}-api-id`);
                  localStorage.removeItem(`${NS}-api-hash`);
                  setApiId(String(built.apiId));
                  setApiHash(built.apiHash);
                  setError("");
                  setStep("phone");
                }}>Use the key built into {APP_NAME} instead</Button>
              )}
            </>
          )}
          {step === "phone" && (
            <>
              <Typography variant="subtitle1" component="h2" sx={{ display: "flex", gap: 1, alignItems: "center" }}><PhoneAndroidRounded /> Log in to Telegram</Typography>
              <TextField fullWidth autoFocus label="Phone number" placeholder="+8801XXXXXXXXX" value={phone} onChange={(e) => setPhone(e.target.value)} inputProps={{ inputMode: "tel", autoComplete: "tel" }} sx={{ my: 2 }}
                onKeyDown={(e) => e.key === "Enter" && phone && (waiter.current ? answer(phone) : begin())} />
              <Button fullWidth variant="contained" size="large" onClick={() => (waiter.current ? answer(phone) : begin())} disabled={phone.replace(/\D/g, "").length < 7}>Send code</Button>
              {usingBuiltIn && (
                <Typography variant="body2" color="text.secondary" sx={{ mt: 1.5, textAlign: "center" }} data-testid="built-in-key-note">
                  No setup needed: {APP_NAME} comes with its own Telegram API key.
                </Typography>
              )}
              <Button fullWidth sx={{ mt: 1 }} data-testid="change-api-key" onClick={() => {
                if (usingBuiltIn) { setApiId(""); setApiHash(""); }
                setStep("creds");
              }}>{usingBuiltIn ? "Use my own API key" : "Change API key"}</Button>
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
          {!other && <><Divider sx={{ my: 2.5 }}>or</Divider>
          <Button fullWidth variant="outlined" startIcon={<ScienceRounded />} onClick={startDemo} data-testid="demo-button">Try the demo (files stay in this browser)</Button></>}
        </Card>
        {!other && <Typography variant="caption" color="text.secondary" component="p" sx={{ mt: 2, textAlign: "center", px: 2 }}>
          Your login stays on this device and the app connects straight to Telegram. Anyone with access to this browser profile can use your Telegram session, so only use a device you trust.
        </Typography>}
      </Box>
    </Box>
  );
}
