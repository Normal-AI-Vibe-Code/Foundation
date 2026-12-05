import type { ReactNode } from "react";
import { MenuBody, MenuScopeTab } from "../components/ContextMenu";
import type { MenuGroup, MenuItem } from "../components/menuLayout";
import { hintLabel, hintMarkup } from "../lib/scrollHint";
import { FullscreenButton } from "../components/Fullscreen";
import { keys } from "../lib/keys";

/**
 * What the pointer does, on `#/design` ("Using a card"), 2026-11-17:
 *
 *  - **what a left press picks up**: a card moves by its bar; an image or a
 *    video anywhere on it (2026-11-24), its buttons in its top-right corner;
 *  - **the mark that says a card scrolls**: Alt + scroll, on a card with more
 *    in it than fits, and how it's put away;
 *  - **a section's right-click menu**: the council across the top, Add and
 *    Live side by side, the grid's own actions as a row of icons that name
 *    themselves on roll-over.
 *
 * The same classes and the same components the grid uses (ObjectFrame's
 * markup, lib/scrollHint's mark, ContextMenu's MenuBody), held still.
 */

/** a note's words' menu (RichText.tsx), held still: lines of buttons under the tab */
const NOTE_MENU: MenuItem[] = [
  { row: "marks", glyph: <b>B</b>, label: "Bold", on: true },
  { row: "marks", glyph: <i>I</i>, label: "Italic" },
  { row: "marks", glyph: <u>U</u>, label: "Underline" },
  { row: "marks", glyph: <s>S</s>, label: "Strikethrough" },
  { row: "marks", gap: true, icon: "⌁", label: "Link the selected words…" },
  { row: "blocks", short: "¶", label: "Body", on: true },
  { row: "blocks", short: "H1", label: "Title" },
  { row: "blocks", short: "H2", label: "Heading" },
  { row: "blocks", short: "H3", label: "Subheading" },
  { row: "blocks", gap: true, short: "•", label: "Bulleted list" },
  { row: "blocks", short: "1.", label: "Numbered list" },
  { row: "clip", short: "Cut", label: "Cut" },
  { row: "clip", short: "Copy", label: "Copy" },
  { row: "clip", short: "Paste", label: "Paste" },
  { row: "clip", gap: true, short: "A−", label: "Smaller text" },
  { row: "clip", short: "A+", label: "Larger text" },
  { divider: true },
  { row: "card", icon: "@", label: "Ping someone about this…" },
  { row: "card", icon: "◎", label: "Frame it" },
  { row: "card", icon: "⤢", label: "Full screen" },
  { row: "card", icon: "✥", label: "Float freely" },
  { row: "card", icon: "⌁", label: "Copy a link to it" },
  { row: "card", icon: "🗑", label: "Remove this note", danger: true },
];

const LINES = [
  "Rim drive, rev C",
  "Bearing seat reamed to H7; the press fit holds at 60 °C.",
  "Stator potted in two pours. The second one cured overnight.",
  "Thrust measured on the pond rig: 41 N at 600 W.",
  "Next: the 5-blade ring, then the duct with the longer lip.",
  "Open: salt fog on the magnet coating, and the cable gland.",
];

/** an image card, as ObjectFrame draws one (chrome "icons") */
function Picture({ state }: { state?: string }) {
  return (
    <div className={`frame-anchor chrome-icons chrome-demo oncall-static${state ? ` ${state}` : ""}`} style={{ width: 240 }}>
      <div className="frame-card media-card">
        <div className="frame-body media-body">
          <div className="oncall-media" style={{ width: 240, height: 150 }} />
        </div>
        <div className="frame-corner">
          <button className="frame-icon" aria-label="Invert on dark" data-tip="Invert on dark">
            ◐
          </button>
          <FullscreenButton id="design-picture" round />
        </div>
        <div className="map-resize" data-tip="Resize" />
      </div>
    </div>
  );
}

/** a note with more in it than fits, wearing the mark */
function Scrolling({ x, children }: { x?: boolean; children?: ReactNode }) {
  return (
    <div className="frame-anchor chrome-bar chrome-demo oncall-static" style={{ width: 300 }}>
      <div className="frame-card">
        <div className="frame-body note-body">
          <div className="note-inner" style={{ height: 170 }}>
            <div className="note-rendered is-scrolling">
              {LINES.map((l, i) => (i === 0 ? <h3 key={i}>{l}</h3> : <p key={i}>{l}</p>))}
            </div>
          </div>
        </div>
        {children}
        {/* the mark itself: lib/scrollHint.ts's own markup */}
        <div className={`scroll-hint is-on${x ? " is-shown-x" : ""}`} role="note" aria-label={hintLabel()} data-tip={hintLabel()} dangerouslySetInnerHTML={{ __html: hintMarkup() }} />
      </div>
    </div>
  );
}

const tag = (group: MenuGroup, items: MenuItem[]): MenuItem[] => items.map((it) => ({ ...it, group }));
/** a section's menu as components/sectionMenu.ts lists it (nothing here acts) */
const MENU: MenuItem[] = [
  { icon: "⚇", label: "Council: ask this section's agents…", agent: true },
  ...tag("add", [
    { heading: "Add" },
    { icon: "¶", label: "Note" },
    { icon: "⊞", label: "Table" },
    { icon: "◍", label: "Map" },
    { icon: "⇪", label: "Image, video or file…" },
    { icon: "◳", label: "App or web page…" },
  ]),
  ...tag("live", [
    { heading: "Live" },
    { icon: "✦", label: "Agents card", agent: true },
    { icon: "◐", label: "Huddle" },
    { icon: "#", label: "Slack channel" },
    { icon: "▣", label: "Machine" },
    { icon: "☺", label: "Character: 3D" },
    { icon: "☺", label: "Character: mesh avatar" },
    { icon: "◨", label: "All agents on this grid" },
  ]),
  ...tag("grid", [
    { icon: "⤢", label: "Open as its own grid" },
    { icon: "←", label: "Insert section left" },
    { icon: "→", label: "Insert section right" },
    { icon: "↑", label: "Insert section above" },
    { icon: "↓", label: "Insert section below" },
    { icon: "◫", label: "Split column" },
    { icon: "⬓", label: "Split row" },
    { icon: "◳", label: "Let Moneyform fill the section" },
    { icon: "🗑", label: "Remove section…", danger: true },
  ]),
];
const CELL_MENU: MenuItem[] = [
  { icon: "+", label: "Create section at B2" },
  { icon: "✦", label: "Create it and ask an agent to build it…", agent: true },
];

export function PointerDemo() {
  return (
    <div data-pointer-demo>
      <div className="adapt-row">
        <div className="oncall-cell">
          <Picture state="is-live-demo" />
          <div className="effect-label">Live: put the pointer on it. Its buttons come in at the top right, full screen last; press anywhere else on it to pick it up</div>
        </div>
        <div className="oncall-cell">
          <Picture state="is-hover" />
          <div className="effect-label">An image or a video has no bar and no ✕: the picture is the handle; it goes from its right-click menu or with Delete, and {keys("mod+Z")} brings it back</div>
        </div>
        <div className="oncall-cell">
          <Scrolling />
          <div className="effect-label">More in it than fits, pointer at rest: a 20 px mark by the scroll line, and the key. Its label: “{hintLabel()}”</div>
        </div>
        <div className="oncall-cell">
          <Scrolling x />
          <div className="effect-label">Pointer on the mark: ✕ (“Got it”) puts it away for good on this device. It also stops after three Alt-scrolls</div>
        </div>
      </div>
      <div className="adapt-row pointer-demo-menus">
        <div className="pointer-demo-menu">
          <div className="context-menu is-grouped is-specimen" role="menu" data-menu-specimen="section">
            <MenuBody items={MENU} />
          </div>
          <div className="effect-label">A section's menu: the council, then Add and Live side by side, then the grid's own actions as icons. Roll over one for its name; Remove is last, apart, in the bad colour</div>
        </div>
        <div className="pointer-demo-menu is-narrow">
          <div className="context-menu is-grouped is-specimen" role="menu" data-menu-specimen="narrow">
            <MenuBody items={MENU} />
          </div>
          <div className="effect-label">On a window too narrow for two columns they stack, and the row wraps</div>
        </div>
        <div className="pointer-demo-menu">
          <div className="context-menu is-specimen" role="menu" data-menu-specimen="note">
            <MenuScopeTab kind="Selected text" name="“reamed to H7”" />
            <MenuBody items={NOTE_MENU} />
          </div>
          <div className="effect-label">A note's words: the tab says it's the text's menu and which words; each kind of thing is a line of buttons that name themselves on roll-over (marks, blocks, clipboard and size, then the card's own). The words wear the ring while it's open</div>
        </div>
        <div className="pointer-demo-menu">
          <div className="context-menu is-specimen" role="menu" data-menu-specimen="cell">
            <MenuBody items={CELL_MENU} />
          </div>
          <div className="effect-label">An empty cell's menu stays a list</div>
        </div>
      </div>
    </div>
  );
}
