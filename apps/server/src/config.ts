/**
 * Server configuration from the environment (and an optional `.env` beside
 * the repo root). Every integration is off until its key is present — the
 * server always starts, offline. Dev login is off unless FOUNDATION_DEV_LOGIN=1.
 */

import { existsSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

// The repo's root when run from source. The desktop app runs a bundled copy from its install folder
// (scripts/desktop-server.mjs) and names its own folder instead (FOUNDATION_ROOT: the app's data
// directory), so `.env` and `data/` are looked for there, never beside the program.
const root = process.env.FOUNDATION_ROOT ? resolve(process.env.FOUNDATION_ROOT) : resolve(import.meta.dirname, "../../..");

for (const file of [resolve(root, ".env"), resolve(root, "apps/server/.env")]) {
  if (!existsSync(file)) continue;
  for (const line of readFileSync(file, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
  }
}

const env = (k: string, d = "") => process.env[k] ?? d;

const port = Number(env("FOUNDATION_PORT", "4410"));

export const config = {
  root,
  port,
  host: env("FOUNDATION_HOST", "127.0.0.1"),
  publicUrl: env("FOUNDATION_PUBLIC_URL", `http://localhost:${port}`),
  /**
   * a built web client (apps/client/dist) this server serves itself, at its own address: how a hosted
   * server is one program behind one HTTPS name (clientfiles.ts; docs/hosting.md). Unset: the client is
   * served elsewhere (Vite in dev, the desktop app's own window)
   */
  clientDir: env("FOUNDATION_CLIENT_DIR") ? resolve(root, env("FOUNDATION_CLIENT_DIR")) : "",
  // where the client's pages are: the server's own address when it serves them, else the dev client
  clientUrl: env("FOUNDATION_CLIENT_URL", env("FOUNDATION_CLIENT_DIR") ? env("FOUNDATION_PUBLIC_URL", `http://localhost:${port}`) : "http://localhost:1430"),
  /** the oldest client this server still works with (x.y.z; unset: any). Older ones get no board socket and are told to update (clientversion.ts) */
  minClient: env("FOUNDATION_MIN_CLIENT").trim(),
  /** more page origins that may call this server with credentials (comma-separated, exact), beyond the client and the desktop app's window (origins.ts) */
  corsOrigins: env("FOUNDATION_CORS_ORIGINS")
    .split(",")
    .map((s) => s.trim().replace(/\/$/, ""))
    .filter(Boolean),
  /**
   * more names this server answers to (comma-separated Host values, exact: "foundation.example.com" or
   * "192.168.1.20:4410"), beyond localhost/127.0.0.1/[::1] on its own or the client's port and the hosts of
   * FOUNDATION_PUBLIC_URL and FOUNDATION_CLIENT_URL. Anything else is refused (DNS rebinding; origins.ts)
   */
  hosts: env("FOUNDATION_HOSTS")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  dataDir: resolve(root, env("FOUNDATION_DATA_DIR", "data")),
  /** where third-party programs Foundation starts get folders of their own (childenv.ts workFolder): beside the data folder, never in it (ADR-001 G13) */
  workDir: "",
  /** comma-separated emails or @domain entries allowed to sign in */
  allowlist: env("FOUNDATION_ALLOWLIST", "@formindustries.com,@normal.dev,josh.leong@gmail.com")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  adminEmails: env("FOUNDATION_ADMIN_EMAILS", "josh.leong@gmail.com")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  /** super admins: they set the company's goals and assign todos (today.ts); more can be added on Today by one of them */
  superAdminEmails: env("FOUNDATION_SUPER_ADMIN_EMAILS", "josh@formindustries.co")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),
  /**
   * dev login (pick a name, no password): off unless FOUNDATION_DEV_LOGIN=1. Even on, it answers only
   * a loopback request, for an email on a non-empty allowlist, while Foundation's T3 isn't running
   * (auth.ts devSignInRefusal; ADR-001 G0)
   */
  devLogin: env("FOUNDATION_DEV_LOGIN", "0") === "1",
  /** flowform-server: Foundation signs in with flowform's Google login (same server, same client) */
  flowformUrl: env("FLOWFORM_URL", "https://server.formresearch.ai"),
  /** the Flowform client version Foundation's file downloads declare: Flowform's file routes refuse older clients (426, "1.9.0 or newer", 2026-11-11) */
  flowformClientVersion: env("FLOWFORM_CLIENT_VERSION", "1.9.0"),
  /** admit flowform "viewer" accounts too (default: users and admins only) */
  flowformAdmitViewers: env("FLOWFORM_ADMIT_VIEWERS", "0") === "1",
  google: {
    clientId: env("GOOGLE_CLIENT_ID"),
    clientSecret: env("GOOGLE_CLIENT_SECRET"),
  },
  anthropic: {
    apiKey: env("ANTHROPIC_API_KEY"),
    model: env("FOUNDATION_AGENT_MODEL", "claude-opus-5-5"),
  },
  /** run agent turns through Claude Code on this machine (subscription) */
  claudeCli: env("FOUNDATION_CLAUDE_CLI", "claude"),
  slack: { token: env("SLACK_USER_TOKEN") || env("SLACK_BOT_TOKEN") },
  github: {
    token: env("GITHUB_TOKEN"),
    org: env("FOUNDATION_GITHUB_ORG", ""),
    /** the only GitHub owners (users or orgs) the repo tools read, comma-separated; unset: any (github.ts checkRepo) */
    owners: env("FOUNDATION_GITHUB_OWNERS")
      .split(",")
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
  },
  /**
   * Gitea servers whose repositories an app card may name (the neuron view's source, gitsource.ts): hosts or
   * origins, comma-separated. Unset: none, so a card's address never makes the server fetch an arbitrary host.
   */
  gitea: {
    hosts: env("FOUNDATION_GITEA_HOSTS")
      .split(",")
      .map((s) => s.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/+$/, ""))
      .filter(Boolean),
    token: env("GITEA_TOKEN"),
  },
  /** live company apps (connectors) */
  connectors: {
    factoryform: env("FACTORYFORM_URL", "http://127.0.0.1:3001"),
    dataroom: env("DATAROOM_URL", "https://airformdata.com"),
    vision: env("VISION_URL", "http://localhost:1420"),
  },
  /**
   * the one chat server a Google sign-in here also signs the person in to (chatsession.ts): the server asks
   * it, with Google's own proof, for a ChatForm session the signed-in app then collects. Only ever this
   * address, never one a browser, a link or a request names. https (or this computer, for tests). Empty: off.
   * Unset, a server the desktop app started (FOUNDATION_EXIT_WITH_PARENT, as origins.ts startedForDesktop
   * reads it) uses the team's, which is the chat server that app's ChatForm is built for.
   */
  chatServer: env("FOUNDATION_CHAT_SERVER", process.env.FOUNDATION_EXIT_WITH_PARENT === "1" ? "https://foundation-chatserver.vercel.app" : "").trim(),
  /** bearer token other services/agents use for /mcp and /api when not signed in */
  serviceToken: env("FOUNDATION_SERVICE_TOKEN"),
};

config.workDir = resolve(root, env("FOUNDATION_WORK_DIR", join(dirname(config.dataDir), "work")));

export type Config = typeof config;
