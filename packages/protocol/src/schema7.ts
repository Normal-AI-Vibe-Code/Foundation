/**
 * Schema 7: the format flowform-server's one-time room migration writes (monorepo #485). It is
 * schema 6 plus optional fields, two new roots (`arrows`, `legacy`) and formatting marks on note
 * text; the Rust source of truth is `flowform-foundation-schema` (`src/v7.rs`, `src/model.rs`,
 * `src/validate.rs`), mirrored here per its SCHEMA7_TS_MIRROR.md.
 *
 * A schema-6 reader reads a schema-7 board. What this client must do (M1): load the new fields
 * without dropping them, never refuse `schema: 7`, and never drop `legacy` (on a card, a section,
 * an arrow or the root) when it rewrites a record: records are written whole (`keepUnknown`).
 * Drawing the new fields belongs to M2.
 */
import * as Y from "yjs";

/** old field → old value, verbatim (a Flowform record's fields Foundation has no place for) */
export type Legacy = Record<string, unknown>;

/** the Flowform record a card, section or arrow came from */
export interface FlowformOrigin {
  id: string;
  kind: string;
}

/** a card the migration couldn't carry: drawn grayed out, "To be implemented", read-only text */
export interface Placeholder {
  kind: string;
  reason: "unsupported_kind" | "no_file" | "no_url" | "missing_source" | "unplaceable" | "unreadable" | (string & {});
}

/** fields every card may carry (schema 7) */
export interface ObjectV7Fields {
  flowform?: FlowformOrigin;
  legacy?: Legacy;
}

export interface NoteStyle {
  align?: "left" | "center" | "right";
  /** × the note's base font size */
  fontScale?: number;
  lineHeight?: number;
  /** #rrggbb */
  color?: string;
  fill?: string;
}

export interface NoteV7Fields {
  style?: NoteStyle;
  fitContent?: boolean;
  bare?: boolean;
  placeholder?: Placeholder;
}

export interface MediaV7Fields {
  fit?: "contain" | "cover";
  bare?: boolean;
  /** 0..1 of the natural size */
  crop?: { x: number; y: number; w: number; h: number };
  /** quarter turns clockwise */
  rotation?: 0 | 1 | 2 | 3;
  flipH?: boolean;
  flipV?: boolean;
  playbackRate?: number;
  loop?: boolean;
  volume?: number;
  paused?: boolean;
  videoNote?: boolean;
  durationMs?: number;
  naturalW?: number;
  naturalH?: number;
  /** `flowform-media:<s3 key>`, resolved through the server's media proxy */
  thumbnail?: string;
  uploadStatus?: string;
}

export interface PanelV7Fields {
  /** a file panel pinned to this revision */
  revisionId?: string;
}

/** "c,r" */
export type CellKey = string;

export interface TableV7Fields {
  /** row 0 is a header row */
  header?: boolean;
  /** null: the default size */
  colWidths?: (number | null)[];
  rowHeights?: (number | null)[];
  /** formula text, kept; the engine is #476 */
  formulas?: Record<CellKey, string>;
  formulaDialect?: "flowform";
  /** bold, align, … verbatim */
  cellFormat?: Record<CellKey, Record<string, unknown>>;
  lineIds?: { rows: string[]; cols: string[] };
}

export interface SectionFrame {
  kind: "lattice" | "tracks";
  plane?: string;
  rect?: { x: number; y: number; w: number; h: number };
  stackOrder?: number;
  folded?: boolean;
  gravity?: string;
  gutter?: number;
  cellWidth?: number;
  cellHeight?: number;
  origin?: [number, number];
  columnWidths?: Record<string, number>;
  rowHeights?: Record<string, number>;
  colIds?: string[];
  rowIds?: string[];
  layoutSchema?: number;
}

export interface SectionV7Fields {
  flowform?: { canvas?: string; board?: string; frame?: string };
  frame?: SectionFrame;
  cell?: { id: string; position?: [number, number]; nativeExtent?: [number, number] };
  /** the section's grid has exactly 2 tracks on that axis */
  split?: { axis: "col" | "row"; ratio: number };
  stackIndex?: number;
  legacy?: Legacy;
}

/** a Flowform connector or dataflow wire; kept apart from `links`, so flows never run over them */
export interface ArrowDoc {
  id: string;
  kind: "connector" | "dataflow";
  from: string;
  to: string;
  order?: number;
  label?: string;
  style?: "flow" | "static";
  head?: "end" | "both" | "none";
  flow?: { sourcePort: string; targetKind: string; targetPort?: string; anchorU?: number; anchorV?: number };
  flowform?: FlowformOrigin;
  legacy?: Legacy;
}

/** the new roots' names (also in `BOARD`) */
export const BOARD_V7 = {
  /** id → ArrowDoc */
  arrows: "arrows",
  /** old root name (`groups`, `grid_view`, `layers`, `migrations`, `boards`, non-card `primitives`) → its entries, whole */
  legacy: "legacy",
} as const;

/** formatting attributes on note Y.Text; bold, italic, strike, code and links stay markdown in the text */
export const MARKS = ["underline", "color", "fontScale"] as const;
export type Mark = (typeof MARKS)[number];

/** the schema a migration from 6 produces */
export const SCHEMA_V7 = 7;
/** the schema it starts from: a board stamped 6 is valid as 7, unstamped */
export const SCHEMA_V6 = 6;

/**
 * 6 → 7: only stamps `meta.schema = 7`; rewrites no data (every schema-7 field is optional).
 * Idempotent; leaves a board at 7 or newer alone. Call inside a transaction.
 */
export function migrate6to7(doc: Y.Doc): boolean {
  const meta = doc.getMap<unknown>("meta");
  const schema = meta.get("schema");
  if (typeof schema === "number" && schema >= SCHEMA_V7) return false;
  meta.set("schema", SCHEMA_V7);
  return true;
}

/**
 * A record rewritten from a local model, with every field the model doesn't know carried over from
 * what the document held (`legacy`, `flowform`, a section's `frame`, `cell`, `split`, …). `drop`
 * names fields the writer removes on purpose (they live elsewhere, or are local only).
 */
export function keepUnknown<T extends object>(written: T, previous: unknown, drop: readonly string[] = []): T {
  if (!previous || typeof previous !== "object" || Array.isArray(previous)) return written;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(previous as Record<string, unknown>)) if (!drop.includes(k) && v !== undefined) out[k] = v;
  for (const [k, v] of Object.entries(written as Record<string, unknown>)) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out as T;
}

// ---------- validation ----------

export type BoardIssueCode =
  | "legacy-not-record"
  | "section-nesting-without-parent"
  | "section-split-malformed"
  | "section-frame-without-grid"
  | "note-mark-unknown"
  | "arrow-end-missing"
  | "schema-unstamped"
  | "schema-missing"
  | "schema-old"
  | "schema-newer";

export interface BoardIssue {
  level: "error" | "warning";
  code: BoardIssueCode;
  /** where: `sections/<id>`, `legacy/<root>`, `noteText/<id>`, `arrows/<id>/from`, `meta/schema` */
  path: string;
  message: string;
}

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const plain = (v: unknown): unknown => (v instanceof Y.AbstractType ? v.toJSON() : v);

/**
 * Schema 7's rules, as flowform-foundation-schema's `validate.rs` checks them: `legacy-not-record`
 * and the schema checks other than `schema-unstamped` are errors, the rest warnings. Reads only;
 * a malformed entry costs its own issue, never the others.
 */
export function validateBoardV7(doc: Y.Doc): BoardIssue[] {
  const issues: BoardIssue[] = [];
  const warn = (code: BoardIssueCode, path: string, message: string) => issues.push({ level: "warning", code, path, message });
  const error = (code: BoardIssueCode, path: string, message: string) => issues.push({ level: "error", code, path, message });

  const schema = doc.getMap<unknown>("meta").get("schema");
  if (schema === undefined) error("schema-missing", "meta/schema", "no meta.schema: an unversioned board (migrate it)");
  else if (schema === SCHEMA_V6) warn("schema-unstamped", "meta/schema", `schema 6: valid as ${SCHEMA_V7}, not stamped yet (migrate it)`);
  else if (typeof schema === "number" && schema < SCHEMA_V6) error("schema-old", "meta/schema", `schema ${schema} predates ${SCHEMA_V7} (migrate it)`);
  else if (typeof schema === "number" && schema > SCHEMA_V7) error("schema-newer", "meta/schema", `schema ${schema} is newer than ${SCHEMA_V7}`);

  for (const [key, value] of doc.getMap<unknown>(BOARD_V7.legacy).entries()) {
    if (!isRecord(plain(value))) error("legacy-not-record", `legacy/${key}`, "a legacy entry is a record of old entries");
  }

  const objects = doc.getMap<unknown>("objects");
  for (const [key, raw] of objects.entries()) {
    const o = plain(raw);
    if (isRecord(o) && "legacy" in o && o.legacy !== undefined && !isRecord(o.legacy)) error("legacy-not-record", `objects/${key}/legacy`, "a card's legacy is a record of old fields");
  }

  for (const [key, raw] of doc.getMap<unknown>("sections").entries()) {
    const s = plain(raw);
    if (!isRecord(s)) continue;
    const path = `sections/${key}`;
    if ((s.cell !== undefined || s.stackIndex !== undefined) && s.parent === undefined) warn("section-nesting-without-parent", path, "a Frame cell or stacked page has no parent section");
    if (s.split !== undefined) {
      const split = s.split as { axis?: unknown; ratio?: unknown };
      const grid = isRecord(s.grid) ? (s.grid as { cols?: unknown[]; rows?: unknown[] }) : null;
      const tracks = grid ? (split.axis === "col" ? grid.cols?.length : split.axis === "row" ? grid.rows?.length : undefined) : undefined;
      const ratio = typeof split.ratio === "number" ? split.ratio : NaN;
      if (tracks !== 2 || !(ratio > 0 && ratio < 1)) warn("section-split-malformed", path, "a split needs a ratio in (0, 1) and two tracks along its axis");
    }
    if (s.frame !== undefined && s.grid === undefined) warn("section-frame-without-grid", path, "a Frame section keeps its tracks in its own grid");
    if (s.legacy !== undefined && !isRecord(s.legacy)) error("legacy-not-record", `${path}/legacy`, "a section's legacy is a record of old fields");
  }

  const known = new Set<string>(MARKS);
  for (const [key, text] of doc.getMap<unknown>("noteText").entries()) {
    if (!(text instanceof Y.Text)) continue;
    const unknown = new Set<string>();
    for (const op of text.toDelta() as { attributes?: Record<string, unknown> }[]) for (const a of Object.keys(op.attributes ?? {})) if (!known.has(a)) unknown.add(a);
    if (unknown.size) warn("note-mark-unknown", `noteText/${key}`, `formatting this schema does not know: ${[...unknown].join(", ")}`);
  }

  for (const [key, raw] of doc.getMap<unknown>(BOARD_V7.arrows).entries()) {
    const a = plain(raw);
    if (!isRecord(a)) continue;
    for (const end of ["from", "to"] as const) {
      const at = a[end];
      if (typeof at !== "string" || !objects.has(at)) warn("arrow-end-missing", `arrows/${key}/${end}`, `arrow end ${String(at)} names no card`);
    }
    if (a.legacy !== undefined && !isRecord(a.legacy)) error("legacy-not-record", `arrows/${key}/legacy`, "an arrow's legacy is a record of old fields");
  }
  return issues;
}
