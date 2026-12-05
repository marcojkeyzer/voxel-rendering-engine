#!/usr/bin/env node
// Dev server launcher.
//  - Smart root: this script always lives in <project>/tools, so the project root is its
//    parent — works from ANY current directory (no brittle cwd guessing).
//  - Different port: serves on 9259 by default (override with $PORT), so it never collides
//    with Vite's standard 5173. strictPort so a busy port errors clearly.
//  - dev:open additionally launches a Bazzite/Wayland-friendly Chrome (X11 + Vulkan).

import { spawn } from 'node:child_process';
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

// 3. optionally open in a WebGPU-capable Chrome — delegate to the robust script, which
//    forces a fresh X11/Vulkan instance via a dedicated --user-data-dir. A running Chrome
//    would otherwise swallow the launch and hand the URL to a Wayland instance with no adapter.
if (process.argv.slice(2).includes('--open')) {
  const script = join(root, 'tools', 'open-bazzite.sh');
  if (existsSync(script)) spawn('bash', [script, url], { cwd: root, stdio: 'inherit' });
  else spawn('bash', ['-c', `echo "no $(basename $script)"; sleep 2;`], { stdio: 'inherit' });
}

vite.on('exit', (code) => process.exit(code ?? 0));