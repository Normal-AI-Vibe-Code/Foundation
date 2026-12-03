/**
 * One card for a file, whichever door it came in by (2026-12-02, Josh: "the image that the agent created was
 * fundamentally different than the image I asked it to copy … we should have the same image framework and remove
 * the other"). A picture is an image card (`kind: "media"`, the card a person's drop makes); anything else is a
 * file card (`panel: "file"`: CAD in 3D, documents searchable). Every server path that lays a file on a grid asks
 * here, and boards that already hold a picture as a file card are moved onto the image card once
 * (`imageFileCardsToMedia`, at start), so a grid has one kind of picture.
 */

import type * as Y from "yjs";
import { boardMaps, type MediaDoc, type ObjectDoc, type PanelDoc } from "@foundation/protocol";
import { editBoard, getBoard, listBoards } from "./boards.ts";
import { imageSize } from "./construct.ts";
import { fileBytesSync, isCad, type FileRow } from "./files.ts";

/** the pictures a browser shows as an <img>, so an image card can hold them (SVG too: it is drawn, not run, in an img) */
export const isPictureMime = (mime: string | null | undefined) => /^image\/(png|jpe?g|gif|webp|avif|svg\+xml|bmp)$/i.test(mime ?? "");

/** a JPEG's EXIF orientation (1 when it says none): 5–8 are turned a quarter, so the picture is shown tall where its pixels are wide */
function jpegOrientation(b: Buffer): number {
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8) return 1;
  let i = 2;
  while (i + 4 < b.length) {
    if (b[i] !== 0xff) return 1;
    const marker = b[i + 1];
    const len = b.readUInt16BE(i + 2);
    if (marker === 0xe1 && b.toString("latin1", i + 4, i + 8) === "Exif") {
      const t = i + 10;
      const le = b.toString("latin1", t, t + 2) === "II";
      const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o));
      const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o));
      if (t + 8 > b.length) return 1;
      const ifd = t + u32(t + 4);
      if (ifd + 2 > b.length) return 1;
      const n = u16(ifd);
      for (let k = 0; k < n; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 10 > b.length) return 1;
        if (u16(e) === 0x0112) return u16(e + 8) || 1;
      }
      return 1;
    }
    if (marker === 0xda) return 1; // the pixels begin: no EXIF before them
    i += 2 + len;
  }
  return 1;
}

/** a picture's size as people see it (a phone's portrait JPEG is tall), or null when its header can't say */
export function pictureSize(body: Buffer): { w: number; h: number } | null {
  const s = imageSize(body);
  if (!s || !s.w || !s.h) return null;
  return jpegOrientation(body) >= 5 ? { w: s.h, h: s.w } : s;
}

/** a stored file's picture size: from its row when the upload knew it, else from its bytes */
export function storedPictureSize(file: Pick<FileRow, "id" | "width" | "height">): { w: number; h: number } | null {
  if (file.width && file.height) return { w: file.width, h: file.height };
  const got = fileBytesSync(file.id);
  return got ? pictureSize(got.body) : null;
}

type Base = Pick<PanelDoc, "id" | "sectionId" | "x" | "y" | "float" | "bornAt"> & { createdBy?: string };

/**
 * The card a file lands as: a picture as an image card, `w` wide at its own shape; anything else as a file card.
 * `size` is the picture's when the caller has it already (it read the bytes).
 */
export function cardForFile(base: Base, file: Pick<FileRow, "id" | "name" | "mime"> & Partial<Pick<FileRow, "width" | "height">>, opts: { size?: { w: number; h: number } | null; w?: number; name?: string } = {}): MediaDoc | PanelDoc {
  const name = opts.name || file.name;
  if (isPictureMime(file.mime)) {
    const size = opts.size ?? storedPictureSize({ id: file.id, width: file.width ?? null, height: file.height ?? null });
    const w = opts.w ?? 440;
    const h = size ? Math.max(40, Math.round((w * size.h) / size.w)) : Math.round(w * 0.75);
    return { ...base, kind: "media", name, w, h, src: `/files/${file.id}`, media: "image", autoplay: false, muted: true };
  }
  const cad = isCad(name);
  return { ...base, kind: "panel", panel: "file", name, w: cad ? 460 : 420, h: cad ? 380 : 340, fileId: file.id, mime: file.mime, ports: [] };
}

/** the file id an image card shows, when it is one of this server's files */
export const mediaFileId = (m: Pick<MediaDoc, "src">) => /^\/files\/([\w-]+)$/.exec(m.src)?.[1];

/**
 * A grid's pictures that are file cards, made image cards: the same id, section, place and name, so wires, focus
 * and the timeline still find them. A file card still uploading (no file yet) or wired is left as it is. Returns how
 * many it moved.
 */
export function imageFileCardsToMediaIn(doc: Y.Doc, mimeOf: (fileId: string) => (Pick<FileRow, "id" | "name" | "mime" | "width" | "height"> | undefined)): number {
  const m = boardMaps(doc);
  const wired = new Set<string>();
  for (const l of m.links.values()) {
    wired.add(l.from.panel);
    wired.add(l.to.panel);
  }
  let moved = 0;
  for (const o of [...m.objects.values()] as ObjectDoc[]) {
    if (o.kind !== "panel" || o.panel !== "file" || !o.fileId || wired.has(o.id)) continue;
    const file = mimeOf(o.fileId);
    if (!file || !isPictureMime(file.mime ?? o.mime)) continue;
    const card = cardForFile({ id: o.id, sectionId: o.sectionId, x: o.x, y: o.y, float: o.float, bornAt: o.bornAt, ...(o.createdBy ? { createdBy: o.createdBy } : {}) }, file, { name: o.name, w: Math.max(120, Math.min(o.w, 640)) });
    m.objects.set(o.id, { ...card, ...(o.pinned ? { pinned: true } : {}), ...(o.folded ? { folded: true } : {}) });
    moved++;
  }
  return moved;
}

/** every grid's, once at start (idempotent: a grid with none is not written) */
export function imageFileCardsToMedia(fileRow: (id: string) => FileRow | undefined): number {
  let moved = 0;
  for (const b of listBoards()) {
    const m = boardMaps(getBoard(b.id).doc);
    const any = [...m.objects.values()].some((o) => o.kind === "panel" && o.panel === "file" && o.fileId && isPictureMime(fileRow(o.fileId)?.mime));
    if (!any) continue;
    editBoard(b.id, "migrate", (doc) => {
      moved += imageFileCardsToMediaIn(doc, fileRow);
    });
  }
  return moved;
}
