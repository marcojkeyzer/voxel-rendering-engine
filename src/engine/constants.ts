/** Voxels per clipmap level edge (power of two). */
export const CLIP = 128;
/** Voxels per brick edge (empty-space skipping granularity). */
export const BRICK = 8;
/** Bricks per level edge. */
export const BRICKS = CLIP / BRICK;
/** Maximum supported clipmap levels (3D texture depth limit 2048 / 128). */
export const MAX_LEVELS = 16;

export const MAT = {
  EMPTY: 0, GROUND: 1, ROCK: 2, BARK: 3, LEAF: 4, GRASS: 5, SNOW: 6, SAND: 7,
} as const;

/** Max points per GPU height query. */
export const QUERY_POINTS = 64;

/** Runtime-adjustable clipmap box size (voxels per level edge). Multiples of BRICK, up to CLIP. */
export const LOD_MIN = 64;
export const LOD_STEP = BRICK;
