/**
 * Messages, read-only preview: ChatForm on flowform-server's `/me/conversations*` and `/ws/me`, through the app's
 * Rust backend (playwright.config.ts). A second person (editor2, signed in over the API here, as Electron would be)
 * writes to the editor; the editor's app shows the conversation, a new message arrives live, nothing is written
 * back (no send, no reaction, no read mark), and after the socket drops ChatForm reconnects and hears the next one.
 */
import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";
import { installDesktop, type Invocation } from "./tauriShim";

const FLOWFORM = process.env.E2E_FLOWFORM!;
const HARNESS = process.env.E2E_HARNESS!;
const SHOTS = "../../docs/evidence/2026-12-03_messages-chatform";

/** dev sign-in (local server only): the session token from the callback's query */
async function devToken(email: string): Promise<string> {
  const res = await fetch(`${FLOWFORM}/auth/google/start?cb=${encodeURIComponent("http://127.0.0.1:9/done")}&login_hint=${encodeURIComponent(email)}`, { redirect: "manual" });
  const token = new URL(res.headers.get("location")!).searchParams.get("session_token");
  if (!token) throw new Error(`no dev sign-in for ${email}`);
  return token;
}
async function api<T>(token: string, method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${FLOWFORM}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? null : await res.json()) as T;
}
const post = (token: string, conv: string, body: string) => api(token, "POST", `/me/conversations/${conv}/messages`, { message_id: randomUUID().replace(/-/g, ""), body });

async function open(page: Page, log: Invocation[]) {
  await page.addInitScript((s) => {
    try {
      if (!sessionStorage.getItem("ff-e2e-seeded")) {
        localStorage.setItem("foundation-flowform-server", s);
        sessionStorage.setItem("ff-e2e-seeded", "1");
      }
    } catch {
      /* storage blocked: the test fails visibly */
    }
    document.hasFocus = () => true;
  }, FLOWFORM);
  await installDesktop(page, HARNESS, log);
  await page.goto("/?rafshim");
}
const invoke = (cmd: string, args: Record<string, unknown> = {}) =>
  fetch(`${HARNESS}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });

test.beforeEach(async () => {
  await invoke("flowform_sign_out", { server: FLOWFORM });
});

test("read-only: a conversation from another person shows, new messages arrive live, nothing is written, a dropped socket reconnects", async ({ page }) => {
  // editor2 writes to the editor, as Electron would
  const editor = await api<{ user_id: string }>(await devToken("editor@flowform.test"), "GET", "/auth/me");
  const t2 = await devToken("editor2@flowform.test");
  const dm = await api<{ conversation_id: string }>(t2, "POST", "/me/conversations", { kind: "direct", recipient_user_id: editor.user_id });
  const nonce = randomUUID().slice(0, 8);
  await post(t2, dm.conversation_id, `hello from editor2 ${nonce}`);
  await post(t2, dm.conversation_id, `flowform-rich-v1:${JSON.stringify({ blocks: [{ type: "p", inlines: [{ text: "formatted ", bold: false }, { text: "bold", bold: true }] }, { type: "ul", items: [[{ text: "one" }], [{ text: "two" }]] }], align: "left", font_scale: 1, line_height: 1.4, color: 2236962 })}`);

  const log: Invocation[] = [];
  await open(page, log);
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });

  await page.goto("/?rafshim#/chat");
  const row = page.locator("[data-channel-row]", { hasText: "editor2@flowform.test" }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.locator("[data-message]", { hasText: `hello from editor2 ${nonce}` })).toBeVisible({ timeout: 15_000 });
  // Electron's rich text drawn as ChatForm's markdown: bold, a list
  const rich = page.locator("[data-message]", { hasText: "formatted" }).last();
  await expect(rich.locator("strong", { hasText: "bold" })).toBeVisible();
  await expect(rich.locator("li")).toHaveCount(2);
  // the composer says why it's off; the search box is grayed out
  await expect(page.getByPlaceholder("Read-only preview: sending is to be implemented in this app").first()).toBeDisabled();
  await page.screenshot({ path: `${SHOTS}/e2e-01-read-only-dm.png` });

  // live: the socket is open, and the next message arrives without a reload
  await expect.poll(() => log.some((i) => i.cmd === "flowform_chat_open"), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(1500); // the socket says it's live before the server routes to it
  await post(t2, dm.conversation_id, `live ${nonce}`);
  await expect(page.locator("[data-message]", { hasText: `live ${nonce}` })).toBeVisible({ timeout: 15_000 });

  // the socket drops: ChatForm opens a new one and hears the next message
  const opens = log.filter((i) => i.cmd === "flowform_chat_open").length;
  await invoke("flowform_chat_close");
  await expect.poll(() => log.filter((i) => i.cmd === "flowform_chat_open").length, { timeout: 30_000 }).toBeGreaterThan(opens);
  await page.waitForTimeout(1500);
  await post(t2, dm.conversation_id, `after reconnect ${nonce}`);
  await expect(page.locator("[data-message]", { hasText: `after reconnect ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/e2e-02-live-and-reconnected.png` });

  // nothing was written: every messaging call was a GET (no send, no reaction, no read mark)
  const chatCalls = log.filter((i) => i.cmd === "flowform_chat_call").map((i) => (i.args as { call: { method: string; path: string } }).call);
  expect(chatCalls.length).toBeGreaterThan(0);
  expect(chatCalls.filter((c) => c.method !== "GET")).toEqual([]);
  // and editor2 still sees the editor as not having read anything they sent: the unread count is untouched
  const mine = await api<{ conversation_id: string; unread_count: number }[]>(await devToken("editor@flowform.test"), "GET", "/me/conversations?kind=all");
  expect(mine.find((c) => c.conversation_id === dm.conversation_id)?.unread_count).toBeGreaterThanOrEqual(4);
  // the page never sees a token
  expect(JSON.stringify(log)).not.toMatch(/session_token|Bearer /i);
});
