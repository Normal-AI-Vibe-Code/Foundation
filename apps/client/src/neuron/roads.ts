/**
 * The neuron view's roads and where its nodes float (2026-12-01, Josh: "free floating on the left side, and have
 * the angled thick roads into the node … outlining the grid to distinguish the inputs and outputs").
 *
 * A road runs left to right, from a node's edge to a port on the column's edge (or from a port out to a node), on
 * the grid's own rules (DESIGN §5.1): horizontal, vertical and 45° runs only, every bend round. It leaves square,
 * turns on one long diagonal, and comes in on a straight lead long enough to carry its label. Where there isn't
 * room for the whole climb on one diagonal, two diagonals share it with a vertical run between them.
 *
 * Pure: the view measures, this decides, the tests read it without a browser.
 */

export interface P {
  x: number;
  y: number;
}

export interface RoadOpts {
  /** the straight run out of the source */
  leadOut?: number;
  /** the straight run into the target (the label rides it) */
  leadIn?: number;
}

/** the corners of a road from `a` to `b` (a is left of b): square out, 45° across, square in */
export function roadPoints(a: P, b: P, opts: RoadOpts = {}): P[] {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const ady = Math.abs(dy);
  if (dx < 24 || ady < 0.5) return [a, b];
  const s = dy < 0 ? -1 : 1;
  const leadIn = Math.min(opts.leadIn ?? 48, dx * 0.6);
  const leadOut = Math.min(opts.leadOut ?? 20, Math.max(0, dx - leadIn) * 0.5);
  const avail = dx - leadIn - leadOut;
  // room for the whole climb on one diagonal: it ends where the lead in begins
  if (ady <= avail) {
    const x2 = b.x - leadIn;
    return [a, { x: x2 - ady, y: a.y }, { x: x2, y: b.y }, b];
  }
  // too steep: a diagonal either side of a vertical run
  const d = avail / 2;
  const xm = a.x + leadOut + d;
  return [a, { x: a.x + leadOut, y: a.y }, { x: xm, y: a.y + s * d }, { x: xm, y: b.y - s * d }, { x: b.x - leadIn, y: b.y }, b];
}

const len = (a: P, b: P) => Math.hypot(b.x - a.x, b.y - a.y);
const n1 = (v: number) => Math.round(v * 10) / 10;

/** an SVG path through the corners, each bend drawn round (on `r`, less where a run is too short to hold it) */
export function roundedPath(pts: P[], r = 20): string {
  if (pts.length < 2) return "";
  let d = `M${n1(pts[0].x)} ${n1(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const a = pts[i - 1];
    const b = pts[i + 1];
    const la = len(a, p);
    const lb = len(p, b);
    const cut = Math.min(r, la / 2, lb / 2);
    if (cut < 0.5 || la === 0 || lb === 0) {
      d += ` L${n1(p.x)} ${n1(p.y)}`;
      continue;
    }
    const inX = p.x - ((p.x - a.x) / la) * cut;
    const inY = p.y - ((p.y - a.y) / la) * cut;
    const outX = p.x + ((b.x - p.x) / lb) * cut;
    const outY = p.y + ((b.y - p.y) / lb) * cut;
    d += ` L${n1(inX)} ${n1(inY)} Q${n1(p.x)} ${n1(p.y)} ${n1(outX)} ${n1(outY)}`;
  }
  const z = pts[pts.length - 1];
  return `${d} L${n1(z.x)} ${n1(z.y)}`;
}

/** how far along x each node sits from its field's outer edge, as a share of the room it has: a scatter, not a column */
const DRIFT = [0, 0.62, 0.24, 0.86, 0.42, 0.1, 0.72];

export interface FieldOpts {
  /** the field's size */
  w: number;
  h: number;
  nodeW: number;
  /** kept clear beside the column for the roads' leads and labels */
  reserve: number;
  top: number;
  gap: number;
}

/**
 * Where nodes float in a field: one under the other in the order given, each drifted sideways by a different
 * amount, and spread down the field's height when there is height to spare. `x` is measured from the field's
 * outer edge (the view mirrors it for the right-hand field).
 */
export function floatNodes(heights: number[], f: FieldOpts): P[] {
  const free = Math.max(0, f.w - f.nodeW - f.reserve);
  const total = heights.reduce((a, h) => a + h, 0) + Math.max(0, heights.length - 1) * f.gap;
  const spare = Math.max(0, f.h - f.top - total - 24);
  const air = heights.length ? Math.min(72, spare / (heights.length + 1)) : 0;
  let y = f.top + air;
  return heights.map((h, i) => {
    const p = { x: Math.round(free * DRIFT[i % DRIFT.length]), y: Math.round(y) };
    y += h + f.gap + air;
    return p;
  });
}

/** how far down a field its nodes reach (the stage grows to hold them) */
export function fieldBottom(heights: number[], at: P[]): number {
  return heights.reduce((m, h, i) => Math.max(m, (at[i]?.y ?? 0) + h), 0);
}

/**
 * Where each road meets the column's edge: one port per node, in the nodes' own top-to-bottom order (so roads
 * don't cross), evenly pitched about `centre`, inside `[top, bottom]`. Returns a y per node, in the order given.
 */
export function portYs(nodeYs: number[], band: { top: number; bottom: number; centre: number }, pitch = 46, minPitch = 20): number[] {
  const n = nodeYs.length;
  if (!n) return [];
  const room = Math.max(0, band.bottom - band.top);
  const step = n > 1 ? Math.max(minPitch, Math.min(pitch, room / (n - 1))) : 0;
  const span = step * (n - 1);
  const start = Math.min(Math.max(band.centre - span / 2, band.top), Math.max(band.top, band.bottom - span));
  const order = nodeYs.map((y, i) => [y, i] as const).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out = new Array<number>(n);
  order.forEach(([, i], rank) => (out[i] = Math.round(start + rank * step)));
  return out;
}

/** keep a node inside its field */
export function clampTo(p: P, size: { w: number; h: number }, field: { w: number; h: number }, pad = 8): P {
  return { x: Math.min(Math.max(pad, p.x), Math.max(pad, field.w - size.w - pad)), y: Math.min(Math.max(pad, p.y), Math.max(pad, field.h - size.h - pad)) };
}
