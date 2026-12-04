/**
 * The store's sections as board records (sync/board.ts), pure so it's tested on its own.
 *
 * Schema 7 (protocol schema7.ts): a section may carry fields this client doesn't draw yet (`legacy`,
 * `flowform`, `frame`, `cell`, `split`, `stackIndex`). The store keeps them as they came from the
 * document (board.ts `pullSections` spreads the record), and a rewrite carries them over whole, so
 * moving or renaming a section never drops them. Fields the client owns are written from the store
 * alone (a host or parent removed here is removed there too); `virtual` is local and never written.
 */
import { keepUnknown, type GridTracks, type SectionDoc } from "@foundation/protocol";

/** the section fields the client writes from its own model */
const OWNED = ["id", "name", "c0", "r0", "c1", "r1", "host", "parent", "grid", "virtual"] as const;

export interface SectionLike {
  id: string;
  name: string;
  c0: number;
  r0: number;
  c1: number;
  r1: number;
  host?: string;
  parent?: string;
  virtual?: boolean;
}

export function toSectionDoc(s: SectionLike, grid?: GridTracks): SectionDoc {
  const doc: SectionDoc = { id: s.id, name: s.name, c0: s.c0, r0: s.r0, c1: s.c1, r1: s.r1 };
  if (s.host) doc.host = s.host;
  if (s.parent) doc.parent = s.parent;
  if (grid) doc.grid = grid;
  return keepUnknown(doc, s, OWNED);
}
