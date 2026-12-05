/**
 * `#/design` → Sheet and channels (2026-12-03): the full-size sheet's parts and the channels under the
 * sections, drawn from the same classes and the real router, with made-up data. Nothing here reads a board.
 */

import { polyline, route } from "../shell/wireGeometry";
import { FUNCTIONS } from "../engine/formula";
import "../sheets/sheet.css";

const ROWS: Array<[string, string, string]> = [
  ["What", "Value", "Note"],
  ["On hand", "16", ""],
  ["Worth", "102", "6.375"],
  ["Target", "25", ""],
  ["On order", "30", ""],
];

/** the sheet at rest on a formula cell: the bar, what the cell reads outlined, the names beside it, the tabs */
export function SheetSpecimen() {
  const CW = 136;
  const RH = 30;
  const HEAD = 28;
  const NUMW = 52;
  const box = (c0: number, r0: number, c1 = c0, r1 = r0) => ({ left: NUMW + c0 * CW, top: HEAD + r0 * RH, width: (c1 - c0 + 1) * CW, height: (r1 - r0 + 1) * RH });
  return (
    <div className="sheet-page design-sheet" style={{ position: "relative", height: 420 }} data-design-sheet>
      <div className="sheet-body" style={{ paddingTop: "var(--space-3)" }}>
        <div className="sheet-main">
          <div className="sheet-title-row">
            <input className="note-page-title sheet-title" defaultValue="Summary" readOnly aria-label="The table's name" />
            <span className="sheet-size">3 × 5</span>
            <button type="button" className="f-pill">
              Add a row
            </button>
            <button type="button" className="f-pill">
              Copy as CSV
            </button>
          </div>
          <div className="sheet-bar">
            <span className="sheet-name-box">C3</span>
            <span className="sheet-fx" aria-hidden>
              fx
            </span>
            <input className="sheet-bar-input" defaultValue="=ROUND(B3/B2, " readOnly aria-label="What C3 holds, as typed" />
          </div>
          <div className="sheet-hint">
            <span className="sheet-signature">
              <b>ROUND</b>({FUNCTIONS.ROUND.args})<i>{FUNCTIONS.ROUND.about}</i>
            </span>
            <span className="sheet-point">Press a cell, or drag over several, to write it here</span>
          </div>
          <div className="sheet-scroll" style={{ minHeight: 0 }}>
            <div className="sheet-plane" style={{ width: NUMW + 3 * CW, height: HEAD + ROWS.length * RH }}>
              <div className="sheet-heads" style={{ height: HEAD }}>
                <span className="sheet-corner" style={{ width: NUMW }} />
                {["A", "B", "C"].map((c) => (
                  <span key={c} className={`sheet-colhead${c === "C" ? " is-on" : ""}`} style={{ width: CW, display: "grid", placeItems: "center" }}>
                    {c}
                  </span>
                ))}
              </div>
              {ROWS.map((row, r) => (
                <div key={r} className="sheet-row" style={{ top: HEAD + r * RH, height: RH }}>
                  <span className={`sheet-num${r === 2 ? " is-on" : ""}`} style={{ width: NUMW, display: "grid", placeItems: "center" }}>
                    {r + 1}
                  </span>
                  {row.map((v, c) => (
                    <div key={c} className={`sheet-cell${r === 0 ? " is-header" : ""}${r > 0 && c > 0 && v ? " is-num" : ""}${r > 0 && c > 0 && v && !(r === 3 && c === 1) ? " is-formula" : ""}`}>
                      <span className="sheet-text">{v}</span>
                    </div>
                  ))}
                </div>
              ))}
              <div className="sheet-reads" style={box(1, 1, 1, 2)} />
              <div className="sheet-active" style={box(2, 2)} />
            </div>
          </div>
          <div className="sheet-status">
            <span>3 filled</span>
            <span>Sum 148</span>
            <span>Average 49.3333</span>
          </div>
        </div>
        <aside className="sheet-side">
          <section className="sheet-side-part">
            <h3 className="sheet-eyebrow">
              C3<i>a formula</i>
            </h3>
            <ul className="sheet-list">
              <li>
                <span className="sheet-chip is-reads">Summary!B2:B3</span>
              </li>
            </ul>
          </section>
          <section className="sheet-side-part">
            <h3 className="sheet-eyebrow">
              This table reads<i>3</i>
            </h3>
            <ul className="sheet-list">
              <li>
                <span className="sheet-chip is-formula">
                  Parts<i>by formula</i>
                </span>
              </li>
              <li>
                <span className="sheet-chip is-wire">
                  Feed<i>by wire · orders</i>
                </span>
              </li>
              <li>
                <span className="sheet-chip is-map">
                  Sites<i>as pins on a map</i>
                </span>
              </li>
            </ul>
          </section>
          <section className="sheet-side-part is-names">
            <h3 className="sheet-eyebrow">Names a formula can use</h3>
            <div className="sheet-names">
              <span className="sheet-names-label">Other tables</span>
              <span className="sheet-chip">Parts · Qty</span>
              <span className="sheet-chip">Parts · Unit cost</span>
              <span className="sheet-names-label">Notes and cards</span>
              <span className="sheet-chip">Target · text</span>
              <span className="sheet-chip">Feed · orders</span>
            </div>
          </section>
        </aside>
      </div>
      <nav className="sheet-tabs">
        <div className="sheet-tab-group">
          <span className="sheet-tab-section">Inventory</span>
          <span className="sheet-tab" style={{ display: "grid", placeItems: "center" }}>
            Parts
          </span>
        </div>
        <div className="sheet-tab-group">
          <span className="sheet-tab-section">Report</span>
          <span className="sheet-tab is-on" style={{ display: "grid", placeItems: "center" }}>
            Summary
          </span>
        </div>
      </nav>
    </div>
  );
}

/** two sections and the channel between their tables: at rest under the paper, and lit from the reading table's nub */
export function ChannelSpecimen() {
  const scene = (lit: boolean) => {
    const a = { x: 34, y: 44, w: 110, h: 70 };
    const b = { x: 290, y: 74, w: 110, h: 70 };
    const pts = route({ x: a.x + a.w, y: a.y + 14 }, { x: b.x, y: b.y + 14 }, { src: a, dst: b });
    const d = polyline(pts);
    const wires = (
      <svg className={`design-channel-wires${lit ? " is-lifted" : ""}`} width="440" height="180" viewBox="0 0 440 180">
        <g className={`pipe is-live${lit ? " is-hover" : ""}`} style={{ ["--wire-tone" as string]: "var(--color-wire-formula)", ...(lit ? { ["--pipe-opacity" as string]: 1 } : {}) }}>
          <path className="pipe-lane" d={d} />
          <path className="pipe-wire" d={d} />
          <path className="pipe-pulse" d={d} />
        </g>
      </svg>
    );
    return (
      <div className="design-channel" data-design-channel={lit ? "lit" : "rest"}>
        {wires}
        {[
          { x: 14, name: "Inventory", card: a },
          { x: 232, name: "Report", card: b },
        ].map((s) => (
          <div key={s.name} className="design-channel-section" style={{ left: s.x, top: 12, width: 194, height: 156 }}>
            <span>{s.name}</span>
          </div>
        ))}
        {[
          { r: a, name: "Parts", nub: "out" },
          { r: b, name: "Summary", nub: "in" },
        ].map((c) => (
          <div key={c.name} className="design-channel-card" style={{ left: c.r.x, top: c.r.y, width: c.r.w, height: c.r.h }}>
            <b>{c.name}</b>
            <span className={`nub nub-${c.nub}`} style={{ top: 14, ["--wire-tone" as string]: "var(--color-wire-formula)", ...(lit && c.nub === "in" ? { opacity: 1, transform: "scale(1.3)" } : {}) }} />
          </div>
        ))}
        <em>{lit ? "The pointer on Summary's input: over the cards, flowing" : "At rest: under the sections, through their paper"}</em>
      </div>
    );
  };
  return (
    <div className="design-channels">
      {scene(false)}
      {scene(true)}
    </div>
  );
}
