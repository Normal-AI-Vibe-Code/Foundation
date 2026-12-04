/** What a room's place shows for its link's state (RoomState.tsx draws it; pure, so it's tested alone). */
import type { RoomState as LinkState } from "../flowform/roomBridge";

/** what a room's place shows for a link state: a card (no board to show) or a pill (over the board) */
export function roomView(state: LinkState, name: string): { kind: "card"; tone: "wait" | "stop"; title: string; detail: string } | { kind: "pill"; tone: "ok" | "warn"; word: string } | null {
  if (state.status === "ended" || state.status === "closed") {
    switch (state.reason) {
      case "notMigrated":
        return { kind: "card", tone: "stop", title: "Not available yet", detail: `${name} hasn't been moved to the new board format on this server yet. It opens here once it has; until then it's in the Flowform app.` };
      case "notMember":
        return { kind: "card", tone: "stop", title: "You're not in this room", detail: "Ask someone in it to add you." };
      case "unknownRoom":
        return { kind: "card", tone: "stop", title: "This room isn't there", detail: "It may have been deleted, or it's on another server." };
      case "notABoard":
        return { kind: "card", tone: "stop", title: "This server doesn't serve boards yet", detail: "It answered with a Flowform document, not a Foundation board, so nothing is drawn. Pick a newer server." };
      case "gate":
        // update required or signed out: the whole shell says so (GateScreen, the sign-in page)
        return null;
      default:
        return state.status === "closed" ? null : { kind: "card", tone: "stop", title: "Couldn't open this room", detail: state.detail ?? "Try again from the board list." };
    }
  }
  const retry = state.status === "reconnecting" && state.retryInMs !== null ? Math.max(0, Math.ceil((state.at + state.retryInMs - Date.now()) / 1000)) : null;
  if (!state.hadBoard) {
    if (state.status === "maintenance") return { kind: "card", tone: "wait", title: "Down for maintenance", detail: `${name} opens when the server is back.` };
    if (state.status === "reconnecting") return { kind: "card", tone: "wait", title: `Opening ${name}…`, detail: retry ? `Can't reach the server. Trying again in ${retry} s.` : "Can't reach the server. Trying again." };
    return { kind: "card", tone: "wait", title: `Opening ${name}…`, detail: "Fetching the board from flowform-server." };
  }
  if (state.status === "live") return { kind: "pill", tone: "ok", word: "Live" };
  if (state.status === "maintenance") return { kind: "pill", tone: "warn", word: "Maintenance" };
  if (state.status === "reconnecting") return { kind: "pill", tone: "warn", word: retry ? `Reconnecting in ${retry} s` : "Reconnecting…" };
  return { kind: "pill", tone: "warn", word: "Reconnecting…" };
}
