/**
 * #/design: the backend seam's surfaces (M1), in day and night as the page is: the flowform server
 * switch (signed out, signed in, maintenance, update required), the gate screens, and the three
 * forms of "To be implemented".
 */
import { FlowformSwitchView, type FlowformSwitchViewProps } from "./ServerSwitch";
import { GateScreenView } from "./GateScreen";
import { GrayOut, ToBeImplemented, ToBeImplementedPane } from "./ToBeImplemented";
import { PRODUCTION_SERVER, LOCAL_SERVER_DEFAULT } from "./targets";
import { RoomStateView } from "./RoomState";
import type { RoomState } from "../flowform/roomBridge";
import type { Profile } from "./mapping";

const PROFILE: Profile = { id: "u1", name: "Ed Itor", email: "editor@flowform.test", avatarUrl: null, role: "member", server: LOCAL_SERVER_DEFAULT };
const BASE: FlowformSwitchViewProps = { open: true, still: true, current: PRODUCTION_SERVER, profile: null, gate: null, draft: "" };
const STATES: Array<{ label: string; props: Partial<FlowformSwitchViewProps> }> = [
  { label: "Closed · signed out", props: { open: false } },
  { label: "Signed out, production", props: {} },
  { label: "Signed in on a local flowform-server", props: { current: LOCAL_SERVER_DEFAULT, profile: PROFILE } },
  { label: "Server down: can't reach it", props: { current: LOCAL_SERVER_DEFAULT, profile: PROFILE, reachable: false } },
  { label: "Maintenance", props: { profile: PROFILE, gate: { kind: "maintenance" } } },
  { label: "Update required", props: { gate: { kind: "updateRequired", min: "2.2.0" } } },
];

const ROOM: RoomState = { status: "live", reason: null, retryInMs: null, detail: null, at: Date.now(), hadBoard: true };
const ROOMS: Array<{ label: string; state: Partial<RoomState>; role?: "admin" | "member" | "viewer"; pill?: boolean }> = [
  { label: "A room, live (read-only)", state: {}, role: "admin", pill: true },
  { label: "A room, reconnecting", state: { status: "reconnecting", retryInMs: 4000 }, role: "viewer", pill: true },
  { label: "A room, opening", state: { status: "syncing", hadBoard: false } },
  { label: "A room not migrated yet (409)", state: { status: "ended", reason: "notMigrated", hadBoard: false }, role: "member" },
];

export function BackendDemo() {
  return (
    <div className="update-demo server-switch-demo" data-backend-demo>
      {STATES.map((d, i) => (
        <div key={i} style={{ width: 360, position: "relative" }}>
          <div className="f-eyebrow update-demo-label">{d.label}</div>
          <FlowformSwitchView {...BASE} {...d.props} />
        </div>
      ))}
      <div style={{ width: 420, height: 320, position: "relative", overflow: "hidden" }}>
        <div className="f-eyebrow update-demo-label">A place: To be implemented</div>
        <ToBeImplemented surface="chat" inline />
      </div>
      {ROOMS.map((r) => (
        <div key={r.label} style={{ width: 420, height: r.pill ? 110 : 300, position: "relative", overflow: "hidden", transform: "translateZ(0)", ["--h-bar" as string]: "28px" }}>
          <div className="f-eyebrow update-demo-label">{r.label}</div>
          <RoomStateView state={{ ...ROOM, ...r.state }} name="Dev: every primitive kind" role={r.role} />
        </div>
      ))}
      <div style={{ width: 360, height: 220, position: "relative", transform: "translateZ(0)" }}>
        <div className="f-eyebrow update-demo-label">A pane</div>
        <ToBeImplementedPane surface="search" open onClose={() => {}} />
      </div>
      <div style={{ width: 260 }}>
        <div className="f-eyebrow update-demo-label">A control, grayed out</div>
        <GrayOut>
          <button type="button" className="f-pill is-primary">
            New grid
          </button>
        </GrayOut>
      </div>
      {(["maintenance", "updateRequired"] as const).map((k) => (
        <div key={k} style={{ width: 480, height: 300, position: "relative", transform: "translateZ(0)", overflow: "hidden" }}>
          <div className="f-eyebrow update-demo-label">{k === "maintenance" ? "Maintenance (503)" : "Update required (426)"}</div>
          <GateScreenView gate={k === "maintenance" ? { kind: "maintenance" } : { kind: "updateRequired", min: "2.2.0" }} server={PRODUCTION_SERVER} />
        </div>
      ))}
    </div>
  );
}
