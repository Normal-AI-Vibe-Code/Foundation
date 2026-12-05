/**
 * A CAD project as a grid (2026-12-02, Josh: "take one of the CAD files from Vision and display it in Foundation …
 * even a project like the speed drone that has a CFD analyzer … FEA data, a BOM list and everything").
 *
 * A project package (`foundation.project/1`, docs/project-packages.md) is a folder or a zip with a `project.json`
 * manifest beside the files it names: the parts (each a model: STL, STEP, OBJ, GLB, 3MF …), the parts list, each
 * analysis (CFD, FEA: its numbers, its tables, its pictures, its result files) and any other file. Importing one
 * makes a grid, in the "Vision" folder: Overview, Model (a 3D card a part), Parts list (a table), a section an
 * analysis, and Files. Every file is kept in the grid's archive, never deleted.
 *
 * Importing the same package again (same `id`) updates the same grid: a part whose bytes changed gets its new model
 * (the old file stays archived), a new part gets a card, a part gone from the package keeps its card and is counted.
 * A card a person moved stays where they put it; a note or table a person edited is left as they left it.
 *
 * The package is read as untrusted: paths stay inside it, sizes are capped, a manifest that doesn't parse is refused
 * whole, and a file it names that isn't there costs that card alone.
 */

import { createHash } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, posix, resolve, sep } from "node:path";
import * as Y from "yjs";
import { unzipSync } from "fflate";
import { z } from "zod";
import {
  BOARD_SCHEMA,
  DEFAULT_COL_W,
  DEFAULT_ROW_H,
  boardMaps,
  logActivity,
  noteTextOf,
  readTracks,
  setNoteText,
  setTableCells,
  tableCellsOf,
  type MediaDoc,
  type NoteDoc,
  type ObjectDoc,
  type PanelDoc,
  type SectionDoc,
  type TableDoc,
} from "@foundation/protocol";
import { editBoard, ensureBoardRow, getBoard, updateBoardRow } from "./boards.ts";
import { one } from "./db.ts";
import { storeImportedFile } from "./files.ts";

export const PROJECT_FORMAT = "foundation.project/1";
/** one file in a package */
export const MAX_FILE = 256 * 1024 * 1024;
/** a whole package, unpacked */
export const MAX_PACKAGE = 1024 * 1024 * 1024;
const MAX_ENTRIES = 2000;

// ---------- the manifest ----------

const RelPath = z
  .string()
  .min(1)
  .max(400)
  .refine((p) => {
    const n = p.replace(/\\/g, "/");
    if (n.startsWith("/") || /^[a-z]:/i.test(n)) return false;
    return !n.split("/").some((s) => s === ".." || s === "");
  }, "a path inside the package (no .., no absolute path)");
const Cell = z.union([z.string().max(2000), z.number(), z.boolean(), z.null()]);
const Table = z.object({ name: z.string().max(120), columns: z.array(z.string().max(200)).min(1).max(60), rows: z.array(z.array(Cell).max(60)).max(5000) });
const Metric = z.object({ name: z.string().max(200), value: z.union([z.string().max(200), z.number()]), unit: z.string().max(40).optional() });

export const ProjectManifest = z.object({
  format: z.literal(PROJECT_FORMAT),
  /** stable across exports: importing the same id again updates the same grid */
  id: z.string().min(1).max(200),
  name: z.string().min(1).max(120),
  summary: z.string().max(2000).optional(),
  source: z.object({ app: z.string().max(60), kind: z.string().max(60).optional(), ref: z.string().max(400).optional(), version: z.string().max(60).optional() }).optional(),
  exportedAt: z.string().max(40).optional(),
  units: z.string().max(10).optional(),
  parts: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        name: z.string().min(1).max(200),
        file: RelPath,
        sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
        assembly: z.string().max(80).optional(),
        qty: z.number().int().min(0).max(100000).optional(),
        material: z.string().max(120).optional(),
        revision: z.string().max(60).optional(),
        note: z.string().max(1000).optional(),
      }),
    )
    .max(500)
    .default([]),
  bom: Table.optional(),
  analyses: z
    .array(
      z.object({
        id: z.string().min(1).max(120),
        kind: z.enum(["cfd", "fea", "thermal", "other"]),
        name: z.string().min(1).max(120),
        solver: z.string().max(200).optional(),
        /** markdown */
        summary: z.string().max(20000).optional(),
        metrics: z.array(Metric).max(200).optional(),
        tables: z.array(Table).max(20).optional(),
        images: z.array(RelPath).max(40).optional(),
        files: z.array(RelPath).max(200).optional(),
      }),
    )
    .max(20)
    .default([]),
  files: z.array(z.object({ path: RelPath, name: z.string().max(200).optional(), about: z.string().max(400).optional() })).max(500).default([]),
});
export type ProjectManifest = z.infer<typeof ProjectManifest>;

// ---------- reading a package ----------

export interface ProjectPackage {
  manifest: ProjectManifest;
  /** a file of the package by its manifest path; null when it isn't there or is too large */
  read(path: string): Promise<Buffer | null>;
  /** where it came from, for the report */
  origin: string;
}

const norm = (p: string) => posix.normalize(p.replace(/\\/g, "/")).replace(/^\.\//, "");

export class PackageError extends Error {}

function parseManifest(raw: string): ProjectManifest {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new PackageError("project.json isn't JSON");
  }
  const p = ProjectManifest.safeParse(json);
  if (!p.success) {
    const first = p.error.issues[0];
    throw new PackageError(`project.json doesn't match ${PROJECT_FORMAT}: ${first ? `${first.path.join(".") || "(top)"}: ${first.message}` : "invalid"}`);
  }
  return p.data;
}

/** a folder holding project.json */
export async function packageFromDir(dir: string): Promise<ProjectPackage> {
  const root = resolve(dir);
  const mf = join(root, "project.json");
  if (!existsSync(mf)) throw new PackageError(`no project.json in ${root}`);
  const manifest = parseManifest(await readFile(mf, "utf8"));
  return {
    manifest,
    origin: root,
    async read(path) {
      const abs = resolve(root, norm(path));
      if (abs !== root && !abs.startsWith(root + sep)) return null;
      if (!existsSync(abs)) return null;
      const st = statSync(abs);
      if (!st.isFile() || st.size > MAX_FILE) return null;
      return readFile(abs);
    },
  };
}

/** a zip with project.json at its top, or inside one folder at its top */
export function packageFromZip(zip: Uint8Array, origin = "zip"): ProjectPackage {
  let total = 0;
  let count = 0;
  let files: Record<string, Uint8Array>;
  try {
    files = unzipSync(zip, {
      filter: (f) => {
        if (f.name.endsWith("/")) return false;
        if (++count > MAX_ENTRIES) throw new PackageError(`more than ${MAX_ENTRIES} files in the package`);
        if (f.originalSize > MAX_FILE) return false;
        total += f.originalSize;
        if (total > MAX_PACKAGE) throw new PackageError("the package is larger than 1 GB unpacked");
        return true;
      },
    });
  } catch (e) {
    if (e instanceof PackageError) throw e;
    throw new PackageError("that isn't a zip Foundation can read");
  }
  const names = Object.keys(files).map((n) => [norm(n), n] as const);
  const mfName = names.find(([n]) => n === "project.json") ?? names.find(([n]) => /^[^/]+\/project\.json$/.test(n));
  if (!mfName) throw new PackageError("no project.json in the zip");
  const prefix = mfName[0].slice(0, -"project.json".length);
  const byPath = new Map(names.filter(([n]) => n.startsWith(prefix)).map(([n, raw]) => [n.slice(prefix.length), raw]));
  const manifest = parseManifest(Buffer.from(files[mfName[1]]).toString("utf8"));
  return {
    manifest,
    origin,
    async read(path) {
      const raw = byPath.get(norm(path));
      return raw ? Buffer.from(files[raw]) : null;
    },
  };
}

/** a package built in memory (Vision's Model Library, tests) */
export function packageFromMemory(manifest: unknown, files: Map<string, Buffer> | ((path: string) => Promise<Buffer | null>), origin = "memory"): ProjectPackage {
  const m = typeof manifest === "string" ? parseManifest(manifest) : parseManifest(JSON.stringify(manifest));
  const read = typeof files === "function" ? files : async (p: string) => files.get(norm(p)) ?? null;
  return { manifest: m, origin, read };
}

// ---------- types of file ----------

const MIME: Record<string, string> = {
  ".stl": "model/stl",
  ".step": "model/step",
  ".stp": "model/step",
  ".iges": "model/iges",
  ".igs": "model/iges",
  ".obj": "model/obj",
  ".3mf": "model/3mf",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".csv": "text/csv",
  ".json": "application/json",
  ".txt": "text/plain",
  ".md": "text/markdown",
};
export const mimeOfPath = (p: string) => MIME[extname(p).toLowerCase()] ?? "application/octet-stream";
const isImage = (p: string) => /^image\//.test(mimeOfPath(p));

// ---------- the grid ----------

export interface ImportReport {
  board: string;
  name: string;
  created: boolean;
  sections: number;
  cards: { created: number; updated: number; kept: number };
  files: { stored: number; existing: number };
  /** what the manifest names that wasn't in the package */
  missing: string[];
  /** cards this importer made whose part or file is no longer in the package (left on the grid) */
  goneUpstream: number;
  /** notes and tables a person had changed, left as they are */
  leftAlone: number;
}

/** keys sorted: a table's cells read back from the grid come in another order than they were written */
const stable = (v: unknown): string =>
  v && typeof v === "object" && !Array.isArray(v)
    ? `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${stable((v as Record<string, unknown>)[k])}`).join(",")}}`
    : Array.isArray(v)
      ? `[${v.map(stable).join(",")}]`
      : JSON.stringify(v);
const digest = (v: unknown) => createHash("sha256").update(typeof v === "string" ? v : stable(v)).digest("hex").slice(0, 24);
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "project";

/** the grid a package's id lands on: the same id, the same grid */
export const boardIdForProject = (id: string) => `pj-${slug(id.split(":").pop() ?? id)}-${digest(id).slice(0, 6)}`;

const ORIGIN = "project-import";
const PAD = 72; // from the section's edge
const TOP = 96; // under the section's header
const GAP = 32;
const CAD = { w: 420, h: 340 };
const PER_ROW = 3;

/** where the importer last left each card it owns (so a person's edit is told apart from ours) */
interface Ledger {
  id: string;
  sections: Record<string, string>; // key → section id
  /** card id → digest of what we last wrote (notes, tables) */
  wrote: Record<string, string>;
  /** card ids we made, by key */
  cards: Record<string, string>;
  at: number;
}

type Who = { userId: string | null; name: string };

/**
 * Import a project package into its grid (made on the first import). `who` is the person or the CLI that asked: the
 * grid's activity says so, and its files are theirs.
 */
export async function importProject(pkg: ProjectPackage, who: Who, opts: { folder?: string | null } = {}): Promise<ImportReport> {
  const mf = pkg.manifest;
  const boardId = boardIdForProject(mf.id);
  const existed = !!one("select id from boards where id = ?", boardId);
  ensureBoardRow(boardId, mf.name);
  if (!existed) updateBoardRow(boardId, { folder: opts.folder === undefined ? "Vision" : opts.folder });
  const r: ImportReport = { board: boardId, name: mf.name, created: !existed, sections: 0, cards: { created: 0, updated: 0, kept: 0 }, files: { stored: 0, existing: 0 }, missing: [], goneUpstream: 0, leftAlone: 0 };

  // --- the files first (async), then the grid in one edit ---
  const fileIds = new Map<string, string | null>(); // package path → file id
  const store = async (path: string, name?: string): Promise<string | null> => {
    const key = norm(path);
    if (fileIds.has(key)) return fileIds.get(key)!;
    const body = await pkg.read(key).catch(() => null);
    if (!body) {
      r.missing.push(key);
      fileIds.set(key, null);
      return null;
    }
    const sha = createHash("sha256").update(body).digest("hex");
    const id = `pjf_${digest([boardId, sha])}`;
    const { created } = await storeImportedFile({ id, boardId, name: name || posix.basename(key), mime: mimeOfPath(key), body, uploadedBy: who.userId, createdAt: Date.now(), archivedAt: null });
    if (created) r.files.stored++;
    else r.files.existing++;
    fileIds.set(key, id);
    return id;
  };

  const parts: Array<{ p: ProjectManifest["parts"][number]; fileId: string | null; shaOk: boolean }> = [];
  for (const p of mf.parts) {
    const body = await pkg.read(p.file).catch(() => null);
    const shaOk = !p.sha256 || !body || createHash("sha256").update(body).digest("hex") === p.sha256;
    if (!shaOk) {
      r.missing.push(`${p.file} (its bytes don't match the manifest's sha256)`);
      parts.push({ p, fileId: null, shaOk });
      continue;
    }
    parts.push({ p, fileId: await store(p.file, posix.basename(norm(p.file))), shaOk });
  }
  const analyses: Array<{ a: ProjectManifest["analyses"][number]; images: Array<{ path: string; id: string | null }>; files: Array<{ path: string; id: string | null }> }> = [];
  for (const a of mf.analyses) {
    const images = [];
    for (const path of a.images ?? []) images.push({ path, id: await store(path) });
    const files = [];
    for (const path of a.files ?? []) files.push({ path, id: await store(path) });
    analyses.push({ a, images, files });
  }
  const others: Array<{ f: ProjectManifest["files"][number]; id: string | null }> = [];
  for (const f of mf.files) others.push({ f, id: await store(f.path, f.name) });

  // --- the grid ---
  editBoard(boardId, ORIGIN, (doc) => {
    const m = boardMaps(doc);
    if (!m.meta.get("schema")) m.meta.set("schema", BOARD_SCHEMA);
    if (!m.meta.get("name")) m.meta.set("name", mf.name);
    const prev = m.meta.get("projectImport") as Ledger | undefined;
    const led: Ledger = { id: mf.id, sections: { ...(prev?.sections ?? {}) }, wrote: { ...(prev?.wrote ?? {}) }, cards: { ...(prev?.cards ?? {}) }, at: Date.now() };
    let bornAt = Date.now();
    const seen = new Set<string>();

    /** a section by key, made on the right the first time; a section a person removed comes back */
    const section = (key: string, name: string): SectionDoc => {
      const id = led.sections[key];
      const cur = id ? m.sections.get(id) : undefined;
      const tracks = readTracks(doc);
      const need = DEFAULT_ROW_H;
      if (cur) return cur;
      const top = [...m.sections.values()].filter((s) => !s.parent);
      // a new grid starts with no sections; its first section takes the first column
      const c = top.length === 0 ? 0 : tracks.cols.length;
      const cols = top.length === 0 ? [DEFAULT_COL_W] : [...tracks.cols, DEFAULT_COL_W];
      const rowsT = tracks.rows.length ? [...tracks.rows] : [DEFAULT_ROW_H];
      rowsT[0] = Math.max(rowsT[0], need);
      m.grid.set("tracks", { cols, rows: rowsT });
      const sec: SectionDoc = { id: `pjs_${digest([mf.id, key])}`, name, c0: c, r0: 0, c1: c, r1: rowsT.length - 1 };
      m.sections.set(sec.id, sec);
      led.sections[key] = sec.id;
      r.sections++;
      return sec;
    };
    /** the section's row tall enough for what was laid in it, down to `bottom` px (a row the sections share: the tallest wins) */
    const grow = (sec: SectionDoc, bottom: number) => {
      const tracks = readTracks(doc);
      const need = Math.ceil(bottom + PAD);
      if ((tracks.rows[sec.r0] ?? 0) < need) m.grid.set("tracks", { cols: tracks.cols, rows: tracks.rows.map((h, i) => (i === sec.r0 ? need : h)) });
    };
    const slot = (i: number) => ({ x: PAD + (i % PER_ROW) * (CAD.w + GAP), y: TOP + Math.floor(i / PER_ROW) * (CAD.h + GAP) });

    /** a card by key: made where `at` says the first time; after that only what the package says changes, never where it sits */
    const card = (key: string, sec: SectionDoc, make: (base: { id: string; sectionId: string; name: string; x: number; y: number; float: boolean; bornAt: number; createdBy: string }) => ObjectDoc, at: { x: number; y: number }, same: (cur: ObjectDoc, next: ObjectDoc) => ObjectDoc) => {
      seen.add(key);
      const id = led.cards[key] ?? `pj_${digest([mf.id, key])}`;
      const cur = m.objects.get(id);
      const next = make({ id, sectionId: sec.id, name: "", x: at.x, y: at.y, float: true, bornAt: bornAt++, createdBy: who.name });
      if (!cur) {
        m.objects.set(id, next);
        led.cards[key] = id;
        r.cards.created++;
        return { id, fresh: true };
      }
      if (cur.kind !== next.kind) {
        // the note that stood in for a missing file, now that the file came: the card it stood for, where it sits
        m.objects.set(id, { ...next, x: cur.x, y: cur.y, sectionId: cur.sectionId, bornAt: cur.bornAt } as ObjectDoc);
        if (cur.kind === "note") m.noteText.delete(id);
        r.cards.updated++;
        return { id, fresh: false };
      }
      const merged = same(cur, next);
      if (JSON.stringify(merged) !== JSON.stringify(cur)) {
        m.objects.set(id, merged);
        r.cards.updated++;
      } else r.cards.kept++;
      return { id, fresh: false };
    };
    /** a note's or table's words: ours to write while nobody has changed them since we last did */
    const owned = (id: string, now: string, write: () => void) => {
      const last = led.wrote[id];
      if (last && last !== now) {
        r.leftAlone++;
        return;
      }
      write();
    };

    // Overview
    const parts3d = parts.filter((x) => x.fileId);
    const overview = section("overview", "Overview");
    const lines = [
      `# ${mf.name}`,
      mf.summary ? `\n${mf.summary}` : "",
      "",
      mf.source ? `**From** ${mf.source.app}${mf.source.kind ? ` · ${mf.source.kind}` : ""}${mf.source.ref ? ` · ${mf.source.ref}` : ""}${mf.source.version ? ` · ${mf.source.version}` : ""}` : "",
      mf.exportedAt ? `**Exported** ${mf.exportedAt}` : "",
      `**Imported** ${new Date().toISOString().slice(0, 16).replace("T", " ")} by ${who.name}`,
      "",
      `- ${mf.parts.length} part${mf.parts.length === 1 ? "" : "s"}${mf.units ? ` (${mf.units})` : ""}`,
      mf.bom ? `- a parts list of ${mf.bom.rows.length} row${mf.bom.rows.length === 1 ? "" : "s"}` : "",
      ...mf.analyses.map((a) => `- ${a.kind.toUpperCase()}: ${a.name}${a.solver ? ` (${a.solver})` : ""}`),
      mf.files.length ? `- ${mf.files.length} other file${mf.files.length === 1 ? "" : "s"}` : "",
      r.missing.length ? `\n**Not in the package:** ${r.missing.slice(0, 12).join(", ")}${r.missing.length > 12 ? " …" : ""}` : "",
    ].filter((l, i, a) => l !== "" || (a[i - 1] ?? "") !== "");
    const overviewText = lines.join("\n").trim();
    const ov = card("overview:note", overview, (b) => ({ ...b, name: mf.name, kind: "note", w: 640, h: 520 }) satisfies NoteDoc, { x: PAD, y: TOP }, (cur) => cur);
    owned(ov.id, digest(noteTextOf(doc, { id: ov.id })), () => {
      setNoteText(doc, ov.id, overviewText);
      led.wrote[ov.id] = digest(overviewText);
    });
    grow(overview, TOP + 620);
    // the main part beside the note, big
    const hero = parts3d[0];
    if (hero) {
      card("overview:hero", overview, (b) => ({ ...b, name: hero.p.name, kind: "panel", panel: "file", w: 760, h: 620, fileId: hero.fileId!, mime: mimeOfPath(hero.p.file), ports: [] }) satisfies PanelDoc, { x: PAD + 640 + GAP, y: TOP }, (cur, next) => ({ ...cur, fileId: (next as PanelDoc).fileId, mime: (next as PanelDoc).mime }) as ObjectDoc);
    }

    // Model: a 3D card a part, by assembly
    if (parts.length) {
      const sec = section("model", "Model");
      grow(sec, slot(parts.length - 1).y + CAD.h);
      const ordered = [...parts].sort((a, b) => (a.p.assembly ?? "").localeCompare(b.p.assembly ?? ""));
      ordered.forEach(({ p, fileId }, i) => {
        const label = `${p.name}${p.qty && p.qty > 1 ? ` ×${p.qty}` : ""}`;
        if (fileId) {
          card(`part:${p.id}`, sec, (b) => ({ ...b, name: label, kind: "panel", panel: "file", w: CAD.w, h: CAD.h, fileId, mime: mimeOfPath(p.file), ports: [] }) satisfies PanelDoc, slot(i), (cur, next) => ({ ...cur, name: next.name, fileId: (next as PanelDoc).fileId, mime: (next as PanelDoc).mime }) as ObjectDoc);
        } else {
          const text = `**${p.name}** wasn't in the package (${p.file}).`;
          const c = card(`part:${p.id}`, sec, (b) => ({ ...b, name: label, kind: "note", w: CAD.w, h: 140 }) satisfies NoteDoc, slot(i), (cur) => cur);
          if (c.fresh) setNoteText(doc, c.id, text);
        }
      });
    }

    // Parts list
    if (mf.bom || parts.length) {
      const bom = mf.bom ?? {
        name: "Parts",
        columns: ["Part", "Qty", "Assembly", "Material", "Revision", "File"],
        rows: mf.parts.map((p) => [p.name, p.qty ?? 1, p.assembly ?? "", p.material ?? "", p.revision ?? "", posix.basename(norm(p.file))]),
      };
      const sec = section("bom", "Parts list");
      grow(sec, TOP + table(`bom:table`, sec, bom, { x: PAD, y: TOP }));
    }

    // an analysis a section
    for (const { a, images, files } of analyses) {
      const sec = section(`analysis:${a.id}`, `${a.kind === "other" ? "" : `${a.kind.toUpperCase()} · `}${a.name}`);
      let y = TOP;
      const text = [`# ${a.name}`, a.solver ? `*${a.solver}*` : "", "", a.summary ?? ""].join("\n").trim();
      const n = card(`analysis:${a.id}:note`, sec, (b) => ({ ...b, name: a.name, kind: "note", w: 680, h: 420 }) satisfies NoteDoc, { x: PAD, y }, (cur) => cur);
      owned(n.id, digest(noteTextOf(doc, { id: n.id })), () => {
        setNoteText(doc, n.id, text);
        led.wrote[n.id] = digest(text);
      });
      let right = TOP;
      const colR = PAD + 680 + GAP;
      if (a.metrics?.length) {
        const t = { name: "Results", columns: ["Result", "Value", "Unit"], rows: a.metrics.map((x) => [x.name, x.value, x.unit ?? ""]) };
        right += table(`analysis:${a.id}:metrics`, sec, t, { x: colR, y: right }) + GAP;
      }
      y = Math.max(y + 420 + GAP, right);
      for (const [i, t] of (a.tables ?? []).entries()) {
        y += table(`analysis:${a.id}:table:${i}`, sec, t, { x: PAD, y }) + GAP;
      }
      for (const [i, img] of images.entries()) {
        if (!img.id || !isImage(img.path)) continue;
        const at = i % 2 === 0 ? { x: PAD, y } : { x: colR, y };
        card(`analysis:${a.id}:image:${norm(img.path)}`, sec, (b) => ({ ...b, name: posix.basename(img.path), kind: "media", w: 680, h: 460, src: `/files/${img.id}`, media: "image", autoplay: false, muted: true }) satisfies MediaDoc, at, (cur, next) => ({ ...cur, src: (next as MediaDoc).src }) as ObjectDoc);
        if (i % 2 === 1) y += 460 + GAP;
      }
      if (images.length % 2 === 1) y += 460 + GAP;
      const kept = files.filter((f) => f.id).length;
      grow(sec, kept ? y + Math.ceil(kept / 4) * (240 + GAP) : y);
      for (const [i, f] of files.entries()) {
        if (!f.id) continue;
        card(`analysis:${a.id}:file:${norm(f.path)}`, sec, (b) => ({ ...b, name: posix.basename(f.path), kind: "panel", panel: "file", w: 320, h: 240, fileId: f.id!, mime: mimeOfPath(f.path), ports: [] }) satisfies PanelDoc, { x: PAD + (i % 4) * (320 + GAP), y: y + Math.floor(i / 4) * (240 + GAP) }, (cur, next) => ({ ...cur, fileId: (next as PanelDoc).fileId }) as ObjectDoc);
      }
    }

    // Files
    const keptOthers = others.filter((o) => o.id);
    if (keptOthers.length) {
      const sec = section("files", "Files");
      grow(sec, TOP + Math.ceil(keptOthers.length / 4) * (260 + GAP));
      keptOthers.forEach(({ f, id }, i) => {
        card(`file:${norm(f.path)}`, sec, (b) => ({ ...b, name: f.name ?? posix.basename(f.path), kind: "panel", panel: "file", w: 320, h: 260, fileId: id!, mime: mimeOfPath(f.path), ports: [] }) satisfies PanelDoc, { x: PAD + (i % 4) * (320 + GAP), y: TOP + Math.floor(i / 4) * (260 + GAP) }, (cur, next) => ({ ...cur, fileId: (next as PanelDoc).fileId }) as ObjectDoc);
      });
    }

    // what we made before that the package no longer has: left on the grid, counted
    for (const [key, id] of Object.entries(led.cards)) if (!seen.has(key) && m.objects.get(id)) r.goneUpstream++;

    m.meta.set("projectImport", led);
    const what = `${r.cards.created} new, ${r.cards.updated} updated`;
    logActivity(doc, { who: who.name, role: "human", text: `${r.created ? "imported" : "re-imported"} ${mf.name}${mf.source ? ` from ${mf.source.app}` : ""} (${what}${r.missing.length ? `; ${r.missing.length} file${r.missing.length === 1 ? "" : "s"} not in the package` : ""}${r.goneUpstream ? `; ${r.goneUpstream} no longer in it, left here` : ""})` });

    /** a table card; its height on the grid, px (the client's tablePixelSize: a 52 px bar, a 32 px column head, 40 px a row) */
    function table(key: string, sec: SectionDoc, t: { name: string; columns: string[]; rows: Array<Array<string | number | boolean | null>> }, at: { x: number; y: number }): number {
      const cols = t.columns.length;
      const rows = t.rows.length + 1;
      const cells: Record<string, string> = {};
      t.columns.forEach((c, i) => c && (cells[`${i},0`] = c));
      t.rows.forEach((row, ri) => row.slice(0, cols).forEach((v, ci) => v !== null && v !== "" && (cells[`${ci},${ri + 1}`] = typeof v === "number" ? String(Math.round(v * 1e6) / 1e6) : String(v))));
      const c = card(key, sec, (b) => ({ ...b, name: t.name, kind: "table", cols, rows }) satisfies TableDoc, at, (cur) => ({ ...cur, ...(cur.kind === "table" ? { cols: Math.max(cur.cols, cols), rows: Math.max(cur.rows, rows) } : {}) }) as ObjectDoc);
      const now = digest(tableCellsOf(doc, c.id));
      const want = digest(cells);
      if (c.fresh) {
        setTableCells(doc, c.id, cells);
        led.wrote[c.id] = want;
      } else {
        owned(c.id, now, () => {
          setTableCells(doc, c.id, cells);
          led.wrote[c.id] = want;
        });
      }
      return 52 + 32 + rows * 40;
    }
  });
  return r;
}

/** is this Y.Doc a grid a project package made? */
export function projectOf(doc: Y.Doc): string | null {
  return (boardMaps(doc).meta.get("projectImport") as Ledger | undefined)?.id ?? null;
}

/** a grid's project id, for the server's own use */
export const projectOfBoard = (boardId: string) => projectOf(getBoard(boardId).doc);
