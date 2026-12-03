/**
 * What a card could give (2026-11-30, Josh: "the ability to clearly see its data outputs and inputs … and all the
 * inputs and outputs or potential outputs", and "pull out the parts list information into a CSV like data-table").
 *
 * A wire carries what is on a port now (flows.ts). An outlet is a list a card *could* put on a port and doesn't
 * yet: one of the lists a connector's system answers (BomForm's cert programs, its undocumented critical parts,
 * its costs), or a table on the live page of an app shown by the built-in browser (PartForm's registered parts).
 * Pulling one makes a port for it on the card (`Port.outlet` names it), a table, and the wire between them; from
 * then on it is an ordinary flow, with the table's lens, and taking the wire off stops it.
 *
 * Pure, so the server, the client and the tests read lists and write CSV the same way.
 */

import type { FlowRecord } from "./flows.ts";

export interface Outlet {
  /** stable on its card: a connector list's key path ("certProjects", "critical.undocumented"), or "page:<columns' key>" */
  id: string;
  /** what a person calls it: "Cert projects", "Registered parts" */
  name: string;
  /** where the rows come from, in words: "BomForm", "the page Airform BOM · Registered parts" */
  from: string;
  columns: string[];
  /** how many rows it has now */
  rows: number;
  /** the first few, to look at before pulling */
  sample: FlowRecord[];
  /** the port already made for it on the card, when it has been pulled */
  port?: string;
}

/** how many sample rows an outlet shows */
export const OUTLET_SAMPLE = 5;
/** the most rows an outlet carries (a page with more says so in its summary) */
export const OUTLET_MAX_ROWS = 2000;

const isRecord = (v: unknown): v is FlowRecord => typeof v === "object" && v !== null && !Array.isArray(v);
const isRecordList = (v: unknown): v is FlowRecord[] => Array.isArray(v) && v.length > 0 && v.every(isRecord);

/** "certProjects" → "Cert projects"; "critical.undocumented" → "Critical · undocumented"; "part_number" → "Part number" */
export function outletWords(key: string): string {
  const words = (s: string) =>
    s
      .replace(/[_-]+/g, " ")
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .trim()
      .toLowerCase();
  const parts = key.split(".").map(words).filter(Boolean);
  if (!parts.length) return "List";
  const s = parts.join(" · ");
  return s[0].toUpperCase() + s.slice(1);
}

/** a record with only what a cell can hold: nested objects and lists are left out */
export function flatRecord(r: FlowRecord): FlowRecord {
  return Object.fromEntries(Object.entries(r).filter(([, v]) => v === null || typeof v !== "object"));
}

/** the columns of a list of records, in first-seen order */
export function columnsOf(recs: FlowRecord[]): string[] {
  return [...new Set(recs.flatMap((r) => Object.keys(r)))];
}

/**
 * Every list of records in what a system answered: the top-level ones, and those one level down
 * (`critical.undocumented`). In the order the system gave them, so the first is its main list.
 */
export function recordLists(detail: unknown): Array<{ id: string; rows: FlowRecord[] }> {
  const out: Array<{ id: string; rows: FlowRecord[] }> = [];
  if (!isRecord(detail)) return out;
  for (const [k, v] of Object.entries(detail)) {
    if (isRecordList(v)) out.push({ id: k, rows: v.map(flatRecord) });
    else if (isRecord(v)) for (const [k2, v2] of Object.entries(v)) if (isRecordList(v2)) out.push({ id: `${k}.${k2}`, rows: v2.map(flatRecord) });
  }
  return out;
}

/** one list of what a system answered, by its outlet id (undefined: it isn't there now) */
export function recordList(detail: unknown, id: string): FlowRecord[] | undefined {
  return recordLists(detail).find((l) => l.id === id)?.rows;
}

/** a list as an outlet */
export function outletOf(id: string, name: string, from: string, rows: FlowRecord[]): Outlet {
  return { id, name, from, columns: columnsOf(rows), rows: rows.length, sample: rows.slice(0, OUTLET_SAMPLE) };
}

/** the id of a table read off a page: by its columns, so the same table is the same outlet on the next read */
export function pageOutletId(columns: string[]): string {
  const key = columns
    .map((c) => c.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""))
    .filter(Boolean)
    .join("_")
    .slice(0, 80);
  return `page:${key || "table"}`;
}

/**
 * Records as CSV (RFC 4180): a header row, CRLF between rows, a field quoted when it holds a comma, a quote or
 * a line break. A value that would start a formula in a spreadsheet (= + - @) is led by a quote mark, since
 * these rows come from other systems and pages.
 */
export function toCsv(recs: FlowRecord[], columns: string[] = columnsOf(recs)): string {
  const cell = (v: unknown) => {
    let s = v === null || v === undefined ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s) && typeof v !== "number") s = `'${s}`;
    return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  return [columns.map(cell).join(","), ...recs.map((r) => columns.map((c) => cell(r[c])).join(","))].join("\r\n") + "\r\n";
}
