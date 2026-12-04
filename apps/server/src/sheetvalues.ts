/**
 * What a table's formulas come to, computed on the server (2026-12-04, Josh: "move the formula engine to the
 * server, so agents read values instead of formula text"). Until now a formula was computed only in an open
 * browser: an agent's read_card and a wire out of a cell gave `=SUM(Parts!Qty)` as typed.
 *
 * The engine is the browser's own (packages/protocol/src/sheet), fed from the board document instead of the
 * store, with the same names beyond the tables (a note's words, what is on a card's port, a section's counts),
 * so an agent reads the number a person sees.
 *
 * Reading is all this does. Nothing here writes the board: a computed value is never stored in a cell, the
 * cell keeps what was typed. The document is read as untrusted: a table whose size or cells are malformed
 * costs its own values, never another table's. A board's values are kept until its document next changes
 * (and for a minute at most, so TODAY() turns over).
 */

import * as Y from "yjs";
import {
  Workbook,
  boardMaps,
  gridField,
  gridNameIndex,
  normalizeName,
  noteTextOf,
  tableCellsOf,
  type GridThing,
  type LinkDoc,
  type NameResolver,
  type ObjectDoc,
  type PanelDoc,
} from "@foundation/protocol";

/** past these a board's formulas are not computed here (they read as typed, as before) */
const MAX_TABLES = 400;
const MAX_CELLS = 250_000;
const KEEP_MS = 60_000;

const CARD_KINDS = new Set(["table", "note", "panel", "map", "media"]);

interface Kept {
  wb: Workbook | null;
  at: number;
}
const kept = new WeakMap<Y.Doc, Kept>();
const watched = new WeakSet<Y.Doc>();

const whole = (v: unknown, max: number) => (typeof v === "number" && Number.isFinite(v) ? Math.max(1, Math.min(max, Math.floor(v))) : 1);

function objectsOf(doc: Y.Doc): ObjectDoc[] {
  const out: ObjectDoc[] = [];
  for (const o of boardMaps(doc).objects.values()) if (o && typeof o === "object" && typeof o.id === "string" && typeof o.kind === "string") out.push(o);
  return out;
}

/** the grid's names beyond its tables, from the document as it stands (gridNames.ts decides what each field is) */
function resolverFor(doc: Y.Doc, objects: ObjectDoc[]): NameResolver {
  const m = boardMaps(doc);
  const byId = new Map(objects.map((o) => [o.id, o]));
  const sections = [...m.sections.values()].filter((s) => s && typeof s.id === "string");
  const ofKind = (kind: string) => objects.filter((o) => o.kind === kind);
  let names: Map<string, string> | null = null;
  let links: LinkDoc[] | null = null;

  const thing = (id: string): GridThing | undefined => {
    const o = byId.get(id);
    if (o?.kind === "note") return { kind: "note", name: o.name ?? "", text: noteTextOf(doc, o) };
    if (o?.kind === "panel") {
      const panel = o as PanelDoc;
      return {
        kind: "card",
        name: panel.name ?? "",
        status: panel.status,
        url: panel.url,
        ports: Array.isArray(panel.ports) ? panel.ports.filter((p) => p && typeof p.id === "string" && typeof p.name === "string") : [],
        valueOn: (port) => {
          if (port.dir === "out") return panel.outputs?.[port.id];
          links ??= [...m.links.values()].filter((l) => l?.from && l?.to);
          const wire = links.find((l) => l.to.panel === panel.id && l.to.port === port.id);
          const from = wire ? byId.get(wire.from.panel) : undefined;
          return from?.kind === "panel" ? (from as PanelDoc).outputs?.[wire!.from.port] : undefined;
        },
      };
    }
    if (o?.kind === "map" || o?.kind === "media") return { kind: "other", name: o.name ?? "" };
    const section = sections.find((s) => s.id === id);
    if (section) {
      let tables = 0;
      let notes = 0;
      let cards = 0;
      for (const c of objects) {
        if (c.sectionId !== id || !CARD_KINDS.has(c.kind)) continue;
        cards++;
        if (c.kind === "table") tables++;
        else if (c.kind === "note") notes++;
      }
      return { kind: "section", name: section.name ?? "", tables, notes, cards };
    }
    return undefined;
  };

  return {
    lookup(name) {
      names ??= gridNameIndex([ofKind("panel"), ofKind("note"), ofKind("map"), ofKind("media")], sections);
      const id = names.get(normalizeName(name));
      return id ? { id } : null;
    },
    value(id, path) {
      const t = thing(id);
      return t ? gridField(t, path) : undefined;
    },
  };
}

function build(doc: Y.Doc): Workbook | null {
  const objects = objectsOf(doc);
  const tables = objects.filter((o) => o.kind === "table");
  if (!tables.length || tables.length > MAX_TABLES) return null;
  const wb = new Workbook();
  wb.setResolver(resolverFor(doc, objects));
  // every table first, so a formula finds a table that comes after its own
  for (const t of tables) wb.addTable(t.id, typeof t.name === "string" ? t.name : "", whole((t as { cols?: unknown }).cols, 702), whole((t as { rows?: unknown }).rows, 9999));
  let budget = MAX_CELLS;
  for (const t of tables) {
    try {
      for (const [k, raw] of Object.entries(tableCellsOf(doc, t.id))) {
        if (typeof raw !== "string" || !raw) continue;
        const [c, r] = k.split(",").map(Number);
        if (!Number.isInteger(c) || !Number.isInteger(r) || c! < 0 || r! < 0) continue;
        if (--budget < 0) return null;
        wb.setCell(t.id, c!, r!, raw);
      }
    } catch {
      // a malformed table costs its own values
    }
  }
  return wb;
}

/** the board's tables as a workbook, computed; null when it has no table (or too much to compute here) */
export function boardWorkbook(doc: Y.Doc): Workbook | null {
  const hit = kept.get(doc);
  if (hit && Date.now() - hit.at < KEEP_MS) return hit.wb;
  let wb: Workbook | null = null;
  try {
    wb = build(doc);
  } catch {
    wb = null;
  }
  kept.set(doc, { wb, at: Date.now() });
  if (!watched.has(doc)) {
    watched.add(doc);
    doc.on("update", () => kept.delete(doc));
  }
  return wb;
}

/** what a formula cell says: its value, or its error (#REF, #DIV/0, #CYCLE) as a person sees it */
const said = (cell: { value: unknown; error: string | null }): string | number => (cell.error ? cell.error : typeof cell.value === "number" || typeof cell.value === "string" ? cell.value : cell.value === null || cell.value === undefined ? "" : String(cell.value));

/**
 * What each formula in a table comes to, by cell ("c,r"): a number, text, or the error a person sees.
 * Cells that hold no formula are not in it (they are what was typed).
 */
export function tableValues(doc: Y.Doc, tableId: string): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  const t = boardWorkbook(doc)?.getTable(tableId);
  if (!t) return out;
  for (const [k, cell] of t.cells) if (cell.raw.startsWith("=")) out[k] = said(cell);
  return out;
}

/** one cell as a reader wants it: a formula's value, anything else as typed */
export function cellValue(doc: Y.Doc, tableId: string, c: number, r: number): string | number {
  const raw = tableCellsOf(doc, tableId)[`${c},${r}`] ?? "";
  if (typeof raw !== "string" || !raw.startsWith("=")) return raw;
  const cell = boardWorkbook(doc)?.getCell(tableId, c, r);
  return cell ? said(cell) : raw;
}

/** a table's cells with each formula replaced by what it comes to */
export function valuedCells(doc: Y.Doc, tableId: string): Record<string, string | number> {
  const cells: Record<string, string | number> = tableCellsOf(doc, tableId);
  const values = tableValues(doc, tableId);
  for (const k of Object.keys(values)) if (k in cells) cells[k] = values[k]!;
  return cells;
}
