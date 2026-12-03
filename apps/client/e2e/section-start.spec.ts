/**
 * 2026-12-02 (Josh): "When I add a section it shouldn't default to a table as the primitive, or if I click and
 * drag I should be able to go through a UI of primitives I can make the default, with roll over text to describe
 * what that is." And the side menu's Notes: more padding for Pages and On grids and the fold caret, a section's
 * name above its notes set apart with a caret of its own, a note's own icon instead of ¶.
 * Screenshots go to docs/evidence/2026-12-02_section-start/.
 *
 *   npm run e2e -w @foundation/client -- section-start
 */

import { test, expect, type Page } from "@playwright/test";
import { person, settle, waitLive } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-02_section-start";

type St = {
  activeSectionId: string;
  sections: Record<string, { id: string; name: string }>;
  tables: Record<string, { sectionId: string; pinned?: boolean }>;
  notes: Record<string, { sectionId: string }>;
  maps: Record<string, { sectionId: string }>;
};
const state = (page: Page) => page.evaluate(() => (window as unknown as { __foundation: { getState(): St } }).__foundation.getState());
/** what the section the person is on holds, by kind */
async function holds(page: Page) {
  const st = await state(page);
  const id = st.activeSectionId;
  const of = (m: Record<string, { sectionId: string }>) => Object.values(m).filter((o) => o.sectionId === id);
  return { id, count: Object.keys(st.sections).length, tables: of(st.tables) as St["tables"][string][], notes: of(st.notes).length, maps: of(st.maps).length };
}

/** one of a section's four + that lies inside the window (the camera frames the section, so one may sit past an edge) */
async function plusInView(page: Page, sectionId: string) {
  const vp = page.viewportSize()!;
  // step back from the section the camera framed, so its edges and their + are on screen
  await page.locator(".grid-viewport").click({ position: { x: 4, y: vp.height / 2 } }).catch(() => {});
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  for (let i = 0; i < 2; i++) await page.keyboard.press("-");
  await settle(page, 1200);
  await page.locator(`.section-card[data-section-id="${sectionId}"]`).hover();
  for (const side of ["right", "left", "below", "above"]) {
    const b = await page.locator(`.section-card[data-section-id="${sectionId}"] .add-section-${side}`).boundingBox();
    if (b && b.x > 40 && b.y > 60 && b.x + b.width < vp.width - 40 && b.y + b.height < vp.height - 60) return b;
  }
  throw new Error("no + in view");
}

test("a new section starts empty; a drag out of + picks what it starts as, and ★ makes that the default", async ({ browser }) => {
  const { page } = await person(browser, "Admin", "admin@normal.dev");
  await page.setViewportSize({ width: 1400, height: 900 });
  const id = await page.evaluate(async () => (await (await fetch("/api/boards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Starts", kind: "grid" }) })).json()).id as string);
  await page.goto(`/?board=${id}#/board`);
  await waitLive(page);
  await settle(page, 900);
  const before = (await state(page)).sections;
  const first = Object.keys(before)[0];
  expect(first).toBeTruthy();

  // a keyboard press on the + adds a section as the default, which is empty: no sheet
  await page.locator(`.section-card[data-section-id="${first}"] .add-section-right`).focus();
  await page.keyboard.press("Enter");
  await settle(page, 1600);
  let h = await holds(page);
  expect(h.count).toBe(2);
  expect(h.tables).toHaveLength(0);
  expect(h.notes + h.maps).toBe(0);

  // a press dragged out of a + opens the picker: five tiles, each with a picture; over one, its sentence.
  // (the camera went to the new section: its + are the ones in view)
  const card = page.locator(`.section-card[data-section-id="${h.id}"]`);
  await card.hover();
  const b = await plusInView(page, h.id);
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 12, b.y + b.height / 2 + 14, { steps: 4 });
  const sheet = page.locator(".section-start-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".section-start-tile")).toHaveCount(5);
  await expect(sheet.locator(".tool-art svg")).toHaveCount(5);
  // empty is the default until the person picks another
  await expect(sheet.locator(".section-start-tile.is-default")).toHaveAttribute("data-section-start", "empty");
  const note = (await sheet.locator('[data-section-start="note"] .section-start-pick').boundingBox())!;
  await page.mouse.move(note.x + note.width / 2, note.y + note.height / 2, { steps: 8 });
  await expect(sheet.locator('[data-section-start="note"]')).toHaveClass(/is-hover/);
  await expect(sheet.locator(".section-start-desc")).toContainText("A page of writing");
  await settle(page, 400);
  await page.screenshot({ path: `${SHOTS}/01-drag-over-note-night.png` });
  // let go on Note: a section below, started with a note
  await page.mouse.up();
  await expect(sheet).toHaveCount(0);
  await settle(page, 1600);
  h = await holds(page);
  expect(h.count).toBe(3);
  expect(h.notes).toBe(1);
  expect(h.tables).toHaveLength(0);

  // let go off the tiles and the picker stays: ★ on Table makes it the default (kept on this computer)
  await settle(page, 400);
  const card1 = page.locator(`.section-card[data-section-id="${h.id}"]`);
  await card1.hover();
  const p2 = await plusInView(page, h.id);
  await page.mouse.move(p2.x + p2.width / 2, p2.y + p2.height / 2);
  await page.mouse.down();
  await page.mouse.move(p2.x - 30, p2.y + 40, { steps: 4 });
  await page.mouse.up();
  await expect(sheet).toBeVisible();
  expect((await holds(page)).count).toBe(3);
  await sheet.locator('[data-section-start="table"]').hover();
  await sheet.locator('[data-section-start="table"] [data-make-default]').click();
  await expect(sheet.locator(".section-start-tile.is-default")).toHaveAttribute("data-section-start", "table");
  expect(await page.evaluate(() => localStorage.getItem("foundation-section-start"))).toBe("table");
  await settle(page, 300);
  await page.screenshot({ path: `${SHOTS}/02-table-made-default-night.png` });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);

  // by day (the side menu's orb), a right-click on a + opens the picker too
  await page.locator(".pane-fold").click();
  await page.locator(".side-pane .night-orb").click();
  await page.locator(".pane-fold").click();
  await settle(page, 1800);
  const p3 = await plusInView(page, h.id);
  await page.mouse.click(p3.x + p3.width / 2, p3.y + p3.height / 2, { button: "right" });
  await expect(sheet).toBeVisible();
  await sheet.locator('[data-section-start="map"]').hover();
  await expect(sheet.locator(".section-start-desc")).toContainText("live map");
  await settle(page, 400);
  await page.screenshot({ path: `${SHOTS}/03-picker-over-map-day.png` });
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  expect((await holds(page)).count).toBe(3);

  // now a plain press adds a section with the sheet pinned to it
  await page.locator(`.section-card[data-section-id="${h.id}"] .add-section-left`).focus();
  await page.keyboard.press("Enter");
  await settle(page, 1600);
  h = await holds(page);
  expect(h.count).toBe(4);
  expect(h.tables).toHaveLength(1);
  expect(h.tables[0].pinned).toBe(true);
});

test("the side menu's Notes: a gutter, a section's name with its own caret and rule, a note's icon", async ({ browser }) => {
  const { page } = await person(browser, "Admin", "admin@normal.dev");
  await page.setViewportSize({ width: 1400, height: 900 });
  await page.locator(".pane-fold").click();
  await page.locator(".side-pane .pane-seg-btn", { hasText: "Notes" }).click();
  await settle(page, 800);
  const pane = page.locator(".side-pane");
  // the company grid's notes sit under their sections, each section a header that folds
  const company = pane.locator('[data-notes-grid="company"]');
  if (!(await company.locator(".grid-note-where-btn").count())) await company.locator(".grid-caret").first().click();
  const where = company.locator(".grid-note-where-btn").first();
  await expect(where).toBeVisible();
  await expect(where.locator(".grid-caret")).toBeVisible();
  await expect(where.locator(".grid-note-where-rule")).toBeVisible();
  // a note wears the note's page icon, not a pilcrow
  const row = company.locator(".grid-note-row").first();
  await expect(row.locator(".pane-glyph svg")).toBeVisible();
  await expect(row.locator(".pane-glyph")).not.toContainText("¶");
  // rows sit a gutter in from the pane's edge, the caret too
  // (offsetLeft: an open caret is turned 90°, which widens its box)
  expect(await company.locator(".space-row > .grid-caret").first().evaluate((el) => (el as HTMLElement).offsetLeft)).toBeGreaterThanOrEqual(7);
  await settle(page, 300);
  await page.screenshot({ path: `${SHOTS}/04-notes-side-night.png`, clip: { x: 0, y: 0, width: 420, height: 640 } });

  // a section folds its notes away and says how many
  const n = await company.locator(".grid-note-section").first().locator(".grid-note-row").count();
  await where.click();
  await expect(company.locator(".grid-note-section").first().locator(".grid-note-row")).toHaveCount(0);
  await expect(where.locator(".pane-when")).toHaveText(String(n));
  await pane.locator(".night-orb").click();
  await settle(page, 1800);
  await page.screenshot({ path: `${SHOTS}/05-notes-side-folded-day.png`, clip: { x: 0, y: 0, width: 420, height: 640 } });
  await where.click();
  await expect(company.locator(".grid-note-section").first().locator(".grid-note-row")).toHaveCount(n);
});

test("a section added and removed leaves the grid as it was: the one above doesn't stretch over both", async ({ browser }) => {
  const { page } = await person(browser, "Admin", "admin@normal.dev");
  await page.setViewportSize({ width: 1400, height: 900 });
  const id = await page.evaluate(async () => (await (await fetch("/api/boards", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name: "Removes", kind: "grid" }) })).json()).id as string);
  await page.evaluate(() => localStorage.setItem("foundation-section-start", "table"));
  await page.goto(`/?board=${id}#/board`);
  await waitLive(page);
  await settle(page, 900);
  const layout = () =>
    page.evaluate(() => {
      const st = (window as unknown as { __foundation: { getState(): { grid: { cols: number[]; rows: number[] }; sections: Record<string, { id: string; c0: number; r0: number; c1: number; r1: number }> } } }).__foundation.getState();
      return { cols: st.grid.cols, rows: st.grid.rows, spans: Object.fromEntries(Object.values(st.sections).map((s) => [s.id, [s.c0, s.r0, s.c1, s.r1]])) };
    });
  const before = await layout();
  const top = Object.keys(before.spans)[0];
  await page.locator(`.section-card[data-section-id="${top}"] .add-section-below`).focus();
  await page.keyboard.press("Enter");
  await settle(page, 1600);
  const added = await holds(page);
  expect(added.count).toBe(2);
  expect(added.tables).toHaveLength(1);
  // ✕ on the new section, then Remove: it goes with its table, and the grid is what it was
  const card = page.locator(`.section-card[data-section-id="${added.id}"]`);
  await card.hover({ position: { x: 300, y: 20 } });
  await card.locator(".sec-remove").click();
  await card.locator(".confirm-btn.danger").click();
  await settle(page, 1600);
  expect(await layout()).toEqual(before);
  await page.screenshot({ path: `${SHOTS}/06-removed-back-as-it-was-night.png` });
});
