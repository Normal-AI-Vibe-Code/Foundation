/**
 * What the backend seam (src/backend) answers when it can't answer with data.
 *
 * `ApiError` is the error every caller of `lib/api.ts` already knows (it moved here so the seam
 * can make them); `status` keeps its meaning (0: unreachable, 401: signed out, 426: too old, 503:
 * maintenance). Two kinds are new:
 *  - `NotImplementedError` (501): the surface has no flowform-server backend yet. Its message is
 *    "To be implemented", so a caller that shows `e.message` in a toast says exactly that.
 *  - `BackendError`: a refusal from the Rust side (`ShellError` in src-tauri/src/flowform/service.rs),
 *    kept whole in `shell` so the shell can turn it into a state (update required, maintenance,
 *    signed out).
 */

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

/** the words a grayed-out surface and its toasts use */
export const TO_BE_IMPLEMENTED = "To be implemented";

export class NotImplementedError extends ApiError {
  readonly notImplemented = true;
  constructor(
    /** what was asked for: a path (`/api/search`) or a surface name */
    public what: string,
  ) {
    super(501, TO_BE_IMPLEMENTED);
  }
}

export function isNotImplemented(e: unknown): e is NotImplementedError {
  return e instanceof NotImplementedError || (!!e && typeof e === "object" && (e as { notImplemented?: unknown }).notImplemented === true);
}

/** the Rust side's refusal (`ShellError`, serialized `{ kind, ... }`), plus the page's own `noDesktop` */
export type ShellError =
  | { kind: "updateRequired"; min?: string | null }
  | { kind: "maintenance" }
  | { kind: "signedOut" }
  | { kind: "unreachable"; message: string }
  | { kind: "refused"; status: number }
  | { kind: "invalid"; message: string }
  | { kind: "signInFailed"; message: string }
  | { kind: "keychain"; message: string }
  /** not in the desktop app: the page has no Rust side to reach flowform-server through */
  | { kind: "noDesktop" };

const STATUS: Record<ShellError["kind"], number> = {
  updateRequired: 426,
  maintenance: 503,
  signedOut: 401,
  unreachable: 0,
  refused: 0,
  invalid: 400,
  signInFailed: 400,
  keychain: 500,
  noDesktop: 0,
};

export function shellMessage(e: ShellError, server: string): string {
  const where = server.replace(/^https?:\/\//, "");
  switch (e.kind) {
    case "updateRequired":
      return `This copy of Foundation is older than ${where} accepts${e.min ? ` (it needs ${e.min} or newer)` : ""}. Update to continue.`;
    case "maintenance":
      return `${where} is down for maintenance. Foundation reconnects when it's back.`;
    case "signedOut":
      return "You're signed out.";
    case "unreachable":
      return `Can't reach ${where}. Check the connection, or pick another server.`;
    case "refused":
      return `${where} refused (${e.status}).`;
    case "invalid":
    case "signInFailed":
    case "keychain":
      return e.message;
    case "noDesktop":
      return "Foundation talks to flowform-server from the desktop app. Open it there.";
  }
}

export class BackendError extends ApiError {
  constructor(
    public shell: ShellError,
    server: string,
  ) {
    super(shell.kind === "refused" ? shell.status : STATUS[shell.kind], shellMessage(shell, server));
  }
}

/** whatever the Rust side rejected with, as a ShellError */
export function asShellError(e: unknown): ShellError {
  if (e && typeof e === "object" && typeof (e as { kind?: unknown }).kind === "string" && (e as { kind: string }).kind in STATUS) return e as ShellError;
  return { kind: "invalid", message: e instanceof Error ? e.message : String(e) };
}
