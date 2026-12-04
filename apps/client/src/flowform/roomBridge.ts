// A flowform-server room in the webview. flowform-server has no CORS, so the
// webview never talks to it: the Rust side holds the session and the socket
// (src-tauri/src/flowform) and streams the room here on one raw-bytes channel.
// Each message is an ArrayBuffer whose first byte says what follows
// (src-tauri/src/flowform/service.rs `frame`):
//   0: a JSON event (status, welcome, peer)
//   1: the initial sync's Yjs update, 2: a live Yjs update
// Every update is Yjs update encoding v2, so it is applied with Y.applyUpdateV2
// (Y.applyUpdate on these bytes throws nothing and leaves the doc empty).
// M1 opens no room (the board list's rooms are placeholders); M2 wires this into the board.
import * as Y from "yjs";
import type { ShellError } from "../backend/errors";

export type RoomEvent =
  | { type: "status"; status: string; detail: string | null; gate: ShellError | null }
  | { type: "welcome"; clientId: string; peers: number }
  | { type: "synced"; update: Uint8Array }
  | { type: "update"; update: Uint8Array }
  | { type: "peer"; change: "joined" | "presence" | "left"; clientId: string };

export const FRAME_EVENT = 0;
export const FRAME_SYNCED = 1;
export const FRAME_UPDATE = 2;

/** The transaction origin of updates that came from flowform-server. */
export const FLOWFORM_REMOTE = Symbol("flowform-server");

/** One channel message as a room event; null for a frame this build doesn't know. */
export function parseFrame(message: ArrayBuffer | Uint8Array): RoomEvent | null {
  const bytes = message instanceof Uint8Array ? message : new Uint8Array(message);
  if (bytes.length === 0) return null;
  const body = bytes.subarray(1);
  switch (bytes[0]) {
    case FRAME_SYNCED:
      return { type: "synced", update: body };
    case FRAME_UPDATE:
      return { type: "update", update: body };
    case FRAME_EVENT:
      try {
        return JSON.parse(new TextDecoder().decode(body)) as RoomEvent;
      } catch {
        return null;
      }
    default:
      return null;
  }
}

/** Applies a frame to `doc` (updates only) and returns its event. */
export function applyFrame(doc: Y.Doc, message: ArrayBuffer | Uint8Array): RoomEvent | null {
  const event = parseFrame(message);
  if (event && (event.type === "synced" || event.type === "update")) Y.applyUpdateV2(doc, event.update, FLOWFORM_REMOTE);
  return event;
}

/** Opens a room read-only into `doc` on `server`. Resolves to a function that closes it. */
export async function openFlowformRoom(server: string, room: string, doc: Y.Doc, onEvent?: (event: RoomEvent) => void): Promise<() => Promise<void>> {
  const { invoke, Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = (message) => {
    const event = applyFrame(doc, message);
    if (event) onEvent?.(event);
  };
  await invoke("flowform_open_room", { server, room, channel });
  return () => invoke("flowform_close_room", { room });
}
