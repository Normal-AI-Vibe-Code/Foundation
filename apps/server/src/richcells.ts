/**
 * A table's cells that are more than words (2026-12-03, Josh: "the CSV I think was too simple, I want the images
 * and files there … a more sophisticated table format to take on multiple types"). A cell is still one string, in
 * the vocabulary the table already draws (client engine/workbook.ts):
 *
 *   - `img::<name>::<src>`  a picture, drawn in the cell (its src an archived file, `/files/<id>`)
 *   - `file::<name>::<url>` a file: a chip with its kind (STEP, PDF …) that opens it
 *   - `https://…`           a link: a chip
 *   - anything else         words or a number
 *
 * A page's table (hostbrowser.ts READ_TABLES) says which of its cells hold a picture or a file link; a CSV's
 * cells that are the address of a picture or a file on the page's own site are read the same way. Pictures are
 * fetched in the page, as the person who has it open sees them (the site's sign-in never leaves it), and archived
 * here, so everyone who can see the grid sees them without that sign-in. Files stay links: a download is a person's
 * press.
 */

import type { FlowRecord } from "@foundation/protocol";

export const IMG = "img::";
export const FILE = "file::";

const IMAGE_EXT = /\.(png|jpe?g|gif|webp|avif|svg|bmp)$/i;
const FILE_EXT = /\.(pdf|step|stp|stl|iges|igs|dxf|dwg|sldprt|sldasm|f3d|3mf|obj|glb|gltf|zip|xlsx?|docx?|csv|tsv|txt|md)$/i;

/** what kind of value a string is, read by its look alone */
export function cellKind(v: string): "image" | "file" | "link" | "text" {
  if (v.startsWith(IMG)) return "image";
  if (v.startsWith(FILE)) return "file";
  const s = v.trim();
  if (!/^https?:\/\/\S+$/i.test(s)) return "text";
  let path = "";
  try {
    path = new URL(s).pathname;
  } catch {
    return "text";
  }
  if (IMAGE_EXT.test(path)) return "image";
  if (FILE_EXT.test(path)) return "file";
  return "link";
}

const nameOf = (url: string) => {
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").pop() || "") || url;
  } catch {
    return url;
  }
};

/** a picture's or a file's parts: `img::name::src` → { name, src } */
export function partsOf(v: string): { name: string; src: string } | null {
  const head = v.startsWith(IMG) ? IMG : v.startsWith(FILE) ? FILE : null;
  if (!head) return null;
  const rest = v.slice(head.length);
  const at = rest.indexOf("::");
  return at < 0 ? null : { name: rest.slice(0, at) || "file", src: rest.slice(at + 2) };
}

/** the same page origin (a picture the page itself shows), or an address the page made (data:) */
function samePlace(pageUrl: string, src: string): boolean {
  if (/^data:image\//i.test(src)) return true;
  try {
    return new URL(src).origin === new URL(pageUrl).origin;
  } catch {
    return false;
  }
}

export interface Grabbed {
  mime: string;
  body: Buffer;
}

/** how many pictures one pull archives at most, and how large each may be */
export const MAX_PICTURES = 120;
export const MAX_PICTURE_BYTES = 4_000_000;

/**
 * Every cell of `rows` made into the vocabulary above: a picture's address (named by the page, or a bare one in a
 * CSV) fetched with `grab` and archived with `keep` (its `/files/<id>` then the src); a file's address a `file::`
 * cell; a picture `grab` can't fetch keeps its words. `known` remembers what was archived, so reading again
 * doesn't archive it twice.
 */
export async function richRows(
  rows: FlowRecord[],
  pageUrl: string,
  grab: (url: string) => Promise<Grabbed | null>,
  keep: (g: Grabbed, name: string) => Promise<string>,
  known: Map<string, string> = new Map(),
): Promise<{ rows: FlowRecord[]; pictures: number; files: number }> {
  let pictures = 0;
  let files = 0;
  let fetched = 0;
  const out: FlowRecord[] = [];
  for (const row of rows) {
    const next: FlowRecord = {};
    for (const [k, raw] of Object.entries(row)) {
      if (typeof raw !== "string") {
        next[k] = raw;
        continue;
      }
      const kind = cellKind(raw);
      if (kind === "file") {
        const p = partsOf(raw);
        next[k] = p ? raw : `${FILE}${nameOf(raw.trim())}::${raw.trim()}`;
        files++;
        continue;
      }
      if (kind !== "image") {
        next[k] = raw;
        continue;
      }
      const p = partsOf(raw) ?? { name: nameOf(raw.trim()), src: raw.trim() };
      if (p.src.startsWith("/files/")) {
        next[k] = `${IMG}${p.name}::${p.src}`;
        pictures++;
        continue;
      }
      let src = known.get(p.src);
      if (!src && fetched < MAX_PICTURES && samePlace(pageUrl, p.src)) {
        fetched++;
        const g = await grab(p.src).catch(() => null);
        if (g && g.body.length && g.body.length <= MAX_PICTURE_BYTES && /^image\//.test(g.mime)) {
          src = await keep(g, p.name).catch(() => undefined);
          if (src) known.set(p.src, src);
        }
      }
      if (src) {
        next[k] = `${IMG}${p.name}::${src}`;
        pictures++;
      } else next[k] = partsOf(raw) ? p.name : raw;
    }
    out.push(next);
  }
  return { rows: out, pictures, files };
}

/** a cell as a sample shows it before it's pulled: a picture or file by its name, with its kind */
export function sampleOf(v: string): string {
  const p = partsOf(v);
  if (!p) return v;
  return v.startsWith(IMG) ? `${IMG}${p.name}::` : v;
}
