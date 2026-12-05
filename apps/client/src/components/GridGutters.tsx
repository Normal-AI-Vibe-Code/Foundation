/**
 * The section lines: the grab areas that resize the grid's tracks, and what lights while they're used.
 *
 * 2026-12-04, Josh: "the section size changer should be visualized better, highlighting the whole section line
 * that gets affected … it should select all the vertical or horizontal section lines with ctrl + space +
 * selecting a selection line to make it easier to resize everything."
 *
 *   - A line's grab area is still one section's edge (`gutterSegments`), but under the pointer and while it's
 *     dragged **the whole line lights**: every stretch of that boundary, since all of it moves.
 *   - A click on a line picks it (it stays lit in the selection colour); Shift-click adds or drops one;
 *     ⌃/⌘-click (with Space held, or without) picks every line of that axis.
 *   - Dragging a picked line moves them all: each picked track grows by the same amount, so the grid grows
 *     evenly and the line under the pointer stays under it (lib/gridLines.ts → `dragLines`).
 *   - With lines picked: ← → (columns) or ↑ ↓ (rows) resize them 10 px a press (Shift 50);
 *     ⌃/⌘ with the arrow adds the next line that way; Esc or a press on anything else lets them go.
 *
 * Its own component so hovering a line re-renders the lines, not the grid.
 */

import { useCallback, useEffect, useRef, useState, type CSSProperties } from "react";
import type { Spring } from "../physics/spring";
import { clickPick, dragLines, extendPick, grabbableLines, gutterRuns, gutterSegments, type LinePick } from "../lib/gridLines";
import type { GridTracks } from "@foundation/protocol";
import { getState, MIN_COL_W, MIN_ROW_H, resizeTracks, type Section } from "../state/store";

type Axis = "col" | "row";
const NUDGE = 10;
const NUDGE_BIG = 50;

export function GridGutters({
  grid,
  sections,
  xo,
  yo,
  inset,
  zoom,
}: {
  grid: GridTracks;
  sections: Section[];
  xo: number[];
  yo: number[];
  inset: number;
  zoom: Spring;
}) {
  const [hot, setHot] = useState<{ axis: Axis; index: number } | null>(null);
  const [pick, setPick] = useState<LinePick | null>(null);
  const pickRef = useRef(pick);
  pickRef.current = pick;

  const drag = useRef({ active: false, moved: false, axis: "col" as Axis, index: 0, start: 0, orig: [] as number[], key: "", mods: { all: false, add: false } });

  const linesOf = useCallback((axis: Axis) => {
    const st = getState();
    return grabbableLines(st.grid, Object.values(st.sections), axis);
  }, []);

  const onDown = useCallback((e: React.PointerEvent, axis: Axis, index: number, key: string) => {
    // the left button; on a Mac ⌃-click may arrive as the right one
    if (e.button !== 0 && !(e.button === 2 && e.ctrlKey)) return;
    e.stopPropagation();
    e.preventDefault();
    const st = getState();
    const d = drag.current;
    d.active = true;
    d.moved = false;
    d.axis = axis;
    d.index = index;
    d.key = key;
    d.start = axis === "col" ? e.clientX : e.clientY;
    d.orig = [...(axis === "col" ? st.grid.cols : st.grid.rows)];
    d.mods = { all: e.ctrlKey || e.metaKey, add: e.shiftKey };
    setHot({ axis, index });
    try {
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    } catch { /* synthetic */ }
  }, []);

  const onMove = useCallback(
    (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d.active) return;
      const px = (d.axis === "col" ? e.clientX : e.clientY) - d.start;
      if (!d.moved) {
        if (Math.abs(px) < 3) return;
        d.moved = true;
        document.body.classList.add(d.axis === "col" ? "resizing-h" : "resizing-v");
        // a line that isn't picked is moved alone, and the pick goes
        const p = pickRef.current;
        if (p && (p.axis !== d.axis || !p.lines.includes(d.index))) setPick(null);
      }
      const p = pickRef.current;
      const together = p && p.axis === d.axis && p.lines.includes(d.index) ? p.lines : null;
      const [min, max] = d.axis === "col" ? [MIN_COL_W, 2600] : [MIN_ROW_H, 2400];
      resizeTracks(d.axis, dragLines(d.orig, d.index, px / zoom.value, together, min, max));
    },
    [zoom],
  );

  const onUp = useCallback(
    (e: React.PointerEvent) => {
      const d = drag.current;
      if (!d.active) return;
      d.active = false;
      document.body.classList.remove("resizing-h", "resizing-v");
      if (!d.moved) setPick((p) => clickPick(p, d.axis, d.index, d.mods, linesOf(d.axis)));
      // still over the line it let go of: it stays lit as the pointer's
      const over = (e.target as Element | null)?.closest?.(".gutter");
      if (!over || e.type === "pointercancel") setHot(null);
    },
    [linesOf],
  );

  // the knob rides along the stretch, following the pointer
  const knobRefs = useRef(new Map<string, HTMLDivElement>());
  const onHover = useCallback(
    (e: React.PointerEvent, key: string, axis: Axis) => {
      if (drag.current.active) return;
      const knob = knobRefs.current.get(key);
      if (!knob) return;
      const gr = (e.currentTarget as HTMLElement).getBoundingClientRect();
      const s = zoom.value;
      if (axis === "col") knob.style.top = `${(e.clientY - gr.top) / s - 22}px`;
      else knob.style.left = `${(e.clientX - gr.left) / s - 22}px`;
    },
    [zoom],
  );

  // with lines picked: arrows resize them, ⌃/⌘+arrow picks the next, Esc or a press elsewhere lets go
  useEffect(() => {
    if (!pick) return;
    const key = (e: KeyboardEvent) => {
      const el = document.activeElement as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      const p = pickRef.current;
      if (!p) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        setPick(null);
        return;
      }
      const dir =
        p.axis === "col"
          ? ({ ArrowLeft: -1, ArrowRight: 1 } as const)[e.key as "ArrowLeft"]
          : ({ ArrowUp: -1, ArrowDown: 1 } as const)[e.key as "ArrowUp"];
      if (!dir) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.ctrlKey || e.metaKey) {
        setPick(extendPick(p, linesOf(p.axis), dir));
        return;
      }
      if (document.body.classList.contains("is-viewer")) return;
      const st = getState();
      const list = p.axis === "col" ? st.grid.cols : st.grid.rows;
      const step = (e.shiftKey ? NUDGE_BIG : NUDGE) * dir;
      resizeTracks(p.axis, new Map(p.lines.map((i) => [i, list[i] + step])));
    };
    const press = (e: PointerEvent) => {
      if (!(e.target as Element | null)?.closest?.(".gutter")) setPick(null);
    };
    window.addEventListener("keydown", key, true);
    document.addEventListener("pointerdown", press, true);
    return () => {
      window.removeEventListener("keydown", key, true);
      document.removeEventListener("pointerdown", press, true);
    };
  }, [pick, linesOf]);

  // a pick of lines that no longer divide anything (a section merged, a track removed) keeps the ones that do
  const live = pick ? pick.lines.filter((l) => grabbableLines(grid, sections, pick.axis).includes(l)) : [];
  const picked = (axis: Axis, index: number) => !!pick && pick.axis === axis && live.includes(index);
  const isHot = (axis: Axis, index: number) => !!hot && hot.axis === axis && hot.index === index;

  return (
    <>
      {/* the whole of each lit line, as far as it divides sections */}
      {gutterRuns(grid, sections)
        .filter((g) => !g.interior && (isHot(g.axis, g.index) || picked(g.axis, g.index)))
        .map((g) => {
          const col = g.axis === "col";
          // 3 px on the screen at any zoom (read when it lights; it doesn't follow a zoom while lit)
          const w = { "--w": `${Math.max(3, 3 / zoom.value)}px` } as CSSProperties;
          const style: CSSProperties = col
            ? { ...w, left: xo[g.index + 1], top: yo[g.from], height: yo[g.to + 1] - yo[g.from] }
            : { ...w, top: yo[g.index + 1], left: xo[g.from], width: xo[g.to + 1] - xo[g.from] };
          return (
            <div
              key={`t${g.axis}${g.index}:${g.from}`}
              className={`gutter-trace gutter-trace-${g.axis}${picked(g.axis, g.index) ? " is-picked" : ""}${isHot(g.axis, g.index) ? " is-hot" : ""}`}
              style={style}
            />
          );
        })}
      {/* the grab areas, one per stretch of boundary between two sections (or empty cells).
          A boundary running inside a merged section has none: the grid is resized from the lines
          between sections only (2026-11-24, Josh) */}
      {gutterSegments(grid, sections)
        .filter((g) => !g.interior)
        .map((g) => {
          const key = `${g.axis}${g.index}:${g.from}`;
          const col = g.axis === "col";
          const lit = isHot(g.axis, g.index) || picked(g.axis, g.index);
          return (
            <div
              key={key}
              className={`gutter gutter-${g.axis}${lit ? " is-lit" : ""}`}
              style={
                col
                  ? { left: xo[g.index + 1] - 7, top: yo[g.from] + inset, height: yo[g.to + 1] - yo[g.from] - inset * 2 }
                  : { top: yo[g.index + 1] - 7, left: xo[g.from] + inset, width: xo[g.to + 1] - xo[g.from] - inset * 2 }
              }
              onPointerEnter={() => !drag.current.active && setHot({ axis: g.axis, index: g.index })}
              onPointerLeave={() => !drag.current.active && setHot(null)}
              onPointerMove={(e) => onHover(e, key, g.axis)}
              onContextMenu={(e) => {
                // ⌃-click on a Mac is the right button's menu: on a line it picks the axis instead
                if (e.ctrlKey) {
                  e.preventDefault();
                  e.stopPropagation();
                }
              }}
            >
              <div className="gutter-line" />
              <div
                className="gutter-knob"
                ref={(el) => {
                  if (el) knobRefs.current.set(key, el);
                  else knobRefs.current.delete(key);
                }}
                title={
                  col
                    ? "Drag to resize the column · click to pick the line · ⌃/⌘-click picks every column line"
                    : "Drag to resize the row · click to pick the line · ⌃/⌘-click picks every row line"
                }
                onPointerDown={(e) => onDown(e, g.axis, g.index, key)}
                onPointerMove={onMove}
                onPointerUp={onUp}
                onPointerCancel={onUp}
              />
            </div>
          );
        })}
    </>
  );
}
