# Project Context

WebGPU voxel renderer (Nanite-style), procedural sparse virtualized clipmap, GPU ray-marched. See ARCHITECTURE.md (decisions/roadmap) and findings.md (learnings).

## Quick facts
- `npm run dev` (Chrome/Edge WebGPU) — serves on **port 9259** (override with `$PORT`); root auto-detected from the script's own location so it works from any cwd. `npm run dev:open` also launches the x11/Vulkan Chrome. `npm run validate` = headless compile + PNGs → `./snapshots`
- TypeScript + Vite, WGSL, WebGPU. No runtime deps. Scene: `?scene=<key>`
- Bazzite/Wayland: Chrome needs XWayland + Vulkan flags (else no adapter) — see README

## Map
| Need | File |
|---|---|
| Streaming/pipelines/height | `engine/VoxelRenderer.ts` |
| March/light/sky/water | `engine/shaders/render.ts` |
| Voxel gen + occupancy | `engine/shaders/generate.ts` |
| Scene contract | `engine/Scene.ts` |
| Defaults/flags | `engine/constants.ts` |
| Forest scene / registry | `scenes/forest/forestScene.ts`, `scenes/index.ts` |
| Tools (validate/shadertime/bisect) | `tools/*.ts` |

**Invariants:** 16 nested toroidal clipmap levels, finest 0.1 m (doubling → 3276.8 m), box default 128³ (max 256³), ~210 km view. Voxel textures fixed at 256³ → ~1 GB GPU even at default size. GPU-generated world, nothing on disk.

**Fastest loop:** edit shader → `npm run validate` → check snapshots. No build step (tools use `--experimental-strip-types`). `validate -- --ssdm` adds a `?ssdm=1`-style pass variant.

**Active experiment (branch `experiment/ssdm-perpixel-depth`):** SSDM — screen-space per-pixel depth displacement for thick long-range foliage, toggled with `?ssdm=1`. Plan/status → `SSDM.md`.