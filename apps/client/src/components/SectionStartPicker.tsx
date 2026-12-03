/**
 * What a new section starts as, picked (lib/sectionStart.ts, 2026-12-02, Josh). A press on a section's + adds a
 * section as the person's default; a press dragged out of the + (or held) opens this picker beside it, drawn on
 * the screen, not scaled with the grid. Dragging over a tile shows what it makes; letting go on one adds the
 * section as that. Let go anywhere else and the picker stays, to click a tile or make one the default (★).
 */

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { SECTION_STARTS, sectionStartKind, setSectionStartDefault, useSectionStartDefault, type SectionStart } from "../lib/sectionStart";
import { addSectionAdjacent, setActiveSection } from "../state/store";
import { setUi } from "../state/ui";
import { ToolArt, type ToolArtKind } from "./SectionTools";
import "./section-tools.css";

export type AddSide = "right" | "below" | "left" | "above";

const ART: Record<SectionStart, ToolArtKind> = { empty: "empty", table: "table", note: "note", map: "map", app: "app" };

/** add a section beside another, started as `start`; an app opens the command bar for the new section */
export function addSectionAs(sectionId: string, side: AddSide, start: SectionStart): string | undefined {
  const id = addSectionAdjacent(sectionId, side, start === "app" ? "empty" : start);
  if (id && start === "app") {
    setActiveSection(id);
    setUi({ command: true });
  }
  return id;
}

/** the tile under a point, while the press that opened the picker is still held */
export function startAt(x: number, y: number): SectionStart | null {
  const hit = document.elementFromPoint(x, y);
  // a star only makes a default: letting go on one adds nothing
  if (!hit || hit.closest("[data-make-default]")) return null;
  return (hit.closest<HTMLElement>("[data-section-start]")?.dataset.sectionStart as SectionStart | undefined) ?? null;
}

export function SectionStartPicker({
  anchor,
  side,
  hover,
  onPick,
  onClose,
}: {
  anchor: React.RefObject<HTMLElement | null>;
  side: AddSide;
  /** the tile the held press is over */
  hover: SectionStart | null;
  onPick(start: SectionStart): void;
  onClose(refocus: boolean): void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    const a = anchor.current?.getBoundingClientRect();
    const el = ref.current;
    if (!a || !el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    // beside the + on the side the section will grow, kept inside the window
    let left = side === "left" ? a.left - 10 - w : side === "right" ? a.right + 10 : a.left + a.width / 2 - w / 2;
    let top = side === "above" ? a.top - 10 - h : side === "below" ? a.bottom + 10 : a.top + a.height / 2 - h / 2;
    if (side === "right" && left + w > vw - 12) left = a.left - 10 - w;
    if (side === "left" && left < 12) left = a.right + 10;
    if (side === "below" && top + h > vh - 12) top = a.top - 10 - h;
    if (side === "above" && top < 12) top = a.bottom + 10;
    setAt({ left: Math.max(12, Math.min(left, vw - w - 12)), top: Math.max(12, Math.min(top, vh - h - 12)) });
  }, [anchor, side]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.current?.contains(t)) return;
      close.current(false);
    };
    const wheel = (e: WheelEvent) => {
      if (!ref.current?.contains(e.target as Node)) close.current(false);
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current(true);
    };
    const resize = () => close.current(false);
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("wheel", wheel, { capture: true, passive: true });
    window.addEventListener("keydown", key, true);
    window.addEventListener("resize", resize);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("wheel", wheel, true);
      window.removeEventListener("keydown", key, true);
      window.removeEventListener("resize", resize);
    };
  }, [anchor]);

  return createPortal(
    <div
      ref={ref}
      className="tool-sheet section-start-sheet"
      role="menu"
      aria-label="Start the new section as"
      style={at ? { left: at.left, top: at.top } : { left: -9999, top: 0, visibility: "hidden" }}
      onPointerDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      <SectionStartBody hover={hover} onPick={onPick} />
    </div>,
    document.body,
  );
}

/** what the picker holds: shared with its specimen on #/design */
export function SectionStartBody({ hover, onPick }: { hover: SectionStart | null; onPick(start: SectionStart): void }) {
  const def = useSectionStartDefault();
  const [over, setOver] = useState<SectionStart | null>(null);
  const shown = sectionStartKind(hover ?? over ?? def);
  return (
    <>
      <div className="tool-sheet-head">
        <span className="tool-sheet-eyebrow">New section</span>
        <span className="tool-sheet-note">Let go on one, or ★ to make it the default</span>
      </div>
      <div className="section-start-grid">
        {SECTION_STARTS.map((k) => (
          <div
            key={k.id}
            className={"section-start-tile" + (k.id === def ? " is-default" : "") + ((hover ?? over) === k.id ? " is-hover" : "")}
            data-section-start={k.id}
            onPointerEnter={() => setOver(k.id)}
            onPointerLeave={() => setOver((o) => (o === k.id ? null : o))}
          >
            <button type="button" role="menuitem" className="section-start-pick" aria-label={`${k.title}: ${k.desc}`} onClick={() => onPick(k.id)} onFocus={() => setOver(k.id)}>
              <span className="tool-art" aria-hidden>
                <ToolArt kind={ART[k.id]} />
              </span>
              <span className="section-start-title">{k.title}</span>
            </button>
            <button
              type="button"
              className={"section-start-star" + (k.id === def ? " is-on" : "")}
              data-make-default
              aria-pressed={k.id === def}
              data-tip={k.id === def ? `${k.title} is what a new section starts as` : `Make ${k.title.toLowerCase()} the default for new sections`}
              aria-label={k.id === def ? `${k.title} is the default` : `Make ${k.title} the default`}
              onClick={() => setSectionStartDefault(k.id)}
            >
              {k.id === def ? "★" : "☆"}
            </button>
          </div>
        ))}
      </div>
      <div className="section-start-desc" aria-live="polite">
        <b>{shown.title}{shown.id === def ? " · default" : ""}</b> {shown.desc}
      </div>
    </>
  );
}
