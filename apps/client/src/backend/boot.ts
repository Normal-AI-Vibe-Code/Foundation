/**
 * Installed first thing (main.tsx), before any module can reach a server at load: the seam's guard
 * (guard.ts) over fetch, WebSocket, EventSource and XHR.
 */
import { installGuard, legacyServerOrigins } from "./guard";

if (typeof window !== "undefined") {
  const stored = (key: string) => {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  };
  let origins: string[] = [];
  try {
    origins = legacyServerOrigins(import.meta.env as unknown as Record<string, string | undefined>, stored);
  } catch {
    origins = legacyServerOrigins({}, () => null);
  }
  installGuard(origins);
}
