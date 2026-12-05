// Headless validation: compiles all shaders with Dawn (Node), streams the full clipmap,
// renders a frame from a few viewpoints and writes PNG snapshots to ./snapshots.
import { create, globals } from 'webgpu';
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';

Object.assign(globalThis, globals);
const { VoxelRenderer, cameraBasis, sunDirection } = await import('../src/engine/VoxelRenderer.ts');
const { scenes } = await import('../src/scenes/index.ts');

function png(w: number, h: number, rgba: Uint8Array): Buffer {
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (b: Buffer) => { let c = -1; for (const x of b) c = crcT[(c ^ x) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
    return Buffer.concat([len, td, c]);
  };
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(rgba.buffer, rgba.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const gpu = create([]);
const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
if (!adapter) throw new Error('no adapter');
// voxel textures are 512 MB each; the upload staging buffer needs the higher maxBufferSize
const device = await adapter.requestDevice({ requiredLimits: { maxBufferSize: adapter.limits.maxBufferSize } });
device.addEventListener?.('uncapturederror', (e: any) => console.error('GPU error:', e.error?.message));
const args = process.argv.slice(2);
const scene = scenes[args.find((a) => !a.startsWith('-')) ?? 'forest'];
const ssdm = args.includes('--ssdm');
const ssdmH = Number(args.find((a) => a.startsWith('--ssdmh='))?.split('=')[1] ?? 1);
const levels = Number(args.find((a) => a.startsWith('--levels='))?.split('=')[1] ?? 0);
const tag = (ssdm ? '.ssdm' : '') + (ssdmH !== 1 && ssdm ? `-h${ssdmH}` : '');
const r = new VoxelRenderer(device, 'rgba8unorm', scene);
if (levels) r.setLevels(levels);
r.configure({ ssdm, ssdmH });
await r.init();
console.log('shaders + pipelines OK');

const cand: [number, number][] = [];
for (let i = 0; i < 64; i++) { const a = i * 2.4, d = i * 60; cand.push([Math.cos(a) * d, Math.sin(a) * d]); }
const hs = (await r.queryHeights(cand))!;
let si = hs.findIndex((h) => h > (scene.waterLevel ?? -1e9) + 4 && h < 250); if (si < 0) si = 0;
console.log('spawn', cand[si], hs[si]);

const W = 960, H = 540;
const tex = device.createTexture({ size: [W, H], format: 'rgba8unorm', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
const out = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
mkdirSync('snapshots', { recursive: true });

const views = [
  { name: 'ground', dy: 1.7, yaw: 0.6, pitch: -0.05 },
  { name: 'canopy', dy: 40, yaw: 2.0, pitch: -0.15 },
  { name: 'aerial', dy: 400, yaw: 1.0, pitch: -0.3 },
];
for (const v of views) {
  const pos: [number, number, number] = [cand[si][0], hs[si] + v.dy, cand[si][1]];
  const cam = cameraBasis(pos, v.yaw, v.pitch, (70 * Math.PI) / 180);
  for (let i = 0; i < 2; i++) { // first frame (re)streams levels
    const enc = device.createCommandEncoder();
    r.encodeFrame(enc, tex.createView(), W, H, cam, 10, sunDirection(scene.sun.elevation, scene.sun.azimuth), 64);
    device.queue.submit([enc.finish()]);
  }
  const t = performance.now();
  const enc = device.createCommandEncoder();
  r.encodeFrame(enc, tex.createView(), W, H, cam, 10, sunDirection(scene.sun.elevation, scene.sun.azimuth), 64);
  enc.copyTextureToBuffer({ texture: tex }, { buffer: out, bytesPerRow: W * 4 }, [W, H]);
  device.queue.submit([enc.finish()]);
  await out.mapAsync(GPUMapMode.READ);
  const px = new Uint8Array(out.getMappedRange().slice(0));
  out.unmap();
  writeFileSync(`snapshots/${v.name}${tag}.png`, png(W, H, px));
  console.log(`${v.name}: ${(performance.now() - t).toFixed(1)} ms (incl. readback)`);
}
process.exit(0);
