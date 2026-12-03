/**
 * The neuron view's roads and floating nodes (neuron/roads.ts): square out, 45° across, square in; round bends;
 * ports in the nodes' own order; nodes scattered, spread, and kept in their field.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { clampTo, fieldBottom, floatNodes, portYs, roadPoints, roundedPath } from "../src/neuron/roads.ts";

/** every run between corners is level, upright or 45° */
const lawful = (pts: Array<{ x: number; y: number }>) =>
  pts.slice(1).every((p, i) => {
    const dx = Math.abs(p.x - pts[i].x);
    const dy = Math.abs(p.y - pts[i].y);
    return dx < 0.01 || dy < 0.01 || Math.abs(dx - dy) < 0.01;
  });

test("a road with room climbs on one long diagonal that ends where its straight lead in begins", () => {
  const pts = roadPoints({ x: 100, y: 100 }, { x: 600, y: 220 }, { leadOut: 18, leadIn: 150 });
  assert.deepEqual(pts, [{ x: 100, y: 100 }, { x: 330, y: 100 }, { x: 450, y: 220 }, { x: 600, y: 220 }]);
  assert.ok(lawful(pts));
  // upward is the same road, mirrored
  assert.deepEqual(roadPoints({ x: 100, y: 220 }, { x: 600, y: 100 }, { leadOut: 18, leadIn: 150 })[2], { x: 450, y: 100 });
});

test("too steep for one diagonal: two share the climb with an upright run between, and the leads stay", () => {
  const pts = roadPoints({ x: 0, y: 0 }, { x: 300, y: 400 }, { leadOut: 20, leadIn: 150 });
  assert.equal(pts.length, 6);
  assert.ok(lawful(pts));
  assert.deepEqual(pts[1], { x: 20, y: 0 });
  assert.deepEqual(pts[4], { x: 150, y: 400 });
  assert.equal(pts[2].x, pts[3].x, "an upright run");
  // level, or with no room at all: a straight line
  assert.equal(roadPoints({ x: 0, y: 5 }, { x: 300, y: 5 }).length, 2);
  assert.equal(roadPoints({ x: 0, y: 0 }, { x: 10, y: 80 }).length, 2);
  // a short hop keeps its leads in proportion and its rule
  assert.ok(lawful(roadPoints({ x: 0, y: 0 }, { x: 60, y: 200 }, { leadOut: 18, leadIn: 150 })));
});

test("bends are drawn round, smaller where a run is too short to hold the arc", () => {
  const d = roundedPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 200, y: 100 }, { x: 400, y: 100 }], 20);
  assert.equal(d, "M0 0 L80 0 Q100 0 114.1 14.1 L185.9 85.9 Q200 100 220 100 L400 100");
  // a 10 px run holds a 5 px cut either side
  assert.match(roundedPath([{ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 50 }], 20), /^M0 0 L5 0 Q10 0 10 5 L10 50$/);
  assert.equal(roundedPath([{ x: 1, y: 2 }]), "");
});

test("ports sit in the nodes' own order, evenly about the subject, inside the band", () => {
  const band = { top: 100, bottom: 500, centre: 300 };
  // three nodes given out of order: the highest node gets the highest port
  assert.deepEqual(portYs([400, 50, 220], band, 56), [356, 244, 300]);
  assert.deepEqual(portYs([10], band, 56), [300]);
  assert.deepEqual(portYs([], band), []);
  // more than fit at the full pitch: they close up, and none leaves the band
  const many = portYs(Array.from({ length: 12 }, (_, i) => i * 10), band, 56);
  assert.equal(Math.min(...many), 100);
  assert.equal(Math.max(...many), 500);
  // a subject near the top of its band: the ports slide down to stay inside it
  assert.deepEqual(portYs([0, 1, 2], { top: 100, bottom: 500, centre: 110 }, 56), [100, 156, 212]);
});

test("nodes float: one under the other, each drifted sideways, spread when there is height to spare, kept in their field", () => {
  const at = floatNodes([80, 120, 60], { w: 520, h: 900, nodeW: 260, reserve: 170, top: 44, gap: 18 });
  assert.equal(new Set(at.map((p) => p.x)).size, 3, "not a column");
  assert.ok(at.every((p) => p.x >= 0 && p.x <= 520 - 260 - 170));
  assert.ok(at[1].y >= at[0].y + 80 + 18 && at[2].y >= at[1].y + 120 + 18, "none over another");
  assert.ok(at[0].y > 44, "air above the first when there is height to spare");
  assert.ok(fieldBottom([80, 120, 60], at) <= 900);
  // no room to drift: a column, from the top, with only the gap between
  const tight = floatNodes([80, 80], { w: 400, h: 100, nodeW: 260, reserve: 170, top: 44, gap: 18 });
  assert.deepEqual(tight, [{ x: 0, y: 44 }, { x: 0, y: 142 }]);
  assert.deepEqual(clampTo({ x: -40, y: 5000 }, { w: 200, h: 100 }, { w: 500, h: 600 }), { x: 8, y: 492 });
});
