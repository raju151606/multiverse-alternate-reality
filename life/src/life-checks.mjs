// Checks used by the life rules (rules-life.mjs). Same contract as rules.mjs: null to pass, or a refusal.
// Refusals say what is physically or practically impossible; whether something is lawful is never a check.
import { get, list } from './store.mjs';
import { asleep, activeJobs } from './routines.mjs';
import { deciderFor } from './offers.mjs';
import { feel } from './people.mjs';
import { isOpen } from './business.mjs';
import { holdingSpot, roomOf, roomById, siteOf, stationOf } from './interiors/index.mjs';

const refuse = (code, reason) => ({ code, reason });
const actor = (w, a) => get(w.state, a.actor);
const outdoors = (w, placeId) => !!get(w.state, placeId)?.outdoor;
const inTransit = (w, p) => p.transit && p.transit.dep <= w.state.t && p.transit.arr > w.state.t;

export const LIFE_CHECKS = {
  placeOnBlock(w, a) { const r = get(w.state, a.to); return r && r.type === 'place' && !r.offstage ? null : refuse('not-on-block', 'That is not somewhere you can walk to.'); },
  canEnter(w, a) {
    const pl = get(w.state, a.to);
    if (!pl.private || (pl.residents ?? []).includes(a.actor)) return null;
    const host = list(w.state, 'person', p => p.place === a.to && (pl.residents ?? []).includes(p.id) && !asleep(w, p)).find(p => feel(w, p.id, a.actor).like >= 40);
    return host ? null : refuse('private', pl.name + ' is a private home and nobody there will let you in.');
  },
  recipientReachable(w, a) {
    const me = actor(w, a), to = get(w.state, a.to);
    if (!to || to.type !== 'person') return refuse('no-recipient', 'There is no such person.');
    const moving = inTransit(w, to);
    if (!moving && to.place === me.place) return null;
    // two people out on the block can stop and talk, wherever each is headed (the view checks they are close)
    const tripOnBlock = moving && (!get(w.state, to.transit.from)?.offstage || !get(w.state, to.transit.to)?.offstage);
    if (outdoors(w, me.place) && !inTransit(w, me) && (moving ? tripOnBlock : outdoors(w, to.place))) return null;
    return refuse('not-here', to.name + ' is not here.');
  },
  recipientAwake(w, a) { const to = get(w.state, a.to); return asleep(w, to) ? refuse('asleep', to.name + ' is asleep.') : null; },
  actValid(w, a) {
    const me = actor(w, a);
    switch (a.act) {
      case 'chat': return null;
      case 'ask': return typeof a.topic === 'string' ? null : refuse('bad-act', 'Ask about what?');
      case 'tell': case 'confront': { const k = get(w.state, a.knowledge); return k && k.type === 'knowledge' && k.knownBy.includes(a.actor) ? null : refuse('not-known', 'There is nothing like that to tell.'); }
      case 'persuade': return typeof a.party === 'string' && a.party.includes(':') ? null : refuse('bad-act', 'Persuade them of what?');
      case 'lie': return (w.initial.claims ?? []).some(c => c.id === a.claim) ? null : refuse('bad-act', 'There is no such story to tell.');
      case 'threaten': { const k = get(w.state, a.knowledge); return k && k.knownBy.includes(a.actor) && k.owner === a.to ? null : refuse('no-leverage', 'You have nothing to threaten them with.'); }
      case 'show': { const it = get(w.state, a.item); return it && it.holder === a.actor ? null : refuse('not-held', 'You are not holding that.'); }
      case 'give': return Number.isSafeInteger(a.cents) && a.cents > 0 && me.cents >= a.cents ? null : refuse('no-money', 'You do not have that much money.');
      case 'interview': {
        const org = list(w.state, 'organisation', o => o.opening && o.opening.manager === a.to)[0];
        const ap = org?.opening.applicants.find(x => x.who === a.actor);
        if (!ap || ap.stage !== 'invited') return refuse('no-interview', 'There is no interview to have.');
        if (w.state.t < ap.at - 30 || w.state.t > ap.at + 60) return refuse('wrong-time', 'The interview is at another time.');
        return me.place === org.place ? null : refuse('wrong-place', 'The interview is at ' + get(w.state, org.place).name + '.');
      }
      case 'request': {
        if (a.request === 'quit' || a.request === 'excuse' || a.request === 'raise') {
          const org = get(w.state, a.party);
          return org && org.owner === a.to && activeJobs(me).some(j => j.org === a.party) ? null : refuse('not-employer', 'They are not your employer.');
        }
        if (a.request === 'lend-item') { const it = get(w.state, a.item); return it && it.holder === a.to ? null : refuse('not-held', 'They do not have that.'); }
        if (a.request === 'invest') return get(w.state, a.party)?.business ? null : refuse('bad-act', 'Invest in what?');
        if (a.request === 'appeal') return get(w.state, a.item)?.type === 'person' && typeof a.party === 'string' ? null : refuse('bad-act', 'Write to whom?');
        if (a.request === 'loan') return null;
        return refuse('bad-act', 'Nobody can be asked that.');
      }
      default: return refuse('bad-act', 'Unknown conversation act "' + a.act + '".');
    }
  },
  employedHere(w, a) {
    const me = actor(w, a), org = get(w.state, a.to);
    if (!org || org.type !== 'organisation') return refuse('no-org', 'There is no such workplace.');
    if (!activeJobs(me).some(j => j.org === a.to && (!j.starts || j.starts <= w.state.t))) return refuse('not-employed', 'You do not work for ' + org.name + '.');
    if (me.place !== org.place) return refuse('not-here', 'You are not at ' + org.name + '.');
    if (org.business && !isOpen(org, w.state.t)) return refuse('closed', org.name + ' is closed now.');
    return null;
  },
  atStation(w, a) {
    // work is done where the work is: a front-of-house job behind the counter (a room with a serve spot), a kitchen
    // job at a stove, an office job at a desk. Read off the building's generated fixtures, so any workplace has one.
    const st = stationOf(w, a.actor, a.to);
    if (!st || st.rooms.includes(roomOf(w, a.actor))) return null;
    return refuse('not-at-station', 'You work ' + st.words + ': go to ' + st.roomName + ' first.');
  },
  onShift(w, a) { const me = actor(w, a); return me.shift && me.shift.until > w.state.t ? null : refuse('not-working', 'You are not on a shift.'); },
  tillHere(w, a) {
    const me = actor(w, a), org = get(w.state, a.from);
    if (!org || org.till === undefined || org.place !== me.place) return refuse('no-till', 'There is no till here.');
    if (!Number.isSafeInteger(a.cents) || a.cents <= 0) return refuse('bad-amount', 'Take how much?');
    return org.till >= a.cents ? null : refuse('not-enough', 'There is not that much in the till.');
  },
  itemHere(w, a) {
    if (a.fixture && !a.item && a.verb === 'take-item') return null; // furniture: see portableHere
    const it = get(w.state, a.item), me = actor(w, a);
    if (!it || it.type !== 'holding') return refuse('no-item', 'There is no such thing.');
    if (it.holder === a.actor) return a.verb === 'take-item' ? refuse('already-held', 'You already have it.') : null;
    const where = get(w.state, it.holder)?.type === 'place' ? it.holder : get(w.state, it.holder)?.place;
    if (where !== me.place) return refuse('not-here', it.name + ' is not here.');
    // inside a building, it has to be in the room you are in
    const spot = holdingSpot(w, it), room = spot && roomOf(w, me.id);
    return !spot || spot.room === room ? null : refuse('not-near', it.name + ' is in ' + roomById(siteOf(w, me.place), spot.room).name + '.');
  },
  offerForActor(w, a) {
    const o = get(w.state, a.offer);
    if (!o || o.type !== 'offer' || o.status !== 'open') return refuse('no-offer', 'There is no open offer like that.');
    return deciderFor(w, o.to) === a.actor ? null : refuse('not-yours', 'That is not your decision.');
  },
  untilInRange(w, a) {
    const u = a.until;
    return Number.isInteger(u) && u > w.state.t && u <= w.state.t + 1440 ? null : refuse('bad-time', 'Until when?');
  },
};
