/**
 * A room on the canvas (M2): the board itself is Josh's grid, drawn from the room's Foundation
 * board (sync/board.ts, read-only through the Rust bridge). This draws what the grid can't say:
 *  - before the first board arrives: "Opening <room>…" (and the retry, if the server is away);
 *  - a room that can't be read: not migrated on this server yet (409), not a member (403), no
 *    such room (404), or a server that doesn't serve boards: a card in the room's place;
 *  - once a board is there: a small pill on the canvas, "Read-only", with Live, Reconnecting in
 *    Ns or Maintenance. A reconnect brings a whole new board; the old one stays on screen until it
 *    comes.
 * No room picked: the M1 card that points at the board list. On tokens (backend.css); #/design.
 */
import { useEffect, useState } from "react";
import type { BoardRow } from "../lib/grids";
import type { RoomState as LinkState } from "../flowform/roomBridge";
import { roomView } from "./roomView";
import { useBoardTick } from "../shell/Presence";
import { setUi } from "../state/ui";
import { ToBeImplemented } from "./ToBeImplemented";
import "./backend.css";

const ROLE: Record<BoardRow["role"], string> = { admin: "Owner", member: "Editor", viewer: "Viewer" };

export function RoomStateView({ state, name, role }: { state: LinkState; name: string; role?: BoardRow["role"] }) {
  const v = roomView(state, name);
  if (!v) return null;
  if (v.kind === "pill")
    return (
      <div className="room-pill f-glass" role="status" data-room-status={state.status} data-room-tone={v.tone}>
        <i className="server-switch-dot" data-tone={v.tone} />
        <span className="room-pill-word">{v.word}</span>
        <span className="room-pill-sep" aria-hidden>
          ·
        </span>
        <span className="room-pill-ro" data-tip="Editing boards on flowform-server comes in a later version">
          Read-only
        </span>
        {role && (
          <span className="server-switch-tag" data-room-role>
            {ROLE[role]}
          </span>
        )}
      </div>
    );
  return (
    <section className="room-state" role="status" aria-live="polite" data-room-state={state.reason ?? state.status} data-room-tone={v.tone}>
      <div className="room-state-card">
        <span className="f-eyebrow">{name}</span>
        <h2 className="room-state-title">{v.title}</h2>
        <p className="room-state-detail">{v.detail}</p>
        {role && (
          <span className="server-switch-tag" data-room-role>
            {ROLE[role]}
          </span>
        )}
        {v.tone === "stop" && (
          <button type="button" className="f-pill" onClick={() => setUi({ pane: true, paneView: "spaces" })}>
            Open the board list
          </button>
        )}
      </div>
    </section>
  );
}

export function RoomState({ space, rooms }: { space: BoardRow | null; rooms: number }) {
  const board = useBoardTick();
  // the retry countdown moves on its own
  const [, tick] = useState(0);
  const state = board && space && board.boardId === space.id ? board.roomState() : null;
  useEffect(() => {
    if (state?.status !== "reconnecting") return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [state?.status]);
  if (!space)
    return (
      <ToBeImplemented surface={{ name: "Pick a room", detail: rooms ? `You have ${rooms} room${rooms === 1 ? "" : "s"} on this server. Pick one from the board list.` : "No rooms on this server yet, or the list hasn't loaded." }}>
        <button type="button" className="f-pill" onClick={() => setUi({ pane: true, paneView: "spaces" })}>
          Open the board list
        </button>
      </ToBeImplemented>
    );
  if (!state) return null;
  return <RoomStateView state={state} name={space.name} role={space.role} />;
}
