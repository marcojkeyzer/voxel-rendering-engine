# SSDM Experiment (branch: experiment/ssdm-perpixel-depth)

**Screen-Space Per-Pixel Depth Displacement.** Goal: very high-resolution foliage that stays
thick and detailed at very long view distances — without voxel-per-leaf cost.

## Problem
The PG ray-march stops at the **first occupied voxel**, so a coarse far leaf voxel is a hollow
shell. Distant forest reads as flat, sparse, darkened silhouettes — no thick dense foliage.

## Idea
At a coarse far **LEAF** hit, per-pixel displace the surface into a high-frequency procedural
leaf-cluster **depth field** (evaluated at the pixel, so resolution isn't bounded by voxels).
Solid-looking layered foliage emerges at any distance; sub-voxel mottling appears because the
density/noise is sampled per-pixel along the view ray.

## Implementation (`src/engine/shaders/render.ts`)
- `ssdmDens(p)` — high-freq density (clusters ~1 m + fine leaves ~0.2 m + albedo mottle).
- `ssdmDisplace(ro, rd, h)` — marches a ~40 m band from the shell, accumulates density, moves
  the hit to the depth where thickness builds up, derives a gradient normal, and re-tints the
  albedo with leaf mottle + interior-depth shading.
- Enabled via `?ssdm=1` (uniform `u.lod.z`). Only refines `L >= 6` so fine voxel foliage is untouched.

## Status
- **Once-off cost, not view-distance-scoped (authentic SSDM).** The foliage height field is
  BAKED ONCE into a GPU 3D texture (`src/engine/shaders/bake.ts`, 128³ rgba16float ≈ 16 MB)
  at startup. Every fragment just SAMPLES it — fixed frequency, fixed march (28 steps + 8
  refine), fixed amplitude — so displacement cost is constant regardless of view distance.
- **TRUE displacement (not shading):** relief-marches the view ray toward the camera through the
  height field and moves the actual ray `Hit.t` to where it exits the displaced solid, so the
  surface genuinely PUSHES OUT (silhouettes, occlusion, shadows, depth follow). Verified:
  357 pixels on a canopy silhouette flip sky→leaf with SSDM on (impossible for a cosmetic bump).
- **All foliage, every level** (near + far, leaf + grass). Displaced point uses a tangent-space
  relief normal; albedo stays the original leaf colour (detail comes from displacement itself).
- **Controls (TAB, persisted to localStorage):** `SSDM foliage` on/off, `SSDM height` 0..400%
  (scales world amplitude, default 100), `Max voxel size` (levels 6..16 → render distance).
  URL `?ssdm=0/1` overrides; validate flags `--ssdm`, `--ssdmh=<n>`, `--levels=<n>`.
- Objective metrics (`tools/pixstats.mjs`): brightness up vs baseline, crispness |Laplacian| up.

## Next steps (ideas, unstarted)
- [ ] Real high-resolution **texture** (procedurally baked) fed to SSDM instead of pure noise —
  richer leaf/LOD detail, tunable mip.
- [ ] Fill gaps (sparse rays currently keep the shell → read as holes at canopy edge).
- [ ] Tune band/scale + step count; add distance falloff + exposed-exit shading.
- [ ] Optionally apply to grass/fine levels with a cheaper kernel.
- [ ] Perf: measure; step count × far-canopy coverage can add cost (currently ~48 steps/px worst case).

## How to run
```
npm run dev            # then open with ?ssdm=1
npm run validate -- --ssdm   # headless -> snapshots/*.ssdm.png
```