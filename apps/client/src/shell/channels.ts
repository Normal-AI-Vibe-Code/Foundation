/**
 * Every data channel on a grid, as one list (2026-12-03, Josh: "make sure we are using the same data flow
 * system that can see inter-section data channels, and inter-object data channels").
 *
 * Data moves between things on a grid three ways: a wire between ports (a `LinkDoc`, drawn by PortWires), a
 * map bound to a table's rows, and a formula that reads another table, a note, a card's port or a section
 * (both drawn by WireLayer, from the workbook's own dependency graph). They were three lists read in three
 * places. This is the one list: what leaves what, into what, and how. The wire layers draw from it, a card's
 * nubs and the full-size sheet say it, and the neuron view counts it, so a formula that crosses a section's
 * edge is a flow in and out of that section like any wire.
 *
 * `channelsFrom` is pure (the tests and the design page build it without a board); `dataChannels` reads the
 * board in this window.
 */

import type { LinkDoc } from "@foundation/protocol";
import { channelsFrom, sheetChannelLinks as linksOf, type DataChannel } from "./channelModel";
import { workbook } from "../engine/workbook";
import { getState } from "../state/store";

/** every data channel on the board in this window */
export function dataChannels(): DataChannel[] {
  const st = getState();
  return channelsFrom({
    links: Object.values(st.links),
    maps: Object.values(st.maps),
    tableDeps: workbook.tableDependencies(),
    objectDeps: workbook.objectDependencies(),
    kindOf: (id) => (st.tables[id] ? "table" : st.notes[id] ? "note" : st.panels[id] ? "panel" : st.maps[id] ? "map" : st.media[id] ? "media" : (st.sections[id] ?? st.allSections[id]) ? "section" : undefined),
  });
}

/** the channels that aren't wires, in a wire's shape (for the neuron view's model): read-only there */
export function sheetChannelLinks(): LinkDoc[] {
  return linksOf(dataChannels());
}

export { channelsFrom, isSheetChannel, type ChannelSources, type DataChannel } from "./channelModel";
