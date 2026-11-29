import { Box, Button, Chip, Drawer, FormControlLabel, Switch, TextField, Typography } from "@mui/material";
import { useMemo, useState } from "react";
import { useLibrary } from "../core/library";
import { extOf } from "../core/meta";
import { emptyFilters, parseQuery, type Filters } from "../core/search";
import { setUI, useUI } from "./store";

const MB = 1024 * 1024;
const TIME_PRESETS = ["today", "this week", "this month", "this year", "last month"];
const SIZE_PRESETS: { label: string; f: Partial<Filters> }[] = [
  { label: "Under 10 MB", f: { maxSize: 10 * MB, minSize: undefined } },
  { label: "Over 100 MB", f: { minSize: 100 * MB, maxSize: undefined } },
  { label: "Over 1 GB", f: { minSize: 1024 * MB, maxSize: undefined } },
];

const dayInput = (t?: number) => (t === undefined ? "" : new Date(t - new Date(t).getTimezoneOffset() * 60000).toISOString().slice(0, 10));
const fmtDay = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <Box sx={{ mb: 2.5 }}>
      <Typography variant="subtitle2" fontWeight={700}>{title}</Typography>
      {hint && <Typography variant="caption" color="text.secondary">{hint}</Typography>}
      <Box sx={{ display: "flex", flexWrap: "wrap", gap: 1, mt: 1 }}>{children}</Box>
    </Box>
  );
}

export function FilterSheet({ open, onClose, results }: { open: boolean; onClose: () => void; results: number }) {
  const filters = useUI((s) => s.filters);
  const files = useLibrary((s) => s.files);
  const [custom, setCustom] = useState(false);
  const set = (p: Partial<Filters>) => setUI({ filters: { ...filters, ...p } });

  const { exts, tags } = useMemo(() => {
    const ec = new Map<string, number>();
    const tc = new Map<string, number>();
    for (const f of files) {
      if (f.trashed) continue;
      const e = extOf(f.name);
      if (e) ec.set(e, (ec.get(e) || 0) + 1);
      for (const t of f.tags) tc.set(t, (tc.get(t) || 0) + 1);
    }
    const top = (m: Map<string, number>, n: number) => [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map((x) => x[0]);
    return { exts: top(ec, 14), tags: top(tc, 30) };
  }, [files]);

  const presets = TIME_PRESETS.map((p) => ({ p, f: parseQuery(p).filters }));
  const timeOn = (from?: number, to?: number) => filters.from === from && filters.to === to;
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <Drawer anchor="bottom" open={open} onClose={onClose} PaperProps={{ sx: { borderTopLeftRadius: 28, borderTopRightRadius: 28, maxHeight: "88vh", maxWidth: 640, mx: "auto" } }}>
      <Box sx={{ width: 36, height: 4, bgcolor: "divider", borderRadius: 2, mx: "auto", mt: 1.5 }} />
      <Box sx={{ px: 2.5, pt: 2, pb: 1, overflow: "auto" }} data-testid="filter-sheet">
        <Typography variant="h6" sx={{ mb: 2 }}>Filters</Typography>

        <Section title="Uploaded" hint="Uses the date each file was uploaded to your cloud.">
          <Chip label="Any time" color={filters.from === undefined && filters.to === undefined ? "primary" : "default"}
            onClick={() => { setCustom(false); set({ from: undefined, to: undefined, timeLabel: undefined }); }} />
          {presets.map(({ p, f }) => (
            <Chip key={p} label={p[0].toUpperCase() + p.slice(1)} color={timeOn(f.from, f.to) ? "primary" : "default"}
              onClick={() => { setCustom(false); set({ from: f.from, to: f.to, timeLabel: f.timeLabel }); }} />
          ))}
          <Chip label="Pick dates…" color={custom ? "primary" : "default"} onClick={() => setCustom(true)} />
          {custom && (
            <Box sx={{ display: "flex", gap: 1.5, width: "100%", mt: 1 }}>
              <TextField type="date" label="From" size="small" InputLabelProps={{ shrink: true }} value={dayInput(filters.from)} sx={{ flex: 1 }}
                onChange={(e) => {
                  const from = e.target.value ? new Date(e.target.value + "T00:00").getTime() : undefined;
                  set({ from, timeLabel: `Uploaded ${from ? fmtDay(from) : "…"} – ${filters.to ? fmtDay(filters.to - 1) : "now"}` });
                }} />
              <TextField type="date" label="To" size="small" InputLabelProps={{ shrink: true }} value={dayInput(filters.to !== undefined ? filters.to - 86400000 : undefined)} sx={{ flex: 1 }}
                onChange={(e) => {
                  const to = e.target.value ? new Date(e.target.value + "T00:00").getTime() + 86400000 : undefined;
                  set({ to, from: filters.from ?? 0, timeLabel: `Uploaded ${filters.from ? fmtDay(filters.from) : "…"} – ${to ? fmtDay(to - 1) : "now"}` });
                }} />
            </Box>
          )}
        </Section>

        <Section title="Size">
          <Chip label="Any size" color={filters.minSize === undefined && filters.maxSize === undefined ? "primary" : "default"} onClick={() => set({ minSize: undefined, maxSize: undefined })} />
          {SIZE_PRESETS.map((s) => (
            <Chip key={s.label} label={s.label} color={filters.minSize === s.f.minSize && filters.maxSize === s.f.maxSize ? "primary" : "default"} onClick={() => set(s.f)} />
          ))}
          <Box sx={{ display: "flex", gap: 1.5, width: "100%", mt: 1 }}>
            <TextField type="number" size="small" label="Min MB" value={filters.minSize !== undefined ? Math.round(filters.minSize / MB) : ""} sx={{ flex: 1 }}
              onChange={(e) => set({ minSize: e.target.value === "" ? undefined : Number(e.target.value) * MB })} inputProps={{ min: 0, "aria-label": "Minimum size in MB" }} />
            <TextField type="number" size="small" label="Max MB" value={filters.maxSize !== undefined ? Math.round(filters.maxSize / MB) : ""} sx={{ flex: 1 }}
              onChange={(e) => set({ maxSize: e.target.value === "" ? undefined : Number(e.target.value) * MB })} inputProps={{ min: 0, "aria-label": "Maximum size in MB" }} />
          </Box>
        </Section>

        {exts.length > 0 && (
          <Section title="File type">
            {exts.map((e) => (
              <Chip key={e} label={`.${e}`} color={filters.exts.includes(e) ? "primary" : "default"} onClick={() => set({ exts: toggle(filters.exts, e) })} />
            ))}
          </Section>
        )}

        {tags.length > 0 && (
          <Section title="Tags">
            {tags.map((t) => (
              <Chip key={t} label={`#${t}`} color={filters.tags.includes(t) ? "primary" : "default"} onClick={() => set({ tags: toggle(filters.tags, t) })} />
            ))}
          </Section>
        )}

        <FormControlLabel control={<Switch checked={!!filters.fav} onChange={(e) => set({ fav: e.target.checked || undefined })} />} label="Starred only" />
        <FormControlLabel control={<Switch checked={!!filters.offline} onChange={(e) => set({ offline: e.target.checked || undefined })} />} label="Available offline" />
      </Box>
      <Box sx={{ display: "flex", gap: 1, p: 2, pt: 1, borderTop: 1, borderColor: "divider" }}>
        <Button onClick={() => { setCustom(false); setUI({ filters: emptyFilters() }); }}>Clear all</Button>
        <Button variant="contained" sx={{ flex: 1 }} onClick={onClose} data-testid="filter-apply">Show {results} result{results === 1 ? "" : "s"}</Button>
      </Box>
    </Drawer>
  );
}
