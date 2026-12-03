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
