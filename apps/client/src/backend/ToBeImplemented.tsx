/**
 * How a surface with no flowform-server backend looks (owner decision, M1): grayed out and labelled
 * "To be implemented", never removed. Three forms:
 *  - `ToBeImplemented`: the surface's whole place (Today, ChatForm, a Settings tab, a room);
 *  - `ToBeImplementedPane`: a side pane (search, the agent session, agents, tools), at the right;
 *  - `GrayOut`: wraps any control or block that stays visible but can't be used.
 * On tokens only (backend.css); shown on #/design.
 */
import type { ReactNode } from "react";
import { TO_BE_IMPLEMENTED } from "./errors";
import { SURFACES, type Surface, type SurfaceId } from "./surfaces";
import "./backend.css";

function surfaceOf(surface: SurfaceId | Surface): Surface {
  return typeof surface === "string" ? SURFACES[surface] : surface;
}

export function TbiBadge() {
  return <span className="tbi-badge">{TO_BE_IMPLEMENTED}</span>;
}

export function ToBeImplemented({ surface, title, children, inline = false }: { surface: SurfaceId | Surface; title?: string; children?: ReactNode; inline?: boolean }) {
  const s = surfaceOf(surface);
  return (
    <section className={`tbi-surface${inline ? " is-inline" : ""}`} aria-label={`${title ?? s.name}: ${TO_BE_IMPLEMENTED}`} data-tbi={typeof surface === "string" ? surface : s.name}>
      <div className="tbi-card">
        <TbiBadge />
        <h2 className="tbi-title">{title ?? s.name}</h2>
        <p className="tbi-detail">
          {s.detail}
          {s.milestone && <span className="tbi-milestone"> Planned: {s.milestone}.</span>}
        </p>
        {children && <div className="tbi-actions">{children}</div>}
      </div>
    </section>
  );
}

export function ToBeImplementedPane({ surface, open, onClose }: { surface: SurfaceId; open: boolean; onClose: () => void }) {
  if (!open) return null;
  const s = SURFACES[surface];
  return (
    <aside className="tbi-pane f-glass" aria-label={`${s.name}: ${TO_BE_IMPLEMENTED}`} data-tbi={surface}>
      <header className="tbi-pane-head">
        <span className="f-eyebrow">{s.name}</span>
        <button type="button" className="tbi-close" aria-label="Close" onClick={onClose}>
          ×
        </button>
      </header>
      <TbiBadge />
      <p className="tbi-detail">{s.detail}</p>
    </aside>
  );
}

/** a control or block that stays where it is, grayed out, labelled, and inert */
export function GrayOut({ children, label = TO_BE_IMPLEMENTED }: { children: ReactNode; label?: string }) {
  return (
    <div className="tbi-grayout" data-tip={label} aria-disabled="true">
      <div className="tbi-grayout-body" inert>
        {children}
      </div>
      <TbiBadge />
    </div>
  );
}
