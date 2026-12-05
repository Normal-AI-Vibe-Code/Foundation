/**
 * The node an agent is working on (2026-12-03, Josh: "when you type into the terminal the agent understands that
 * it is working on the context of this node and its inputs and outputs"). A line typed in a node's terminal in the
 * neuron view names the node (`focus`: a card or a section on the grid, never anything else); the server reads
 * that node off the board and gives the agent its picture: what it is, where it is, its ports, and the wires into
 * and out of it with what each carries now. The request names the node; what is said about it is the board's.
 */

import { boardMaps, type LinkDoc, type ObjectDoc, type PanelDoc } from "@foundation/protocol";
import { getBoard } from "./boards.ts";

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** what a value on a port is, in a few words: its summary, or how many rows and which columns */
function peekValue(v: unknown): string {
  if (v === undefined || v === null) return "nothing on it yet";
  if (typeof v === "string") return clip(JSON.stringify(v), 140);
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  const o = v as { summary?: unknown; rows?: unknown[] };
  const rows = Array.isArray(o.rows) ? o.rows : Array.isArray(v) ? (v as unknown[]) : null;
  const cols = rows?.[0] && typeof rows[0] === "object" ? Object.keys(rows[0] as object).slice(0, 10) : [];
  const parts = [typeof o.summary === "string" ? clip(o.summary, 120) : "", rows ? `${rows.length} row${rows.length === 1 ? "" : "s"}${cols.length ? ` (${cols.join(", ")})` : ""}` : ""].filter(Boolean);
  return parts.join(" · ") || clip(JSON.stringify(v), 140);
}

/** is `focus` a node on this grid an agent may be pointed at: a card, or a section */
export function isFocus(boardId: string, focus: string): boolean {
  const m = boardMaps(getBoard(boardId).doc);
  return m.objects.has(focus) || m.sections.has(focus);
}

/** the node, as the agent is told it: a `<focus>` block, or "" when it isn't on the grid any more */
export function focusBlock(boardId: string, focus: string): string {
  const m = boardMaps(getBoard(boardId).doc);
  const sec = m.sections.get(focus);
  const card = m.objects.get(focus) as ObjectDoc | undefined;
  if (!sec && !card) return "";
  // the cards that make up the node: the card, or every card in the section (and the sections in it)
  const inside = new Set<string>();
  if (card) inside.add(card.id);
  else {
    const secs = new Set([focus]);
    for (let grew = true, guard = 0; grew && guard < 16; guard++) {
      grew = false;
      for (const s of m.sections.values()) if (s.parent && secs.has(s.parent) && !secs.has(s.id)) (secs.add(s.id), (grew = true));
    }
    for (const o of m.objects.values()) if (secs.has(o.sectionId)) inside.add(o.id);
  }
  const nameOf = (id: string) => {
    const o = m.objects.get(id) as ObjectDoc | undefined;
    return o ? `${o.name}${o.sectionId && m.sections.get(o.sectionId) ? ` (in ${m.sections.get(o.sectionId)!.name})` : ""}` : "a card that's gone";
  };
  const portOf = (panel: string, port: string) => (m.objects.get(panel) as PanelDoc | undefined)?.ports?.find((p) => p.id === port);
  const valueOf = (l: LinkDoc) => (m.objects.get(l.from.panel) as PanelDoc | undefined)?.outputs?.[l.from.port];
  const line = (l: LinkDoc, dir: "in" | "out") => {
    const from = portOf(l.from.panel, l.from.port);
    const to = portOf(l.to.panel, l.to.port);
    const type = from?.type ?? to?.type ?? "json";
    // a table's port isn't on a list of its own: its id is its name ("rows")
    const there = dir === "in" ? `from ${nameOf(l.from.panel)} · ${from?.name ?? l.from.port}` : `to ${nameOf(l.to.panel)} · ${to?.name ?? l.to.port}`;
    const here = dir === "in" ? `into ${nameOf(l.to.panel)} · ${to?.name ?? l.to.port}` : `out of ${nameOf(l.from.panel)} · ${from?.name ?? l.from.port}`;
    return `- [${type}] ${l.label ? `“${clip(l.label, 60)}” ` : ""}${there}, ${here}: ${peekValue(valueOf(l))}`;
  };
  const links = [...m.links.values()];
  const ins = links.filter((l) => inside.has(l.to.panel) && !inside.has(l.from.panel));
  const outs = links.filter((l) => inside.has(l.from.panel) && !inside.has(l.to.panel));
  const within = links.filter((l) => inside.has(l.from.panel) && inside.has(l.to.panel)).length;

  const head: string[] = [];
  if (card) {
    const p = card as PanelDoc;
    const what = card.kind === "panel" ? (p.panel === "connector" ? `connector card (${p.connector})` : `${p.panel} card`) : card.kind;
    head.push(`${/^[aeiou]/i.test(what) ? "an" : "a"} ${what} “${card.name}”${m.sections.get(card.sectionId) ? ` in the section “${m.sections.get(card.sectionId)!.name}”` : ""}`);
    if (p.url) head.push(`its page: ${p.url}`);
    if (p.repo) head.push(`its code: ${p.repo}`);
    const open = (p.ports ?? []).filter((x) => !links.some((l) => (l.from.panel === p.id && l.from.port === x.id) || (l.to.panel === p.id && l.to.port === x.id)));
    if (open.length) head.push(`open ports (nothing wired): ${open.map((x) => `${x.dir} “${x.name}” [${x.type ?? "json"}]`).join(", ")}`);
  } else {
    const cards = [...inside].map((id) => m.objects.get(id) as ObjectDoc).filter(Boolean);
    head.push(`the section “${sec!.name}”, holding ${cards.length} card${cards.length === 1 ? "" : "s"}: ${cards.slice(0, 20).map((c) => `${c.name} (${c.kind === "panel" ? (c as PanelDoc).panel : c.kind})`).join(", ")}${cards.length > 20 ? " …" : ""}`);
    if (within) head.push(`${within} wire${within === 1 ? "" : "s"} run inside it`);
  }
  return [
    `<focus node="${esc(card?.name ?? sec!.name)}" id="${esc(focus)}">`,
    "The person is talking to you from this node's terminal in the neuron view: what they say is about this node, its inputs and its outputs, unless they say otherwise. Work on it, and wire into or out of it through its ports.",
    ...head.map((h) => `It is ${h === head[0] ? h : `— ${h}`}`.replace(/^It is — /, "")),
    `Inputs (${ins.length}):`,
    ...(ins.length ? ins.slice(0, 24).map((l) => line(l, "in")) : ["- none wired"]),
    `Outputs (${outs.length}):`,
    ...(outs.length ? outs.slice(0, 24).map((l) => line(l, "out")) : ["- none wired"]),
    "</focus>",
  ].join("\n");
}
