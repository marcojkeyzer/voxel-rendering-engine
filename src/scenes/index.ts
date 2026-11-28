import type { VoxelScene } from '../engine/Scene.ts';
import { forestScene } from './forest/forestScene.ts';

/** Register scenes here; select with ?scene=<key>. */
export const scenes: Record<string, VoxelScene> = {
  forest: forestScene,
};
