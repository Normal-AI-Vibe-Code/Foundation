/**
 * Spreadsheet formula engine: tokenizer + recursive descent parser (the evaluator is evaluate.ts).
 *
 * Supported:
 *   numbers, strings ("..."), + - * / ^ %, unary minus, parentheses
 *   cell refs        A1, BC23
 *   ranges           A1:B3            (inside function args)
 *   cross-table refs Revenue!A1, 'My Table'!A1:B2
 *   columns by name  [Qty] (this table), Parts!Qty, Parts![Unit cost]: the rows under that header
 *   grid objects     'Meeting notes'!text, BomForm!out, BomForm!out.lines.qty, Apps!cards:
 *                    a note's text, what is on a card's port (and a path into it), a section's counts.
 *                    What a name stands for is the workbook's to say (its resolver); a list
 *                    (a column, an array on a port) is taken whole by a function.
 *   functions        see FUNCTIONS at the foot of this file
 *   comparisons      = <> < > <= >=
 *   string concat    &
 */

export type CellValue = number | string | boolean | null;

export interface CellRef {
  table: string | null; // null = same table
  col: number; // 0-based
  row: number; // 0-based
}

export interface RangeRef {
  table: string | null;
  c0: number;
  r0: number;
  c1: number;
  r1: number;
}

/** a name after `!` that isn't a cell: a column by its header, or a field of a card on the grid (and a path into it) */
export interface NameRef {
  table: string | null; // null = this table (a column by header)
  path: string[];
}

export type AstNode =
  | { kind: "num"; value: number }
  | { kind: "name"; ref: NameRef }
  | { kind: "str"; value: string }
  | { kind: "ref"; ref: CellRef }
  | { kind: "range"; range: RangeRef }
  | { kind: "unary"; op: string; operand: AstNode }
  | { kind: "binary"; op: string; left: AstNode; right: AstNode }
  | { kind: "call"; name: string; args: AstNode[] };

export class FormulaError extends Error {
  code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.code = code;
  }
}

// ---------- column helpers ----------

export function colToName(col: number): string {
  let s = "";
  let n = col;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

export function nameToCol(name: string): number {
  let n = 0;
  for (let i = 0; i < name.length; i++) {
    n = n * 26 + (name.charCodeAt(i) - 64);
  }
  return n - 1;
}

// ---------- tokenizer ----------

type Token =
  | { t: "num"; v: number }
  | { t: "str"; v: string }
  | { t: "ident"; v: string }
  | { t: "quoted"; v: string } // 'Table Name'
  | { t: "op"; v: string }
  | { t: "lparen" }
  | { t: "rparen" }
  | { t: "comma" }
  | { t: "colon" }
  | { t: "bang" }
  | { t: "dot" }
  | { t: "bracket"; v: string }; // [Header name]

function tokenize(src: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === " " || c === "\t") {
      i++;
      continue;
    }
    if (c >= "0" && c <= "9") {
      let j = i;
      while (j < n && /[0-9]/.test(src[j])) j++;
      if (src[j] === "." && /[0-9]/.test(src[j + 1] ?? "")) {
        j++;
        while (j < n && /[0-9]/.test(src[j])) j++;
      } else if (src[j] === "." && !/[A-Za-z_\[]/.test(src[j + 1] ?? "")) j++; // "5." as typed
      if (/[eE]/.test(src[j] ?? "") && /[-+0-9]/.test(src[j + 1] ?? "") && /[0-9]/.test(src.slice(j + 1, j + 3))) {
        j += 2;
        while (j < n && /[0-9]/.test(src[j])) j++;
      }
      const num = parseFloat(src.slice(i, j));
      if (isNaN(num)) throw new FormulaError("#ERR", "bad number");
      tokens.push({ t: "num", v: num });
      i = j;
      continue;
    }
    if (c === '"') {
      let j = i + 1;
      let out = "";
      while (j < n && src[j] !== '"') {
        out += src[j];
        j++;
      }
      if (j >= n) throw new FormulaError("#ERR", "unterminated string");
      tokens.push({ t: "str", v: out });
      i = j + 1;
      continue;
    }
    if (c === "'") {
      let j = i + 1;
      let out = "";
      while (j < n && src[j] !== "'") {
        out += src[j];
        j++;
      }
      if (j >= n) throw new FormulaError("#ERR", "unterminated name");
      tokens.push({ t: "quoted", v: out });
      i = j + 1;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      let j = i;
      while (j < n && /[A-Za-z0-9_]/.test(src[j])) j++;
      tokens.push({ t: "ident", v: src.slice(i, j) });
      i = j;
      continue;
    }
    if (c === "(") {
      tokens.push({ t: "lparen" });
      i++;
      continue;
    }
    if (c === ")") {
      tokens.push({ t: "rparen" });
      i++;
      continue;
    }
    if (c === ",") {
      tokens.push({ t: "comma" });
      i++;
      continue;
    }
    if (c === ":") {
      tokens.push({ t: "colon" });
      i++;
      continue;
    }
    if (c === "!") {
      tokens.push({ t: "bang" });
      i++;
      continue;
    }
    if (c === ".") {
      tokens.push({ t: "dot" });
      i++;
      continue;
    }
    if (c === "[") {
      const j = src.indexOf("]", i + 1);
      if (j < 0) throw new FormulaError("#ERR", "unterminated [name]");
      const v = src.slice(i + 1, j).trim();
      if (!v) throw new FormulaError("#ERR", "empty [name]");
      tokens.push({ t: "bracket", v });
      i = j + 1;
      continue;
    }
    if (c === "#") {
      if (src.slice(i, i + 5).toUpperCase() === "#REF!") {
        tokens.push({ t: "ident", v: "#REF!" });
        i += 5;
        continue;
      }
      throw new FormulaError("#ERR", "unexpected '#'");
    }
    // multi-char comparison ops
    if (c === "<" && src[i + 1] === "=") {
      tokens.push({ t: "op", v: "<=" });
      i += 2;
      continue;
    }
    if (c === ">" && src[i + 1] === "=") {
      tokens.push({ t: "op", v: ">=" });
      i += 2;
      continue;
    }
    if (c === "<" && src[i + 1] === ">") {
      tokens.push({ t: "op", v: "<>" });
      i += 2;
      continue;
    }
    if ("+-*/^%&<>=".includes(c)) {
      tokens.push({ t: "op", v: c });
      i++;
      continue;
    }
    throw new FormulaError("#ERR", `unexpected '${c}'`);
  }
  return tokens;
}

// ---------- parser ----------

const CELL_RE = /^([A-Z]+)([0-9]+)$/;

class Parser {
  private tokens: Token[];
  private pos = 0;

  constructor(tokens: Token[]) {
    this.tokens = tokens;
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos];
  }

  private next(): Token | undefined {
    return this.tokens[this.pos++];
  }

  parse(): AstNode {
    const node = this.comparison();
    if (this.pos < this.tokens.length) throw new FormulaError("#ERR", "trailing tokens");
    return node;
  }

  private comparison(): AstNode {
    let left = this.concat();
    while (true) {
      const tok = this.peek();
      if (tok?.t === "op" && ["=", "<>", "<", ">", "<=", ">="].includes(tok.v)) {
        this.next();
        const right = this.concat();
        left = { kind: "binary", op: tok.v, left, right };
      } else break;
    }
    return left;
  }

  private concat(): AstNode {
    let left = this.additive();
    while (true) {
      const tok = this.peek();
      if (tok?.t === "op" && tok.v === "&") {
        this.next();
        const right = this.additive();
        left = { kind: "binary", op: "&", left, right };
      } else break;
    }
    return left;
  }

  private additive(): AstNode {
    let left = this.multiplicative();
    while (true) {
      const tok = this.peek();
      if (tok?.t === "op" && (tok.v === "+" || tok.v === "-")) {
        this.next();
        const right = this.multiplicative();
        left = { kind: "binary", op: tok.v, left, right };
      } else break;
    }
    return left;
  }

  private multiplicative(): AstNode {
    let left = this.power();
    while (true) {
      const tok = this.peek();
      if (tok?.t === "op" && (tok.v === "*" || tok.v === "/" || tok.v === "%")) {
        this.next();
        const right = this.power();
        left = { kind: "binary", op: tok.v, left, right };
      } else break;
    }
    return left;
  }

  private power(): AstNode {
    const left = this.unary();
    const tok = this.peek();
    if (tok?.t === "op" && tok.v === "^") {
      this.next();
      const right = this.power(); // right-assoc
      return { kind: "binary", op: "^", left, right };
    }
    return left;
  }

  private unary(): AstNode {
    const tok = this.peek();
    if (tok?.t === "op" && (tok.v === "-" || tok.v === "+")) {
      this.next();
      return { kind: "unary", op: tok.v, operand: this.unary() };
    }
    return this.primary();
  }

  private primary(): AstNode {
    const tok = this.next();
    if (!tok) throw new FormulaError("#ERR", "unexpected end");

    if (tok.t === "num") return { kind: "num", value: tok.v };
    if (tok.t === "str") return { kind: "str", value: tok.v };

    if (tok.t === "lparen") {
      const inner = this.comparison();
      const close = this.next();
      if (!close || close.t !== "rparen") throw new FormulaError("#ERR", "missing )");
      return inner;
    }

    // [Header]: a column of this table, by its header
    if (tok.t === "bracket") return { kind: "name", ref: { table: null, path: [tok.v] } };

    if (tok.t === "quoted") {
      // 'Table Name'!A1
      const bang = this.next();
      if (!bang || bang.t !== "bang") throw new FormulaError("#ERR", "expected ! after table name");
      return this.refAfterTable(tok.v);
    }

    if (tok.t === "ident") {
      const upper = tok.v.toUpperCase();
      // a reference broken by a structural edit (deleted row/column)
      if (upper === "#REF!") return { kind: "ref", ref: { table: null, col: -1, row: -1 } };
      const after = this.peek();

      // function call
      if (after?.t === "lparen") {
        this.next();
        const args: AstNode[] = [];
        if (this.peek()?.t !== "rparen") {
          while (true) {
            args.push(this.comparison());
            const sep = this.peek();
            if (sep?.t === "comma") {
              this.next();
              continue;
            }
            break;
          }
        }
        const close = this.next();
        if (!close || close.t !== "rparen") throw new FormulaError("#ERR", "missing )");
        return { kind: "call", name: upper, args };
      }

      // cross-table ref: Ident!A1
      if (after?.t === "bang") {
        this.next();
        return this.refAfterTable(tok.v);
      }

      // booleans
      if (upper === "TRUE") return { kind: "num", value: 1 };
      if (upper === "FALSE") return { kind: "num", value: 0 };
      if (upper === "PI") return { kind: "num", value: Math.PI };

      // plain cell ref / range
      const m = CELL_RE.exec(upper);
      if (m) return this.refOrRange(null, upper);

      throw new FormulaError("#NAME", `unknown name ${tok.v}`);
    }

    throw new FormulaError("#ERR", "unexpected token");
  }

  private refAfterTable(table: string): AstNode {
    const cellTok = this.next();
    if (cellTok?.t === "bracket") return { kind: "name", ref: { table, path: [cellTok.v, ...this.pathTail()] } };
    if (!cellTok || cellTok.t !== "ident") throw new FormulaError("#REF", "expected a cell or a name after !");
    const upper = cellTok.v.toUpperCase();
    // a cell (Parts!B2) unless a path follows it (Card!a1.total is a port named a1)
    if (CELL_RE.test(upper) && this.peek()?.t !== "dot") return this.refOrRange(table, upper);
    return { kind: "name", ref: { table, path: [cellTok.v, ...this.pathTail()] } };
  }

  /** `.field.0.other` after a name */
  private pathTail(): string[] {
    const out: string[] = [];
    while (this.peek()?.t === "dot") {
      this.next();
      const t = this.next();
      if (t?.t === "ident" || t?.t === "bracket") out.push(t.v);
      else if (t?.t === "num" && Number.isInteger(t.v)) out.push(String(t.v));
      else throw new FormulaError("#REF", "expected a name after .");
    }
    return out;
  }

  private refOrRange(table: string | null, first: string): AstNode {
    const m1 = CELL_RE.exec(first)!;
    const c0 = nameToCol(m1[1]);
    const r0 = parseInt(m1[2], 10) - 1;

    if (this.peek()?.t === "colon") {
      this.next();
      const endTok = this.next();
      if (!endTok || endTok.t !== "ident") throw new FormulaError("#REF", "bad range end");
      const m2 = CELL_RE.exec(endTok.v.toUpperCase());
      if (!m2) throw new FormulaError("#REF", "bad range end");
      const c1 = nameToCol(m2[1]);
      const r1 = parseInt(m2[2], 10) - 1;
      return {
        kind: "range",
        range: {
          table,
          c0: Math.min(c0, c1),
          r0: Math.min(r0, r1),
          c1: Math.max(c0, c1),
          r1: Math.max(r0, r1),
        },
      };
    }
    return { kind: "ref", ref: { table, col: c0, row: r0 } };
  }
}

export function parseFormula(src: string): AstNode {
  return new Parser(tokenize(src)).parse();
}

// ---------- serialization (AST → formula text) ----------

const BIN_PREC: Record<string, number> = {
  "=": 1, "<>": 1, "<": 1, ">": 1, "<=": 1, ">=": 1,
  "&": 2,
  "+": 3, "-": 3,
  "*": 4, "/": 4, "%": 4,
  "^": 5,
};

function tablePrefix(table: string | null): string {
  if (table === null) return "";
  return /^[A-Za-z_][A-Za-z0-9_]*$/.test(table) ? `${table}!` : `'${table}'!`;
}

function refText(table: string | null, col: number, row: number): string {
  if (col < 0 || row < 0) return "#REF!";
  return `${tablePrefix(table)}${colToName(col)}${row + 1}`;
}

const PLAIN = /^[A-Za-z_][A-Za-z0-9_]*$/;
function nameText(ref: NameRef): string {
  // a step is bracketed when it has spaces, or (the first) would read as a cell; a list index stays bare
  const step = (p: string, i: number) => (i > 0 && /^\d+$/.test(p) ? p : PLAIN.test(p) && !(i === 0 && CELL_RE.test(p.toUpperCase())) ? p : `[${p}]`);
  if (ref.table === null) return [`[${ref.path[0]}]`, ...ref.path.slice(1).map((p, i) => step(p, i + 1))].join(".");
  return tablePrefix(ref.table) + ref.path.map(step).join(".");
}

/** Regenerate formula source from an AST (used after structural edits). */
export function serializeAst(node: AstNode, parentPrec = 0): string {
  switch (node.kind) {
    case "num":
      return String(node.value);
    case "str":
      return `"${node.value}"`;
    case "name":
      return nameText(node.ref);
    case "ref":
      return refText(node.ref.table, node.ref.col, node.ref.row);
    case "range": {
      const { table, c0, r0, c1, r1 } = node.range;
      if (c0 < 0 || r0 < 0 || c1 < 0 || r1 < 0) return "#REF!";
      return `${tablePrefix(table)}${colToName(c0)}${r0 + 1}:${colToName(c1)}${r1 + 1}`;
    }
    case "unary": {
      const s = `${node.op === "-" ? "-" : "+"}${serializeAst(node.operand, 6)}`;
      return parentPrec > 5 ? `(${s})` : s;
    }
    case "binary": {
      const p = BIN_PREC[node.op] ?? 1;
      const rightAssoc = node.op === "^";
      const s =
        serializeAst(node.left, rightAssoc ? p + 1 : p) +
        node.op +
        serializeAst(node.right, rightAssoc ? p : p + 1);
      return p < parentPrec ? `(${s})` : s;
    }
    case "call":
      return `${node.name}(${node.args.map((a) => serializeAst(a, 0)).join(", ")})`;
  }
}

// ---------- dependency extraction ----------

export function collectRefs(node: AstNode, out: { refs: CellRef[]; ranges: RangeRef[]; names?: NameRef[] }) {
  switch (node.kind) {
    case "name":
      out.names?.push(node.ref);
      break;
    case "ref":
      out.refs.push(node.ref);
      break;
    case "range":
      out.ranges.push(node.range);
      break;
    case "unary":
      collectRefs(node.operand, out);
      break;
    case "binary":
      collectRefs(node.left, out);
      collectRefs(node.right, out);
      break;
    case "call":
      for (const a of node.args) collectRefs(a, out);
      break;
  }
}

// ---------- evaluator ----------

export { evaluate, FUNCTIONS, type EvalContext, type NameValue } from "./evaluate.ts";
