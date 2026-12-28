// Businesses as working economies. Any organisation with a `business` block opens on its hours, serves
// simulated customers each hour (how many depends on the hour, the day's weather, its reputation and the
// staff actually present), takes cash into its till, and pays food, overheads, wages, the owner's draw,
// rent and its lenders from its account. At closing the owner counts the till against the register, so
// money that went missing is noticed. All money is whole cents; all chance comes from the seeded streams.
import { get, list } from './store.mjs';
import { nextInt } from './rng.mjs';
import { minuteOfDay, weekday, daysMatch, inBlock, hm, dayText, DAY, dollars } from './calendar.mjs';
import { append } from './log.mjs';
import { fromMinutes } from './clock.mjs';
import { activeJobs, shiftAt } from './routines.mjs';
import { adjust, moodShift, newKnowledge, memory, nameOf, P, clamp } from './people.mjs';

const prov = world => ({ kind: world.state.divergedAt === null ? 'generated' : 'alternate' });

/** Opening block of a business at time t, or null. */
export function openBlock(org, t) {
  const m = minuteOfDay(t), wd = weekday(t);
  for (const h of org.business.hours) if (daysMatch(h.days, wd) && inBlock(m, hm(h.from), hm(h.to))) return { from: t - m + hm(h.from), to: t - m + hm(h.to) };
  return null;
}
export const isOpen = (org, t) => !!openBlock(org, t);

/** People working at the business right now (present, on a shift or clocked in), with their role. */
export function staffPresent(world, org, t) {
  const out = [];
  for (const p of list(world.state, 'person', x => x.place === org.place && x.alive !== false)) {
    const job = activeJobs(p).find(j => j.org === org.id);
    if (!job) continue;
    const clocked = p.shift && p.shift.org === org.id && p.shift.until > t;
    const onShift = p.id !== world.state.player && p.doing === 'work' && (p.busyUntil ?? 0) <= t + 10;
    if (clocked || onShift) out.push({ id: p.id, role: job.role ?? 'front' });
  }
  return out;
}

/** Percentage of full trade the business can serve with these staff (the business block says what full is). */
export function staffingPct(org, staff, t) {
  const S = org.business.staffing;
  const front = staff.filter(s => s.role !== 'kitchen').length + (org.extraStaff ?? 0);
  const kitchen = staff.filter(s => s.role === 'kitchen').length;
  if (staff.length === 0) return 0;
  const need = S.frontByHour?.[String(Math.floor(minuteOfDay(t) / 60))] ?? S.front;
  let pct = 100 - Math.max(0, need - front) * S.missingFrontPct;
  if (kitchen < S.kitchen) pct -= S.noKitchenPct;
  return clamp(pct, 0, 100);
}

function dayRecord(org, t) {
  const d = Math.floor(t / DAY);
  const b = org.books;
  if (!b.today || b.today.d !== d) {
    if (b.today) { b.days.push(b.today); if (b.days.length > 35) b.days.shift(); }
    // a day the books started part-way through is not a fair sample of trade
    const partial = !b.today && minuteOfDay(t) > hm('06:00') ? 1 : 0;
    b.today = { d, customers: 0, takings: 0, tips: 0, food: 0, overhead: 0, wages: 0, short: 0, closedHours: 0, staffMin: {}, partial };
  }
  return b.today;
}

/** The day's weather and mood of the city, as a percentage of normal custom (seeded per day). */
function dayFactor(world, org, t) {
  const d = Math.floor(t / DAY);
  org.books.weather ??= {};
  if (org.books.weather.d !== d) org.books.weather = { d, pct: 84 + nextInt(world.state, 'weather', 27) };
  return org.books.weather.pct;
}

/** Every tick (5 minutes): count who is working; on the hour, serve that hour's customers. */
export function runBusinesses(world, t) {
  const tick = P(world).tick;
  for (const org of list(world.state, 'organisation', o => o.business)) {
    org.books ??= { days: [], today: null };
    org.till ??= 0; org.register ??= 0;
    const open = isOpen(org, t - tick);
    const rec = dayRecord(org, t - 1);
    if (open) {
      const staff = staffPresent(world, org, t);
      org.hourStaff ??= { min: 0, pctMin: 0, workers: {} };
      org.hourStaff.min += tick;
      org.hourStaff.pctMin += staffingPct(org, staff, t - tick) * tick;
      for (const s of staff) {
        org.hourStaff.workers[s.id] = (org.hourStaff.workers[s.id] ?? 0) + tick;
        rec.staffMin[s.id] = (rec.staffMin[s.id] ?? 0) + tick;
        const p = get(world.state, s.id);
        const job = activeJobs(p).find(j => j.org === org.id);
        job.unpaidMin = (job.unpaidMin ?? 0) + tick;
      }
    }
    if (t % 60 === 0 && org.hourStaff && org.hourStaff.min > 0) serveHour(world, org, t, rec);
    attendance(world, org, t);
    const ob = org.business;
    // cash-up: a quarter of an hour after closing, by the owner if they are there (else at next opening)
    const lastOpen = openBlock(org, t - 15 - tick);
    if (lastOpen && t >= lastOpen.to + 15 && t - tick < lastOpen.to + 15) cashUp(world, org, t, rec);
    else if (org.pendingCashUp && isOpen(org, t) && t % 60 === 0) cashUp(world, org, t, rec);
    if (ob.payday && daysMatch(ob.payday, weekday(t)) && minuteOfDay(t) === hm(ob.paydayAt ?? '17:30')) payday(world, org, t);
  }
  if (minuteOfDay(t) === hm('09:00')) for (const c of list(world.state, 'contract', c => c.kind === 'lease' && c.status === 'active')) payRent(world, c, t);
  if (minuteOfDay(t) === hm('09:05')) for (const c of list(world.state, 'contract', c => c.kind === 'loan' && c.status === 'active')) payLoan(world, c, t);
}

function serveHour(world, org, t, rec) {
  const ob = org.business, h = Math.floor(minuteOfDay(t - 60) / 60), wd = weekday(t - 60);
  const table = (wd === 6 && ob.satCustomers) ? ob.satCustomers : ob.customers;
  const base = table[String(h)] ?? 0;
  const hs = org.hourStaff; org.hourStaff = null;
  const staffPct = Math.trunc(hs.pctMin / Math.max(1, hs.min));
  const minutesOpen = Math.min(60, hs.min);
  let customers = Math.trunc(base * (50 + (org.reputation ?? 60)) / 110 * dayFactor(world, org, t) / 100 * staffPct / 100 * minutesOpen / 60);
  if (customers > 0) customers = Math.max(0, customers + nextInt(world.state, 'business', Math.max(1, (customers >> 3) * 2 + 1)) - (customers >> 3));
  let takings = 0;
  if (customers > 0) takings = customers * ob.ticketCents + (nextInt(world.state, 'business', 2 * ob.ticketSpread + 1) - ob.ticketSpread) * customers;
  takings = Math.max(0, takings);
  org.till += takings; org.register += takings;
  rec.customers += customers; rec.takings += takings;
  if (staffPct === 0) { rec.closedHours++; org.reputation = clamp((org.reputation ?? 60) - 1, 0, 100); }
  // tips: front-of-house staff share them by minutes worked (money from outside, straight to their pockets)
  const tipPool = customers * (ob.tipCents ?? 0);
  const front = Object.keys(hs.workers).sort().filter(id => (activeJobs(get(world.state, id)).find(j => j.org === org.id)?.role ?? 'front') === 'front' && id !== org.owner);
  const frontMin = front.reduce((s, id) => s + hs.workers[id], 0);
  const tips = {};
  for (const id of front) { const c = Math.trunc(tipPool * hs.workers[id] / Math.max(1, frontMin + (org.extraStaff ?? 0) * 60)); if (c > 0) { get(world.state, id).cents += c; tips[id] = c; } }
  rec.tips += Object.values(tips).reduce((a, b) => a + b, 0);
  append(world, { type: 'business', ok: true, verb: 'trade', actor: org.id, outcome: { hour: h, customers, takings, staffPct, workers: hs.workers, tips }, causes: [] });
}

/** Employers notice when a worker does not turn up for an expected shift (if they are there to see it). */
function attendance(world, org, t) {
  const owner = org.owner && get(world.state, org.owner);
  for (const p of list(world.state, 'person', x => (x.jobs ?? []).some(j => j.org === org.id && j.active))) {
    if (p.id === org.owner) continue;
    const job = activeJobs(p).find(j => j.org === org.id);
    const sh = shiftAt(world, job, t);
    if (!sh || t !== sh.from + P(world).lateAfter) continue;
    const working = (p.shift && p.shift.org === org.id && p.shift.until > t) || (p.id !== world.state.player && p.place === sh.place);
    if (working) { job.missed = 0; continue; }
    job.missed = (job.missed ?? 0) + 1;
    job.missedTotal = (job.missedTotal ?? 0) + 1;
    if (!owner || owner.place !== org.place) continue;
    const excused = (owner.excuses ?? []).some(e => e.who === p.id && e.until > t);
    const ev = append(world, { type: 'absence', ok: true, verb: 'notice', actor: owner.id, outcome: { worker: p.id, org: org.id, shift: sh, excused }, causes: [] });
    if (excused) continue;
    const c = adjust(world, owner.id, p.id, -P(world).feel.missedShift, -1);
    if (c) ev.outcome.change = c;
    moodShift(world, owner.id, -3);
    memory(world, owner.id, ev, 'no-show', p.name + ' did not turn up for the ' + dayText(t) + ' shift.', [p.id, org.id], 3);
  }
}

function cashUp(world, org, t, rec) {
  const owner = org.owner && get(world.state, org.owner);
  if (!owner || owner.place !== org.place) { org.pendingCashUp = true; return; }
  org.pendingCashUp = false;
  const ob = org.business;
  const short = org.register - org.till;
  const banked = org.till;
  org.cents += banked; org.till = 0; org.register = 0;
  const food = Math.trunc(rec.takings * ob.foodPct / 100);
  const overhead = rec.takings > 0 ? ob.dailyOverheadCents : 0;
  org.cents -= food + overhead;
  rec.food += food; rec.overhead += overhead; rec.short += Math.max(0, short);
  const ev = append(world, { type: 'business', ok: true, verb: 'cash-up', actor: owner.id, outcome: { org: org.id, banked, short, food, overhead, cash: org.cents, takings: rec.takings, customers: rec.customers }, causes: [] });
  if (short < P(world).tillTolerance) return;
  // money went missing: the owner suspects whoever worked the till today, in proportion to their doubts
  org.shortCount = (org.shortCount ?? 0) + 1;
  const suspects = Object.keys(rec.staffMin).sort().filter(id => id !== owner.id);
  const k = newKnowledge(world, {
    topic: 'till', claim: 'The till at ' + org.name + ' was ' + dollars(short) + ' short on ' + dayText(t) + '.', about: [org.id, ...suspects],
    knownBy: [owner.id], sens: 40, owner: owner.id, subject: ev.id,
  });
  ev.outcome.knowledge = k.id;
  memory(world, owner.id, ev, 'till-short', k.claim, [org.id, ...suspects], 5);
  moodShift(world, owner.id, -6);
  ev.outcome.suspicion = [];
  for (const s of suspects) {
    const f = get(world.state, owner.id).feel?.[s] ?? P(world).feelDefault;
    const d = Math.trunc(Math.min(20, 2 + Math.trunc(short / 1000)) * (110 - f.trust) / 100 * Math.min(3, org.shortCount));
    const c = adjust(world, owner.id, s, -d, 0);
    if (c) ev.outcome.suspicion.push(c);
  }
}

function payday(world, org, t) {
  const ev = append(world, { type: 'business', ok: true, verb: 'payday', actor: org.id, outcome: { paid: {} }, causes: [] });
  const rec = dayRecord(org, t);
  for (const p of list(world.state, 'person', x => (x.jobs ?? []).some(j => j.org === org.id))) {
    const job = p.jobs.find(j => j.org === org.id);
    if (p.id === org.owner || !job.unpaidMin || !job.wageCents) continue;
    const pay = Math.min(Math.max(0, org.cents), Math.trunc(job.wageCents * job.unpaidMin / 60));
    org.cents -= pay; p.cents += pay; job.unpaidMin = 0; rec.wages += pay;
    ev.outcome.paid[p.id] = pay;
  }
  const ob = org.business;
  const hired = (org.extraStaff ?? 0) - (ob.baseExtraStaff ?? 0);
  if (hired > 0) { const c = hired * (ob.extraStaffWeekCents ?? 0); org.cents -= c; rec.wages += c; ev.outcome.extraStaff = c; }
  if (ob.ownerDrawCents && org.owner) { const c = Math.min(Math.max(0, org.cents - ob.minCashCents), ob.ownerDrawCents); org.cents -= c; get(world.state, org.owner).cents += c; ev.outcome.draw = c; }
}

function payRent(world, c, t) {
  if (!c.payDay || fromMinutes(t).day !== c.payDay) return;
  if (c.starts && t < c.starts) return;
  if (c.ends && t >= c.ends) { c.status = 'ended'; append(world, { type: 'contract', ok: true, verb: 'end', actor: c.id, outcome: { contract: c.id }, causes: [] }); return; }
  const tenant = get(world.state, c.tenant), landlord = get(world.state, c.landlord);
  const paid = Math.min(Math.max(0, tenant.cents), c.rentCents);
  tenant.cents -= paid; landlord.cents += paid;
  append(world, { type: 'business', ok: true, verb: 'rent', actor: c.tenant, outcome: { contract: c.id, to: c.landlord, cents: paid, due: c.rentCents, arrears: c.rentCents - paid }, causes: [] });
}

function payLoan(world, c, t) {
  if (!c.payDay || fromMinutes(t).day !== c.payDay || (c.repayFrom && t < c.repayFrom)) return;
  const b = get(world.state, c.borrower), l = get(world.state, c.lender);
  const due = Math.min(c.balanceCents, c.monthlyCents);
  const paid = Math.min(Math.max(0, b.cents), due);
  b.cents -= paid; l.cents += paid; c.balanceCents -= paid;
  if (c.balanceCents <= 0) c.status = 'repaid';
  append(world, { type: 'business', ok: true, verb: 'repay', actor: c.borrower, outcome: { contract: c.id, to: c.lender, cents: paid }, causes: [] });
}


/** A business's month as its owner sees it, from the last four weeks of its books (whole cents). */
export function monthlyBooks(world, org) {
  // whole days only (today is still under way); a month is 30 days of that sample, closed days included
  const days = (org.books?.days ?? []).filter(x => !x.partial).slice(-28);
  const ob = org.business;
  const sum = k => days.reduce((s, d) => s + d[k], 0);
  const n = Math.max(1, days.length);
  // before there is history, the business block's typical month stands in
  const takings = days.length >= 7 ? Math.trunc(sum('takings') * 30 / n) : ob.typicalMonthTakingsCents;
  const wagesStaff = list(world.state, 'person', p => activeJobs(p).some(j => j.org === org.id && j.wageCents && p.id !== org.owner))
    .reduce((s, p) => s + Math.trunc(activeJobs(p).find(j => j.org === org.id).wageCents * (activeJobs(p).find(j => j.org === org.id).hoursPerWeek ?? 30) * 13 / 3), 0);
  const hired = Math.max(0, (org.extraStaff ?? 0) - (ob.baseExtraStaff ?? 0));
  const fixed = ob.dailyOverheadCents * 26 + wagesStaff + hired * (ob.extraStaffWeekCents ?? 0) * 13 / 3 + (ob.ownerDrawCents ?? 0) * 13 / 3;
  return { takings, foodPct: ob.foodPct, fixed: Math.trunc(fixed), days: days.length };
}
