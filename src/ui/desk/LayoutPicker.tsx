// Settings → Appearance: choose the desktop layout, with a small drawing of each.
import { CheckCircleRounded } from "@mui/icons-material";
import { Box, Typography } from "@mui/material";
import { useSettings } from "../../core/settings";
import { go } from "../store";
import { useDesk } from "./parts";

const LAYOUTS = [
  { key: "studio", name: "Studio", text: "Files first: folders, recent files and a details pane" },
  { key: "lightbox", name: "Lightbox", text: "Photos first: a big picture grid with albums" },
] as const;

function Drawing({ kind }: { kind: "studio" | "lightbox" }) {
  const d = useDesk();
  const line = (w: string | number, o = 0.5) => <Box sx={{ height: 4, width: w, borderRadius: 2, bgcolor: "text.secondary", opacity: o }} />;
  const tones = ["#e7a07f", "#8f7bd8", "#5fb0b4", "#7fb3e8", "#d57a9b", "#c9a46a", "#6fae86", "#9a8fe0"];
  return (
    <Box sx={{ display: "flex", height: 108, borderRadius: "10px", overflow: "hidden", border: 1, borderColor: d.line, bgcolor: d.main }}>
      <Box sx={{ width: 46, bgcolor: d.side, borderRight: 1, borderColor: d.line, p: 0.75, display: "flex", flexDirection: "column", gap: 0.6 }}>
        <Box sx={{ height: 6, borderRadius: 1, bgcolor: "primary.main", opacity: 0.8 }} />
        {[30, 26, 32, 22, 28, 24].map((w, i) => <Box key={i}>{line(w, 0.35)}</Box>)}
      </Box>
      {kind === "studio" ? (
        <>
          <Box sx={{ flex: 1, p: 0.9 }}>
            <Box sx={{ display: "flex", justifyContent: "flex-end", mb: 0.75 }}><Box sx={{ width: 44, height: 7, borderRadius: 1, bgcolor: d.field }} /></Box>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.5, mb: 0.75 }}>
              {[0, 1, 2, 3].map((i) => <Box key={i} sx={{ height: 16, borderRadius: 1, bgcolor: d.card, border: 1, borderColor: d.line, position: "relative", "&::after": { content: '""', position: "absolute", left: 3, top: 3, width: 8, height: 6, borderRadius: 0.5, bgcolor: tones[i], opacity: 0.9 } }} />)}
            </Box>
            <Box sx={{ display: "grid", gridTemplateColumns: "repeat(4, 1fr)", gap: 0.5 }}>
              {[4, 5, 6, 7, 0, 1, 2, 3].map((t, i) => <Box key={i} sx={{ height: 17, borderRadius: 1, bgcolor: tones[t], opacity: 0.75, outline: i === 0 ? "1.5px solid" : "none", outlineColor: "primary.main" }} />)}
            </Box>
          </Box>
          <Box sx={{ width: 38, bgcolor: d.pane, borderLeft: 1, borderColor: d.line, p: 0.6, display: "flex", flexDirection: "column", gap: 0.5 }}>
            <Box sx={{ height: 22, borderRadius: 1, bgcolor: tones[4], opacity: 0.8 }} />
            {line("80%", 0.5)}{line("60%", 0.3)}{line("70%", 0.3)}
          </Box>
        </>
      ) : (
        <Box sx={{ flex: 1, p: 0.9 }}>
          <Box sx={{ display: "flex", gap: 0.5, alignItems: "center", mb: 0.75 }}>
            <Box sx={{ width: 34, height: 7, borderRadius: 1, bgcolor: "text.primary", opacity: 0.85 }} />
            {[0, 1, 2].map((i) => <Box key={i} sx={{ width: 14, height: 6, borderRadius: 3, bgcolor: i ? d.field : "text.primary", opacity: i ? 1 : 0.7 }} />)}
          </Box>
          {[[1.5, 1, 1.4, 0.8], [1, 1.6, 0.9, 1.3], [1.2, 0.9, 1.5, 1]].map((row, r) => (
            <Box key={r} sx={{ display: "flex", gap: 0.4, mb: 0.4 }}>
              {row.map((f, i) => <Box key={i} sx={{ flex: f, height: 25, borderRadius: 0.75, bgcolor: tones[(r * 4 + i) % tones.length], opacity: 0.8 }} />)}
            </Box>
          ))}
        </Box>
      )}
    </Box>
  );
}

export function LayoutPicker() {
  const d = useDesk();
  const layout = useSettings((s) => s.layout);
  const set = useSettings((s) => s.set);
  return (
    <Box sx={{ width: "100%" }} data-testid="layout-picker">
      <Typography fontSize={14} fontWeight={600} sx={{ mb: 0.25 }}>Layout</Typography>
      <Typography fontSize={13} color="text.secondary" sx={{ mb: 1.5 }}>How Nimbus looks on computers and other big screens. Phones keep their own layout.</Typography>
      <Box sx={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 1.5 }} role="radiogroup" aria-label="Layout">
        {LAYOUTS.map((l) => {
          const on = layout === l.key;
          return (
            <Box key={l.key} component="button" role="radio" aria-checked={on} data-testid={`layout-${l.key}`}
              onClick={() => { set({ layout: l.key }); go("settings"); }}
              sx={{ all: "unset", cursor: "pointer", p: 1.25, borderRadius: "14px", border: 2, borderColor: on ? "primary.main" : d.line, bgcolor: on ? "action.hover" : "transparent", "&:hover": { borderColor: on ? "primary.main" : "text.secondary" }, "&:focus-visible": { outline: "2px solid", outlineColor: "primary.main", outlineOffset: 2 } }}>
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
