# CAD projects as grids: `foundation.project/1`

Josh, 2026-12-02: take CAD files from Vision and show them in Foundation, STLs and SolidCraft files, and a whole project like the speed drone with its CFD, FEA and parts list, as a new grid; package ModelForm's projects so Foundation can open them and show their files.

A **project package** is a folder, or a zip of one, with `project.json` at its top (or inside one folder at the zip's top), beside the files it names. Importing it makes a grid in the **Vision** folder of the grid list:

| Section | What's in it |
|---|---|
| **Overview** | A note: the name, the summary, where it came from, when it was exported and imported, what's in it, and any file that wasn't in the package. Beside it, the first part as a large 3D card (the whole assembly, when the package puts it first) |
| **Model** | A 3D card for each part (STL, STEP/IGES, OBJ, GLB, 3MF), by assembly, three to a row, named with how many (`Prop ×4`). Drag a card to turn it |
| **Parts list** | A table: the package's `bom`, or one made from the parts (part, qty, assembly, material, revision, file) |
| **CFD · …, FEA · …, …** | One section for each analysis: a note (solver and summary), a **Results** table (its metrics), its tables, its pictures as image cards, and its result files (CSV, VTK …) as file cards |
| **Files** | Everything else: SolidCraft documents, DXFs, older revisions, PDFs |

Every file is kept in the grid's archive (content-addressed, archived, never deleted). The code is `apps/server/src/projectpack.ts` (the format and the import) and `apps/server/src/visionlib.ts` (Vision's Model Library). The tests are `apps/server/test/projectpack.test.ts`.

## The manifest

```jsonc
{
  "format": "foundation.project/1",
  "id": "vision:modelform:drone:speed-5",      // stable: importing the same id again updates the same grid
  "name": "Speed drones · Racer · 5-inch · six cells",
  "summary": "markdown",
  "source": { "app": "Vision", "kind": "ModelForm · Speed drones", "ref": "speed-5", "version": "…" },
  "exportedAt": "2026-12-03T09:57:21Z",
  "units": "mm",
  "parts": [
    { "id": "assembly", "name": "Racer (assembled)", "file": "parts/speed-5-assembly.stl", "sha256": "…", "assembly": "Assembly", "qty": 1 },
    { "id": "propulsion:prop:Prop blades", "name": "Prop blades", "file": "parts/speed-5-prop-blades.stl", "assembly": "Propulsion", "qty": 4, "material": "nylon", "revision": "r3", "note": "…" }
  ],
  "bom": { "name": "Parts list", "columns": ["Part", "Qty", "…"], "rows": [["Frame", 1, "…"]] },
  "analyses": [
    {
      "id": "cfd", "kind": "cfd",                 // cfd | fea | thermal | other
      "name": "Air past it at 21.9 m/s", "solver": "…", "summary": "markdown",
      "metrics": [{ "name": "Force along the flight (x)", "value": -4.26, "unit": "N" }],
      "tables": [{ "name": "…", "columns": ["…"], "rows": [["…"]] }],
      "images": ["cfd/pressure-side.png"],
      "files": ["cfd/mid-plane-side.csv"]
    }
  ],
  "files": [{ "path": "drone.solidcraft", "name": "Speed drone.solidcraft", "about": "…" }]
}
```

A full example from the exporter: `docs/evidence/2026-12-03_cad-projects/speed-5.project.json`.

## Importing it

- **A zip, by a person:** `POST /api/projects/import` with the zip as the body. It needs a person's own session (an agent is refused, `requirePerson`). Re-importing into a grid that exists needs that grid's write access.
- **Vision's Model Library on this computer:** `GET /api/vision/modelform` lists its designs; `POST /api/vision/modelform/import { designs: [id…], name? }` makes one grid of them. One design keeps its id (`vision:modelform:<design>`), so importing it again updates the same grid. Both answer only at the server's own computer (`network.ts LOCAL_ONLY`), because they read this computer's disk.
- **The CLI** (with the server stopped, or into another data folder; give `FOUNDATION_DATA_DIR` as an **absolute** path, since a relative one is taken from the repository's root):
  ```
  npm run import:project -w @foundation/server -- <folder | package.zip>
  npm run import:project -w @foundation/server -- --vision                       # list the Model Library
  npm run import:project -w @foundation/server -- --vision <design id> … --name "Fans"
  ```

## Importing again

The same `id` lands on the same grid (`pj-<slug>-<hash>`):

- A part whose bytes changed gets its new model. The old file stays in the archive.
- A part new to the package gets a card in the next free place. A part gone from it keeps its card and is counted (`goneUpstream`).
- A card a person moved stays where they put it. A note or table a person edited is left as they left it (`leftAlone`): the importer keeps a digest of what it last wrote (`meta.projectImport`) and writes again only while the card still holds that.
- A note that stood in for a missing file becomes its 3D card, where the note was.
- The grid's name is the person's: an import never renames a grid that exists.

## What's refused

The package is read as untrusted:

- A path with `..`, an absolute path or a drive letter makes the whole manifest invalid. Reading from a folder never leaves it.
- A part whose bytes don't match its `sha256` isn't imported. It's listed as missing and its card is a note that says so.
- A file over 256 MB, a zip over 1 GB unpacked or with more than 2,000 entries, and a manifest that doesn't match the schema are refused.
- Vision's library is read by each revision's `sha256` from its own `files/` folder, never from the absolute path `library.json` records, and bytes that don't match their name aren't imported.

## Where packages come from

- **Vision's Model Library** (on this computer): read in place by `visionlib.ts`. Each design's newest drawable revision is its part. Older revisions, SolidCraft documents and DXFs go under Files.
- **A ModelForm drone, with its analyses:** Vision's `tools/export-foundation-project.ts` (in the Vision repo). It computes everything from the drone as it is in code (`packages/motor/src/drone`), with the same solves the drone panes run in their worker:
  - each part as an STL in millimetres, and the whole drone as one STL;
  - the parts list and the mass build-up;
  - its numbers: hover, top speed, punch, minutes, peak current;
  - FEA (`droneFea`): each member's stress and deflection along its span, its strength and safety, as a table and one CSV for each member;
  - CFD (`Airflow`, lattice Boltzmann): the air past it at half its top speed with the rotors at hover. You get the force on its solids, pictures of the mid-planes' pressure and speed, and the side mid-plane as CSV.
  ```
  cd C:\Dev\Vision
  npx tsx tools/export-foundation-project.ts speed-5 <out folder> [--cells 110000] [--no-cfd]
  ```
  The speed-5 racer: 24 parts, 3 analyses, 30 files; the CFD takes about 45 s on this machine.
- **Anything else** that writes the manifest above: an OnShape export, a CFD tool's results folder, a hand-made zip.
