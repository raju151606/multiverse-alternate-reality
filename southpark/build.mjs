// Build the game into a static folder: index.html + main.js + assets/ (KTX2 textures, GLB models, wasm).
// Output: dist/ (or $SP_OUT). Serve it with any static server (see tools/serve.mjs).
import { build } from 'esbuild';
import { readFile, writeFile, cp, mkdir, rm, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
const here = new URL('./', import.meta.url).pathname;
const out = process.env.SP_OUT || join(here, 'dist');
await rm(out, { recursive: true, force: true });
await mkdir(out, { recursive: true });
// Rapier's compat build inlines its wasm as ~4 MB of base64. Strip it and load the .wasm file as an asset
// instead (streaming compile, cacheable, 1.2 MB gz). main.mjs sets globalThis.__RAPIER_WASM_URL__.
const rapierWasmPlugin = {
  name: 'rapier-external-wasm',
  setup(b) {
    b.onLoad({ filter: /rapier3d-compat[\\/]dist[\\/]rapier\.mjs$/ }, async args => {
      const src = await readFile(args.path, 'utf8');
      const re = /[A-Za-z_$][\w$]*\.toByteArray\("[A-Za-z0-9+/=]{100000,}"\)\.buffer/;
      if (!re.test(src)) throw new Error('rapier wasm literal not found: update build.mjs plugin');
      return { contents: src.replace(re, 'globalThis.__RAPIER_WASM_URL__'), loader: 'js' };
    });
  },
};
// Add-ons (KTX2Loader, GLTFLoader, BufferGeometryUtils) import bare 'three'. Point exactly 'three' at the WebGPU
// build so three ships once (esbuild's alias is a prefix match and would break 'three/tsl').
const threeWebgpuPlugin = {
  name: 'three-webgpu-only',
  setup(b) { b.onResolve({ filter: /^three$/ }, () => ({ path: join(here, 'node_modules/three/build/three.webgpu.js') })); },
};
await mkdir(join(out, 'assets'), { recursive: true });
await cp(join(here, 'node_modules/@dimforge/rapier3d-compat/dist/rapier_wasm3d_bg.wasm'), join(out, 'assets/rapier.wasm'));
const res = await build({
  plugins: [rapierWasmPlugin, threeWebgpuPlugin],
  entryPoints: [join(here, 'src/view/main.mjs')],
  bundle: true, minify: true, format: 'esm', target: 'es2022', outfile: join(out, 'main.js'),
  legalComments: 'none', metafile: true, define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});
// the game layer (src/game, with the life simulation from ../life) ships as its own file, loaded by main.js
const gameRes = await build({
  entryPoints: [join(here, 'src/game/index.mjs')],
  bundle: true, minify: true, format: 'esm', target: 'es2022', outfile: join(out, 'game.js'),
  legalComments: 'none', metafile: true, logLevel: 'warning',
});
void gameRes;
const shell = await readFile(join(here, 'shell.html'), 'utf8');
await writeFile(join(out, 'index.html'), shell.replace('<script>/* GAME_CODE */</script>', '<script type="module" src="main.js"></script>'));
await cp(join(here, 'public'), out, { recursive: true });
async function size(dir) { let t = 0; for (const e of await readdir(dir, { withFileTypes: true })) t += e.isDirectory() ? await size(join(dir, e.name)) : (await stat(join(dir, e.name))).size; return t; }
const js = (await stat(join(out, 'main.js'))).size;
const { gzipSync } = await import('node:zlib');
const jsGz = gzipSync(await readFile(join(out, 'main.js'))).length;
const total = await size(out);
const gameGz = gzipSync(await readFile(join(out, 'game.js'))).length;
console.log(`built ${out}: main.js ${(js / 1024).toFixed(0)} KB (${(jsGz / 1024).toFixed(0)} KB gz), game.js ${(gameGz / 1024).toFixed(0)} KB gz, total ${(total / 1024 / 1024).toFixed(2)} MB`);
if (process.env.SP_META) await writeFile(process.env.SP_META, JSON.stringify(res.metafile));
