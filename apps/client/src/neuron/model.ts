/**
 * The neuron view's model (2026-11-30, Josh: a meta panel "that puts the vibe coded app or section at the center",
 * the council working on it at the top, "and all the inputs and outputs or potential outputs", for a section and
 * "coincidentally … for a primitive or a grid as well").
 *
 * One subject in the middle: a grid, a section, or a card. Around it, only what is true of the board now:
 *
 *   - inputs: wires that cross into the subject from outside it, one lane each, typed by the port they leave;
 *   - outputs: wires that cross out of it;
 *   - open ports: ports on its cards with nothing wired (what it could take, what it could give);
 *   - systems: where the cards inside reach beyond Foundation (a connector's system, a page's site, a machine);
 *   - inside: how many wires run wholly within it.
 *
 * What a card *could* give (its lists, outlets.ts) is asked of the server by the view, not worked out here.
 * Pure: it reads a snapshot, so the design page and the tests build it without a board.
 */

import { pageInBrowser, type LinkDoc, type Port } from "@foundation/protocol";

export type NeuronSubject = { kind: "grid" } | { kind: "section"; id: string } | { kind: "card"; id: string };

/** a card as the model needs it (any object on the board) */
export interface NeuronObject {
  id: string;
  sectionId: string;
  name: string;
  kind: "table" | "map" | "note" | "media" | "panel";
  /** a panel's own kind: app, connector, machine … */
  panel?: string;
  connector?: string;
  url?: string;
  via?: string;
  mcp?: string;
  ports?: Port[];
  outputs?: Record<string, unknown>;
  fromMachine?: unknown;
}
export interface NeuronSection {
  id: string;
  name: string;
  parent?: string;
  host?: string;
}
export interface NeuronSnapshot {
  board: string;
  sections: Record<string, NeuronSection>;
  objects: NeuronObject[];
  links: LinkDoc[];
}

/** one end of a lane: a card (or a section standing as a wire's end), and where it sits */
export interface NeuronEnd {
  id: string;
  name: string;
  /** what draws its glyph: a panel kind, or table / note / map / media / section */
  kind: string;
  section?: string;
  sectionId?: string;
}
export interface NeuronLane {
  /** the wire's id */
  id: string;
  dir: "in" | "out";
  /** the type that tints it (DESIGN §5.1.7): the type of the port it leaves, else by what it leaves */
  type: string;
  /** the port on the subject's side, by name */
  port: string;
  /** what the wire says it carries */
  label: string;
  /** the card inside the subject */
  inner: NeuronEnd;
  /** the card outside it */
  outer: NeuronEnd;
  /** what is on it now (a panel's output); undefined: nothing, or its source isn't a panel */
  value?: unknown;
  /** the table it fills, when it ends on one (its state is the server's `flows` word) */
  feeds?: string;
}
export interface NeuronOpenPort {
  card: NeuronEnd;
  port: Port;
}
export interface NeuronSystem {
  card: NeuronEnd;
  how: "connector" | "page" | "frame" | "machine" | "file";
  /** the system's id (a connector), or the site's domain */
  where: string;
  /** it has lists the server can be asked for (card_outlets) */
  outlets: boolean;
  mcp?: string;
}
export interface NeuronModel {
  subject: NeuronSubject;
  board: string;
  title: string;
  /** "a section of 3 cards", "a table", "the grid: 10 sections" */
  what: string;
  cards: NeuronEnd[];
  inputs: NeuronLane[];
  outputs: NeuronLane[];
  openIn: NeuronOpenPort[];
  openOut: NeuronOpenPort[];
  systems: NeuronSystem[];
  inside: number;
  /** the subject isn't on the board (removed meanwhile) */
  missing?: boolean;
}

const hostOfUrl = (url: string | undefined) => {
  try {
    return url ? new URL(url).host : "";
  } catch {
    return "";
  }
};

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/** the section and every section nested in it */
export function sectionTree(sections: Record<string, NeuronSection>, id: string): Set<string> {
  const out = new Set<string>([id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const s of Object.values(sections))
      if (s.parent && out.has(s.parent) && !out.has(s.id)) {
        out.add(s.id);
        grew = true;
      }
  }
  return out;
}

const kindOf = (o: NeuronObject) => (o.kind === "panel" ? (o.panel ?? "app") : o.kind);

/** a port's name on a card that has no port list (a table's rows or cell, a note's text) */
function portName(o: NeuronObject | undefined, port: string): { name: string; type?: string } {
  const p = o?.ports?.find((x) => x.id === port);
  if (p) return { name: p.name, type: p.type };
  if (o?.kind === "table") return { name: port === "rows" ? "rows" : port, type: "data" };
  if (o?.kind === "note") return { name: "text", type: "text" };
  return { name: port };
}

export function buildNeuron(snap: NeuronSnapshot, subject: NeuronSubject): NeuronModel {
  const byId = new Map(snap.objects.map((o) => [o.id, o]));
  const secName = (id: string | undefined) => (id ? snap.sections[id]?.name : undefined);
  const end = (id: string): NeuronEnd => {
    const o = byId.get(id);
    if (o) return { id, name: o.name, kind: kindOf(o), section: secName(o.sectionId), sectionId: o.sectionId };
    const s = snap.sections[id];
    if (s) return { id, name: s.name, kind: "section", section: s.name, sectionId: s.id };
    return { id, name: "a card that's gone", kind: "gone" };
  };

  // what is inside the subject: cards, and (for a section) the sections that can stand as a wire's end
  let title = "";
  let insideCards: NeuronObject[] = [];
  let insideSections = new Set<string>();
  let missing = false;
  if (subject.kind === "grid") {
    insideCards = snap.objects;
    insideSections = new Set(Object.keys(snap.sections));
    title = "This grid";
  } else if (subject.kind === "section") {
    const s = snap.sections[subject.id];
    missing = !s;
    title = s?.name ?? "A section that's gone";
    insideSections = s ? sectionTree(snap.sections, s.id) : new Set();
    insideCards = snap.objects.filter((o) => insideSections.has(o.sectionId));
  } else {
    const o = byId.get(subject.id);
    missing = !o;
    title = o?.name ?? "A card that's gone";
    insideCards = o ? [o] : [];
  }
  const inside = new Set<string>([...insideCards.map((o) => o.id), ...(subject.kind === "card" ? [] : insideSections)]);

  const inputs: NeuronLane[] = [];
  const outputs: NeuronLane[] = [];
  let within = 0;
  const wired = new Set<string>();
  for (const l of snap.links) {
    const a = inside.has(l.from.panel);
    const b = inside.has(l.to.panel);
    if (a) wired.add(`${l.from.panel}:${l.from.port}`);
    if (b) wired.add(`${l.to.panel}:${l.to.port}`);
    if (!a && !b) continue;
    if (a && b) {
      within++;
      continue;
    }
    const from = byId.get(l.from.panel);
    const to = byId.get(l.to.panel);
    const src = portName(from, l.from.port);
    const dst = portName(to, l.to.port);
    const lane: NeuronLane = {
      id: l.id,
      dir: a ? "out" : "in",
      type: src.type ?? dst.type ?? "json",
      port: a ? src.name : dst.name,
      label: l.label ?? "",
      inner: end(a ? l.from.panel : l.to.panel),
      outer: end(a ? l.to.panel : l.from.panel),
      value: from?.outputs?.[l.from.port],
      ...(to?.kind === "table" ? { feeds: to.id } : {}),
    };
    (a ? outputs : inputs).push(lane);
  }

  const openIn: NeuronOpenPort[] = [];
  const openOut: NeuronOpenPort[] = [];
  const systems: NeuronSystem[] = [];
  for (const o of insideCards) {
    for (const p of o.ports ?? []) if (!wired.has(`${o.id}:${p.id}`)) (p.dir === "in" ? openIn : openOut).push({ card: end(o.id), port: p });
    if (o.kind !== "panel") continue;
    if (o.panel === "connector" && o.connector) systems.push({ card: end(o.id), how: "connector", where: o.connector, outlets: true });
    else if (o.panel === "file" && /\.(csv|tsv)$/i.test(o.name)) systems.push({ card: end(o.id), how: "file", where: o.name, outlets: true });
    else if (o.panel === "machine") systems.push({ card: end(o.id), how: "machine", where: hostOfUrl(o.url) || "a machine", outlets: false });
    else if ((o.panel === "app" || o.panel === "link") && o.url) {
      const page = pageInBrowser({ panel: o.panel, url: o.url, via: o.via, fromMachine: o.fromMachine });
      systems.push({ card: end(o.id), how: page ? "page" : "frame", where: hostOfUrl(o.url), outlets: page, ...(o.mcp ? { mcp: o.mcp } : {}) });
    }
  }

  const nSec = subject.kind === "grid" ? Object.values(snap.sections).filter((s) => !s.parent).length : insideSections.size - 1;
  const what =
    subject.kind === "grid"
      ? `The grid: ${plural(nSec, "section")}, ${plural(insideCards.length, "card")}`
      : subject.kind === "section"
        ? snap.sections[subject.id]?.host && insideCards.length === 1
          ? `A section filled by ${insideCards[0].name}`
          : `A section of ${plural(insideCards.length, "card")}${nSec > 0 ? ` in ${plural(nSec, "section")} of its own` : ""}`
        : insideCards[0]
          ? `${/^[aeiou]/i.test(kindOf(insideCards[0])) ? "An" : "A"} ${kindOf(insideCards[0])} card${secName(insideCards[0].sectionId) ? ` in ${secName(insideCards[0].sectionId)}` : ""}`
          : "";

  return { subject, board: snap.board, title, what, cards: insideCards.map((o) => end(o.id)), inputs, outputs, openIn, openOut, systems, inside: within, ...(missing ? { missing } : {}) };
}

/** a subject as a short key (the view's identity, and its place in session storage) */
export const subjectKey = (s: NeuronSubject) => (s.kind === "grid" ? "grid" : `${s.kind}:${s.id}`);

/**
 * The address another program reaches this grid at: Foundation's own MCP endpoint, with every tool, or in code
 * mode (seven tools, the rest through run_code). It is the grid's: a section has no narrower address of its own yet.
 */
export function mcpAddress(server: string, board: string, mode: "all" | "code" = "all"): string {
  return `${server.replace(/\/$/, "")}/mcp?board=${encodeURIComponent(board)}${mode === "code" ? "&mode=code" : ""}`;
}
