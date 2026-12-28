// The M0 rule set, as data. Each rule names an action verb, the checks it must pass (in order),
// what it costs, and the outcome function that settles it. Rules are records like any other:
// they sit in the world state, appear in the hash, and can later be amended by proper authority.
const p = { kind: 'fiction', note: 'M0 core rule (authored game rule, not a real-world fact)' };

export const M0_RULES = [
  {
    id: 'rule:wait', type: 'rule', verb: 'wait',
    requires: ['actorIsPerson', 'actorPresent', 'actorFree', { check: 'minutesInRange', min: 1, max: 1440 }],
    costs: { minutes: 'param:minutes', energy: 0 },
    outcome: 'wait', params: { energyPerMinutes: 6 }, provenance: p,
  },
  {
    id: 'rule:move', type: 'rule', verb: 'move',
    requires: ['actorIsPerson', 'actorPresent', 'actorFree', 'placeExists', 'notAlreadyThere', 'hasEnergy'],
    costs: { minutes: 'travel', energy: 1 },
    outcome: 'move', provenance: p,
  },
  {
    id: 'rule:pay', type: 'rule', verb: 'pay',
    requires: ['actorPresent', 'actorFree', 'positiveCents', 'recipientExists', 'notSelf', 'recipientHere', 'payerAuthority', 'payerHasCents'],
    costs: { minutes: 1, energy: 0 },
    outcome: 'pay', provenance: p,
  },
  {
    id: 'rule:talk', type: 'rule', verb: 'talk',
    requires: ['actorIsPerson', 'actorPresent', 'actorFree', 'hasEnergy', 'recipientIsPerson', 'notSelf', 'recipientHere', 'recipientFree', 'knowsKnowledge'],
    costs: { minutes: 10, energy: 1 },
    outcome: 'talk', provenance: p,
  },
  {
    // Taking without consent is possible; the law decides consequences, not whether it can happen.
    id: 'rule:take', type: 'rule', verb: 'take',
    requires: ['actorIsPerson', 'actorPresent', 'actorFree', 'hasEnergy', 'takeTargetHere'],
    costs: { minutes: 2, energy: 2 },
    outcome: 'take',
    // chances as integer fractions [numerator, denominator]
    params: { victimNotices: [3, 4], bystanderNotices: [1, 2], victimReports: [1, 1], bystanderReports: [1, 2] },
    provenance: p,
  },
];
