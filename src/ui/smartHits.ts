// How many files the search sections found by what's in them (text, photo content), so the
// results don't say "No matches" above files that were found.
import { useEffect } from "react";
import { create } from "zustand";

export const useSmartHits = create<{ text: number; photo: number }>(() => ({ text: 0, photo: 0 }));

export function useReportHits(kind: "text" | "photo", n: number) {
  useEffect(() => {
    useSmartHits.setState({ [kind]: n });
  }, [kind, n]);
  useEffect(() => () => useSmartHits.setState({ [kind]: 0 }), [kind]);
}

export const useAnySmartHits = () => useSmartHits((s) => s.text + s.photo > 0);
