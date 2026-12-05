/**
 * Vision's Model Library on this computer, read as project packages (projectpack.ts). Vision keeps its designs in
 * `<app data>/co.normallab.vision/modelform`: `library.json` (designs, each with numbered revisions) and the files
 * themselves under `files/<sha256><ext>`. Foundation reads that folder and never writes it.
 *
 * Only a request from the server's own computer reaches it (network.ts LOCAL_ONLY): it is this computer's disk.
 * A revision's file is read from `files/` by its sha256 (never the absolute path library.json records), and its
 * bytes are checked against that sha256.
 */

import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { MAX_FILE, PROJECT_FORMAT, packageFromMemory, type ProjectManifest, type ProjectPackage } from "./projectpack.ts";

/** where Vision keeps its Model Library (VISION_MODELFORM_DIR moves it) */
export function modelformDir(): string {
  if (process.env.VISION_MODELFORM_DIR) return process.env.VISION_MODELFORM_DIR;
  const appData = process.env.APPDATA ?? (process.platform === "darwin" ? join(homedir(), "Library", "Application Support") : join(homedir(), ".local", "share"));
  return join(appData, "co.normallab.vision", "modelform");
}

const Design = z.object({ id: z.string(), title: z.string().optional(), name: z.string().optional(), note: z.string().optional().nullable(), removed: z.boolean().optional(), shelved: z.boolean().optional(), updatedMs: z.number().optional() }).passthrough();
const Revision = z
  .object({ id: z.string(), designId: z.string(), n: z.number(), name: z.string(), ext: z.string(), size: z.number().optional(), sha256: z.string().regex(/^[0-9a-f]{64}$/), removed: z.boolean().optional(), createdMs: z.number().optional(), note: z.string().optional().nullable() })
  .passthrough();
const Library = z.object({ designs: z.array(z.unknown()), revisions: z.array(z.unknown()) }).passthrough();

export interface LibraryDesign {
  id: string;
  title: string;
  note: string;
  updatedMs: number;
  revisions: Array<{ id: string; n: number; name: string; ext: string; size: number; sha256: string; createdMs: number; note: string }>;
}

/** the library's designs, newest first; a row that doesn't parse is skipped (Vision's file, read as untrusted) */
export function readLibrary(dir = modelformDir()): { dir: string; designs: LibraryDesign[]; note?: string } {
  const file = join(dir, "library.json");
  if (!existsSync(file)) return { dir, designs: [], note: "Vision's Model Library isn't on this computer (no library.json)." };
  let lib: z.infer<typeof Library>;
  try {
    lib = Library.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return { dir, designs: [], note: "Vision's library.json couldn't be read." };
  }
  const revs = lib.revisions.flatMap((r) => {
    const p = Revision.safeParse(r);
    return p.success && !p.data.removed ? [p.data] : [];
  });
  const designs = lib.designs.flatMap((d) => {
    const p = Design.safeParse(d);
    if (!p.success || p.data.removed) return [];
    const mine = revs
      .filter((r) => r.designId === p.data.id)
      .sort((a, b) => b.n - a.n)
      .map((r) => ({ id: r.id, n: r.n, name: r.name, ext: r.ext.toLowerCase(), size: r.size ?? 0, sha256: r.sha256, createdMs: r.createdMs ?? 0, note: r.note ?? "" }));
    if (!mine.length) return [];
    return [{ id: p.data.id, title: p.data.title || p.data.name || mine[0].name, note: p.data.note ?? "", updatedMs: p.data.updatedMs ?? mine[0].createdMs, revisions: mine }];
  });
  return { dir, designs: designs.sort((a, b) => b.updatedMs - a.updatedMs) };
}

/** what a CAD card draws (the rest goes under Files) */
const DRAWN = new Set([".stl", ".step", ".stp", ".iges", ".igs", ".obj", ".glb", ".3mf"]);

/**
 * A package of one or more designs: each design's newest drawable revision is a part (its older revisions and
 * anything a card can't draw, a .solidcraft or a .dxf, go under Files). One design keeps the design's id, so
 * importing it again updates the same grid.
 */
export function packageFromLibrary(designIds: string[], opts: { name?: string; dir?: string } = {}): ProjectPackage {
  const lib = readLibrary(opts.dir);
  const picked = designIds.map((id) => lib.designs.find((d) => d.id === id)).filter((d): d is LibraryDesign => !!d);
  if (!picked.length) throw new Error("none of those designs is in Vision's Model Library");
  const paths = new Map<string, string>(); // package path → sha256 + ext
  const parts: ProjectManifest["parts"] = [];
  const files: ProjectManifest["files"] = [];
  const name = (opts.name ?? (picked.length === 1 ? picked[0].title : `${picked[0].title} and ${picked.length - 1} more`)).slice(0, 120);
  for (const d of picked) {
    const main = d.revisions.find((r) => DRAWN.has(r.ext));
    for (const r of d.revisions) {
      const path = `${d.id.slice(0, 8)}/r${r.n}-${r.name.replace(/[\\/:*?"<>|]+/g, "_")}`;
      paths.set(path, `${r.sha256}${r.ext}`);
      if (r === main) parts.push({ id: d.id, name: d.title, file: path, sha256: r.sha256, revision: `r${r.n}`, note: d.note || undefined, qty: 1 });
      else files.push({ path, name: `${d.title} · r${r.n} · ${r.name}`, about: r.note || undefined });
    }
  }
  const manifest: ProjectManifest = {
    format: PROJECT_FORMAT,
    id: picked.length === 1 ? `vision:modelform:${picked[0].id}` : `vision:modelform:set:${createHash("sha256").update([...designIds].sort().join(",")).digest("hex").slice(0, 16)}`,
    name,
    summary: picked.length === 1 ? picked[0].note || `${picked[0].revisions.length} revision${picked[0].revisions.length === 1 ? "" : "s"} in Vision's Model Library.` : `${picked.length} designs from Vision's Model Library.`,
    source: { app: "Vision", kind: "Model Library", ref: picked.map((d) => d.title).join(", ").slice(0, 400) },
    exportedAt: new Date().toISOString(),
    parts,
    analyses: [],
    files,
  };
  const root = lib.dir;
  return packageFromMemory(manifest, async (path) => {
    const stored = paths.get(path);
    if (!stored) return null;
    const abs = join(root, "files", stored);
    if (!existsSync(abs) || statSync(abs).size > MAX_FILE) return null;
    const body = await readFile(abs);
    // the name is its content's hash: bytes that don't match are not that revision
    return createHash("sha256").update(body).digest("hex") === stored.slice(0, 64) ? body : null;
  }, `Vision Model Library (${root})`);
}
