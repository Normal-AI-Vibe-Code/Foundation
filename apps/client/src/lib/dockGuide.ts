/**
 * Where a carried card can dock in its section, shown while it is in the hand (2026-12-04, Josh: "the dock feature
 * probably needs a more highlighted grid to predict how things would flow, so having dock logic around pinning it
 * to sides, or it aligning itself as multiple objects inside the section is good").
 *
 * Picked up by its bar, a card is shown three places it can come to rest docked, each drawn where it would
 * actually stand (store.dockPreview lays the section out as if it were there): the section's left side, its right
 * side (both the section's height, scaled to it), and its place in the flow. The pointer near a side edge, or over
 * the flow's place, lights that one; letting go there docks it. Anywhere else it floats where it was let go, as
 * before. A card picked up out of the flow isn't offered the flow's place (it would land back in it on any short
 * move); it gets the two sides.
 *
 * The state is one guide at a time, outside React: the section that owns it draws it (components/DockGuides.tsx).
 */

import { useSyncExternalStore } from "react";
import { CONTENT_PAD, dockPreview, type DockRect } from "../state/store";
import { getUi } from "../state/ui";

export type DockZone = "left" | "right" | "flow";

export interface DockGuide {
  id: string;
  sectionId: string;
  left: DockRect;
  right: DockRect;
  /** null: not offered (the card came out of the flow) */
  flow: DockRect | null;
  over: DockZone | null;
}

let guide: DockGuide | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

/** the guide a section draws: its own, or none */
export function useDockGuide(sectionId: string): DockGuide | null {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => (guide && guide.sectionId === sectionId ? guide : null),
  );
}

/** how near a side edge the pointer lights that side: a sixth of the section, at most 140 content px */
export const edgeBand = (roomW: number) => Math.min(140, roomW * 0.16);

/** which place a point in the section's content lights (pure) */
export function zoneAt(g: Pick<DockGuide, "left" | "right" | "flow">, x: number, y: number): DockZone | null {
  const roomW = g.right.x + g.right.w;
  const band = edgeBand(roomW);
  if (x < band) return "left";
  if (x > roomW - band) return "right";
  const f = g.flow;
  return f && x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h ? "flow" : null;
}

/**
 * The carried card moved: `anchor` is its own root (inside its section's content). `offerFlow`: it wasn't in the
 * flow when it was picked up.
 */
export function dockHover(id: string, clientX: number, clientY: number, anchor: HTMLElement | null, offerFlow: boolean) {
  if (getUi().role === "viewer") return;
  const content = anchor?.closest<HTMLElement>(".section-content");
  if (!anchor || !content) return dockClear();
  if (!guide || guide.id !== id) {
    const p = dockPreview(id);
    if (!p) return;
    guide = { id, sectionId: p.sectionId, left: p.left, right: p.right, flow: offerFlow ? p.flow : null, over: null };
    tell();
  }
  // the scale the content is drawn at on screen: the card's root is laid out in content px
  const s = anchor.offsetWidth ? anchor.getBoundingClientRect().width / anchor.offsetWidth : 1;
  const r = content.getBoundingClientRect();
  const over = zoneAt(guide, (clientX - r.left) / (s || 1) - CONTENT_PAD, (clientY - r.top) / (s || 1) - CONTENT_PAD);
  if (over !== guide.over) {
    guide = { ...guide, over };
    tell();
  }
}

/** the card was let go: the place it was over (null: none), and the guide goes */
export function dockDrop(): DockZone | null {
  const over = guide?.over ?? null;
  dockClear();
  return over;
}

export function dockClear() {
  if (!guide) return;
  guide = null;
  tell();
}
