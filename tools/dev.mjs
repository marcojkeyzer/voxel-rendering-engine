#!/usr/bin/env node
// Dev server launcher.
//  - Smart root: this script always lives in <project>/tools, so the project root is its
//    parent — works from ANY current directory (no brittle cwd guessing).
//  - Different port: serves on 9259 by default (override with $PORT), so it never collides
//    with Vite's standard 5173. strictPort so a busy port errors clearly.
//  - dev:open additionally launches a Bazzite/Wayland-friendly Chrome (X11 + Vulkan).

import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

// 1. script lives in <root>/tools -> the project root is always its parent
const root = dirname(dirname(fileURLToPath(import.meta.url)));
console.log(`dev: project root ${root}`);

const port = Number(process.env.PORT ?? 9259);

// 2. start vite on the chosen port
const vite = spawn(process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['vite', '--port', String(port), '--strictPort', '--host'], { cwd: root, stdio: 'inherit' });

const url = `http://localhost:${port}`;
setTimeout(() => console.log(`dev: serving at ${url} (add ?ssdm=1 for the SSDM experiment)`), 2500);

// 3. optionally open in a WebGPU-capable Chrome (X11/Vulkan needed under Wayland)
if (process.argv.slice(2).includes('--open')) {
  const args = ['--ozone-platform=x11', '--ignore-gpu-blocklist', '--enable-unsafe-webgpu',
    '--use-angle=vulkan', '--enable-features=Vulkan,VulkanFromANGLE,DefaultANGLEVulkan', url];
  const native = ['google-chrome-stable', 'google-chrome', 'chromium', 'chromium-browser']
    .find((b) => spawnSync(b, ['--version']).status === 0);
  const flatpak = existsSync(join('/usr/bin', 'flatpak'));
  if (native) {
    const child = spawn(native, args, { stdio: 'inherit', detached: true });
    child.on('error', (e) => console.error(`dev: Chrome launch failed: ${e.message}`));
    child.unref();
  } else if (flatpak) {
    const child = spawn('flatpak', ['run', 'com.google.Chrome', ...args], { stdio: 'inherit', detached: true });
    child.on('error', (e) => console.error(`dev: flatpak Chrome launch failed: ${e.message}\n   open ${url} manually.`));
    child.unref();
  } else {
    console.log(`dev: no Chrome found to auto-open — copy ${url} into a WebGPU-capable Chrome.`);
  }
}

vite.on('exit', (code) => process.exit(code ?? 0));