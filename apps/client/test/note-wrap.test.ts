import { test } from "node:test";
import assert from "node:assert/strict";
import { toggleWrap } from "../src/components/noteEditor.ts";

/** apply a toggle and draw the selection as [..] */
function run(doc: string, from: number, to: number, mark: "**" | "*"): string {
  const w = toggleWrap(doc, from, to, mark);
  let out = doc;
  for (const c of [...w.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  const [a, b] = [Math.min(w.anchor, w.head), Math.max(w.anchor, w.head)];
  return `${out.slice(0, a)}[${out.slice(a, b)}]${out.slice(b)}`;
}
const at = (doc: string, word: string) => [doc.indexOf(word), doc.indexOf(word) + word.length] as const;

test("⌘B in the markdown wraps the words picked, and takes it off again", () => {
  const d = "one two three";
  assert.equal(run(d, ...at(d, "two"), "**"), "one **[two]** three");
  const b = "one **two** three";
  assert.equal(run(b, ...at(b, "two"), "**"), "one [two] three");
  // picked with its stars
  assert.equal(run(b, ...at(b, "**two**"), "**"), "one [two] three");
});

test("a bare caret gets an empty pair, and a second press takes it away", () => {
  assert.equal(run("ab", 1, 1, "**"), "a**[]**b");
  assert.equal(run("a****b", 3, 3, "**"), "a[]b");
});

test("⌘I reads star runs: bold isn't italic, and bold italic loses only what was asked", () => {
  const b = "a **x** b";
  assert.equal(run(b, ...at(b, "x"), "*"), "a ***[x]*** b");
  const bi = "a ***x*** b";
  assert.equal(run(bi, ...at(bi, "x"), "*"), "a **[x]** b");
  assert.equal(run(bi, ...at(bi, "x"), "**"), "a *[x]* b");
  const i = "a *x* b";
  assert.equal(run(i, ...at(i, "x"), "*"), "a [x] b");
  assert.equal(run(i, ...at(i, "x"), "**"), "a ***[x]*** b");
});

test("a selection that's only stars is wrapped, not emptied", () => {
  assert.equal(run("a ** b", 2, 4, "**"), "a **[**]** b");
});
