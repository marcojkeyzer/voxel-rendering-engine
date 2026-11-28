import { create, globals } from 'webgpu';
Object.assign(globalThis, globals);
const { genWGSL, brickWGSL, queryWGSL } = await import('../src/engine/shaders/generate.ts');
const { renderWGSL } = await import('../src/engine/shaders/render.ts');
const { scenes } = await import('../src/scenes/index.ts');
const gpu = create(process.env.DXC ? ['enable-dawn-features=use_dxc'] : []);
const adapter = (await gpu.requestAdapter())!;
const d = await adapter.requestDevice();
const w = scenes.forest.wgsl;
const which = process.argv[2];
const mods: Record<string, [string, string]> = {
  generate: [genWGSL(w), 'main'], bricks: [brickWGSL, 'main'], query: [queryWGSL(w), 'main'], render: [renderWGSL, 'fs'],
};
for (const [k, [code, ep]] of Object.entries(mods)) {
  if (which && which !== k) continue;
  const t = performance.now();
  const m = d.createShaderModule({ code });
  if (k === 'render') await d.createRenderPipelineAsync({ layout: 'auto', vertex: { module: m, entryPoint: 'vs' }, fragment: { module: m, entryPoint: 'fs', targets: [{ format: 'rgba8unorm' }] } });
  else await d.createComputePipelineAsync({ layout: 'auto', compute: { module: m, entryPoint: ep } });
  console.log(k, (performance.now() - t).toFixed(0), 'ms');
}
process.exit(0);
