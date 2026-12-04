/**
 * What a formula's names mean beyond the tables (2026-12-03, Josh: formulas "can reference other tables and
 * objects within the Foundation Grid"). A table knows its own cells and the other tables; this says the rest,
 * from the board as it stands:
 *
 *   'Meeting notes'!text      a note's words (also !lines, a list, and !words, a count)
 *   BomForm!out               what is on a card's port now, by the port's name (an input reads its wire)
 *   BomForm!out.lines.qty     a path into it; a step into a list is taken for every item, so SUM(...) adds them
 *   BomForm!status            a card's status; !name and !url of any card
 *   Apps!cards                a section's counts: !cards, !tables, !notes
 *
 * A table's name wins over a card's (the workbook asks here only for names that aren't tables). Reading is all
 * this does: nothing here writes the board, and a value that isn't there is #REF in the cell, never a guess.
 */

import type { CellValue } from "./formula";
import { workbook, normalizeName, type NameResolver } from "./workbook";
import { getState, inputValue, subscribe, type AppState } from "../state/store";

/** the longest text a cell takes from a port (a JSON value said whole would drown the sheet) */
const MAX_TEXT = 2000;

function toCell(v: unknown): CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return typeof v === "string" && v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v;
  const s = JSON.stringify(v);
  return s.length > MAX_TEXT ? `${s.slice(0, MAX_TEXT - 1)}…` : s;
}

/** a path into a value; a named step into a list is taken for every item of it */
export function walk(v: unknown, path: string[]): unknown {
  if (!path.length) return v;
  if (Array.isArray(v)) {
    if (/^\d+$/.test(path[0])) return walk(v[Number(path[0])], path.slice(1));
    const out: unknown[] = [];
    for (const item of v) {
      const got = walk(item, path);
      if (Array.isArray(got)) out.push(...got);
      else if (got !== undefined) out.push(got);
    }
    return out.length || v.length === 0 ? out : undefined;
  }
  if (v && typeof v === "object") {
    const rec = v as Record<string, unknown>;
    const key = path[0] in rec ? path[0] : Object.keys(rec).find((k) => normalizeName(k) === normalizeName(path[0]));
    return key === undefined ? undefined : walk(rec[key], path.slice(1));
  }
  return undefined;
}

const asValue = (v: unknown): CellValue | CellValue[] | undefined => (v === undefined ? undefined : Array.isArray(v) ? v.map(toCell) : toCell(v));

/** every card and section a name could mean, by its normalized name: the first of each name, cards before sections */
function nameIndex(st: AppState): Map<string, string> {
  const out = new Map<string, string>();
  const add = (name: string, id: string) => {
    const k = normalizeName(name);
    if (k && !out.has(k)) out.set(k, id);
  };
  for (const group of [st.panels, st.notes, st.maps, st.media]) for (const o of Object.values(group).sort((a, b) => a.bornAt - b.bornAt || a.id.localeCompare(b.id))) add(o.name, o.id);
  for (const s of Object.values(st.sections)) add(s.name, s.id);
  return out;
}

/** a note's words without its markdown marks, enough for a cell */
const plain = (md: string) =>
  md
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .trim();

function valueOf(st: AppState, id: string, path: string[]): CellValue | CellValue[] | undefined {
  const field = normalizeName(path[0] ?? "");
  const rest = path.slice(1);
  const simple = (v: unknown) => (rest.length ? undefined : asValue(v));

  const note = st.notes[id];
  if (note) {
    const text = plain(note.text ?? "");
    if (field === "text") return simple(text);
    if (field === "lines") return simple(text.split(/\n+/).map((l) => l.trim()).filter(Boolean));
    if (field === "words") return simple(text ? text.split(/\s+/).length : 0);
    if (field === "name") return simple(note.name);
    return undefined;
  }
  const panel = st.panels[id];
  if (panel) {
    const port = panel.ports.find((p) => p.id === path[0]) ?? panel.ports.find((p) => normalizeName(p.name) === field);
    if (port) {
      const v = port.dir === "out" ? panel.outputs?.[port.id] : inputValue(panel.id, port.id);
      // a port with nothing on it is empty, not an error: the formula holds until data arrives
      return v === undefined ? null : asValue(walk(v, rest));
    }
    if (field === "status") return simple(panel.status ?? "");
    if (field === "name") return simple(panel.name);
    if (field === "url") return simple(panel.url ?? "");
    return undefined;
  }
  const other = st.maps[id] ?? st.media[id];
  if (other) return field === "name" ? simple(other.name) : undefined;
  const section = st.sections[id];
  if (section) {
    const within = (group: Record<string, { sectionId: string }>) => Object.values(group).filter((o) => o.sectionId === id).length;
    const tables = within(st.tables);
    const notes = within(st.notes);
    if (field === "tables") return simple(tables);
    if (field === "notes") return simple(notes);
    if (field === "cards") return simple(tables + notes + within(st.panels) + within(st.maps) + within(st.media));
    if (field === "name") return simple(section.name);
  }
  return undefined;
}

export const gridResolver: NameResolver = {
  lookup(name) {
    const id = nameIndex(getState()).get(normalizeName(name));
    return id ? { id } : null;
  },
  value: (id, path) => valueOf(getState(), id, path),
};

/** what could change a formula that reads beyond the tables, as a signature: names, and what each thing read holds */
function signature(st: AppState): string {
  let out = "";
  for (const [k, id] of nameIndex(st)) out += `${k}=${id};`;
  for (const { source } of workbook.objectDependencies()) {
    const note = st.notes[source];
    const panel = st.panels[source];
    if (note) out += `|${source}:${note.text}`;
    else if (panel) {
      out += `|${source}:${panel.status ?? ""}:${panel.url ?? ""}:`;
      for (const p of panel.ports) out += `${p.name}=${JSON.stringify(p.dir === "out" ? panel.outputs?.[p.id] : inputValue(panel.id, p.id)) ?? ""},`;
    } else if (st.sections[source]) {
      let n = 0;
      for (const g of [st.tables, st.notes, st.panels, st.maps, st.media]) for (const o of Object.values(g)) if (o.sectionId === source) n += g === st.tables ? 1000 : g === st.notes ? 1_000_000 : 1;
      out += `|${source}:${n}`;
    }
  }
  return out;
}

let installed = false;

/**
 * Give the workbook the grid, and keep its outside-reading formulas in step: when the board changes and any
 * formula reads beyond the tables, what they read is compared (at most eight times a second) and they are
 * recomputed only if it differs. A board with no such formula costs one check of a flag per change.
 */
export function installGridRefs() {
  if (installed) return;
  installed = true;
  workbook.setResolver(gridResolver);
  let last = "";
  let timer: ReturnType<typeof setTimeout> | null = null;
  const check = () => {
    timer = null;
    if (!workbook.readsOutside()) {
      last = "";
      return;
    }
    const sig = signature(getState());
    if (sig === last) return;
    last = sig;
    workbook.externalChanged();
    // what the formulas resolved to may have changed what they read: remember the signature as it stands now
    last = signature(getState());
  };
  const schedule = () => {
    if (timer === null && workbook.readsOutside()) timer = setTimeout(check, 120);
  };
  subscribe(schedule);
  // a formula typed that reads outside for the first time: resolve it against the board as it is
  workbook.subscribeAll(schedule);
}
