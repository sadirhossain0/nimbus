/**
 * "Keyboard shortcuts": a list of the app's real shortcuts, opened with ? on a computer (or from
 * Settings). Shared by Nimbus and Nimbus TV; each passes its own groups.
 */
import { CloseRounded } from "@mui/icons-material";
import { Box, Dialog, DialogContent, DialogTitle, IconButton, Typography } from "@mui/material";
import { create } from "zustand";

/** One shortcut: `keys` are alternatives, each a list of keys pressed together. */
export interface Shortcut {
  label: string;
  keys: string[][];
}
export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

export const isMac = () =>
  (window as any).NimbusDesktop?.platform === "darwin" || (!(window as any).NimbusDesktop && /Mac/i.test(navigator.platform || ""));
/** The command key's name here: ⌘ on a Mac, Ctrl elsewhere. */
export const modKey = () => (isMac() ? "⌘" : "Ctrl");
/** Alt is ⌥ on a Mac. */
export const altKey = () => (isMac() ? "⌥" : "Alt");

/** A keyboard and mouse computer (not a phone, a tablet or a TV remote). */
export const hasKeyboard = () =>
  !!(window as any).NimbusDesktop || (typeof matchMedia !== "undefined" && matchMedia("(hover: hover) and (pointer: fine)").matches);

export const useShortcutSheet = create<{ open: boolean }>(() => ({ open: false }));
export const openShortcuts = () => useShortcutSheet.setState({ open: true });
const close = () => useShortcutSheet.setState({ open: false });

const typing = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
};

let installed = false;
/** ? opens the sheet (not while typing, and not over another dialog). `allowed` can turn it off. */
export function installShortcutKey(allowed: () => boolean = () => true) {
  if (installed || typeof window === "undefined") return;
  installed = true;
  window.addEventListener("keydown", (e) => {
    if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    if (!hasKeyboard() || !allowed()) return;
    if (useShortcutSheet.getState().open) return close();
    if (document.querySelector(".MuiDialog-root")) return;
    e.preventDefault();
    openShortcuts();
  });
}

function Key({ k }: { k: string }) {
  return (
    <Box component="kbd" sx={{ display: "inline-grid", placeItems: "center", minWidth: 24, height: 24, px: 0.75, borderRadius: "6px", border: 1, borderColor: "divider", borderBottomWidth: 2,
      bgcolor: "action.hover", fontFamily: "inherit", fontSize: 12.5, fontWeight: 600, lineHeight: 1, whiteSpace: "nowrap" }}>
      {k}
    </Box>
  );
}

function Keys({ keys }: { keys: string[][] }) {
  return (
    <Box sx={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", alignItems: "center", gap: 0.5, flexShrink: 0 }}>
      {keys.map((combo, i) => (
        <Box key={i} sx={{ display: "contents" }}>
          {i > 0 && <Typography component="span" fontSize={12} color="text.secondary" sx={{ mx: 0.25 }}>or</Typography>}
          {combo.map((k, j) => <Key key={j} k={k} />)}
        </Box>
      ))}
    </Box>
  );
}

/** The sheet itself; render it once near the app's root. */
export function ShortcutSheet({ groups }: { groups: ShortcutGroup[] }) {
  const open = useShortcutSheet((s) => s.open);
  return (
    <Dialog open={open} onClose={close} maxWidth="md" fullWidth PaperProps={{ "data-nav-layer": true, "data-testid": "shortcut-sheet" } as any}>
      <DialogTitle sx={{ display: "flex", alignItems: "center", pr: 1.5 }}>
        <Box sx={{ flex: 1 }}>Keyboard shortcuts</Box>
        <IconButton onClick={close} aria-label="Close" data-nav data-nav-autofocus data-testid="shortcut-close"><CloseRounded /></IconButton>
      </DialogTitle>
      <DialogContent sx={{ pt: 0.5 }}>
        <Box sx={{ columnWidth: 320, columnGap: 5 }}>
          {groups.filter((g) => g.items.length).map((g) => (
            <Box key={g.title} sx={{ breakInside: "avoid", mb: 2.5 }}>
              <Typography fontSize={13} fontWeight={700} color="text.secondary" sx={{ mb: 0.75, textTransform: "uppercase", letterSpacing: ".06em" }}>{g.title}</Typography>
              {g.items.map((s) => (
                <Box key={s.label} sx={{ display: "flex", alignItems: "center", gap: 2, py: 0.6, borderBottom: 1, borderColor: "divider" }}>
                  <Typography fontSize={14} sx={{ flex: 1, minWidth: 0 }}>{s.label}</Typography>
                  <Keys keys={s.keys} />
                </Box>
              ))}
            </Box>
          ))}
        </Box>
        <Typography fontSize={13} color="text.secondary" sx={{ mt: 1 }}>Press ? any time to see this list.</Typography>
      </DialogContent>
    </Dialog>
  );
}
