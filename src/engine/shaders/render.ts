import { CLIP, BRICK, BRICKS, MAX_LEVELS, LEVELS_PER_TEX } from '../constants.ts';
import { noiseWGSL } from './noise.ts';

// Scene-agnostic renderer: hierarchical DDA through nested clipmap levels
// (fine near the camera, doubling each level), shadows, AO, sky, water, fog.
export const renderWGSL = noiseWGSL + /* wgsl */ `
const CL: i32 = ${CLIP};    // texel slot stride per level (texture layout, fixed)
const LPT: i32 = ${LEVELS_PER_TEX};  // levels per voxel texture
const BL: i32 = ${BRICKS};  // brick slot stride per level (texture layout, fixed)
const BS: f32 = ${BRICK}.0;
const MAX_STEPS: i32 = 900;
const SHADOW_STEPS: i32 = 512;
const MAT_ROCK: u32 = 2u;
const MAT_LEAF: u32 = 4u;
const MAT_GRASS: u32 = 5u;
const MAT_SNOW: u32 = 6u;

struct U {
  camPos: vec4f, camFwd: vec4f, camRight: vec4f, camUp: vec4f,
  res: vec4f,     // width, height, tanHalfFov, aspect
  sun: vec4f,     // dir.xyz, time
  params: vec4f,  // baseVoxelSize, numLevels, waterLevel, maxY
  lod: vec4i,     // box size in voxels (N), bricks per box (N/8), 0, 0
  origins: array<vec4i, ${MAX_LEVELS}>,
  omod: array<vec4i, ${MAX_LEVELS}>,   // origin mod N per level (wrap without division)
}
@group(0) @binding(0) var<uniform> u: U;
@group(0) @binding(1) var vox: texture_3d<u32>;     // levels 0..LPT-1
@group(0) @binding(3) var voxB: texture_3d<u32>;    // levels LPT..2*LPT-1
@group(0) @binding(2) var bricks: texture_3d<u32>;

struct Hit { t: f32, vox: u32, level: i32, n: vec3f, ok: bool }
var<private> gSteps: i32;
var<private> gLimit: i32;   // step budget for the ray currently being traced

fn vsOf(L: i32) -> f32 { return u.params.x * exp2(f32(L)); }
fn inLevel(L: i32, v: vec3i) -> bool {
  let d = v - u.origins[L].xyz;
  return all(d >= vec3i(0)) && all(d < vec3i(u.lod.x));
}
// Toroidal texel index of a voxel inside the level's N-box. Equals (v mod N) without a division:
// (v - origin) is in [0, N) and origin mod N is precomputed, so one conditional subtract wraps it.
fn texVox(L: i32, v: vec3i) -> vec3i {
  let n = vec3i(u.lod.x);
  let c = v - u.origins[L].xyz + u.omod[L].xyz;
  return select(c, c - n, c >= n);
}
fn texBrick(L: i32, b: vec3i) -> vec3i {
  let n = vec3i(u.lod.y);
  // origins are multiples of BRICK, so >> 3 (arithmetic) equals / BRICK
  let c = b - (u.origins[L].xyz >> vec3u(3u)) + (u.omod[L].xyz >> vec3u(3u));
  return select(c, c - n, c >= n);
}
// Callers must check inLevel() for hits (see marchVoxels); out-of-box cells may alias.
fn voxAt(L: i32, v: vec3i) -> u32 {
  let c = texVox(L, v);
  let p = vec3i(c.x, c.y, c.z + (L % LPT) * CL);
  if (L < LPT) { return textureLoad(vox, p, 0).r; }
  return textureLoad(voxB, p, 0).r;
}
fn brickAt(L: i32, b: vec3i) -> bool {
  let nb = vec3i(u.lod.y);
  let d = b - (u.origins[L].xyz >> vec3u(3u));
  if (!(all(d >= vec3i(0)) && all(d < nb))) { return false; }
  let c = texBrick(L, b);
  return textureLoad(bricks, vec3i(c.x, c.y, c.z + L * BL), 0).r != 0u;
}
fn occ(L: i32, v: vec3i) -> f32 {
  if (!inLevel(L, v)) { return 0.0; }
  return select(0.0, 1.0, (voxAt(L, v) >> 24u) != 0u);
}

// ---- SSDM: screen-space per-pixel depth displacement of far foliage (experiment) ----
// The ray-march stops at the first occupied voxel, so a coarse far leaf voxel is a hollow
// shell — it can't show THICK dense foliage at long range. SSDM per-pixel displaces the hit
// into a high-frequency leaf-cluster depth field, giving layered, solid-looking foliage out
// to very long view distances without voxel-per-leaf cost. Enabled with ?ssdm=1.
// SSDM in its final form: per-pixel relief detail on ALL foliage (every level, leaf + grass).
// The "very high-resolution texture" is a coherent leaf-cluster field evaluated per-pixel, at a
// level-aware frequency — so up close it reads as crisp leaf detail (not grain), and far it stays
// low-frequency enough to read as clean canopy (no fuzz). A y-up relief normal keeps foliage lit
// by sky/sun (no darkening); a deeper band only kicks in on coarse leaves for thickness.

// Coherent leaf-cluster detail at frequency k (k = features-per-voxel).
fn ssdmK(p: vec3f, k: f32) -> f32 {
  let a = noise3(p * k) * 0.5 + 0.5;
  let b = noise3(p * k * 2.5 + vec3f(7.3, 13.1, 5.7)) * 0.5 + 0.5;
  let c = noise3(p * k * 5.0 + vec3f(21.7, 8.1, 3.3)) * 0.5 + 0.5;
  return clamp(a * 0.5 + b * 0.32 + c * 0.18, 0.0, 1.0);
}

fn ssdmDisplace(ro: vec3f, rd: vec3f, h: Hit) -> Hit {
  let L = h.level;
  let p0 = ro + rd * h.t;
  let vs = vsOf(L);
  let hAmp = clamp(f32(u.lod.w) * 0.01, 0.0, 4.0);   // adjustable displacement height
  var outh = h;
  if (hAmp < 1e-3) { return outh; }

  // constant-texel-density height texture (the 'very high-res texture'): frequency follows the
  // per-pixel world footprint so it's crisp up close and mips cleanly with distance.
  let texels = u.res.x / u.res.z;
  let k = clamp(0.5 * texels / max(h.t, 0.5), 0.35, 26.0);

  // base outward surface normal
  let n = normalize(select(vec3f(0.0, 1.0, 0.0), h.n, dot(h.n, h.n) > 0.5));

  // world-space displacement amplitude (how far features push OUT from the surface)
  let amp = clamp(vs * 0.35, 0.2, 6.0) * hAmp;

  // ---- TRUE displacement: march the view ray toward the camera through the height field and
  //      move the actual Hit.t to where the ray exits the displaced solid. This genuinely pushes
  //      the surface out, so silhouettes, occlusion, depth and shadows all follow it.
  let cosN = max(dot(-rd, n), 1e-4);
  let tLo = max(max(h.t - amp / cosN, h.t * 0.5), 0.0);
  let STEPS = 28;
  let stepT = (h.t - tLo) / f32(STEPS);
  var tHit = h.t;
  var lo = h.t;          // last sample still inside the displaced solid
  var found = false;
  for (var i = 1; i <= STEPS; i++) {
    let t = h.t - stepT * f32(i);
    let p = ro + rd * t;
    let rayH = max(dot(p - p0, n), 0.0);          // height above base plane, outward
    let surfH = amp * ssdmK(p, k);                // displaced surface height at this point
    if (rayH >= surfH) {                          // ray has exited the bump: it's the surface
      tHit = t; found = true; break;
    }
    lo = t;
  }
  if (found) {
    // binary refine the crossing between lo (inside) and tHit (outside)
    var hi = tHit;
    for (var r = 0; r < 8; r++) {
      let md = (lo + hi) * 0.5;
      let p = ro + rd * md;
      let inS = max(dot(p - p0, n), 0.0) < amp * ssdmK(p, k);
      if (inS) { lo = md; } else { hi = md; }
    }
    tHit = (lo + hi) * 0.5;
    outh.t = tHit;
  }

  // relief normal from the height field in tangent space (matches the displaced surface).
  let q = ro + rd * outh.t;
  var T = cross(n, vec3f(0.0, 1.0, 0.0));
  if (dot(T, T) < 1e-4) { T = cross(n, vec3f(1.0, 0.0, 0.0)); }
  T = normalize(T);
  let B = cross(n, T);
  let e = min(max(vs, 0.25) * 0.5, h.t * 0.01 + 0.15);
  let dT = ssdmK(q + T * e, k) - ssdmK(q - T * e, k);
  let dB = ssdmK(q + B * e, k) - ssdmK(q - B * e, k);
  let slope = amp / max(e, 1e-4);
  outh.n = normalize(n - T * dT * slope - B * dB * slope);

  return outh;   // albedo is the original leaf colour; the displacement itself is the detail
}

fn marchVoxels(ro: vec3f, rd: vec3f, invd: vec3f, t0: f32, t1: f32, L: i32, nIn: vec3f) -> Hit {
  var h: Hit; h.ok = false;
  let vs = vsOf(L);
  let p = ro + rd * (t0 + vs * 1e-3);
  var cell = vec3i(floor(p / vs));
  let st = vec3i(sign(rd));
  let tD = abs(vec3f(vs) * invd);
  var tN = ((vec3f(cell) + step(vec3f(0.0), rd)) * vs - ro) * invd;
  var t = t0;
  var n = nIn;
  loop {
    if (t >= t1 || gSteps >= gLimit) { break; }
    gSteps += 1;
    let v = voxAt(L, cell);
    // inLevel guards against wrapped (toroidal) reads: a cell outside this level's box
    // would otherwise return whatever voxel happens to live at the same texel.
    if ((v >> 24u) != 0u && inLevel(L, cell) && bandAccept(L, cell)) { h.ok = true; h.t = t; h.vox = v; h.level = L; h.n = n; return h; }
    if (tN.x < tN.y && tN.x < tN.z) { cell.x += st.x; t = tN.x; tN.x += tD.x; n = vec3f(-f32(st.x), 0.0, 0.0); }
    else if (tN.y < tN.z) { cell.y += st.y; t = tN.y; tN.y += tD.y; n = vec3f(0.0, -f32(st.y), 0.0); }
    else { cell.z += st.z; t = tN.z; tN.z += tD.z; n = vec3f(0.0, 0.0, -f32(st.z)); }
  }
  return h;
}

fn marchLevel(ro: vec3f, rd: vec3f, invd: vec3f, t0: f32, t1: f32, L: i32) -> Hit {
  var h: Hit; h.ok = false;
  let bs = vsOf(L) * BS;
  let p = ro + rd * (t0 + bs * 1e-4);
  var cell = vec3i(floor(p / bs));
  let st = vec3i(sign(rd));
  let tD = abs(vec3f(bs) * invd);
  var tN = ((vec3f(cell) + step(vec3f(0.0), rd)) * bs - ro) * invd;
  var t = t0;
  var n = vec3f(0.0);
  loop {
    if (t >= t1 || gSteps >= gLimit) { break; }
    gSteps += 1;
    if (brickAt(L, cell)) {
      let te = min(min(tN.x, min(tN.y, tN.z)), t1);
      let r = marchVoxels(ro, rd, invd, t, te, L, n);
      if (r.ok) { return r; }
    }
    if (tN.x < tN.y && tN.x < tN.z) { cell.x += st.x; t = tN.x; tN.x += tD.x; n = vec3f(-f32(st.x), 0.0, 0.0); }
    else if (tN.y < tN.z) { cell.y += st.y; t = tN.y; tN.y += tD.y; n = vec3f(0.0, -f32(st.y), 0.0); }
    else { cell.z += st.z; t = tN.z; tN.z += tD.z; n = vec3f(0.0, 0.0, -f32(st.z)); }
  }
  return h;
}

// Blend band: the outer quarter of each level's box dithers out, so the next coarser level
// takes over gradually instead of ending in a hard square.
const BAND_FRAC: f32 = 0.25;

// Level L owns the shell between spheres of radius R(L-1)*(1-BAND) and R(L), centred on the camera.
// R(L) = (N/2 - BRICK) * voxelSize: the sphere always lies inside the level's stored box, because
// the box origin snaps to BRICK voxels (camera offset inside the box is in [N/2, N/2 + BRICK)).
fn sphereR(L: i32) -> f32 { return (f32(u.lod.x) * 0.5 - BS) * vsOf(L); }

// Blend band: near the outer edge of a level's sphere, voxels are kept with probability falling
// to 0 at R, so the next coarser level fills in. Keyed to world distance and a world-fixed hash,
// so the pattern only dissolves as the camera moves, never jumps.
fn bandAccept(L: i32, cell: vec3i) -> bool {
  let vs = vsOf(L);
  let R = sphereR(L);
  let d = length((vec3f(cell) + 0.5) * vs - u.camPos.xyz);
  let p = clamp((R - d) / (R * BAND_FRAC), 0.0, 1.0);
  if (p >= 1.0) { return true; }
  return u2f(hash3i(cell + vec3i(L * 7919))) < p;
}

// [t0, t1] of a ray inside the sphere (centre c, radius r); empty if it misses
fn sphereRange(ro: vec3f, rd: vec3f, c: vec3f, r: f32) -> vec2f {
  let oc = ro - c;
  let b = dot(oc, rd);
  let w = oc - b * rd;          // closest-approach offset: numerically stable form
  let h = r * r - dot(w, w);
  if (h < 0.0) { return vec2f(1e30, -1e30); }
  let s = sqrt(h);
  return vec2f(-b - s, -b + s);
}

// [tn, tf] of a ray inside the box [lo, hi] (world units)
fn slab(lo: vec3f, hi: vec3f, ro: vec3f, invd: vec3f) -> vec2f {
  let ta = (lo - ro) * invd;
  let tb = (hi - ro) * invd;
  let tn = max(max(min(ta.x, tb.x), min(ta.y, tb.y)), min(ta.z, tb.z));
  let tf = min(min(max(ta.x, tb.x), max(ta.y, tb.y)), max(ta.z, tb.z));
  return vec2f(tn, tf);
}

// Nearest hit over the clipmap. Each level searches its shell (box and sphere intersection),
// minus the inner core owned by the finer level, and only closer than the best hit so far.
fn trace(ro: vec3f, rd: vec3f, tMin: f32, tMax: f32, L0: i32) -> Hit {
  var best: Hit;
  best.ok = false;
  best.t = tMax;
  let invd = 1.0 / rd;
  let nL = i32(u.params.y);
  let cam = u.camPos.xyz;
  for (var L = L0; L < nL; L++) {
    let vs = vsOf(L);
    let o = vec3f(u.origins[L].xyz);
    let n = f32(u.lod.x);
    let box = slab(o * vs, (o + n) * vs, ro, invd);
    let sph = sphereRange(ro, rd, cam, sphereR(L));
    let lo = max(max(tMin, box.x), sph.x);
    let hi = min(min(box.y, sph.y), best.t);
    if (hi <= lo) { continue; }
    // inner core of the finer level (empty for the first level searched)
    var core = vec2f(1e30, -1e30);
    if (L > L0) { core = sphereRange(ro, rd, cam, sphereR(L - 1) * (1.0 - BAND_FRAC)); }
    // shell = [lo, core entry] and [core exit, hi]
    for (var k = 0; k < 2; k++) {
      if (L == L0 && k == 1) { break; }
      var a = lo;
      var b = hi;
      if (k == 0) { b = min(hi, core.x); } else { a = max(lo, core.y); }
      if (b > a) {
        let r = marchLevel(ro, rd, invd, a, b, L);
        if (r.ok && r.t < best.t) { best = r; }
      }
    }
  }
  return best;
}

fn fixDir(d: vec3f) -> vec3f {
  var r = d;
  if (abs(r.x) < 1e-5) { r.x = 1e-5; }
  if (abs(r.y) < 1e-5) { r.y = 1e-5; }
  if (abs(r.z) < 1e-5) { r.z = 1e-5; }
  return r;
}

// ---------------------------------------------------------------- lighting
fn sunColor() -> vec3f {
  let sy = u.sun.y;
  let warm = mix(vec3f(1.0, 0.42, 0.14), vec3f(1.0, 0.94, 0.86), smoothstep(0.0, 0.45, sy));
  return warm * 3.2 * smoothstep(-0.04, 0.06, sy);
}

fn skyBase(rd: vec3f) -> vec3f {
  let sy = u.sun.y;
  let y = clamp(rd.y, 0.0, 1.0);
  let zen = vec3f(0.16, 0.33, 0.72);
  var hor = vec3f(0.62, 0.74, 0.88);
  hor = mix(hor, vec3f(0.98, 0.58, 0.32), (1.0 - smoothstep(0.0, 0.35, sy)) * 0.75);
  var col = mix(hor, zen, pow(y, 0.45));
  let mu = max(dot(rd, u.sun.xyz), 0.0);
  col += sunColor() * (0.06 * pow(mu, 4.0) + 0.22 * pow(mu, 48.0));
  col *= 0.05 + 0.95 * smoothstep(-0.25, 0.08, sy);
  if (rd.y < 0.0) { col *= mix(1.0, 0.55, clamp(-rd.y * 3.0, 0.0, 1.0)); }
  return col * 1.15;
}

fn sky(ro: vec3f, rd: vec3f, sunDisk: bool) -> vec3f {
  var col = skyBase(rd);
  if (rd.y > 0.0) {
    // cloud layer
    let tc = (2600.0 - ro.y) / rd.y;
    let cp = (ro.xz + rd.xz * tc) * 0.00025 + vec2f(u.sun.w * 0.004, u.sun.w * 0.002);
    let c = fbm2(cp, 6) * 0.5 + 0.5;
    let cover = smoothstep(0.48, 0.75, c) * smoothstep(0.0, 0.12, rd.y);
    let lit = mix(vec3f(0.55, 0.6, 0.68), vec3f(1.0), smoothstep(0.45, 0.8, c)) * (0.35 + 0.65 * sunColor() / 3.2);
    col = mix(col, lit * 1.25, cover * 0.85);
    if (sunDisk) {
      let mu = dot(rd, u.sun.xyz);
      col += sunColor() * 18.0 * smoothstep(0.99985, 0.99995, mu) * (1.0 - cover);
    }
  }
  return col;
}

fn applyFog(col: vec3f, ro: vec3f, rd: vec3f, t: f32) -> vec3f {
  let a = 0.00022;
  let b = 0.0022;
  var fogAmt: f32;
  if (abs(rd.y) < 1e-4) { fogAmt = a * exp(-ro.y * b) * t; }
  else { fogAmt = a * exp(-ro.y * b) * (1.0 - exp(-t * rd.y * b)) / (rd.y * b); }
  fogAmt = 1.0 - exp(-max(fogAmt, 0.0));
  let mu = max(dot(rd, u.sun.xyz), 0.0);
  let fogCol = skyBase(normalize(vec3f(rd.x, 0.03, rd.z))) + sunColor() * 0.12 * pow(mu, 8.0);
  return mix(col, fogCol, fogAmt);
}

fn domAxis(d: vec3f) -> vec3f {
  let a = abs(d);
  if (a.x > a.y && a.x > a.z) { return vec3f(sign(d.x), 0.0, 0.0); }
  if (a.y > a.z) { return vec3f(0.0, sign(d.y), 0.0); }
  return vec3f(0.0, 0.0, sign(d.z));
}

fn shade(ro: vec3f, rd: vec3f, h: Hit) -> vec3f {
  let L = h.level;
  let nL = i32(u.params.y);
  let vs = vsOf(L);
  let p = ro + rd * h.t;
  var faceN = h.n;
  if (dot(faceN, faceN) < 0.5) { faceN = -domAxis(rd); }
  let cell = vec3i(floor((p - faceN * 0.5 * vs) / vs));
  let mat = h.vox >> 24u;

  // smooth normal + cavity from the 6 face neighbours (was 26 samples; the gradient is the
  // same direction, and the cavity count is rescaled to the old 26-sample range)
  let oxp = occ(L, cell + vec3i(1, 0, 0));
  let oxm = occ(L, cell - vec3i(1, 0, 0));
  let oyp = occ(L, cell + vec3i(0, 1, 0));
  let oym = occ(L, cell - vec3i(0, 1, 0));
  let ozp = occ(L, cell + vec3i(0, 0, 1));
  let ozm = occ(L, cell - vec3i(0, 0, 1));
  let g = vec3f(oxm - oxp, oym - oyp, ozm - ozp);
  let cnt = (oxp + oxm + oyp + oym + ozp + ozm) * (26.0 / 6.0);
  var n = faceN;
  if (length(g) > 0.5) {
    n = normalize(mix(faceN, normalize(g), select(0.7, 0.4, mat == MAT_LEAF)));
  }
  if (dot(n, -rd) < 0.0) { n = normalize(n + faceN); }
  var ao = clamp(1.25 - cnt / 20.0, 0.35, 1.0);

  // large-scale occlusion from coarser levels
  for (var k = 1; k <= 3; k++) {
    let L2 = min(L + k, nL - 1);
    let vs2 = vsOf(L2);
    let s = vec3i(floor((p + n * vs2 * 0.9) / vs2));
    ao *= 1.0 - 0.22 * occ(L2, s);
  }

  let c8 = vec3f(f32(h.vox & 255u), f32((h.vox >> 8u) & 255u), f32((h.vox >> 16u) & 255u)) / 255.0;
  let albedo = c8 * c8;
  let ld = u.sun.xyz;
  let sunC = sunColor();

  // shadow ray (own step budget)
  // Shadow ray only where it can matter: lit side of a surface, or materials that
  // transmit/reflect light regardless of the normal (foliage, grass, rock/snow specular).
  let ndl = dot(n, ld);
  let needShadow = ndl > 0.0 || mat == MAT_LEAF || mat == MAT_GRASS || mat == MAT_ROCK || mat == MAT_SNOW;
  var shadow = 0.0;
  if (ld.y > -0.05 && needShadow) {
    gSteps = 0;
    gLimit = SHADOW_STEPS;
    let sp = p + faceN * vs * 0.51 + n * vs * 0.3;
    let tMax = max((u.params.w - sp.y) / max(ld.y, 0.02), 0.0);
    let sh = trace(sp, fixDir(ld), 0.0, tMax, L);
    // ran out of steps: unknown occlusion, use half shadow instead of a random lit/dark pixel
    let truncated = !sh.ok && gSteps >= SHADOW_STEPS;
    shadow = select(select(1.0, 0.5, truncated), 0.0, sh.ok);
  }

  var diff = max(ndl, 0.0);
  if (mat == MAT_LEAF || mat == MAT_GRASS) { diff = max((ndl + 0.45) / 1.45, 0.0); }
  let skyC = skyBase(vec3f(0.0, 1.0, 0.0)) * 0.55 + skyBase(normalize(vec3f(ld.x, 0.3, ld.z))) * 0.25;
  let skyL = skyC * ao * (0.55 + 0.45 * n.y);
  let bounce = vec3f(0.18, 0.2, 0.12) * sunC * 0.06 * (0.5 - 0.5 * n.y) * ao;
  var col = albedo * (sunC * diff * shadow + skyL + bounce);

  // foliage transmission when looking toward the sun
  if (mat == MAT_LEAF || mat == MAT_GRASS) {
    let tr = pow(max(dot(rd, ld), 0.0), 4.0);
    col += albedo * vec3f(1.1, 1.3, 0.6) * sunC * tr * 0.35 * (0.3 + 0.7 * shadow) * ao;
  }
  // specular for rock/snow
  if (mat == MAT_ROCK || mat == MAT_SNOW) {
    let hv = normalize(ld - rd);
    let sp = pow(max(dot(n, hv), 0.0), select(24.0, 64.0, mat == MAT_SNOW)) * select(0.05, 0.25, mat == MAT_SNOW);
    col += sunC * sp * shadow;
  }
  return col;
}

fn waterH(xz: vec2f, t: f32) -> f32 {
  return noise2(xz * 0.12 + vec2f(t * 0.25, t * 0.17)) * 0.5
       + noise2(xz * 0.55 - vec2f(t * 0.45, -t * 0.35)) * 0.18
       + noise2(xz * 2.3 + vec2f(t * 0.9, t * 0.6)) * 0.05;
}

fn shadeWater(ro: vec3f, rd: vec3f, tw: f32, under: vec3f, depthT: f32) -> vec3f {
  let p = ro + rd * tw;
  let tm = u.sun.w;
  let amp = 1.0 / (1.0 + tw * 0.015);
  let e = 0.08;
  let h0 = waterH(p.xz, tm);
  let hx = waterH(p.xz + vec2f(e, 0.0), tm);
  let hz = waterH(p.xz + vec2f(0.0, e), tm);
  let n = normalize(vec3f(-(hx - h0) / e * amp, 1.0, -(hz - h0) / e * amp));
  let r = reflect(rd, n);
  let fres = 0.02 + 0.98 * pow(1.0 - max(dot(-rd, n), 0.0), 5.0);
  let refl = sky(p, vec3f(r.x, abs(r.y), r.z), false);
  let depth = max(depthT - tw, 0.0);
  let absorb = exp(-depth * vec3f(0.45, 0.12, 0.08));
  let deep = vec3f(0.01, 0.035, 0.04) * (skyBase(vec3f(0.0, 1.0, 0.0)) + sunColor() * 0.2);
  let refr = mix(deep, under, absorb);
  var col = mix(refr, refl, fres);
  let hv = normalize(u.sun.xyz - rd);
  col += sunColor() * pow(max(dot(n, hv), 0.0), 400.0) * 4.0;
  return col;
}

fn aces(x: vec3f) -> vec3f {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
}

@vertex
fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return vec4f(p * 2.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fs(@builtin(position) fc: vec4f) -> @location(0) vec4f {
  gZero = select(0, 1, u.params.x < 0.0);
  let res = u.res.xy;
  let ndc = vec2f(fc.x / res.x * 2.0 - 1.0, 1.0 - fc.y / res.y * 2.0);
  let rd = fixDir(normalize(u.camFwd.xyz + u.camRight.xyz * ndc.x * u.res.z * u.res.w + u.camUp.xyz * ndc.y * u.res.z));
  let ro = u.camPos.xyz;

  var tMax = 1e7;
  if (rd.y > 0.0) { tMax = max((u.params.w - ro.y) / rd.y, 0.0); }
  gSteps = 0;
  gLimit = MAX_STEPS;
  var h = trace(ro, rd, 0.0, tMax, 0);
  if (i32(u.lod.z) == 1 && h.ok && ((h.vox >> 24u) == MAT_LEAF || (h.vox >> 24u) == MAT_GRASS)) {
    h = ssdmDisplace(ro, rd, h);
  }

  var col: vec3f;
  var tHit = 1e9;
  if (h.ok) { tHit = h.t; col = shade(ro, rd, h); }
  else { col = sky(ro, rd, true); }

  let wl = u.params.z;
  if (rd.y < 0.0 && ro.y > wl) {
    let tw = (wl - ro.y) / rd.y;
    if (tw < tHit) {
      var under = col;
      if (!h.ok) { under = vec3f(0.0); }
      col = shadeWater(ro, rd, tw, under, select(tw + 50.0, tHit, h.ok));
      tHit = tw;
    }
  }
  if (tHit < 1e8) { col = applyFog(col, ro, rd, tHit); }

  var outc = pow(aces(col * 0.9), vec3f(1.0 / 2.2));
  outc += (u2f(hash2i(vec2i(fc.xy))) - 0.5) / 255.0;
  return vec4f(outc, 1.0);
}
`;
