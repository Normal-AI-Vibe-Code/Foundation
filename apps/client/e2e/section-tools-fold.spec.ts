/**
 * 2026-12-01 (Josh): "Sometimes the section is so small that the menu items overflow, let's collapse them
 * intelligently and also have a custom drop down … with large icons and illustrations of the features and more
 * space to describe them." A section's tools on the right fold into More as it narrows, never past its edge;
 * More opens a sheet of tiles on the screen. Screenshots go to docs/evidence/2026-12-01_section-tools-fold/.
 *
 *   npm run e2e -w @foundation/client -- section-tools-fold
 */

import { test, expect, type Page } from "@playwright/test";
import { person, settle, waitLive } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-01_section-tools-fold";

type Store = { getState(): { grid: { cols: number[]; rows: number[] }; sections: Record<string, { id: string; c0: number; c1: number }> }; setState(p: object): void };

/** make the first section's columns add up to `w` world px, then frame it */
async function widen(page: Page, w: number) {
  const id = await page.evaluate((w) => {
    const f = (window as unknown as { __foundation: Store }).__foundation;
    const st = f.getState();
    const s = Object.values(st.sections)[0];
    const cols = [...st.grid.cols];
    const n = s.c1 - s.c0 + 1;
    for (let c = s.c0; c <= s.c1; c++) cols[c] = Math.round(w / n);
    f.setState({ grid: { ...st.grid, cols } });
    return s.id;
  }, w);
  await settle(page, 900);
  return id;
}

/** how the bar sits in its header: inside it, clear of what's on its left */
const fit = (page: Page, id: string) =>
  page.evaluate((id) => {
    const card = document.querySelector(`.section-card[data-section-id="${id}"]`)!;
    const head = card.querySelector(".section-header")!.getBoundingClientRect();
    const bar = card.querySelector(".section-tools")!.getBoundingClientRect();
    const left = [...card.querySelector(".section-header")!.children]
      .filter((el) => !el.classList.contains("section-tools") && getComputedStyle(el).position !== "absolute")
      .reduce((r, el) => Math.max(r, el.getBoundingClientRect().right), head.left);
    const more = card.querySelector("[data-sec-more]");
    return { inside: bar.right <= head.right + 0.5, clear: bar.left >= left - 0.5, more: more ? Number(more.querySelector(".sec-more-n")!.textContent) : 0, shown: card.querySelectorAll(".section-tools .sec-tool:not(.sec-more)").length };
  }, id);

test("a section's tools fold into More as it narrows, and More opens a sheet of tiles", async ({ browser }) => {
  const { page } = await person(browser, "Admin", "admin@normal.dev");
  await waitLive(page);
  await page.setViewportSize({ width: 1400, height: 900 });

  // wide: everything on the bar, no More
  let id = await widen(page, 1600);
  const card = page.locator(`.section-card[data-section-id="${id}"]`);
  await card.hover({ position: { x: 200, y: 120 } });
  await settle(page, 400);
  const wide = await fit(page, id);
  expect(wide.more).toBe(0);
  expect(wide.inside).toBe(true);

  // narrower and narrower: the bar never leaves the header or runs over the name, and folds more each time
  let last = 0;
  for (const w of [760, 560, 440, 360]) {
    id = await widen(page, w);
    await card.hover({ position: { x: 60, y: 120 } });
    await settle(page, 400);
    const f = await fit(page, id);
    expect(f.inside, `${w}: inside its header`).toBe(true);
    expect(f.clear, `${w}: clear of the name`).toBe(true);
    expect(f.more, `${w}: folds at least as many as wider`).toBeGreaterThanOrEqual(last);
    last = f.more;
    if (w === 440) await page.screenshot({ path: `${SHOTS}/01-folded-440.png` });
  }
  expect(last).toBeGreaterThan(0);

  // More opens the sheet: one tile per folded tool, the first one focused, on the screen inside the window
  id = await widen(page, 440);
  await card.hover({ position: { x: 60, y: 120 } });
  const n = (await fit(page, id)).more;
  await card.locator("[data-sec-more]").click();
  const sheet = page.locator(".tool-sheet");
  await expect(sheet).toBeVisible();
  await expect(sheet.locator(".tool-tile")).toHaveCount(n);
  await expect(sheet.locator(".tool-tile").first()).toBeFocused();
  const box = (await sheet.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(1400);
  await expect(sheet.locator(".tool-art svg").first()).toBeVisible();
  await settle(page, 500);
  await page.screenshot({ path: `${SHOTS}/02-sheet-day.png` });
  await page.evaluate(() => document.documentElement.classList.add("is-night"));
  await settle(page, 1600);
  await page.screenshot({ path: `${SHOTS}/03-sheet-night.png` });
  await page.evaluate(() => document.documentElement.classList.remove("is-night"));

  // arrows move, Esc closes and gives More the focus back
  await page.keyboard.press("ArrowRight");
  await expect(sheet.locator(".tool-tile").nth(Math.min(1, n - 1))).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await expect(card.locator("[data-sec-more]")).toBeFocused();

  // a press outside puts it away
  await card.locator("[data-sec-more]").click();
  await expect(sheet).toBeVisible();
  await page.mouse.click(1300, 860);
  await expect(sheet).toHaveCount(0);

  // a tile does what the button does: the neuron view (folded at this width) opens
  await card.hover({ position: { x: 60, y: 120 } });
  await card.locator("[data-sec-more]").click();
  const neuron = sheet.locator('.tool-tile[data-tool="neuron"]');
  await expect(neuron).toBeVisible();
  await neuron.click();
  await expect(sheet).toHaveCount(0);
  await expect(page.locator(".neuron-column").first()).toBeVisible({ timeout: 8000 });
});
