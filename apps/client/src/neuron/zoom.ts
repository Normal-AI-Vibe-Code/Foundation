/**
 * The neuron view opens out of the grid and folds back into it (Josh, 2026-12-01: "moving the section into the
 * middle and building the neuron connections around it … like we are zooming into it at the same time it is
 * compacting itself … not as a separate panel that shows up").
 *
 * In: the camera goes into the subject. The grid moves and scales so the subject's place comes to the middle of the
 * column at the size of the subject's card there, and fades as it goes; a copy of the subject as it looks on the
 * grid rides that same move, so it is the subject itself that comes forward, and gives way to its card in the column;
 * the view's paper comes up behind it, and then the nodes rise and the roads draw in around it (their delays wait on
 * `--enter`, neuron.css). Out: the same, backwards, and the view is gone when it has played.
 *
 * Everything moves by `transform` and `opacity`, through the Web Animations API: nothing goes through React, and
 * nothing is left on the grid once it is over.
 */

import { useLayoutEffect, useRef } from "react";
import type { NeuronSubject } from "./model";

const IN_MS = 600;
const OUT_MS = 440;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const EASE_AWAY = "cubic-bezier(0.4, 0, 0.7, 0.2)";
/** the camera goes in at most this far (a tiny card on a far-out grid would otherwise fly in from a dot) */
const MAX_ZOOM = 6;

type R = { x: number; y: number; w: number; h: number };
const rectOf = (el: Element): R => {
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, w: r.width, h: r.height };
};

const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

/** the subject where it is on the grid now, if it is drawn as an element (the web renderer; Rune draws on a canvas) */
function subjectOnGrid(s: NeuronSubject): HTMLElement | null {
  if (s.kind === "section") return document.querySelector<HTMLElement>(`.section-card[data-section-id="${CSS.escape(s.id)}"]`) ?? document.querySelector<HTMLElement>(`[data-section-id="${CSS.escape(s.id)}"]`);
  if (s.kind === "card") return document.querySelector<HTMLElement>(`[data-obj-id="${CSS.escape(s.id)}"]`);
  return null;
}

/** where it starts from: the subject's own place, or (a grid, or nothing drawn) the middle of the grid in view */
function startRect(s: NeuronSubject, grid: Element | null): R | null {
  const el = subjectOnGrid(s);
  if (el) {
    const r = rectOf(el);
    if (r.w > 4 && r.h > 4) return r;
  }
  if (!grid) return null;
  const g = rectOf(grid);
  return { x: g.x + g.w * 0.2, y: g.y + g.h * 0.2, w: g.w * 0.6, h: g.h * 0.6 };
}

/**
 * The camera's move: how much it goes in (k), and where the subject's middle goes (from c0 to c1). The subject lands
 * as large as fits in its card in the column.
 */
interface Move {
  k: number;
  c0: { x: number; y: number };
  c1: { x: number; y: number };
}
function moveOf(r0: R, r1: R): Move {
  const k = Math.max(1, Math.min(MAX_ZOOM, Math.min(r1.w / r0.w, r1.h / r0.h) * 1.04));
  return { k, c0: { x: r0.x + r0.w / 2, y: r0.y + r0.h / 2 }, c1: { x: r1.x + r1.w / 2, y: r1.y + r1.h / 2 } };
}
/** the transform (origin 0 0) on a box whose top left is at `o` on screen, after the move */
function moved(m: Move, o: { x: number; y: number }, base = 1): string {
  const k = m.k * base;
  return `translate(${m.c1.x - o.x - m.k * (m.c0.x - o.x)}px, ${m.c1.y - o.y - m.k * (m.c0.y - o.y)}px) scale(${k})`;
}

/**
 * A copy of the subject as it looks on the grid (its frame, its cards, its words; no live pages, players or ids),
 * placed exactly over it. A grid, or a subject Rune draws, has none: the grid itself carries the move.
 */
function copyOf(subject: NeuronSubject, r0: R): { el: HTMLElement; base: number } | null {
  const src = subjectOnGrid(subject);
  if (!src || !src.offsetWidth || !src.offsetHeight) return null;
  const ow = src.offsetWidth;
  const oh = src.offsetHeight;
  const copy = src.cloneNode(true) as HTMLElement;
  copy.querySelectorAll("iframe, video, audio, canvas, object, embed").forEach((n) => n.remove());
  for (const n of [copy, ...copy.querySelectorAll<HTMLElement>("*")]) {
    n.removeAttribute("id");
    n.removeAttribute("tabindex");
    for (const a of [...n.attributes]) if (a.name.startsWith("data-") || a.name.startsWith("aria-")) n.removeAttribute(a.name);
  }
  Object.assign(copy.style, { position: "absolute", left: "0", top: "0", width: `${ow}px`, height: `${oh}px`, transform: "none", translate: "none", margin: "0" });
  const el = document.createElement("div");
  el.className = "neuron-ghost";
  el.setAttribute("aria-hidden", "true");
  el.setAttribute("inert", "");
  // at the subject's top left, drawn at its own size and scaled to how it looks on the grid now
  Object.assign(el.style, { left: `${r0.x}px`, top: `${r0.y}px`, width: `${ow}px`, height: `${oh}px` });
  el.appendChild(copy);
  document.body.appendChild(el);
  return { el, base: r0.w / ow };
}

/**
 * Plays the way in once, when `from` is the grid, and the way out when `leaving` turns on; `done` when it has
 * played (or straight away when it can't: reduced motion, nothing to animate).
 */
export function useNeuronZoom(opts: { root: React.RefObject<HTMLElement | null>; subject: NeuronSubject; from: "grid" | "view"; leaving: boolean; done: () => void }) {
  const { root, subject, from, leaving, done } = opts;
  const gridAnim = useRef<Animation | null>(null);
  const move = useRef<{ m: Move; r0: R } | null>(null);

  const gridBack = () => {
    gridAnim.current?.cancel();
    gridAnim.current = null;
    const grid = document.querySelector<HTMLElement>(".grid-viewport");
    if (grid) {
      grid.style.transformOrigin = "";
      grid.style.willChange = "";
    }
  };

  // ---- in
  useLayoutEffect(() => {
    const view = root.current?.querySelector<HTMLElement>(".neuron");
    const grid = document.querySelector<HTMLElement>(".grid-viewport");
    if (!view || from !== "grid" || reduced() || typeof view.animate !== "function") return;
    view.classList.add("is-zoom-in");
    const core = view.querySelector<HTMLElement>(".neuron-core-card");
    const r0 = startRect(subject, grid);
    const r1 = core ? rectOf(core) : null;
    const anims: Animation[] = [];
    if (r0 && r1) {
      const m = moveOf(r0, r1);
      move.current = { m, r0 };
      // the camera goes into the subject: the grid comes with it, in sight most of the way, then gives way to the view
      if (grid) {
        const g = rectOf(grid);
        grid.style.transformOrigin = "0 0";
        grid.style.willChange = "transform, opacity";
        gridAnim.current = grid.animate([{ transform: "none", opacity: 1 }, { opacity: 0.8, offset: 0.55 }, { transform: moved(m, g), opacity: 0 }], { duration: IN_MS, easing: EASE, fill: "forwards" });
      }
      // the subject itself comes forward on the same move, and becomes its card in the column
      const c = copyOf(subject, r0);
      if (c) {
        setTimeout(() => c.el.remove(), IN_MS + 600);
        const fly = c.el.animate([{ transform: `scale(${c.base})`, opacity: 1 }, { transform: moved(m, r0, c.base), opacity: 1, offset: 0.78 }, { transform: moved(m, r0, c.base), opacity: 0 }], { duration: IN_MS + 140, easing: EASE, fill: "forwards" });
        fly.finished.then(
          () => c.el.remove(),
          () => c.el.remove(),
        );
        anims.push(fly);
      }
      anims.push(core!.animate([{ opacity: 0, transform: "scale(0.97)" }, { opacity: 1, transform: "none" }], { duration: 300, delay: IN_MS * 0.68, easing: EASE, fill: "backwards" }));
    }
    // the view's paper comes up behind it
    anims.push(view.animate([{ backgroundColor: "transparent", borderTopColor: "transparent" }, { backgroundColor: "transparent", offset: 0.4 }, { backgroundColor: "var(--color-void)" }], { duration: IN_MS, easing: EASE, fill: "backwards" }));
    const head = view.querySelector<HTMLElement>(".neuron-head");
    if (head) anims.push(head.animate([{ opacity: 0, transform: "translateY(-6px)" }, { opacity: 1, transform: "none" }], { duration: 320, delay: IN_MS * 0.55, easing: EASE, fill: "backwards" }));
    // the column's rules come up, then its council and console
    const col = view.querySelector<HTMLElement>(".neuron-column");
    if (col) anims.push(col.animate([{ borderInlineColor: "transparent", backgroundColor: "transparent" }, {}], { duration: 360, delay: IN_MS * 0.5, easing: EASE, fill: "backwards" }));
    for (const el of [view.querySelector(".neuron-council"), view.querySelector(".neuron-console")]) if (el) anims.push(el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: IN_MS * 0.65, easing: EASE, fill: "backwards" }));
    const settle = setTimeout(() => view.classList.remove("is-zoom-in"), IN_MS + 1500);
    return () => {
      clearTimeout(settle);
      anims.forEach((a) => a.cancel());
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the grid is put back however the view goes (a subject changed from inside the view remounts this)
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => gridBack, []);

  // ---- out
  useLayoutEffect(() => {
    if (!leaving) return;
    const view = root.current?.querySelector<HTMLElement>(".neuron");
    const grid = document.querySelector<HTMLElement>(".grid-viewport");
    if (!view || reduced() || typeof view.animate !== "function") return done();
    // on its way out it takes no more presses
    view.style.pointerEvents = "none";
    gridBack();
    const core = view.querySelector<HTMLElement>(".neuron-core-card");
    // back to where it came from, or (moved to from inside the view) to its place now
    const r0 = move.current?.r0 ?? startRect(subject, grid);
    const r1 = core ? rectOf(core) : null;
    const anims: Animation[] = [];
    if (r0 && r1) {
      const m = move.current?.m ?? moveOf(r0, r1);
      if (grid) {
        const g = rectOf(grid);
        grid.style.transformOrigin = "0 0";
        grid.style.willChange = "transform, opacity";
        // kept as the grid's own, so a view gone early (the close's timer) puts the grid straight back
        gridAnim.current = grid.animate([{ transform: moved(m, g), opacity: 0 }, { opacity: 0.8, offset: 0.45 }, { transform: "none", opacity: 1 }], { duration: OUT_MS, easing: EASE });
        anims.push(gridAnim.current);
      }
      const c = copyOf(subject, r0);
      // never left behind, whatever happens to the view
      if (c) setTimeout(() => c.el.remove(), OUT_MS + 400);
      if (c)
        c.el
          .animate([{ transform: moved(m, r0, c.base), opacity: 0 }, { transform: moved(m, r0, c.base), opacity: 1, offset: 0.12 }, { transform: `scale(${c.base})`, opacity: 1, offset: 0.92 }, { transform: `scale(${c.base})`, opacity: 0 }], { duration: OUT_MS + 60, easing: EASE, fill: "forwards" })
          .finished.then(
            () => c.el.remove(),
            () => c.el.remove(),
          );
    }
    anims.push(view.animate([{ opacity: 1 }, { opacity: 0 }], { duration: OUT_MS * 0.6, easing: EASE_AWAY, fill: "forwards" }));
    Promise.all(anims.map((a) => a.finished)).then(
      () => {
        gridBack();
        done();
      },
      () => done(),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaving]);
}
