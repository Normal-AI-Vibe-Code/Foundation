/**
 * The formula evaluator and its functions (the parser is formula.ts).
 *
 * A formula reads cells and ranges, and names: a column by its header, or a
 * field of a card on the grid. What a name stands for is the context's to say;
 * a list (a column's rows, an array on a port) is taken whole by a function.
 */

import { FormulaError, type AstNode, type CellRef, type CellValue, type NameRef, type RangeRef } from "./formula.ts";

/** what a name gives: one value, or a list (a column's rows, an array on a port) */
export type NameValue = CellValue | CellValue[];

export interface EvalContext {
  /** resolve a single cell's computed value */
  getCell(ref: CellRef): CellValue;
  /** resolve every value in a range (row-major) */
  getRange(range: RangeRef): CellValue[];
  /** resolve a name: a column by header, or a field of a card on the grid */
  getName?(ref: NameRef): NameValue;
  /** the clock, so TODAY and NOW can be tested */
  now?(): Date;
}

function toNum(v: CellValue): number {
  if (v === null || v === "") return 0;
  if (typeof v === "number") return v;
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === "TRUE") return 1;
  if (v === "FALSE") return 0;
  const n = Number(v.replace(/,/g, ""));
  if (v.trim() === "" || isNaN(n)) throw new FormulaError("#VALUE", `'${v}' is not a number`);
  return n;
}

function toStr(v: CellValue): string {
  if (v === null) return "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  return String(v);
}

function truthy(v: CellValue): boolean {
  if (typeof v === "boolean") return v;
  if (v === "TRUE") return true;
  if (v === "FALSE" || v === "" || v === null) return false;
  return toNum(v) !== 0;
}

function numeric(v: CellValue): number | null {
  if (v === null || v === "" || typeof v === "boolean") return null;
  if (typeof v === "number") return v;
  const n = Number(v.replace(/,/g, ""));
  return v.trim() !== "" && !isNaN(n) ? n : null;
}

function flattenNumeric(vals: CellValue[]): number[] {
  const out: number[] = [];
  for (const v of vals) {
    const n = numeric(v);
    if (n !== null) out.push(n);
  }
  return out;
}

const blank = (v: CellValue) => v === null || v === "";

/** two values as a spreadsheet compares them: numbers as numbers, text without regard to case */
function compare(l: CellValue, r: CellValue): number {
  const ln = numeric(l);
  const rn = numeric(r);
  if (ln !== null && rn !== null) return ln - rn;
  if (typeof l === "string" || typeof r === "string") return toStr(l).localeCompare(toStr(r), undefined, { sensitivity: "accent" });
  return toNum(l) - toNum(r);
}

function nameValue(ref: NameRef, ctx: EvalContext): NameValue {
  if (!ctx.getName) throw new FormulaError("#NAME", `unknown name ${ref.path[0]}`);
  return ctx.getName(ref);
}

export function evaluate(node: AstNode, ctx: EvalContext): CellValue {
  switch (node.kind) {
    case "num":
      return node.value;
    case "str":
      return node.value;
    case "ref":
      return ctx.getCell(node.ref);
    case "name": {
      const v = nameValue(node.ref, ctx);
      if (!Array.isArray(v)) return v;
      if (v.length === 1) return v[0];
      throw new FormulaError("#VALUE", "a list outside a function: wrap it in SUM, COUNT, JOIN");
    }
    case "range":
      throw new FormulaError("#VALUE", "range outside function");
    case "unary": {
      const v = toNum(evaluate(node.operand, ctx));
      return node.op === "-" ? -v : v;
    }
    case "binary": {
      const { op } = node;
      if (op === "&") return toStr(evaluate(node.left, ctx)) + toStr(evaluate(node.right, ctx));
      if (["=", "<>", "<", ">", "<=", ">="].includes(op)) {
        const cmp = compare(evaluate(node.left, ctx), evaluate(node.right, ctx));
        switch (op) {
          case "=":
            return cmp === 0;
          case "<>":
            return cmp !== 0;
          case "<":
            return cmp < 0;
          case ">":
            return cmp > 0;
          case "<=":
            return cmp <= 0;
          default:
            return cmp >= 0;
        }
      }
      const l = toNum(evaluate(node.left, ctx));
      const r = toNum(evaluate(node.right, ctx));
      switch (op) {
        case "+":
          return l + r;
        case "-":
          return l - r;
        case "*":
          return l * r;
        case "/":
          if (r === 0) throw new FormulaError("#DIV/0");
          return l / r;
        case "%":
          if (r === 0) throw new FormulaError("#DIV/0");
          return l % r;
        case "^":
          return Math.pow(l, r);
      }
      throw new FormulaError("#ERR", `bad op ${op}`);
    }
    case "call":
      return callFunction(node.name, node.args, ctx);
  }
}

/** one argument as a list: a range's cells, a name's list, or the one value */
function listOf(a: AstNode | undefined, ctx: EvalContext): CellValue[] {
  if (!a) throw new FormulaError("#ERR", "missing argument");
  if (a.kind === "range") return ctx.getRange(a.range);
  if (a.kind === "name") {
    const v = nameValue(a.ref, ctx);
    return Array.isArray(v) ? v : [v];
  }
  return [evaluate(a, ctx)];
}

/** an argument as rows of cells (a range keeps its shape; a list is one column) */
function gridOf(a: AstNode | undefined, ctx: EvalContext): CellValue[][] {
  const flat = listOf(a, ctx);
  if (a?.kind !== "range") return flat.map((v) => [v]);
  const w = a.range.c1 - a.range.c0 + 1;
  const rows: CellValue[][] = [];
  for (let i = 0; i < flat.length; i += w) rows.push(flat.slice(i, i + w));
  return rows;
}

function argValues(args: AstNode[], ctx: EvalContext): CellValue[] {
  const out: CellValue[] = [];
  for (const a of args) out.push(...listOf(a, ctx));
  return out;
}

/** a criterion as COUNTIF takes it: ">5", "<>done", "=x", a value to equal, or text with * and ? */
function criterion(c: CellValue): (v: CellValue) => boolean {
  if (typeof c === "string") {
    const m = /^(<=|>=|<>|<|>|=)(.*)$/.exec(c);
    if (m) {
      const rhsRaw = m[2];
      const n = numeric(rhsRaw);
      const rhs: CellValue = n !== null ? n : rhsRaw;
      return (v) => {
        if (m[1] === "=" || m[1] === "<>") {
          const same = blank(v) ? rhsRaw === "" : compare(v, rhs) === 0;
          return m[1] === "=" ? same : !same;
        }
        if (blank(v) || (typeof rhs === "number") !== (numeric(v) !== null)) return false;
        const cmp = compare(v, rhs);
        return m[1] === "<" ? cmp < 0 : m[1] === ">" ? cmp > 0 : m[1] === "<=" ? cmp <= 0 : cmp >= 0;
      };
    }
    if (/[*?]/.test(c)) {
      const re = new RegExp("^" + c.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".") + "$", "i");
      return (v) => re.test(toStr(v));
    }
  }
  return (v) => !blank(v) && compare(v, c) === 0;
}

const DAY_MS = 86_400_000;
/** a date as a cell holds it: ISO text (2026-12-03), or anything Date reads */
function toDate(v: CellValue): Date {
  const s = toStr(v).trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = iso ? new Date(Date.UTC(+iso[1], +iso[2] - 1, +iso[3])) : new Date(s);
  if (!s || isNaN(d.getTime())) throw new FormulaError("#VALUE", `'${s}' is not a date`);
  return d;
}
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

type Fn = (args: AstNode[], ctx: EvalContext) => CellValue;
const one = (args: AstNode[], ctx: EvalContext, i = 0): CellValue => {
  if (!args[i]) throw new FormulaError("#ERR", "missing argument");
  return evaluate(args[i], ctx);
};
const num = (args: AstNode[], ctx: EvalContext, i = 0) => toNum(one(args, ctx, i));
const str = (args: AstNode[], ctx: EvalContext, i = 0) => toStr(one(args, ctx, i));
const nums = (args: AstNode[], ctx: EvalContext) => flattenNumeric(argValues(args, ctx));
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const math =
  (f: (x: number) => number): Fn =>
  (a, c) => {
    const v = f(num(a, c));
    if (!isFinite(v)) throw new FormulaError("#NUM");
    return v;
  };
const digits = (a: AstNode[], c: EvalContext) => Math.pow(10, a.length > 1 ? num(a, c, 1) : 0);

function variance(xs: number[]): number {
  if (xs.length < 2) throw new FormulaError("#DIV/0");
  const m = sum(xs) / xs.length;
  return sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1);
}

/** the numbers kept where the criterion holds on the list beside them */
function pick(args: AstNode[], ctx: EvalContext): number[] {
  if (args.length < 2) throw new FormulaError("#ERR", "(range, criterion, [values])");
  const over = listOf(args[0], ctx);
  const test = criterion(evaluate(args[1], ctx));
  const vals = args[2] ? listOf(args[2], ctx) : over;
  const out: number[] = [];
  over.forEach((v, i) => {
    const n = test(v) ? numeric(vals[i] ?? null) : null;
    if (n !== null) out.push(n);
  });
  return out;
}

const mean = (xs: number[]) => {
  if (!xs.length) throw new FormulaError("#DIV/0");
  return sum(xs) / xs.length;
};

/** every function a formula can call, by name (the sheet's function list reads this too) */
export const FUNCTIONS: Record<string, { fn: Fn; args: string; about: string }> = {
  SUM: { fn: (a, c) => sum(nums(a, c)), args: "values…", about: "Adds numbers" },
  AVERAGE: { fn: (a, c) => mean(nums(a, c)), args: "values…", about: "The mean of the numbers" },
  MIN: { fn: (a, c) => Math.min(...nums(a, c), Infinity) % Infinity || 0, args: "values…", about: "The smallest number" },
  MAX: { fn: (a, c) => Math.max(...nums(a, c), -Infinity) % Infinity || 0, args: "values…", about: "The largest number" },
  COUNT: { fn: (a, c) => nums(a, c).length, args: "values…", about: "How many are numbers" },
  COUNTA: { fn: (a, c) => argValues(a, c).filter((v) => !blank(v)).length, args: "values…", about: "How many aren't empty" },
  COUNTBLANK: { fn: (a, c) => argValues(a, c).filter(blank).length, args: "values…", about: "How many are empty" },
  COUNTUNIQUE: {
    fn: (a, c) => new Set(argValues(a, c).filter((v) => !blank(v)).map((v) => toStr(v).toLowerCase())).size,
    args: "values…",
    about: "How many different values",
  },
  PRODUCT: { fn: (a, c) => nums(a, c).reduce((x, y) => x * y, 1), args: "values…", about: "Multiplies numbers" },
  MEDIAN: {
    fn: (a, c) => {
      const xs = nums(a, c).sort((x, y) => x - y);
      if (!xs.length) throw new FormulaError("#NUM");
      const m = xs.length >> 1;
      return xs.length % 2 ? xs[m] : (xs[m - 1] + xs[m]) / 2;
    },
    args: "values…",
    about: "The middle number",
  },
  VAR: { fn: (a, c) => variance(nums(a, c)), args: "values…", about: "Sample variance" },
  STDEV: { fn: (a, c) => Math.sqrt(variance(nums(a, c))), args: "values…", about: "Sample standard deviation" },
  SUMPRODUCT: {
    fn: (a, c) => {
      const lists = a.map((x) => listOf(x, c));
      const n = Math.max(0, ...lists.map((l) => l.length));
      if (lists.some((l) => l.length !== n)) throw new FormulaError("#VALUE", "lists of different lengths");
      let total = 0;
      for (let i = 0; i < n; i++) total += lists.reduce((p, l) => p * (numeric(l[i]) ?? 0), 1);
      return total;
    },
    args: "list, list…",
    about: "Multiplies lists row by row and adds the results",
  },
  COUNTIF: {
    fn: (a, c) => {
      if (a.length !== 2) throw new FormulaError("#ERR", "COUNTIF(range, criterion)");
      return listOf(a[0], c).filter(criterion(evaluate(a[1], c))).length;
    },
    args: 'range, ">5"',
    about: "How many match",
  },
  SUMIF: { fn: (a, c) => sum(pick(a, c)), args: "range, criterion, [values]", about: "Adds the values whose row matches" },
  AVERAGEIF: { fn: (a, c) => mean(pick(a, c)), args: "range, criterion, [values]", about: "The mean of the values whose row matches" },

  IF: {
    fn: (a, c) => {
      if (a.length < 2 || a.length > 3) throw new FormulaError("#ERR", "IF(cond, then, else)");
      if (truthy(evaluate(a[0], c))) return evaluate(a[1], c);
      return a.length === 3 ? evaluate(a[2], c) : 0;
    },
    args: "condition, then, [else]",
    about: "One value or another",
  },
  IFS: {
    fn: (a, c) => {
      for (let i = 0; i + 1 < a.length; i += 2) if (truthy(evaluate(a[i], c))) return evaluate(a[i + 1], c);
      throw new FormulaError("#N/A");
    },
    args: "condition, value, …",
    about: "The value of the first condition that holds",
  },
  IFERROR: {
    fn: (a, c) => {
      try {
        return one(a, c);
      } catch (e) {
        if (e instanceof FormulaError) return a[1] ? evaluate(a[1], c) : "";
        throw e;
      }
    },
    args: "value, [instead]",
    about: "The value, or something else if it's an error",
  },
  AND: { fn: (a, c) => argValues(a, c).every(truthy), args: "conditions…", about: "True when all are" },
  OR: { fn: (a, c) => argValues(a, c).some(truthy), args: "conditions…", about: "True when any is" },
  NOT: { fn: (a, c) => !truthy(one(a, c)), args: "condition", about: "The opposite" },
  ISBLANK: { fn: (a, c) => blank(one(a, c)), args: "value", about: "True when empty" },
  ISNUMBER: { fn: (a, c) => typeof one(a, c) === "number", args: "value", about: "True for a number" },
  ISTEXT: {
    fn: (a, c) => {
      const v = one(a, c);
      return typeof v === "string" && v !== "";
    },
    args: "value",
    about: "True for text",
  },

  ROUND: { fn: (a, c) => Math.round(num(a, c) * digits(a, c)) / digits(a, c), args: "number, [digits]", about: "Rounds to so many decimals" },
  ROUNDUP: {
    fn: (a, c) => {
      const x = num(a, c) * digits(a, c);
      return (x < 0 ? Math.floor(x) : Math.ceil(x)) / digits(a, c);
    },
    args: "number, [digits]",
    about: "Rounds away from zero",
  },
  ROUNDDOWN: { fn: (a, c) => Math.trunc(num(a, c) * digits(a, c)) / digits(a, c), args: "number, [digits]", about: "Rounds towards zero" },
  ABS: { fn: math(Math.abs), args: "number", about: "Without its sign" },
  SIGN: { fn: math(Math.sign), args: "number", about: "-1, 0 or 1" },
  INT: { fn: math(Math.floor), args: "number", about: "Down to a whole number" },
  FLOOR: { fn: math(Math.floor), args: "number", about: "Down to a whole number" },
  CEILING: { fn: math(Math.ceil), args: "number", about: "Up to a whole number" },
  SQRT: {
    fn: (a, c) => {
      const v = num(a, c);
      if (v < 0) throw new FormulaError("#NUM");
      return Math.sqrt(v);
    },
    args: "number",
    about: "Square root",
  },
  POWER: { fn: (a, c) => Math.pow(num(a, c), num(a, c, 1)), args: "number, power", about: "Raised to a power" },
  MOD: {
    fn: (a, c) => {
      const d = num(a, c, 1);
      if (d === 0) throw new FormulaError("#DIV/0");
      const x = num(a, c);
      return x - d * Math.floor(x / d);
    },
    args: "number, divisor",
    about: "What's left after dividing",
  },
  EXP: { fn: math(Math.exp), args: "number", about: "e raised to it" },
  LN: { fn: math(Math.log), args: "number", about: "Natural logarithm" },
  LOG: {
    fn: (a, c) => {
      const base = a.length > 1 ? num(a, c, 1) : 10;
      return math((x) => Math.log(x) / Math.log(base))(a, c);
    },
    args: "number, [base]",
    about: "Logarithm, base 10 unless said",
  },
  PI: { fn: () => Math.PI, args: "", about: "π" },

  CONCAT: { fn: (a, c) => argValues(a, c).map(toStr).join(""), args: "values…", about: "Joins text" },
  JOIN: {
    fn: (a, c) =>
      argValues(a.slice(1), c)
        .filter((v) => !blank(v))
        .map(toStr)
        .join(str(a, c)),
    args: "separator, values…",
    about: "Joins what isn't empty with a separator",
  },
  LEN: { fn: (a, c) => str(a, c).length, args: "text", about: "How many characters" },
  LEFT: { fn: (a, c) => str(a, c).slice(0, a.length > 1 ? Math.max(0, num(a, c, 1)) : 1), args: "text, [count]", about: "Its first characters" },
  RIGHT: {
    fn: (a, c) => {
      const n = a.length > 1 ? Math.max(0, num(a, c, 1)) : 1;
      return n ? str(a, c).slice(-n) : "";
    },
    args: "text, [count]",
    about: "Its last characters",
  },
  MID: {
    fn: (a, c) => {
      const from = Math.max(0, num(a, c, 1) - 1);
      return str(a, c).slice(from, from + Math.max(0, num(a, c, 2)));
    },
    args: "text, start, count",
    about: "Characters from its middle",
  },
  UPPER: { fn: (a, c) => str(a, c).toUpperCase(), args: "text", about: "In capitals" },
  LOWER: { fn: (a, c) => str(a, c).toLowerCase(), args: "text", about: "In small letters" },
  TRIM: { fn: (a, c) => str(a, c).trim().replace(/\s+/g, " "), args: "text", about: "Without spare spaces" },
  SUBSTITUTE: { fn: (a, c) => str(a, c).split(str(a, c, 1)).join(str(a, c, 2)), args: "text, find, replace", about: "Swaps one piece of text for another" },
  FIND: {
    fn: (a, c) => {
      const i = str(a, c, 1).toLowerCase().indexOf(str(a, c).toLowerCase());
      if (i < 0) throw new FormulaError("#VALUE", "not found");
      return i + 1;
    },
    args: "find, text",
    about: "Where one text starts in another",
  },
  VALUE: { fn: (a, c) => toNum(one(a, c)), args: "text", about: "Text as a number" },
  TEXT: {
    fn: (a, c) => {
      const v = one(a, c);
      const d = a.length > 1 ? num(a, c, 1) : null;
      return d === null || typeof v !== "number" ? toStr(v) : v.toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
    },
    args: "value, [decimals]",
    about: "A number as text, with thousands and so many decimals",
  },

  TODAY: { fn: (_a, c) => isoDay(c.now?.() ?? new Date()), args: "", about: "Today's date" },
  NOW: { fn: (_a, c) => (c.now?.() ?? new Date()).toISOString().slice(0, 16).replace("T", " "), args: "", about: "The date and time now (UTC)" },
  DATE: { fn: (a, c) => isoDay(new Date(Date.UTC(num(a, c), num(a, c, 1) - 1, num(a, c, 2)))), args: "year, month, day", about: "A date" },
  YEAR: { fn: (a, c) => toDate(one(a, c)).getUTCFullYear(), args: "date", about: "Its year" },
  MONTH: { fn: (a, c) => toDate(one(a, c)).getUTCMonth() + 1, args: "date", about: "Its month" },
  DAY: { fn: (a, c) => toDate(one(a, c)).getUTCDate(), args: "date", about: "Its day of the month" },
  DAYS: {
    fn: (a, c) => Math.round((toDate(one(a, c)).getTime() - toDate(one(a, c, 1)).getTime()) / DAY_MS),
    args: "end, start",
    about: "Days from one date to another",
  },
  EDATE: {
    fn: (a, c) => {
      const d = toDate(one(a, c));
      d.setUTCMonth(d.getUTCMonth() + num(a, c, 1));
      return isoDay(d);
    },
    args: "date, months",
    about: "A date so many months on",
  },

  MATCH: {
    fn: (a, c) => {
      const key = one(a, c);
      const i = listOf(a[1], c).findIndex((v) => !blank(v) && compare(v, key) === 0);
      if (i < 0) throw new FormulaError("#N/A");
      return i + 1;
    },
    args: "value, range",
    about: "Where a value sits in a list",
  },
  INDEX: {
    fn: (a, c) => {
      const grid = gridOf(a[0], c);
      const r = num(a, c, 1);
      const col = a.length > 2 ? num(a, c, 2) : 1;
      // one row: the index runs along it
      const v = grid.length === 1 && a.length === 2 ? grid[0][r - 1] : grid[r - 1]?.[col - 1];
      if (v === undefined) throw new FormulaError("#REF");
      return v;
    },
    args: "range, row, [column]",
    about: "The value at a place in a range",
  },
  VLOOKUP: {
    fn: (a, c) => {
      if (a.length < 3) throw new FormulaError("#ERR", "VLOOKUP(value, range, column)");
      const key = one(a, c);
      const col = num(a, c, 2);
      const row = gridOf(a[1], c).find((r) => !blank(r[0]) && compare(r[0], key) === 0);
      if (!row) throw new FormulaError("#N/A");
      if (col < 1 || col > row.length) throw new FormulaError("#REF");
      return row[col - 1];
    },
    args: "value, range, column",
    about: "Finds a row by its first cell and gives another cell of it",
  },
  XLOOKUP: {
    fn: (a, c) => {
      if (a.length < 3) throw new FormulaError("#ERR", "XLOOKUP(value, look in, give from, [if none])");
      const key = one(a, c);
      const i = listOf(a[1], c).findIndex((v) => !blank(v) && compare(v, key) === 0);
      if (i < 0) {
        if (a[3]) return evaluate(a[3], c);
        throw new FormulaError("#N/A");
      }
      return listOf(a[2], c)[i] ?? null;
    },
    args: "value, look in, give from, [if none]",
    about: "Finds a value in one list and gives the one beside it in another",
  },
};

const ALIASES: Record<string, string> = { AVG: "AVERAGE", CEIL: "CEILING", POW: "POWER", TEXTJOIN: "JOIN", CONCATENATE: "CONCAT" };

function callFunction(name: string, args: AstNode[], ctx: EvalContext): CellValue {
  const f = FUNCTIONS[ALIASES[name] ?? name];
  if (!f) throw new FormulaError("#NAME", `unknown function ${name}`);
  const v = f.fn(args, ctx);
  if (typeof v === "number" && isNaN(v)) throw new FormulaError("#NUM");
  return v;
}
