/**
 * The neuron view's history of connections (2026-12-02, Josh: "some history of the connections and disconnections
 * such that things can be reverted and also re-done or un-done").
 *
 * What happened is the timeline's word (the server keeps a `wire.add` / `wire.remove` event for every wire made or
 * taken off, by whoever did it, with its ends to the port): this reads those events for the wires that touch the
 * subject, and says for each what putting it back would take. A revert is an ordinary change to the board (a wire
 * removed, or put back under its own id), made by the person who pressed it; undo and redo are the board's own
 * stack of the wires you changed (sync/board.ts `undoWire`), so a revert can be taken back too.
 *
 * Pure: it reads events and the wires there now, so the tests and the design page build it without a board.
 */

import type { LinkDoc, TimelineEvent } from "@foundation/protocol";

export type WireStep = { kind: "remove"; id: string } | { kind: "put"; link: LinkDoc };

export interface WireEntry {
  /** the event's id */
  id: string;
  /** the wire's id */
  wire: string;
  at: number;
  who: string;
  by: string;
  did: "connected" | "disconnected";
  from: string;
  to: string;
  /** "Parts list → BOM", from the names on the board now, else the event's words */
  text: string;
  /** what putting it back would do now; undefined when there's nothing to do (and `why` says) */
  undo?: WireStep;
  why?: string;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

/**
 * The wires touching `inside` (every wire for the grid, `inside` null), newest last. `names` names a card or
 * section on the board now; `links` are the wires there now.
 */
export function wireHistory(events: TimelineEvent[], links: Record<string, LinkDoc>, inside: Set<string> | null, names: (id: string) => string | undefined): WireEntry[] {
  const out: WireEntry[] = [];
  for (const e of events) {
    if (e.kind !== "wire.add" && e.kind !== "wire.remove") continue;
    const d = e.data ?? {};
    const from = str(d.from);
    const to = str(d.to);
    const wire = str(e.object);
    if (!wire || !from || !to) continue;
    if (inside && !inside.has(from) && !inside.has(to)) continue;
    const added = e.kind === "wire.add";
    const fromName = names(from);
    const toName = names(to);
    const entry: WireEntry = {
      id: e.id,
      wire,
      at: e.at,
      who: e.actor.name,
      by: e.actor.kind,
      did: added ? "connected" : "disconnected",
      from,
      to,
      text: fromName || toName ? `${fromName ?? "a card that's gone"} → ${toName ?? "a card that's gone"}` : e.text,
    };
    if (added) {
      if (links[wire]) entry.undo = { kind: "remove", id: wire };
      else entry.why = "It's already off.";
    } else {
      const fromPort = str(d.fromPort);
      const toPort = str(d.toPort);
      if (links[wire]) entry.why = "It's back on.";
      else if (!fromPort || !toPort) entry.why = "Kept before wires kept their ports: connect it again by hand.";
      else if (!fromName || !toName) entry.why = "One of its ends isn't on the grid any more.";
      else entry.undo = { kind: "put", link: { id: wire, from: { panel: from, port: fromPort }, to: { panel: to, port: toPort }, ...(str(d.label) ? { label: str(d.label) } : {}) } };
    }
    out.push(entry);
  }
  return out;
}

/**
 * Back to how the wires were just after `entry` (every later change taken back, newest first). A wire changed
 * several times after it is put back once, to how it was then. Steps that would do nothing are left out.
 */
export function revertTo(entries: WireEntry[], entryId: string, links: Record<string, LinkDoc>): WireStep[] {
  const at = entries.findIndex((e) => e.id === entryId);
  if (at < 0) return [];
  const later = entries.slice(at + 1);
  // each wire's state just after `entry`: the state before its first later change
  const first = new Map<string, WireEntry>();
  const lastPut = new Map<string, LinkDoc>();
  for (const e of later) {
    if (!first.has(e.wire)) first.set(e.wire, e);
    if (e.undo?.kind === "put") lastPut.set(e.wire, e.undo.link);
  }
  const steps: WireStep[] = [];
  for (const [wire, e] of [...first].reverse()) {
    const wasOn = e.did === "disconnected"; // its first later change took it off: it was on
    const isOn = !!links[wire];
    if (wasOn && !isOn) {
      const link = e.undo?.kind === "put" ? e.undo.link : lastPut.get(wire);
      if (link) steps.push({ kind: "put", link });
    } else if (!wasOn && isOn) steps.push({ kind: "remove", id: wire });
  }
  return steps;
}
