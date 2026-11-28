import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);
const { genWGSL } = await import('../src/engine/shaders/generate.ts');
const { scenes } = await import('../src/scenes/index.ts');
const gpu = create([]);
const adapter = (await gpu.requestAdapter())!;
const d = await adapter.requestDevice();
let w = scenes.forest.wgsl;
const v = process.argv[2];
const kill = (s: string, r: string) => { if (!w.includes(s)) throw new Error('missing ' + s); w = w.split(s).join(r); };
if (v === 'notreesvox') kill('let v = tree_voxel((*c).trees[i], p, vs, vi);', 'let v = 0u;');
if (v === 'norockvox') kill('let v = rock_voxel((*c).rocks[i], p, vs);', 'let v = 0u;');
if (v === 'nobushvox') kill('let v = bush_voxel((*c).bushes[i], p, vs, vi);', 'let v = 0u;');
if (v === 'novox') { kill('let v = tree_voxel((*c).trees[i], p, vs, vi);', 'let v = 0u;'); kill('let v = rock_voxel((*c).rocks[i], p, vs);', 'let v = 0u;'); kill('let v = bush_voxel((*c).bushes[i], p, vs, vi);', 'let v = 0u;'); }
if (v === 'nomake') { kill('let t = make_tree(cell + vec2i(dx, dz));', 'var t: Tree;'); kill('let r = make_rock(cell + vec2i(dx, dz), c.steep);', 'var r: Rock;'); kill('let b = make_bush(cell + vec2i(dx, dz), c.forest);', 'var b: Bush;'); }
if (v === 'both') { kill('let v = tree_voxel((*c).trees[i], p, vs, vi);', 'let v = 0u;'); kill('let v = rock_voxel((*c).rocks[i], p, vs);', 'let v = 0u;'); kill('let v = bush_voxel((*c).bushes[i], p, vs, vi);', 'let v = 0u;'); kill('let t = make_tree(cell + vec2i(dx, dz));', 'var t: Tree;'); kill('let r = make_rock(cell + vec2i(dx, dz), c.steep);', 'var r: Rock;'); kill('let b = make_bush(cell + vec2i(dx, dz), c.forest);', 'var b: Bush;'); }
if (v === 'novoxcall') kill('let v = scene_voxel(&col, p, vs, vi);', 'let v = col.groundMat;');
const t = performance.now();
const m = d.createShaderModule({ code: genWGSL(w) });
await d.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: 'main' } });
console.log(v, (performance.now() - t).toFixed(0), 'ms');
process.exit(0);
