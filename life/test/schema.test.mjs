import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import { save } from '../src/save.mjs';
import { schemaValidator, fixture, run, SCRIPT, SEED, readJSON } from './helpers.mjs';

const validate = schemaValidator();
const SCHEMA_OF = { source: 'source', place: 'place', person: 'person', organisation: 'organisation', holding: 'holding', contract: 'contract',
  relationship: 'relationship', knowledge: 'knowledge', memory: 'memory', goal: 'goal', offer: 'offer', rule: 'rule', law: 'law', scheduled: 'scheduled' };

test('every schema file is draft 2020-12 with an $id matching its file name', () => {
  const dir = new URL('../schema/', import.meta.url);
  const files = readdirSync(dir).filter(f => f.endsWith('.json')).sort();
  for (const name of ['world', 'place', 'person', 'holding', 'organisation', 'contract', 'relationship', 'knowledge', 'memory', 'goal', 'offer', 'action', 'event', 'rule', 'law', 'source', 'save'])
    assert.ok(files.includes(name + '.schema.json'), name);
  for (const f of files) {
    const s = readJSON('../schema/' + f);
    assert.equal(s.$schema, 'https://json-schema.org/draft/2020-12/schema');
    assert.equal(s.$id, f);
  }
});

test('the fixture is a valid World', () => {
  assert.deepEqual(validate('world.schema.json', fixture()), []);
});

test('a save after a full run is valid, and so is every record and event in it', () => {
  const w = run([...SCRIPT, { advance: 3000 }], SEED, fixture(), { snapshotEvery: 5 });
  const data = JSON.parse(JSON.stringify(save(w)));
  assert.ok(data.snapshots.length > 0);
  assert.deepEqual(validate('save.schema.json', data), []);
  for (const r of Object.values(w.state.records)) assert.deepEqual(validate(SCHEMA_OF[r.type] + '.schema.json', r), [], r.id);
  for (const e of w.log) assert.deepEqual(validate('event.schema.json', e), [], e.id);
  for (const e of w.log.filter(x => x.input?.action)) assert.deepEqual(validate('action.schema.json', e.input.action), []);
});

test('the validator catches mistakes', () => {
  const bad = fixture();
  bad.people[0].cents = 12.5;           // money must be whole cents
  bad.people[1].id = 'Marla';           // ids are "<kind>:<name>"
  bad.knowledge[1].provenance = { kind: 'verified' }; // verified needs a source
  delete bad.places[0].walk;
  const errs = validate('world.schema.json', bad);
  assert.ok(errs.some(e => e.includes('/people/0/cents')), errs.join('\n'));
  assert.ok(errs.some(e => e.includes('/people/1/id')));
  assert.ok(errs.some(e => e.includes('/knowledge/1/provenance') && e.includes('source')));
  assert.ok(errs.some(e => e.includes('/places/0') && e.includes('walk')));
});
