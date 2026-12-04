/**
 * What the wheel does on the grid (2026-11-18, Josh: "The default behavior for the scroll wheel should be
 * zoom instead of scroll"; 2026-11-24, Josh: "scroll wheel should just be zoom in the grid").
 *
 * The wheel **zooms** the grid around the pointer, whatever sent it. The paper is moved by dragging it (or
 * the middle or right button, or Space), and Shift+wheel slides it sideways. ⌘/Ctrl-wheel zooms as it always
 * did, and Alt-wheel still scrolls the card under the pointer (lib/cardScroll.ts).
 *
 * Nothing guesses whether an event came from a mouse or a trackpad any more: the guess (small or fractional
 * steps meant fingers, which panned) took a wheel on a scaled display, or a high-resolution one, for a
 * trackpad, and the wheel panned. Two fingers on a trackpad zoom like a wheel; a pinch zooms as before.
 *
 * Settings → General has the other choice (the wheel pans, as it did before), kept on this device.
 */

export type WheelMode = "zoom" | "pan";
const KEY = "foundation-wheel";

export function wheelMode(): WheelMode {
  try {
    return localStorage.getItem(KEY) === "pan" ? "pan" : "zoom";
  } catch {
    return "zoom";
  }
}
export function setWheelMode(m: WheelMode) {
  try {
    localStorage.setItem(KEY, m);
  } catch { /* private window */ }
}

export interface WheelLike {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
}

/** what one wheel event does to the grid */
export function wheelAction(e: WheelLike, mode: WheelMode): "zoom" | "pan" {
  if (e.ctrlKey || e.metaKey) return "zoom"; // the zoom key, and a trackpad's pinch
  if (mode === "pan" || e.shiftKey) return "pan";
  // a tilt wheel, or a wheel the system turned sideways: there is no zoom in it
  if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) return "pan";
  return "zoom";
}

/**
 * One gesture, one owner, one action (2026-12-04, Josh: "two finger pan gets caught by primitives, and it should
 * be a little smoother").
 *
 * A trackpad sends a stream of wheel events for one movement of the fingers, and then its glide after they
 * lift. Each event used to be judged on its own: a stream that wandered from sideways to downwards flipped
 * between panning and zooming, and one that slid a card in use under the pointer handed the rest of it to
 * that card. Now the first event of a stream decides who it belongs to and what it does, and the rest of the
 * stream follows it. A stream ends after a pause of `GESTURE_GAP_MS`.
 *
 * The zoom key still zooms on any event it's held for (a pinch arrives as ctrl-wheel in the middle of
 * anything), and Shift still slides the paper sideways.
 */
export const GESTURE_GAP_MS = 160;

export interface WheelGesture {
  /** when the stream ends unless another event comes */
  until: number;
  /** who the stream belongs to: the grid, or the card in use that it started over */
  owner: "grid" | "card";
  /** what an unmodified event in this stream does, fixed by the first one */
  plain: "zoom" | "pan" | null;
}

export function newGesture(): WheelGesture {
  return { until: -Infinity, owner: "grid", plain: null };
}

/** fold one event's time into the stream: true when it starts a new one */
export function touchGesture(g: WheelGesture, now: number): boolean {
  const fresh = now > g.until;
  g.until = now + GESTURE_GAP_MS;
  if (fresh) {
    g.plain = null;
    g.owner = "grid";
  }
  return fresh;
}

/** what this event does, given the stream it's part of */
export function gestureAction(g: WheelGesture, e: WheelLike, mode: WheelMode): "zoom" | "pan" {
  if (e.ctrlKey || e.metaKey) return "zoom";
  if (e.shiftKey) return "pan";
  return (g.plain ??= wheelAction(e, mode));
}
