// A flowform-server room in the webview (M0-D spike). flowform-server has no
// CORS, so the webview never talks to it: the Tauri side signs in, holds the
// session token and the socket (src-tauri/src/flowform), and streams the
// room's Yjs updates here over a channel. Every update is Yjs update
// encoding v2, so it is applied with Y.applyUpdateV2. Nothing imports this
// yet; M1 wires it into the board.
import * as Y from "yjs";

export type RoomEvent =
  | { type: "status"; status: string; detail: string | null }
  | { type: "welcome"; clientId: string; peers: number }
  | { type: "synced"; update: number[] }
  | { type: "update"; update: number[] }
  | { type: "peer"; change: "joined" | "presence" | "left"; clientId: string };

/** The transaction origin of updates that came from flowform-server. */
export const FLOWFORM_REMOTE = Symbol("flowform-server");

/** Signs in to a flowform-server in the system browser; the token stays in Rust. */
export async function signInToFlowform(server: string, loginHint?: string): Promise<void> {
  const { invoke } = await import("@tauri-apps/api/core");
  await invoke("flowform_sign_in", { server, loginHint: loginHint ?? null });
}

/** Opens a room read-only into `doc`. Resolves to a function that closes it. */
export async function openFlowformRoom(
  room: string,
  doc: Y.Doc,
  onEvent?: (event: RoomEvent) => void,
): Promise<() => Promise<void>> {
  const { invoke, Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<RoomEvent>();
  channel.onmessage = (event) => {
    if (event.type === "synced" || event.type === "update") {
      Y.applyUpdateV2(doc, Uint8Array.from(event.update), FLOWFORM_REMOTE);
    }
    onEvent?.(event);
  };
  await invoke("flowform_open_room", { room, channel });
  return () => invoke("flowform_close_room", { room });
}
