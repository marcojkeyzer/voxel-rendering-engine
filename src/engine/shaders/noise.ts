// Shared hashing + noise library (WGSL). Prepended to every scene/generator shader.
export const noiseWGSL = /* wgsl */ `
const ROT2 = mat2x2f(0.8, 0.6, -0.6, 0.8);
// Runtime zero (set from a uniform in each entry point). Added to loop bounds so that the
// D3D shader compilers cannot fully unroll/inline them, which otherwise takes minutes.
var<private> gZero: i32;

fn pcg(v: u32) -> u32 {
  let s = v * 747796405u + 2891336453u;
  let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u;
  return (w >> 22u) ^ w;
}
fn hash2i(p: vec2i) -> u32 { return pcg(bitcast<u32>(p.x) ^ pcg(bitcast<u32>(p.y) + 0x9E3779B9u)); }
fn hash3i(p: vec3i) -> u32 {
  return pcg(bitcast<u32>(p.x) ^ pcg(bitcast<u32>(p.y) ^ pcg(bitcast<u32>(p.z) + 0x68E31DA4u)));
}
fn u2f(h: u32) -> f32 { return f32(h >> 8u) * (1.0 / 16777216.0); }
// n-th independent random float derived from a hash
fn rndn(h: u32, n: u32) -> f32 { return u2f(pcg(h + n * 0x27D4EB2Du)); }

fn grad2(i: vec2i) -> vec2f {
  let a = u2f(hash2i(i)) * 6.2831853;
  return vec2f(cos(a), sin(a));
}
// Gradient noise, roughly [-1, 1]
fn noise2(p: vec2f) -> f32 {
  let i = vec2i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let a = dot(grad2(i), f);
  let b = dot(grad2(i + vec2i(1, 0)), f - vec2f(1.0, 0.0));
  let c = dot(grad2(i + vec2i(0, 1)), f - vec2f(0.0, 1.0));
  let d = dot(grad2(i + vec2i(1, 1)), f - vec2f(1.0, 1.0));
  return 1.4 * mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}
fn fbm2(p0: vec2f, oct: i32) -> f32 {
  var p = p0; var a = 0.5; var s = 0.0;
  for (var i = 0; i < oct + gZero; i++) {
    s += a * noise2(p);
    p = ROT2 * p * 2.02 + vec2f(13.7, 7.1);
    a *= 0.5;
  }
  return s;
}

fn grad3(i: vec3i) -> vec3f {
  let h = hash3i(i);
  return vec3f(f32(h & 255u), f32((h >> 8u) & 255u), f32((h >> 16u) & 255u)) * (1.0 / 127.5) - 1.0;
}
fn noise3(p: vec3f) -> f32 {
  let i = vec3i(floor(p));
  let f = fract(p);
  let u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  let n000 = dot(grad3(i), f);
  let n100 = dot(grad3(i + vec3i(1, 0, 0)), f - vec3f(1.0, 0.0, 0.0));
  let n010 = dot(grad3(i + vec3i(0, 1, 0)), f - vec3f(0.0, 1.0, 0.0));
  let n110 = dot(grad3(i + vec3i(1, 1, 0)), f - vec3f(1.0, 1.0, 0.0));
  let n001 = dot(grad3(i + vec3i(0, 0, 1)), f - vec3f(0.0, 0.0, 1.0));
  let n101 = dot(grad3(i + vec3i(1, 0, 1)), f - vec3f(1.0, 0.0, 1.0));
  let n011 = dot(grad3(i + vec3i(0, 1, 1)), f - vec3f(0.0, 1.0, 1.0));
  let n111 = dot(grad3(i + vec3i(1, 1, 1)), f - vec3f(1.0, 1.0, 1.0));
  let x0 = mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y);
  let x1 = mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y);
  return mix(x0, x1, u.z);
}

// Voxel packing: sqrt-encoded RGB (better dark precision) + 8-bit material (0 = empty)
fn packVoxel(c: vec3f, mat: u32) -> u32 {
  let q = vec3u(sqrt(clamp(c, vec3f(0.0), vec3f(1.0))) * 255.0 + 0.5);
  return q.x | (q.y << 8u) | (q.z << 16u) | (mat << 24u);
}
`;
