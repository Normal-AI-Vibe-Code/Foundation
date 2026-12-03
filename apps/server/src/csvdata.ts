/**
 * A CSV (or TSV) as a table of strings (2026-12-02, Josh: "PartForm is producing a CSV that the Agent said it wasn't
 * able to output into a table … allow the harness to connect to that csv and output to a table and show the data
 * connection"). RFC 4180 as apps write it: quoted fields with "" for a quote and line breaks inside, CRLF or LF, a
 * byte-order mark, and the delimiter the header row uses (comma, semicolon or tab). The first row is the header.
 * Used for a CSV file card's outlet and for a CSV a page card's page links to or exports (outlets.ts).
 */

export interface CsvTable {
  columns: string[];
  rows: string[][];
  /** rows past `maxRows` that were left out */
  cut: number;
}

export const isCsvName = (name: string | null | undefined, mime?: string | null) => /\.(csv|tsv)$/i.test(name ?? "") || /^(text\/(csv|tab-separated-values)|application\/(csv|vnd\.ms-excel))$/i.test(mime ?? "");

/** the delimiter the first line uses most, outside quotes */
function delimiterOf(text: string, named?: string): string {
  if (named && /\.tsv$/i.test(named)) return "\t";
  const count = { ",": 0, ";": 0, "\t": 0 } as Record<string, number>;
  let quoted = false;
  for (let i = 0; i < text.length && i < 4000; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (!quoted && (c === "\n" || c === "\r")) break;
    else if (!quoted && c in count) count[c]++;
  }
  const [best, n] = Object.entries(count).sort((a, b) => b[1] - a[1])[0];
  return n > 0 ? best : ",";
}

/** every record of a CSV text, each a list of fields */
export function parseCsv(text: string, opts: { name?: string; maxRows?: number } = {}): CsvTable {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const d = delimiterOf(src, opts.name);
  const max = opts.maxRows ?? 5000;
  const records: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let cut = 0;
  const endRow = () => {
    row.push(field);
    field = "";
    // a blank line is not a record
    if (!(row.length === 1 && row[0] === "")) {
      if (records.length <= max) records.push(row);
      else cut++;
    }
    row = [];
  };
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === "") quoted = true;
    else if (c === d) {
      row.push(field);
      field = "";
    } else if (c === "\r") {
      if (src[i + 1] === "\n") i++;
      endRow();
    } else if (c === "\n") endRow();
    else field += c;
  }
  if (field !== "" || row.length) endRow();
  const [head = [], ...rows] = records;
  const width = Math.max(head.length, ...rows.map((r) => r.length), 0);
  const columns = Array.from({ length: width }, (_, i) => (head[i] ?? "").trim() || `col${i + 1}`);
  return { columns, rows: rows.map((r) => columns.map((_, i) => (r[i] ?? "").trim())), cut };
}
