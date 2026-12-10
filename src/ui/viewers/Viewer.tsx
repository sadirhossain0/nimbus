import { useUI } from "../store";
import { ArchiveViewer } from "./ArchiveViewer";
import { InfoView } from "./InfoView";
import { PdfViewer } from "./PdfViewer";
import { PhotoEditor } from "./PhotoEditor";
import { PhotoViewer } from "./PhotoViewer";
import { TextViewer } from "./TextViewer";
import { VideoPlayer } from "./VideoPlayer";

export function Viewer() {
  const v = useUI((s) => s.viewer);
  if (!v) return null;
  switch (v.kind) {
    case "photo":
      return <PhotoViewer key={v.file.key} file={v.file} list={v.list || [v.file]} />;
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
