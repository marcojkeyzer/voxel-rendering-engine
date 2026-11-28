/**
 * A scene plugs procedural voxel content into the engine.
 *
 * `wgsl` must define:
 *   const SCENE_MAX_Y: f32;                 // nothing exists above this height
 *   struct Column { ... }                   // per-column cached context
 *   fn scene_height(xz: vec2f) -> f32;      // walkable ground height
 *   fn scene_column(xz: vec2f, vs: f32) -> Column;
 *   fn scene_voxel(c: ptr<function, Column>, p: vec3f, vs: f32, vi: vec3i) -> u32;  // packVoxel(...) or 0
 * The shared noise library (noise2/noise3/fbm2/hash*, packVoxel) is available.
 */
export interface VoxelScene {
  name: string;
  wgsl: string;
  /** Edge length (m) of a level-0 voxel. Each level doubles it. */
  baseVoxelSize: number;
  /** Number of clipmap levels (render distance ≈ baseVoxelSize * 64 * 2^(levels-1)). */
  levels: number;
  maxY: number;
  waterLevel: number | null;
  spawn: [number, number];
  /** Sun elevation/azimuth in radians. */
  sun: { elevation: number; azimuth: number };
}
