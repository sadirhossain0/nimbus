// Settings → Text in photos and PDFs: find files by the words written in them, worked out on this device.
import { TextSnippetRounded } from "@mui/icons-material";
import { Alert, Box, Button, Checkbox, FormControlLabel, LinearProgress, ListItem, ListItemIcon, ListItemText, Switch, Typography } from "@mui/material";
import { LANGS, removeTextSearch, setTextLangs, setTextMobile, setTextSearch, useTextSearch, type Lang } from "../core/textSearch";
import { useEngines } from "../core/engines";
import { confirm, notify } from "./store";

const mb = (n: number) => `${Math.max(1, Math.round(n / 1e6))} MB`;

export function TextSearchSettings() {
  const inside = useEngines((s) => s.bundled);
  const { on, langs, mobile, waitingWifi, phase, got, size, done, total, error, photoError } = useTextSearch();
  const engineMb = mb(3.9e6 + langs.reduce((s, l) => s + LANGS[l].size, 0));
  const status =
    phase === "download" ? (size ? `${inside ? "Loading" : "Downloading"} the text reader… ${mb(got)} of ${mb(size)}` : "Getting ready…")
    : phase === "index" && waitingWifi ? `Waiting for Wi-Fi · ${done} of ${total} read`
    : phase === "index" ? `Reading your photos and PDFs… ${done} of ${total}`
    : phase === "ready" ? `Ready · ${total} file${total === 1 ? "" : "s"}`
    : "";
  const toggle = (l: Lang, yes: boolean) => {
    const next = yes ? [...new Set([...langs, l])] : langs.filter((x) => x !== l);
    if (next.length) void setTextLangs(next);
  };
  return (
    <>
      <ListItem secondaryAction={<Switch edge="end" checked={on} onChange={(e) => setTextSearch(e.target.checked)} inputProps={{ "aria-label": "Search text in photos and PDFs", "data-testid": "ocr-on" } as any} />}>
        <ListItemIcon><TextSnippetRounded /></ListItemIcon>
        <ListItemText
          primary="Search text in photos and PDFs"
          secondary={`Find a receipt, a ticket or a screenshot by the words written in it. Read on this device: your files and searches aren't sent anywhere. ${inside ? "The text reader comes with the app, so nothing is downloaded for it." : `For photos, about ${engineMb} is downloaded once.`}`}
        />
      </ListItem>
      {on && (
        <Box sx={{ px: 2, pb: 2 }} data-testid="ocr-status">
          {error ? (
            <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => setTextSearch(true)}>Try again</Button>}>{error}</Alert>
          ) : (
            <>
              <Typography variant="body2" color="text.secondary">{status}</Typography>
              {(phase === "download" || phase === "index") && (
                <LinearProgress sx={{ mt: 1 }} variant={phase === "download" && !size ? "indeterminate" : "determinate"} value={phase === "download" ? (size ? (got / size) * 100 : 0) : total ? (done / total) * 100 : 0} />
              )}
              {photoError && <Alert severity="info" sx={{ mt: 1 }} data-testid="ocr-photo-error" action={<Button color="inherit" size="small" onClick={() => setTextLangs(langs)}>Try again</Button>}>{photoError}</Alert>}
            </>
          )}
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1.5 }}>Languages in photos</Typography>
          <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1 }}>
            {(Object.keys(LANGS) as Lang[]).map((l) => (
              <FormControlLabel key={l} label={LANGS[l].label}
                control={<Checkbox size="small" checked={langs.includes(l)} disabled={langs.length === 1 && langs.includes(l)} onChange={(e) => toggle(l, e.target.checked)} inputProps={{ "data-testid": `ocr-lang-${l}` } as any} />} />
            ))}
          </Box>
          <FormControlLabel sx={{ mt: 0.5 }} label="Also on mobile data"
            control={<Checkbox size="small" checked={mobile} onChange={(e) => setTextMobile(e.target.checked)} inputProps={{ "data-testid": "ocr-mobile" } as any} />} />
          <Typography variant="caption" color="text.secondary" component="div">
            Each file is downloaded once to read it, so on a big library this can be a lot of data. PDFs are searched in any language. Vault files are never read. Photos are downloaded one at a time to read them, after your own uploads and downloads.
          </Typography>
        </Box>
      )}
      {(on || phase !== "off" || done > 0) && (
        <Box sx={{ px: 2, pb: 2, mt: on ? -1 : 0 }}>
          <Button size="small" sx={{ ml: -1 }} data-testid="ocr-remove" onClick={async () => {
            if (await confirm("Remove text search?", "The text reader and the words it found in your files are deleted from this device. Your files stay as they are.", "Remove")) {
              await removeTextSearch();
              notify("Text search removed from this device");
            }
          }}>Remove from this device</Button>
        </Box>
      )}
    </>
  );
}
