import { noiseWGSL } from './noise.ts';

// SSDM bake: fills a 3D foliage height field ONCE at startup into a GPU texture.
// This is the "very high resolution texture" — generated once, then every fragment just
// samples it (fixed cost, independent of view distance). The field tiles in world space.
export const SSDM_BAKE_N = 128;   // texture edge (voxels); 128^3 rgba16float ≈ 16 MB
export const SSDM_BAKE_TILE = 24.0;  // world metres the texture wraps over (repeat tile)

export const ssdmBakeWGSL = noiseWGSL + /* wgsl */ `
@group(0) @binding(0) var outH: texture_storage_3d<rgba16float, write>;
@group(0) @binding(1) var<uniform> job: vec4f;   // N (edge), tileSize, 0, 0

@compute @workgroup_size(8, 8, 4)
fn main(@builtin(global_invocation_id) g: vec3u) {
  gZero = 0;
  let N = i32(job.x);
  if (any(vec3i(g) >= vec3i(N, N, N))) { return; }
  let u = (vec3f(g) + 0.5) / job.x;
  let a = noise3(u * 6.0) * 0.5 + 0.5;
  let b = noise3(u * 14.0 + vec3f(7.3, 13.1, 5.7)) * 0.5 + 0.5;
  let c = noise3(u * 24.0 + vec3f(21.7, 8.1, 3.3)) * 0.5 + 0.5;
  let v = clamp(a * 0.5 + b * 0.32 + c * 0.18, 0.0, 1.0);
  textureStore(outH, vec3i(g), vec4f(v));
}
`;