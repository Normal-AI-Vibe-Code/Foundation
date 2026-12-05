/**
 * What a formula's names mean beyond the tables (2026-12-03, Josh: formulas "can reference other tables and
 * objects within the Foundation Grid"), said once for the browser and the server (2026-12-04):
 *
 *   'Meeting notes'!text      a note's words (also !lines, a list, and !words, a count)
 *   BomForm!out               what is on a card's port now, by the port's name (an input reads its wire)
 *   BomForm!out.lines.qty     a path into it; a step into a list is taken for every item, so SUM(...) adds them
 *   BomForm!status            a card's status; !name and !url of any card
 *   Apps!cards                a section's counts: !cards, !tables, !notes
 *
 * Whoever holds the board (the browser's store, the server's document) says what a thing is as a `GridThing`;
 * what its fields are is decided here, so a formula reads the same in both. Reading is all this does.
 */

import type { CellValue } from "./formula.ts";
import type { NameValue } from "./evaluate.ts";
import { normalizeName } from "./workbook.ts";

/** the longest text a cell takes from a port (a JSON value said whole would drown the sheet) */
export const GRID_TEXT_MAX = 2000;

export function toCell(v: unknown): CellValue {
  if (v === null || v === undefined) return null;
  if (typeof v === "number" || typeof v === "string" || typeof v === "boolean") return typeof v === "string" && v.length > GRID_TEXT_MAX ? v.slice(0, GRID_TEXT_MAX) : v;
  const s = JSON.stringify(v) ?? "";
  return s.length > GRID_TEXT_MAX ? `${s.slice(0, GRID_TEXT_MAX - 1)}…` : s;
}

/** a path into a value; a named step into a list is taken for every item of it */
export function walk(v: unknown, path: string[]): unknown {
  if (!path.length) return v;
  const step = path[0]!;
  if (Array.isArray(v)) {
    if (/^\d+$/.test(step)) return walk(v[Number(step)], path.slice(1));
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
    const key = Object.prototype.hasOwnProperty.call(rec, step) ? step : Object.keys(rec).find((k) => normalizeName(k) === normalizeName(step));
    return key === undefined ? undefined : walk(rec[key], path.slice(1));
  }
  return undefined;
}

const asValue = (v: unknown): NameValue | undefined => (v === undefined ? undefined : Array.isArray(v) ? v.map(toCell) : toCell(v));

/** a note's words without its markdown marks, enough for a cell */
export const plainNote = (md: string) =>
  md
    .replace(/^\s{0,3}(#{1,6}|[-*+]|\d+\.|>)\s+/gm, "")
    .replace(/(\*\*|__|~~|`)/g, "")
    .trim();

/** a card or a section, as far as a formula can read it */
export type GridThing =
  | { kind: "note"; name: string; text: string }
  | {
      kind: "card";
      name: string;
      status?: string;
      url?: string;
      ports: ReadonlyArray<{ id: string; name: string; dir: "in" | "out" }>;
      /** what is on a port now: an output's last value, an input's wire; undefined when nothing is */
      valueOn(port: { id: string; dir: "in" | "out" }): unknown;
    }
  | { kind: "other"; name: string }
  | { kind: "section"; name: string; tables: number; notes: number; cards: number };

/** a field of a thing, by the path after `!`; undefined: it has no such field (#REF in the cell) */
export function gridField(thing: GridThing, path: string[]): NameValue | undefined {
  const field = normalizeName(path[0] ?? "");
  const rest = path.slice(1);
  const simple = (v: unknown) => (rest.length ? undefined : asValue(v));
  if (thing.kind === "note") {
    const text = plainNote(thing.text ?? "");
    if (field === "text") return simple(text);
    if (field === "lines") return simple(text.split(/\n+/).map((l) => l.trim()).filter(Boolean));
    if (field === "words") return simple(text ? text.split(/\s+/).length : 0);
    if (field === "name") return simple(thing.name);
    return undefined;
  }
  if (thing.kind === "card") {
    const port = thing.ports.find((p) => p.id === path[0]) ?? thing.ports.find((p) => normalizeName(p.name) === field);
    if (port) {
      const v = thing.valueOn(port);
      // a port with nothing on it is empty, not an error: the formula holds until data arrives
      return v === undefined ? null : asValue(walk(v, rest));
    }
    if (field === "status") return simple(thing.status ?? "");
    if (field === "name") return simple(thing.name);
    if (field === "url") return simple(thing.url ?? "");
    return undefined;
  }
  if (thing.kind === "other") return field === "name" ? simple(thing.name) : undefined;
  if (field === "tables") return simple(thing.tables);
  if (field === "notes") return simple(thing.notes);
  if (field === "cards") return simple(thing.cards);
  if (field === "name") return simple(thing.name);
  return undefined;
}

interface Named {
  id: string;
  name: string;
  bornAt?: number;
}

/**
 * Every card and section a name could mean, by its normalized name: the first of each name. Cards come before
 * sections, in the groups given (apps, notes, maps, pictures), each oldest first.
 */
export function gridNameIndex(groups: ReadonlyArray<Iterable<Named>>, sections: Iterable<{ id: string; name: string }>): Map<string, string> {
  const out = new Map<string, string>();
  const add = (name: unknown, id: string) => {
    const k = typeof name === "string" ? normalizeName(name) : "";
    if (k && !out.has(k)) out.set(k, id);
  };
  for (const group of groups) for (const o of [...group].sort((a, b) => (a.bornAt ?? 0) - (b.bornAt ?? 0) || a.id.localeCompare(b.id))) add(o.name, o.id);
  for (const s of sections) add(s.name, s.id);
  return out;
}
