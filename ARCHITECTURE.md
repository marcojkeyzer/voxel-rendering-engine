# Architecture, Decisions & Roadmap

## Design
Procedural sparse virtualized clipmap of voxel LODs. GPU generates voxels into 3D textures; camera moves → only changed slabs regenerated (toroidal streaming). GPU ray-marched: frame cost ∝ pixels, not scene complexity.

```
Scene (WGSL) ─► generate.ts (voxel gen + brick occupancy)
                     │
RenderLoop ─► VoxelRenderer.ts (streaming, pipelines, heights)
                     │
        render.ts (march/light) + upscale.ts (res scale)
```

### Pipeline (render.ts)
1. **Hierarchical DDA** ray-march: skip 8³ bricks via occupancy, step voxels inside, move outward per level.
2. Shading: ray-traced sun shadows, normal+cavity from neighbours, multi-scale AO, leaf/grass transmission, analytic sky+clouds, height fog, wavy water+Fresnel, ACES.
3. **Prefiltered LOD:** coarse levels sample at own res; far trees → statistical canopy.

### Data tiering
- 16 levels, finest 0.1 m doubling → 3276.8 m, ~210 km view. Stored 2×8 levels in two 3D textures.
- Voxel textures fixed at 256³ max → ~1 GB GPU (allocated even at default 128³). World is procedural, nothing on disk.

## Decisions (log)
- **WebGPU** over WebGL/Three — needs compute for streaming.
- **GPU-generated world** (no asset pipeline) — tiny repo, enables toroidal streaming.
- **Fixed-max textures (256³)** — simpler than dynamic resize; costs ~1 GB.
- **Hierarchical DDA + brick occupancy** over voxel stepping / empty-space skip — memory/speed balance.
- **Node tools via `--experimental-strip-types`** — no build step.

## Roadmap
- [ ] Dynamic voxel texture resizing (drop fixed 1 GB)
- [ ] Finer brick granularity / GPU culling for speed
- [ ] Water interaction (height sampling per voxel)
- [ ] Deterministic RNG seed
- [ ] Cinematic flythrough capture path
- [ ] Collision queries beyond single height
- [ ] AA improvements (upscale may alias at low res)

## Open questions
- Brick size 8³ vs 16³ for occupancy-skip efficiency.
- Fixed-max vs dynamic textures for long-term memory.

## Active experiment: SSDM (branch experiment/ssdm-perpixel-depth)
Screen-space per-pixel depth displacement of far foliage (`?ssdm=1`) to get thick, high-res
foliage at very long view distances without voxel-per-leaf cost. Height field baked once into a
GPU 3D texture (`shaders/bake.ts`), sampled per-pixel with fixed cost (not view-distance scaled).
`Max voxel size` slider = render distance (clipmap levels). Fully documented in `SSDM.md`.