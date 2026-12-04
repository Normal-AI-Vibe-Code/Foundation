// A flowform-server room in the webview, read as a Foundation board (schema 7). flowform-server
// has no CORS, so the webview never talks to it: the Rust side holds the session and the socket
// (src-tauri/src/flowform/room.rs) and streams the room here on one raw-bytes channel. Each
// message is an ArrayBuffer whose first byte says what follows (service.rs `frame`):
//   0: a JSON event (status, welcome, peer)
//   1: a whole board from a NEW doc: the first sync, or the first after a reconnect. A board
//      migrated again has another Yjs history, so the doc of an earlier connection is thrown
//      away, never merged: whoever holds the board builds a fresh Y.Doc from this.
//   2: a live Yjs update, for the doc built from the last tag-1 frame
// Every update is Yjs update encoding v2: Y.applyUpdateV2 (Y.applyUpdate on these bytes throws
// nothing and leaves the doc empty).
//
// There is no write path: nothing here sends a document update, and the Rust side has no command
// that would. Presence (who's here, by name) is set when the room opens.
import * as Y from "yjs";
import type { ShellError } from "../backend/errors";

/** someone else in the room, as their presence says */
export interface RoomPeer {
  clientId: string;
  displayName: string | null;
  userId: string | null;
  viewedBoardId: string | null;
  /** in the peer's own coordinates (a Flowform canvas, for an Electron peer) */
  cursor: [number, number] | null;
  selected: number;
}

export type RoomStatus = "connecting" | "syncing" | "live" | "reconnecting" | "maintenance" | "ended" | "closed";
/** why a room ended for good */
export type EndReason = "notMigrated" | "notMember" | "unknownRoom" | "notABoard" | "gate";

export type RoomEvent =
  | { type: "status"; status: RoomStatus; detail: string | null; reason: EndReason | null; gate: ShellError | null; retryInMs: number | null }
  | { type: "welcome"; clientId: string; peers: RoomPeer[] }
  | { type: "synced"; update: Uint8Array }
  | { type: "update"; update: Uint8Array }
  | { type: "peer"; change: "joined" | "presence"; peer: RoomPeer }
  | { type: "peerLeft"; clientId: string };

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

/** A whole board (a tag-1 frame) as a new doc. */
export function boardDoc(update: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdateV2(doc, update, FLOWFORM_REMOTE);
  return doc;
}

/** where the room is, for the shell to draw */
export interface RoomState {
  status: RoomStatus;
  reason: EndReason | null;
  /** the next attempt, while reconnecting (ms after `at`) */
  retryInMs: number | null;
  detail: string | null;
  /** when this state began (Date.now()) */
  at: number;
  /** a board has arrived on this link at least once */
  hadBoard: boolean;
}

export interface RoomLinkHandlers {
  /** a whole board (each one replaces the last) */
  board(update: Uint8Array): void;
  /** a live update for the current board */
  update(update: Uint8Array): void;
  /** status or peers changed */
  changed(): void;
}

/** opens the Rust side's room, handing each channel message to `onMessage`; resolves to its closer */
export type OpenRoom = (server: string, room: string, displayName: string | null, onMessage: (message: ArrayBuffer) => void) => Promise<() => void>;

/** the desktop app's door: `flowform_open_room` with a raw-bytes Tauri channel */
export const tauriOpenRoom: OpenRoom = async (server, room, displayName, onMessage) => {
  const { invoke, Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<ArrayBuffer>();
  channel.onmessage = onMessage;
  // each open is its own stream: closing this one never closes the same room opened again after it
  const stream = await invoke<number>("flowform_open_room", { server, room, displayName, channel });
  return () => void invoke("flowform_close_room", { stream }).catch(() => {});
};

/**
 * One room's stream, from open to close. Whoever holds the board sets `handlers`; they can be
 * handed on (a new board after a reconnect is a new holder), so the link outlives a board.
 */
export class FlowformRoomLink {
  state: RoomState = { status: "connecting", reason: null, retryInMs: null, detail: null, at: Date.now(), hadBoard: false };
  readonly peers = new Map<string, RoomPeer>();
  handlers: RoomLinkHandlers | null = null;
  private closer: (() => void) | null = null;
  private closed = false;
  /** a whole board that arrived before anyone held the link */
  private pending: Uint8Array | null = null;

  constructor(
    public readonly server: string,
    public readonly room: string,
    displayName: string | null,
    open: OpenRoom = tauriOpenRoom,
    onError?: (e: unknown) => void,
  ) {
    open(server, room, displayName, (m) => this.receive(m))
      .then((close) => {
        if (this.closed) close();
        else this.closer = close;
      })
      .catch((e) => {
        this.setState({ status: "ended", reason: null, detail: e instanceof Error ? e.message : String(e) });
        onError?.(e);
      });
  }

  /** takes the board: the last whole board that arrived before, if any, comes at once */
  hold(handlers: RoomLinkHandlers) {
    this.handlers = handlers;
    if (this.pending) {
      const b = this.pending;
      this.pending = null;
      handlers.board(b);
    }
  }

  receive(message: ArrayBuffer | Uint8Array) {
    if (this.closed) return;
    const ev = parseFrame(message);
    if (!ev) return;
    switch (ev.type) {
      case "synced":
        this.state = { ...this.state, hadBoard: true };
        if (this.handlers) this.handlers.board(ev.update);
        else this.pending = ev.update;
        return;
      case "update":
        if (this.handlers) this.handlers.update(ev.update);
        return;
      case "status":
        // a new connection starts with nobody: the server's Welcome says who's there
        if (ev.status === "connecting") this.peers.clear();
        this.setState({ status: ev.status, reason: ev.reason ?? null, retryInMs: ev.retryInMs ?? null, detail: ev.detail ?? null });
        this.lastGate = ev.gate ?? null;
        return;
      case "welcome":
        this.peers.clear();
        for (const p of ev.peers) this.peers.set(p.clientId, p);
        break;
      case "peer":
        this.peers.set(ev.peer.clientId, ev.peer);
        break;
      case "peerLeft":
        this.peers.delete(ev.clientId);
        break;
    }
    this.handlers?.changed();
  }

  /** the refusal that ended the room (update required, signed out), if any */
  lastGate: ShellError | null = null;

  private setState(next: Partial<RoomState>) {
    this.state = { ...this.state, ...next, at: Date.now() };
    this.handlers?.changed();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.handlers = null;
    this.closer?.();
  }
}
