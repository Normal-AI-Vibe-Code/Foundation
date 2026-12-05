/**
 * The Today panel's tabs (2026-12-03): the overview first, then Company, Todos, My goals, Notifications and Apps.
 * A super admin (FOUNDATION_SUPER_ADMIN_EMAILS, playwright.config.ts) sets a company goal and gives someone a todo;
 * that person has it on their Todos tab with who gave it, can't set the company's goals or assign, adds a goal of
 * their own and links it to a note on a grid. Fields wear no outline at rest. Day and night, as evidence.
 */
import { mkdirSync } from "node:fs";
import { expect, test, type Page } from "@playwright/test";
import { CLIENT, settle } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-03_today-tabs";

const tab = (p: Page, id: string) => p.locator(`[data-today-tab-btn="${id}"]`).click();

test("Today's tabs: a super admin sets the company's goals and assigns a todo; a person links a goal to a note", async ({ browser }) => {
  test.setTimeout(120_000);
  mkdirSync(SHOTS, { recursive: true });
  const stamp = Date.now().toString(36);

  // Remy, a member, and a note of theirs on the company grid
  const remy = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  expect((await remy.request.post(`${CLIENT}/auth/dev`, { data: { name: "Remy Rotor", email: "remy@normal.dev" } })).ok()).toBeTruthy();
  const noted = await remy.request.post(`${CLIENT}/api/boards/company/tools/add_note`, { data: { section: `Rotor ${stamp}`, title: "Rotor loads", markdown: `# Rotor loads ${stamp}\nThe numbers for the review.` } });
  expect(noted.ok(), await noted.text()).toBeTruthy();

  // Gale, a super admin
  const gale = await browser.newContext({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
  expect((await gale.request.post(`${CLIENT}/auth/dev`, { data: { name: "Gale Goals", email: "gale@normal.dev" } })).ok()).toBeTruthy();
  const g = await gale.newPage();
  await g.goto("/?rafshim#/today");
  await expect(g.locator('[data-today-tab-btn="today"]')).toHaveAttribute("aria-selected", "true");

  // Company: a goal with who carries it, and the list of super admins (the configured ones can't be removed here)
  await tab(g, "company");
  await g.getByLabel("A company goal").fill(`Fly the demonstrator ${stamp}`);
  await g.getByLabel("Who carries it").fill("Remy");
  await g.getByRole("button", { name: "Set", exact: true }).click();
  await expect(g.getByRole("region", { name: "Company goals" }).locator(".today-goal", { hasText: `Fly the demonstrator ${stamp}` })).toContainText("Carried by Remy");
  const admins = g.locator("[data-today-super-admins]");
  await expect(admins).toContainText("gale@normal.dev");
  await expect(admins.locator("li", { hasText: "gale@normal.dev" }).locator(".today-tag")).toHaveText("Server");
  // a field shows no outline until the pointer is on it
  const field = g.getByLabel("Add a super admin by email");
  const rest = await field.evaluate((el) => getComputedStyle(el).borderTopColor);
  expect(rest).toMatch(/rgba\(.*, 0\)|transparent/);
  await field.hover();
  await expect.poll(() => field.evaluate((el) => getComputedStyle(el).borderTopColor)).not.toMatch(/rgba\(.*, 0\)|transparent/);
  await g.mouse.move(10, 10);
  await settle(g, 500);
  await g.locator(".today-state").screenshot({ path: `${SHOTS}/02_company-super-admin-night.png` });

  // Todos: Gale gives Remy one
  await tab(g, "todos");
  const assign = g.locator("[data-today-assign]");
  await assign.getByLabel("The todo").fill(`Send the rotor numbers ${stamp}`);
  await assign.getByLabel("Who it's for").selectOption({ label: "Remy Rotor" });
  await assign.getByRole("button", { name: "Assign" }).click();
  await expect(assign.locator(".today-assigned", { hasText: `Send the rotor numbers ${stamp}` })).toContainText("Remy Rotor");
  await settle(g, 400);
  await g.locator(".today-state").screenshot({ path: `${SHOTS}/03_todos-assign-night.png` });

  // Remy: the overview, then the todo with who gave it; no company-goal field, no Assign, and the server agrees
  const r = await remy.newPage();
  await r.goto("/?rafshim#/today");
  await expect(r.locator('[data-today-card="todos"]')).toContainText(`Send the rotor numbers ${stamp}`);
  await settle(r, 600);
  await r.locator(".today-state").screenshot({ path: `${SHOTS}/01_overview-night.png` });
  await tab(r, "todos");
  await expect(r.locator(".today-goal", { hasText: `Send the rotor numbers ${stamp}` })).toContainText("From Gale Goals");
  await expect(r.locator("[data-today-assign]")).toHaveCount(0);
  await tab(r, "company");
  await expect(r.getByLabel("A company goal")).toHaveCount(0);
  expect((await remy.request.post(`${CLIENT}/api/today/company-goals`, { data: { title: "Not mine" } })).status()).toBe(403);
  expect((await remy.request.post(`${CLIENT}/api/today/assign`, { data: { to: "x", title: "Not mine" } })).status()).toBe(403);

  // My goals: their page; a goal of their own, linked to their note
  await tab(r, "goals");
  await r.getByLabel("Add a goal").fill(`Sign off the rotor ${stamp}`);
  await r.getByLabel("Add a goal").press("Enter");
  const wrap = r.locator(".today-goal-wrap", { hasText: `Sign off the rotor ${stamp}` });
  await wrap.getByRole("button", { name: "Link a note" }).click();
  await r.getByLabel("Find a note to link").fill(`Rotor loads ${stamp}`);
  await r.locator(".today-picker-row", { hasText: `Rotor loads ${stamp}` }).click();
  const link = wrap.locator(".today-note-link");
  await expect(link).toContainText(`Rotor loads ${stamp}`);
  expect(await link.getAttribute("href")).toMatch(/^\/\?board=company&focus=/);
  await settle(r, 500);
  await r.locator(".today-state").screenshot({ path: `${SHOTS}/04_my-goals-linked-note-night.png` });

  // Apps: the status on the mark's corner; ⤢ inside the card, shown on hover
  await tab(r, "apps");
  const pair = r.locator(".today-app-pair").first();
  const open = pair.locator(".today-app-open");
  expect(Number(await open.evaluate((el) => getComputedStyle(el).opacity))).toBe(0);
  await pair.hover();
  await expect.poll(async () => Number(await open.evaluate((el) => getComputedStyle(el).opacity))).toBe(1);
  const [card, btn] = [await pair.boundingBox(), await open.boundingBox()];
  expect(btn!.x + btn!.width).toBeLessThanOrEqual(card!.x + card!.width);
  await settle(r, 300);
  await r.locator(".today-state").screenshot({ path: `${SHOTS}/05_apps-hover-night.png` });

  // day
  for (const [p, name, t] of [[r, "06_overview-day", "today"], [g, "07_company-day", "company"], [r, "08_my-goals-day", "goals"]] as const) {
    await p.emulateMedia({ colorScheme: "light" });
    await tab(p, t);
    await settle(p, 600);
    await p.locator(".today-state").screenshot({ path: `${SHOTS}/${name}.png` });
  }
  await r.screenshot({ path: `${SHOTS}/09_whole-day.png` });
  for (const c of [remy, gale]) await c.close();
});
