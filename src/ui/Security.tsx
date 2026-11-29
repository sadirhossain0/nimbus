import { BackspaceRounded, FingerprintRounded, LockRounded } from "@mui/icons-material";
import { Box, Button, Dialog, IconButton, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { answerAuth, checkPin, setPin, useSecurity, verifyBiometric } from "../core/security";

function Keypad({ title, subtitle, onDone, error, bio, onBio, onCancel }: {
  title: string; subtitle?: string; onDone: (pin: string) => void; error?: string; bio?: boolean; onBio?: () => void; onCancel?: () => void;
}) {
  const [pin, setPinValue] = useState("");
  const press = (d: string) => {
    const next = (pin + d).slice(0, 8);
    setPinValue(next);
  };
  useEffect(() => {
    if (error) setPinValue("");
  }, [error]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      if (e.key === "Backspace") setPinValue((p) => p.slice(0, -1));
      if (e.key === "Enter" && pin.length >= 4) onDone(pin);
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  });
  return (
    <Box sx={{ p: 3, textAlign: "center", maxWidth: 360, mx: "auto" }} data-testid="pin-pad">
      <LockRounded color="primary" sx={{ fontSize: 40 }} />
      <Typography variant="h6" sx={{ mt: 1 }}>{title}</Typography>
      {subtitle && <Typography variant="body2" color="text.secondary">{subtitle}</Typography>}
      <Box sx={{ display: "flex", justifyContent: "center", gap: 1.5, my: 3, minHeight: 16 }}>
        {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
          <Box key={i} sx={{ width: 14, height: 14, borderRadius: "50%", bgcolor: i < pin.length ? "primary.main" : "action.disabledBackground" }} />
        ))}
      </Box>
      <Typography color="error" variant="body2" sx={{ minHeight: 20 }}>{error}</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 1.5, mt: 1 }}>
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <Button key={d} variant="outlined" onClick={() => press(d)} sx={{ height: 60, fontSize: 24, borderRadius: 4 }}>{d}</Button>
        ))}
        {bio ? <IconButton onClick={onBio} aria-label="Use fingerprint" sx={{ height: 60 }}><FingerprintRounded sx={{ fontSize: 32 }} /></IconButton> : <Box />}
        <Button variant="outlined" onClick={() => press("0")} sx={{ height: 60, fontSize: 24, borderRadius: 4 }}>0</Button>
        <IconButton onClick={() => setPinValue((p) => p.slice(0, -1))} aria-label="Delete digit" sx={{ height: 60 }}><BackspaceRounded /></IconButton>
      </Box>
      <Box sx={{ display: "flex", gap: 1, mt: 3 }}>
        {onCancel && <Button fullWidth onClick={onCancel}>Cancel</Button>}
        <Button fullWidth variant="contained" disabled={pin.length < 4} onClick={() => onDone(pin)} data-testid="pin-ok">OK</Button>
      </Box>
    </Box>
  );
}

/** Answers requireAuth() calls. */
export function AuthDialog() {
  const req = useSecurity((s) => s.request);
  const bioId = useSecurity((s) => s.bioId);
  const [err, setErr] = useState("");
  if (!req) return null;
  return (
    <Dialog open fullWidth maxWidth="xs" onClose={() => answerAuth(false)}>
      <Keypad title="Enter your PIN" subtitle={req.reason} error={err} bio={!!bioId}
        onBio={async () => (await verifyBiometric()) ? answerAuth(true) : setErr("Fingerprint not recognised")}
        onCancel={() => { setErr(""); answerAuth(false); }}
        onDone={async (pin) => { if (await checkPin(pin)) { setErr(""); answerAuth(true); } else setErr("Wrong PIN"); }} />
    </Dialog>
  );
}

/** Full-screen lock when "Lock app on open" is on. */
export function LockScreen() {
  const { lockOnOpen, pinHash, unlocked, bioId } = useSecurity();
  const [err, setErr] = useState("");
  useEffect(() => {
    if (lockOnOpen && pinHash && !unlocked && bioId) verifyBiometric().then((ok) => ok && useSecurity.setState({ unlocked: true }));
  }, []);
  if (!lockOnOpen || !pinHash || unlocked) return null;
  return (
    <Box sx={{ position: "fixed", inset: 0, zIndex: 3000, bgcolor: "background.default", display: "grid", placeItems: "center" }}>
      <Keypad title="Nimbus is locked" error={err} bio={!!bioId}
        onBio={async () => (await verifyBiometric()) ? useSecurity.setState({ unlocked: true }) : setErr("Fingerprint not recognised")}
        onDone={async (pin) => (await checkPin(pin)) ? useSecurity.setState({ unlocked: true }) : setErr("Wrong PIN")} />
    </Box>
  );
}

export function PinSetup({ onClose }: { onClose: (ok: boolean) => void }) {
  const [first, setFirst] = useState<string | null>(null);
  const [err, setErr] = useState("");
  return (
    <Dialog open fullWidth maxWidth="xs" onClose={() => onClose(false)}>
      <Keypad key={first ? "confirm" : "new"} title={first ? "Confirm your PIN" : "Choose a PIN"} subtitle="4 to 8 digits" error={err}
        onCancel={() => onClose(false)}
        onDone={async (pin) => {
          if (!first) { setFirst(pin); setErr(""); return; }
          if (pin !== first) { setFirst(null); setErr("PINs didn't match. Try again."); return; }
          await setPin(pin);
          onClose(true);
        }} />
    </Dialog>
  );
}
