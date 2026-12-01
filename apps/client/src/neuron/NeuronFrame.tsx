/**
 * The neuron view, drawn (2026-11-30; the model is neuron/model.ts, the live wiring NeuronView.tsx).
 *
 * The subject sits in the middle. Its council stands over it. What flows in comes from the left and what flows
 * out leaves to the right, one lane per wire, tinted by the type of data on it (DESIGN §5.1.7), with packets
 * moving only while its source holds a value. Under the wired lanes, each side says what isn't wired yet: ports
 * with nothing on them, the systems its cards reach beyond Foundation, the lists those could give (each can be
 * pulled into a table, or taken as CSV), and the address other programs reach the grid at. Its console runs along
 * the bottom: what happened here, newest last.
 *
 * Presentational: it holds no board. `#/design` draws it from a made-up model.
 */

import "./neuron.css";
import type { Outlet } from "@foundation/protocol";
import { toneOf } from "../shell/ports";
import { peek } from "../shell/flowPeek";
import type { NeuronEnd, NeuronLane, NeuronModel, NeuronSubject, NeuronSystem } from "./model";

export interface OutletsState {
  state: "loading" | "ok";
  outlets: Outlet[];
  why?: string;
}
export interface LaneWork {
  kind: "idle" | "working" | "error" | "ok" | "empty";
  text?: string;
}
export interface ConsoleLine {
  id: string;
  at: number;
  who: string;
  /** a person, an agent, or the system */
  by: "person" | "agent" | "system";
  text: string;
  bad?: boolean;
}
export interface NeuronCrumb {
  label: string;
  subject: NeuronSubject;
}

export interface NeuronFrameProps {
  model: NeuronModel;
  /** the way up and down: the grid, the section, the card */
  crumbs?: NeuronCrumb[];
  /** the council over the subject (CouncilView, inline) */
  council?: React.ReactNode;
  /** the subject's own picture, when it has one (a page's kept picture) */
  portrait?: React.ReactNode;
  /** what each system card could give, by card id */
  outlets?: Record<string, OutletsState>;
  /** what the far end of a lane is doing with it (the server's word on a fed table) */
  work?: (lane: NeuronLane) => LaneWork | undefined;
  console?: { state: "loading" | "ok" | "error" | "off"; lines: ConsoleLine[]; why?: string };
  /** the grid's address for other programs; null: not shown (a viewer, or no server address) */
  mcp?: { all: string; code: string } | null;
  canWrite?: boolean;
  /** an outlet being pulled or fetched now: `${card}:${outlet}` */
  busy?: string | null;
  onClose?: () => void;
  onSubject?: (s: NeuronSubject) => void;
  /** go to a card on the grid (the view closes) */
  onGo?: (id: string) => void;
  onPull?: (card: string, outlet: Outlet) => void;
  onCsv?: (card: string, outlet: Outlet, how: "copy" | "download") => void;
  onRefresh?: (card: string) => void;
  /** start a page card's live page (the view closes and goes to it) */
  onGoLive?: (card: string) => void;
  /** a table inside the subject, as CSV */
  onTableCsv?: (table: string, how: "copy" | "download") => void;
  onCopy?: (text: string, what: string) => void;
  onTerminal?: () => void;
  /** design page: in the page's flow, not over the window */
  inline?: boolean;
  /** where the floor leaves it room (the panes either side) */
  style?: React.CSSProperties;
}

const GLYPH: Record<string, string> = {
  table: "⊞",
  note: "¶",
  map: "◍",
  media: "▣",
  section: "▢",
  app: "◳",
  link: "↗",
  file: "▣",
  machine: "▣",
  agent: "✦",
  connector: "◉",
  ask: "✉",
  stage: "◆",
  huddle: "◐",
  slack: "◇",
  character: "☺",
  grid: "▦",
  kanban: "▥",
  pipeline: "⇢",
  collection: "❖",
  chat: "#",
  gone: "∅",
};
const glyph = (kind: string) => GLYPH[kind] ?? "◳";

const HOW: Record<NeuronSystem["how"], string> = {
  connector: "its system, read by the server",
  page: "a live page in the built-in browser",
  frame: "a page in a frame",
  machine: "a machine",
};

const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

function EndChip({ end, onGo }: { end: NeuronEnd; onGo?: (id: string) => void }) {
  const body = (
    <>
      <i className="neuron-glyph" aria-hidden>
        {glyph(end.kind)}
      </i>
      <span className="neuron-end-name">{end.name}</span>
      {end.section && end.kind !== "section" && <span className="neuron-end-where">{end.section}</span>}
    </>
  );
  if (!onGo || end.kind === "gone" || end.kind === "section")
    return (
      <span className="neuron-end" data-neuron-end={end.id}>
        {body}
      </span>
    );
  return (
    <button type="button" className="neuron-end is-press" data-neuron-end={end.id} data-tip={`Go to ${end.name} on the grid`} onClick={() => onGo(end.id)}>
      {body}
    </button>
  );
}

/** one wire across the subject's edge: the far card, the road tinted by its type, and what is on it */
function Lane({ lane, work, onGo }: { lane: NeuronLane; work?: LaneWork; onGo?: (id: string) => void }) {
  const live = lane.value !== undefined;
  const state = work?.kind ?? (live ? "ok" : "idle");
  const says = work?.text ?? (live ? peek(lane.value) : "nothing on it yet");
  return (
    <li className={`neuron-lane is-${lane.dir} is-${state}${live ? " is-live" : ""}`} style={{ "--tone": toneOf(lane.type) } as React.CSSProperties} data-neuron-lane={lane.id} data-neuron-type={lane.type}>
      <EndChip end={lane.outer} onGo={onGo} />
      <span className="neuron-road" aria-hidden>
        <i className="neuron-road-line" />
        {live && <i className="neuron-road-packets" />}
        <i className="neuron-road-head" />
      </span>
      <span className="neuron-lane-says">
        <span className="neuron-type">{lane.type}</span>
        <b>{lane.label || lane.port}</b>
        <span className="neuron-lane-peek">
          {state === "working" && <i className="f-dot is-live" aria-hidden />}
          {says}
        </span>
        <span className="neuron-lane-into">
          {lane.dir === "in" ? "into" : "out of"} {lane.inner.name} · {lane.port}
        </span>
      </span>
    </li>
  );
}

function Group({ title, note, n, children }: { title: string; note?: string; n?: number; children: React.ReactNode }) {
  return (
    <section className="neuron-group">
      <h3 className="f-eyebrow neuron-group-title">
        {title}
        {n !== undefined && <span className="neuron-count">{n}</span>}
      </h3>
      {note && <p className="neuron-note">{note}</p>}
      {children}
    </section>
  );
}

function Sample({ outlet }: { outlet: Outlet }) {
  const cols = outlet.columns.slice(0, 6);
  return (
    <div className="neuron-sample" tabIndex={0} role="group" aria-label={`The first rows of ${outlet.name}`}>
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
            {outlet.columns.length > cols.length && <th>+{outlet.columns.length - cols.length}</th>}
          </tr>
        </thead>
        <tbody>
          {outlet.sample.slice(0, 3).map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>{r[c] === null || r[c] === undefined ? "" : String(r[c])}</td>
              ))}
              {outlet.columns.length > cols.length && <td>…</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** a card that reaches beyond Foundation, and the lists it could give */
function SystemOut({ sys, st, p }: { sys: NeuronSystem; st?: OutletsState; p: NeuronFrameProps }) {
  const pulled = st?.outlets.some((o) => o.port) ?? false;
  return (
    <div className="neuron-system" data-neuron-system={sys.card.id}>
      <div className="neuron-system-head">
        <EndChip end={sys.card} onGo={p.onGo} />
        <span className="neuron-system-how">
          {sys.where} · {HOW[sys.how]}
        </span>
      </div>
      {!sys.outlets && <p className="neuron-note">{sys.mcp ? "It answers through its own MCP tools. Ask an agent what it can do." : sys.how === "frame" ? "A page in a frame gives what it emits itself (foundation:output). Show it in the browser to read its tables." : "Wire its out port to give what it writes."}</p>}
      {sys.outlets && (!st || st.state === "loading") && (
        <p className="neuron-note" role="status">
          <i className="f-dot is-live" aria-hidden /> Looking at what it could give…
        </p>
      )}
      {sys.outlets && st?.state === "ok" && st.why && (
        <p className="neuron-note is-why" data-neuron-why>
          {st.why}
        </p>
      )}
      {sys.how === "page" && st?.state === "ok" && st.why && p.onGoLive && /Go live/.test(st.why) && (
        <button type="button" className="f-pill is-accent" onClick={() => p.onGoLive!(sys.card.id)} data-neuron-golive>
          Go live on {sys.card.name}
        </button>
      )}
      {st?.state === "ok" &&
        st.outlets.map((o) => {
          const key = `${sys.card.id}:${o.id}`;
          const busy = p.busy === key;
          return (
            <article key={o.id} className={`neuron-outlet${o.port ? " is-pulled" : ""}`} data-neuron-outlet={o.id}>
              <header>
                <b>{o.name}</b>
                <span className="neuron-outlet-size">
                  {o.rows} row{o.rows === 1 ? "" : "s"} × {o.columns.length} column{o.columns.length === 1 ? "" : "s"}
                </span>
              </header>
              <Sample outlet={o} />
              <div className="neuron-presses">
                {p.canWrite && p.onPull && (
                  <button type="button" className="f-pill is-accent" disabled={busy} onClick={() => p.onPull!(sys.card.id, o)} data-neuron-pull data-tip={o.port ? "It already has a port. This shows the table it feeds, or makes one if its wire came off." : sys.how === "page" ? "Makes a port for it, a table, and the wire between them. These rows are what you see signed in there: once pulled, everyone who can see this grid reads them" : "Makes a port for it, a table, and the wire between them: the table follows it from then on"}>
                    {busy ? "Pulling…" : o.port ? "Show its table" : "Pull into a table"}
                  </button>
                )}
                {p.onCsv && (
                  <>
                    <button type="button" className="f-pill" disabled={busy} onClick={() => p.onCsv!(sys.card.id, o, "copy")} data-neuron-csv="copy" data-tip="Every row, as CSV, on the clipboard">
                      Copy CSV
                    </button>
                    <button type="button" className="f-pill" disabled={busy} onClick={() => p.onCsv!(sys.card.id, o, "download")} data-neuron-csv="download" data-tip="Every row, as a .csv file">
                      Download CSV
                    </button>
                  </>
                )}
              </div>
            </article>
          );
        })}
      {sys.how === "page" && pulled && p.canWrite && p.onRefresh && (
        <button type="button" className="f-pill" onClick={() => p.onRefresh!(sys.card.id)} data-neuron-refresh data-tip="Read its pulled tables again, as the live page shows them now">
          Read the page again
        </button>
      )}
    </div>
  );
}

export function NeuronFrame(p: NeuronFrameProps) {
  const { model: m } = p;
  const tables = m.cards.filter((c) => c.kind === "table");
  const giving = m.systems.filter((s) => s.how !== "machine");
  return (
    <div className={`neuron${p.inline ? " is-inline" : ""}`} role={p.inline ? "group" : "dialog"} aria-modal={p.inline ? undefined : true} aria-label={`Neuron view of ${m.title}`} data-neuron={m.subject.kind} style={p.style} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <header className="neuron-head">
        <span className="f-eyebrow">Neuron view</span>
        <nav className="neuron-crumbs" aria-label="Where this is">
          {(p.crumbs ?? []).map((c, i) => (
            <span key={i} className="neuron-crumb">
              {i > 0 && <i aria-hidden>›</i>}
              <button type="button" className="neuron-crumb-btn" aria-current={i === (p.crumbs?.length ?? 0) - 1 ? "page" : undefined} onClick={() => p.onSubject?.(c.subject)}>
                {c.label}
              </button>
            </span>
          ))}
        </nav>
        <span className="neuron-head-what">{m.what}</span>
        {p.onClose && (
          <button type="button" className="top-btn neuron-close" onClick={p.onClose} aria-label="Close the neuron view" data-tip="Back to the grid" data-kbd="Esc">
            ✕
          </button>
        )}
      </header>

      {m.missing ? (
        <p className="neuron-gone">It isn't on this grid any more.</p>
      ) : (
        <div className="neuron-scroll">
          {/* the council working on it */}
          <div className="neuron-council" data-neuron-council>
            {p.council}
          </div>

          <div className="neuron-body">
            {/* ---- what flows in ---- */}
            <div className="neuron-side is-in" data-neuron-side="in">
              <Group title="Flows in" n={m.inputs.length} note={m.inputs.length ? undefined : m.subject.kind === "grid" ? "A grid's wires all run inside it." : "No wire comes into it from outside."}>
                {m.inputs.length > 0 && (
                  <ul className="neuron-lanes">
                    {m.inputs.map((l) => (
                      <Lane key={l.id} lane={l} work={p.work?.(l)} onGo={p.onGo} />
                    ))}
                  </ul>
                )}
              </Group>
              {m.openIn.length > 0 && (
                <Group title="Could take" n={m.openIn.length} note="Ports with nothing wired into them. Drag a wire onto one on the grid.">
                  <ul className="neuron-ports">
                    {m.openIn.map(({ card, port }) => (
                      <li key={`${card.id}:${port.id}`} className="neuron-port" style={{ "--tone": toneOf(port.type) } as React.CSSProperties}>
                        <i className="neuron-port-dot" aria-hidden />
                        <span className="neuron-type">{port.type ?? "json"}</span>
                        <b>{port.name}</b>
                        <span className="neuron-port-of">on {card.name}</span>
                      </li>
                    ))}
                  </ul>
                </Group>
              )}
              {m.systems.length > 0 && (
                <Group title="From outside Foundation" n={m.systems.length} note="Where its cards reach: nothing here is copied onto the grid until a wire carries it.">
                  <ul className="neuron-lanes">
                    {m.systems.map((s) => (
                      <li key={s.card.id} className="neuron-lane is-in is-system" style={{ "--tone": toneOf(s.how === "connector" ? "bom" : "json") } as React.CSSProperties} data-neuron-from={s.card.id}>
                        <span className="neuron-end">
                          <i className="neuron-glyph" aria-hidden>
                            {s.how === "connector" ? "◉" : s.how === "machine" ? "▣" : "◈"}
                          </i>
                          <span className="neuron-end-name">{s.where || s.card.name}</span>
                        </span>
                        <span className="neuron-road" aria-hidden>
                          <i className="neuron-road-line" />
                          <i className="neuron-road-head" />
                        </span>
                        <span className="neuron-lane-says">
                          <b>{s.card.name}</b>
                          <span className="neuron-lane-peek">{HOW[s.how]}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </Group>
              )}
            </div>

            {/* ---- the subject ---- */}
            <div className="neuron-core" data-neuron-core>
              <div className="neuron-core-card">
                <h2 className="neuron-title">{m.title}</h2>
                <p className="neuron-what">
                  {m.what}
                  {m.inside > 0 && ` · ${m.inside} wire${m.inside === 1 ? "" : "s"} inside it`}
                </p>
                {p.portrait && <div className="neuron-portrait">{p.portrait}</div>}
                {m.subject.kind !== "card" && m.cards.length > 0 && (
                  <ul className="neuron-cards" aria-label="What's in it">
                    {m.cards.slice(0, 24).map((c) => (
                      <li key={c.id}>
                        <button type="button" className="neuron-card-chip" onClick={() => p.onSubject?.({ kind: "card", id: c.id })} data-tip={`The neuron view of ${c.name}`} data-neuron-card={c.id}>
                          <i className="neuron-glyph" aria-hidden>
                            {glyph(c.kind)}
                          </i>
                          <span>{c.name}</span>
                        </button>
                      </li>
                    ))}
                    {m.cards.length > 24 && <li className="neuron-more">and {m.cards.length - 24} more</li>}
                  </ul>
                )}
                {m.subject.kind !== "card" && m.cards.length === 0 && <p className="neuron-note">Nothing in it yet.</p>}
                {m.subject.kind === "card" && p.onGo && (
                  <button type="button" className="f-pill" onClick={() => p.onGo!(m.cards[0]?.id ?? "")} data-neuron-go>
                    Go to it on the grid
                  </button>
                )}
              </div>
            </div>

            {/* ---- what flows out, and what could ---- */}
            <div className="neuron-side is-out" data-neuron-side="out">
              <Group title="Flows out" n={m.outputs.length} note={m.outputs.length ? undefined : m.subject.kind === "grid" ? "Nothing leaves a grid by wire. Other programs reach it below." : "No wire leaves it."}>
                {m.outputs.length > 0 && (
                  <ul className="neuron-lanes">
                    {m.outputs.map((l) => (
                      <Lane key={l.id} lane={l} work={p.work?.(l)} onGo={p.onGo} />
                    ))}
                  </ul>
                )}
              </Group>
              {(m.openOut.length > 0 || giving.length > 0 || tables.length > 0) && (
                <Group title="Could give" note="Not wired yet. A list pulled into a table becomes a wire like any other.">
                  {m.openOut.length > 0 && (
                    <ul className="neuron-ports">
                      {m.openOut.map(({ card, port }) => (
                        <li key={`${card.id}:${port.id}`} className="neuron-port" style={{ "--tone": toneOf(port.type) } as React.CSSProperties}>
                          <i className="neuron-port-dot" aria-hidden />
                          <span className="neuron-type">{port.type ?? "json"}</span>
                          <b>{port.name}</b>
                          <span className="neuron-port-of">on {card.name}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {giving.map((s) => (
                    <SystemOut key={s.card.id} sys={s} st={p.outlets?.[s.card.id]} p={p} />
                  ))}
                  {tables.length > 0 && p.onTableCsv && (
                    <ul className="neuron-tables">
                      {tables.slice(0, 8).map((t) => (
                        <li key={t.id} className="neuron-table-row" data-neuron-table={t.id}>
                          <EndChip end={t} onGo={p.onGo} />
                          <span className="neuron-presses">
                            <button type="button" className="f-pill" onClick={() => p.onTableCsv!(t.id, "copy")} data-tip="Its rows, as CSV, on the clipboard">
                              Copy CSV
                            </button>
                            <button type="button" className="f-pill" onClick={() => p.onTableCsv!(t.id, "download")} data-tip="Its rows, as a .csv file">
                              Download CSV
                            </button>
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </Group>
              )}
              {p.mcp && (
                <Group title="To other programs" note={m.subject.kind === "grid" ? "Any MCP client reaches this grid's tools here, with a token from the agents panel." : "Any MCP client reaches the grid's tools here. This is the whole grid's address: a section or card has no narrower one of its own yet."}>
                  <div className="neuron-address" data-neuron-mcp>
                    <span className="neuron-type">mcp</span>
                    <code>{p.mcp.all}</code>
                    <button type="button" className="f-pill" onClick={() => p.onCopy?.(p.mcp!.all, "The MCP address")}>
                      Copy
                    </button>
                  </div>
                  <div className="neuron-address" data-neuron-code>
                    <span className="neuron-type">code mode</span>
                    <code>{p.mcp.code}</code>
                    <button type="button" className="f-pill" onClick={() => p.onCopy?.(p.mcp!.code, "The code mode address")}>
                      Copy
                    </button>
                  </div>
                </Group>
              )}
            </div>
          </div>

          {/* ---- its console ---- */}
          {p.console && p.console.state !== "off" && (
            <div className="neuron-console" data-neuron-console>
              <div className="neuron-console-head">
                <span className="f-eyebrow">Console</span>
                <span className="neuron-console-what">What happened here, newest last</span>
                {p.onTerminal && (
                  <button type="button" className="f-pill" onClick={p.onTerminal} data-tip="The terminal on the server's computer">
                    Open the terminal
                  </button>
                )}
              </div>
              <ol className="neuron-console-lines" tabIndex={0} aria-label="What happened here">
                {p.console.state === "loading" && <li className="neuron-console-line is-quiet">reading…</li>}
                {p.console.state === "error" && <li className="neuron-console-line is-bad">{p.console.why ?? "Its history couldn't be read."}</li>}
                {p.console.state === "ok" && p.console.lines.length === 0 && <li className="neuron-console-line is-quiet">nothing has happened here yet</li>}
                {p.console.lines.map((l) => (
                  <li key={l.id} className={`neuron-console-line is-${l.by}${l.bad ? " is-bad" : ""}`}>
                    <time dateTime={new Date(l.at).toISOString()}>{time(l.at)}</time>
                    <b>{l.who}</b>
                    <span>{l.text}</span>
                  </li>
                ))}
              </ol>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
