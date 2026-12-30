// The adviser seam. Simulated people decide with built-in scoring: each behaviour candidate carries a
// score and a bar (see minds.mjs), and the built-in adviser picks the highest-scoring one. An AI adviser can
// later stand in this place for important people or decisions, but it must never be required:
//
//   An AI adviser runs OUTSIDE the core. It reads the same candidates (candidatesFor), chooses one or
//   writes words for a reply, and its answer enters the world as an ordinary input action with
//   by: { kind: 'adviser' } and ai: { model, answer }. Replays then reuse the recorded answer and never
//   call the model, so saves stay deterministic, and the game is fully playable with no adviser at all.
//
// interface Adviser {
//   choose(world, personId, candidates) -> index | null   // which behaviour to act on now
//   phrase?(world, speakerId, listenerId, outcome) -> string | null   // optional words for a reply
// }

export const builtinAdviser = {
  name: 'builtin-scoring',
  choose(world, personId, candidates) {
    let best = null;
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i];
      if (c.score < c.bar) continue; // not worth doing
      if (best === null || c.score - c.bar > candidates[best].score - candidates[best].bar) best = i;
    }
    return best;
  },
  phrase() { return null; },
};

/** Plain-data view of a person's current behaviour candidates (for an outside adviser, tools and tests). */
export function describeCandidates(candidates) {
  return candidates.map((c, i) => ({ index: i, kind: c.kind, score: c.score, bar: c.bar }));
}
