# Findings, Tips & Learnings

## Dev workflow
- Run `npm run dev` from any cwd (script pins its own root); default port 9259 avoids Vite's 5173 collisions. `dev:open` auto-launches WebGPU-capable Chrome with the Wayland/XWayland Vulkan flags.

## Validation loop
- `npm run validate` = headless compile + PNGs. Fastest cycle: edit shader → validate → check `snapshots/`. No build step (tools use `--experimental-strip-types`).

## Bazzite / Wayland WebGPU
- Chrome Wayland has no Vulkan → no WebGPU adapter. Use X11/XWayland flags:
  `--ozone-platform=x11 --ignore-gpu-blocklist --enable-unsafe-webgpu --use-angle=vulkan --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan`
- **Why "no adapter" despite flags:** Chrome refuses to start twice — it hands the URL to the already-running instance, which is on the Wayland backend (no Vulkan). Fix: a dedicated `--user-data-dir` forces a fresh X11/Vulkan instance. `npm run open` / `tools/open-bazzite.sh` does this (profile `$HOME/.cache/voxel-chrome`).
- Only flatpak Chrome installed (no native) on this box; script auto-selects flatpak.
- Verify via `chrome://gpu`; `vulkaninfo --summary` clean → broken layers silently kill the adapter. `VK_LOADER_DEBUG=all` for failures.

## Rendering
- Day/night + speckle/clipping fixed at slider/tone side — check `constants.ts` flags on brightness/clip regressions.
- SSDM: distant ground in aerial view renders as M_LEAF canopy, so per-pixel foliage displacement (`?ssdm=1`) mottles what looks like "ground" at range — near ground (true M_LEVEL) stays byte-identical. Good guard check: `ground.png` must not change with `validate --ssdm`.

## Process
- Keep snapshots diffable in git to catch visual regressions. Don't commit `dist/` or `node_modules`.
- Never commit automatically — always stage explicitly. Ask before committing anything.