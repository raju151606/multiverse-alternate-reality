// Writes life/test/contract/cafe-lease-replay.json: a fixed list of inputs on the café-lease scenario that
// touches every life verb and system, with the result every engine must reproduce. Run it only when the
// rules change on purpose (and say so in DECISIONS.md): node life/tools/make-slice-contract.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { runContract } from '../src/contract.mjs';
const initial = JSON.parse(readFileSync(new URL('../scenarios/cafe-lease.json', import.meta.url), 'utf8'));
const L = 'person:luis', P = { kind: 'player' };
const A = (verb, f = {}) => ({ action: { verb, actor: L, by: P, ...f } });
const adv = n => ({ advance: n });
const T0 = 19710, D0 = T0 - 990; // Fri 14 Jan 2000, 16:30, and that day's midnight
let now = T0;
const at = (day, hhmm) => { const [h, m] = hhmm.split(':').map(Number); const t = D0 + day * 1440 + h * 60 + m; const n = t - now; now = t; if (n < 0) throw new Error('script goes back in time at ' + hhmm); return { advance: n }; };
const inputs = [
  A('go', { to: 'place:cafe' }), at(0, '16:32'),
  A('converse', { to: 'person:rosa', act: 'ask', topic: 'lease' }), at(0, '16:45'),
  A('converse', { to: 'person:rosa', act: 'lie', claim: 'claim:not-looking' }), at(0, '17:40'),
  A('go', { to: 'place:delgado-flat' }), at(0, '17:42'),
  A('read', { item: 'holding:renewal-letter' }), at(0, '22:00'),
  A('sleep', { until: D0 + 1440 + 390 }), at(1, '07:50'),
  A('go', { to: 'place:cafe' }), at(1, '08:00'),
  A('work', { to: 'org:cafe', until: D0 + 1440 + 900 }), at(1, '08:15'),
  A('converse', { to: 'person:celia', act: 'tell', knowledge: 'kn:renewal-terms' }), at(1, '08:30'),
  A('converse', { to: 'person:celia', act: 'request', request: 'invest', party: 'org:cafe' }), at(1, '09:10'),
  A('converse', { to: 'person:frank', act: 'persuade', party: 'tenant:org:cafe', sign: 1 }), at(1, '11:00'),
  A('take-till', { from: 'org:cafe', cents: 2000 }), at(1, '13:00'),
  A('stop-work'), A('go', { to: 'place:street' }), at(1, '13:05'),
  A('travel', { to: 'place:errandly' }), at(1, '13:20'),
  A('converse', { to: 'person:andre', act: 'chat' }), A('fly', {}),
  A('travel', { to: 'place:street' }), at(1, '14:00'),
  A('go', { to: 'place:eleanor-flat' }), at(1, '14:05'),
  A('converse', { to: 'person:eleanor', act: 'ask', topic: 'frank' }), at(1, '14:30'),
  A('take-item', { item: 'holding:frank-letter' }), at(1, '15:00'),
  at(5, '12:00'),
  A('respond', { offer: 'offer:renewal', answer: 'accept' }),
  at(9, '09:00'),
];
if (initial.start !== '2000-01-14T16:30') throw new Error('the scenario start moved');

const contract = { schema: 'life-contract', version: 1, name: 'cafe-lease-replay',
  description: 'The café-lease slice (life-1 rules, all six systems): moving, reading, sleeping, a shift, every kind of conversation the player starts, a till theft, an off-block trip, refusals, and eight days of people acting on their own. Every engine must reproduce expected exactly.',
  initial: '../../scenarios/cafe-lease.json', seed: 1968, inputs };
contract.expected = runContract(contract, initial);
writeFileSync(new URL('../test/contract/cafe-lease-replay.json', import.meta.url), JSON.stringify(contract, null, 1) + '\n');
console.log(contract.expected);
