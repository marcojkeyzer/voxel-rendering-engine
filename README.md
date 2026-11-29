# Voxel Engine (WebGPU)

A voxel renderer in the spirit of Nanite. The world is held in a **sparse, virtualized clipmap** of voxel levels and drawn by GPU ray-marching. Frame cost depends on the number of pixels, not on how complex the scene is.

## Run

```
npm install
npm run dev          # open the printed URL in Chrome/Edge (needs WebGPU)
npm run validate     # headless: compiles the shaders and writes PNG snapshots to ./snapshots
```

### Linux (Wayland / Bazzite)

Chrome's Wayland backend can't use Vulkan, so WebGPU gets no adapter. Launch Chrome on X11 (XWayland) with the flags below.

Flatpak Chrome:
```
flatpak run com.google.Chrome --ozone-platform=x11 --ignore-gpu-blocklist --enable-unsafe-webgpu --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan http://localhost:5173
```

Native Chrome:
```
google-chrome-stable --ozone-platform=x11 --ignore-gpu-blocklist --enable-unsafe-webgpu --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan http://localhost:5173
```

Fully quit Chrome before relaunching. Check `chrome://gpu` shows Vulkan and WebGPU as enabled. Before you launch, make sure no broken Vulkan layers are loaded (`vulkaninfo --summary` should print no loader errors).

Controls: click to capture the mouse · WASD · Shift sprint · Space jump (walk) / up (fly) · C down · F toggles fly/walk · mouse wheel sets fly speed · `[` `]` time of day · `-` `=` render resolution.

## Architecture

| Part | File |
|---|---|
| Clipmap streaming, pipelines, height queries | `src/engine/VoxelRenderer.ts` |
| Ray-marcher, lighting, sky, water, fog | `src/engine/shaders/render.ts` |
| GPU voxel generation + brick occupancy | `src/engine/shaders/generate.ts` |
| Scene contract | `src/engine/Scene.ts` |
| Open-world forest scene | `src/scenes/forest/forestScene.ts` |

- **Clipmap:** 16 nested levels, each a box of up to 256³ voxels (the LOD slider sets the box size, default 128). Levels are stored in two 3D textures of 8 levels each. Voxels are 0.1 m in the finest level and double each level, out to 3276.8 m. View distance is about 210 km. GPU memory is about 1 GB for the voxel textures (fixed at the 256³ maximum, so it is allocated even at the default size).
- **Toroidal streaming:** as the camera moves, only the slabs that changed are regenerated on the GPU. The world is procedural, so nothing is stored on disk.
- **Hierarchical DDA:** the ray-marcher first skips through 8³ brick occupancy, then steps voxel by voxel inside occupied bricks, moving outward one level at a time.
- **Prefiltered LOD:** coarse levels sample the world at their own resolution. Far away, individual trees are replaced by a statistical forest canopy.
- **Shading:** ray-traced sun shadows across every level, a smooth normal and cavity term from each voxel's neighbours, multi-scale AO, light passing through leaves and grass, an analytic sky with clouds, height fog / aerial perspective, wavy water with Fresnel reflection, and ACES tonemapping.

## Adding a scene
Implement `VoxelScene` (WGSL `scene_height`, `scene_column`, `scene_voxel`, see `Scene.ts`) and register it in `src/scenes/index.ts`. Select it with `?scene=<key>`.
