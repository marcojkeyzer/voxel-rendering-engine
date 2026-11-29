import { VoxelRenderer, cameraBasis, sunDirection } from './engine/VoxelRenderer.ts';
import { scenes } from './scenes/index.ts';
import { CLIP, LOD_MIN, LOD_STEP } from './engine/constants.ts';

const canvas = document.getElementById('gfx') as HTMLCanvasElement;
const settings = document.getElementById('settings') as HTMLDivElement;
const overlay = document.getElementById('overlay') as HTMLDivElement;
const HINT = 'Click to explore<br><small>WASD move · mouse look · Shift sprint · Space jump/up · C down<br>F fly/walk · [ ] time of day · - = resolution · TAB settings</small>';

/** Shows a friendly message in the overlay when WebGPU can't run here. */
function showUnsupported(reason: string) {
  canvas.style.display = 'none';
  settings.style.display = 'none';
  overlay.style.cursor = 'default';
  overlay.innerHTML =
    '<div style="max-width:560px;padding:24px;line-height:1.5">' +
    '<h2 style="margin:0 0 12px;font-size:22px">This scene needs WebGPU</h2>' +
    '<p style="margin:0 0 12px">Your browser can\'t start the GPU renderer right now.</p>' +
    '<p style="margin:0 0 12px;font-size:14px;opacity:.85">Try the latest Chrome, Edge, or Safari, or enable WebGPU in your browser settings. ' +
    'Hardware acceleration must also be turned on.</p>' +
    '<small style="opacity:.6">Details: ' + reason.replace(/[<&>]/g, '') + '</small></div>';
  overlay.classList.remove('hidden');
}

// Log-scale slider mappings (slider position 0..100)
const VOX_MIN = 0.025, VOX_MAX = 0.4;   // finest voxel size, metres
const FLY_MIN = 2, FLY_MAX = 2000;      // fly speed, m/s
const voxToSlider = (v: number) => Math.round((100 * Math.log(v / VOX_MIN)) / Math.log(VOX_MAX / VOX_MIN));
const sliderToVox = (i: number) => VOX_MIN * (VOX_MAX / VOX_MIN) ** (i / 100);
const flyToSlider = (v: number) => Math.round((100 * Math.log(v / FLY_MIN)) / Math.log(FLY_MAX / FLY_MIN));
const sliderToFly = (i: number) => FLY_MIN * (FLY_MAX / FLY_MIN) ** (i / 100);

async function main() {
  if (!navigator.gpu) {
    showUnsupported('navigator.gpu is missing');
    return;
  }
  const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter) {
    showUnsupported('no WebGPU adapter (GPU blocked or unsupported)');
    return;
  }
  // voxel textures are ~512 MB each; their upload staging buffers need the higher maxBufferSize
  const device = await adapter.requestDevice({ requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize } }).catch((e) => {
    showUnsupported('device request failed: ' + (e?.message ?? e));
    return null;
  });
  if (!device) return;
  device.lost.then((i) => { overlay.textContent = 'GPU device lost: ' + i.message; overlay.classList.remove('hidden'); });
  const ctx = canvas.getContext('webgpu') as GPUCanvasContext;
  const format = navigator.gpu.getPreferredCanvasFormat();
  ctx.configure({ device, format, alphaMode: 'opaque' });

  const sceneKey = new URLSearchParams(location.search).get('scene') ?? 'forest';
  const scene = scenes[sceneKey] ?? scenes.forest;
  const r = new VoxelRenderer(device, format, scene);
  overlay.textContent = 'Compiling shaders…';
  await r.init();

  // --- spawn: search a spiral for dry land
  const cand: [number, number][] = [];
  for (let i = 0; i < 64; i++) {
    const a = i * 2.4, d = i * 60;
    cand.push([scene.spawn[0] + Math.cos(a) * d, scene.spawn[1] + Math.sin(a) * d]);
  }
  const hs = (await r.queryHeights(cand))!;
  const wl = scene.waterLevel ?? -1e9;
  let si = hs.findIndex((h) => h > wl + 4 && h < 250);
  if (si < 0) si = 0;
  const pos: [number, number, number] = [cand[si][0], hs[si] + 1.7, cand[si][1]];

  let yaw = 0.6, pitch = -0.05, fly = false, vy = 0, ground = hs[si];
  let flySpeed = 40, scale = 1, sunEl = scene.sun.elevation, sunAz = scene.sun.azimuth;
  let settingsOpen = false;
  const keys = new Set<string>();

  // --- settings panel (TAB). Every control is a slider; `read` returns the slider position.
  settings.innerHTML = '<div class="title">Settings <span>TAB to close</span></div><pre id="stats"></pre><div id="controls"></div>';
  const stats = settings.querySelector('#stats') as HTMLPreElement;
  const controls = settings.querySelector('#controls') as HTMLDivElement;
  const syncers: (() => void)[] = [];
  const slider = (label: string, min: number, max: number, step: number,
    read: () => number, write: (v: number) => void, fmt: (v: number) => string) => {
    const row = document.createElement('label');
    row.className = 'row';
    const name = document.createElement('span');
    name.textContent = label;
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min); input.max = String(max); input.step = String(step);
    const out = document.createElement('span');
    out.className = 'val';
    input.addEventListener('input', () => { write(+input.value); out.textContent = fmt(+input.value); });
    row.append(name, input, out);
    controls.append(row);
    // keeps the slider in step with keyboard/wheel changes; skipped while the user drags it
    syncers.push(() => {
      if (document.activeElement !== input) input.value = String(read());
      out.textContent = fmt(+input.value);
    });
  };
  slider('Time of day', 0, 360, 0.5,
    () => ((sunEl * 180) / Math.PI) % 360,
    (v) => { sunEl = (v * Math.PI) / 180; },
    (v) => `${v.toFixed(0)}°`);
  slider('Min voxel size', 0, 100, 1,
    () => voxToSlider(r.baseVoxelSize),
    (v) => r.configure({ baseVoxelSize: sliderToVox(v) }),
    (v) => `${sliderToVox(v).toFixed(3)} m`);
  slider('LOD distance', LOD_MIN, CLIP, LOD_STEP,
    () => r.lodSize,
    (v) => r.configure({ lodSize: v }),
    (v) => `${v} vox`);
  slider('Fly speed', 0, 100, 1,
    () => flyToSlider(flySpeed),
    (v) => { flySpeed = sliderToFly(v); },
    (v) => `${sliderToFly(v).toFixed(0)} m/s`);
  slider('Resolution', 35, 150, 5,
    () => scale * 100,
    (v) => { scale = v / 100; },
    (v) => `${v}%`);

  const setSettings = (open: boolean) => {
    settingsOpen = open;
    settings.style.display = open ? 'block' : 'none';
    keys.clear();
    if (open && document.pointerLockElement) document.exitPointerLock();
    overlay.classList.toggle('hidden', open || document.pointerLockElement === canvas);
  };
  settings.style.display = 'none';

  addEventListener('keydown', (e) => {
    if (e.code === 'Tab') { e.preventDefault(); setSettings(!settingsOpen); return; }
    if (settingsOpen) return;
    keys.add(e.code);
    if (e.code === 'KeyF') { fly = !fly; vy = 0; }
    if (e.code === 'Minus') scale = Math.max(0.35, scale - 0.1);
    if (e.code === 'Equal') scale = Math.min(1.5, scale + 0.1);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  addEventListener('wheel', (e) => {
    if (settingsOpen) return;
    flySpeed = Math.min(FLY_MAX, Math.max(FLY_MIN, flySpeed * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
  });
  canvas.addEventListener('click', () => { if (!settingsOpen) canvas.requestPointerLock(); });
  overlay.addEventListener('click', () => canvas.requestPointerLock());
  document.addEventListener('pointerlockchange', () => {
    overlay.classList.toggle('hidden', settingsOpen || document.pointerLockElement === canvas);
    overlay.innerHTML = HINT;
  });
  addEventListener('mousemove', (e) => {
    if (document.pointerLockElement !== canvas) return;
    yaw += e.movementX * 0.0022;
    pitch = Math.max(-1.55, Math.min(1.55, pitch - e.movementY * 0.0022));
  });

  let last = performance.now(), t0 = last, fpsAcc = 0, fpsN = 0, fps = 0, frameMs = 0;
  const frame = (now: number) => {
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    fpsAcc += dt; fpsN++;
    if (fpsAcc > 0.5) { fps = fpsN / fpsAcc; frameMs = (fpsAcc / fpsN) * 1000; fpsAcc = 0; fpsN = 0; }

    // --- movement
    const fwd = [Math.sin(yaw), Math.cos(yaw)];
    const right = [Math.cos(yaw), -Math.sin(yaw)];
    let mx = 0, mz = 0;
    if (keys.has('KeyW')) mz += 1;
    if (keys.has('KeyS')) mz -= 1;
    if (keys.has('KeyD')) mx += 1;
    if (keys.has('KeyA')) mx -= 1;
    const sprint = keys.has('ShiftLeft') || keys.has('ShiftRight');
    // time of day: full 360° orbit, wrapping around (≈16 s per day at 0.4 rad/s)
    const TAU = Math.PI * 2;
    if (keys.has('BracketLeft')) sunEl -= dt * 0.4;
    if (keys.has('BracketRight')) sunEl += dt * 0.4;
    sunEl = ((sunEl % TAU) + TAU) % TAU;
    if (fly) {
      const sp = flySpeed * (sprint ? 6 : 1) * dt;
      const cam = cameraBasis(pos, yaw, pitch, 1);
      for (let i = 0; i < 3; i++) pos[i] += (cam.forward[i] * mz + cam.right[i] * mx) * sp;
      if (keys.has('Space')) pos[1] += sp;
      if (keys.has('KeyC')) pos[1] -= sp;
      pos[1] = Math.max(pos[1], ground + 0.5);
    } else {
      const sp = (sprint ? 14 : 5) * dt;
      const l = Math.hypot(mx, mz) || 1;
      pos[0] += ((fwd[0] * mz + right[0] * mx) / l) * sp;
      pos[2] += ((fwd[1] * mz + right[1] * mx) / l) * sp;
      vy -= 20 * dt;
      pos[1] += vy * dt;
      const floor = Math.max(ground, wl - 1.2) + 1.7;
      if (pos[1] <= floor) { pos[1] = floor; vy = keys.has('Space') ? 7 : 0; }
    }
    r.queryHeights([[pos[0], pos[2]]]).then((h) => { if (h) ground = h[0]; });

    // --- render
    const dpr = Math.min(devicePixelRatio, 2) * scale;
    const w = Math.max(1, Math.floor(canvas.clientWidth * dpr)), h = Math.max(1, Math.floor(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const cam = cameraBasis(pos, yaw, pitch, (70 * Math.PI) / 180);
    const enc = device.createCommandEncoder();
    r.encodeFrame(enc, ctx.getCurrentTexture().createView(), w, h, cam, (now - t0) / 1000, sunDirection(sunEl, sunAz), 1);
    device.queue.submit([enc.finish()]);

    if (settingsOpen) {
      stats.textContent =
        `${scene.name}\n${fps.toFixed(0)} fps  ${frameMs.toFixed(1)} ms  ${w}x${h}\n` +
        `pos ${pos.map((v) => v.toFixed(1)).join(', ')}  ground ${ground.toFixed(1)}\n` +
        `${fly ? 'fly' : 'walk'}  levels ${r.readyLevels}/${r.levels}  view ≈ ${(r.viewDistance / 1000).toFixed(1)} km\n` +
        `streaming jobs ${r.lastJobs}`;
      syncers.forEach((s) => s());
    }
    requestAnimationFrame(frame);
  };
  overlay.innerHTML = HINT;
  requestAnimationFrame(frame);
}

main().catch((e) => {
  console.error(e);
  showUnsupported(String(e?.message ?? e));
});
