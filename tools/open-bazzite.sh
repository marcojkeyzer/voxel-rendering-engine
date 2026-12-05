#!/usr/bin/env bash
# Open the voxel engine in a WebGPU-capable Chrome (Bazzite / Wayland friendly).
#
# WHY a fresh profile dir: Chrome refuses to start a second instance — it hands the
# URL to whatever Chrome is already running. If that running browser uses the Wayland
# backend (Chrome's Wayland backend can't drive Vulkan/WebGPU), you get "no WebGPU
# adapter". A dedicated --user-data-dir forces a NEW X11/Vulkan-capable instance that
# actually gets an adapter. (It keeps its own localStorage, so !HUD settings persist.)
set -euo pipefail

URL="${1:-http://localhost:9259/?ssdm=1}"
PROFILE="${VOXEL_CHROME_PROFILE:-${HOME}/.cache/voxel-chrome}"
FLAGS=(--ozone-platform=x11
       --ignore-gpu-blocklist --enable-unsafe-webgpu
       --use-angle=vulkan
       --enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan
       --no-first-run --user-data-dir="${PROFILE}" "${URL}")

# Prefer a native Chrome/Chromium, else fall back to flatpak.
BIN=""
for b in google-chrome-stable google-chrome chromium chromium-browser; do
  if command -v "$b" >/dev/null 2>&1; then BIN="$b"; break; fi
done
if [ -z "$BIN" ] && command -v flatpak >/dev/null 2>&1; then
  BIN="flatpak run com.google.Chrome"
fi
if [ -z "$BIN" ]; then
  echo "open: no Chrome/flatpak found — install it or run npm run dev and copy the URL into a WebGPU-capable Chrome." >&2
  exit 1
fi

echo "open: ${BIN} ${FLAGS[*]}"
nohup $BIN "${FLAGS[@]}" >/dev/null 2>&1 &
echo "open: → ${URL}  (fresh profile: ${PROFILE}; check chrome://gpu → WebGPU enabled)"