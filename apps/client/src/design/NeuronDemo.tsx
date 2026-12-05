/**
 * #/design: the neuron view (neuron/NeuronFrame.tsx) from a made-up section. No server, no board: every state a
 * side can be in is here. Wide: the stage (floating nodes, roads, the outlined column) for a section with wires in and out, a connector's lists ready to pull, a page whose
 * live page isn't open, a fed table, the address for other programs, and its console; vehicles on the live roads
 * (a shape per kind of data), words riding the roads, where its app's code lives, and its connections over time.
 * Narrow: a card, stacked.
 */
import type { Outlet, TimelineEvent } from "@foundation/protocol";
import { CouncilView, type CouncilSeat } from "../characters/Council";
import { buildNeuron, type NeuronSnapshot } from "../neuron/model";
import { wireHistory } from "../neuron/history";
import { NeuronTerminal } from "../neuron/NeuronTerminal";
import { NeuronFrame, type ConsoleLine, type OutletsState, type SourceState, type WireHistoryState } from "../neuron/NeuronFrame";

const NOW = Date.UTC(2026, 10, 30, 15, 0);
const port = (id: string, name: string, dir: "in" | "out", type: string, outlet?: string) => ({ id, name, dir, type, ...(outlet ? { outlet } : {}) });

const SNAP: NeuronSnapshot = {
  board: "company",
  sections: {
    supply: { id: "supply", name: "Supply" },
    design: { id: "design", name: "Design" },
    floor: { id: "floor", name: "Factory floor" },
  },
  objects: [
    { id: "bom", sectionId: "supply", name: "BomForm", kind: "panel", panel: "connector", connector: "bomform", ports: [port("b_in", "in", "in", "json"), port("b_out", "out", "out", "json"), port("b_crit", "Critical · undocumented", "out", "data", "critical.undocumented")], outputs: { b_crit: { rows: [{ partNumber: "05506-10254" }, { partNumber: "05506-10311" }] } } },
    { id: "part", sectionId: "supply", name: "Airform BOM", kind: "panel", panel: "app", url: "https://partform.apps.normallab.co/", ports: [] },
    { id: "crit", sectionId: "supply", name: "Critical · undocumented · from BomForm", kind: "table" },
    { id: "vision", sectionId: "design", name: "Vision", kind: "panel", panel: "connector", connector: "vision", ports: [port("v_out", "out", "out", "cad")], outputs: { v_out: { name: "fan-hub-rev-c.step", url: "/files/f1" } } },
    { id: "brief", sectionId: "design", name: "Fan hub brief", kind: "note" },
    { id: "stations", sectionId: "floor", name: "Stations", kind: "table" },
    { id: "ff", sectionId: "floor", name: "FactoryForm", kind: "panel", panel: "connector", connector: "factoryform", ports: [port("f_in", "in", "in", "bom")] },
  ],
  links: [
    { id: "l1", from: { panel: "vision", port: "v_out" }, to: { panel: "bom", port: "b_in" }, label: "designs → parts & BOM lines" },
    { id: "l2", from: { panel: "brief", port: "text" }, to: { panel: "bom", port: "b_in" }, label: "the brief" },
    { id: "l3", from: { panel: "bom", port: "b_crit" }, to: { panel: "crit", port: "rows" }, label: "Critical · undocumented" },
    { id: "l4", from: { panel: "crit", port: "rows" }, to: { panel: "stations", port: "rows" }, label: "parts to chase" },
    { id: "l5", from: { panel: "bom", port: "b_out" }, to: { panel: "ff", port: "f_in" }, label: "BOMs & critical parts" },
  ],
};

const outlet = (id: string, name: string, from: string, columns: string[], rows: number, sample: Outlet["sample"], port?: string): Outlet => ({ id, name, from, columns, rows, sample, ...(port ? { port } : {}) });
const OUTLETS: Record<string, OutletsState> = {
  bom: {
    state: "ok",
    outlets: [
      outlet("certProjects", "Cert projects", "BomForm", ["code", "agency", "stage", "itemsTotal", "itemsResolved", "itemsOpen"], 5, [
        { code: "UL-60335-2-40", agency: "UL", stage: "construction_review", itemsTotal: 64, itemsResolved: 32, itemsOpen: 32 },
        { code: "FCC-15B", agency: "FCC", stage: "testing", itemsTotal: 12, itemsResolved: 9, itemsOpen: 3 },
        { code: "NYSERDA-CH", agency: "NYSERDA", stage: "submitted", itemsTotal: 8, itemsResolved: 8, itemsOpen: 0 },
      ], "b_out"),
      outlet("critical.undocumented", "Critical · undocumented", "BomForm", ["partNumber", "name", "vendor", "docStatus"], 2, [
        { partNumber: "05506-10254", name: "R32 compressor", vendor: "Mitsubishi", docStatus: "missing" },
        { partNumber: "05506-10311", name: "Digital expansion valve", vendor: null, docStatus: "requested" },
      ], "b_crit"),
      outlet("costs", "Costs", "BomForm", ["code", "partCount", "pricedPartCount", "missingPriceCount"], 3, [
        { code: "A7_ODU", partCount: 276, pricedPartCount: 231, missingPriceCount: 45 },
        { code: "A7_IDU", partCount: 118, pricedPartCount: 110, missingPriceCount: 8 },
      ]),
    ],
  },
  part: { state: "ok", outlets: [], why: "Its live page isn't open. Go live on the card first: the tables are read from the page as you see it." },
};

const LINES: ConsoleLine[] = [
  { id: "1", at: NOW - 38 * 60_000, who: "Josh Leong", by: "person", text: "added the card BomForm" },
  { id: "2", at: NOW - 21 * 60_000, who: "Garnet", by: "agent", text: "read BomForm's lists" },
  { id: "3", at: NOW - 20 * 60_000, who: "Garnet", by: "agent", text: "pulled “critical.undocumented” out of a card into a table (2 rows)" },
  { id: "4", at: NOW - 6 * 60_000, who: "Foundation", by: "system", text: "BomForm is offline — the Data Room answered 503", bad: true },
  { id: "5", at: NOW - 5 * 60_000, who: "Foundation", by: "system", text: "BomForm answered again: 2 rows → Critical · undocumented" },
];

const seat = (id: string, name: string, hue: number, status: CouncilSeat["status"], doing?: string): CouncilSeat => ({ id, name, agentName: "Claude", agentKey: "claude", provider: "claude", where: "cloud", service: "Claude Code on the server, on its Claude subscription", tools: true, place: "supply", postedBy: "Josh", hue, status, doing, mood: status === "working" ? "working" : "idle" });
const SEATS = [seat("a", "Garnet", 0, "working", "pulling the undocumented parts into a table"), seat("b", "Lark", 2, "idle")];

const SOURCES: SourceState[] = [
  {
    card: "part",
    name: "Airform BOM",
    state: "ok",
    source: {
      kind: "github",
      name: "joshleong/PartForm",
      url: "https://github.com/joshleong/PartForm",
      branch: "main",
      commits: [
        { sha: "9c41e2a", message: "BOM export keeps the vendor column", author: "Josh Leong", at: NOW - 40 * 60_000, url: "https://github.com/joshleong/PartForm" },
        { sha: "17ab0f3", message: "Registered parts: page through 50 at a time", author: "Garnet", at: NOW - 5 * 3600_000 },
        { sha: "e0d9c55", message: "First press opens the parts list", author: "Josh Leong", at: NOW - 30 * 3600_000 },
      ],
    },
  },
];

let ev = 0;
const wire = (kind: "wire.add" | "wire.remove", id: string, from: string, fromPort: string, to: string, toPort: string, who: string, ago: number): TimelineEvent => ({
  id: `d${++ev}`,
  board: "company",
  section: "supply",
  at: NOW - ago * 60_000,
  kind,
  actor: { kind: who === "Garnet" ? "agent" : "person", id: who, name: who },
  object: id,
  text: "",
  data: { from, to, fromPort, toPort },
});
const HISTORY: WireHistoryState = {
  state: "ok",
  canUndo: true,
  canRedo: false,
  entries: wireHistory(
    [
      wire("wire.add", "l1", "vision", "v_out", "bom", "b_in", "Josh Leong", 90),
      wire("wire.add", "l0", "brief", "text", "bom", "b_in", "Josh Leong", 70),
      wire("wire.add", "l3", "bom", "b_crit", "crit", "rows", "Garnet", 20),
      wire("wire.remove", "l0", "brief", "text", "bom", "b_in", "Josh Leong", 9),
      wire("wire.add", "l5", "bom", "b_out", "ff", "f_in", "Josh Leong", 8),
    ],
    Object.fromEntries(SNAP.links.map((l) => [l.id, l])),
    new Set(["bom", "part", "crit"]),
    (id) => SNAP.objects.find((o) => o.id === id)?.name,
  ),
};

const MCP = { all: "http://localhost:4410/mcp?board=company", code: "http://localhost:4410/mcp?board=company&mode=code" };
const none = () => {};

export function NeuronDemo() {
  const section = buildNeuron(SNAP, { kind: "section", id: "supply" });
  const card = buildNeuron(SNAP, { kind: "card", id: "crit" });
  const council = <CouncilView inline title="Supply" kind="section" seats={SEATS} canAsk onSay={none} onAdd={none} onAbout={none} onPanel={none} />;
  return (
    <>
      <div className="design-note">A section: its council over it, lanes in and out by type, a connector's lists (one pulled, two not), a page that isn't live, and its console</div>
      <div data-design-neuron="section">
        <NeuronFrame
          inline
          model={section}
          crumbs={[
            { label: "Grid", subject: { kind: "grid" } },
            { label: "Supply", subject: { kind: "section", id: "supply" } },
          ]}
          council={council}
          outlets={OUTLETS}
          work={(l) => (l.id === "l4" ? { kind: "ok", text: "2 of 2 rows → Stations" } : l.id === "l1" ? { kind: "working", text: "FactoryForm is working…" } : undefined)}
          console={{ state: "ok", lines: LINES }}
          mcp={MCP} onConnect={none}
          canWrite
          busy="bom:costs"
          onClose={none}
          onGo={none}
          onSubject={none}
          onPull={none}
          onCsv={none}
          onRefresh={none}
          onGoLive={none}
          onTableCsv={none}
          onCopy={none}
          onTerminal={none}
          sources={SOURCES}
          history={HISTORY}
          onRevert={none}
          onRevertTo={none}
          onUndoWire={none}
          onRedoWire={none}
          onTap={none}
          terminal={<NeuronTerminal node="Supply" seats={[{ id: "garnet", name: "Garnet" }]} canAsk canShell={false} onSay={async () => ({ name: "Garnet" })} />}
        />
      </div>
      <div className="adapt-row">
        <div style={{ width: 520 }}>
          <div className="design-note">A card (a fed table), 520 px: the subject first, then in and out · a viewer: nothing to pull, no address</div>
          <div data-design-neuron="card">
            <NeuronFrame
              inline
              model={card}
              crumbs={[
                { label: "Grid", subject: { kind: "grid" } },
                { label: "Supply", subject: { kind: "section", id: "supply" } },
                { label: card.title, subject: { kind: "card", id: "crit" } },
              ]}
              work={(l) => (l.id === "l3" ? { kind: "ok", text: "2 of 2 rows → Critical · undocumented" } : undefined)}
              console={{ state: "ok", lines: [] }}
              mcp={null}
              canWrite={false}
              onTableCsv={none}
              onGo={none}
            />
          </div>
        </div>
        <div style={{ width: 400 }}>
          <div className="design-note">The grid, 400 px · its console can't be read</div>
          <div data-design-neuron="grid">
            <NeuronFrame inline model={buildNeuron(SNAP, { kind: "grid" })} crumbs={[{ label: "Grid", subject: { kind: "grid" } }]} outlets={{ bom: { state: "loading", outlets: [] }, part: OUTLETS.part }} console={{ state: "error", lines: [], why: "Can't reach the Foundation server" }} mcp={MCP} onConnect={none} canWrite onCopy={none} onGoLive={none} />
          </div>
        </div>
      </div>
    </>
  );
}
