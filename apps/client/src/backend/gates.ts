/**
 * The shell's states that aren't data (M1): the server refuses this client as too old (426), is
 * in maintenance (503 with `x-flowform-maintenance: 1`), or no longer knows the session (signed
 * out). Whatever call meets one reports it here; App.tsx draws the first two over everything
 * (GateScreen.tsx) and turns a sign-out into the sign-in page.
 */
import { useSyncExternalStore } from "react";
import { BackendError, type ShellError } from "./errors";
import type { Profile } from "./mapping";

export type Gate = Extract<ShellError, { kind: "updateRequired" } | { kind: "maintenance" }>;

export interface ShellState {
  gate: Gate | null;
  /** who's signed in on the current server (null: no one, or not known yet) */
  profile: Profile | null;
  /** whether the server answered its last ping (null: not asked yet); "Signed in" doesn't mean it's up */
  reachable: boolean | null;
}

let state: ShellState = { gate: null, profile: null, reachable: null };
const subs = new Set<() => void>();
const set = (next: Partial<ShellState>) => {
  state = { ...state, ...next };
  subs.forEach((f) => f());
};

export const getShellState = () => state;
export function useShellState(): ShellState {
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => void subs.delete(f);
    },
    getShellState,
    getShellState,
  );
}

export const SIGNED_OUT_EVENT = "foundation:signed-out";

/** a call met a refusal: note the gate it is, if any. Returns the error, for `throw report(e)` */
export function report<E>(e: E): E {
  if (e instanceof BackendError) {
    const s = e.shell;
    if (s.kind === "updateRequired" || s.kind === "maintenance") set({ gate: s });
    else if (s.kind === "signedOut") {
      set({ profile: null });
      if (typeof window !== "undefined") window.dispatchEvent(new Event(SIGNED_OUT_EVENT));
    }
  }
  return e;
}

/** a call went through: whatever gate was up is down */
export function clearGate() {
  if (state.gate) set({ gate: null });
}

export function setProfile(profile: Profile | null) {
  set({ profile });
}

export function setReachable(reachable: boolean) {
  if (state.reachable !== reachable) set({ reachable });
}

/** tests */
export function resetShellState() {
  state = { gate: null, profile: null, reachable: null };
}
