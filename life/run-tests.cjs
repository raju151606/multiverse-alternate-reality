// Entry point for `node --test life/test/`. Node treats a folder argument as a module path and
// loads this file (via life/test/package.json "main"), which imports every *.test.mjs in life/test.
// `node --test life/test/*.test.mjs` works too and does not use this file.
const { readdirSync } = require('node:fs');
const { join } = require('node:path');
const { pathToFileURL } = require('node:url');
const dir = join(__dirname, 'test');
(async () => {
  for (const f of readdirSync(dir).filter(n => n.endsWith('.test.mjs')).sort()) await import(pathToFileURL(join(dir, f)).href);
})();
