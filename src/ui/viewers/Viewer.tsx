import { useEffect, useRef, useState } from "react";
import { useUI } from "../store";
import { ArchiveViewer } from "./ArchiveViewer";
import { InfoView } from "./InfoView";
import { PdfViewer } from "./PdfViewer";
import { PhotoEditor } from "./PhotoEditor";
import { PhotoViewer } from "./PhotoViewer";
import { TextViewer } from "./TextViewer";
import { VideoPlayer } from "./VideoPlayer";

export function Viewer() {
  const now = useUI((s) => s.viewer);
  // A closed photo stays a moment, on its way back to its thumbnail (the app itself already counts it as closed).
  const [last, setLast] = useState(now);
  const before = useRef(now);
  const opened = useRef(0);
  const fly = !before.current;
  if (now && fly) opened.current++;
  before.current = now;
  useEffect(() => {
    if (now) setLast(now);
  }, [now]);
  const v = now || (last?.kind === "photo" ? last : null);
  if (!v) return null;
  switch (v.kind) {
    case "photo":
      return <PhotoViewer key={`${v.file.key}:${opened.current}`} file={v.file} list={v.list || [v.file]} fly={fly} leaving={!now} onGone={() => setLast(null)} />;
    case "edit":
      return <PhotoEditor key={v.file.key} file={v.file} list={v.list} />;
    case "video":
      return <VideoPlayer key={v.file.key} file={v.file} list={v.list || [v.file]} />;
    case "pdf":
      return <PdfViewer file={v.file} />;
    case "archive":
      return <ArchiveViewer file={v.file} />;
    case "text":
      return <TextViewer file={v.file} />;
    default:
      return <InfoView file={v.file} />;
  }
}
