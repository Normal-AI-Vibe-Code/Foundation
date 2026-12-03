/**
 * A picture, full (2026-12-01, Josh: "when we fully expand images … it should be a zoom in feature on the image, and
 * the back button should return to the previous view of the grid, it should fill the screen, we should still have the
 * ability to use the arrow keys to navigate to other elements in the section").
 *
 * ⤢ on a picture or a video, or ⌘↵ / Ctrl+Enter on one (lib/cardUse.ts toggleFullscreen), opens it here instead of
 * the browser's own full screen:
 *
 *   - It zooms in out of its card: the picture leaves its place on the grid and grows to fill the window, on paper
 *     that comes up behind it. The grid's camera never moves, so the way back is the view you left.
 *   - ← → (and ↑ ↓) go through the other pictures and videos in its section, in the order they sit (by row, then
 *     across); the next one slides in from the side you went. Its place and how many there are are said at the top.
 *   - Back, Esc, or a press on the paper around it: it zooms back into the card it shows now (if that card is in
 *     view; otherwise it fades), and the grid is as it was.
 *
 * Nothing here writes the board. Motion is transform and opacity (Web Animations); reduced motion cuts it.
 */

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { getState, subscribe, type MediaMeta } from "../state/store";
import { useFileSrc } from "../lib/fileSrc";
import { ProgressiveImage } from "./ProgressiveImage";
import "./image-view.css";

// ---- which picture is open, for this window
let openId: string | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());
export function openImage(id: string) {
  openId = id;
  tell();
}
export function closeImage() {
  openId = null;
  tell();
}
export const imageOpen = () => openId;
function useImageOpen(): string | null {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => openId,
  );
}

/** a card this view shows: a picture or a video */
export function isViewable(id: string): boolean {
  const m = getState().media[id];
  return !!m && (m.media === "image" || m.media === "video");
}

/** the pictures and videos in a section, in the order they sit: by row, then across */
function sectionMedia(sectionId: string): MediaMeta[] {
  return Object.values(getState().media)
    .filter((m) => m.sectionId === sectionId && (m.media === "image" || m.media === "video"))
    .sort((a, b) => (Math.abs(a.y - b.y) > Math.min(a.h, b.h) / 2 ? a.y - b.y : a.x - b.x));
}

type R = { x: number; y: number; w: number; h: number };
const reduced = () => typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;
const EASE = "cubic-bezier(0.2, 0.8, 0.2, 1)";
const IN_MS = 420;
const OUT_MS = 340;
const PAD = 24;
const BAR = 56;

/** where a card's picture is on screen now, if it is in view */
function onGrid(id: string): R | null {
  const slot = document.querySelector(`[data-obj-id="${CSS.escape(id)}"]`);
  const el = slot?.querySelector("img, video") ?? slot;
  if (!el) return null;
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4 || r.right < 0 || r.bottom < 0 || r.left > innerWidth || r.top > innerHeight) return null;
  return { x: r.left, y: r.top, w: r.width, h: r.height };
}

/** the window, filled: the picture as large as fits under the bar, its own shape kept */
function filled(aspect: number): R {
  const W = innerWidth - PAD * 2;
  const H = innerHeight - BAR - PAD * 2;
  const w = Math.min(W, H * aspect);
  const h = w / aspect;
  return { x: (innerWidth - w) / 2, y: BAR + PAD + (H - h) / 2, w, h };
}
const fromTo = (a: R, b: R) => `translate(${a.x - b.x}px, ${a.y - b.y}px) scale(${a.w / b.w}, ${a.h / b.h})`;

export function ImageViewLayer() {
  const id = useImageOpen();
  if (!id) return null;
  return <ImageView first={id} />;
}

function ImageView({ first }: { first: string }) {
  const tick = useSyncExternalStore(subscribe, getState);
  const [id, setId] = useState(first);
  const [dir, setDir] = useState<"next" | "prev" | null>(null);
  const [leaving, setLeaving] = useState(false);
  const media: MediaMeta | undefined = getState().media[id];
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => (media ? sectionMedia(media.sectionId) : []), [media?.sectionId, tick]);
  const at = list.findIndex((m) => m.id === id);
  const root = useRef<HTMLDivElement>(null);
  const pic = useRef<HTMLDivElement>(null);
  const aspect = media ? Math.max(0.1, media.w / Math.max(1, media.h)) : 1;
  const [box, setBox] = useState<R>(() => filled(aspect));
  useEffect(() => {
    const fit = () => setBox(filled(aspect));
    fit();
    addEventListener("resize", fit);
    return () => removeEventListener("resize", fit);
  }, [aspect]);

  // ---- in: out of its card, to fill the window
  useLayoutEffect(() => {
    const el = pic.current;
    const back = root.current;
    if (!el || !back || reduced() || typeof el.animate !== "function") return;
    const r0 = onGrid(first);
    const r1 = filled(aspect);
    const anims = [back.animate([{ backgroundColor: "transparent" }, {}], { duration: IN_MS, easing: EASE, fill: "backwards" })];
    const bar = back.querySelector(".image-view-bar");
    if (bar) anims.push(bar.animate([{ opacity: 0, transform: "translateY(-8px)" }, { opacity: 1, transform: "none" }], { duration: 260, delay: IN_MS * 0.5, easing: EASE, fill: "backwards" }));
    anims.push(el.animate(r0 ? [{ transform: fromTo(r0, r1) }, { transform: "none" }] : [{ transform: "scale(0.94)", opacity: 0 }, { transform: "none", opacity: 1 }], { duration: IN_MS, easing: EASE }));
    return () => anims.forEach((a) => a.cancel());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ---- another in its section: it slides in from the side you went
  useLayoutEffect(() => {
    const el = pic.current;
    if (!el || !dir || reduced() || typeof el.animate !== "function") return;
    const dx = dir === "next" ? 48 : -48;
    const a = el.animate([{ transform: `translateX(${dx}px)`, opacity: 0 }, { transform: "none", opacity: 1 }], { duration: 240, easing: EASE });
    return () => a.cancel();
  }, [id, dir]);

  // ---- out: back into the card it shows now, and the grid as it was
  const close = useCallback(() => {
    if (leaving) return;
    setLeaving(true);
    const el = pic.current;
    const back = root.current;
    if (!el || !back || reduced() || typeof el.animate !== "function") return closeImage();
    back.style.pointerEvents = "none";
    const r0 = onGrid(id);
    const r1 = el.getBoundingClientRect();
    const now: R = { x: r1.left, y: r1.top, w: r1.width, h: r1.height };
    const anims = [
      el.animate(r0 ? [{ transform: "none" }, { transform: fromTo(r0, now) }] : [{ transform: "none", opacity: 1 }, { transform: "scale(0.94)", opacity: 0 }], { duration: OUT_MS, easing: EASE, fill: "forwards" }),
      back.animate([{}, { backgroundColor: "transparent" }], { duration: OUT_MS, easing: EASE, fill: "forwards" }),
    ];
    const bar = back.querySelector(".image-view-bar");
    if (bar) anims.push(bar.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 160, fill: "forwards" }));
    const gone = setTimeout(closeImage, OUT_MS + 300);
    Promise.all(anims.map((a) => a.finished)).then(
      () => {
        clearTimeout(gone);
        closeImage();
      },
      () => closeImage(),
    );
  }, [id, leaving]);

  const step = useCallback(
    (by: 1 | -1) => {
      if (list.length < 2 || at < 0) return;
      const next = list[(at + by + list.length) % list.length];
      setDir(by > 0 ? "next" : "prev");
      setId(next.id);
    },
    [list, at],
  );

  // keys: arrows go through the section, Esc goes back. Ahead of the grid's own keys, which stand down while it shows
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))) return;
      const k = e.key;
      if (k === "Escape" || k === "Backspace") close();
      else if (k === "ArrowRight" || k === "ArrowDown") step(1);
      else if (k === "ArrowLeft" || k === "ArrowUp") step(-1);
      else if (!(k === "Enter" && (e.metaKey || e.ctrlKey))) return;
      else close();
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    addEventListener("keydown", onKey, true);
    return () => removeEventListener("keydown", onKey, true);
  }, [close, step]);

  // the card was removed while it showed
  useEffect(() => {
    if (!media) closeImage();
  }, [media]);
  if (!media) return null;

  return (
    <div
      ref={root}
      className="image-view"
      role="dialog"
      aria-modal
      aria-label={`${media.name || "Picture"}, full`}
      data-image-view={id}
      onPointerDown={(e) => {
        e.stopPropagation();
        // a press on the paper around the picture goes back
        if (e.target === e.currentTarget) close();
      }}
      onWheel={(e) => e.stopPropagation()}
    >
      <div className="image-view-bar">
        <button type="button" className="f-pill image-view-back" onClick={close} data-image-back data-tip="Back to the grid, as you left it" data-kbd="Esc">
          <span aria-hidden>←</span> Back to the grid
        </button>
        <span className="image-view-name">{media.name || "Picture"}</span>
        {list.length > 1 && (
          <span className="image-view-count" data-image-count>
            {at + 1} of {list.length} in this section
          </span>
        )}
        {list.length > 1 && (
          <span className="image-view-steps">
            <button type="button" className="top-btn" onClick={() => step(-1)} aria-label="The one before" data-kbd="←">
              ‹
            </button>
            <button type="button" className="top-btn" onClick={() => step(1)} aria-label="The next one" data-kbd="→">
              ›
            </button>
          </span>
        )}
      </div>
      <div ref={pic} className="image-view-pic" style={{ left: box.x, top: box.y, width: box.w, height: box.h }} onPointerDown={(e) => e.stopPropagation()}>
        {media.media === "video" ? <Video src={media.src} muted={media.muted} /> : <ProgressiveImage key={id} src={media.src} alt={media.name || "Picture"} targetWidth={2048} fit="contain" priority={0} draggable={false} className={media.invert ? "is-invert" : undefined} />}
      </div>
    </div>
  );
}

function Video({ src, muted }: { src: string; muted: boolean }) {
  const url = useFileSrc(src);
  return url ? <video src={url} controls autoPlay muted={muted} playsInline /> : null;
}
