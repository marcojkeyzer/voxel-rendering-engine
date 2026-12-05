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
- **TRUE displacement (not shading):** SSDM now moves the actual ray `Hit.t` — it does relief
  mapping, marching the view ray toward the camera through the height field to the point where
  it exits the displaced solid. So the surface genuinely PUSHES OUT: silhouettes, occlusion,
  shadows, depth and fog all follow it. Verified: 359 pixels on a canopy silhouette flip
  sky→leaf with SSDM on (impossible for a cosmetic bump).
- **All foliage, every level** (near + far, leaf + grass). Height field = constant-texel-density
  procedural texture (feature frequency follows pixel footprint) — crisp up close, mips cleanly
  far.
- **Geometry:** displaced point uses a tangent-space relief normal (bright, follows the surface);
  albedo stays the original leaf colour (detail comes from the displacement itself).
- **Controls (TAB settings, persisted to localStorage):** `SSDM foliage` on/off, `SSDM height`
  0..400% (scales world displacement amplitude, default 100). URL `?ssdm=0/1` overrides;
  validate flags `--ssdm`, `--ssdmh=<n>`.
- Objective metrics (`tools/pixstats.mjs`): brightness held/better, crispness (|Laplacian|) up
  ~1.6-2× on near foliage.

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