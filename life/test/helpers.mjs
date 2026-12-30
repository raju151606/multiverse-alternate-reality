import { readFileSync, readdirSync } from 'node:fs';
import { createWorld, applyInput } from '../src/world.mjs';
import { createValidator } from '../src/validate.mjs';

const here = new URL('.', import.meta.url);
export const readJSON = rel => JSON.parse(readFileSync(new URL(rel, here), 'utf8'));
export const fixture = () => readJSON('../fixtures/m0-tiny.json');

export function schemaValidator() {
  const dir = new URL('../schema/', here);
  return createValidator(readdirSync(dir).filter(f => f.endsWith('.json')).sort().map(f => JSON.parse(readFileSync(new URL(f, dir), 'utf8'))));
}

export const INES = 'person:ines-calder', MARLA = 'person:marla-quint', DOT = 'person:dot-okafor-lind',
  TEODOR = 'person:teodor-vasko', RUFUS = 'person:rufus-penhallow', CAFE = 'org:oval-park-cafe';

/** A short day on the block that uses every M0 verb, a few refusals, and an unlawful take. */
export const SCRIPT = [
  { action: { verb: 'move', actor: INES, to: 'place:cafe', by: { kind: 'player' } } },
  { advance: 5 },
  { action: { verb: 'talk', actor: DOT, to: INES } },                        // passes kn:cafe-hiring
  { action: { verb: 'pay', actor: MARLA, from: CAFE, to: DOT, cents: 2300 } }, // wages from the till
  { advance: 15 },
  { action: { verb: 'pay', actor: INES, to: CAFE, cents: 125, note: 'a coffee' } },
  { action: { verb: 'fly', actor: INES } },                                   // refused: unknown verb
  { action: { verb: 'pay', actor: DOT, from: CAFE, to: INES, cents: 100 } },  // refused: no authority
  { advance: 10 },
  { action: { verb: 'take', actor: INES, from: DOT, cents: 500 } },          // unlawful, not refused
  { action: { verb: 'wait', actor: TEODOR, minutes: 60 } },
  { action: { verb: 'move', actor: RUFUS, to: 'place:cafe' } },
  { advance: 30 },
  { action: { verb: 'move', actor: INES, to: 'place:park' } },
  { advance: 60 },
];

export const SEED = 2002;
export function run(inputs, seed = SEED, data = fixture(), options) {
  const w = createWorld(data, seed, options);
  for (const i of inputs) applyInput(w, structuredClone(i));
  return w;
}
