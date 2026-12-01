# WebKit frames on the Mac (2026-12-01, plan *webkit-frames*)

The first run of `apps/client/e2e/webkit-frames.spec.ts` on a Mac (Apple silicon, macOS 26, Playwright WebKit 27.2):
a Character studio seeded with 11 characters, 12 inspiration pictures and the set's pipeline, 1440 × 900.

```sh
PERF_GPU=1 npm run e2e -w @foundation/client -- webkit-frames
```

**It fails, honestly.** On the Mac with `PERF_GPU` it now runs as the app draws: a real window at the Retina screen's 2×.

| measure | run 1 fps · p95 · long | run 2 fps · p95 · long |
|---|---|---|
| at rest | 60 · 18 ms · 0.6 % | 60 · 18 ms · 0 % |
| pan at the opening zoom | 60 · 18 ms · 0.9 % | 60 · 18 ms · 0 % |
| **zoom out and in** | **41 · 84 ms · 13.8 %** | **48 · 54 ms · 12.8 %** |
| pan after the zoom | 60 · 17 ms · 0 % | 60 · 17 ms · 0 % |
| **pan, board fitted** | **49 · 61 ms · 13.2 %** | **50 · 59 ms · 12.7 %** |

(`frames-run1.json`, `frames-run2.json`; the screenshots are run 2's.) What's left is the card's second half: zooming,
and panning far out, at 60 — the wires drawn into one canvas when far, or cards' DOM culled off screen.

## Two things the first run here put right in the spec

- **Its counts were doubled.** Headless at 1× it passed, with "pan" at 120 fps and "zoom" at 179 from p50s of 17 ms:
  one measure's frame loop was stopped by a flag the next measure set again before the old loop's pending frame ran,
  so two or three loops counted the same frames. Each loop now has its own number and stops when it isn't the
  current one. (Frame times, p50 and p95, were right; fps and long-frame shares were not.)
- **Headless at 1× isn't the Mac app.** That run held 60 everywhere (far-out pan p95 18 ms); the headed 2× window
  is the one above, in line with 2026-11-24's probes on the Mac's own studio (zoom 44–46, far pan 40).
