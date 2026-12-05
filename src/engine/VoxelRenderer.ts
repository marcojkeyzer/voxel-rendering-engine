import { CLIP, BRICKS, BRICK, MAX_LEVELS, QUERY_POINTS, LOD_MIN, LOD_STEP, LOD_DEFAULT, LEVELS_PER_TEX } from './constants.ts';
import type { VoxelScene } from './Scene.ts';
import { genWGSL, brickWGSL, queryWGSL } from './shaders/generate.ts';
import { renderWGSL } from './shaders/render.ts';
import { ssdmBakeWGSL, SSDM_BAKE_N, SSDM_BAKE_TILE } from './shaders/bake.ts';
import { upscaleWGSL } from './shaders/upscale.ts';

export interface CameraState {
  pos: [number, number, number];
  forward: [number, number, number];
  right: [number, number, number];
  up: [number, number, number];
  fovY: number;
}

interface Job { level: number; min: number[]; size: number[] }

const JOB_STRIDE = 256;
const MAX_JOBS = 128;
const TEX = 0x04 /* TEXTURE_BINDING */ | 0x08; /* STORAGE_BINDING */

/**
 * Scene-agnostic voxel clipmap renderer. DOM-free so it also runs headless (Node + Dawn).
 */
export class VoxelRenderer {
  readonly device: GPUDevice;
  readonly scene: VoxelScene;
  levels: number;            // number of clipmap levels used (render distance), runtime-adjustable
  readonly origins: number[][];
  readonly ready: boolean[];
  lastJobs = 0;

  private voxTexA: GPUTexture;   // levels 0..LEVELS_PER_TEX-1
  private voxTexB: GPUTexture;   // the rest (only allocated if the scene needs them)
  private brickTex: GPUTexture;
  private ssdmTex: GPUTexture;
  private ssdmSamp: GPUSampler;
  private ssdmBakeBuf: GPUBuffer;
  private ssdmBakePipe!: GPUComputePipeline;
  private jobBuf: GPUBuffer;
  private uBuf: GPUBuffer;
  private uData = new ArrayBuffer(128 + 32 * MAX_LEVELS);
  private baseVoxel: number;  // finest voxel size (m), runtime-adjustable
  private lodN = LOD_DEFAULT; // clipmap box size in voxels, runtime-adjustable
  private ssdm = false;      // screen-space depth-displacement experiment flag
  private ssdmH = 1.0;       // SSDM displacement height multiplier (0..4)
  private genPipe!: GPUComputePipeline;
  private brickPipe!: GPUComputePipeline;
  private renderPipe!: GPURenderPipeline;
  private queryPipe!: GPUComputePipeline;
  private upPipe!: GPURenderPipeline;
  private upBGL!: GPUBindGroupLayout;
  private upNear!: GPUSampler;
  private upLin!: GPUSampler;
  private upUBuf: GPUBuffer;
  private rt: GPUTexture | null = null;
  private rtView!: GPUTextureView;
  private rtW = 0;
  private rtH = 0;
  private upBG!: GPUBindGroup;
  private genBGs!: [GPUBindGroup, GPUBindGroup];
  private brickBGs!: [GPUBindGroup, GPUBindGroup];
  private renderBG!: GPUBindGroup;
  private queryBG!: GPUBindGroup;
  private qPts: GPUBuffer;
  private qOut: GPUBuffer;
  private qRead: GPUBuffer;
  private qBusy = false;
  private format: GPUTextureFormat;

  constructor(device: GPUDevice, format: GPUTextureFormat, scene: VoxelScene) {
    this.device = device;
    this.format = format;
    this.scene = scene;
    this.levels = Math.min(scene.levels, MAX_LEVELS);
    this.origins = Array.from({ length: MAX_LEVELS }, () => [0, 0, 0]);
    this.ready = new Array(MAX_LEVELS).fill(false);
    this.baseVoxel = scene.baseVoxelSize;
    const voxDepth = (n: number) => CLIP * Math.max(1, Math.min(LEVELS_PER_TEX, n));
    this.voxTexA = device.createTexture({
      size: [CLIP, CLIP, voxDepth(this.levels)], dimension: '3d', format: 'r32uint', usage: TEX,
    });
    this.voxTexB = device.createTexture({
      size: [CLIP, CLIP, voxDepth(this.levels - LEVELS_PER_TEX)], dimension: '3d', format: 'r32uint', usage: TEX,
    });
    this.brickTex = device.createTexture({
      size: [BRICKS, BRICKS, BRICKS * this.levels], dimension: '3d', format: 'r32uint', usage: TEX,
    });
    // SSDM foliage height-field texture, baked ONCE below (fixed high-res field; per-pixel
    // displacement just samples it at constant cost regardless of view distance).
    this.ssdmTex = device.createTexture({
      size: [SSDM_BAKE_N, SSDM_BAKE_N, SSDM_BAKE_N], dimension: '3d', format: 'rgba16float',
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.ssdmSamp = device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear', addressModeU: 'repeat', addressModeV: 'repeat', addressModeW: 'repeat' });
    this.ssdmBakeBuf = device.createBuffer({ size: 16, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.jobBuf = device.createBuffer({ size: JOB_STRIDE * MAX_JOBS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.uBuf = device.createBuffer({ size: this.uData.byteLength, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.qPts = device.createBuffer({ size: QUERY_POINTS * 8, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST });
    this.qOut = device.createBuffer({ size: QUERY_POINTS * 4, usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC });
    this.upUBuf = device.createBuffer({ size: 32, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.qRead = device.createBuffer({ size: QUERY_POINTS * 4, usage: GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST });
  }

  private async module(label: string, code: string): Promise<GPUShaderModule> {
    const m = this.device.createShaderModule({ label, code });
    const info = await m.getCompilationInfo();
    const errs = info.messages.filter((x) => x.type === 'error');
    for (const msg of info.messages) {
      const line = code.split('\n')[msg.lineNum - 1] ?? '';
      console[msg.type === 'error' ? 'error' : 'warn'](`[${label}] ${msg.lineNum}:${msg.linePos} ${msg.message}\n  ${line.trim()}`);
    }
    if (errs.length) throw new Error(`Shader "${label}" failed to compile: ${errs[0].message} (line ${errs[0].lineNum})`);
    return m;
  }

  async init(): Promise<void> {
    const d = this.device;
    d.pushErrorScope('validation');
    const C = GPUShaderStage.COMPUTE;
    const genBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, storageTexture: { access: 'write-only', format: 'r32uint', viewDimension: '3d' } },
      { binding: 1, visibility: C, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 } },
    ] });
    const brickBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, texture: { sampleType: 'uint', viewDimension: '3d' } },
      { binding: 1, visibility: C, storageTexture: { access: 'write-only', format: 'r32uint', viewDimension: '3d' } },
      { binding: 2, visibility: C, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 } },
    ] });
    const F = GPUShaderStage.FRAGMENT;
    const renderBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: F, buffer: { type: 'uniform' } },
      { binding: 1, visibility: F, texture: { sampleType: 'uint', viewDimension: '3d' } },
      { binding: 2, visibility: F, texture: { sampleType: 'uint', viewDimension: '3d' } },
      { binding: 3, visibility: F, texture: { sampleType: 'uint', viewDimension: '3d' } },
      { binding: 4, visibility: F, texture: { sampleType: 'float', viewDimension: '3d' } },
      { binding: 5, visibility: F, sampler: { type: 'filtering' } },
    ] });

    this.upBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: F, texture: { sampleType: 'float' } },
      { binding: 1, visibility: F, sampler: { type: 'non-filtering' } },
      { binding: 2, visibility: F, sampler: { type: 'filtering' } },
      { binding: 3, visibility: F, buffer: { type: 'uniform' } },
    ] });
    this.upNear = d.createSampler({ magFilter: 'nearest', minFilter: 'nearest' });
    this.upLin = d.createSampler({ magFilter: 'linear', minFilter: 'linear' });

    const [genM, brickM, ssdmBakeM, renderM, queryM, upM] = await Promise.all([
      this.module('generate', genWGSL(this.scene.wgsl)),
      this.module('bricks', brickWGSL),
      this.module('ssdmBake', ssdmBakeWGSL),
      this.module('render', renderWGSL),
      this.module('query', queryWGSL(this.scene.wgsl)),
      this.module('upscale', upscaleWGSL),
    ]);
    this.upPipe = await d.createRenderPipelineAsync({
      layout: d.createPipelineLayout({ bindGroupLayouts: [this.upBGL] }),
      vertex: { module: upM, entryPoint: 'vs' },
      fragment: { module: upM, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });

    this.genPipe = await d.createComputePipelineAsync({
      layout: d.createPipelineLayout({ bindGroupLayouts: [genBGL] }), compute: { module: genM, entryPoint: 'main' },
    });
    this.brickPipe = await d.createComputePipelineAsync({
      layout: d.createPipelineLayout({ bindGroupLayouts: [brickBGL] }), compute: { module: brickM, entryPoint: 'main' },
    });
    this.renderPipe = await d.createRenderPipelineAsync({
      layout: d.createPipelineLayout({ bindGroupLayouts: [renderBGL] }),
      vertex: { module: renderM, entryPoint: 'vs' },
      fragment: { module: renderM, entryPoint: 'fs', targets: [{ format: this.format }] },
      primitive: { topology: 'triangle-list' },
    });
    this.queryPipe = await d.createComputePipelineAsync({ layout: 'auto', compute: { module: queryM, entryPoint: 'main' } });

    // bake the SSDM foliage height field once (fills ssdmTex); per-frame displacement samples it.
    const ssdmBakeBGL = d.createBindGroupLayout({ entries: [
      { binding: 0, visibility: C, storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '3d' } },
      { binding: 1, visibility: C, buffer: { type: 'uniform' } },
    ] });
    this.ssdmBakePipe = await d.createComputePipelineAsync({
      layout: d.createPipelineLayout({ bindGroupLayouts: [ssdmBakeBGL] }), compute: { module: ssdmBakeM, entryPoint: 'main' } });
    const ssdmBakeBG = d.createBindGroup({ layout: ssdmBakeBGL, entries: [
      { binding: 0, resource: this.ssdmTex.createView() }, { binding: 1, resource: { buffer: this.ssdmBakeBuf } },
    ] });
    d.queue.writeBuffer(this.ssdmBakeBuf, 0, new Float32Array([SSDM_BAKE_N, SSDM_BAKE_TILE, 0, 0]));
    const bc = d.createCommandEncoder();
    const bp = bc.beginComputePass();
    bp.setPipeline(this.ssdmBakePipe); bp.setBindGroup(0, ssdmBakeBG);
    bp.dispatchWorkgroups(Math.ceil(SSDM_BAKE_N / 8), Math.ceil(SSDM_BAKE_N / 8), Math.ceil(SSDM_BAKE_N / 4));
    bp.end(); d.queue.submit([bc.finish()]);

    const viewA = this.voxTexA.createView();
    const viewB = this.voxTexB.createView();
    const brickView = this.brickTex.createView();
    const jobRes = { buffer: this.jobBuf, size: 48 };
    this.genBGs = [viewA, viewB].map((v) => d.createBindGroup({ layout: genBGL, entries: [
      { binding: 0, resource: v }, { binding: 1, resource: jobRes },
    ] })) as [GPUBindGroup, GPUBindGroup];
    this.brickBGs = [viewA, viewB].map((v) => d.createBindGroup({ layout: brickBGL, entries: [
      { binding: 0, resource: v }, { binding: 1, resource: brickView }, { binding: 2, resource: jobRes },
    ] })) as [GPUBindGroup, GPUBindGroup];
    this.renderBG = d.createBindGroup({ layout: renderBGL, entries: [
      { binding: 0, resource: { buffer: this.uBuf } }, { binding: 1, resource: viewA },
      { binding: 2, resource: brickView }, { binding: 3, resource: viewB },
      { binding: 4, resource: this.ssdmTex.createView() }, { binding: 5, resource: this.ssdmSamp },
    ] });
    this.queryBG = d.createBindGroup({ layout: this.queryPipe.getBindGroupLayout(0), entries: [
      { binding: 0, resource: { buffer: this.qPts } }, { binding: 1, resource: { buffer: this.qOut } },
    ] });
    const err = await d.popErrorScope();
    if (err) throw new Error('Pipeline setup failed: ' + err.message);
  }

  voxelSize(level: number): number { return this.baseVoxel * 2 ** level; }
  get readyLevels(): number { return this.ready.filter(Boolean).length; }
  get baseVoxelSize(): number { return this.baseVoxel; }
  get lodSize(): number { return this.lodN; }
  /** Approximate radius (m) at which the coarsest level ends. */
  get viewDistance(): number { return this.voxelSize(this.levels - 1) * (this.lodN / 2 - BRICK); }

  /**
   * Changes the finest voxel size and/or the clipmap box size (LOD distance) at runtime.
   * Every level is regenerated on the next frame (in one frame, no pipeline rebuild).
   */
  configure(opts: { baseVoxelSize?: number; lodSize?: number; ssdm?: boolean; ssdmH?: number }): void {
    if (opts.baseVoxelSize !== undefined) this.baseVoxel = opts.baseVoxelSize;
    if (opts.lodSize !== undefined) {
      const n = Math.round(opts.lodSize / LOD_STEP) * LOD_STEP;
      this.lodN = Math.min(CLIP, Math.max(LOD_MIN, n));
    }
    if (opts.ssdm !== undefined) this.ssdm = opts.ssdm;
    if (opts.ssdmH !== undefined) this.ssdmH = Math.min(4, Math.max(0, opts.ssdmH));
    this.ready.fill(false);
  }

  /** Turn SSDM on/off live (no clipmap re-stream — it's just a per-pixel flag). */
  setSsdm(v: boolean): void { this.ssdm = v; }
  /** Adjust SSDM displacement height live (no re-stream). */
  setSsdmH(v: number): void { this.ssdmH = Math.min(4, Math.max(0, v)); }
  /** Set render distance as the number of clipmap levels / max voxel size (re-streams used levels). */
  setLevels(n: number): void {
    this.levels = Math.max(1, Math.min(MAX_LEVELS, Math.round(n)));
    this.ready.fill(false);
  }

  /** Recenters every clipmap level on the camera and returns the regions that need regenerating. */
  private planJobs(cam: number[], initBudget: number): Job[] {
    const jobs: Job[] = [];
    for (let L = 0; L < this.levels; L++) {
      const vs = this.voxelSize(L);
      const N = this.lodN;
      const want = [0, 1, 2].map((i) => Math.floor(cam[i] / vs / 8) * 8 - N / 2);
      const cur = this.origins[L];
      if (!this.ready[L]) {
        this.origins[L] = want;
        if (initBudget > 0 && jobs.length < MAX_JOBS) {
          initBudget--;
          jobs.push({ level: L, min: want, size: [N, N, N] });
          this.ready[L] = true;
        }
        continue;
      }
      const dlt = want.map((w, i) => w - cur[i]);
      if (dlt.every((x) => x === 0)) continue;
      if (jobs.length + 3 > MAX_JOBS) continue; // defer to next frame
      if (dlt.some((x) => Math.abs(x) >= N)) {
        jobs.push({ level: L, min: want, size: [N, N, N] });
      } else {
        for (let a = 0; a < 3; a++) {
          if (dlt[a] === 0) continue;
          const min = [...want];
          const size = [N, N, N];
          if (dlt[a] > 0) { min[a] = cur[a] + N; size[a] = dlt[a]; } else { min[a] = want[a]; size[a] = -dlt[a]; }
          jobs.push({ level: L, min, size });
        }
      }
      this.origins[L] = want;
    }
    return jobs;
  }

  /** Encodes clipmap streaming + the final image. */
  encodeFrame(enc: GPUCommandEncoder, target: GPUTextureView, width: number, height: number,
    cam: CameraState, time: number, sunDir: number[], initBudget = 1): void {
    // Any level not yet generated (startup or after configure()) is filled in this frame.
    const jobs = this.planJobs(cam.pos, this.ready.every(Boolean) ? initBudget : this.levels);
    this.lastJobs = jobs.length;
    if (jobs.length) {
      const buf = new ArrayBuffer(jobs.length * JOB_STRIDE);
      jobs.forEach((j, k) => {
        const iv = new Int32Array(buf, k * JOB_STRIDE, 8);
        iv.set([j.min[0], j.min[1], j.min[2], j.level, j.size[0], j.size[1], j.size[2], 0]);
        new Float32Array(buf, k * JOB_STRIDE + 32, 4).set([this.voxelSize(j.level), time, this.lodN, 0]);
      });
      this.device.queue.writeBuffer(this.jobBuf, 0, buf);
      const gp = enc.beginComputePass();
      gp.setPipeline(this.genPipe);
      jobs.forEach((j, k) => {
        gp.setBindGroup(0, this.genBGs[j.level < LEVELS_PER_TEX ? 0 : 1], [k * JOB_STRIDE]);
        gp.dispatchWorkgroups(Math.ceil(j.size[0] / 8), Math.ceil(j.size[2] / 8), 1);
      });
      gp.end();
      const bp = enc.beginComputePass();
      bp.setPipeline(this.brickPipe);
      jobs.forEach((j, k) => {
        bp.setBindGroup(0, this.brickBGs[j.level < LEVELS_PER_TEX ? 0 : 1], [k * JOB_STRIDE]);
        bp.dispatchWorkgroups(Math.ceil(j.size[0] / 32), Math.ceil(j.size[1] / 32), Math.ceil(j.size[2] / 32));
      });
      bp.end();
    }

    const f = new Float32Array(this.uData);
    const iv = new Int32Array(this.uData);
    f.set([...cam.pos, 0, ...cam.forward, 0, ...cam.right, 0, ...cam.up, 0], 0);
    f.set([width, height, Math.tan(cam.fovY / 2), width / height], 16);
    f.set([sunDir[0], sunDir[1], sunDir[2], time], 20);
    f.set([this.baseVoxel, this.levels, this.scene.waterLevel ?? -1e9, this.scene.maxY], 24);
    iv.set([this.lodN, this.lodN / BRICK, this.ssdm ? 1 : 0, Math.round(this.ssdmH * 100)], 28);
    const N = this.lodN;
    for (let L = 0; L < this.levels; L++) {
      const o = this.origins[L];
      iv.set([...o, 0], 32 + L * 4);
      iv.set([...o.map((x) => ((x % N) + N) % N), 0], 32 + MAX_LEVELS * 4 + L * 4);
    }
    this.device.queue.writeBuffer(this.uBuf, 0, this.uData);

    const rp = enc.beginRenderPass({ colorAttachments: [{
      view: target, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 },
    }] });
    rp.setPipeline(this.renderPipe);
    rp.setBindGroup(0, this.renderBG);
    rp.draw(3);
    rp.end();
  }

  /** Offscreen target for rendering at internal resolution (then call upscale()). */
  renderTarget(w: number, h: number): GPUTextureView {
    if (!this.rt || this.rtW !== w || this.rtH !== h) {
      this.rt?.destroy();
      this.rt = this.device.createTexture({
        size: [w, h], format: this.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
      });
      this.rtView = this.rt.createView();
      this.rtW = w; this.rtH = h;
      this.upBG = this.device.createBindGroup({ layout: this.upBGL, entries: [
        { binding: 0, resource: this.rtView }, { binding: 1, resource: this.upNear },
        { binding: 2, resource: this.upLin }, { binding: 3, resource: { buffer: this.upUBuf } },
      ] });
    }
    return this.rtView;
  }

  /** Scales the target from renderTarget() to dst. mode: 0 nearest, 1 bilinear, 2 sharpened bilinear. */
  upscale(enc: GPUCommandEncoder, dst: GPUTextureView, dstW: number, dstH: number, mode: number): void {
    const buf = new ArrayBuffer(32);
    new Uint32Array(buf, 0, 1)[0] = mode;
    new Float32Array(buf, 8, 4).set([dstW, dstH, this.rtW, this.rtH]);
    this.device.queue.writeBuffer(this.upUBuf, 0, buf);
    const rp = enc.beginRenderPass({ colorAttachments: [{
      view: dst, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 1 },
    }] });
    rp.setPipeline(this.upPipe);
    rp.setBindGroup(0, this.upBG);
    rp.draw(3);
    rp.end();
  }

  /** Evaluates scene_height on the GPU for up to 64 points. Returns null if a query is in flight. */
  async queryHeights(points: [number, number][]): Promise<Float32Array | null> {
    if (this.qBusy) return null;
    this.qBusy = true;
    const pts = new Float32Array(QUERY_POINTS * 2);
    points.slice(0, QUERY_POINTS).forEach((p, i) => pts.set(p, i * 2));
    this.device.queue.writeBuffer(this.qPts, 0, pts);
    const enc = this.device.createCommandEncoder();
    const cp = enc.beginComputePass();
    cp.setPipeline(this.queryPipe);
    cp.setBindGroup(0, this.queryBG);
    cp.dispatchWorkgroups(1);
    cp.end();
    enc.copyBufferToBuffer(this.qOut, 0, this.qRead, 0, QUERY_POINTS * 4);
    this.device.queue.submit([enc.finish()]);
    await this.qRead.mapAsync(GPUMapMode.READ);
    const out = new Float32Array(this.qRead.getMappedRange().slice(0));
    this.qRead.unmap();
    this.qBusy = false;
    return out.subarray(0, points.length);
  }
}

export function cameraBasis(pos: [number, number, number], yaw: number, pitch: number, fovY: number): CameraState {
  const cp = Math.cos(pitch);
  const fwd: [number, number, number] = [Math.sin(yaw) * cp, Math.sin(pitch), Math.cos(yaw) * cp];
  const rl = Math.hypot(fwd[2], fwd[0]);
  const right: [number, number, number] = [fwd[2] / rl, 0, -fwd[0] / rl];
  const up: [number, number, number] = [
    fwd[1] * right[2] - fwd[2] * right[1],
    fwd[2] * right[0] - fwd[0] * right[2],
    fwd[0] * right[1] - fwd[1] * right[0],
  ];
  return { pos, forward: fwd, right, up, fovY };
}

export function sunDirection(elevation: number, azimuth: number): number[] {
  return [Math.cos(elevation) * Math.sin(azimuth), Math.sin(elevation), Math.cos(elevation) * Math.cos(azimuth)];
}
