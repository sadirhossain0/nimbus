import { DownloadRounded, ShareRounded, VerifiedRounded } from "@mui/icons-material";
import { Alert, Box, Button, Dialog, DialogActions, DialogContent, DialogTitle, LinearProgress, Table, TableBody, TableCell, TableRow, Typography } from "@mui/material";
import { useState } from "react";
import { useLibrary } from "../../core/library";
import type { CloudFile } from "../../core/types";
import { actDownload, actShare, actVerify } from "../actions";
import { fmtSize, FileThumb } from "../common";
import { setUI } from "../store";

export function InfoView({ file: initial }: { file: CloudFile }) {
  const file = useLibrary((s) => s.files.find((f) => f.key === initial.key) || s.vaultFiles.find((f) => f.key === initial.key)) || initial;
  const dest = useLibrary((s) => s.backend?.destinationLabel());
  const [verify, setVerify] = useState<{ p: number; result?: string } | null>(null);
  const rows: [string, React.ReactNode][] = [
    ["Name", file.name],
    ...(file.vault ? [["Protection", "Private vault · encrypted on this device (AES-256)"] as [string, React.ReactNode]] : []),
    ["Type", file.mime],
    ["Size", `${fmtSize(file.size)} (${file.size.toLocaleString()} bytes)`],
    ["Folder", file.folder === "/" ? "Home" : file.folder],
    ["Uploaded", new Date(file.date).toLocaleString()],
    ...(file.taken ? [["Taken", new Date(file.taken).toLocaleString()] as [string, React.ReactNode]] : []),
    ...(file.tags.length ? [["Tags", file.tags.map((t) => "#" + t).join("  ")] as [string, React.ReactNode]] : []),
    ...(file.note ? [["Note", <Box component="span" sx={{ whiteSpace: "pre-wrap" }}>{file.note}</Box>] as [string, React.ReactNode]] : []),
    ["Stored in", file.src === "saved" ? "Saved Messages (Quick Save)" : dest],
    ["Parts", file.partCount > 1 ? `${file.partCount} parts${file.missing.length ? ` — missing: ${file.missing.map((i) => i + 1).join(", ")}` : " — all present"}` : "1 (not split)"],
    ["Message IDs", file.parts.map((p) => p.id).join(", ")],
    ["SHA-256", file.hash ? <Box component="span" sx={{ wordBreak: "break-all", fontFamily: "monospace", fontSize: 12 }}>{file.hash}</Box> : "Not recorded"],
  ];
  const run = async () => {
    setVerify({ p: 0 });
    try {
      const result = await actVerify(file, (p) => setVerify({ p }));
      setVerify({ p: 1, result });
    } catch (e: any) {
      setVerify({ p: 1, result: `❌ ${e?.message || e}` });
    }
  };
  return (
    <Dialog open fullWidth maxWidth="sm" onClose={() => setUI({ viewer: null })}>
      <DialogTitle sx={{ display: "flex", gap: 1.5, alignItems: "center" }}>
        <FileThumb file={file} size={44} />
        <Typography variant="h6" noWrap>File info</Typography>
      </DialogTitle>
      <DialogContent>
        {file.missing.length > 0 && <Alert severity="warning" sx={{ mb: 2 }}>Some parts of this file are missing in Telegram, so it can't be opened or downloaded. Re-upload the original file to repair it.</Alert>}
        <Table size="small">
          <TableBody>
            {rows.map(([k, v]) => (
              <TableRow key={k}>
                <TableCell sx={{ color: "text.secondary", width: 110, verticalAlign: "top", pl: 0 }}>{k}</TableCell>
                <TableCell sx={{ wordBreak: "break-word", pr: 0 }}>{v}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        {verify && (
          <Box sx={{ mt: 2 }}>
            {verify.result ? <Alert severity={verify.result.startsWith("❌") ? "error" : "success"} sx={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }} data-testid="verify-result">{verify.result}</Alert>
              : <><Typography variant="body2">Checking integrity… {Math.round(verify.p * 100)}%</Typography><LinearProgress variant="determinate" value={verify.p * 100} /></>}
          </Box>
        )}
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2, flexWrap: "wrap", gap: 1 }}>
        <Button startIcon={<VerifiedRounded />} onClick={run} disabled={!!verify && !verify.result}>Check integrity</Button>
        <Button startIcon={<ShareRounded />} onClick={() => actShare(file)} disabled={!!file.missing.length}>Share</Button>
        <Button variant="contained" startIcon={<DownloadRounded />} onClick={() => { actDownload([file]); }} disabled={!!file.missing.length}>Download</Button>
      </DialogActions>
    </Dialog>
  );
}
