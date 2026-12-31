import { Component, createRef, type ReactNode } from "react";
import { EASE_OUT, MID, still } from "../core/motion";

type Places = Map<string, { x: number; y: number }>;

/**
 * A list whose items move to their new places instead of jumping there: a deleted file's gap closes,
 * a new file fades in, sorting shuffles them over. Only what's near the screen is looked at, and only
 * when `items` changes. Items are found by their `data-key`.
 */
export class Glide extends Component<{ items: unknown; children: ReactNode }> {
  box = createRef<HTMLDivElement>();

  look(): Places {
    const at: Places = new Map();
    for (const el of this.box.current!.querySelectorAll<HTMLElement>("[data-key]")) {
      const r = el.getBoundingClientRect();
      if (r.bottom > -200 && r.top < innerHeight + 200) at.set(el.dataset.key!, { x: r.left, y: r.top });
    }
    return at;
  }

  getSnapshotBeforeUpdate(was: { items: unknown }): Places | null {
    return was.items === this.props.items || still() || document.hidden || !this.box.current ? null : this.look();
  }

  componentDidUpdate(_p: unknown, _s: unknown, was: Places | null) {
    const box = this.box.current;
    if (!was?.size || !box?.animate) return;
    const now = this.look();
    let same = 0;
    now.forEach((_, k) => { if (was.has(k)) same++; });
    if (!now.size) return;
    // Something else altogether (another folder): it arrives as one.
    if (!same) return void box.animate([{ opacity: 0.2, transform: "translateY(6px)" }, { opacity: 1, transform: "none" }], { duration: MID, easing: EASE_OUT });
    for (const el of box.querySelectorAll<HTMLElement>("[data-key]")) {
      const to = now.get(el.dataset.key!), from = was.get(el.dataset.key!);
      if (!to) continue;
      if (!from) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: MID, easing: EASE_OUT });
      else if (Math.abs(from.x - to.x) > 1 || Math.abs(from.y - to.y) > 1)
        el.animate([{ transform: `translate(${from.x - to.x}px, ${from.y - to.y}px)` }, { transform: "none" }], { duration: MID, easing: EASE_OUT });
    }
  }

  render() {
    return <div ref={this.box}>{this.props.children}</div>;
  }
}
