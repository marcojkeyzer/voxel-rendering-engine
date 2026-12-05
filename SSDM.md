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
- **All-level relief detail:** SSDM now applies to ALL foliage (near + far, leaf + grass). The
  "high-res texture" is a constant-texel-density field — feature frequency follows pixel
  footprint — so it's crisp up close and mips cleanly with distance (no grain). Y-up relief
  normal keeps foliage bright (no darkening).
- **Controls (TAB settings, all persisted to localStorage):** `SSDM foliage` on/off and
  `SSDM height` 0..400% (scales relief slope + far thickness). Default: on, 100%.
- `?ssdm=0/1` in the URL overrides saved; validate flags `--ssdm`, `--ssdmh=<n>`.
- Objective metrics (`tools/pixstats.mjs`): vs baseline, mean brightness UP (ground 33→36,
  canopy 123→155) and crispness (|Laplacian|) roughly doubles on near/medium foliage.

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