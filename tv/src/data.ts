import { useLibrary } from "@core/library";
import { useMemo } from "react";
import { buildLibrary, type Title } from "./model";
import { useProgress } from "./progress";

/** All titles, rebuilt whenever the library or watch progress changes. */
export function useTitles(): Title[] {
  const files = useLibrary((s) => s.files);
  const progress = useProgress((s) => s.all);
  return useMemo(() => buildLibrary(files, progress), [files, progress]);
}

export function useTitle(id: string | undefined) {
  const titles = useTitles();
  return useMemo(() => titles.find((t) => t.id === id), [titles, id]);
}
