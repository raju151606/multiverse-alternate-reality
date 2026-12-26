// TEXTURES builder: download the Poly Haven CC0 sets listed in tools/texture-sets.mjs into
// assets-src/polyhaven/<id>/ (gitignored cache). Idempotent: files already present with the md5 from files.json are
// skipped; pack-textures.mjs records those md5s in the manifest (sets.<id>.source).
// Only the sets we ship are fetched (no bulk scraping). Uses curl so the system proxy applies.
// Usage: node tools/fetch-textures.mjs
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { SETS, MAPS } from './texture-sets.mjs';
const root = join(new URL('..', import.meta.url).pathname, 'assets-src/polyhaven');
const get = url => execFileSync('curl', ['-sSfL', '--retry', '3', '-m', '180', url], { maxBuffer: 1 << 28 });
const exists = p => stat(p).then(() => true, () => false);
for (const s of SETS) {
  const dir = join(root, s.id);
  await mkdir(dir, { recursive: true });
  for (const [f, url] of [['info.json', `https://api.polyhaven.com/info/${s.id}`], ['files.json', `https://api.polyhaven.com/files/${s.id}`]])
    if (!(await exists(join(dir, f)))) await writeFile(join(dir, f), get(url));
  const files = JSON.parse(await readFile(join(dir, 'files.json'), 'utf8'));
  for (const [key, apiName] of Object.entries(MAPS)) {
    if (key === 'disp' && !s.disp) continue;
    const entry = files[apiName]?.[s.res]?.jpg;
    if (!entry) { console.warn(`[fetch] ${s.id}: no ${apiName} ${s.res} jpg`); continue; }
    const out = join(dir, `${key}.jpg`);
    const md5 = b => createHash('md5').update(b).digest('hex');
    if (await exists(out)) {
      if (md5(await readFile(out)) === entry.md5) continue;
      console.warn(`[fetch] ${s.id} ${key}: md5 mismatch, re-downloading`);
    }
    const buf = get(entry.url);
    if (md5(buf) !== entry.md5) throw new Error(`[fetch] ${s.id} ${key}: downloaded file md5 ${md5(buf)} != files.json ${entry.md5}`);
    await writeFile(out, buf);
    console.log(`[fetch] ${s.id} ${key} ${s.res} ${(buf.length / 1024).toFixed(0)} KB`);
  }
}
console.log('[fetch] done →', root);
