/**
 * Which subject the neuron view is open on, for this window (never shared): a grid, a section or a card.
 *
 * It opens out of the grid and goes back into it (NeuronView.tsx plays both): `from` says whether this subject was
 * reached from the grid (the view zooms in out of it) or from inside the view (a crumb, a card chip: no zoom).
 * Closing first says `leaving`, so the view can fold back into its place on the grid; it is gone when the view
 * says it has finished, or after LEAVE_MS whatever happens (a hidden window runs no animations).
 */

import { useSyncExternalStore } from "react";
import type { NeuronSubject } from "./model";

export interface NeuronOpen {
  subject: NeuronSubject;
  /** grid: opened from the grid, it zooms in out of it; view: moved to from inside the view */
  from: "grid" | "view";
  leaving: boolean;
}

/** the longest a close may take to play before the view is simply gone */
export const LEAVE_MS = 700;

let open: NeuronOpen | null = null;
let leaveTimer: ReturnType<typeof setTimeout> | undefined;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

export function openNeuron(subject: NeuronSubject) {
  clearTimeout(leaveTimer);
  open = { subject, from: open && !open.leaving ? "view" : "grid", leaving: false };
  tell();
}
/** start folding back into the grid; finishClose ends it (or the timer does) */
export function closeNeuron() {
  if (!open || open.leaving) return;
  open = { ...open, leaving: true };
  tell();
  leaveTimer = setTimeout(finishClose, LEAVE_MS);
}
/** gone, now: the view's close has played */
export function finishClose() {
  clearTimeout(leaveTimer);
  if (!open?.leaving) return;
  open = null;
  tell();
}
export const neuronOpen = () => (open && !open.leaving ? open.subject : null);
export function useNeuronState(): NeuronOpen | null {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => open,
  );
}
export function useNeuronOpen(): NeuronSubject | null {
  const s = useNeuronState();
  return s && !s.leaving ? s.subject : null;
}
