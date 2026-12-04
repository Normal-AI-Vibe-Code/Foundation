/**
 * What a grid's place shows in M1: the board list is flowform-server's rooms (`GET /rooms`), and
 * opening one is a placeholder until room sync (M2) draws it. It says which room, and your role.
 */
import type { BoardRow } from "../lib/grids";
import { setUi } from "../state/ui";
import { ToBeImplemented } from "./ToBeImplemented";
import { SURFACES } from "./surfaces";

const ROLE: Record<BoardRow["role"], string> = { admin: "Owner", member: "Editor", viewer: "Viewer" };

export function RoomPlaceholder({ space, rooms }: { space: BoardRow | null; rooms: number }) {
  if (!space)
    return (
      <ToBeImplemented surface={{ name: "Pick a room", detail: rooms ? `You have ${rooms} room${rooms === 1 ? "" : "s"} on this server. Pick one from the board list.` : "No rooms on this server yet, or the list hasn't loaded." }}>
        <button type="button" className="f-pill" onClick={() => setUi({ pane: true, paneView: "spaces" })}>
          Open the board list
        </button>
      </ToBeImplemented>
    );
  return (
    <ToBeImplemented surface="room" title={space.name}>
      <span className="server-switch-tag" data-room-role>
        {ROLE[space.role]}
      </span>
      <code data-room-id>{space.id}</code>
      <span className="tbi-detail">{SURFACES.room.milestone}</span>
    </ToBeImplemented>
  );
}
