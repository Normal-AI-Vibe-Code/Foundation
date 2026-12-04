/**
 * Message bodies between ChatForm and flowform-server, so formatting looks right in both apps.
 *
 * ChatForm writes and draws **markdown** (utils/markdown.ts: `**bold**`, `*italic*` / `_italic_`, `<u>underline</u>`,
 * `~~strike~~`, `` `code` ``, `[words](https://…)`, `> quote`, `- list`, `1. list`, ``` fences). flowform-desktop
 * (Electron) sends a body as plain text, or as `flowform-rich-v1:` followed by its rich-text JSON (shared/message-body.ts:
 * `{blocks: [p|quote {inlines} · ul|ol {items} · code {text}], align, font_scale, line_height, color}`, runs with
 * `bold`, `italic`, `underline`, `strike`, `code`, `link`). A single unformatted paragraph always goes as its trimmed
 * text, so plain messages read the same everywhere.
 *
 *  - `bodyToMarkdown`: what the server sent → what ChatForm draws (rich JSON becomes markdown; plain text stays).
 *  - `markdownToBody`: what ChatForm's composer wrote → what goes to the server (Electron's format when it has any
 *    formatting, else the plain text).
 *
 * The markdown renderer has no backslash escapes, so neither does this: a `*` in a plain run is written as is.
 * Mention links (`flowform-mention:…`) are the composer's own and travel as their text.
 */

export const RICH_PREFIX = "flowform-rich-v1:";
/** flowform-server's limit on a body, counted on the encoded body (the rich envelope included) */
export const BODY_MAX_CHARS = 4000;

export interface RichRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  link?: string | null;
  [k: string]: unknown;
}
export type RichBlock = { type: "p" | "quote"; inlines: RichRun[] } | { type: "ul" | "ol"; items: RichRun[][] } | { type: "code"; text: string };
export interface RichDoc {
  blocks: RichBlock[];
  align: "left" | "center" | "right";
  font_scale: number;
  line_height: number;
  color: number;
}

/** Electron's `EMPTY_MESSAGE_DOCUMENT`: what a composer's document starts from */
const DOC = { align: "left", font_scale: 1, line_height: 1.4, color: 0x222222 } as const;

// ---------------------------------------------------------------- rich → markdown

function isRuns(x: unknown): x is RichRun[] {
  return Array.isArray(x) && x.every((r) => !!r && typeof r === "object" && typeof (r as RichRun).text === "string");
}

/** the rich document in a body, or null when the body is plain or doesn't parse */
export function parseRich(body: string): RichDoc | null {
  if (!body.startsWith(RICH_PREFIX)) return null;
  try {
    const doc = JSON.parse(body.slice(RICH_PREFIX.length)) as RichDoc;
    if (!doc || !Array.isArray(doc.blocks)) return null;
    for (const b of doc.blocks) {
      if (!b || typeof b !== "object") return null;
      if ((b.type === "p" || b.type === "quote") && !isRuns(b.inlines)) return null;
      if ((b.type === "ul" || b.type === "ol") && !(Array.isArray(b.items) && b.items.every(isRuns))) return null;
      if (b.type === "code" && typeof b.text !== "string") return null;
    }
    return doc;
  } catch {
    return null;
  }
}

const safeLink = (url: unknown): url is string => typeof url === "string" && /^https?:\/\/[^\s)]+$/.test(url);

/** one run as markdown: the marks go round the words, the run's outer spaces stay outside them */
function runMd(r: RichRun): string {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(r.text) ?? ["", "", r.text, ""];
  const [, lead, core, trail] = m;
  if (!core) return r.text;
  let t = core;
  if (r.code) t = t.includes("`") ? `\`\` ${t} \`\`` : `\`${t}\``;
  else {
    if (r.underline) t = `<u>${t}</u>`;
    if (r.strike) t = `~~${t}~~`;
    if (r.italic) t = `*${t}*`;
    if (r.bold) t = `**${t}**`;
  }
  if (safeLink(r.link)) t = `[${t}](${r.link})`;
  return lead + t + trail;
}

const runsMd = (runs: RichRun[]) => runs.map(runMd).join("");

export function richToMarkdown(doc: RichDoc): string {
  return doc.blocks
    .map((b) => {
      switch (b.type) {
        case "p":
          return runsMd(b.inlines);
        case "quote":
          return runsMd(b.inlines)
            .split("\n")
            .map((l) => `> ${l}`)
            .join("\n");
        case "ul":
          return b.items.map((it) => `- ${runsMd(it).replace(/\n/g, " ")}`).join("\n");
        case "ol":
          return b.items.map((it, i) => `${i + 1}. ${runsMd(it).replace(/\n/g, " ")}`).join("\n");
        case "code":
          return `\`\`\`\n${b.text}\n\`\`\``;
        default:
          return "";
      }
    })
    .filter((s) => s !== "")
    .join("\n\n");
}

/** what ChatForm draws for a body the server sent */
export function bodyToMarkdown(body: string): string {
  const doc = parseRich(body);
  return doc ? richToMarkdown(doc) : body;
}

/** the body's words on one line (a list row, a notification), as Electron's `messagePlainText` */
export function bodyPlainText(body: string): string {
  const doc = parseRich(body);
  if (!doc) return body;
  const text = (runs: RichRun[]) => runs.map((r) => r.text).join("");
  return doc.blocks
    .map((b) => (b.type === "p" || b.type === "quote" ? text(b.inlines) : b.type === "ul" || b.type === "ol" ? b.items.map(text).join(" ") : b.type === "code" ? b.text : ""))
    .join(" ");
}

// ---------------------------------------------------------------- markdown → rich

type Marks = Omit<RichRun, "text">;

/** the inline marks, earliest first (ties: in this order), as the renderer reads them */
const INLINE: { re: RegExp; make(m: RegExpExecArray, marks: Marks): RichRun[] }[] = [
  { re: /``\s?([^`]+?)\s?``|`([^`]+)`/, make: (m, marks) => [{ ...marks, text: m[1] ?? m[2], code: true }] },
  { re: /\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/, make: (m, marks) => inlineRuns(m[1], { ...marks, link: m[2] }) },
  // ***both*** (what a bold, italic run is written as; the renderer reads it as <em><strong>)
  { re: /\*\*\*([^*]+)\*\*\*/, make: (m, marks) => inlineRuns(m[1], { ...marks, bold: true, italic: true }) },
  { re: /\*\*([^*]+)\*\*/, make: (m, marks) => inlineRuns(m[1], { ...marks, bold: true }) },
  { re: /<u>(.+?)<\/u>/, make: (m, marks) => inlineRuns(m[1], { ...marks, underline: true }) },
  { re: /~~([^~]+)~~/, make: (m, marks) => inlineRuns(m[1], { ...marks, strike: true }) },
  { re: /\*([^*]+)\*/, make: (m, marks) => inlineRuns(m[1], { ...marks, italic: true }) },
  // _italic_ only at a word's edges, so snake_case stays as typed (as the renderer)
  { re: /(?<=^|[\s(*~])_([^_\n]+)_(?=$|[\s).,;:!?*~])/, make: (m, marks) => inlineRuns(m[1], { ...marks, italic: true }) },
];

function inlineRuns(s: string, marks: Marks = {}): RichRun[] {
  const out: RichRun[] = [];
  let rest = s;
  while (rest) {
    let best: { at: number; m: RegExpExecArray; rule: (typeof INLINE)[number] } | null = null;
    for (const rule of INLINE) {
      const m = rule.re.exec(rest);
      if (m && (!best || m.index < best.at)) best = { at: m.index, m, rule };
    }
    if (!best) {
      out.push({ ...marks, text: rest });
      break;
    }
    if (best.at > 0) out.push({ ...marks, text: rest.slice(0, best.at) });
    out.push(...best.rule.make(best.m, marks));
    rest = rest.slice(best.at + best.m[0].length);
  }
  return out;
}

/** a run as the server stores it: false marks and empty overrides left out, equal neighbours merged */
function wire(runs: RichRun[]): RichRun[] {
  const out: RichRun[] = [];
  for (const r of runs) {
    if (!r.text) continue;
    const clean: RichRun = { text: r.text };
    for (const k of ["bold", "italic", "underline", "strike", "code"] as const) if (r[k]) clean[k] = true;
    if (r.link) clean.link = r.link;
    const last = out[out.length - 1];
    const same = last && JSON.stringify({ ...last, text: "" }) === JSON.stringify({ ...clean, text: "" });
    if (same) last.text += clean.text;
    else out.push(clean);
  }
  return out;
}

const UL = /^\s*[-*+]\s+(.*)$/;
const OL = /^\s*\d+[.)]\s+(.*)$/;
const QUOTE = /^\s*>\s?(.*)$/;

export function markdownToRich(md: string): RichDoc {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks: RichBlock[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "p", inlines: wire(inlineRuns(para.join("\n"))) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim().startsWith("```")) {
      flush();
      const code: string[] = [];
      for (i++; i < lines.length && !lines[i].trim().startsWith("```"); i++) code.push(lines[i]);
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    if (!line.trim()) {
      flush();
      continue;
    }
    const kind = QUOTE.test(line) ? "quote" : UL.test(line) && !/^\s*\*\*/.test(line) ? "ul" : OL.test(line) ? "ol" : null;
    if (!kind) {
      para.push(line);
      continue;
    }
    flush();
    if (kind === "quote") {
      const q: string[] = [];
      for (; i < lines.length && QUOTE.test(lines[i]); i++) q.push(QUOTE.exec(lines[i])![1]);
      i--;
      blocks.push({ type: "quote", inlines: wire(inlineRuns(q.join("\n"))) });
    } else {
      const re = kind === "ul" ? UL : OL;
      const items: RichRun[][] = [];
      for (; i < lines.length && re.test(lines[i]) && !(kind === "ul" && /^\s*\*\*/.test(lines[i])); i++) items.push(wire(inlineRuns(re.exec(lines[i])![1])));
      i--;
      blocks.push({ type: kind, items });
    }
  }
  flush();
  return { blocks: blocks.length ? blocks : [{ type: "p", inlines: [] }], ...DOC };
}

const plainRun = (r: RichRun) => !r.bold && !r.italic && !r.underline && !r.strike && !r.code && !r.link;

/** what goes to the server for what ChatForm's composer wrote: plain text when there's no formatting, else Electron's rich JSON */
export function markdownToBody(md: string): string {
  const doc = markdownToRich(md);
  const [only, ...more] = doc.blocks;
  if (only && !more.length && only.type === "p" && only.inlines.every(plainRun)) return only.inlines.map((r) => r.text).join("").trim();
  return `${RICH_PREFIX}${JSON.stringify(doc)}`;
}

/** the body's length as the server counts it (characters, not UTF-16 units) */
export const bodyLength = (body: string) => Array.from(body).length;
