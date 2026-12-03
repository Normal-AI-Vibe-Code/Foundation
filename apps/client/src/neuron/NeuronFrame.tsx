/**
 * The neuron view, drawn (2026-11-30; a level deeper 2026-12-01, Josh: "free floating on the left side, and have
 * the angled thick roads into the node … outlining the grid to distinguish the inputs and outputs … inputs are
 * somewhat labeled before they enter the node … animation and detail and physicality"). The model is
 * neuron/model.ts, the roads' geometry neuron/roads.ts, the live wiring NeuronView.tsx.
 *
 * A stage. The subject is a column down its middle, outlined edge to edge: its council on top, the subject
 * itself, its console at the foot. Everything that feeds it floats in the field to its left, everything it feeds
 * or could feed in the field to its right. Each of those is a node: a card with what it is, its tags, and a look
 * at what it carries. A thick road runs from each node to a port on the column's edge, on the grid's own rules
 * (square out, one long 45°, square in), tinted by the type of data on it; packets ride it only while its source
 * holds a value; a road that isn't wired yet is dashed. Just before a road meets the column it carries its
 * label: the type, what it is, and what the far end is doing with it.
 *
 * Physical: every node sits on a pair of springs (physics/spring.ts). Pick one up and its road follows as you
 * move it; let go and it glides on and settles, kept inside its field. Nodes rise in one after another, roads
 * draw themselves in. Nothing on that path goes through React: springs write the node's `translate` and the
 * roads' `d` directly, one frame at a time.
 *
 * Narrow (under 1040 px), the stage folds: the subject first, then its nodes in two plain lists, no roads.
 *
 * Presentational: it holds no board. `#/design` draws it from a made-up model.
 */

import "./neuron.css";
import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Outlet } from "@foundation/protocol";
import { toneOf } from "../shell/ports";
import { peek, ValueSample } from "../shell/flowPeek";
import { Spring, type SpringConfig } from "../physics/spring";
import type { NeuronEnd, NeuronLane, NeuronModel, NeuronSubject, NeuronSystem } from "./model";
import type { WireEntry } from "./history";
import { clampTo, fieldBottom, floatNodes, portYs, roadPoints, roundedPath, type P } from "./roads";
import { vehicleOf, VEHICLE_SHAPES } from "./vehicles";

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
/** where an app's code lives (the server's gitsource.ts) */
export interface SourceView {
  kind: "github" | "gitea" | "local";
  name: string;
  url: string;
  branch?: string;
  ahead?: number;
  dirty?: number;
  commits: Array<{ sha: string; message: string; author?: string; at: number; url?: string }>;
}
export interface SourceState {
  card: string;
  /** the card's name */
  name: string;
  state: "loading" | "ok";
  source?: SourceView;
  why?: string;
}
export interface WireHistoryState {
  state: "loading" | "ok" | "error";
  entries: WireEntry[];
  why?: string;
  canUndo: boolean;
  canRedo: boolean;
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
  /** make a key and put the command that adds this grid to Claude Code on the clipboard (code mode: one scripting tool) */
  onConnect?: (codeMode: boolean) => void;
  onTerminal?: () => void;
  /** where the code of each app in it lives: GitHub, Gitea, or a folder on this computer */
  sources?: SourceState[];
  /** the wires touching it, made and taken off, with what putting each back would take */
  history?: WireHistoryState;
  onRevert?: (entry: WireEntry) => void;
  /** take back every change to its wires after this one */
  onRevertTo?: (entry: WireEntry) => void;
  onUndoWire?: () => void;
  onRedoWire?: () => void;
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
  file: "a CSV file on the grid",
};
const SUBJECT_WORD: Record<NeuronSubject["kind"], string> = { grid: "Grid", section: "Section", card: "Card" };

const time = (at: number) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });

// ---- the stage's measures (px)
/** under this the stage folds into plain lists */
const NARROW = 1040;
/** kept clear beside the column: a road's straight lead, where its label rides */
const RESERVE = 190;
const LEAD = 168;
/** how far apart roads meet the column: room for a two-line label over each */
const PITCH = 56;
const FIELD_TOP = 44;
const NODE_GAP = 18;
/** where a road leaves a node: level with its title */
const ATTACH = 21;
/** the road's width (its bed), and how far a vehicle pulls off it to show what it carries */
const ROAD_W = 12;
const PULL = 22;
/** a label rides this far from where the road meets the column */
const TEXT_IN = 16;
/** a node glides on after it's let go, on a spring a little loose so it settles rather than stops */
const NODE_SPRING: SpringConfig = { stiffness: 210, damping: 24, mass: 1, restDelta: 0.05, restSpeed: 0.05 };

type RoadKind = "live" | "idle" | "maybe";
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * A road's words, fitted to its straight lead so they never climb its bends onto a neighbour's: the full words are
 * set, measured once, and cut with an ellipsis where they'd run past `room`. The type keeps its own tone.
 */
function fitWords(tp: SVGTextPathElement, words: { type?: string; text: string }, room: number) {
  const text = tp.parentNode as SVGTextElement | null;
  const put = (type: string, rest: string) => {
    tp.textContent = "";
    if (type) {
      const t = document.createElementNS(SVG_NS, "tspan");
      t.setAttribute("class", "neuron-road-text-type");
      t.textContent = type;
      tp.appendChild(t);
    }
    tp.appendChild(document.createTextNode(rest));
    // the measure leaves out letter-spacing (the caps' tracking): add it per character
    const track = text ? parseFloat(getComputedStyle(text).letterSpacing) || 0 : 0;
    return (text?.getComputedTextLength?.() ?? 0) + track * (type.length + rest.length);
  };
  const cutTo = (type: string, rest: string, w: number) => {
    const all = type.length + rest.length;
    const n = Math.floor((all * room) / w) - 1 - type.length;
    return n >= 3 ? put(type, `${rest.slice(0, n).trimEnd()}…`) : Infinity;
  };
  const type = words.type && words.text ? `${words.type} · ` : "";
  const w = put(type, words.text);
  if (!w || w <= room) return;
  // cut the words, keeping the type; where even that won't fit, the words alone; where nothing fits, nothing
  if (type && cutTo(type, words.text, w) <= room) return;
  const w2 = put("", words.text);
  if (w2 <= room || cutTo("", words.text, w2) <= room) return;
  put("", "");
}
interface NodeSpec {
  id: string;
  side: "in" | "out";
  cls: string;
  tone: string;
  road: RoadKind;
  /** what its road says just before it meets the column */
  label: { type?: string; title: string; says?: string; bad?: boolean; busy?: boolean };
  attrs?: Record<string, string>;
  body: React.ReactNode;
}

function Head({ end, onGo, sub }: { end: NeuronEnd; onGo?: (id: string) => void; sub?: string }) {
  const body = (
    <>
      <i className="neuron-glyph" aria-hidden>
        {glyph(end.kind)}
      </i>
      <span className="neuron-end-name">{end.name}</span>
      {(sub ?? (end.kind !== "section" ? end.section : undefined)) && <span className="neuron-end-where">{sub ?? end.section}</span>}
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

const Tags = ({ children }: { children: React.ReactNode }) => <span className="neuron-tags">{children}</span>;
const Tag = ({ children, tone }: { children: React.ReactNode; tone?: boolean }) => <span className={`neuron-tag${tone ? " is-type" : ""}`}>{children}</span>;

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

/** every node around the subject, in the order they float (top to bottom): what feeds it, what it feeds or could */
function nodesOf(p: NeuronFrameProps): NodeSpec[] {
  const m = p.model;
  const out: NodeSpec[] = [];
  const lane = (l: NeuronLane): NodeSpec => {
    const work = p.work?.(l);
    const live = l.value !== undefined;
    const state = work?.kind ?? (live ? "ok" : "idle");
    return {
      id: `${l.dir}:${l.id}`,
      side: l.dir,
      cls: `is-lane is-${state}${live ? " is-live" : ""}`,
      tone: toneOf(l.type),
      road: live || state === "ok" || state === "working" ? "live" : "idle",
      label: { type: l.type, title: l.label || l.port, says: work?.text ?? (live ? peek(l.value) : "nothing on it yet"), bad: state === "error", busy: state === "working" },
      attrs: { "data-neuron-lane": l.id, "data-neuron-type": l.type },
      body: (
        <>
          <Head end={l.outer} onGo={p.onGo} />
          <Tags>
            <Tag tone>{l.type}</Tag>
            <Tag>
              {l.dir === "in" ? "into" : "out of"} {l.inner.name} · {l.port}
            </Tag>
          </Tags>
          {live && (
            <div className="neuron-node-sample">
              <ValueSample value={l.value} compact />
            </div>
          )}
        </>
      ),
    };
  };
  const open = (card: NeuronEnd, port: { id: string; name: string; type?: string }, side: "in" | "out"): NodeSpec => ({
    id: `p${side}:${card.id}:${port.id}`,
    side,
    cls: "is-port",
    tone: toneOf(port.type),
    road: "maybe",
    label: { type: port.type ?? "json", title: port.name, says: side === "in" ? "nothing wired into it" : "nothing wired out of it" },
    body: (
      <>
        <span className="neuron-end">
          <i className="neuron-port-dot" aria-hidden />
          <span className="neuron-end-name">{port.name}</span>
          <span className="neuron-end-where">on {card.name}</span>
        </span>
        <Tags>
          <Tag tone>{port.type ?? "json"}</Tag>
          <Tag>an open port</Tag>
        </Tags>
      </>
    ),
  });

  // ---- what feeds it
  for (const l of m.inputs) out.push(lane(l));
  for (const s of m.systems)
    out.push({
      id: `sys:${s.card.id}`,
      side: "in",
      cls: "is-system",
      tone: toneOf(s.how === "connector" ? "bom" : "json"),
      road: "maybe",
      label: { type: "outside", title: s.where || s.card.name, says: `into ${s.card.name}` },
      attrs: { "data-neuron-from": s.card.id },
      body: (
        <>
          <span className="neuron-end">
            <i className="neuron-glyph" aria-hidden>
              {s.how === "connector" ? "◉" : s.how === "machine" ? "▣" : "◈"}
            </i>
            <span className="neuron-end-name">{s.where || s.card.name}</span>
          </span>
          <Tags>
            <Tag>outside Foundation</Tag>
            <Tag>{HOW[s.how]}</Tag>
          </Tags>
        </>
      ),
    });
  for (const { card, port } of m.openIn) out.push(open(card, port, "in"));

  // ---- what it feeds, and what it could
  for (const l of m.outputs) out.push(lane(l));
  for (const { card, port } of m.openOut) out.push(open(card, port, "out"));
  for (const s of m.systems) {
    if (s.how === "machine") continue;
    const st = p.outlets?.[s.card.id];
    const note = !s.outlets
      ? s.mcp
        ? "It answers through its own MCP tools. Ask an agent what it can do."
        : "A page in a frame gives only what it emits itself. Show it in the real browser to read its tables."
      : !st || st.state === "loading"
        ? null
        : st.why;
    if (s.outlets && (!st || st.state === "loading"))
      out.push({
        id: `look:${s.card.id}`,
        side: "out",
        cls: "is-maybe is-looking",
        tone: toneOf("data"),
        road: "maybe",
        label: { type: "data", title: s.card.name, says: "looking at what it could give…", busy: true },
        attrs: { "data-neuron-system": s.card.id },
        body: (
          <>
            <Head end={s.card} onGo={p.onGo} />
            <p className="neuron-note" role="status">
              <i className="f-dot is-live" aria-hidden /> Looking at what it could give…
            </p>
          </>
        ),
      });
    if (note)
      out.push({
        id: `why:${s.card.id}`,
        side: "out",
        cls: "is-maybe is-why",
        tone: "var(--color-warn)",
        road: "maybe",
        label: { title: s.card.name, says: "nothing to give right now" },
        attrs: { "data-neuron-system": s.card.id },
        body: (
          <>
            <Head end={s.card} onGo={p.onGo} sub={s.where} />
            <p className="neuron-note is-why" data-neuron-why>
              {note}
            </p>
            {s.how === "page" && p.onGoLive && /Go live/.test(note) && (
              <span className="neuron-presses">
                <button type="button" className="f-pill is-accent" onClick={() => p.onGoLive!(s.card.id)} data-neuron-golive>
                  Go live on {s.card.name}
                </button>
              </span>
            )}
          </>
        ),
      });
    for (const o of st?.state === "ok" ? st.outlets : []) {
      const busy = p.busy === `${s.card.id}:${o.id}`;
      out.push({
        id: `ol:${s.card.id}:${o.id}`,
        side: "out",
        cls: `is-maybe is-outlet${o.port ? " is-pulled" : ""}`,
        tone: toneOf("data"),
        road: "maybe",
        label: { type: "data", title: o.name, says: `${o.rows} row${o.rows === 1 ? "" : "s"} · ${o.port ? "pulled" : "not wired yet"}`, busy },
        attrs: { "data-neuron-outlet": o.id, "data-neuron-system": s.card.id },
        body: (
          <>
            <span className="neuron-end">
              <i className="neuron-glyph" aria-hidden>
                ⊞
              </i>
              <span className="neuron-end-name">{o.name}</span>
              <span className="neuron-end-where">from {s.card.name}</span>
            </span>
            <Tags>
              <Tag tone>data</Tag>
              <Tag>
                {o.rows} row{o.rows === 1 ? "" : "s"} × {o.columns.length} column{o.columns.length === 1 ? "" : "s"}
              </Tag>
              <Tag>{o.port ? "pulled" : "could give"}</Tag>
            </Tags>
            <Sample outlet={o} />
            <span className="neuron-presses">
              {p.canWrite && p.onPull && (
                <button
                  type="button"
                  className="f-pill is-accent"
                  disabled={busy}
                  onClick={() => p.onPull!(s.card.id, o)}
                  data-neuron-pull
                  data-tip={
                    o.port
                      ? "It already has a port. This shows the table it feeds, or makes one if its wire came off."
                      : s.how === "page"
                        ? "Makes a port for it, a table, and the wire between them. These rows are what you see signed in there: once pulled, everyone who can see this grid reads them"
                        : "Makes a port for it, a table, and the wire between them: the table follows it from then on"
                  }
                >
                  {busy ? "Pulling…" : o.port ? "Show its table" : "Pull into a table"}
                </button>
              )}
              {p.onCsv && (
                <>
                  <button type="button" className="f-pill" disabled={busy} onClick={() => p.onCsv!(s.card.id, o, "copy")} data-neuron-csv="copy" data-tip="Every row, as CSV, on the clipboard">
                    Copy CSV
                  </button>
                  <button type="button" className="f-pill" disabled={busy} onClick={() => p.onCsv!(s.card.id, o, "download")} data-neuron-csv="download" data-tip="Every row, as a .csv file">
                    Download CSV
                  </button>
                </>
              )}
              {s.how === "page" && o.port && p.canWrite && p.onRefresh && (
                <button type="button" className="f-pill" onClick={() => p.onRefresh!(s.card.id)} data-neuron-refresh data-tip="Read its pulled tables again, as the live page shows them now">
                  Read the page again
                </button>
              )}
            </span>
          </>
        ),
      });
    }
  }
  if (p.onTableCsv)
    for (const t of m.cards.filter((c) => c.kind === "table").slice(0, 6))
      out.push({
        id: `csv:${t.id}`,
        side: "out",
        cls: "is-maybe is-file",
        tone: toneOf("data"),
        road: "maybe",
        label: { type: "csv", title: t.name, says: "its rows, as a file" },
        attrs: { "data-neuron-table": t.id },
        body: (
          <>
            <Head end={t} onGo={m.subject.kind === "card" ? undefined : p.onGo} />
            <Tags>
              <Tag tone>csv</Tag>
              <Tag>its rows, as a file</Tag>
            </Tags>
            <span className="neuron-presses">
              <button type="button" className="f-pill" onClick={() => p.onTableCsv!(t.id, "copy")} data-tip="Its rows, as CSV, on the clipboard">
                Copy CSV
              </button>
              <button type="button" className="f-pill" onClick={() => p.onTableCsv!(t.id, "download")} data-tip="Its rows, as a .csv file">
                Download CSV
              </button>
            </span>
          </>
        ),
      });
  if (p.mcp)
    out.push({
      id: "mcp",
      side: "out",
      // not connected: the card is held back (see-through) until a person sets a client up
      cls: "is-maybe is-programs is-off",
      tone: "var(--color-agent)",
      road: "maybe",
      label: { type: "mcp", title: "other programs", says: "not connected yet" },
      body: (
        <>
          <span className="neuron-end">
            <i className="neuron-glyph" aria-hidden>
              ⌁
            </i>
            <span className="neuron-end-name">Other programs, over MCP</span>
          </span>
          <Tags>
            <span className="neuron-state" data-neuron-mcp-state>
              <i aria-hidden /> Not connected yet
            </span>
          </Tags>
          <p className="neuron-note">
            Let Claude Code, Cursor or any MCP client use {m.subject.kind === "grid" ? "this grid's" : "the whole grid's"} tools, as you.
            {m.subject.kind !== "grid" && " A section or card has no narrower address yet."}
          </p>
          <ol className="neuron-steps">
            <li>
              <span>Copy the command. It makes you a key that lasts 7 days.</span>
              {p.onConnect && (
                <span className="neuron-presses">
                  <button type="button" className="f-pill" onClick={() => p.onConnect!(false)} data-neuron-connect="tools" data-tip="A key, and the command that adds this grid to Claude Code, on the clipboard">
                    Copy for Claude Code
                  </button>
                  <button type="button" className="f-pill" onClick={() => p.onConnect!(true)} data-neuron-connect="code" data-tip="The same, in code mode: one tool that runs a script against the grid's tools">
                    Code mode
                  </button>
                </span>
              )}
            </li>
            <li>
              <span>Paste it in a terminal and start Claude Code. The grid's tools are there.</span>
            </li>
            <li>
              <span>
                Another client: give it this address, and the key as <code className="neuron-inline-code">Authorization: Bearer</code>.
              </span>
              <div className="neuron-address" data-neuron-mcp>
                <code>{p.mcp.all}</code>
                <button type="button" className="f-pill" onClick={() => p.onCopy?.(p.mcp!.all, "The MCP address")}>
                  Copy
                </button>
              </div>
            </li>
          </ol>
        </>
      ),
    });
  return out;
}

const SOURCE_WORD: Record<SourceView["kind"], string> = { github: "GitHub", gitea: "Gitea", local: "This computer" };
const ago = (at: number) => {
  const s = Math.max(0, (Date.now() - at) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return `${Math.floor(s / 86400)} d ago`;
};

/** where the code of each app in it lives: its repository's branch and its last commits */
function Sources({ list }: { list: SourceState[] }) {
  return (
    <section className="neuron-record neuron-source" aria-label="Where its code lives" data-neuron-source>
      <header className="neuron-record-head">
        <span className="f-eyebrow">Source</span>
        <span className="neuron-record-what">where its code lives</span>
      </header>
      {list.map((s) => (
        <div key={s.card} className="neuron-repo" data-neuron-repo={s.card} data-neuron-repo-kind={s.source?.kind ?? (s.state === "loading" ? "loading" : "none")}>
          <div className="neuron-repo-head">
            <span className={`neuron-repo-kind is-${s.source?.kind ?? "none"}`}>{s.source ? SOURCE_WORD[s.source.kind] : s.state === "loading" ? "…" : "—"}</span>
            {s.source ? (
              s.source.kind === "local" ? (
                <span className="neuron-repo-name" title={s.source.url}>
                  {s.source.name}
                </span>
              ) : (
                <a className="neuron-repo-name" href={s.source.url} target="_blank" rel="noreferrer">
                  {s.source.name}
                </a>
              )
            ) : (
              <span className="neuron-repo-name">{s.name}</span>
            )}
            {s.source?.branch && (
              <span className="neuron-repo-branch" data-tip={s.source.kind === "local" ? "The branch checked out there" : "Its default branch"}>
                ⎇ {s.source.branch}
              </span>
            )}
            {!!s.source?.ahead && <span className="neuron-repo-flag">{s.source.ahead} not pushed</span>}
            {!!s.source?.dirty && <span className="neuron-repo-flag">{s.source.dirty} changed</span>}
          </div>
          {s.state === "loading" && <p className="neuron-note">Reading its repository…</p>}
          {s.why && <p className="neuron-note is-why">{s.why}</p>}
          {s.source && s.source.commits.length > 0 && (
            <ol className="neuron-commits" aria-label={`The last commits to ${s.source.name}`}>
              {s.source.commits.slice(0, 5).map((c, i) => (
                <li key={`${c.sha}${i}`} className="neuron-commit">
                  <i className="neuron-commit-dot" aria-hidden />
                  {c.url ? (
                    <a className="neuron-commit-sha" href={c.url} target="_blank" rel="noreferrer">
                      {c.sha}
                    </a>
                  ) : (
                    <code className="neuron-commit-sha">{c.sha}</code>
                  )}
                  <span className="neuron-commit-msg">{c.message}</span>
                  <span className="neuron-commit-when">{c.at ? ago(c.at) : ""}</span>
                </li>
              ))}
            </ol>
          )}
        </div>
      ))}
    </section>
  );
}

/** the wires touching it, made and taken off: each can be put back, and the putting back taken back */
function History({ h, canWrite, onRevert, onRevertTo, onUndo, onRedo }: { h: WireHistoryState; canWrite: boolean; onRevert?: (e: WireEntry) => void; onRevertTo?: (e: WireEntry) => void; onUndo?: () => void; onRedo?: () => void }) {
  const list = h.entries.slice(-12).reverse();
  return (
    <section className="neuron-record neuron-history" aria-label="Its connections, over time" data-neuron-history>
      <header className="neuron-record-head">
        <span className="f-eyebrow">Connections</span>
        <span className="neuron-record-what">made and taken off</span>
        {canWrite && (
          <span className="neuron-history-steps">
            <button type="button" className="top-btn" disabled={!h.canUndo} onClick={onUndo} aria-label="Undo your last change to a wire" data-tip="Undo your last change to a wire" data-neuron-wire-undo>
              ↶
            </button>
            <button type="button" className="top-btn" disabled={!h.canRedo} onClick={onRedo} aria-label="Redo it" data-tip="Redo it" data-neuron-wire-redo>
              ↷
            </button>
          </span>
        )}
      </header>
      {h.state === "loading" && <p className="neuron-note">Reading its history…</p>}
      {h.state === "error" && <p className="neuron-note is-why">{h.why ?? "Its history couldn't be read."}</p>}
      {h.state === "ok" && list.length === 0 && <p className="neuron-note">No wire has been made or taken off here yet.</p>}
      {list.length > 0 && (
        <ol className="neuron-wires">
          {list.map((e, i) => (
            <li key={e.id} className={`neuron-wire is-${e.did}`} data-neuron-wire={e.wire} data-neuron-did={e.did}>
              <i className="neuron-wire-mark" aria-hidden>
                {e.did === "connected" ? "+" : "−"}
              </i>
              <span className="neuron-wire-text">
                <b>{e.text}</b>
                <span>
                  {e.did} by {e.who} · {ago(e.at)}
                </span>
              </span>
              {canWrite && (
                <span className="neuron-wire-acts">
                  <button type="button" className="f-pill" disabled={!e.undo} onClick={() => onRevert?.(e)} data-tip={e.undo ? (e.undo.kind === "remove" ? "Take this wire off" : "Put this wire back") : e.why} data-neuron-revert>
                    {e.did === "connected" ? "Disconnect" : "Reconnect"}
                  </button>
                  {i > 0 && (
                    <button type="button" className="f-pill" onClick={() => onRevertTo?.(e)} data-tip="Put every wire here back as it was just after this" data-neuron-revert-to>
                      Back to here
                    </button>
                  )}
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

interface Sim {
  sx: Spring;
  sy: Spring;
  side: "in" | "out";
  w: number;
  h: number;
  /** where a person put it (kept inside its field) */
  user?: P;
  off: Array<() => void>;
}
interface Geo {
  fields: Record<"in" | "out", { x: number; y: number; w: number; h: number }>;
  colL: number;
  colR: number;
  band: { top: number; bottom: number; centre: number };
  w: number;
}

/** where people left nodes, by view and node, for this window's visit */
const placed = new Map<string, P>();

export function NeuronFrame(p: NeuronFrameProps) {
  const { model: m } = p;
  const nodes = nodesOf(p);
  const ins = nodes.filter((n) => n.side === "in");
  const outs = nodes.filter((n) => n.side === "out");
  const ids = nodes.map((n) => n.id).join("|");
  const viewKey = `${m.board}/${m.subject.kind}/${"id" in m.subject ? m.subject.id : ""}`;

  const stage = useRef<HTMLDivElement>(null);
  const column = useRef<HTMLDivElement>(null);
  const core = useRef<HTMLDivElement>(null);
  const councilEl = useRef<HTMLDivElement>(null);
  const consoleEl = useRef<HTMLDivElement>(null);
  const fieldEls = useRef<Record<"in" | "out", HTMLDivElement | null>>({ in: null, out: null });
  const nodeEls = useRef(new Map<string, HTMLElement>());
  const roadEls = useRef(new Map<string, SVGGElement>());
  const sims = useRef(new Map<string, Sim>());
  const geo = useRef<Geo | null>(null);
  const order = useRef<Record<"in" | "out", string[]>>({ in: [], out: [] });
  order.current = { in: ins.map((n) => n.id), out: outs.map((n) => n.id) };
  const [narrow, setNarrow] = useState(false);
  const [hot, setHot] = useState<string | null>(null);
  const hotRef = useRef<string | null>(null);
  /** each road's words, for fitting them to its lead in draw() */
  const wordsOf = useRef(new Map<string, { type?: string; title: string; says?: string; key: string }>());
  hotRef.current = hot;
  const callout = useRef<HTMLDivElement>(null);
  const uid = useId().replace(/[^\w-]/g, "");
  const [held, setHeld] = useState<string | null>(null);
  const frame = useRef(0);

  /** the roads, their ports and their labels, from where the springs are now (one frame's work, no layout read) */
  const draw = useCallback(() => {
    frame.current = 0;
    const g = geo.current;
    if (!g) return;
    for (const side of ["in", "out"] as const) {
      const f = g.fields[side];
      const list = order.current[side].flatMap((id) => {
        const s = sims.current.get(id);
        return s ? [{ id, s, y: f.y + s.sy.value + Math.min(ATTACH, s.h / 2) }] : [];
      });
      const ys = portYs(list.map((n) => n.y), g.band, PITCH);
      list.forEach(({ id, s, y }, i) => {
        const port = ys[i];
        const pts =
          side === "in"
            ? roadPoints({ x: f.x + s.sx.value + s.w, y }, { x: g.colL, y: port }, { leadOut: 18, leadIn: LEAD })
            : // an in-road mirrored: its long straight lead (where its words ride) beside the column, travelling out
              roadPoints({ x: -(f.x + s.sx.value), y }, { x: -g.colR, y: port }, { leadOut: 18, leadIn: LEAD })
                .map((q) => ({ x: -q.x, y: q.y }))
                .reverse();
        const d = roundedPath(pts, 22);
        // the straight run beside the column, where its words ride
        const leadRun = side === "in" ? Math.hypot(pts[pts.length - 1].x - pts[pts.length - 2].x, pts[pts.length - 1].y - pts[pts.length - 2].y) : Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
        const road = roadEls.current.get(id);
        if (road) {
          for (const path of road.querySelectorAll("path")) path.setAttribute("d", d);
          const notch = road.querySelector("rect");
          notch?.setAttribute("x", String((side === "in" ? g.colL : g.colR) - 3));
          notch?.setAttribute("y", String(port - 11));
          const dot = road.querySelector("circle");
          dot?.setAttribute("cx", String(side === "in" ? f.x + s.sx.value + s.w : f.x + s.sx.value));
          dot?.setAttribute("cy", String(y));
        }
        // its words ride the road itself, ending where it meets the column (in) or starting there (out)
        const core = road?.querySelector<SVGPathElement>(".neuron-road-core");
        const total = core?.getTotalLength?.() ?? 0;
        if (road && core && total) {
          // a road drawn in on pathLength=1 reads its offsets on that scale
          const unit = core.hasAttribute("pathLength") ? Number(core.getAttribute("pathLength")) / total : 1;
          const off = (side === "in" ? Math.max(0, total - TEXT_IN) : TEXT_IN) * unit;
          for (const tp of road.querySelectorAll("textPath")) tp.setAttribute("startOffset", off.toFixed(5));
          // fitted again only when its lead's room changes (in 8 px steps), not on every frame of a drag
          // (the bend's rounding takes 22 px of the run; under 56 px there's no room for words: the callout says them)
          const room = Math.floor((leadRun - 22 - TEXT_IN - 6) / 8) * 8;
          const spec = wordsOf.current.get(id);
          if (spec && road.dataset.room !== `${room}|${spec.key}`) {
            road.dataset.room = `${room}|${spec.key}`;
            const [top, says] = road.querySelectorAll<SVGTextPathElement>("textPath");
            const fits = room >= 56;
            road.classList.toggle("is-wordless", !fits);
            if (top) fitWords(top, { type: spec.type, text: fits ? spec.title : "" }, room);
            if (says) fitWords(says, { text: fits ? (spec.says ?? "") : "" }, room);
          }
          // under the pointer, one of its vehicles pulls off to the side of the lead and says what it carries
          if (hotRef.current === id) {
            const at = side === "in" ? Math.max(0, total - LEAD * 0.62) : Math.min(total, LEAD * 0.62);
            const pt = core.getPointAtLength(at);
            road.querySelector(".neuron-parked")?.setAttribute("transform", `translate(${pt.x.toFixed(1)} ${pt.y.toFixed(1)})`);
            const call = callout.current;
            if (call) {
              call.style.left = `${pt.x}px`;
              call.style.top = `${pt.y - PULL - 10}px`;
            }
          }
        }
      });
    }
  }, []);
  const drawSoon = useCallback(() => {
    if (!frame.current) frame.current = requestAnimationFrame(draw);
  }, [draw]);

  /** where roads may meet the column, in the stage's own space: beside the subject, between its council and its console */
  const readBand = useCallback((): Geo["band"] | null => {
    const st = stage.current;
    if (!st) return null;
    const top = st.getBoundingClientRect().top;
    const rel = (el: HTMLElement | null) => (el ? { top: el.getBoundingClientRect().top - top, bottom: el.getBoundingClientRect().bottom - top } : null);
    const c = rel(core.current) ?? { top: 0, bottom: st.clientHeight };
    const under = rel(councilEl.current)?.bottom ?? c.top - 80;
    const over = rel(consoleEl.current)?.top ?? c.bottom + 80;
    return { top: under + 30, bottom: Math.max(under + 30, over - 14), centre: (c.top + c.bottom) / 2 + 8 };
  }, []);
  /** the fields scrolled under the column: its ports moved with it */
  const onScroll = useCallback(() => {
    const band = readBand();
    if (!geo.current || !band) return;
    geo.current.band = band;
    drawSoon();
  }, [readBand, drawSoon]);

  /** read the stage once, say where every node should float, and send each there on its springs */
  const measure = useCallback(() => {
    const st = stage.current;
    const col = column.current;
    if (!st || !col) return;
    const w = st.clientWidth;
    const isNarrow = w < NARROW;
    setNarrow(isNarrow);
    if (isNarrow) {
      geo.current = null;
      for (const el of nodeEls.current.values()) el.style.translate = "";
      st.style.removeProperty("--need");
      return;
    }
    // the column's inside holds still while the fields scroll: it is as tall as what can be seen
    st.style.setProperty("--view-h", `${st.parentElement?.clientHeight ?? st.clientHeight}px`);
    const fields = {} as Geo["fields"];
    let need = 0;
    for (const side of ["in", "out"] as const) {
      const el = fieldEls.current[side];
      if (!el) continue;
      const f = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
      fields[side] = f;
      const list = order.current[side].flatMap((id) => {
        const node = nodeEls.current.get(id);
        return node ? [{ id, node }] : [];
      });
      const heights = list.map((n) => n.node.offsetHeight);
      const nodeW = Math.max(240, ...list.map((n) => n.node.offsetWidth));
      const at = floatNodes(heights, { w: f.w, h: f.h, nodeW, reserve: RESERVE, top: FIELD_TOP, gap: NODE_GAP });
      need = Math.max(need, f.y + fieldBottom(heights, at) + 28);
      list.forEach(({ id, node }, i) => {
        const size = { w: node.offsetWidth, h: heights[i] };
        const auto = { x: side === "in" ? at[i].x : f.w - size.w - at[i].x, y: at[i].y };
        const mine = placed.get(`${viewKey}/${id}`);
        const to = mine ? clampTo(mine, size, f) : auto;
        let s = sims.current.get(id);
        if (!s) {
          const sx = new Spring(to.x, NODE_SPRING);
          const sy = new Spring(to.y, NODE_SPRING);
          const write = () => {
            node.style.translate = `${sx.value.toFixed(1)}px ${sy.value.toFixed(1)}px`;
            drawSoon();
          };
          s = { sx, sy, side, ...size, off: [sx.onChange(write), sy.onChange(write)] };
          sims.current.set(id, s);
          write();
        } else {
          s.w = size.w;
          s.h = size.h;
          s.side = side;
          // re-point the writer at this element (a node can be remounted), then send it on
          s.off.forEach((f0) => f0());
          const s0 = s;
          const write = () => {
            node.style.translate = `${s0.sx.value.toFixed(1)}px ${s0.sy.value.toFixed(1)}px`;
            drawSoon();
          };
          s.off = [s.sx.onChange(write), s.sy.onChange(write)];
          write();
          if (held !== id) {
            s.sx.to(to.x);
            s.sy.to(to.y);
          }
        }
      });
    }
    for (const [id, s] of sims.current)
      if (!order.current.in.includes(id) && !order.current.out.includes(id)) {
        s.off.forEach((f0) => f0());
        sims.current.delete(id);
      }
    st.style.setProperty("--need", `${Math.ceil(need)}px`);
    geo.current = { fields, colL: col.offsetLeft, colR: col.offsetLeft + col.offsetWidth, band: readBand() ?? { top: 0, bottom: st.clientHeight, centre: st.clientHeight / 2 }, w };
    draw();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewKey, draw, drawSoon, held, readBand]);

  // measure after every render that changes what's on the stage, and whenever anything on it changes size
  useLayoutEffect(() => {
    measure();
  }, [measure, ids, narrow, m.missing]);
  useEffect(() => {
    if (typeof ResizeObserver === "undefined") return;
    let raf = 0;
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(measure);
    });
    for (const el of [stage.current, core.current, councilEl.current, consoleEl.current, ...nodeEls.current.values()]) if (el) ro.observe(el);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [measure, ids, narrow]);
  // the parked vehicle and its callout go where the hot road's lead is now
  useLayoutEffect(() => {
    if (hot) draw();
  }, [hot, draw]);
  useEffect(
    () => () => {
      cancelAnimationFrame(frame.current);
      for (const s of sims.current.values()) s.off.forEach((f0) => f0());
      sims.current.clear();
    },
    [],
  );

  // ---- picking a node up: it follows the pointer, its road with it; let go and it glides on, kept in its field
  const drag = useRef<{ id: string; px: number; py: number; x0: number; y0: number; moved: boolean; last: { t: number; x: number; y: number }; v: P } | null>(null);
  const onDown = (id: string) => (e: React.PointerEvent<HTMLDivElement>) => {
    if (narrow || e.button !== 0) return;
    if ((e.target as HTMLElement).closest("button, a, input, code, .neuron-sample, .flow-sample")) return;
    const s = sims.current.get(id);
    if (!s) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id, px: e.clientX, py: e.clientY, x0: s.sx.value, y0: s.sy.value, moved: false, last: { t: performance.now(), x: e.clientX, y: e.clientY }, v: { x: 0, y: 0 } };
    setHeld(id);
  };
  const onMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const s = d && sims.current.get(d.id);
    if (!d || !s) return;
    const dx = e.clientX - d.px;
    const dy = e.clientY - d.py;
    if (!d.moved && Math.hypot(dx, dy) < 3) return;
    d.moved = true;
    const now = performance.now();
    const dt = Math.max(1, now - d.last.t) / 1000;
    d.v = { x: (e.clientX - d.last.x) / dt, y: (e.clientY - d.last.y) / dt };
    d.last = { t: now, x: e.clientX, y: e.clientY };
    s.sx.set(d.x0 + dx);
    s.sy.set(d.y0 + dy);
    // a held card leans into its motion, at most 2.5° (DESIGN §1.5)
    nodeEls.current.get(d.id)?.style.setProperty("--lean", `${Math.max(-2.5, Math.min(2.5, d.v.x / 600)).toFixed(2)}deg`);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    setHeld(null);
    if (d) nodeEls.current.get(d.id)?.style.setProperty("--lean", "0deg");
    const s = d && sims.current.get(d.id);
    const f = d && s && geo.current?.fields[s.side];
    if (!d || !s || !f || !d.moved) return;
    // it glides on with the speed it had, to a rest inside its field
    const cap = (v: number) => Math.max(-2400, Math.min(2400, v));
    s.sx.fling(cap(d.v.x));
    s.sy.fling(cap(d.v.y));
    const rest = clampTo({ x: s.sx.goal, y: s.sy.goal }, s, f);
    s.sx.to(rest.x);
    s.sy.to(rest.y);
    placed.set(`${viewKey}/${d.id}`, rest);
  };

  const refOf = <T extends Element>(map: React.RefObject<Map<string, T>>, id: string) => (el: T | null) => {
    if (el) map.current.set(id, el);
    else map.current.delete(id);
  };

  const field = (side: "in" | "out", list: NodeSpec[]) => (
    <div
      className={`neuron-field is-${side}`}
      data-neuron-side={side}
      ref={(el) => {
        fieldEls.current[side] = el;
      }}
    >
      <div className="neuron-field-cap">
        <span className="f-eyebrow">{side === "in" ? "In" : "Out"}</span>
        <span className="neuron-field-count">
          {side === "in"
            ? `${m.inputs.length} wired${m.systems.length ? ` · ${m.systems.length} from outside` : ""}${m.openIn.length ? ` · ${m.openIn.length} open` : ""}`
            : `${m.outputs.length} wired${list.length - m.outputs.length > 0 ? ` · ${list.length - m.outputs.length} it could give` : ""}`}
        </span>
      </div>
      {list.length === 0 && <p className="neuron-note neuron-field-none">{side === "in" ? (m.subject.kind === "grid" ? "A grid's wires all run inside it." : "Nothing comes into it from outside.") : "Nothing leaves it."}</p>}
      {list.map((n, i) => (
        <div
          key={n.id}
          ref={refOf(nodeEls, n.id)}
          className={`neuron-node ${n.cls}${hot === n.id ? " is-hot" : ""}${held === n.id ? " is-held" : ""}`}
          style={{ "--tone": n.tone, "--i": i } as React.CSSProperties}
          data-neuron-node={n.id}
          {...n.attrs}
          onPointerDown={onDown(n.id)}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onPointerEnter={() => setHot(n.id)}
          onPointerLeave={() => setHot((h) => (h === n.id ? null : h))}
        >
          <div className="neuron-node-body">
            {n.body}
            {/* folded, there is no road to carry it: the node says it itself */}
            <p className="neuron-node-says">
              <b>{n.label.title}</b> {n.label.says}
            </p>
          </div>
        </div>
      ))}
    </div>
  );

  const roads = nodes.map((n, i) => ({ id: n.id, tone: n.tone, road: n.road, side: n.side, i, label: n.label, vehicle: vehicleOf(n.label.type) }));
  const hotRoad = hot ? roads.find((r) => r.id === hot) : undefined;
  wordsOf.current = new Map(roads.map((r) => [r.id, { type: r.label.type, title: r.label.title, says: r.label.says, key: `${r.label.type ?? ""}|${r.label.title}|${r.label.says ?? ""}` }]));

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
        <div className="neuron-scroll" onScroll={onScroll}>
          <div ref={stage} className={`neuron-stage${narrow ? " is-narrow" : ""}${hot ? " has-hot" : ""}${held ? " has-held" : ""}`} data-neuron-stage={narrow ? "folded" : "open"}>
            {/* the roads: under the nodes, over the paper. Vehicles run on the live ones, under each road's deck */}
            {!narrow && (
              <svg className="neuron-roads" aria-hidden>
                <defs>
                  {/* the vehicles' shapes, one per kind of data: drawn once, used by every road */}
                  {Object.entries(VEHICLE_SHAPES).map(([k, d]) => (
                    <path key={k} id={`${uid}-v-${k}`} className={`neuron-vehicle-shape is-${k}`} d={d} />
                  ))}
                </defs>
                {roads.map((r) => {
                  const core = `${uid}-c${r.i}`;
                  const mask = `${uid}-m${r.i}`;
                  const isHot = hot === r.id;
                  return (
                    <g
                      key={r.id}
                      ref={refOf(roadEls, r.id)}
                      className={`neuron-road is-${r.road} is-${r.side}${isHot ? " is-hot" : ""}${held === r.id ? " is-held" : ""}${r.label.bad ? " is-bad" : ""}`}
                      style={{ "--tone": r.tone, "--i": r.i } as React.CSSProperties}
                      data-road={r.id}
                      data-vehicle={r.vehicle}
                    >
                      {/* the road's own width, as a mask: its vehicles show only on it, and vanish into its ends */}
                      <mask id={mask} maskUnits="userSpaceOnUse" x="-10000" y="-10000" width="40000" height="40000">
                        <path className="neuron-road-mask" />
                      </mask>
                      <path className="neuron-road-bed" pathLength={1} />
                      {r.road === "live" && (
                        <g className="neuron-road-traffic" mask={`url(#${mask})`}>
                          {[0, 1, 2].map((k) => (
                            <g key={k} className="neuron-vehicle">
                              <use href={`#${uid}-v-${r.vehicle}`} />
                              <animateMotion dur="4.2s" begin={`${(-k * 1.4 - r.i * 0.53).toFixed(2)}s`} repeatCount="indefinite" rotate="auto">
                                <mpath href={`#${core}`} />
                              </animateMotion>
                            </g>
                          ))}
                        </g>
                      )}
                      {/* its deck: a glaze over the traffic, so the vehicles run under the road's surface */}
                      <path className="neuron-road-deck" />
                      <path id={core} className="neuron-road-core" pathLength={r.road === "maybe" ? undefined : 1} />
                      <path className="neuron-road-hit" onPointerEnter={() => setHot(r.id)} onPointerLeave={() => setHot((h) => (h === r.id ? null : h))} />
                      {/* its words: set and fitted to its lead by draw() (fitWords); the full words are the callout's */}
                      <g className="neuron-road-text" data-neuron-label={r.id} data-words={`${r.label.type ? `${r.label.type} · ` : ""}${r.label.title}${r.label.says ? ` — ${r.label.says}` : ""}`}>
                        <text className="neuron-road-text-top" dy={-(ROAD_W / 2 + 5)}>
                          <textPath href={`#${core}`} textAnchor={r.side === "in" ? "end" : "start"} />
                        </text>
                        <text className="neuron-road-text-says" dy={ROAD_W / 2 + 13}>
                          <textPath href={`#${core}`} textAnchor={r.side === "in" ? "end" : "start"} />
                        </text>
                      </g>
                      <rect className="neuron-road-port" width={5} height={16} rx={2.5} />
                      <circle className="neuron-road-end" r={3.5} />
                      {isHot && (
                        <g className="neuron-parked">
                          <g className="neuron-parked-car">
                            <use href={`#${uid}-v-${r.vehicle}`} />
                          </g>
                        </g>
                      )}
                    </g>
                  );
                })}
              </svg>
            )}

            {field("in", ins)}

            {/* ---- the subject: a column outlined down the stage, its council on top, its console at its foot ---- */}
            <div ref={column} className="neuron-column" data-neuron-core>
             <div className="neuron-column-in">
              <div ref={councilEl} className="neuron-council" data-neuron-council>
                {p.council}
              </div>
              <div className="neuron-subject">
                <div ref={core} className="neuron-core-card">
                  <span className="f-eyebrow neuron-kind">{SUBJECT_WORD[m.subject.kind]}</span>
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
                    <span className="neuron-presses">
                      <button type="button" className="f-pill" onClick={() => p.onGo!(m.cards[0]?.id ?? "")} data-neuron-go>
                        Go to it on the grid
                      </button>
                    </span>
                  )}
                </div>
                {(p.sources?.length ?? 0) > 0 && <Sources list={p.sources!} />}
                {p.history && <History h={p.history} canWrite={!!p.canWrite} onRevert={p.onRevert} onRevertTo={p.onRevertTo} onUndo={p.onUndoWire} onRedo={p.onRedoWire} />}
              </div>
              {p.console && p.console.state !== "off" && (
                <div ref={consoleEl} className="neuron-console" data-neuron-console>
                  <div className="neuron-console-head">
                    <span className="f-eyebrow">Console</span>
                    <span className="neuron-console-what">What happened here</span>
                    {p.onTerminal && (
                      <button type="button" className="f-pill" onClick={p.onTerminal} data-tip="The terminal on the server's computer">
                        Terminal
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
            </div>

            {field("out", outs)}

            {/* under the pointer: what the vehicle pulled off its road carries, in full */}
            {!narrow && hotRoad && (
              <div ref={callout} className={`neuron-callout is-${hotRoad.side}${hotRoad.label.bad ? " is-bad" : ""}`} style={{ "--tone": hotRoad.tone } as React.CSSProperties} data-neuron-callout={hotRoad.id} role="status">
                <span className="neuron-callout-top">
                  <span className="neuron-callout-type">{hotRoad.label.type ?? "—"}</span>
                  <b>{hotRoad.label.title}</b>
                </span>
                {hotRoad.label.says && (
                  <span className="neuron-callout-says">
                    {hotRoad.label.busy && <i className="f-dot is-live" aria-hidden />}
                    {hotRoad.label.says}
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
