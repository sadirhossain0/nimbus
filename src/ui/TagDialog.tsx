import { Autocomplete, Box, Button, Chip, Dialog, DialogActions, DialogContent, DialogTitle, TextField, Typography } from "@mui/material";
import { useEffect, useMemo, useState } from "react";
import { addTags, setTagsAndNote, useLibrary } from "../core/library";
import { normTag } from "../core/search";
import { busy, notify, setUI, useUI } from "./store";

const MAX_TAGS = 10;
const MAX_NOTE_PLAIN = 300;

/** Edit tags + note of one file, or add tags to several files. */
export function TagDialog() {
  const target = useUI((s) => s.tagTarget);
  const vault = !!target?.[0]?.vault;
  const files = useLibrary((s) => (vault ? s.vaultFiles : s.files));
  const known = useMemo(() => [...new Set(files.flatMap((f) => f.tags))].sort(), [files]);
  const single = target?.length === 1 ? files.find((f) => f.key === target[0].key) || target[0] : null;
  // Encrypted details take more room in Telegram's caption, so vault notes are shorter.
  const MAX_NOTE = vault ? 150 : MAX_NOTE_PLAIN;
  const [tags, setTags] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [input, setInput] = useState("");
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    setTags(single ? single.tags : []);
    setNote(single?.note || "");
    setInput("");
  }, [target]);

  if (!target) return null;
  const close = () => setUI({ tagTarget: null });
  const save = async () => {
    const pending = [...tags, ...input.split(/[\s,]+/)];
    const clean = [...new Set(pending.map(normTag).filter(Boolean))].slice(0, MAX_TAGS);
    close();
    const ok = await busy("Saving…", async () => {
      if (single) await setTagsAndNote(single, clean, note.slice(0, MAX_NOTE));
      else await addTags(target, clean);
      return true;
    });
    if (ok) notify(single ? "Saved" : `Tagged ${target.length} files`);
  };

  return (
    <Dialog open fullWidth maxWidth="xs" onClose={close} data-testid="tag-dialog">
      <DialogTitle>{single ? "Tags & note" : `Add tags to ${target.length} files`}</DialogTitle>
      <DialogContent>
        {single && <Typography variant="body2" color="text.secondary" noWrap sx={{ mb: 1.5 }}>{single.name}</Typography>}
        <Autocomplete multiple freeSolo options={known} value={tags} inputValue={input}
          open={menuOpen && input.length > 0} onOpen={() => setMenuOpen(true)} onClose={() => setMenuOpen(false)}
          onInputChange={(_, v) => {
            // A space or comma finishes a tag (also when several are pasted at once).
            if (/[\s,]/.test(v)) {
              const pieces = v.split(/[\s,]+/);
              const rest = /[\s,]$/.test(v) ? "" : pieces.pop() || "";
              const done = pieces.map(normTag).filter(Boolean);
              if (done.length) setTags((t) => [...new Set([...t, ...done])].slice(0, MAX_TAGS));
              setInput(rest);
            } else setInput(v);
          }}
          onChange={(_, v) => setTags([...new Set((v as string[]).map(normTag).filter(Boolean))].slice(0, MAX_TAGS))}
          renderTags={(value, getTagProps) => value.map((t, i) => <Chip {...getTagProps({ index: i })} key={t} label={`#${t}`} size="small" />)}
          renderInput={(params) => <TextField {...params} label="Tags" placeholder={tags.length ? "" : "college, receipts…"} helperText={`Up to ${MAX_TAGS} tags. Search them later with #tag.`} />}
          sx={{ mt: 1 }} />
        {single && (
          <TextField fullWidth multiline minRows={3} label="Note" value={note} onChange={(e) => setNote(e.target.value.slice(0, MAX_NOTE))}
            helperText={`${note.length}/${MAX_NOTE} · stored in your Telegram with the file`} sx={{ mt: 2 }} inputProps={{ "aria-label": "Note" }} />
        )}
        <Box />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2 }}>
        <Button onClick={close}>Cancel</Button>
        <Button variant="contained" onClick={save} data-testid="tag-save">Save</Button>
      </DialogActions>
    </Dialog>
  );
}
