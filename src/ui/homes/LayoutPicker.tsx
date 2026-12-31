// Settings → Appearance: choose the home screen, with a small drawing of each.
import { CheckCircleRounded } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import type { HomeLayout } from "../../core/homeData";
import { useSettings } from "../../core/settings";
import { useDesk } from "../desk/parts";

const LAYOUTS: { key: HomeLayout; name: string; text: string }[] = [
  { key: "drive", name: "Drive", text: "Suggested folders and the files you're likely to open next" },
  { key: "dashboard", name: "Dashboard", text: "Storage, backups, uploads and quick actions at a glance" },
  { key: "types", name: "Browse by type", text: "Documents, images, videos, PDFs and more, with counts" },
  { key: "search", name: "Search first", text: "A big search box, suggestions and where you left off" },
];

const TONES = ["#e5484d", "#2f9e62", "#3b7bf2", "#8b5cf6", "#c08a06", "#139e96", "#d6409f", "#5f9f16"];

function Drawing({ kind }: { kind: HomeLayout }) {
  const d = useDesk();
  const bar = (w: string | number, o = 0.45, h = 4) => <Box sx={{ height: h, width: w, borderRadius: 2, bgcolor: "text.secondary", opacity: o }} />;
  const tile = (i: number, h = 14) => <Box key={i} sx={{ height: h, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, display: "flex", alignItems: "center", gap: 0.4, px: 0.4 }}><Box sx={{ width: 7, height: 7, borderRadius: 0.5, bgcolor: TONES[i % 8], flexShrink: 0 }} />{bar("60%", 0.35, 3)}</Box>;
  let body: React.ReactNode;
  if (kind === "drive") {
    body = (
      <>
        {bar(40, 0.8, 5)}
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.4, my: 0.75 }}>{[4, 1, 2, 3].map((i) => tile(i))}</Box>
        {[0, 2, 1, 3, 6].map((i) => (
          <Box key={i} sx={{ display: "flex", alignItems: "center", gap: 0.5, py: 0.3, borderBottom: 1, borderColor: d.line }}>
            <Box sx={{ width: 7, height: 7, borderRadius: 0.5, bgcolor: TONES[i] }} />{bar("38%", 0.4, 3)}<Box sx={{ flex: 1 }} />{bar("18%", 0.25, 3)}
          </Box>
        ))}
      </>
    );
  } else if (kind === "dashboard") {
    body = (
      <>
        {bar(44, 0.8, 5)}
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.4, my: 0.6 }}>
          {[0, 1, 2, 3].map((i) => <Box key={i} sx={{ height: 9, borderRadius: 1, bgcolor: i ? d.card : "primary.main", border: 1, borderColor: i ? d.line : "primary.main" }} />)}
        </Box>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 0.4 }}>
          <Box sx={{ height: 34, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, p: 0.4, display: "flex", flexDirection: "column", justifyContent: "flex-end" }}>
            <Box sx={{ display: "flex", height: 3, borderRadius: 2, overflow: "hidden" }}>{[3, 2, 1, 1].map((f, i) => <Box key={i} sx={{ flex: f, bgcolor: TONES[[3, 4, 1, 2][i]] }} />)}</Box>
          </Box>
          <Box sx={{ height: 34, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, p: 0.4, display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 0.25, alignContent: "end" }}>
            {[5, 3, 6, 2, 0, 7].map((t) => <Box key={t} sx={{ height: 6, borderRadius: 0.4, bgcolor: TONES[t], opacity: 0.75 }} />)}
          </Box>
          <Box sx={{ height: 34, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, p: 0.4, display: "flex", flexDirection: "column", justifyContent: "center", gap: 0.6 }}>
            {[70, 30, 85].map((w, i) => <Box key={i} sx={{ height: 3, borderRadius: 2, bgcolor: d.field }}><Box sx={{ width: `${w}%`, height: "100%", borderRadius: 2, bgcolor: "primary.main" }} /></Box>)}
          </Box>
        </Box>
      </>
    );
  } else if (kind === "types") {
    body = (
      <>
        <Box sx={{ height: 8, borderRadius: 4, bgcolor: d.field }} />
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 0.4, my: 0.6 }}>
          {["#f2c94c", "#4cd39a", "#a98bf5"].map((c) => <Box key={c} sx={{ height: 12, borderRadius: 1, bgcolor: c, opacity: 0.45 }} />)}
        </Box>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.4 }}>{[2, 5, 3, 6, 0, 4, 7, 1].map((i) => tile(i, 15))}</Box>
      </>
    );
  } else {
    body = (
      <Box sx={{ display: "flex", flexDirection: "column", alignItems: "center", pt: 0.75 }}>
        {bar("55%", 0.8, 6)}
        <Box sx={{ width: "72%", height: 11, borderRadius: 1.5, border: 1.5, borderColor: "text.primary", my: 0.75, opacity: 0.8 }} />
        <Box sx={{ display: "flex", gap: 0.4, mb: 0.9 }}>{[16, 20, 14, 18].map((w, i) => <Box key={i} sx={{ width: w, height: 5, borderRadius: 3, bgcolor: d.field }} />)}</Box>
        <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.4, width: "86%" }}>
          {[0, 0, 1, 2].map((t, i) => <Box key={i} sx={{ height: 20, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, display: "grid", placeItems: "center" }}><Box sx={{ width: 8, height: 8, borderRadius: 0.5, bgcolor: TONES[t] }} /></Box>)}
        </Box>
      </Box>
    );
  }
  return <Box sx={{ height: 108, borderRadius: "10px", overflow: "hidden", border: 1, borderColor: d.line, bgcolor: d.main, p: 0.9 }}>{body}</Box>;
}

export function LayoutPicker() {
  const d = useDesk();
  const layout = useSettings((s) => s.layout);
  const set = useSettings((s) => s.set);
  return (
    <Box sx={{ width: "100%" }} data-testid="layout-picker">
      <Typography fontSize={14} fontWeight={600} sx={{ mb: 0.25 }}>Home screen</Typography>
      <Typography fontSize={13} color="text.secondary" sx={{ mb: 1.5 }}>What you see first when Nimbus opens, on this device.</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: 1.5 }} role="radiogroup" aria-label="Home screen">
        {LAYOUTS.map((l) => {
          const on = layout === l.key;
          return (
            <Box key={l.key} component="button" role="radio" aria-checked={on} data-testid={`layout-${l.key}`} onClick={() => set({ layout: l.key })}
              sx={{ all: "unset", cursor: "pointer", p: 1.25, borderRadius: "14px", border: 2, borderColor: on ? "primary.main" : d.line, bgcolor: on ? "action.hover" : "transparent", transition: "border-color var(--go-fast), background-color var(--go-fast)",
                "&:hover": { borderColor: on ? "primary.main" : "text.secondary" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 } }}>
              <Drawing kind={l.key} />
              <Box sx={{ display: "flex", alignItems: "center", gap: 0.75, mt: 1.25 }}>
                <Typography fontWeight={700} fontSize={14.5}>{l.name}</Typography>
                {on && <CheckCircleRounded color="primary" sx={{ fontSize: 18 }} />}
              </Box>
              <Typography fontSize={12.5} color="text.secondary" sx={{ mt: 0.25 }}>{l.text}</Typography>
            </Box>
          );
        })}
      </Box>
    </Box>
  );
}
