/**
 * How photo tiles and file cards look. They're drawn by the hundred, so it's one shared stylesheet
 * rather than style objects per tile (those were most of the time it took a big library to open).
 * What moves is only ever moved or faded, never resized: that stays smooth on 120 Hz screens too.
 */
import type { Theme } from "@mui/material";
import { FAST } from "../core/motion";
import { DESK } from "../theme";

export const tileVars = (t: Theme) => {
  const dark = t.palette.mode === "dark";
  return { ":root": {
    "--nb-primary": t.palette.primary.main, "--nb-on-primary": t.palette.primary.contrastText, "--nb-dim": t.palette.text.secondary,
    "--nb-sel": t.palette.action.selected, "--nb-pic": dark ? "#2a2b30" : "#e9e9ee", "--nb-main": (dark ? DESK.dark : DESK.light).main,
  } };
};

export const TILE_CSS = `
.pt{position:relative;flex-shrink:0;cursor:pointer;user-select:none;border-radius:6px}
.pt[aria-selected=true]{background:var(--nb-sel)}
.pt-in{position:absolute;inset:0;border-radius:6px;overflow:hidden;display:grid;place-items:center;background:var(--nb-pic);transition:transform var(--go-fast)}
.pt[aria-selected=true] .pt-in{transform:scale(var(--in));border-radius:10px;outline:3px solid var(--nb-primary)}
.pt-in img,.fc-pic img{width:100%;height:100%;object-fit:cover;display:block}
.pt-shade{position:absolute;inset:0;opacity:0;transition:opacity var(--go-fast);background:linear-gradient(180deg,rgba(0,0,0,.38) 0%,rgba(0,0,0,0) 32%);pointer-events:none}
.pt-chk{position:absolute;top:10px;left:10px;opacity:0;transition:opacity var(--go-fast),transform var(--go-fast);z-index:2}
.pt:hover .pt-shade,[data-selecting] .pt-shade{opacity:1}
.pt:hover .pt-chk,.pt:focus-within .pt-chk,[data-selecting] .pt-chk,.pt[aria-selected=true] .pt-chk{opacity:1}
.pt[aria-selected=true] .pt-chk{transform:translate(-8px,-8px)}
.nb-check{width:22px;height:22px;box-sizing:border-box;border-radius:50%;display:grid;place-items:center;border:2px solid rgba(255,255,255,.9);background:rgba(0,0,0,.18);color:var(--nb-on-primary);box-shadow:0 1px 3px rgba(0,0,0,.35)}
.nb-check.on{border:0;background:var(--nb-primary);animation:nbCheck var(--go-mid)}
@keyframes nbCheck{0%{transform:scale(.7)}55%{transform:scale(1.14)}100%{transform:scale(1)}}
.fc{cursor:default;user-select:none;border-radius:14px;padding:6px;margin:-6px}
.fc-top{position:relative;border-radius:13px;outline-offset:2px;transition:transform var(--go-fast)}
.fc:hover .fc-pic::after{opacity:1}
.fc:active .fc-top{transform:scale(.985)}
.fc[aria-selected=true] .fc-top{outline:2.5px solid var(--nb-primary)}
.fc-pic{position:relative;overflow:hidden;display:grid;place-items:center;background:var(--nb-pic)}
.fc-pic::after{content:"";position:absolute;inset:0;background:rgba(255,255,255,.07);opacity:0;transition:opacity var(--go-fast);pointer-events:none}
.fc-name,.fc-sub{margin:0;padding:0 2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;line-height:1.5}
.fc-name{margin-top:10px;font-size:14px;font-weight:600}
.fc-sub{margin-top:2px;font-size:12.5px;color:var(--nb-dim)}
.fc[aria-selected=true] .fc-name span{display:inline-block;box-sizing:border-box;max-width:100%;padding:0 6px;margin-left:-2px;border-radius:12px;background:var(--nb-primary);color:var(--nb-on-primary);overflow:hidden;text-overflow:ellipsis;vertical-align:top}
.pv-back,.pv-stage,.pv-track,.pv-slide{position:absolute;inset:0}
.pv-back{background:#000}
.pv-stage{touch-action:none}
.pv-slide{display:grid;place-items:center}
.pv-frame{position:absolute;overflow:visible}
.pv-thumb{position:absolute;inset:0;width:100%;height:100%;object-fit:contain}
.pv-thumb.done{visibility:hidden;transition:visibility 0s ${FAST}ms}
.pv-full{position:absolute;object-fit:contain;opacity:0;transition:opacity var(--go-fast),transform var(--go-mid)}
.pv-full.on{opacity:1}
.pv-wait{position:absolute;animation:nbTabIn var(--go-fast) .4s both}
@media (prefers-reduced-motion:reduce){.pt-in,.pt-chk,.fc-top{transition:none}.pv-full{transition:opacity var(--go-fast)}.nb-check.on{animation:none}.fc:active .fc-top{transform:none}}
`;
