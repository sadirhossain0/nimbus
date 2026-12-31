import { plainText } from "../../core/plainError";
import { ArrowBackRounded, DownloadRounded, ZoomInRounded, ZoomOutRounded } from "@mui/icons-material";
import { Box, CircularProgress, IconButton, Typography } from "@mui/material";
import { useEffect, useRef, useState } from "react";
import { readAll } from "../../core/reader";
import type { CloudFile } from "../../core/types";
import { actDownload } from "../actions";
import { setUI } from "../store";

function Page({ doc, n, width }: { doc: any; n: number; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [visible, setVisible] = useState(n <= 2);
  const [ratio, setRatio] = useState(1.414);
  useEffect(() => {
    const io = new IntersectionObserver(([e]) => e.isIntersecting && setVisible(true), { rootMargin: "600px" });
    io.observe(ref.current!);
    return () => io.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    let task: any;
    (async () => {
      const page = await doc.getPage(n);
      const base = page.getViewport({ scale: 1 });
      setRatio(base.height / base.width);
      const dpr = window.devicePixelRatio || 1;
      const viewport = page.getViewport({ scale: (width / base.width) * dpr });
      const c = ref.current!;
      c.width = viewport.width;
      c.height = viewport.height;
      task = page.render({ canvasContext: c.getContext("2d")!, viewport });
      await task.promise.catch(() => {});
    })();
    return () => task?.cancel?.();
  }, [visible, width]);
  return <canvas ref={ref} data-testid="pdf-page" style={{ width, height: width * ratio, background: "#fff", display: "block", margin: "0 auto 12px", borderRadius: 4 }} />;
}

export function PdfViewer({ file }: { file: CloudFile }) {
  const [doc, setDoc] = useState<any>(null);
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState("");
  const [zoom, setZoom] = useState(1);
  const [w, setW] = useState(Math.min(window.innerWidth - 24, 900));
  useEffect(() => {
    const r = () => setW(Math.min(window.innerWidth - 24, 900));
    window.addEventListener("resize", r);
    return () => window.removeEventListener("resize", r);
  }, []);
  useEffect(() => {
    (async () => {
      try {
        const pdfjs: any = await import("pdfjs-dist");
        pdfjs.GlobalWorkerOptions.workerSrc = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        const blob = await readAll(file, (n) => setProgress(n / file.size));
        setDoc(await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise);
      } catch (e: any) {
        setError(plainText(e));
      }
    })();
  }, [file.key]);
  return (
    <Box className="nb-view" sx={{ position: "fixed", inset: 0, zIndex: 1300, bgcolor: "background.default", display: "flex", flexDirection: "column" }} data-testid="pdf-viewer">
      <Box sx={{ display: "flex", alignItems: "center", gap: 0.5, p: 1, pt: "max(8px, var(--top-inset))", borderBottom: 1, borderColor: "divider" }}>
        <IconButton onClick={() => setUI({ viewer: null })} aria-label="Close"><ArrowBackRounded /></IconButton>
        <Box sx={{ flex: 1, minWidth: 0 }}>
          <Typography noWrap fontWeight={600}>{file.name}</Typography>
          {doc && <Typography variant="caption" color="text.secondary">{doc.numPages} pages</Typography>}
        </Box>
        <IconButton onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))} aria-label="Zoom out"><ZoomOutRounded /></IconButton>
        <IconButton onClick={() => setZoom((z) => Math.min(3, z + 0.25))} aria-label="Zoom in"><ZoomInRounded /></IconButton>
        <IconButton onClick={() => actDownload([file])} aria-label="Download"><DownloadRounded /></IconButton>
      </Box>
      <Box sx={{ flex: 1, overflow: "auto", p: 1.5, bgcolor: "action.hover" }}>
        {doc && Array.from({ length: doc.numPages }, (_, i) => <Page key={i} doc={doc} n={i + 1} width={w * zoom} />)}
        {!doc && !error && <Box sx={{ textAlign: "center", mt: 10 }}><CircularProgress /><Typography sx={{ mt: 1 }}>{Math.round(progress * 100)}%</Typography></Box>}
        {error && <Typography color="error" sx={{ p: 3 }}>{error}</Typography>}
      </Box>
    </Box>
  );
}
