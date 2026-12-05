/**
 * Every grid's tables, for the side menu's Tables (2026-12-03, Josh: "a table view of the spreadsheets that are
 * in a grid and a section as well, like the notes feature"). A row per table card: the grid it is on, its section
 * (and that section's path), its name, its size, its header row and how many of its cells are formulas. Kept as
 * a board changes (boards.ts indexes it beside the notes); a board not opened since this index began is read
 * once, at boot, from its stored updates.
 *
 * Read only through `tablesByGrid`, which answers to a person only for the grids they can see. Nothing here
 * writes a board, and no cell's contents beyond the header row are kept here.
 */

import * as Y from "yjs";
import { boardMaps, tableCellsOf, type SectionDoc } from "@foundation/protocol";
import { all, db, run } from "./db.ts";

db.exec(`create table if not exists table_index (
  board_id text not null, table_id text not null, name text not null, section_id text not null,
  section_path text not null, cols integer not null, rows integer not null, headers text not null,
  formulas integer not null, fed integer not null, born_at integer not null,
  primary key (board_id, table_id)
)`);
db.exec("create table if not exists table_index_boards (board_id text primary key, at integer not null)");

/** a section's names from the grid down ("Motors › Rim drive") */
function pathOf(sections: Map<string, SectionDoc>, id: string): string {
  const names: string[] = [];
  for (let s = sections.get(id), n = 0; s && n < 16; s = s.parent ? sections.get(s.parent) : undefined, n++) names.unshift(s.name);
  return names.join(" › ");
}

/** a header cell as a word or two: a picture or file cell by its name, never its address */
const headerWord = (raw: string) => (/^(img|file)::/.test(raw) ? (raw.split("::")[1] ?? "") : raw.startsWith("=") ? "" : raw).replace(/\s+/g, " ").trim().slice(0, 40);

/** the tables on one board, written over what was kept for it */
export function indexTables(boardId: string, doc: Y.Doc) {
  const m = boardMaps(doc);
  const sections = new Map([...m.sections.entries()]);
  const fed = new Set([...m.links.values()].map((l) => l.to.panel));
  const own = !(db as unknown as { isTransaction?: boolean }).isTransaction;
  if (own) db.exec("begin");
  try {
    run("delete from table_index where board_id = ?", boardId);
    for (const o of m.objects.values()) {
      if (o.kind !== "table" || !m.sections.has(o.sectionId)) continue;
      const cells = tableCellsOf(doc, o.id);
      const headers: string[] = [];
      let filled = 0;
      let formulas = 0;
      for (const [key, raw] of Object.entries(cells)) {
        if (!raw) continue;
        const [c, r] = key.split(",").map(Number);
        if (r === 0 && c < 12) headers[c] = headerWord(raw);
        if (r > 0) filled = Math.max(filled, r);
        if (raw.startsWith("=")) formulas++;
      }
      run(
        "insert into table_index (board_id, table_id, name, section_id, section_path, cols, rows, headers, formulas, fed, born_at) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        boardId, o.id, o.name ?? "", o.sectionId, pathOf(sections, o.sectionId), o.cols, filled, [...headers].map((h) => h ?? "").filter(Boolean).join(" · ").slice(0, 160), formulas, fed.has(o.id) ? 1 : 0, o.bornAt ?? 0,
      );
    }
    run("insert or replace into table_index_boards (board_id, at) values (?, ?)", boardId, Date.now());
    if (own) db.exec("commit");
  } catch (e) {
    if (own) db.exec("rollback");
    throw e;
  }
}

/** boards that have never been indexed: read each from its stored updates (a throwaway doc), once */
export function backfillTableIndex(isOpen: (id: string) => boolean) {
  const missing = all<{ id: string }>("select id from boards where id not in (select board_id from table_index_boards)");
  for (const { id } of missing) {
    if (isOpen(id)) continue; // an open board is indexed by its own updates
    const doc = new Y.Doc();
    try {
      for (const r of all<{ update_blob: Uint8Array }>("select update_blob from board_updates where board_id = ? order by seq", id)) Y.applyUpdate(doc, r.update_blob, "load");
      indexTables(id, doc);
    } catch (e) {
      console.warn(`tables index: ${id} not read (${(e as Error).message})`);
    } finally {
      doc.destroy();
    }
  }
}

export interface IndexedTable {
  id: string;
  name: string;
  section: string;
  sectionPath: string;
  cols: number;
  /** rows that hold something, under the header */
  rows: number;
  /** its header row, in a line */
  headers: string;
  /** how many of its cells are formulas */
  formulas: number;
  /** a wire fills it */
  fed: boolean;
  bornAt: number;
}

/** every grid's tables, grid by grid (only `grids`: the ones this person can see, and that are grids) */
export function tablesByGrid(grids: string[]): Record<string, IndexedTable[]> {
  if (!grids.length) return {};
  const want = new Set(grids);
  const out: Record<string, IndexedTable[]> = {};
  for (const r of all<{ board_id: string; table_id: string; name: string; section_id: string; section_path: string; cols: number; rows: number; headers: string; formulas: number; fed: number; born_at: number }>(
    "select board_id, table_id, name, section_id, section_path, cols, rows, headers, formulas, fed, born_at from table_index order by section_path, born_at",
  )) {
    if (!want.has(r.board_id)) continue;
    (out[r.board_id] ??= []).push({ id: r.table_id, name: r.name, section: r.section_id, sectionPath: r.section_path, cols: r.cols, rows: r.rows, headers: r.headers, formulas: r.formulas, fed: !!r.fed, bornAt: r.born_at });
  }
  return out;
}
