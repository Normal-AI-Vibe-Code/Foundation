/**
 * What the full-size sheet does to cells, as pure functions (sheets/SheetView.tsx draws; these decide):
 * ranges, the clipboard's text, a formula moved or filled to another cell, a selection's totals, and what a
 * formula being typed is in the middle of.
 */

import { colToName, parseFormula, serializeAst, FUNCTIONS, type AstNode, type CellValue } from "../engine/formula";

export interface Pos {
  c: number;
  r: number;
}
export interface Range {
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

export const rangeOf = (a: Pos, b: Pos): Range => ({ c0: Math.min(a.c, b.c), r0: Math.min(a.r, b.r), c1: Math.max(a.c, b.c), r1: Math.max(a.r, b.r) });
export const inRange = (g: Range, c: number, r: number) => c >= g.c0 && c <= g.c1 && r >= g.r0 && r <= g.r1;
export const isOne = (g: Range) => g.c0 === g.c1 && g.r0 === g.r1;
export const a1 = (c: number, r: number) => `${colToName(c)}${r + 1}`;
export const rangeA1 = (g: Range) => (isOne(g) ? a1(g.c0, g.r0) : `${a1(g.c0, g.r0)}:${a1(g.c1, g.r1)}`);

// ---------- the clipboard's text: tab-separated, as every spreadsheet reads and writes it ----------

/** rows of cells as tab-separated text; a cell holding a tab, a line break or a quote is quoted */
export function toTsv(rows: string[][]): string {
  return rows.map((row) => row.map((v) => (/[\t\n\r"]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)).join("\t")).join("\n");
}

/** tab-separated text as rows of cells (quoted cells may hold tabs and line breaks); a last empty line is dropped */
export function fromTsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  const s = text.replace(/\r\n?/g, "\n");
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === "\t") {
      row.push(cell);
      cell = "";
    } else if (ch === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

// ---------- a formula moved to another cell ----------

function shiftNode(n: AstNode, dc: number, dr: number): AstNode {
  switch (n.kind) {
    case "ref": {
      if (n.ref.col < 0) return n;
      const col = n.ref.col + dc;
      const row = n.ref.row + dr;
      return { kind: "ref", ref: col < 0 || row < 0 ? { table: n.ref.table, col: -1, row: -1 } : { table: n.ref.table, col, row } };
    }
    case "range": {
      const g = n.range;
      if (g.c0 < 0) return n;
      const off = g.c0 + dc < 0 || g.r0 + dr < 0;
      return { kind: "range", range: off ? { table: g.table, c0: -1, r0: -1, c1: -1, r1: -1 } : { table: g.table, c0: g.c0 + dc, r0: g.r0 + dr, c1: g.c1 + dc, r1: g.r1 + dr } };
    }
    case "unary":
      return { ...n, operand: shiftNode(n.operand, dc, dr) };
    case "binary":
      return { ...n, left: shiftNode(n.left, dc, dr), right: shiftNode(n.right, dc, dr) };
    case "call":
      return { ...n, args: n.args.map((a) => shiftNode(a, dc, dr)) };
    default:
      return n; // numbers, text, and names: a column by its header or a card's field means the same anywhere
  }
}

/**
 * What a cell's text becomes when it is copied or filled `dc` columns and `dr` rows away: a formula's cell and
 * range references move with it (one that would leave the sheet becomes #REF!); names (a column by header, a
 * card's port) and plain values stay as they are. A formula that doesn't parse is copied as typed.
 */
export function shiftRaw(raw: string, dc: number, dr: number): string {
  if (!raw.startsWith("=") || (dc === 0 && dr === 0)) return raw;
  try {
    return "=" + serializeAst(shiftNode(parseFormula(raw.slice(1)), dc, dr));
  } catch {
    return raw;
  }
}

/**
 * Paste rows at a cell: where each lands and what it holds. `from` is where they were copied from in this
 * sheet (so formulas move by the distance), or null for text from elsewhere. One copied cell pasted over a
 * selection fills it.
 */
export function pasteCells(rows: string[][], at: Range, from: Pos | null, limit: { cols: number; rows: number }): Array<{ c: number; r: number; raw: string }> {
  const out: Array<{ c: number; r: number; raw: string }> = [];
  const h = rows.length;
  const w = Math.max(0, ...rows.map((r) => r.length));
  if (!h || !w) return out;
  // one cell over a range fills the range; otherwise the block lands at the range's corner
  const fill = h === 1 && w === 1 && !isOne(at);
  const height = fill ? at.r1 - at.r0 + 1 : h;
  const width = fill ? at.c1 - at.c0 + 1 : w;
  for (let i = 0; i < height; i++)
    for (let j = 0; j < width; j++) {
      const c = at.c0 + j;
      const r = at.r0 + i;
      if (c >= limit.cols || r >= limit.rows) continue;
      const raw = rows[fill ? 0 : i]?.[fill ? 0 : j] ?? "";
      out.push({ c, r, raw: from ? shiftRaw(raw, c - (from.c + (fill ? 0 : j)), r - (from.r + (fill ? 0 : i))) : raw });
    }
  return out;
}

/** fill a selection down from its top row (⌘D), or right from its left column (⌘R) */
export function fillCells(g: Range, dir: "down" | "right", rawAt: (c: number, r: number) => string): Array<{ c: number; r: number; raw: string }> {
  const out: Array<{ c: number; r: number; raw: string }> = [];
  for (let r = g.r0; r <= g.r1; r++)
    for (let c = g.c0; c <= g.c1; c++) {
      if (dir === "down" ? r === g.r0 : c === g.c0) continue;
      const src = dir === "down" ? { c, r: g.r0 } : { c: g.c0, r };
      out.push({ c, r, raw: shiftRaw(rawAt(src.c, src.r), c - src.c, r - src.r) });
    }
  return out;
}

// ---------- a selection's totals ----------

export interface Stats {
  count: number;
  numbers: number;
  sum: number;
  average: number | null;
  min: number | null;
  max: number | null;
}
export function statsOf(values: CellValue[]): Stats {
  const nums = values.filter((v): v is number => typeof v === "number");
  const sum = nums.reduce((a, b) => a + b, 0);
  return {
    count: values.filter((v) => v !== null && v !== "").length,
    numbers: nums.length,
    sum: Number(sum.toPrecision(15)),
    average: nums.length ? Number((sum / nums.length).toPrecision(15)) : null,
    min: nums.length ? Math.min(...nums) : null,
    max: nums.length ? Math.max(...nums) : null,
  };
}

// ---------- a formula being typed ----------

/** an error in a cell, in words */
export const ERROR_WORDS: Record<string, string> = {
  "#REF": "It reads something that isn't there: a table, a column, a card or a cell that's gone or misnamed",
  "#NAME": "It calls a function that doesn't exist",
  "#VALUE": "A value is the wrong kind: text where a number is needed, or a list outside a function",
  "#DIV/0": "It divides by zero, or averages nothing",
  "#NUM": "The number can't be worked out",
  "#N/A": "The lookup found nothing",
  "#CYCLE": "It reads itself, directly or through other cells",
  "#ERR": "The formula isn't complete",
};

export interface Typing {
  /** the function names that begin with what's being typed, when a name is being typed */
  suggest: string[];
  /** the partial name being typed (what a suggestion replaces) */
  partial: string;
  /** the function whose arguments the caret is inside, with how it's called */
  inside: { name: string; args: string; about: string } | null;
  /** a reference would fit here: after =, an operator, an open bracket or a comma */
  wantsRef: boolean;
}

/** what the text before the caret is in the middle of (only for formulas) */
export function typingAt(before: string): Typing {
  const none: Typing = { suggest: [], partial: "", inside: null, wantsRef: false };
  if (!before.startsWith("=")) return none;
  // outside any text in quotes
  let quotes = 0;
  for (const ch of before) if (ch === '"') quotes++;
  if (quotes % 2) return none;
  const m = /(?:^=|[-+*/^&=<>(,\s%])([A-Za-z]{1,14})$/.exec(before);
  const partial = m ? m[1].toUpperCase() : "";
  const suggest = partial ? Object.keys(FUNCTIONS).filter((n) => n.startsWith(partial) && n !== partial).slice(0, 6) : [];
  // the innermost call still open
  let depth = 0;
  let inside: Typing["inside"] = null;
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before[i];
    if (ch === ")") depth++;
    else if (ch === "(") {
      if (depth > 0) depth--;
      else {
        const name = /([A-Za-z_]+)$/.exec(before.slice(0, i))?.[1]?.toUpperCase();
        const f = name ? FUNCTIONS[name] : undefined;
        if (name && f) inside = { name, args: f.args, about: f.about };
        break;
      }
    }
  }
  return { suggest, partial, inside, wantsRef: /(^=|[-+*/^&=<>(,%])\s*$/.test(before) };
}

/** a name as a formula writes it: bare when it can be, in quotes (a table or card) or brackets (a column) otherwise */
export const quoteName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) ? name : `'${name.replace(/'/g, "")}'`);
export const bracketName = (name: string) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && !/^[A-Za-z]+[0-9]+$/.test(name) ? name : `[${name.replace(/[[\]]/g, "")}]`);
