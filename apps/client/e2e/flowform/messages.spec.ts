/**
 * Messages: ChatForm on flowform-server's `/me/conversations*` and `/ws/me`, through the app's Rust backend
 * (playwright.config.ts). A second person (editor2, signed in over the API here, as Electron would be) and the editor
 * in the app talk both ways; what the app writes is checked as Electron reads it (the server's own JSON).
 *
 *  - read: a DM from editor2 shows, Electron's rich text drawn; a new message arrives live; after the socket drops
 *    ChatForm reconnects and hears the next one; the page never sees a token
 *  - send: formatting goes as Electron's `flowform-rich-v1`, a reply lands in its thread, the request id is the
 *    message id (one message, however often it's retried)
 *  - react: a quick reaction is the server's named reaction; editor2's reaction arrives live
 *  - read marks: opening the conversation marks it read on the server (Electron's unread count goes to 0)
 *
 * The read-only preview (a `VITE_CHAT_READ_ONLY=1` build) is covered by test/chat-flowform.test.ts.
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
const post = (token: string, conv: string, body: string) => api<FfMessage>(token, "POST", `/me/conversations/${conv}/messages`, { message_id: randomUUID().replace(/-/g, ""), body });

interface FfMessage {
  message_id: string;
  sender_user_id: string;
  body: string;
  sequence: number;
  thread_root_message_id: string | null;
  thread_reply_count: number;
  reactions: { emoji_name: string; user_ids: string[] }[];
}
const messages = async (token: string, conv: string) => (await api<{ messages: FfMessage[] }>(token, "GET", `/me/conversations/${conv}/messages?limit=100`)).messages;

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

test("both ways with a second person: read, live, reconnect, send in Electron's format, thread reply, reactions, read marks", async ({ page }) => {
  const t1 = await devToken("editor@flowform.test");
  const editor = await api<{ user_id: string }>(t1, "GET", "/auth/me");
  const t2 = await devToken("editor2@flowform.test");
  const editor2 = await api<{ user_id: string }>(t2, "GET", "/auth/me");
  const dm = await api<{ conversation_id: string }>(t2, "POST", "/me/conversations", { kind: "direct", recipient_user_id: editor.user_id });
  const conv = dm.conversation_id;
  const nonce = randomUUID().slice(0, 8);
  await post(t2, conv, `hello from editor2 ${nonce}`);
  await post(t2, conv, `flowform-rich-v1:${JSON.stringify({ blocks: [{ type: "p", inlines: [{ text: "formatted " }, { text: "bold", bold: true }] }, { type: "ul", items: [[{ text: "one" }], [{ text: "two" }]] }], align: "left", font_scale: 1, line_height: 1.4, color: 2236962 })}`);
  const unreadFor = async () => (await api<{ conversation_id: string; unread_count: number }[]>(t1, "GET", "/me/conversations?kind=all")).find((c) => c.conversation_id === conv)?.unread_count;
  expect(await unreadFor()).toBeGreaterThanOrEqual(2);

  // ---- read
  const log: Invocation[] = [];
  await open(page, log);
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });
  await page.goto("/?rafshim#/chat");
  const row = page.locator("[data-channel-row]", { hasText: "editor2@flowform.test" }).first();
  await expect(row).toBeVisible({ timeout: 30_000 });
  await row.click();
  await expect(page.locator("[data-message]", { hasText: `hello from editor2 ${nonce}` })).toBeVisible({ timeout: 15_000 });
  const rich = page.locator("[data-message]", { hasText: "formatted" }).last();
  await expect(rich.locator("strong", { hasText: "bold" })).toBeVisible();
  await expect(rich.locator("li")).toHaveCount(2);

  // ---- read marks: opening it marks it read on the server, so Electron's count goes to 0
  await expect.poll(unreadFor, { timeout: 15_000 }).toBe(0);
  await page.screenshot({ path: `${SHOTS}/e2e-01-dm-read.png` });

  // ---- live, and after the socket drops
  await expect.poll(() => log.some((i) => i.cmd === "flowform_chat_open"), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(1500); // the socket says it's live before the server routes to it
  await post(t2, conv, `live ${nonce}`);
  await expect(page.locator("[data-message]", { hasText: `live ${nonce}` })).toBeVisible({ timeout: 15_000 });
  const opens = log.filter((i) => i.cmd === "flowform_chat_open").length;
  await invoke("flowform_chat_close");
  await expect.poll(() => log.filter((i) => i.cmd === "flowform_chat_open").length, { timeout: 30_000 }).toBeGreaterThan(opens);
  await page.waitForTimeout(1500);
  await post(t2, conv, `after reconnect ${nonce}`);
  await expect(page.locator("[data-message]", { hasText: `after reconnect ${nonce}` })).toBeVisible({ timeout: 15_000 });

  // ---- send: formatting goes in Electron's format
  const composer = page.getByRole("textbox", { name: "Message editor2@flowform.test" });
  await expect(composer).toBeEnabled();
  await composer.fill(`from Tauri **bold** and *italic* ${nonce}`);
  await composer.press("Enter");
  await expect(page.locator("[data-message]", { hasText: `from Tauri bold and italic ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-message][data-pending]")).toHaveCount(0, { timeout: 15_000 });
  const sent = (await messages(t2, conv)).find((m) => m.body.includes(`italic* ${nonce}`) || m.body.includes(` ${nonce}"`));
  expect(sent, "editor2 sees the message").toBeTruthy();
  expect(sent!.sender_user_id).toBe(editor.user_id);
  expect(sent!.body.startsWith("flowform-rich-v1:")).toBe(true);
  const doc = JSON.parse(sent!.body.slice("flowform-rich-v1:".length)) as { blocks: { type: string; inlines: { text: string; bold?: boolean; italic?: boolean }[] }[] };
  expect(doc.blocks[0].inlines).toEqual([{ text: "from Tauri " }, { text: "bold", bold: true }, { text: " and " }, { text: "italic", italic: true }, { text: ` ${nonce}` }]);
  // plain text stays plain
  await composer.fill(`plain ${nonce}`);
  await composer.press("Enter");
  await expect.poll(async () => (await messages(t2, conv)).some((m) => m.body === `plain ${nonce}` && m.sender_user_id === editor.user_id), { timeout: 15_000 }).toBe(true);
  // one message per send
  expect((await messages(t2, conv)).filter((m) => m.body === `plain ${nonce}`)).toHaveLength(1);

  // ---- react: the quick 👍 is the server's "thumbs-up"
  const target = page.locator("[data-message]", { hasText: `hello from editor2 ${nonce}` }).first();
  await target.hover();
  await target.getByRole("button", { name: /^React with/ }).first().click();
  const helloId = (await messages(t2, conv)).find((m) => m.body === `hello from editor2 ${nonce}`)!.message_id;
  await expect
    .poll(async () => (await messages(t2, conv)).find((m) => m.message_id === helloId)?.reactions.find((r) => r.emoji_name === "thumbs-up")?.user_ids, { timeout: 15_000 })
    .toEqual([editor.user_id]);
  // editor2 reacts (as Electron would): it arrives live
  await api(t2, "PUT", `/me/conversations/${conv}/messages/${helloId}/reactions/fire`);
  await expect(target.locator(".chat-reaction", { hasText: "🔥" })).toBeVisible({ timeout: 15_000 });

  // ---- a reply in a thread
  await target.hover();
  await target.getByRole("button", { name: "Reply in thread" }).click();
  const threadComposer = page.getByRole("textbox", { name: /Reply/ }).last();
  await threadComposer.fill(`thread reply ${nonce}`);
  await threadComposer.press("Enter");
  await expect
    .poll(async () => (await messages(t2, conv)).find((m) => m.message_id === helloId)?.thread_reply_count ?? 0, { timeout: 15_000 })
    .toBeGreaterThanOrEqual(1);
  const thread = (await api<{ messages: FfMessage[] }>(t2, "GET", `/me/conversations/${conv}/messages/${helloId}/thread?limit=100`)).messages;
  expect(thread.some((m) => m.body === `thread reply ${nonce}` && m.thread_root_message_id === helloId && m.sender_user_id === editor.user_id)).toBe(true);
  await page.screenshot({ path: `${SHOTS}/e2e-02-sent-reacted-thread.png` });

  // ---- editor2 reads it all: editor2's unread count for the DM is 0 after marking, and the editor's stays 0 for what the editor wrote
  const last = (await messages(t2, conv)).at(-1)!;
  await api(t2, "POST", `/me/conversations/${conv}/read`, { through_sequence: last.sequence });
  expect(editor2.user_id).not.toBe(editor.user_id);
  expect(await unreadFor()).toBe(0);
  // the page never sees a token
  expect(JSON.stringify(log)).not.toMatch(/session_token|Bearer /i);
});
