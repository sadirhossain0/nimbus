import { ArrowBackRounded, DownloadRounded } from "@mui/icons-material";
import { Box, CircularProgress, IconButton, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { readAll } from "../../core/reader";
import type { CloudFile } from "../../core/types";
import { actDownload } from "../actions";
import { setUI } from "../store";

export function TextViewer({ file, blob, title, onClose }: { file?: CloudFile; blob?: Blob; title?: string; onClose?: () => void }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    (async () => setText(await (blob || (await readAll(file!))).text()))().catch((e) => setText(`Error: ${e?.message || e}`));
  }, [file?.key, blob]);
  return (
    <Box sx={{ position: "fixed", inset: 0, zIndex: 1350, bgcolor: "background.default", display: "flex", flexDirection: "column" }} data-testid="text-viewer">
      <Box sx={{ display: "flex", alignItems: "center", gap: 1, p: 1, pt: "max(8px, env(safe-area-inset-top))", borderBottom: 1, borderColor: "divider" }}>
        <IconButton onClick={() => (onClose ? onClose() : setUI({ viewer: null }))} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Typography noWrap fontWeight={600} sx={{ flex: 1 }}>{title || file?.name}</Typography>
        {file && <IconButton onClick={() => actDownload([file])} aria-label="Download"><DownloadRounded /></IconButton>}
      </Box>
      <Box sx={{ flex: 1, overflow: "auto", p: 2 }}>
        {text === null ? <CircularProgress /> : (
          <Box component="pre" sx={{ m: 0, whiteSpace: "pre-wrap", wordBreak: "break-word", fontFamily: "ui-monospace, monospace", fontSize: 14 }}>{text}</Box>
        )}
      </Box>
    </Box>
  );
}
