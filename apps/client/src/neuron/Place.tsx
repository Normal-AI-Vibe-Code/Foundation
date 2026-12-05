/**
 * Where a pulled table goes (2026-12-03, Josh: "I'd like for pull out feature to zoom out a bit and allow me to drag
 * the table into the right section, or have the option to put it in the section next to the space").
 *
 * The neuron view steps back (the stage scales down under this), and the grid is drawn small, each section where it
 * sits and as large as it is. The new table is a chip at the foot: drag it onto a section to put it there, or press
 * "Beside …" for a new section right next to the one this node is in. Esc, or Cancel, and nothing is made.
 */

import { useEffect, useMemo, useRef, useState } from "react";

export interface PlaceSection {
  id: string;
  name: string;
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

export type PlaceWhere = { section: string } | { beside: string } | { auto: true };

export interface PlaceProps {
  /** what is being placed: the table's name */
  name: string;
  /** its type, for its tone */
  tone: string;
  /** the board's own sections (not those inside another) and its tracks */
  sections: PlaceSection[];
  tracks: { cols: number[]; rows: number[] };
  /** the section this node is in, when it's in one */
  here?: { id: string; name: string };
  busy?: boolean;
  /** other ways to take it, beside a table (a list's rows as CSV) */
  also?: React.ReactNode;
  onPlace: (where: PlaceWhere) => void;
  onCancel: () => void;
}

const MAP_W = 640;
const MAP_H = 300;

export function Place(p: PlaceProps) {
  const box = useMemo(() => {
    const xs = [0];
    for (const w of p.tracks.cols) xs.push(xs[xs.length - 1] + w);
    const ys = [0];
    for (const h of p.tracks.rows) ys.push(ys[ys.length - 1] + h);
    const W = xs[xs.length - 1] || 1;
    const H = ys[ys.length - 1] || 1;
    const k = Math.min(MAP_W / W, MAP_H / H);
    return {
      w: W * k,
      h: H * k,
      rects: p.sections.map((s) => ({ ...s, x: (xs[s.c0] ?? 0) * k, y: (ys[s.r0] ?? 0) * k, w: ((xs[s.c1 + 1] ?? W) - (xs[s.c0] ?? 0)) * k, h: ((ys[s.r1 + 1] ?? H) - (ys[s.r0] ?? 0)) * k })),
    };
  }, [p.sections, p.tracks]);

  const map = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x: number; y: number; over: string | null } | null>(null);
  const start = useRef<{ x: number; y: number } | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      p.onCancel();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [p]);

  const hit = (x: number, y: number): string | null => {
    const r = map.current?.getBoundingClientRect();
    if (!r) return null;
    const lx = x - r.left;
    const ly = y - r.top;
    // the smallest section under the pointer
    const under = box.rects.filter((s) => lx >= s.x && lx <= s.x + s.w && ly >= s.y && ly <= s.y + s.h).sort((a, b) => a.w * a.h - b.w * b.h);
    return under[0]?.id ?? null;
  };
  const onDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (e.button !== 0 || p.busy) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    start.current = { x: e.clientX, y: e.clientY };
    setDrag({ x: e.clientX, y: e.clientY, over: null });
  };
  const onMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    if (!start.current) return;
    setDrag({ x: e.clientX, y: e.clientY, over: hit(e.clientX, e.clientY) });
  };
  const onUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const s = start.current;
    start.current = null;
    setDrag(null);
    if (!s) return;
    const over = hit(e.clientX, e.clientY);
    if (over) p.onPlace({ section: over });
  };

  return (
    <div className="neuron-place" role="dialog" aria-label={`Where ${p.name} goes`} data-neuron-place>
      <div className="neuron-place-sheet" style={{ "--tone": p.tone } as React.CSSProperties}>
        <header className="neuron-place-head">
          <span className="f-eyebrow">Pull out</span>
          <b>Where should “{p.name}” go?</b>
          <span className="neuron-place-hint">Drag the table onto a section{p.here ? `, or put it beside ${p.here.name}` : ""}.</span>
        </header>
        <div ref={map} className="neuron-place-map" style={{ width: box.w, height: box.h }} data-neuron-place-map>
          {box.rects.map((s) => (
            <button
              key={s.id}
              type="button"
              className={`neuron-place-sec${drag?.over === s.id ? " is-over" : ""}${p.here?.id === s.id ? " is-here" : ""}`}
              style={{ left: s.x, top: s.y, width: s.w, height: s.h }}
              onClick={() => !p.busy && p.onPlace({ section: s.id })}
              data-neuron-place-section={s.id}
              data-tip={`Put it in ${s.name}`}
            >
              <span>{s.name}</span>
            </button>
          ))}
        </div>
        <footer className="neuron-place-foot">
          <button type="button" className={`neuron-place-chip${drag ? " is-held" : ""}`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => ((start.current = null), setDrag(null))} disabled={p.busy} data-neuron-place-chip>
            <i aria-hidden>⊞</i> {p.busy ? "Making it…" : p.name}
          </button>
          <span className="neuron-place-presses">
            {p.also}
            {p.here && (
              <button type="button" className="f-pill is-accent" disabled={p.busy} onClick={() => p.onPlace({ beside: p.here!.id })} data-neuron-place-beside>
                Beside {p.here.name}
              </button>
            )}
            {!p.here && (
              <button type="button" className="f-pill is-accent" disabled={p.busy} onClick={() => p.onPlace({ auto: true })} data-neuron-place-auto>
                Beside its card
              </button>
            )}
            <button type="button" className="f-pill" onClick={p.onCancel} data-neuron-place-cancel>
              Cancel
            </button>
          </span>
        </footer>
      </div>
      {drag && (
        <div className="neuron-place-ghost" style={{ left: drag.x, top: drag.y, "--tone": p.tone } as React.CSSProperties} aria-hidden>
          <i aria-hidden>⊞</i> {p.name}
        </div>
      )}
    </div>
  );
}
