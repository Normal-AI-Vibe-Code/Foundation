/**
 * The node's live picture (2026-12-03, Josh: "preserve more of the node card for the image live preview of the
 * node"; "try FactoryForm next and see the live view of the digital twin"). What fills the card in the neuron view:
 *
 *   - FactoryForm's twin connector card: the twin itself, live (FactoryTwinBody: the simulated run, its stations);
 *   - an app's page in a frame: the page, live, under the same frame rules as on the grid (frameSandbox.ts: never
 *     Foundation itself, its own origin only for a saved app), to look at (⌘/Ctrl-click on the grid to use it);
 *   - a section: the app filling it, else its floor twin, else nothing (the card keeps its words).
 *
 * A page shown by the built-in browser has its kept picture instead (NeuronView), never a second browser.
 */

import { useMemo } from "react";
import { getState, type PanelMeta } from "../state/store";
import { useFrameContext } from "../lib/frames";
import { frameAllow, frameFor } from "../panels/frameSandbox";
import { FactoryTwinBody, TWIN_CONNECTOR } from "../panels/FactoryTwinView";
import type { NeuronSubject } from "./model";

/** the card whose live view stands for the node, if any */
export function previewCard(subject: NeuronSubject): PanelMeta | null {
  const st = getState();
  const panels = Object.values(st.panels);
  const framed = (p: PanelMeta | undefined) => !!p && ((p as { connector?: string }).connector === TWIN_CONNECTOR || (p.panel === "app" && !!p.url && (p as { via?: string }).via !== "browser"));
  if (subject.kind === "card") {
    const p = st.panels[subject.id];
    return framed(p) ? p! : null;
  }
  if (subject.kind !== "section") return null;
  const sec = st.sections[subject.id] ?? st.allSections[subject.id];
  const host = sec?.host ? st.panels[sec.host] : undefined;
  if (framed(host)) return host!;
  const inside = panels.filter((p) => p.sectionId === subject.id);
  return inside.find((p) => p.panel === "app" && /\/twin(\/|$)/.test(p.url ?? "") && framed(p)) ?? inside.find((p) => (p as { connector?: string }).connector === TWIN_CONNECTOR) ?? null;
}

export function NodePreview({ panel }: { panel: PanelMeta }) {
  const ctx = useFrameContext();
  const decision = useMemo(() => (panel.url ? frameFor(panel.url, ctx) : null), [panel.url, ctx, ctx.saved]);
  if ((panel as { connector?: string }).connector === TWIN_CONNECTOR)
    return (
      <div className="neuron-preview is-twin" data-neuron-preview="twin">
        <FactoryTwinBody panel={panel} live />
      </div>
    );
  if (!decision || !ctx.ready) return null;
  if (!decision.ok)
    return (
      <div className="neuron-preview is-refused" data-neuron-preview="refused">
        <p className="neuron-note">{decision.reason}</p>
      </div>
    );
  return (
    <div className="neuron-preview" data-neuron-preview="frame">
      <iframe src={decision.url} title={`${panel.name}, live`} loading="lazy" allow={frameAllow(decision, "fullscreen")} sandbox={decision.sandbox} referrerPolicy="no-referrer" tabIndex={-1} />
    </div>
  );
}
