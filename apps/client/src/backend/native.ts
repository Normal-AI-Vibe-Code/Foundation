/**
 * The page's door to the Rust side (src-tauri/src/flowform/commands.rs). Only in the desktop app;
 * `@tauri-apps/api` is loaded on first use, so the page's other code never imports Tauri at load.
 * The e2e harness stands in for the desktop app by defining the same `__TAURI_INTERNALS__`.
 */
import { asShellError, BackendError } from "./errors";

export const inDesktopApp = () => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export type Invoke = <T>(cmd: string, args?: Record<string, unknown>) => Promise<T>;

let override: Invoke | null = null;
/** tests: answer commands without Tauri */
export function setInvoke(fn: Invoke | null) {
  override = fn;
}

/** run a command; a refusal comes back as a BackendError carrying the ShellError */
export async function call<T>(server: string, cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  if (!override && !inDesktopApp()) throw new BackendError({ kind: "noDesktop" }, server);
  try {
    if (override) return await override<T>(cmd, args);
    const { invoke } = await import("@tauri-apps/api/core");
    return await invoke<T>(cmd, args);
  } catch (e) {
    throw new BackendError(asShellError(e), server);
  }
}

export type ChannelOpener = (cmd: string, args: Record<string, unknown>, onMessage: (message: unknown) => void) => Promise<void>;
let channelOverride: ChannelOpener | null = null;
/** tests: open channels without Tauri */
export function setChannelOpener(fn: ChannelOpener | null) {
  channelOverride = fn;
}

/**
 * Run a command that streams to the page on a Tauri `Channel` (passed as `channel`): each message the Rust side
 * sends reaches `onMessage`, in order. Resolves once the command has answered.
 */
export async function openChannel(server: string, cmd: string, args: Record<string, unknown>, onMessage: (message: unknown) => void): Promise<void> {
  if (channelOverride) {
    try {
      return await channelOverride(cmd, args, onMessage);
    } catch (e) {
      throw new BackendError(asShellError(e), server);
    }
  }
  if (!override && !inDesktopApp()) throw new BackendError({ kind: "noDesktop" }, server);
  const { Channel } = await import("@tauri-apps/api/core");
  const channel = new Channel<unknown>();
  channel.onmessage = onMessage;
  await call<void>(server, cmd, { ...args, channel });
}
