import { noiseWGSL } from './noise.ts';
import { CLIP, BRICK, BRICKS, QUERY_POINTS, LEVELS_PER_TEX } from '../constants.ts';

// Generator: one thread per voxel column. The scene builds a per-column context once
// (terrain height, nearby trees/rocks...) and then classifies every voxel in the column.
export function genWGSL(sceneWGSL: string): string {
  return noiseWGSL + sceneWGSL + /* wgsl */ `
struct Job { mn: vec4i, sz: vec4i, f: vec4f }
@group(0) @binding(0) var voxOut: texture_storage_3d<r32uint, write>;
@group(0) @binding(1) var<uniform> job: Job;

@compute @workgroup_size(8, 8, 1)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  gZero = job.sz.w;
  let g = vec2i(gid.xy);
  if (g.x >= job.sz.x || g.y >= job.sz.z) { return; }
  let L = job.mn.w;
  let vs = job.f.x;
  let N = vec3i(i32(job.f.z));  // runtime box size
  let vx = job.mn.x + g.x;
  let vz = job.mn.z + g.y;
  let xz = (vec2f(f32(vx), f32(vz)) + 0.5) * vs;
  var col = scene_column(xz, vs);
  for (var iy = 0; iy < job.sz.y; iy++) {
    let vi = vec3i(vx, job.mn.y + iy, vz);
    let p = (vec3f(vi) + 0.5) * vs;
    let v = scene_voxel(&col, p, vs, vi);
    let c = ((vi % N) + N) % N;
    textureStore(voxOut, vec3i(c.x, c.y, c.z + (L % ${LEVELS_PER_TEX}) * ${CLIP}), vec4u(v, 0u, 0u, 0u));
  }
}
`;
}

// Brick occupancy (8^3 voxels -> 1 bit) for hierarchical empty-space skipping.
export const brickWGSL = /* wgsl */ `
struct Job { mn: vec4i, sz: vec4i, f: vec4f }
@group(0) @binding(0) var vox: texture_3d<u32>;
@group(0) @binding(1) var bout: texture_storage_3d<r32uint, write>;
@group(0) @binding(2) var<uniform> job: Job;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  let nb = job.sz.xyz / ${BRICK};
  let g = vec3i(gid);
  if (any(g >= nb)) { return; }
  let L = job.mn.w;
  let NBox = vec3i(i32(job.f.z) / ${BRICK});  // bricks per box
  let N = vec3i(i32(job.f.z));
  let b = job.mn.xyz / ${BRICK} + g;
  var occ = 0u;
  for (var i = 0; i < ${BRICK * BRICK * BRICK}; i++) {
    let v = b * ${BRICK} + vec3i(i & 7, (i >> 3) & 7, i >> 6);
    let c = ((v % N) + N) % N;
    if ((textureLoad(vox, vec3i(c.x, c.y, c.z + (L % ${LEVELS_PER_TEX}) * ${CLIP}), 0).r >> 24u) != 0u) { occ = 1u; break; }
  }
  let bc = ((b % NBox) + NBox) % NBox;
  textureStore(bout, vec3i(bc.x, bc.y, bc.z + L * ${BRICKS}), vec4u(occ, 0u, 0u, 0u));
}
`;

// Height query (camera ground collision / spawn search)
export function queryWGSL(sceneWGSL: string): string {
  return noiseWGSL + sceneWGSL + /* wgsl */ `
@group(0) @binding(0) var<storage, read> pts: array<vec2f>;
@group(0) @binding(1) var<storage, read_write> outH: array<f32>;
@compute @workgroup_size(64)
fn main(@builtin(global_invocation_id) g: vec3u) {
  gZero = i32(arrayLength(&pts)) - ${QUERY_POINTS};
  if (g.x >= arrayLength(&pts)) { return; }
  outH[g.x] = scene_height(pts[g.x]);
}
`;
}
