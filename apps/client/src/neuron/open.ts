/**
 * Which subject the neuron view is open on, for this window (never shared): a grid, a section or a card.
 */

import { useSyncExternalStore } from "react";
import type { NeuronSubject } from "./model";

let open: NeuronSubject | null = null;
const subs = new Set<() => void>();
const tell = () => subs.forEach((f) => f());

export function openNeuron(subject: NeuronSubject) {
  open = subject;
  tell();
}
export function closeNeuron() {
  if (!open) return;
  open = null;
  tell();
}
export const neuronOpen = () => open;
export function useNeuronOpen(): NeuronSubject | null {
  return useSyncExternalStore(
    (fn) => {
      subs.add(fn);
      return () => subs.delete(fn);
    },
    () => open,
  );
}
