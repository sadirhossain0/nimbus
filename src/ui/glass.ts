/** Frosted glass for controls that float over a video, as players on the Mac have. Shared by both apps. */
export const GLASS = {
  bgcolor: "rgba(28,28,32,.62)", backdropFilter: "blur(28px) saturate(1.6)", WebkitBackdropFilter: "blur(28px) saturate(1.6)",
  border: "1px solid rgba(255,255,255,.13)", boxShadow: "0 18px 50px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.08)", borderRadius: "20px", color: "#fff",
} as const;

/** The browser's own subtitles move up while controls are on screen (`by`: how tall those are). */
export const liftCues = (shown: boolean, by: number) => ({
  "& video::-webkit-media-text-track-container, &::-webkit-media-text-track-container": { transform: shown ? `translateY(-${by}px)` : "none", transition: "transform var(--go-mid)" },
});
