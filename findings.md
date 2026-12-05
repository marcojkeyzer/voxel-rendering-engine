# Findings, Tips & Learnings

## Validation loop
- `npm run validate` = headless compile + PNGs. Fastest cycle: edit shader → validate → check `snapshots/`. No build step (tools use `--experimental-strip-types`).

## Bazzite / Wayland WebGPU
- Chrome Wayland has no Vulkan → no WebGPU adapter. Use X11/XWayland flags:
  `--ozone-platform=x11 --ignore-gpu-blocklist --enable-unsafe-webgpu --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan`
- Fully quit Chrome before relaunch (background keeps old session).
- Verify Via `chrome://gpu`; `vulkaninfo --summary` clean → broken layers silently kill the adapter. `VK_LOADER_DEBUG=all` for failures.

## Rendering
- Day/night + speckle/clipping fixed at slider/tone side — check `constants.ts` flags on brightness/clip regressions.

## Process
- Keep snapshots diffable in git to catch visual regressions. Don't commit `dist/` or `node_modules`.
- Never commit automatically — always stage explicitly. Ask before committing anything.