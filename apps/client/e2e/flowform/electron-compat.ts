/**
 * A manual cross-check against flowform-desktop's own message-body code (not in CI: it needs a flowform-monorepo
 * checkout with flowform-desktop's node_modules). What this app writes, Electron reads as meant and would re-encode
 * to the very same string; what Electron's composer writes, this app draws and sends back as the same document.
 *
 *   npx tsx e2e/flowform/electron-compat.ts <flowform-monorepo>/flowform-desktop/src/shared/message-body.ts
 */
import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { markdownToBody, bodyToMarkdown, bodyPlainText } from "../../src/backend/chat/richText.ts";

const where = process.argv[2];
if (!where) throw new Error("Give the path to flowform-desktop/src/shared/message-body.ts");
type Doc = { blocks: unknown[] };
const E = (await import(pathToFileURL(where).href)) as {
  EMPTY_MESSAGE_DOCUMENT: object;
  encodeMessageBody(d: Doc): string | null;
  decodeMessageBody(body: string): Doc;
  messagePlainText(body: string): string;
  messageBodyOverLimit(body: string): number | null;
};
let n = 0;
// 1. Tauri → Electron: Electron decodes our body and re-encodes it to the very same string (our output is canonical)
const mds = ["plain words", "**bold** and *italic* and _under_", "<u>u</u> ~~s~~ `code` [link](https://example.com)", "> a quote\n> two lines", "- one\n- **two**", "1. first\n2. second", "```\nlet x = 1;\n```", "para one\n\npara two", "mixed **bold *both*** end", "emoji 👍 and ünïcödé"];
for (const md of mds) {
  const body = markdownToBody(md);
  const doc = E.decodeMessageBody(body);
  assert.equal(E.encodeMessageBody(doc), body, `canonical: ${md}`);
  assert.equal(E.messagePlainText(body), bodyPlainText(body), `plain text: ${md}`);
  assert.equal(E.messageBodyOverLimit(body), null);
  n++;
}
// 2. Electron → Tauri → Electron: a document Electron's composer made, drawn as markdown by Tauri and sent back, is the same document
const docs = [
  { blocks: [{ type: "p", inlines: [{ text: "Hi " }, { text: "bold", bold: true }, { text: " " }, { text: "it", italic: true }, { text: " " }, { text: "u", underline: true }, { text: " " }, { text: "s", strike: true }, { text: " " }, { text: "c", code: true }, { text: " " }, { text: "l", link: "https://example.com" }] }] },
  { blocks: [{ type: "quote", inlines: [{ text: "q1\nq2" }] }, { type: "ul", items: [[{ text: "a" }], [{ text: "b", bold: true }]] }, { type: "ol", items: [[{ text: "x" }], [{ text: "y" }]] }, { type: "code", text: "fn main() {}" }] },
  { blocks: [{ type: "p", inlines: [{ text: "bold italic", bold: true, italic: true }] }] },
  { blocks: [{ type: "p", inlines: [{ text: "all", bold: true, italic: true, underline: true, strike: true }, { text: " then " }, { text: "linked bold", bold: true, link: "https://example.com/a" }] }] },
  { blocks: [{ type: "ul", items: [[{ text: "x", bold: true, italic: true }, { text: " y" }]] }] },
];
for (const d of docs) {
  const body = E.encodeMessageBody({ ...E.EMPTY_MESSAGE_DOCUMENT, ...d })!;
  const again = markdownToBody(bodyToMarkdown(body));
  assert.deepEqual(E.decodeMessageBody(again).blocks, E.decodeMessageBody(body).blocks, JSON.stringify(d));
  n++;
}
console.log(`electron-compat: ${n} checks pass`);
