/**
 * The places a carried card can dock in this section, drawn in the section's own content (so they are the size
 * the card would be there): its left side, its right side, and its place in the flow. The one under the pointer
 * is lit. lib/dockGuide.ts keeps which.
 */

import { CONTENT_PAD } from "../state/store";
import type { DockGuide, DockZone } from "../lib/dockGuide";

const NAME: Record<DockZone, string> = { left: "Dock left", right: "Dock right", flow: "Into the flow" };

export function DockGuides({ guide }: { guide: DockGuide }) {
  const zones: DockZone[] = guide.flow ? ["left", "right", "flow"] : ["left", "right"];
  return (
    <div className="dock-guides" aria-hidden data-dock-guides={guide.over ?? ""}>
      {zones.map((z) => {
        const r = guide[z]!;
        return (
          <div key={z} className={`dock-guide is-${z}${guide.over === z ? " is-over" : ""}`} style={{ left: CONTENT_PAD + r.x, top: CONTENT_PAD + r.y, width: r.w, height: r.h }} data-dock-zone={z}>
            <span className="dock-guide-name">{NAME[z]}</span>
          </div>
        );
      })}
    </div>
  );
}
