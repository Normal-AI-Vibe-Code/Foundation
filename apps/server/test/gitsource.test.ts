/**
 * Where an app's code lives (gitsource.ts, the neuron view): a card's `repo` names GitHub, a Gitea server this
 * Foundation was told about, or a project This computer's grid watches. Any other host is refused before a
 * request; a folder is read from that grid's map, never the disk; a stand-in transport records what is asked.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.FOUNDATION_DATA_DIR = mkdtempSync(join(tmpdir(), "foundation-gitsource-"));
process.env.GITHUB_TOKEN = "";
process.env.FOUNDATION_GITHUB_OWNERS = "";
process.env.FOUNDATION_GITEA_HOSTS = "git.form.test, https://gitea.example.com/";
process.env.GITEA_TOKEN = "";

const src = await import("../src/gitsource.ts");
const gh = await import("../src/github.ts");
const { closeBoards } = await import("../src/boards.ts");
after(() => closeBoards());

const asked: string[] = [];
src.giteaTransport.get = async <T>(url: string): Promise<T> => {
  asked.push(url);
  if (url.includes("/commits")) return [{ sha: "0123456789abcdef", html_url: "https://git.form.test/c/1", commit: { message: "fix the feed\nlong", author: { name: "Kai", date: "2026-12-01T10:00:00Z" } } }] as T;
  return { full_name: "form/partform", html_url: "https://git.form.test/form/partform", default_branch: "main" } as T;
};
gh.githubTransport.get = async <T>(path: string): Promise<T> => {
  asked.push(`gh:${path}`);
  if (path.includes("/commits")) return [{ sha: "abcdef0123", html_url: "https://github.com/x", commit: { message: "first\nmore", author: { name: "Ada", date: "2026-11-18" } } }] as T;
  return { full_name: "form/bomform", html_url: "https://github.com/form/bomform", description: null, homepage: null, default_branch: "trunk", pushed_at: "", language: null, private: true } as T;
};

test("what a card's repo names: GitHub, an allowed Gitea, a folder; anything else is a sentence", () => {
  assert.deepEqual(src.placeOf("form/bomform"), { kind: "github", repo: "form/bomform" });
  assert.deepEqual(src.placeOf("https://github.com/form/bomform.git"), { kind: "github", repo: "form/bomform" });
  assert.deepEqual(src.placeOf("https://git.form.test/form/partform.git"), { kind: "gitea", origin: "https://git.form.test", owner: "form", name: "partform" });
  assert.deepEqual(src.placeOf("git@gitea.example.com:form/x.git"), { kind: "gitea", origin: "https://gitea.example.com", owner: "form", name: "x" });
  assert.deepEqual(src.placeOf(String.raw`C:\Dev\PartForm\ `.trim()), { kind: "local", key: "c:/Dev/PartForm" });
  for (const bad of ["", "https://169.254.169.254/latest/x", "http://localhost:3000/a/b", "https://evil.test/a/b", "ftp://git.form.test/a/b", "https://git.form.test/only", "https://git.form.test/../b"])
    assert.throws(() => src.placeOf(bad), src.SourceRefused, bad);
});

test("Gitea and GitHub are read through their transports; a host not on the list is never asked", async () => {
  asked.length = 0;
  const g = await src.readSource("https://git.form.test/form/partform", null, 5);
  assert.equal(g.kind, "gitea");
  assert.equal(g.branch, "main");
  assert.deepEqual(g.commits[0], { sha: "0123456", message: "fix the feed", author: "Kai", at: Date.parse("2026-12-01T10:00:00Z"), url: "https://git.form.test/c/1" });
  assert.ok(asked.every((u) => u.startsWith("https://git.form.test/api/v1/repos/form/partform")), asked.join(" "));
  const h = await src.readSource("form/bomform", null);
  assert.equal(h.kind, "github");
  assert.equal(h.branch, "trunk");
  assert.equal(h.commits[0].message, "first");
  asked.length = 0;
  await assert.rejects(src.readSource("https://intranet.test/a/b", null), src.SourceRefused);
  assert.deepEqual(asked, [], "nothing asked of a host that isn't on the list");
});

test("a folder is This computer's grid's word, only for someone who may see it", async () => {
  const projects = [{ key: "c:/Dev/PartForm", name: "PartForm", path: "C:/Dev/PartForm", sessions: [], at: 0, git: { branch: "feat/x", ahead: 2, behind: 0, dirty: 3, files: [], commits: [{ sha: "feedbeef99", subject: "wire the BOM", at: 5 }] } }];
  const l = await src.readSource("C:/Dev/PartForm", () => projects);
  assert.deepEqual(l, { kind: "local", name: "PartForm", url: "C:/Dev/PartForm", branch: "feat/x", ahead: 2, dirty: 3, commits: [{ sha: "feedbee", message: "wire the BOM", at: 5 }] });
  await assert.rejects(src.readSource("C:/Dev/PartForm", null), /can't open/);
  await assert.rejects(src.readSource("C:/Dev/Elsewhere", () => projects), /isn't one of the projects/);
});
