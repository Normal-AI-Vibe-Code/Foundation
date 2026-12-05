/**
 * A note's keys on a Mac, in Chromium and in WebKit (the Mac app's engine) (2026-12-04, Josh: "It's hard to resize
 * things on the mac while creating them, especially on notes … make sure we can copy paste things here on the mac
 * using the standard mac shortcuts as well", "Copy paste these notes would be helpful", "command b to bold in text
 * mode would be helpful"):
 *
 *  1. A new note, written in: its toolbar hangs under it and the bottom edge and corners go with the box's foot (they
 *     were hidden while writing); pulling the corner grows the note and the words keep the caret.
 *  2. ⌘B / ⌘I / ⌘U format the words picked, once (the engine's own doesn't add a second toggle); in the markdown ⌘B
 *     and ⌘I wrap in ** and *, and ⌘I doesn't open the grid's info.
 *  3. ⌘C copies the note: from its bar (the keys are with the shell's <main> then) and while writing in it with no
 *     words picked; ⌘V on the grid pastes a copy with its words; the OS clipboard's plain text is the note's words.
 *
 *   npm run e2e -w @foundation/client -- note-keys
 */

import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync } from "node:fs";
import { CLIENT, person, settle } from "./helpers";

const SHOTS = "../../docs/evidence/2026-12-04_note-mac-keys";
const MOD = process.platform === "darwin" ? "Meta" : "Control";

type Note = { id: string; name: string; text: string; w: number; h: number; sectionId: string };
type Store = { getState(): { notes: Record<string, Note>; focusLevel: string; activeObjectId: string | null }; setState(p: object): void };

const notes = (p: Page) => p.evaluate(() => Object.values((window as unknown as { __foundation: Store }).__foundation.getState().notes));
const note = (p: Page, id: string) => p.evaluate((i) => (window as unknown as { __foundation: Store }).__foundation.getState().notes[i], id);
const slot = (p: Page, id: string) => p.locator(`.obj-slot[data-obj-id="${id}"]`);
const rect = (p: Page, sel: string) =>
  p.locator(sel).first().evaluate((el) => {
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, w: r.width, h: r.height, bottom: r.bottom, right: r.right, display: getComputedStyle(el).display };
  });
async function frame(p: Page, id: string) {
  await p.mouse.move(4, 450);
  await p.evaluate((i) => (window as unknown as { __foundation: Store }).__foundation.setState({ snapRequest: { kind: "object", id: i, nonce: Math.random() } }), id);
  await settle(p, 1500);
}
/** pick `word` in the note's formatted words, as a double-click would */
const pick = (p: Page, id: string, word: string) =>
  p.evaluate(
    ([id, word]) => {
      const host = document.querySelector<HTMLElement>(`[data-rich-note="${id}"]`)!;
      host.focus();
      const walk = document.createTreeWalker(host, NodeFilter.SHOW_TEXT);
      for (let n = walk.nextNode(); n; n = walk.nextNode()) {
        const at = n.textContent!.indexOf(word);
        if (at < 0) continue;
        const r = document.createRange();
        r.setStart(n, at);
        r.setEnd(n, at + word.length);
        const s = getSelection()!;
        s.removeAllRanges();
        s.addRange(r);
        return true;
      }
      return false;
    },
    [id, word] as const,
  );
const toast = (p: Page) => p.locator(".toast, [role='status']").filter({ hasText: /Copied|Pasted/ }).last();

function suite(browserName: "chromium" | "webkit") {
  test.describe(`a note's keys in ${browserName}`, () => {
    test.describe.configure({ mode: "serial" });

    let own: Browser;
    let ada: Page;
    let ctx: BrowserContext;
    let board = "";
    let id = "";
    const tool = (name: string, data: object) => ctx.request.post(`${CLIENT}/api/boards/${board}/tools/${name}`, { data });

    test.beforeAll(async ({ playwright }) => {
      mkdirSync(SHOTS, { recursive: true });
      // each engine its own browser (a describe can't switch the file's)
      own = await playwright[browserName].launch();
      const a = await person(own, "Ada Test", "ada@normal.dev");
      ada = a.page;
      ctx = a.context;
      const made = await ctx.request.post(`${CLIENT}/api/boards`, { data: { name: `Keys ${browserName} ${Date.now().toString(36)}` } });
      board = ((await made.json()) as { id: string }).id;
      await tool("add_section", { name: "Notes" });
      await tool("add_note", { section: "Notes", title: "Draft", markdown: "Hello there still writing" });
      await ada.goto(`/?board=${board}`);
      await expect.poll(async () => (await notes(ada)).length, { timeout: 30_000 }).toBe(1);
      id = (await notes(ada))[0].id;
      await frame(ada, id);
    });
    test.afterAll(async () => {
      await ctx?.close();
      await own?.close();
    });

    test("1 · written in, the note's bottom edge and corners sit under its toolbar, and pulling the corner keeps the caret", async () => {
      const words = ada.locator(`[data-rich-note="${id}"]`);
      await words.click();
      await expect(words).toHaveClass(/is-writing/);
      const bar = await rect(ada, `.obj-slot[data-obj-id="${id}"] .rich-bar-slot.is-under .rich-bar`);
      const corner = await rect(ada, `.obj-slot[data-obj-id="${id}"] .map-resize`);
      const bottom = await rect(ada, `.obj-slot[data-obj-id="${id}"] .frame-edge.is-s`);
      expect(corner.display).not.toBe("none");
      expect(bottom.display).not.toBe("none");
      // the corner's square reaches 2 px past the box's foot, the edge's band straddles it
      expect(Math.abs(corner.bottom - bar.bottom)).toBeLessThan(4);
      expect(Math.abs(bottom.y + bottom.h / 2 - bar.bottom)).toBeLessThan(3);
      await ada.screenshot({ path: `${SHOTS}/01_${browserName}_writing-corner-under-toolbar-night.png` });

      const before = await note(ada, id);
      const x = corner.x + corner.w / 2;
      const y = corner.y + corner.h / 2;
      await ada.mouse.move(x, y, { steps: 3 });
      await ada.mouse.down();
      await ada.mouse.move(x + 60, y + 40, { steps: 6 });
      await ada.mouse.up();
      await settle(ada, 400);
      const after = await note(ada, id);
      expect(after.w).toBeGreaterThan(before.w + 30);
      expect(after.h).toBeGreaterThan(before.h + 20);
      // still writing: the caret stayed, the toolbar too, and typing goes on in the words
      await expect(words).toBeFocused();
      await expect(slot(ada, id).locator(".rich-bar-slot.is-under")).toHaveCount(1);
      await ada.keyboard.press("End");
      await ada.keyboard.type(" on");
      await expect.poll(async () => (await note(ada, id)).text).toBe("Hello there still writing on");
      await ada.screenshot({ path: `${SHOTS}/02_${browserName}_resized-while-writing-night.png` });
    });

    test("2 · ⌘B, ⌘I and ⌘U format the words picked, once; in the markdown ⌘B and ⌘I wrap them", async () => {
      expect(await pick(ada, id, "still")).toBe(true);
      await ada.keyboard.press(`${MOD}+b`);
      await expect.poll(async () => (await note(ada, id)).text).toBe("Hello there **still** writing on");
      // the very next key, with the selection just moved (no wait for the page's selectionchange)
      expect(await pick(ada, id, "Hello")).toBe(true);
      await ada.keyboard.press(`${MOD}+i`);
      expect(await pick(ada, id, "writing")).toBe(true);
      await ada.keyboard.press(`${MOD}+u`);
      await expect.poll(async () => (await note(ada, id)).text).toBe("_Hello_ there **still** <u>writing</u> on");
      // ⌘B again takes it off
      expect(await pick(ada, id, "still")).toBe(true);
      await ada.keyboard.press(`${MOD}+b`);
      await expect.poll(async () => (await note(ada, id)).text).toBe("_Hello_ there still <u>writing</u> on");
      await ada.screenshot({ path: `${SHOTS}/03_${browserName}_format-keys-night.png` });

      // the markdown: ⌘B wraps in **, ⌘I in *, and the grid's info (⌘I elsewhere) stays shut
      await ada.keyboard.press("Escape");
      await slot(ada, id).locator(".frame-card").first().hover();
      await slot(ada, id).locator("button[aria-label='Markdown']").click();
      const cm = slot(ada, id).locator(".cm-content");
      await expect(cm).toBeVisible();
      await ada.evaluate((i) => {
        const v = (document.querySelector(`.obj-slot[data-obj-id="${i}"] .cm-editor`) as unknown as { __view: { focus(): void; state: { doc: { toString(): string } }; dispatch(t: object): void } }).__view;
        v.focus();
        const at = v.state.doc.toString().indexOf("still");
        v.dispatch({ selection: { anchor: at, head: at + 5 } });
      }, id);
      await ada.keyboard.press(`${MOD}+b`);
      await ada.keyboard.press(`${MOD}+i`);
      await expect.poll(async () => (await note(ada, id)).text).toBe("_Hello_ there ***still*** <u>writing</u> on");
      await expect(ada.locator("[data-pane='info'], .pane-info")).toHaveCount(0);
      await ada.keyboard.press(`${MOD}+b`);
      await ada.keyboard.press(`${MOD}+i`);
      await expect.poll(async () => (await note(ada, id)).text).toBe("_Hello_ there still <u>writing</u> on");
      await ada.keyboard.press("Escape");
      await settle(ada, 400);
    });

    test("3 · ⌘C copies the note from its bar and while writing in it, ⌘V pastes it on the grid", async () => {
      // from its bar: the click leaves the keys with the shell's <main>
      await slot(ada, id).locator(".frame-card").first().hover();
      const header = slot(ada, id).locator(".frame-header");
      await expect(header).toHaveCSS("opacity", "1");
      const hb = (await header.boundingBox())!;
      await ada.mouse.click(hb.x + hb.width * 0.35, hb.y + hb.height / 2);
      await expect.poll(() => ada.evaluate(() => (window as unknown as { __foundation: Store }).__foundation.getState().activeObjectId)).toBe(id);
      await ada.keyboard.press(`${MOD}+c`);
      await expect(toast(ada)).toContainText("Copied Draft");

      // pasted onto the grid beside it
      const card = (await slot(ada, id).locator(".frame-card").first().boundingBox())!;
      const empty = { x: card.x + card.width + 80, y: card.y + 40 };
      await ada.mouse.click(empty.x, empty.y);
      await ada.mouse.move(empty.x + 4, empty.y + 4);
      await ada.keyboard.press(`${MOD}+v`);
      await expect.poll(async () => (await notes(ada)).length).toBe(2);
      const copy = (await notes(ada)).find((n) => n.id !== id)!;
      expect(copy.text).toBe("_Hello_ there still <u>writing</u> on");
      await expect(toast(ada)).toContainText("Pasted");

      // writing in it, nothing picked: ⌘C is the note's; words picked: ⌘C is the words'
      const words = ada.locator(`[data-rich-note="${id}"]`);
      await words.click();
      await expect(words).toHaveClass(/is-writing/);
      await ada.keyboard.press(`${MOD}+c`);
      await expect(toast(ada)).toContainText("Copied Draft");
      // the plain text on the clipboard is the note's words, so a text box anywhere gets them
      if (browserName === "chromium") {
        await ctx.grantPermissions(["clipboard-read", "clipboard-write"]);
        expect(await ada.evaluate(() => navigator.clipboard.readText())).toBe("_Hello_ there still <u>writing</u> on");
      }
      // out of the words (Esc), then ⌘V over the grid: the first copy is under the pointer, so this one lands on it
      await ada.keyboard.press("Escape");
      await ada.mouse.move(empty.x + 8, empty.y + 8);
      await ada.keyboard.press(`${MOD}+v`);
      await expect.poll(async () => (await notes(ada)).length).toBe(3);
      // and only there: the note left with Esc doesn't get its own words pasted into it as well
      expect((await note(ada, id)).text).toBe("_Hello_ there still <u>writing</u> on");
      await settle(ada, 600);
      await ada.screenshot({ path: `${SHOTS}/04_${browserName}_copied-and-pasted-night.png` });
    });
  });
}

suite("chromium");
suite("webkit");
