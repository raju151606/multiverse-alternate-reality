// Writes each scenario place's building facts (`site.facts`) from the street layout, so the life simulation
// generates the same interiors the 3D view draws, without importing the view. Keeps hand-written `site.unit`
// and `site.hints`. Run after changing the layout or the facts rules:  node tools/sync-sites.mjs [--check]
// (--check exits 1 if the scenario is out of date; the tests run the same comparison.)
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createLayout } from '../src/sim/layout.mjs';
import { namedLots, findLot } from '../src/sim/landmarks.mjs';
import { siteFacts } from '../src/sim/sites.mjs';

const FILE = fileURLToPath(new URL('../../life/scenarios/cafe-lease.json', import.meta.url));

/** Where an offstage place is drawn when the player arrives there: the context building nearest its gateway. */
export function offstageLot(layout, gateway, arch = 'loft') {
  const dir = { south: [0, 1], north: [0, -1], east: [1, 0], west: [-1, 0] }[gateway] ?? [0, 1];
  const c = layout.lots.filter(l => l.context && l.arch === arch && l.entry).sort((a, b) => {
    const da = ((a.x0 + a.x1) * dir[0] + (a.z0 + a.z1) * dir[1]), db = ((b.x0 + b.x1) * dir[0] + (b.z0 + b.z1) * dir[1]);
    return db - da || Math.abs(a.x0 + a.x1) - Math.abs(b.x0 + b.x1) || (a.id < b.id ? -1 : 1);
  });
  return c[0] ?? null;
}

export function syncedPlaces(scenario, layout = createLayout(2000)) {
  const named = namedLots(layout);
  return scenario.places.map(pl => {
    let lot = null;
    if (pl.view) lot = findLot(layout, pl.view, named);
    else if (pl.offstage && pl.site) lot = offstageLot(layout, pl.gateway, pl.site.arch ?? 'loft');
    if (!lot || !pl.site) return pl;
    const facts = siteFacts(lot, named);
    if (pl.site.purpose) facts.purpose = pl.site.purpose; // the story says what the building is used for
    if (pl.site.style) facts.style = pl.site.style;
    return { ...pl, site: { ...pl.site, building: facts.key, facts } };
  });
}

/** One-line JSON in the scenario's hand style: { "a": 1, "b": [1, 2] }. */
export function oneLine(v) {
  if (Array.isArray(v)) return '[' + v.map(oneLine).join(', ') + ']';
  if (v && typeof v === 'object') { const k = Object.keys(v); return k.length ? '{ ' + k.map(x => JSON.stringify(x) + ': ' + oneLine(v[x])).join(', ') + ' }' : '{}'; }
  return JSON.stringify(v);
}
/** The scenario text with each place line that has a site rewritten (other lines untouched). */
export function syncText(text, layout) {
  const sc = JSON.parse(text);
  const byId = new Map(syncedPlaces(sc, layout).map(p => [p.id, p]));
  return text.split('\n').map(line => {
    const m = /^(\s*)\{ "id": "(place:[^"]+)", "type": "place"/.exec(line);
    if (!m || !byId.get(m[2])?.site) return line;
    return m[1] + oneLine(byId.get(m[2])) + (line.trimEnd().endsWith(',') ? ',' : '');
  }).join('\n');
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const text = readFileSync(FILE, 'utf8');
  const out = syncText(text);
  JSON.parse(out);
  if (process.argv.includes('--check')) { if (out !== text) { console.error('cafe-lease.json site facts are out of date: run node tools/sync-sites.mjs'); process.exit(1); } console.log('site facts up to date'); }
  else { writeFileSync(FILE, out); for (const p of JSON.parse(out).places.filter(p => p.site)) console.log(p.id, p.site.building, p.site.facts.style, p.site.facts.purpose, p.site.facts.w + 'x' + p.site.facts.d, p.site.facts.floors + ' fl'); }
}
