/**
 * A side-menu row's name, being changed in place (2026-12-04, Josh: "double click on the left panel to also
 * rename the Grid, document or sheet"). The top bar's tab does the same (TopBar.tsx); this is the row's.
 * Enter or leaving the field keeps the name, Escape drops it. `onDone(null)` means nothing changed.
 */

import { useRef } from "react";

export function PaneRename({ name, glyph, onDone }: { name: string; glyph: React.ReactNode; onDone(next: string | null): void }) {
  const dropped = useRef(false);
  return (
    <span className="pane-row space-open is-renaming">
      <span className="pane-glyph" aria-hidden>
        {glyph}
      </span>
      <input
        className="pane-rename"
        aria-label={`Rename ${name}`}
        defaultValue={name}
        autoFocus
        spellCheck={false}
        onFocus={(e) => e.target.select()}
        onBlur={(e) => {
          const next = e.target.value.trim();
          onDone(!dropped.current && next && next !== name ? next : null);
        }}
        onKeyDown={(e) => {
          // the grid's own keys (and the shell's) stay out of a name being typed
          e.stopPropagation();
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
          else if (e.key === "Escape") {
            dropped.current = true;
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
    </span>
  );
}
