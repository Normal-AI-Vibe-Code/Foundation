/**
 * Where an app's code lives, for the neuron view (2026-12-02, Josh: "Neuron View also should attempt to keep the
 * Github, GitTea, or Local Git Tree of the app that is in it").
 *
 * An app card names its repository in `repo`: "owner/name" or a github.com address (GitHub, github.ts), an address
 * on a Gitea server this server was told about (FOUNDATION_GITEA_HOSTS, never any other host: a card's words don't
 * make the server fetch where they like), or a folder on this computer (one of the projects the This computer grid
 * watches, localdev.ts: read from that grid's own map, never from the disk on a card's say-so).
 *
 * Read-only: nothing here writes a board or a repository.
 */

import { boardMaps, localKey, LOCAL_GRID_ID, type LocalProject } from "@foundation/protocol";
import { config } from "./config.ts";
import { guardEgress } from "./egressguard.ts";
import { checkRepo, repoCommits, repoInfo } from "./github.ts";

export interface SourceCommit {
  sha: string;
  message: string;
  author?: string;
  /** ms */
  at: number;
  url?: string;
}
export interface AppSource {
  kind: "github" | "gitea" | "local";
  /** what to call it: owner/name, or the folder's name */
  name: string;
  /** where a person opens it (a web address, or the folder) */
  url: string;
  branch?: string;
  /** local: commits not pushed, and files changed and not committed */
  ahead?: number;
  dirty?: number;
  commits: SourceCommit[];
}

export class SourceRefused extends Error {}

export type SourcePlace = { kind: "github"; repo: string } | { kind: "gitea"; origin: string; owner: string; name: string } | { kind: "local"; key: string };

const NAME = /^[\w.-]{1,100}$/;

/** what a card's `repo` names, or a sentence saying why it names nothing this server reads */
export function placeOf(input: string, giteaHosts = config.gitea.hosts): SourcePlace {
  const s = input.trim();
  if (!s) throw new SourceRefused("This app doesn't name its repository.");
  // a folder: C:\…, C:/…, /…, ~/…
  if (/^[A-Za-z]:[\\/]/.test(s) || s.startsWith("/") || s.startsWith("~/")) return { kind: "local", key: localKey(s) };
  if (/github\.com[/:]/.test(s) || /^[\w.-]+\/[\w.-]+$/.test(s)) {
    try {
      return { kind: "github", repo: checkRepo(s) };
    } catch (e) {
      throw new SourceRefused((e as Error).message);
    }
  }
  let u: URL;
  try {
    u = new URL(s.replace(/^git@([^:]+):/, "https://$1/"));
  } catch {
    throw new SourceRefused(`“${s.slice(0, 120)}” isn't a repository Foundation can read: owner/name on GitHub, a Gitea address, or a folder on this computer.`);
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") throw new SourceRefused("A repository's address starts with https://.");
  const host = u.host.toLowerCase();
  if (!giteaHosts.includes(host) && !giteaHosts.includes(u.hostname.toLowerCase()))
    throw new SourceRefused(`${host} isn't a Gitea server this Foundation reads. An admin names them in FOUNDATION_GITEA_HOSTS.`);
  const [owner, raw] = u.pathname.split("/").filter(Boolean);
  const name = raw?.replace(/\.git$/, "");
  if (!owner || !name || !NAME.test(owner) || !NAME.test(name) || owner.includes("..") || name.includes(".."))
    throw new SourceRefused(`“${s.slice(0, 120)}” doesn't name a repository on ${host}: write its address, https://${host}/owner/name.`);
  return { kind: "gitea", origin: `${u.protocol}//${u.host}`, owner, name };
}

/** the Gitea API's word, through the egress gate (an agent reaches it only where a person allowed it) */
export const giteaTransport: { get: <T>(url: string) => Promise<T> } = {
  get: async <T>(url: string) => {
    guardEgress("Gitea");
    const res = await fetch(url, { headers: { accept: "application/json", ...(config.gitea.token ? { authorization: `token ${config.gitea.token}` } : {}) }, redirect: "error", signal: AbortSignal.timeout(12_000) });
    if (!res.ok) throw new SourceRefused(`Gitea answered ${res.status}${res.status === 404 ? ": no such repository, or it's private to this server's key" : ""}.`);
    return (await res.json()) as T;
  },
};

async function gitea(p: Extract<SourcePlace, { kind: "gitea" }>, n: number): Promise<AppSource> {
  const base = `${p.origin}/api/v1/repos/${encodeURIComponent(p.owner)}/${encodeURIComponent(p.name)}`;
  const [info, commits] = await Promise.all([
    giteaTransport.get<{ full_name: string; html_url: string; default_branch: string }>(base),
    giteaTransport.get<Array<{ sha: string; html_url?: string; commit: { message: string; author?: { name?: string; date?: string } } }>>(`${base}/commits?limit=${n}&stat=false&verification=false&files=false`).catch(() => []),
  ]);
  return {
    kind: "gitea",
    name: info.full_name,
    url: info.html_url,
    branch: info.default_branch,
    commits: commits.map((c) => ({ sha: c.sha.slice(0, 7), message: c.commit.message.split("\n")[0], author: c.commit.author?.name, at: Date.parse(c.commit.author?.date ?? "") || 0, url: c.html_url })),
  };
}

/** a folder on this computer, as the This computer grid last saw it (its map; never the disk) */
export function localSource(key: string, local: Iterable<LocalProject>): AppSource {
  for (const p of local)
    if (p.key === key) {
      if (!p.git) throw new SourceRefused(`${p.name} isn't a git checkout, or git couldn't read it.`);
      return { kind: "local", name: p.name, url: p.path, branch: p.git.branch, ahead: p.git.ahead, dirty: p.git.dirty, commits: p.git.commits.map((c) => ({ sha: c.sha.slice(0, 7), message: c.subject, at: c.at })) };
    }
  throw new SourceRefused("That folder isn't one of the projects This computer's grid watches. Connect This computer, and build there with Claude Code, to see it.");
}

/** read where an app's code lives; `local` is the This computer grid's projects when the reader may see that grid */
export async function readSource(input: string, local: (() => Iterable<LocalProject>) | null, n = 8): Promise<AppSource> {
  const p = placeOf(input);
  if (p.kind === "local") {
    if (!local) throw new SourceRefused("A folder on this computer is read from This computer's grid, which you can't open.");
    return localSource(p.key, local());
  }
  if (p.kind === "gitea") return gitea(p, n);
  const [info, commits] = await Promise.all([repoInfo(p.repo), repoCommits(p.repo, n).catch(() => [])]);
  return { kind: "github", name: info.fullName, url: info.url, branch: info.defaultBranch, commits: commits.map((c) => ({ sha: c.sha, message: c.message, author: c.author, at: Date.parse(c.date) || 0, url: c.url })) };
}

/** the This computer grid's projects, from its document */
export const localProjects = (doc: Parameters<typeof boardMaps>[0]): LocalProject[] => [...boardMaps(doc).local.values()];
export { LOCAL_GRID_ID };
