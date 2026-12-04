// Content-free summaries of a Yjs document, the webview twin of
// src-tauri/src/flowform/summary.rs: root names with their live map entries
// and sequence length, and the client ids an update carries. Never reads values.
import * as Y from "yjs";

export interface RootSummary {
  name: string;
  /** Live (not deleted) map entries. */
  entries: number;
  /** Sequence length (array items or text characters). */
  length: number;
}

/** Roots sorted by name (byte order, as Rust sorts). */
export function summariseRoots(doc: Y.Doc): RootSummary[] {
  return [...doc.share.entries()]
    .map(([name, type]) => ({
      name,
      entries: [...type._map.values()].filter((item) => !item.deleted).length,
      length: type._length,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** How many clients a v2 update carries and the widest client id. */
export function clientIdsInUpdateV2(update: Uint8Array): { clients: number; widest: number } {
  const ids = [...Y.decodeStateVector(Y.encodeStateVectorFromUpdateV2(update)).keys()];
  return { clients: ids.length, widest: ids.reduce((max, id) => Math.max(max, id), 0) };
}
