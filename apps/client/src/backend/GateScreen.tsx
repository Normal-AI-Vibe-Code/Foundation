/**
 * The two states that stop the shell (M1), drawn over everything: flowform-server refuses this
 * client as too old (426, `x-flowform-min-client-version`), or is in maintenance (503 with
 * `x-flowform-maintenance: 1`). Maintenance checks again every 30 seconds on its own and lifts when
 * the server answers. Signed out is the sign-in page (App.tsx), not a screen here.
 * `GateScreenView` is presentational, for #/design.
 */
import { useEffect, useState } from "react";
import { session } from ".";
import { checkForUpdate } from "../update/updater";
import { clearGate, useShellState, type Gate } from "./gates";
import { currentServer } from "./targets";
import { ServerSwitch } from "./ServerSwitch";
import "./backend.css";

const RETRY_MS = 30_000;

export function GateScreenView({ gate, server, busy, onRetry, onUpdate }: { gate: Gate; server: string; busy?: boolean; onRetry?: () => void; onUpdate?: () => void }) {
  const where = server.replace(/^https?:\/\//, "");
  return (
    <div className="gate-screen" role="alertdialog" aria-labelledby="gate-title" data-gate={gate.kind}>
      <div className="gate-card">
        <span className="f-eyebrow">{where}</span>
        {gate.kind === "updateRequired" ? (
          <>
            <h1 id="gate-title">Update Foundation</h1>
            <p>
              This copy of Foundation is older than {where} accepts{gate.min ? ` (it needs ${gate.min} or newer)` : ""}. Update it to carry on; your work is on the server.
            </p>
          </>
        ) : (
          <>
            <h1 id="gate-title">Down for maintenance</h1>
            <p>{where} is being updated. Foundation checks again every 30 seconds and carries on when it's back.</p>
          </>
        )}
        <div className="gate-actions">
          {gate.kind === "updateRequired" && (
            <button type="button" className="f-pill is-primary" onClick={onUpdate}>
              Check for updates
            </button>
          )}
          <button type="button" className="f-pill" disabled={busy} onClick={onRetry}>
            {busy ? "Checking…" : "Try again"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function GateScreen() {
  const { gate } = useShellState();
  const [busy, setBusy] = useState(false);
  const retry = async () => {
    setBusy(true);
    try {
      await session();
      clearGate();
    } catch {
      /* still refused: the gate stays (session() reported it again) */
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => {
    if (gate?.kind !== "maintenance") return;
    const t = setInterval(() => void retry(), RETRY_MS);
    return () => clearInterval(t);
  }, [gate?.kind]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!gate) return null;
  return (
    <>
      <GateScreenView gate={gate} server={currentServer()} busy={busy} onRetry={() => void retry()} onUpdate={() => void checkForUpdate(true)} />
      {/* another server is a way out of either */}
      <div style={{ position: "fixed", zIndex: 901, inset: "auto 0 0 auto" }}>
        <ServerSwitch day />
      </div>
    </>
  );
}
