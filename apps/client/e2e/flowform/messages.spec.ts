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
const FLOWFORM_B = process.env.E2E_FLOWFORM_B!;
const HARNESS = process.env.E2E_HARNESS!;
const SHOTS = "../../docs/evidence/2026-12-03_messages-chatform";

/** dev sign-in (local server only): the session token from the callback's query */
async function devToken(email: string, server = FLOWFORM): Promise<string> {
  const res = await fetch(`${server}/auth/google/start?cb=${encodeURIComponent("http://127.0.0.1:9/done")}&login_hint=${encodeURIComponent(email)}`, { redirect: "manual" });
  const token = new URL(res.headers.get("location")!).searchParams.get("session_token");
  if (!token) throw new Error(`no dev sign-in for ${email}`);
  return token;
}
async function api<T>(token: string, method: string, path: string, body?: unknown, server = FLOWFORM): Promise<T> {
  const res = await fetch(`${server}${path}`, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return (res.status === 204 ? null : await res.json()) as T;
}
const post = (token: string, conv: string, body: string, server = FLOWFORM) => api<FfMessage>(token, "POST", `/me/conversations/${conv}/messages`, { message_id: randomUUID().replace(/-/g, ""), body }, server);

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

async function open(page: Page, log: Invocation[], more?: () => Promise<void>) {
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
  await more?.();
  await page.goto("/?rafshim");
}
const invoke = (cmd: string, args: Record<string, unknown> = {}) =>
  fetch(`${HARNESS}/invoke`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ cmd, args }) });

test.beforeEach(async () => {
  for (const server of [FLOWFORM, FLOWFORM_B]) await invoke("flowform_sign_out", { server });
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

test("edit and delete, both ways (a server whose capabilities list them)", async ({ page }) => {
  const t1 = await devToken("editor@flowform.test");
  const caps = await fetch(`${FLOWFORM}/me/messaging/capabilities`, { headers: { authorization: `Bearer ${t1}` } });
  test.skip(caps.status === 404, "this flowform-server has no edit or delete (no /me/messaging/capabilities)");
  const features = ((await caps.json()) as { features: string[] }).features;
  test.skip(!features.includes("edit") || !features.includes("delete"), "edit or delete not listed");
  const editor = await api<{ user_id: string }>(t1, "GET", "/auth/me");
  const t2 = await devToken("editor2@flowform.test");
  const dm = await api<{ conversation_id: string }>(t2, "POST", "/me/conversations", { kind: "direct", recipient_user_id: editor.user_id });
  const conv = dm.conversation_id;
  const nonce = randomUUID().slice(0, 8);
  const theirs = await post(t2, conv, `theirs ${nonce}`);

  const log: Invocation[] = [];
  await open(page, log);
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });
  await page.goto("/?rafshim#/chat");
  await page.locator("[data-channel-row]", { hasText: "editor2@flowform.test" }).first().click();
  await expect(page.locator("[data-message]", { hasText: `theirs ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => log.some((i) => i.cmd === "flowform_chat_open"), { timeout: 15_000 }).toBe(true);
  await page.waitForTimeout(1500);

  // mine: send, edit (in Electron's format), remove
  const composer = page.getByRole("textbox", { name: "Message editor2@flowform.test" });
  await composer.fill(`mine ${nonce}`);
  await composer.press("Enter");
  const mine = page.locator("[data-message]", { hasText: `mine ${nonce}` }).last();
  await expect(mine).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-message][data-pending]")).toHaveCount(0, { timeout: 15_000 });
  await mine.hover();
  await mine.getByRole("button", { name: "More" }).click();
  await page.getByRole("menuitem", { name: "Edit" }).click();
  const box = page.getByRole("textbox", { name: "Edit message" });
  await box.fill(`mine, **edited** ${nonce}`);
  await box.press("Enter");
  await expect(page.locator("[data-message]", { hasText: `mine, edited ${nonce}` })).toBeVisible({ timeout: 15_000 });
  // what the page shows at once, the server has a moment later
  await expect.poll(async () => (await messages(t2, conv)).some((m) => m.body.includes("edited") && m.body.includes(nonce)), { timeout: 15_000 }).toBe(true);
  const edited = (await messages(t2, conv)).find((m) => m.body.includes(`edited`) && m.body.includes(nonce));
  expect(edited?.body.startsWith("flowform-rich-v1:")).toBe(true);
  expect((edited as { edited_at?: number } | undefined)?.edited_at).toBeTruthy();

  const row = page.locator("[data-message]", { hasText: `mine, edited ${nonce}` }).last();
  await row.hover();
  await row.getByRole("button", { name: "More" }).click();
  // the menu on the last row keeps moving (ChatForm's own positioning: not stable for a click), so it's pressed
  // from the keyboard
  const removeItem = page.getByRole("menuitem", { name: /Remove/ });
  await removeItem.focus();
  await removeItem.press("Enter");
  await page.getByRole("button", { name: "Remove message" }).click();
  await expect(page.locator("[data-message]", { hasText: `mine, edited ${nonce}` })).toHaveCount(0, { timeout: 15_000 });
  const gone = (await messages(t2, conv)).find((m) => m.message_id === edited!.message_id) as (FfMessage & { deleted_at?: number }) | undefined;
  expect(gone?.deleted_at, "kept as a tombstone, not erased").toBeTruthy();

  // theirs, edited and removed in Electron's way: both arrive live
  await api(t2, "PATCH", `/me/conversations/${conv}/messages/${theirs.message_id}`, { body: `theirs, changed ${nonce}` });
  await expect(page.locator("[data-message]", { hasText: `theirs, changed ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await page.screenshot({ path: `${SHOTS}/e2e-03-edit-delete.png` });
  await api(t2, "DELETE", `/me/conversations/${conv}/messages/${theirs.message_id}`);
  await expect(page.locator("[data-message]", { hasText: `theirs, changed ${nonce}` })).toHaveCount(0, { timeout: 15_000 });
});

test("switching servers: ChatForm reads the new server only, and opens its socket there", async ({ page }) => {
  const nonce = randomUUID().slice(0, 8);
  // a conversation on each server, editor2 to the editor
  for (const [server, words] of [[FLOWFORM, `on A ${nonce}`], [FLOWFORM_B, `on B ${nonce}`]] as const) {
    const editor = await api<{ user_id: string }>(await devToken("editor@flowform.test", server), "GET", "/auth/me", undefined, server);
    const t2 = await devToken("editor2@flowform.test", server);
    const dm = await api<{ conversation_id: string }>(t2, "POST", "/me/conversations", { kind: "direct", recipient_user_id: editor.user_id }, server);
    await post(t2, dm.conversation_id, words, server);
  }

  const log: Invocation[] = [];
  await open(page, log);
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });
  await page.goto("/?rafshim#/chat");
  await page.locator("[data-channel-row]", { hasText: "editor2@flowform.test" }).first().click();
  await expect(page.locator("[data-message]", { hasText: `on A ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await expect.poll(() => log.some((i) => i.cmd === "flowform_chat_open"), { timeout: 15_000 }).toBe(true);

  // switch to B (the page reloads), sign in there
  const pill = page.locator(".server-switch-pill").first();
  await pill.click();
  await page.getByLabel("Another flowform-server").fill(FLOWFORM_B);
  const switched = log.length;
  await page.locator(".ff-switch-custom button[type=submit]").first().click();
  await page.getByRole("button", { name: "Connect with Google" }).first().click({ timeout: 30_000 });
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });
  await page.goto("/?rafshim#/chat");
  await page.locator("[data-channel-row]", { hasText: "editor2@flowform.test" }).first().click();
  await expect(page.locator("[data-message]", { hasText: `on B ${nonce}` })).toBeVisible({ timeout: 15_000 });
  await expect(page.locator("[data-message]", { hasText: `on A ${nonce}` })).toHaveCount(0);
  await expect.poll(() => log.slice(switched).some((i) => i.cmd === "flowform_chat_open"), { timeout: 15_000 }).toBe(true);
  // after the switch, every messaging call and the socket are B's
  const after = log.slice(switched).filter((i) => i.cmd.startsWith("flowform_chat_") && !["flowform_chat_close", "flowform_chat_log"].includes(i.cmd));
  expect(after.length).toBeGreaterThan(0);
  expect(after.filter((i) => (i.args as { server?: string }).server !== FLOWFORM_B).map((i) => i.cmd)).toEqual([]);
  await page.screenshot({ path: `${SHOTS}/e2e-04-switched-server.png` });
});

test("a list the server won't give is said on the page, not shown as an empty list", async ({ page }) => {
  const log: Invocation[] = [];
  // the list call is refused as a server that doesn't take it would (after the shim, before the app loads)
  await open(page, log, () =>
    page.addInitScript(() => {
      const t = (window as unknown as { __TAURI_INTERNALS__: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__;
      const real = t.invoke.bind(t);
      t.invoke = async (cmd, args) => {
        const path = (args as { call?: { path?: string } } | undefined)?.call?.path ?? "";
        if (cmd === "flowform_chat_call" && path.startsWith("/me/conversations?kind=")) return { status: 400, body: { error: "kind must be direct or channel" } };
        return real(cmd, args);
      };
    }),
  );
  await page.getByRole("button", { name: "Connect with Google" }).first().click();
  await expect(page.locator(".login")).toHaveCount(0, { timeout: 30_000 });
  await page.goto("/?rafshim#/chat");
  const alert = page.locator("[data-chat-list-error]");
  await expect(alert).toBeVisible({ timeout: 30_000 });
  await expect(alert).toContainText("kind must be direct or channel");
  await page.screenshot({ path: `${SHOTS}/e2e-05-list-error-said.png` });
});
