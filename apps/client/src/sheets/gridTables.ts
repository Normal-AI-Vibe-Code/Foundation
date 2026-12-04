/**
 * Every grid's tables, for the side menu's Tables (2026-12-03, Josh: "a table view of the spreadsheets that are
 * in a grid and a section as well, like the notes feature"). The server keeps a row per table card: the grid it
 * is on, its section's path, its name, its size and header row (`GET /api/tables`, only the grids this person
 * can see). Read when Tables is shown, again when grids change or the window comes back, and every 20 s while
 * it is open. Kept on the device so the tree draws at once.
 */

import { useEffect, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { openGrid } from "../lib/grids";
import { setUi } from "../state/ui";

export interface GridTable {
  id: string;
  name: string;
  section: string;
  sectionPath: string;
  cols: number;
  /** rows that hold something, under the header */
  rows: number;
  headers: string;
  formulas: number;
  /** a wire fills it */
  fed: boolean;
  bornAt: number;
}

const KEY = "foundation-grid-tables";
let byGrid: Record<string, GridTable[]> = (() => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, GridTable[]>) : {};
  } catch {
    return {};
  }
})();
const subs = new Set<() => void>();

export async function loadGridTables() {
  try {
    const r = await api<{ grids: Record<string, GridTable[]> }>("/api/tables");
    byGrid = r.grids;
    try {
      localStorage.setItem(KEY, JSON.stringify(byGrid));
    } catch { /* a private window */ }
    subs.forEach((f) => f());
  } catch { /* offline, or a server from before Tables: the device's list stands */ }
}

/** every grid's tables; reading them again while `live` (Tables is open) */
export function useGridTables(live: boolean): Record<string, GridTable[]> {
  useEffect(() => {
    if (!live) return;
    void loadGridTables();
    const again = () => void loadGridTables();
    const t = setInterval(again, 20_000);
    window.addEventListener("foundation:boards", again);
    window.addEventListener("focus", again);
    return () => {
      clearInterval(t);
      window.removeEventListener("foundation:boards", again);
      window.removeEventListener("focus", again);
    };
  }, [live]);
  return useSyncExternalStore(
    (f) => {
      subs.add(f);
      return () => subs.delete(f);
    },
    () => byGrid,
  );
}

/** open a table full size, as a sheet, over its grid */
export function openSheet(board: string, table: string) {
  openGrid(board);
  setUi({ tableOpen: { board, table }, noteOpen: null });
}

/** "4 columns · 12 rows · 3 formulas · fed by a wire" */
export function sayTable(t: Pick<GridTable, "cols" | "rows" | "formulas" | "fed">): string {
  const n = (k: number, one: string) => `${k} ${one}${k === 1 ? "" : "s"}`;
  return [n(t.cols, "column"), n(t.rows, "row"), t.formulas ? n(t.formulas, "formula") : "", t.fed ? "fed by a wire" : ""].filter(Boolean).join(" · ");
}
