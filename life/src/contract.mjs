// Contract replays: a seed, initial data, a list of inputs and the expected result.
// Every engine that runs the core (Node, browsers, QuickJS, Godot's JS host...) must reproduce
// the expected hash and event count exactly. This module needs no file system.
import { createWorld, applyInput, hash } from './world.mjs';
import { totalCents } from './store.mjs';
import { clone } from './canon.mjs';

export function runContract(contract, initialData) {
  if (contract.schema !== 'life-contract' || contract.version !== 1) throw new Error('runContract: not a version 1 life contract');
  const world = createWorld(initialData, contract.seed);
  for (const input of contract.inputs) applyInput(world, clone(input));
  return { hash: hash(world), events: world.log.length, t: world.state.t, totalCents: totalCents(world.state) };
}
