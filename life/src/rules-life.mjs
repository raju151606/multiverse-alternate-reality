// The life rules (verbs added for the playable slice) and the general parameters of the life systems.
// Both are data, written into a world's initial data when it is created, so every save carries the rules
// and numbers it was played under. Nothing here names a person, place or story.
const p = { kind: 'fiction', note: 'Life-1 core rule (authored game rule, not a real-world fact)' };
const base = ['actorIsPerson', 'actorPresent'];

export const LIFE_RULES = [
  { id: 'rule:go', type: 'rule', verb: 'go', requires: [...base, 'placeExists', 'placeOnBlock', 'notAlreadyInRoom', 'canEnterRoom'], costs: { minutes: 0, energy: 0 }, outcome: 'go', provenance: p,
    params: { staffNotices: [2, 3], residentNotices: [3, 4], otherNotices: [1, 4] },
    note: 'The player walked there in the street view; the walk itself took real (street) time.' },
  { id: 'rule:travel', type: 'rule', verb: 'travel', requires: [...base, 'actorFree', 'placeExists', 'notAlreadyThere', 'canEnter'], costs: { minutes: 'travel', energy: 1 }, outcome: 'travel', provenance: p },
  { id: 'rule:sleep', type: 'rule', verb: 'sleep', requires: [...base, 'actorFree', 'untilInRange'], costs: { minutes: 'param:untilOrMinutes', energy: 0 }, outcome: 'sleep', provenance: p },
  { id: 'rule:work', type: 'rule', verb: 'work', requires: [...base, 'actorFree', 'employedHere', 'atStation'], costs: { minutes: 1, energy: 0 }, outcome: 'work', provenance: p,
    note: 'Work is done at your post: behind the counter, in the kitchen or at a desk (the room must have that kind of station).' },
  { id: 'rule:stop-work', type: 'rule', verb: 'stop-work', requires: [...base, 'onShift'], costs: { minutes: 0, energy: 0 }, outcome: 'stop-work', provenance: p },
  { id: 'rule:converse', type: 'rule', verb: 'converse',
    requires: [...base, 'actorFree', 'hasEnergy', 'recipientIsPerson', 'notSelf', 'recipientReachable', 'recipientFree', 'recipientAwake', 'actValid'],
    costs: { minutes: 'act', energy: 1 }, outcome: 'converse',
    params: { minutes: { chat: 5, ask: 10, tell: 10, persuade: 15, request: 15, give: 5, lie: 10, threaten: 10, show: 10, interview: 45, confront: 15 } }, provenance: p },
  { id: 'rule:take-till', type: 'rule', verb: 'take-till', requires: [...base, 'actorFree', 'hasEnergy', 'tillHere'], costs: { minutes: 1, energy: 1 }, outcome: 'take-till',
    params: { ownerNotices: [1, 3], staffNotices: [1, 4], customerNotices: [1, 10], offShiftExtra: 1, severityBase: 12, severityPerCents: 500 }, provenance: p },
  { id: 'rule:take-item', type: 'rule', verb: 'take-item', requires: [...base, 'actorFree', 'hasEnergy', 'itemHere', 'portableHere'], costs: { minutes: 2, energy: 1 }, outcome: 'take-item',
    params: { ownerNotices: [1, 3], bystanderNotices: [1, 3], severity: 30 }, provenance: p },
  { id: 'rule:read', type: 'rule', verb: 'read', requires: [...base, 'actorFree', 'itemHere'], costs: { minutes: 5, energy: 0 }, outcome: 'read', provenance: p },
  { id: 'rule:respond', type: 'rule', verb: 'respond', requires: [...base, 'actorFree', 'offerForActor'], costs: { minutes: 2, energy: 0 }, outcome: 'respond', provenance: p },
  // ---- interiors (life/src/interiors): buying, serving, furniture, doors. General rules: no place is named.
  { id: 'rule:buy', type: 'rule', verb: 'buy', requires: [...base, 'actorFree', 'sellerHere', 'wareListed', 'buyerHasCents'], costs: { minutes: 3, energy: 0 }, outcome: 'buy', provenance: p,
    note: 'Money moves from the buyer to the seller; a business with a till takes it into the till and its day\'s takings.' },
  { id: 'rule:serve', type: 'rule', verb: 'serve', requires: [...base, 'actorFree', 'onShift', 'servingHere'], costs: { minutes: 'serve', energy: 1 }, outcome: 'serve', provenance: p,
    note: 'Serving the customer at the front of the queue in person (taking the order, making it, handing it over, taking the money), or, with until, serving whoever comes until then. Their tip goes to the one who served them.' },
  { id: 'rule:sit', type: 'rule', verb: 'sit', requires: [...base, 'fixtureHere', 'spotFree'], costs: { minutes: 0, energy: 0 }, outcome: 'sit', provenance: p },
  { id: 'rule:stand', type: 'rule', verb: 'stand', requires: [...base], costs: { minutes: 0, energy: 0 }, outcome: 'stand', provenance: p },
  { id: 'rule:use', type: 'rule', verb: 'use', requires: [...base, 'actorFree', 'fixtureHere', 'fixtureUsable'], costs: { minutes: 'fixture', energy: 0 }, outcome: 'use', provenance: p,
    params: { espresso: { minutes: 3, energy: 4 }, tv: { minutes: 30, energy: 2 }, sink: { minutes: 2 }, basin: { minutes: 2 }, toilet: { minutes: 3 }, 'water-cooler': { minutes: 1, energy: 1 }, crt: { minutes: 15 }, desk: { minutes: 15 }, copier: { minutes: 3 }, foosball: { minutes: 10, energy: 1 } } },
  { id: 'rule:open', type: 'rule', verb: 'open', requires: [...base, 'actorFree', 'openableHere'], costs: { minutes: 1, energy: 0 }, outcome: 'open', provenance: p,
    params: { ownerNotices: [3, 4], staffNotices: [1, 2], otherNotices: [1, 4] } },
  { id: 'rule:close', type: 'rule', verb: 'close', requires: [...base, 'openableHere'], costs: { minutes: 0, energy: 0 }, outcome: 'close', provenance: p },
  { id: 'rule:lock', type: 'rule', verb: 'lock', requires: [...base, 'doorHere', 'keyHolder', 'notForced'], costs: { minutes: 1, energy: 0 }, outcome: 'lock', provenance: p },
  { id: 'rule:unlock', type: 'rule', verb: 'unlock', requires: [...base, 'doorHere', 'keyHolder'], costs: { minutes: 1, energy: 0 }, outcome: 'unlock', provenance: p },
  { id: 'rule:force', type: 'rule', verb: 'force', requires: [...base, 'actorFree', 'hasEnergy', 'doorHere', 'doorLocked'], costs: { minutes: 3, energy: 6 }, outcome: 'force', provenance: p,
    params: { neighbourNotices: [1, 3], insideNotices: [3, 4], severity: 35 }, note: 'Breaking a lock is always possible; it is unlawful without a key, and it leaves a broken lock behind.' },
  { id: 'rule:put', type: 'rule', verb: 'put', requires: [...base, 'actorFree', 'holdsItem', 'putTargetHere'], costs: { minutes: 1, energy: 0 }, outcome: 'put', provenance: p },
];

/** General parameters of the life systems. A scenario may override any of them (merged at creation). */
export const LIFE_PARAMS = {
  tick: 5,                          // the systems run every 5 game minutes while the clock advances
  feelDefault: { trust: 30, like: 40 },
  lieDoubt: 0,                      // a lie is believed when trust + plausibility >= 100 + this
  feel: { lieDoubted: 8, lieExposed: 30, missedShift: 3, usefulNews: 3, threatTrust: 20, threatLike: 35, overruled: 15 },
  talk: { askBar: 40, askNoise: 10, worryBar: 45, ownSecretTrust: 6, persuadeBase: 25, argumentBonus: 18, persuadeStrength: 7, threatBar: 30, threatPressure: 35, giftNeedBar: 25, appealLetter: 14 },
  invest: { base: 45, yes: 30, maybe: 18, minCents: 2500000, perPointCents: 150000, maxCents: 5000000 },
  minds: { every: 30, decideAt: '19:00', shareBar: 24, shareGap: 120, confrontBar: 30, pushBar: 24, pushGap: 4320, appealBar: 22, appealGap: 8640, askHelpBar: 22, askHelpGap: 10080, offerHelpGap: 4320, unpromptedHelp: 12, urgency: 10 },
  defaultOdds: 60,                  // what people assume about whether an offer they made will be taken
  counterOdds: 30,                  // what a tenant assumes about a counter-offer being accepted
  decisionNoise: 6,
  commitMargin: 22,                 // decide early when the best option leads the next by this much...
  commitPerDay: 3,                  // ...plus this much for every day left before the deadline
  sureThing: 55,
  closeRelief: 0,
  movingCost: 10,
  vacantValue: -10,
  withdrawCost: 25,
  amendCost: 12,
  fireBelow: 12,
  lateAfter: 20,                    // minutes into a shift before an absence is noticed
  tillTolerance: 500,               // cents of till difference put down to mistakes
  overhearDiv: 3,                   // overhearing chance = (100 - sensitivity) / this, in percent
  postDelay: 'post',
  energy: { awakePerHour: 3, workPerHour: 5, sleepGainPerTick: 1 },
};
