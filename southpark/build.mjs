// Bundle src/view/main.mjs (+ sim + three) into one self-contained HTML file.
import { build } from 'esbuild';
import { readFile, writeFile, stat } from 'node:fs/promises';
const here = new URL('./', import.meta.url);
const out = process.env.SP_OUT ? new URL('file://' + process.env.SP_OUT) : new URL('../SouthPark2000.html', here);
const res = await build({
  entryPoints: [new URL('src/view/main.mjs', here).pathname],
  bundle: true, minify: true, format: 'iife', target: 'es2020', write: false, legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
});
const js = res.outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const shell = await readFile(new URL('shell.html', here), 'utf8');
await writeFile(out, shell.replace('/* GAME_CODE */', () => js));
const { size } = await stat(out);
console.log(`${out.pathname.split('/').pop()} ${(size / 1024).toFixed(0)} KB`);
