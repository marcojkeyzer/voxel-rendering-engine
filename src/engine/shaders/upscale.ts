// Fullscreen upscale of the internal-resolution frame to the canvas.
// mode: 0 = nearest, 1 = bilinear, 2 = bilinear + unsharp mask (sharpen).
export const upscaleWGSL = /* wgsl */ `
struct P { mode: u32, pad: u32, dstSize: vec2f, srcSize: vec2f }
@group(0) @binding(0) var src: texture_2d<f32>;
@group(0) @binding(1) var nearS: sampler;
@group(0) @binding(2) var linS: sampler;
@group(0) @binding(3) var<uniform> p: P;

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let q = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(q * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  let uv = fc.xy / p.dstSize;
  if (p.mode == 0u) { return textureSampleLevel(src, nearS, uv, 0.0); }
  let c = textureSampleLevel(src, linS, uv, 0.0);
  if (p.mode == 1u) { return c; }
  let o = vec2f(1.0) / p.srcSize;
  let n = (textureSampleLevel(src, linS, uv + vec2f(o.x, 0.0), 0.0)
         + textureSampleLevel(src, linS, uv - vec2f(o.x, 0.0), 0.0)
         + textureSampleLevel(src, linS, uv + vec2f(0.0, o.y), 0.0)
         + textureSampleLevel(src, linS, uv - vec2f(0.0, o.y), 0.0)) * 0.25;
  return vec4f(clamp(c.rgb + (c.rgb - n.rgb) * 0.6, vec3f(0.0), vec3f(1.0)), 1.0);
}
`;
