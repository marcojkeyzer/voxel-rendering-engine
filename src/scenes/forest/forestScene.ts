import type { VoxelScene } from '../../engine/Scene.ts';

const WATER = 62.0;

const wgsl = /* wgsl */ `
const WATER_LEVEL: f32 = ${WATER.toFixed(1)};
const SCENE_MAX_Y: f32 = 900.0;
const TREE_CELL: f32 = 7.0;
const ROCK_CELL: f32 = 11.0;
const BUSH_CELL: f32 = 3.0;

const M_GROUND: u32 = 1u;
const M_ROCK: u32 = 2u;
const M_BARK: u32 = 3u;
const M_LEAF: u32 = 4u;
const M_GRASS: u32 = 5u;
const M_SNOW: u32 = 6u;
const M_SAND: u32 = 7u;

// ---------------------------------------------------------------- terrain
fn terrain_height(xz: vec2f) -> f32 {
  let p = xz * 0.00035;
  let w = vec2f(fbm2(p * 1.5 + vec2f(3.1, 7.7), 4), fbm2(p * 1.5 + vec2f(-5.2, 1.3), 4));
  let q = p + w * 0.4;
  let cont = fbm2(q * 0.6 + vec2f(11.0, 2.0), 4) * 0.5 + 0.5;
  var ridge = 0.0; var amp = 0.5; var prev = 1.0; var qq = q * 1.8;
  for (var i = 0; i < 6 + gZero; i++) {
    let n = 1.0 - abs(noise2(qq));
    let n2 = n * n;
    ridge += n2 * amp * prev;
    prev = n2; amp *= 0.5;
    qq = ROT2 * qq * 2.03 + vec2f(1.7, 9.2);
  }
  let mount = smoothstep(0.5, 0.8, cont);
  let hills = fbm2(xz * 0.0028 + vec2f(5.0, 5.0), 5) * 22.0;
  let detail = fbm2(xz * 0.04, 3) * 1.0;
  return 30.0 + cont * 110.0 + mount * ridge * 600.0 + hills + detail;
}

fn scene_height(xz: vec2f) -> f32 { return terrain_height(xz); }

fn terrain_normal(xz: vec2f, h: f32, e: f32) -> vec3f {
  let hx = terrain_height(xz + vec2f(e, 0.0));
  let hz = terrain_height(xz + vec2f(0.0, e));
  return normalize(vec3f(h - hx, e, h - hz));
}

fn forest_density(xz: vec2f, h: f32, steep: f32) -> f32 {
  let n = fbm2(xz * 0.0022 + vec2f(17.0, -4.0), 4) * 0.5 + 0.5;
  var d = smoothstep(0.32, 0.55, n);
  d *= 1.0 - smoothstep(0.25, 0.45, steep);
  d *= smoothstep(WATER_LEVEL + 0.8, WATER_LEVEL + 3.0, h);
  d *= 1.0 - smoothstep(340.0, 420.0, h);
  return d;
}

// ---------------------------------------------------------------- features
struct Tree { base: vec3f, height: f32, color: vec3f, crown: f32, trunkR: f32, kind: u32, phase: f32, seed: f32 }
struct Rock { c: vec3f, size: f32, scl: vec3f, seed: f32 }
struct Bush { c: vec3f, r: f32, color: vec3f, flower: f32 }

struct Column {
  h: f32, n: vec3f, steep: f32, forest: f32, grassH: f32,
  groundCol: vec3f, groundMat: u32,
  canopyH: f32, canopyCol: vec3f,
  topMax: f32,
  nt: u32, trees: array<Tree, 9>,
  nr: u32, rocks: array<Rock, 9>,
  nb: u32, bushes: array<Bush, 9>,
}

fn conifer_frac(xz: vec2f, h: f32) -> f32 {
  return clamp(mix(0.3, 1.0, smoothstep(110.0, 280.0, h)) + fbm2(xz * 0.004, 2) * 0.5, 0.0, 1.0);
}

fn make_tree(cell: vec2i) -> Tree {
  var t: Tree; t.kind = 0u;
  let hs = hash2i(cell + vec2i(1013, 7));
  let pos = (vec2f(cell) + 0.15 + 0.7 * vec2f(rndn(hs, 1u), rndn(hs, 2u))) * TREE_CELL;
  let h = terrain_height(pos);
  let n = terrain_normal(pos, h, 1.5);
  let d = forest_density(pos, h, 1.0 - n.y);
  if (rndn(hs, 0u) > d * 0.97) { return t; }
  let conifer = rndn(hs, 3u) < conifer_frac(pos, h);
  t.kind = select(2u, 1u, conifer);
  t.height = mix(9.0, 23.0, rndn(hs, 4u)) * mix(1.0, 0.65, smoothstep(260.0, 400.0, h));
  t.base = vec3f(pos.x, h - 0.4, pos.y);
  t.trunkR = 0.16 + t.height * 0.012;
  t.phase = rndn(hs, 5u);
  t.seed = rndn(hs, 6u) * 100.0;
  let v = rndn(hs, 7u);
  if (conifer) {
    t.crown = t.height * mix(0.18, 0.26, rndn(hs, 8u));
    t.color = mix(vec3f(0.035, 0.085, 0.04), vec3f(0.07, 0.12, 0.05), v);
  } else {
    t.crown = t.height * mix(0.28, 0.38, rndn(hs, 8u));
    t.color = mix(vec3f(0.07, 0.17, 0.035), vec3f(0.15, 0.22, 0.04), v);
    if (rndn(hs, 9u) < 0.06) { t.color = vec3f(0.35, 0.2, 0.04); } // early autumn
  }
  return t;
}

fn make_rock(cell: vec2i, steepHint: f32) -> Rock {
  var r: Rock; r.size = 0.0;
  let hs = hash2i(cell + vec2i(-77, 4099));
  let pos = (vec2f(cell) + 0.2 + 0.6 * vec2f(rndn(hs, 1u), rndn(hs, 2u))) * ROCK_CELL;
  let h = terrain_height(pos);
  let chance = 0.12 + steepHint * 0.6 + smoothstep(250.0, 400.0, h) * 0.3;
  if (rndn(hs, 0u) > chance || h < WATER_LEVEL - 3.0) { return r; }
  r.size = mix(0.4, 3.2, pow(rndn(hs, 3u), 2.2));
  r.c = vec3f(pos.x, h - r.size * 0.3, pos.y);
  r.scl = vec3f(mix(0.8, 1.3, rndn(hs, 4u)), mix(0.5, 0.8, rndn(hs, 5u)), mix(0.8, 1.3, rndn(hs, 6u))) * r.size;
  r.seed = rndn(hs, 7u) * 50.0;
  return r;
}

fn make_bush(cell: vec2i, forest: f32) -> Bush {
  var b: Bush; b.r = 0.0;
  let hs = hash2i(cell + vec2i(555, -31));
  let pos = (vec2f(cell) + 0.2 + 0.6 * vec2f(rndn(hs, 1u), rndn(hs, 2u))) * BUSH_CELL;
  if (rndn(hs, 0u) > 0.08 + forest * 0.35) { return b; }
  let h = terrain_height(pos);
  if (h < WATER_LEVEL + 0.5 || h > 380.0) { return b; }
  b.r = mix(0.35, 1.1, rndn(hs, 3u));
  b.c = vec3f(pos.x, h + b.r * 0.2, pos.y);
  b.color = mix(vec3f(0.05, 0.13, 0.03), vec3f(0.12, 0.2, 0.04), rndn(hs, 4u));
  b.flower = select(0.0, 1.0, rndn(hs, 5u) < 0.2);
  return b;
}

// ---------------------------------------------------------------- column context
fn scene_column(xz: vec2f, vs: f32) -> Column {
  var c: Column;
  c.h = terrain_height(xz);
  c.n = terrain_normal(xz, c.h, max(vs, 0.6));
  c.steep = 1.0 - c.n.y;
  c.forest = forest_density(xz, c.h, c.steep);

  // ground surface colour/material
  let nA = fbm2(xz * 0.05, 3);
  let nB = fbm2(xz * 0.009 + vec2f(40.0, 3.0), 3);
  let lush = clamp(0.55 + nB * 0.8, 0.0, 1.0);
  var g = mix(vec3f(0.17, 0.17, 0.05), vec3f(0.07, 0.15, 0.03), lush);
  g *= 0.85 + 0.3 * nA;
  g = mix(g, vec3f(0.09, 0.065, 0.035), c.forest * 0.75);         // forest floor
  c.groundMat = M_GROUND;
  c.grassH = (0.25 + 0.5 * lush) * (1.0 - c.forest * 0.7);
  let rockiness = smoothstep(0.28, 0.42, c.steep + nA * 0.06);
  if (rockiness > 0.5) {
    let strata = 0.5 + 0.5 * sin(c.h * 0.9 + nA * 3.0);
    g = mix(vec3f(0.21, 0.2, 0.19), vec3f(0.3, 0.28, 0.26), strata);
    c.groundMat = M_ROCK; c.grassH = 0.0;
  }
  let snowLine = 470.0 + nB * 60.0;
  if (c.h > snowLine && c.steep < 0.5) { g = vec3f(0.82, 0.85, 0.9); c.groundMat = M_SNOW; c.grassH = 0.0; }
  if (c.h < WATER_LEVEL + 1.6) { g = vec3f(0.38, 0.33, 0.24) * (0.9 + 0.2 * nA); c.groundMat = M_SAND; c.grassH = 0.0; }
  c.groundCol = g;

  // far-field forest canopy (statistical stand-in for individual trees)
  c.canopyH = 0.0;
  let cf = conifer_frac(xz, c.h);
  c.canopyCol = mix(vec3f(0.1, 0.19, 0.04), vec3f(0.05, 0.1, 0.045), cf) * 0.7;
  if (vs > 3.3) {
    let lump = select(1.0, 0.7 + 0.6 * u2f(hash2i(vec2i(floor(xz / TREE_CELL)))), vs < 14.0);
    c.canopyH = smoothstep(0.15, 0.6, c.forest) * 15.0 * lump;
  }

  var top = c.h + max(c.canopyH, c.grassH) + 0.5;
  c.nt = 0u; c.nr = 0u; c.nb = 0u;
  if (vs <= 3.3) {
    let cell = vec2i(floor(xz / TREE_CELL));
    for (var dz = -1; dz <= 1 + gZero; dz++) {
      for (var dx = -1; dx <= 1 + gZero; dx++) {
        let t = make_tree(cell + vec2i(dx, dz));
        if (t.kind != 0u) { c.trees[c.nt] = t; c.nt += 1u; top = max(top, t.base.y + t.height + 1.0); }
      }
    }
  }
  if (vs <= 1.7) {
    let cell = vec2i(floor(xz / ROCK_CELL));
    for (var dz = -1; dz <= 1 + gZero; dz++) {
      for (var dx = -1; dx <= 1 + gZero; dx++) {
        let r = make_rock(cell + vec2i(dx, dz), c.steep);
        if (r.size > 0.0) { c.rocks[c.nr] = r; c.nr += 1u; top = max(top, r.c.y + r.scl.y * 1.4); }
      }
    }
  }
  if (vs <= 0.8 && c.groundMat == M_GROUND) {
    let cell = vec2i(floor(xz / BUSH_CELL));
    for (var dz = -1; dz <= 1 + gZero; dz++) {
      for (var dx = -1; dx <= 1 + gZero; dx++) {
        let b = make_bush(cell + vec2i(dx, dz), c.forest);
        if (b.r > 0.0) { c.bushes[c.nb] = b; c.nb += 1u; top = max(top, b.c.y + b.r * 1.2); }
      }
    }
  }
  c.topMax = top;
  return c;
}

// ---------------------------------------------------------------- voxel classification
fn tree_voxel(t: Tree, p: vec3f, vs: f32, vi: vec3i) -> u32 {
  let e = vs * 0.5;
  let rel = p - t.base;
  if (rel.y < -1.0 || rel.y > t.height + e) { return 0u; }
  let dxz = length(rel.xz);
  if (dxz > t.crown * 1.45 + e + 1.0) { return 0u; }
  let ty = rel.y / t.height;

  // trunk with root flare
  let tr = t.trunkR * (1.0 - 0.65 * ty) + 0.35 * t.trunkR * exp(-rel.y * 2.5);
  if (ty < 0.9 && dxz < max(tr, e * 0.9)) {
    let bark = 0.75 + 0.5 * noise3(vec3f(p.x * 6.0, p.y * 0.8, p.z * 6.0));
    return packVoxel(vec3f(0.12, 0.085, 0.06) * bark, M_BARK);
  }

  let jit = noise3(p * 0.9 + t.seed);
  if (t.kind == 1u) {
    let y0 = t.height * 0.16;
    let yy = (rel.y - y0) / (t.height - y0);
    if (yy < 0.0 || yy > 1.0) { return 0u; }
    let tf = fract(yy * 6.5 + t.phase);
    let R = t.crown * pow(1.0 - yy, 0.9) * (0.58 + 0.55 * (1.0 - tf)) + jit * 0.35;
    if (dxz > R + e) { return 0u; }
    if (vs <= 0.25) {
      let shell = dxz > R - 0.9;
      if (shell && u2f(hash3i(vi)) > 0.62) { return 0u; }
    }
    let shade = mix(0.45, 1.05, clamp(dxz / max(R, 0.2), 0.0, 1.0)) * mix(0.85, 1.1, yy) * (0.9 + 0.2 * (1.0 - tf));
    return packVoxel(t.color * shade, M_LEAF);
  }
  let cc = t.base + vec3f(0.0, t.height * 0.64, 0.0);
  let q = (p - cc) / vec3f(1.0, 0.72, 1.0);
  let r = length(q);
  let R = t.crown * (1.0 + 0.35 * noise3(p * 0.3 + t.seed)) + jit * 0.5;
  if (r > R + e) { return 0u; }
  // inner branches
  if (vs <= 0.4 && r < R * 0.75) {
    let bd = abs(noise3(p * 0.7 + t.seed * 2.0));
    if (bd < 0.04 + e * 0.1 && ty > 0.4) { return packVoxel(vec3f(0.1, 0.075, 0.05), M_BARK); }
  }
  if (vs <= 0.25) {
    if (noise3(p * 1.4 + t.seed) < -0.15 || u2f(hash3i(vi)) > 0.72) { return 0u; }
  }
  let shade = mix(0.4, 1.05, clamp(r / max(R, 0.2), 0.0, 1.0)) * (0.85 + 0.3 * clamp(q.y / R + 0.5, 0.0, 1.0));
  return packVoxel(t.color * shade, M_LEAF);
}

fn rock_voxel(r: Rock, p: vec3f, vs: f32) -> u32 {
  let rel = p - r.c;
  let q = rel / r.scl;
  if (dot(q, q) > 2.5) { return 0u; }
  let d = (length(q) - 1.0 + 0.28 * noise3(p * (2.2 / r.size) + r.seed) + 0.08 * noise3(p * 3.0)) * r.size;
  if (d > vs * 0.5) { return 0u; }
  var col = vec3f(0.22, 0.21, 0.2) * (0.8 + 0.4 * noise3(p * 4.0));
  let moss = smoothstep(0.1, 0.5, q.y + 0.4 * noise3(p * 1.7));
  col = mix(col, vec3f(0.07, 0.11, 0.03), moss * 0.85);
  return packVoxel(col, M_ROCK);
}

fn bush_voxel(b: Bush, p: vec3f, vs: f32, vi: vec3i) -> u32 {
  let rel = (p - b.c) / vec3f(1.0, 0.75, 1.0);
  let r = length(rel);
  let R = b.r * (1.0 + 0.3 * noise3(p * 2.0));
  if (r > R + vs * 0.5 || p.y < b.c.y - b.r * 0.5) { return 0u; }
  if (vs <= 0.2 && u2f(hash3i(vi)) > 0.7) { return 0u; }
  var col = b.color * mix(0.5, 1.1, r / R);
  if (b.flower > 0.5 && r > R * 0.75 && u2f(hash3i(vi + vec3i(9))) < 0.15) { col = vec3f(0.7, 0.15, 0.25); }
  return packVoxel(col, M_LEAF);
}

fn scene_voxel(c: ptr<function, Column>, p: vec3f, vs: f32, vi: vec3i) -> u32 {
  let h = (*c).h;
  if (p.y > (*c).topMax + vs) { return 0u; }
  if (p.y < h) {
    let depth = h - p.y;
    var col = (*c).groundCol;
    var mat = (*c).groundMat;
    if (depth > 0.6 + vs && mat != M_ROCK) { col = vec3f(0.12, 0.09, 0.06); }
    if (mat == M_GROUND && (*c).grassH > 0.05 && depth < vs) { mat = M_GRASS; }
    return packVoxel(col * (0.92 + 0.16 * u2f(hash3i(vi))), mat);
  }
  for (var i = 0u; i < (*c).nt; i++) {
    let v = tree_voxel((*c).trees[i], p, vs, vi);
    if (v != 0u) { return v; }
  }
  for (var i = 0u; i < (*c).nr; i++) {
    let v = rock_voxel((*c).rocks[i], p, vs);
    if (v != 0u) { return v; }
  }
  for (var i = 0u; i < (*c).nb; i++) {
    let v = bush_voxel((*c).bushes[i], p, vs, vi);
    if (v != 0u) { return v; }
  }
  // distant forest canopy
  if ((*c).canopyH > 0.5 && p.y < h + (*c).canopyH) {
    return packVoxel((*c).canopyCol, M_LEAF);
  }
  // grass blades / tufts
  let gh = (*c).grassH;
  if (gh > 0.05 && (*c).groundMat == M_GROUND && vs <= 0.4) {
    let hb = hash2i(vi.xz);
    let dens = select(0.55, 0.22, vs > 0.25);
    if (u2f(hb) < dens) {
      let bh = gh * (0.35 + 0.65 * rndn(hb, 1u)) * select(1.0, 1.4, vs > 0.25);
      let y = p.y - h;
      if (y < bh) {
        let k = clamp(y / bh, 0.0, 1.0);
        var col = mix((*c).groundCol * 0.7, (*c).groundCol * 1.6 + vec3f(0.03, 0.04, 0.0), k);
        if (rndn(hb, 2u) < 0.025 && y + vs >= bh) {
          let fl = rndn(hb, 3u);
          col = select(select(vec3f(0.8, 0.75, 0.2), vec3f(0.75, 0.75, 0.8), fl < 0.5), vec3f(0.4, 0.15, 0.6), fl < 0.2);
        }
        return packVoxel(col, M_GRASS);
      }
    }
  }
  return 0u;
}
`;

export const forestScene: VoxelScene = {
  name: 'Wildwood — open world forest',
  wgsl,
  baseVoxelSize: 0.1,
  levels: 16,     // 0.1m → 3276.8m voxels; ~210 km radius (max: 2048 texels deep / 128)
  maxY: 900,
  waterLevel: WATER,
  spawn: [0, 0],
  sun: { elevation: 0.45, azimuth: 2.2 },
};
