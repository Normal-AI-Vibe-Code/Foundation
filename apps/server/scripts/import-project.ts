/**
 * Import a CAD project package (projectpack.ts, docs/project-packages.md) into this computer's Foundation data:
 *
 *   npm run import:project -w @foundation/server -- <folder | package.zip>
 *   npm run import:project -w @foundation/server -- --vision                 (lists Vision's Model Library)
 *   npm run import:project -w @foundation/server -- --vision <design id> … [--name "Fans"]
 *
 * Run it while the server is stopped, or against another FOUNDATION_DATA_DIR: it writes the board's document
 * directly. The grid's activity names "Project import (CLI)".
 */

import { readFileSync, statSync } from "node:fs";

const args = process.argv.slice(2);
const { importProject, packageFromDir, packageFromZip } = await import("../src/projectpack.ts");
const { closeBoards } = await import("../src/boards.ts");
const who = { userId: null, name: "Project import (CLI)" };

const nameAt = args.indexOf("--name");
const name = nameAt >= 0 ? args[nameAt + 1] : undefined;
const rest = nameAt >= 0 ? args.filter((_, i) => i !== nameAt && i !== nameAt + 1) : args;

if (rest[0] === "--vision") {
  const { readLibrary, packageFromLibrary } = await import("../src/visionlib.ts");
  const ids = rest.slice(1);
  if (!ids.length) {
    const lib = readLibrary();
    console.log(lib.note ?? `Vision's Model Library: ${lib.dir}`);
    for (const d of lib.designs) console.log(`${d.id}  ${d.title}  (${d.revisions.map((r) => `r${r.n}${r.ext}`).join(", ")})`);
    process.exit(0);
  }
  const report = await importProject(packageFromLibrary(ids, { name }), who);
  console.log(JSON.stringify(report, null, 2));
} else if (rest[0]) {
  const path = rest[0];
  const pkg = statSync(path).isDirectory() ? await packageFromDir(path) : packageFromZip(readFileSync(path), path);
  const report = await importProject(pkg, who);
  console.log(JSON.stringify(report, null, 2));
} else {
  console.error("usage: import-project <folder | package.zip> | --vision [design id …] [--name <grid name>]");
  process.exit(2);
}
closeBoards();
