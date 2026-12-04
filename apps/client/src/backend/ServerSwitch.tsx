/**
 * The server switch, for flowform-server (it replaces Josh's, which started his Node server): a pill
 * with the server this app talks to and whether you're signed in; pressed, a panel with who's signed
 * in (from /auth/me), Sign out, and the targets: Production, Local (a flowform-server on this
 * computer, for development), or another address. Picking one reloads the page: the session is per
 * server. Same places and classes as Josh's switch (server.css): the corner before sign-in, the
 * side menu's foot after. `FlowformSwitchView` is presentational, for #/design.
 */
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "motion/react";
import { springs } from "@foundation/ui";
import { useUi } from "../state/ui";
import { logout } from "../lib/api";
import { watchReachability } from ".";
import { useShellState, type Gate } from "./gates";
import type { Profile } from "./mapping";
import { chooseServer, currentServer, originOf, targetOf, targets } from "./targets";
import "../server/server.css";
import "./backend.css";

const short = (url: string) => url.replace(/^https?:\/\//, "").replace(/\/$/, "");
const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

export function pillWord(profile: Profile | null, gate: Gate | null, reachable: boolean | null = null): { tone: "ok" | "warn" | "bad"; word: string } {
  if (gate?.kind === "updateRequired") return { tone: "bad", word: "Update required" };
  if (gate?.kind === "maintenance") return { tone: "warn", word: "Maintenance" };
  // signed in is the session; whether the server is up is the last ping
  if (reachable === false) return { tone: "bad", word: profile ? "Signed in · can't reach the server" : "Can't reach the server" };
  return profile ? { tone: "ok", word: "Signed in" } : { tone: "warn", word: "Signed out" };
}

export interface FlowformSwitchViewProps {
  open: boolean;
  current: string;
  profile: Profile | null;
  gate: Gate | null;
  /** the server answered its last ping (false: down or unreachable) */
  reachable?: boolean | null;
  /** drawn into the side menu (inline) instead of rising from the corner */
  host?: HTMLElement | null;
  still?: boolean;
  draft: string;
  error?: string | null;
  busy?: boolean;
  onToggle?: () => void;
  onUse?: (url: string) => void;
  onDraft?: (v: string) => void;
  onSignOut?: () => void;
}

export function FlowformSwitchView(p: FlowformSwitchViewProps) {
  const pill = pillWord(p.profile, p.gate, p.reachable ?? null);
  const now = targetOf(p.current);
  const list = targets();
  const inline = p.host !== undefined;
  const panel = (
    <section className={`server-switch-panel${inline ? " is-inline" : " f-glass"}`} role="region" aria-label="Server" id="server-switch-panel" data-ff-switch>
      <header className="server-switch-head">
        <span className="f-eyebrow">flowform-server</span>
        <span className="server-switch-now">
          <i className="server-switch-dot" data-tone={pill.tone} />
          <code>{short(p.current)}</code>
          <span data-ff-state>{pill.word}</span>
        </span>
      </header>
      {p.reachable === false && (
        <p className="server-switch-lede" role="alert" data-ff-unreachable>
          {short(p.current)} isn't answering. Boards stay as they were and reconnect when it's back.
        </p>
      )}

      {p.profile && (
        <div className="ff-switch-profile" data-ff-profile>
          <span className="ff-switch-avatar" style={{ background: "var(--accent)" }}>
            {p.profile.avatarUrl ? <img src={p.profile.avatarUrl} alt="" referrerPolicy="no-referrer" /> : initials(p.profile.name)}
          </span>
          <span className="ff-switch-who">
            <b>{p.profile.name}</b>
            <span>
              {p.profile.email} · {p.profile.role}
            </span>
          </span>
          <button type="button" className="f-pill" disabled={p.busy} onClick={p.onSignOut} data-ff-signout>
            Sign out
          </button>
        </div>
      )}

      <div className="ff-switch-targets" role="list">
        {[...list, ...(now.id === "custom" ? [now] : [])].map((t) => {
          const inUse = t.url === p.current;
          return (
            <div key={t.id} className="ff-switch-target" role="listitem" data-current={inUse || undefined}>
              <strong>{t.label}</strong>
              <code>{short(t.url)}</code>
              <small>{t.note}</small>
              {inUse ? (
                <span className="server-switch-tag">In use</span>
              ) : (
                <button type="button" className="f-pill" onClick={() => p.onUse?.(t.url)}>
                  Use
                </button>
              )}
            </div>
          );
        })}
      </div>

      <form
        className="ff-switch-custom"
        onSubmit={(e) => {
          e.preventDefault();
          p.onUse?.(p.draft);
        }}
      >
        <input className="f-input" value={p.draft} placeholder="http://127.0.0.1:1234" aria-label="Another flowform-server" spellCheck={false} onChange={(e) => p.onDraft?.(e.target.value)} />
        <button type="submit" className="f-pill" disabled={!p.draft.trim()}>
          Use
        </button>
      </form>
      {p.error && <p className="server-switch-lede" role="alert">{p.error}</p>}
    </section>
  );

  const body = p.still ? (
    p.open && panel
  ) : (
    <AnimatePresence initial={false}>
      {p.open && (
        <motion.div
          key="panel"
          className={inline ? "server-switch-inline" : "server-switch-lift f-paper"}
          initial={inline ? { height: 0, opacity: 0 } : { opacity: 0, y: 10, scale: 0.96 }}
          animate={inline ? { height: "auto", opacity: 1 } : { opacity: 1, y: 0, scale: 1 }}
          exit={inline ? { height: 0, opacity: 0, transition: { duration: 0.16 } } : { opacity: 0, y: 6, scale: 0.98, transition: { duration: 0.14 } }}
          transition={{ type: "spring", ...(inline ? springs.camera : springs.pop) }}
        >
          {panel}
        </motion.div>
      )}
    </AnimatePresence>
  );

  return (
    <div className="server-switch" data-open={p.open || undefined} data-still={p.still || undefined} data-inline={inline || undefined}>
      {inline ? (p.host ? createPortal(body, p.host) : null) : body}
      <button type="button" className="server-switch-pill f-glass" aria-expanded={p.open} aria-controls="server-switch-panel" data-tip={p.open ? undefined : "The flowform-server this app uses, and who's signed in"} onClick={p.onToggle}>
        <i className="server-switch-dot" data-tone={pill.tone} />
        <span className="server-switch-addr">{short(p.current)}</span>
        <span className="server-switch-caret" aria-hidden>
          {p.open ? "▾" : "▴"}
        </span>
      </button>
    </div>
  );
}

/** the switch itself: same props as Josh's ServerSwitch, so its call sites only change their import */
export function ServerSwitch({ day = false, where = "corner", host }: { day?: boolean; where?: "corner" | "bar" | "pane"; host?: HTMLElement | null }) {
  const ui = useUi();
  const { profile, gate, reachable } = useShellState();
  useEffect(() => watchReachability(), []);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const current = currentServer();
  return (
    <div className={`server-switch-place${where === "bar" ? " is-bar" : ""}${where === "pane" ? " is-pane" : ""}${day ? " f-day" : ""}`} style={where === "corner" ? { right: 16 + (!day && ui.search ? ui.searchW : 0) } : undefined} data-server-where={where}>
      <FlowformSwitchView
        open={open}
        current={current}
        profile={profile}
        gate={gate}
        reachable={reachable}
        host={host}
        draft={draft}
        error={error}
        busy={busy}
        onToggle={() => setOpen((o) => !o)}
        onDraft={setDraft}
        onUse={(url) => {
          if (!originOf(url)) return setError("That isn't a server address (https://… or http://…).");
          chooseServer(url);
        }}
        onSignOut={async () => {
          setBusy(true);
          try {
            await logout();
          } finally {
            window.location.reload();
          }
        }}
      />
    </div>
  );
}
