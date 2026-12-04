import { FxRows, TextSpecimen } from "../components/TextView";
import "../components/text-view.css";
import "./text-demo.css";

/**
 * A Text, on `#/design` ("Text"), 2026-12-04: one line set large, standing on a section's own paper. The grid's own
 * markup and effects (components/TextView.tsx's TextSpecimen), held still; nothing here writes.
 *
 *  - at rest, no paper: only the words; under the pointer, a dashed hairline and its corner (emoji, effect, paper);
 *  - written in: the caret's field in the same type;
 *  - sizes: 24, 48 (a new one), 96: the box is its words';
 *  - with paper; the effect menu;
 *  - each effect live: the letters' four, then the particles' three beside a card they bounce off.
 */
export function TextDemo() {
  return (
    <div data-text-demo>
      <div className="adapt-row">
        <div className="oncall-cell">
          <div className="text-demo-stage">
            <TextSpecimen text="Launch day 🚀" />
          </div>
          <div className="effect-label">At rest: no fill, no edge, no shadow. Only the words, on the section's paper</div>
        </div>
        <div className="oncall-cell">
          <div className="text-demo-stage">
            <TextSpecimen text="Launch day 🚀" state="is-hover" />
          </div>
          <div className="effect-label">Under the pointer: a dashed hairline (line-strong) shows its box, and its corner comes in above it: ☺ emoji, ✦ effect, ▭ paper. Pick it up anywhere</div>
        </div>
        <div className="oncall-cell">
          <div className="text-demo-stage">
            <TextSpecimen text="Launch day 🚀" state="is-hover" editing />
          </div>
          <div className="effect-label">Double-click to write: the caret (pulse) in the same type. Enter, Esc or a click away is done; a pasted line break is a space</div>
        </div>
      </div>

      <div className="adapt-row">
        <div className="oncall-cell">
          <div className="text-demo-stage text-demo-sizes">
            <TextSpecimen text="Q1 review" px={24} />
            <TextSpecimen text="Q1 review" />
            <TextSpecimen text="Q1 review" px={96} />
          </div>
          <div className="effect-label">Its size is its corner's, as a slide's text box: 24, 48 (a new one) and 96 px. It never wraps; its box follows the words (12 to 480 px)</div>
        </div>
        <div className="oncall-cell">
          <div className="text-demo-stage">
            <TextSpecimen text="Paper on ✓" paper />
          </div>
          <div className="effect-label">Given paper (▭): raised paper, the hairline edge, the sheet's shadow</div>
        </div>
        <div className="oncall-cell">
          <div className="text-fx-menu is-specimen" role="menu" aria-label="Effect">
            <FxRows current="wave" />
          </div>
          <div className="effect-label">The effect menu, under ✦: raised paper, pane radius, 232 wide; the one on is the pulse tint</div>
        </div>
      </div>

      <div className="adapt-row">
        {(["wave", "rise", "shimmer", "type"] as const).map((fx) => (
          <div className="oncall-cell" key={fx}>
            <div className="text-demo-stage">
              <TextSpecimen text="Hello 👋 team" px={40} fx={fx} />
            </div>
            <div className="effect-label">{LETTERS[fx]}</div>
          </div>
        ))}
      </div>

      <div className="adapt-row">
        {(["sparkle", "embers", "confetti"] as const).map((fx) => (
          <div className="oncall-cell" key={fx}>
            <div className="text-demo-stage text-demo-particles" data-text-stage>
              <TextSpecimen text="Shipped 🎉" px={44} fx={fx} />
              <div className="frame-anchor oncall-static text-demo-neighbour">
                <div className="frame-card">
                  <div className="frame-body">A card</div>
                </div>
              </div>
            </div>
            <div className="effect-label">{PARTICLES[fx]}</div>
          </div>
        ))}
      </div>
    </div>
  );
}

const LETTERS = {
  wave: "Wave: a swell runs along the letters, 70 ms apart; an emoji is one letter",
  rise: "Rise: each letter springs up into place, once, when it's chosen",
  shimmer: "Shimmer: a band of the pulse passes over the words",
  type: "Typewriter: typed out, once, when it's chosen",
};
const PARTICLES = {
  sparkle: "Sparkle: glints in pulse, warn and frost. Put the pointer near: they shy from it, and bounce off the card beside",
  embers: "Embers: rise from the words in warn, bad and a warm viz colour",
  confetti: "Confetti: the eight viz colours fall over it. Particles run only on screen, and not at all for less motion",
};
