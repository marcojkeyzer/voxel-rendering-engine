import { VoxelRenderer, cameraBasis, sunDirection } from './engine/VoxelRenderer.ts';
import { scenes } from './scenes/index.ts';

const canvas = document.getElementById('gfx') as HTMLCanvasElement;
const hud = document.getElementById('hud') as HTMLDivElement;
const overlay = document.getElementById('overlay') as HTMLDivElement;

/** Shows a friendly message in the overlay when WebGPU can't run here. */
function showUnsupported(reason: string) {
  canvas.style.display = 'none';
  hud.style.display = 'none';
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
  const device = await adapter.requestDevice().catch((e) => {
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
  const keys = new Set<string>();
  addEventListener('keydown', (e) => {
    keys.add(e.code);
    if (e.code === 'KeyF') { fly = !fly; vy = 0; }
    if (e.code === 'Minus') scale = Math.max(0.35, scale - 0.1);
    if (e.code === 'Equal') scale = Math.min(1.5, scale + 0.1);
  });
  addEventListener('keyup', (e) => keys.delete(e.code));
  addEventListener('blur', () => keys.clear());
  addEventListener('wheel', (e) => { flySpeed = Math.min(2000, Math.max(2, flySpeed * (e.deltaY < 0 ? 1.2 : 1 / 1.2))); });
  canvas.addEventListener('click', () => canvas.requestPointerLock());
  overlay.addEventListener('click', () => canvas.requestPointerLock());
  document.addEventListener('pointerlockchange', () => {
    overlay.classList.toggle('hidden', document.pointerLockElement === canvas);
    overlay.innerHTML = 'Click to explore<br><small>WASD move · mouse look · Shift sprint · Space jump/up · C down<br>F fly/walk · wheel fly speed · [ ] time of day · - = resolution</small>';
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

    const far = r.voxelSize(r.levels - 1) * 64;
    hud.textContent =
      `${scene.name}\n${fps.toFixed(0)} fps  ${frameMs.toFixed(1)} ms  ${w}x${h}\n` +
      `pos ${pos.map((v) => v.toFixed(1)).join(', ')}  ground ${ground.toFixed(1)}\n` +
      `${fly ? `fly ${flySpeed.toFixed(0)} m/s` : 'walk'}  levels ${r.readyLevels}/${r.levels}  view ≈ ${(far / 1000).toFixed(1)} km\n` +
      `streaming jobs ${r.lastJobs}`;
    requestAnimationFrame(frame);
  };
  overlay.innerHTML = 'Click to explore<br><small>WASD move · mouse look · Shift sprint · Space jump/up · C down<br>F fly/walk · wheel fly speed · [ ] time of day · - = resolution</small>';
  requestAnimationFrame(frame);
}

main().catch((e) => {
  console.error(e);
  showUnsupported(String(e?.message ?? e));
});
