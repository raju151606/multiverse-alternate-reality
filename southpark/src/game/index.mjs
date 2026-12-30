// The game layer: Luis Delgado's life on the block (phase2/slice1-cafe). It runs the life simulation
// (life/, deterministic) beside the street simulation, keeps their clocks together, turns the player's
// position into life places, draws the named people (walkers.mjs → people.mjs), and offers the player
// what he can do (life/src/play.mjs) through the HUD. Built as its own file (dist/game.js), loaded by
// main.mjs once the street is up. It only proposes inputs to the life world; it never edits life state.
import scenario from '../../../life/scenarios/cafe-lease.json';
import { createWorld as createLife, advance, propose } from '../../../life/src/world.mjs';
import { saveCompact, loadCompact } from '../../../life/src/save.mjs';
import { talkActs, contextActs, journal, reachable, doingText, businessNow, fixtureActs, doorActs, goTo } from '../../../life/src/play.mjs';
import { reactionsTo } from '../../../life/src/reactions.mjs';
import { siteOf, roomOf, entryRoom, roomById, stationOf } from '../../../life/src/interiors/index.mjs';
import { KINDS } from '../../../life/src/interiors/catalog.mjs';
import { createInteriors } from './interiors-view.mjs';
import { get, list } from '../../../life/src/store.mjs';
import { feel, feelWords } from '../../../life/src/people.mjs';
import { whenText, dayText, clockText, dollars } from '../../../life/src/calendar.mjs';
import { placeAnchors, doorsNear } from './places.mjs';
import { createWalkers } from './walkers.mjs';
import { createHud } from './hud.mjs';

const SAVE_KEY = 'sp2000.life.v3'; // v3: trade one customer at a time and the day before the start (life/src/trade.mjs, prelude.mjs); v2 saves do not load
const TICK = 5;          // the street hands the life sim whole 5-minute steps
const TALK_R = 4.2;      // metres: close enough to talk
const LABEL_R = 18;      // metres: names show this close
const GROUP = { chat: 'Talk', ask: 'Ask about', tell: 'Tell', persuade: 'Persuade', request: 'Ask for', give: 'Offer', lie: 'Lie', threaten: 'Threaten', show: 'Show', interview: 'Interview' };
/** Facts about Luis, as he would read them: "Luis has applied…" → "You have applied…". */
const you = s => String(s).replace(/\bLuis Delgado\b|\bLuis\b/g, 'you').replace(/\byou has\b/g, 'you have').replace(/\byou is\b/g, 'you are').replace(/\byou's\b/g, 'your').replace(/^you/, 'You');
/** A line spoken to Luis that names him in full: "…. Luis Delgado took $50" → "…. You took $50". */
const toYou = s => String(s).replace(/\bLuis Delgado\b/g, 'you').replace(/(^|[.!?]\s+)you\b/g, (m, a) => a + 'You');
const CTX_GROUP = { work: 'Work', till: 'The till', item: 'Here', offer: 'Answer', rest: 'Time', travel: 'Go further', move: 'Go' };

export async function startGame({ world, camera, THREE, scene, renderer, tex, buildings, toast, resumed }) {
  const params = new URLSearchParams(location.search);
  const hud = createHud();
  const LUIS = scenario.player;
  let life, anchors, walkers, jumped = true, dirty = false, zone = null, seen = 0;
  const v3 = new THREE.Vector3();

  // ------------------------------------------------------------ start, resume, new game
  function fresh(seed) {
    life = createLife(structuredClone(scenario), seed, { snapshotEvery: 0 });
    seen = life.log.length;
  }
  function setup() {
    anchors = placeAnchors(world.layout, world.pedGraph, list(life.state, 'place'));
    walkers = createWalkers(world.layout, world.pedGraph, anchors);
    world.setClock(life.state.t);
    jumped = true;
  }
  let restored = false;
  try {
    const raw = !params.has('newgame') && localStorage.getItem(SAVE_KEY);
    if (raw) {
      const data = JSON.parse(raw);
      life = loadCompact(data);
      seen = life.log.length;
      restored = true;
      setup();
      if (data.view && !resumed) world.placePlayer(data.view.x, data.view.z, data.view.h);
    }
  } catch (e) { console.warn('[game] save not loaded:', e.message); localStorage.removeItem(SAVE_KEY); }
  if (!restored) { fresh(+(params.get('lifeseed') || ((Date.now() % 1000000007) >>> 0))); setup(); }
  window.__life = () => life; // debug and tests
  void renderer;
  // building insides: streamed near the player, drawn from the life world's interiors (interiors-view.mjs)
  const inter = scene ? createInteriors({ THREE, scene, world, buildings, tex, life: () => life, debugAll: params.get('interiors') === 'all' }) : null;
  window.__interiors = inter; // debug and tools
  if (restored && inter) { const v = JSON.parse(localStorage.getItem(SAVE_KEY) || '{}').view; if (v?.y > 0.5 && !resumed) enterAt(v.x, v.z, v.h, v.y); }

  function newGame() {
    localStorage.removeItem(SAVE_KEY);
    fresh((Date.now() % 1000000007) >>> 0);
    setup();
    world.placePlayer(world.layout.spawn.x, world.layout.spawn.z, world.layout.spawn.heading);
    zone = null; hud.close();
    introNotice();
    save();
  }
  function save() {
    const p = world.state.player;
    try { localStorage.setItem(SAVE_KEY, JSON.stringify(saveCompact(life, { view: { x: +p.x.toFixed(2), z: +p.z.toFixed(2), h: +p.heading.toFixed(3), y: +p.y.toFixed(2) } }))); dirty = false; }
    catch (e) { console.warn('[game] autosave failed:', e.message); }
  }
  setInterval(() => { if (dirty) save(); }, 3000);
  addEventListener('pagehide', save);

  // ------------------------------------------------------------ the two clocks
  const luis = () => get(life.state, LUIS);
  const nameOf = id => get(life.state, id)?.name ?? id;
  const shortOf = id => get(life.state, id)?.short ?? nameOf(id);
  function runLife(minutes, skip) {
    if (minutes <= 0) return;
    const before = life.log.length;
    advance(life, minutes);
    if (skip) { world.setClock(life.state.t); jumped = true; }
    dirty = true;
    report(before);
  }
  // the life clock trails the clock on screen by up to one step; before the player chooses or acts it
  // catches up, so the menu offers what is on screen (a customer at the counter) and acts start from it
  function catchUp() { const lag = Math.floor(world.clockMinutes()) - life.state.t; if (lag > 0) runLife(lag, false); return lag > 0; }
  function syncClock() {
    const s = Math.floor(world.clockMinutes()), lag = s - life.state.t;
    if (lag >= TICK) { runLife(lag - (lag % TICK), false); if (lastFeel) reportFeelings(); else lastFeel = feelings(); }
    else if (lag < 0) world.setClock(life.state.t);
  }

  // ------------------------------------------------------------ what Luis notices
  function report(from) {
    for (let i = seen; i < life.log.length; i++) { // every event once, the action itself included
      const e = life.log[i];
      if (e.type === 'letter' && e.outcome?.to === LUIS) {
        const claims = (e.outcome.knowledge ?? []).map(k => get(life.state, k)?.claim).filter(Boolean);
        hud.pushNotice(`<b>Post from ${hud.esc(nameOf(e.actor))}</b>${claims.map(c => `<span>${hud.esc(you(c))}</span>`).join('')}`, 9000);
      } else if (e.type === 'action' && e.verb === 'converse' && e.outcome?.with === LUIS && e.actor !== LUIS) {
        hud.pushNotice(`<b>${hud.esc(shortOf(e.actor))}</b>${npcSaid(e)}`, 8000);
      } else if (e.type === 'action' && (e.verb === 'take-till' || e.verb === 'take-item') && e.actor === LUIS) {
        const saw = (e.outcome?.witnesses ?? []).filter(w => w.noticed).map(w => shortOf(w.id));
        const what = e.verb === 'take-till' ? `You take ${dollars(e.outcome.cents, true)} from the till.` : `You take ${hud.esc(get(life.state, e.outcome?.item)?.name ?? 'it')}.`;
        hud.pushNotice(`<b>${e.verb === 'take-till' ? 'The till' : 'Taken'}</b><span>${what}</span>` + (saw.length ? `<i class="down">${hud.esc(saw.join(' and '))} saw you do it.</i>` : `<span class="dim">Nobody seemed to notice.</span>`), 6000);
      } else if (e.type === 'action' && e.verb === 'converse' && e.actor === LUIS && !hud.kind) {
        // (shown in the conversation panel when it is open)
      } else if (e.type === 'action' && e.verb === 'converse' && e.actor !== LUIS && e.outcome?.with !== LUIS && get(life.state, e.actor)?.place === luis().place) {
        // two people talking where Luis is: he sees them at it, and hears what was said if the overhearing rule says so
        const heard = (e.outcome?.overheard ?? []).filter(o => o.who === LUIS).map(o => get(life.state, o.knowledge)?.claim).filter(Boolean);
        if (inter && e.outcome?.say) inter.react(e.outcome.with ?? e.input?.action?.to ?? e.actor, e.actor, e.outcome.say, 4200);
        if (heard.length) hud.pushNotice(`<b>You overhear ${hud.esc(shortOf(e.actor))}</b>${heard.map(c => `<span>“${hud.esc(you(c))}”</span>`).join('')}<i class="learn">It goes in your journal.</i>`, 8000);
      } else if (e.verb === 'small-talk') {
        const heard = (e.outcome?.overheard ?? []).filter(o => o.who === LUIS).map(o => get(life.state, o.knowledge)?.claim).filter(Boolean);
        if (heard.length) hud.pushNotice(`<b>Two customers at a table</b>${heard.map(c => `<span>“${hud.esc(c)}”</span>`).join('')}<i class="learn">You overheard it.</i>`, 7000);
      } else if (e.verb === 'cash-up' && e.outcome?.short >= (life.initial.params?.tillTolerance ?? 500) && get(life.state, e.actor)?.place === luis().place) {
        hud.pushNotice(`<b>Cash-up</b><span>${hud.esc(shortOf(e.actor))} counts the till twice. It is ${dollars(e.outcome.short)} short.</span>`, 8000);
      } else if (e.verb === 'cover' && e.outcome?.for === LUIS) {
        hud.pushNotice(`<b>${hud.esc(shortOf(e.actor))} serves your customer</b><span class="dim">Someone waited at the counter and you did not serve them.</span>`, 5000);
      }
      // reactions: whoever saw it turns and says something (life/src/reactions.mjs)
      if (inter) for (const r of reactionsTo(life, e)) inter.react(r.who, r.look === LUIS ? 'player' : r.look, r.text);
      if (inter && e.type === 'action' && e.verb === 'take-till' && inside?.e.place) {
        const site = siteOf(life, inside.e.place), till = site?.interior.fixtures.find(f => (f.tags ?? []).includes('till'));
        if (till) inter.flashTill(till.id);
      }
    }
    seen = life.log.length;
  }
  /** What someone said to Luis on their own initiative (the event's `say` is the listener's, Luis's, reply). */
  function npcSaid(e) {
    const o = e.outcome, who = shortOf(e.actor), esc = hud.esc;
    const claims = (o.learned ?? []).filter(l => l.who === LUIS).map(l => get(life.state, l.knowledge)?.claim).filter(Boolean);
    const topic = e.topic ? (life.initial.topics?.[e.topic]?.title ?? e.topic.replace(/^topic:/, '')) : null;
    let main;
    if (o.act === 'tell' && claims.length) main = claims.map(c => `<span>“${esc(you(c))}”</span>`).join('');
    else if (o.act === 'confront' || o.act === 'fire') return `<span>“${esc(toYou(o.say ?? ''))}”</span>`;
    else if (o.act === 'ask') main = `<span>${esc(who)} asks you about ${esc(topic ?? 'something')}.</span>` + claims.map(c => `<span>“${esc(you(c))}”</span>`).join('');
    else if (o.act === 'persuade') main = `<span>${esc(who)} tries to talk you round.</span>`;
    else if (o.act === 'request') main = `<span>${esc(who)} asks you for something.</span>`;
    else if (o.act === 'chat') main = `<span>${esc(who)} stops for a word with you.</span>`;
    else main = `<span>${esc(who)} talks with you.</span>` + claims.map(c => `<span>“${esc(you(c))}”</span>`).join('');
    return main + (o.say && o.act !== 'tell' ? `<span class="dim">You: “${esc(o.say)}”</span>` : '');
  }

  function learned(e) {
    return (e.outcome?.learned ?? []).filter(l => l.who === LUIS).map(l => `<i class="learn">You learn: ${hud.esc(you(get(life.state, l.knowledge)?.claim ?? ''))}</i>`).join('');
  }
  function introNotice() {
    hud.pushNotice(`<b>Friday 14 January 2000, 16:30</b><span>You are Luis Delgado, 23, barista at your mother Rosa's Oval Park Café. A letter came from the landlord last week; Mum read it and went quiet.</span><span class="dim">E talk · F things to do · J journal</span>`, 12000);
  }
  if (!restored) introNotice();
  else hud.pushNotice(`<b>Welcome back</b><span>${hud.esc(whenText(life.state.t))}, ${hud.esc(nameOf(luis().place))}.</span>`, 5000);

  // ------------------------------------------------------------ doing things
  // ------------------------------------------------------------ how people feel about Luis, before and after
  // Trust moves in many places (a conversation, a theft someone saw, a cash-up that comes out short, a
  // rumour); the HUD compares everyone's feelings about Luis after each step and says what changed.
  let lastFeel = null;
  function feelings() { const m = new Map(); for (const q of list(life.state, 'person', q => q.id !== LUIS)) { const f = feel(life, q.id, LUIS); m.set(q.id, { trust: f.trust, like: f.like }); } return m; }
  function feelChanges() {
    const now = feelings(), out = [];
    if (lastFeel) for (const [id, f] of now) {
      const b = lastFeel.get(id); if (!b) continue;
      const dt = f.trust - b.trust, dl = f.like - b.like;
      if (dt || dl) out.push({ id, dt, dl, f });
    }
    lastFeel = now;
    return out;
  }
  function feelLines(ch) {
    const sign = n => (n > 0 ? '+' : '−') + Math.abs(n);
    return ch.map(c => {
      const bits = [];
      if (c.dt) bits.push(`trust ${sign(c.dt)} → ${c.f.trust}`);
      if (c.dl) bits.push(`liking ${sign(c.dl)} → ${c.f.like}`);
      return `<i class="${c.dt + c.dl >= 0 ? 'up' : 'down'}">${hud.esc(shortOf(c.id))}: ${bits.join(', ')}</i>`;
    }).join('');
  }
  function reportFeelings() {
    const ch = feelChanges();
    if (ch.length) hud.pushNotice(`<b>How people feel about you</b>${feelLines(ch)}`, 7000);
  }

  function perform(act, { inTalk = false } = {}) {
    if (!lastFeel) lastFeel = feelings();
    // serving one customer by hand plays out in front of you: the clock runs on
    if (act.action?.verb === 'serve' && act.action.until === undefined) act = { ...act, live: true };
    // back to the post: the body walks there
    if (act.station && act.action?.verb === 'go' && inter && inside?.e.place && !walking) {
      const st = stationOf(life, LUIS, luis().shift?.org);
      if (st) { walkToPost({ label: act.label, action: null, advance: 0 }, st); return null; }
    }
    // work is done at the post: walk there first (behind the counter), then start
    if (act.first && inter && inside?.e.place && !walking) {
      const st = stationOf(life, LUIS, act.action?.to ?? luis().shift?.org);
      if (st && !st.rooms.includes(roomOf(life, LUIS))) { walkToPost(act, st); return null; }
    }
    // the life clock catches up with the clock on screen first, so what you act on is what you see
    // (it otherwise trails it by up to one 5-minute step)
    if (catchUp()) {
      // an act that runs to a set time (sleep until 06:30, wait for the door to open) still ends there
      if (Number.isInteger(act.waitUntil)) act = { ...act, waitFirst: Math.max(0, act.waitUntil - life.state.t) };
      if (Number.isInteger(act.action?.until) && typeof act.advance === 'number' && act.advance > 0) act = { ...act, advance: Math.max(0, act.action.until - life.state.t) };
    }
    const before = life.log.length;
    const placeBefore = luis().place;
    if (act.waitFirst > 0) runLife(act.waitFirst, true);
    if (act.first && !(stationOf(life, LUIS, act.action?.to)?.rooms ?? [roomOf(life, LUIS)]).includes(roomOf(life, LUIS))) propose(life, { by: { kind: 'player' }, actor: LUIS, ...act.first });
    const r = act.action ? propose(life, act.action) : null;
    let mins = r?.ok ? (r.event.minutes ?? 0) : 0;
    if (act.advance !== 'travel') mins = Math.max(mins, act.advance ?? 0);
    // serving by hand, or serving whoever comes: the clock runs on and you see it happen
    if (act.live) mins = 0;
    dirty = true;
    if (mins > 0) runLife(mins, true); else report(before);
    // a journey off the block, or back: the body waits at the gateway
    const now = luis().place;
    if (now !== placeBefore) {
      const off = get(life.state, now)?.offstage ? now : get(life.state, placeBefore)?.offstage ? placeBefore : null;
      const g = off && anchors.get(off);
      if (off === now && inter && get(life.state, now)?.site) enterPlace(now); // Errandly: arrive inside its office
      else if (g) world.placePlayer(g.x, g.z);
    }
    if (r?.ok && (act.action?.verb === 'sit' || act.action?.verb === 'sleep') && act.action.fixture) seatPlayer(act.action.fixture);
    if (r && !r.ok) toast(r.refusal.reason);
    if (inTalk) { if (r) r.feel = feelChanges(); } else reportFeelings();
    return r;
  }

  // ------------------------------------------------------------ walking to work: the body goes to its post before a shift starts
  let walking = null; // { pts, k, act }
  function walkToPost(act, st) {
    const e = inside.e, sp = inter.servePlace(e.lotId);
    const to = sp ? { x: sp.local.x, z: sp.local.z, floor: 0 } : { x: st.spot.x, z: st.spot.z, floor: 0 };
    const p = P(), pts = inter.debugPath(e.lotId, { x: p.x, z: p.z, floor: inside.floor }, to);
    if (!pts?.length) { toast('You work ' + st.words + ': go to ' + st.roomName + ' first.'); return; }
    walking = { pts, k: 0, act, h: sp?.h ?? p.heading, y: e.floors[0] };
    toast('You go ' + st.words + '.');
  }
  function stepWalk(dt) {
    if (!walking) return;
    const p = P();
    if (p.moving) { walking = null; return; } // the player took over
    let step = 1.5 * dt;
    while (step > 0 && walking.k < walking.pts.length) {
      const q = walking.pts[walking.k], dx = q.x - p.x, dz = q.z - p.z, d = Math.hypot(dx, dz);
      if (d <= step) { world.placePlayer(q.x, q.z, d > 0.01 ? Math.atan2(dx, dz) : p.heading, walking.y); walking.k++; step -= d; }
      else { world.placePlayer(p.x + dx / d * step, p.z + dz / d * step, Math.atan2(dx, dz), walking.y); step = 0; }
    }
    if (walking.k >= walking.pts.length) {
      const w = walking; walking = null;
      world.placePlayer(p.x, p.z, w.h, w.y);
      syncInside();
      perform(w.act);
    }
  }

  // ------------------------------------------------------------ where the body is
  const P = () => world.state.player;
  const viewMinute = () => Math.max(life.state.t, world.clockMinutes());
  const placeRec = () => get(life.state, luis().place);
  const offstage = () => !!placeRec()?.offstage;
  // indoors: the room under the body is the room Luis is in (crossing a doorway proposes the step)
  let triedRoom = null, inside = null;
  function syncInside() {
    const p = P();
    inside = inter?.locate(p.x, p.z, p.y) ?? null;
    if (!inside?.room) { if (inside && !inside.room) inside = null; return false; }
    const place = inside.e.place;
    if (!place) return true; // a generated building (debug): no life place, the street goes on
    const L = luis(), want = place + '|' + inside.room.id;
    if ((L.place !== place || roomOf(life, LUIS) !== inside.room.id) && triedRoom !== want) {
      triedRoom = want;
      const r = propose(life, { verb: 'go', actor: LUIS, to: place, room: inside.room.id, by: { kind: 'player' } });
      dirty = true; report(life.log.length - 1);
      if (!r.ok) toast(r.refusal.reason);
      else { triedRoom = null; if (r.event?.outcome?.breach || r.event?.breaches?.length) toast('You have no business being here.'); }
    }
    return true;
  }
  function syncZone() {
    if (hud.kind) return;
    const p = P(), here = luis().place, a = anchors.get(here);
    if (syncInside()) return;
    // walked out of a drawn building: back on the street (or, from Errandly across Bryant, back to South Park)
    if (inter?.live.size && get(life.state, here)?.site && inter.live.has(lotOfPlace(here))) {
      if (offstage()) { const back = goTo(life, 'place:street', LUIS); if (back) perform(back); return; }
      zone = null; go(outdoor(p)); return;
    }
    if (offstage()) return;
    if (a?.kind === 'door') {
      // inside: walking away from the door takes him back out
      if (Math.hypot(p.x - a.x, p.z - a.z) > 3.2) { zone = null; go(outdoor(p)); }
      return;
    }
    const want = outdoor(p);
    if (want !== here) go(want);
  }
  function outdoor(p) {
    const d = world.layout.stadiumDist(p.x, p.z), lim = world.layout.SP.innerCurb;
    if (zone === 'place:park') zone = d < lim + 0.2 ? 'place:park' : 'place:street';
    else zone = d < lim - 0.8 ? 'place:park' : 'place:street';
    return zone;
  }
  function go(place) { const r = propose(life, { verb: 'go', actor: LUIS, to: place, by: { kind: 'player' } }); dirty = true; report(life.log.length - 1); return r; }

  // people Luis can talk to right now, nearest first (his own eyes for those outdoors)
  function talkable() {
    const p = P(), can = new Set(reachable(life).map(q => q.id));
    const out = [];
    const inside = !placeRec()?.outdoor;
    for (const id of can) {
      const b = walkers.bodies.get(id);
      if (inside || offstage()) { if (get(life.state, id).place === luis().place) out.push({ id, d: 0 }); continue; }
      if (b?.visible) { const d = Math.hypot(b.x - p.x, b.z - p.z); if (d <= TALK_R) out.push({ id, d }); }
    }
    return out.sort((a, b) => a.d - b.d || (a.id < b.id ? -1 : 1));
  }
  function nearBodies() {
    const p = P(), out = [];
    for (const [id, b] of walkers.bodies) if (b.visible) { const d = Math.hypot(b.x - p.x, b.z - p.z); if (d <= TALK_R) out.push({ id, d }); }
    return out.sort((a, b) => a.d - b.d);
  }

  // ------------------------------------------------------------ the conversation panel
  let talk = null; // { with, lines: [] }
  function openTalk(id) { talk = { with: id, lines: [] }; drawTalk(); }
  function drawTalk(keepSel) {
    const q = get(life.state, talk.with), f = feel(life, talk.with, LUIS), w = feelWords(f);
    const acts = talkActs(life, talk.with);
    const options = acts.map(a => ({ label: you(a.label.replace(/^Tell: /, '').replace(/^Lie: /, '')), group: GROUP[a.group] ?? a.group, act: a }));
    options.push({ label: 'Leave', group: ' ', leave: true });
    const body = talk.lines.slice(-4).map(l => l).join('') || `<p class="dim">${hud.esc(doingText(life, q))}</p>`;
    hud.open({
      kind: 'talk', title: q.name, keepSel, scrollTop: 1e6,
      sub: `${hud.esc(q.role ?? '')}<br><span class="feel">${hud.esc(w.warmth)}; ${hud.esc(w.faith)} · trust ${f.trust} · liking ${f.like}</span>`,
      body, options,
      onPick: i => {
        const o = options[i];
        if (o.leave) { hud.close(); return; }
        const before = life.log.length;
        const r = perform(o.act, { inTalk: true });
        const e = r?.ok ? r.event : null;
        const said = `<p class="me">${o.group === 'Lie' ? 'You lie: ' : o.group === 'Tell' ? 'You tell: ' : ''}${hud.esc(o.label)}</p>`;
        if (!r?.ok) talk.lines.push(said + `<p class="dim">${hud.esc(r?.refusal?.reason ?? '')}</p>`);
        else talk.lines.push(said + `<p class="them">“${hud.esc(e.outcome.say ?? '…')}”</p>${feelLines(r.feel ?? [])}${learned(e)}`);
        void before;
        if (reachable(life).some(x => x.id === talk.with)) drawTalk(true);
        else { hud.close(); toast(shortOf(talk.with) + ' has gone.'); }
      },
      onClose: () => { talk = null; },
    });
  }

  // ------------------------------------------------------------ the actions panel
  function actionOptions() {
    const p = P(), here = luis().place, a = anchors.get(here), opts = [];
    const walkIn = d => inter?.live.has(lotOfPlace(d.place)); // a drawn building: walk in through its door
    if (a?.kind === 'door' && !inside) opts.push({ label: 'Go back outside', group: 'Go', run: () => { zone = null; go(outdoor(p)); } });
    else if (!offstage() && !inside) for (const d of doorsNear(anchors, p.x, p.z, 6)) if (d.place !== here && !walkIn(d)) opts.push({ label: 'Go into ' + d.name, group: 'Go', run: () => { const r = go(d.place); if (!r.ok) toast(r.refusal.reason); } });
    for (const c of contextActs(life)) {
      // serving by hand happens in front of you (the clock runs on); the hour-long shortcuts skip ahead as before
      const live = c.action?.verb === 'serve' && c.action.until === undefined;
      opts.push({ label: c.label, group: CTX_GROUP[c.group] ?? c.group, run: () => perform(live ? { ...c, live: true } : c), notice: c.notice });
      if (c.label === 'Work for an hour' && c.action?.verb === 'serve') opts.push({ label: 'Keep serving whoever comes (watch the shift go by)', group: CTX_GROUP.work, run: () => perform({ ...c, action: { ...c.action, until: luis().shift.until }, live: true }) });
    }
    opts.push({ label: 'New game…', group: 'Game', run: () => confirmNewGame() });
    return opts;
  }
  function confirmNewGame() {
    hud.open({
      kind: 'confirm', title: 'Start a new game?', body: '<p>Luis goes back to Friday 14 January, 16:30, and everything that has happened since is forgotten.</p>',
      options: [{ label: 'Yes, start over' }, { label: 'No, keep playing' }],
      onPick: i => { hud.close(); if (i === 0) newGame(); },
    });
  }
  function openActions(keepSel) {
    catchUp();
    const opts = actionOptions();
    const biz = luis().place === 'place:cafe' ? businessNow(life, 'org:cafe', viewMinute()) : null;
    const notices = opts.filter(o => o.notice).map(o => `<p class="dim">${hud.esc(o.notice)}</p>`);
    const uniq = [...new Set(notices)].join('');
    hud.open({
      kind: 'actions', title: nameOf(luis().place), keepSel,
      sub: hud.esc(whenText(life.state.t)) + (biz ? ` · ${biz.open ? 'open' : 'closed'}: ${biz.customers} customer${biz.customers === 1 ? "" : "s"} today, takings ${dollars(biz.takings, true)}` : ''),
      body: uniq,
      options: opts.map(o => ({ label: o.label, group: o.group })),
      onPick: i => { hud.close(); opts[i].run(); },
    });
  }

  // ------------------------------------------------------------ the journal
  let jTab = 0;
  function openJournal() {
    const j = journal(life), e = hud.esc;
    const tabs = ['Situations', 'Deadlines', 'People', 'Recent'].map((label, i) => ({ label: (i + 1) + ' ' + label, on: i === jTab }));
    let body = '';
    if (jTab === 0) body = j.situations.map(s => `<h4>${e(s.title)}</h4><ul>${s.facts.map(f => `<li>${e(you(f.text))}${f.via ? `<em> (from ${e(f.via)})</em>` : ''}${f.lie ? '<em> (your story)</em>' : ''}</li>`).join('')}</ul>`).join('') || '<p class="dim">Nothing yet.</p>';
    if (jTab === 1) body = `<ul>${j.deadlines.map(d => `<li><b>${e(d.rel)}</b> ${e(d.text)}</li>`).join('')}</ul>` + (j.jobs.length ? `<h4>Work</h4><ul>${j.jobs.map(x => `<li>${e(x.role)} at ${e(x.org)}, ${e(x.pay)}${x.starts ? ', from ' + e(x.starts) : ''}</li>`).join('')}</ul>` : '');
    if (jTab === 2) body = `<table>${j.people.map(p => `<tr><td><b>${e(p.name)}</b><br><span class="dim">${e(p.role ?? '')}</span></td><td>${e(p.words)}<br><span class="dim">trust ${p.trust} · liking ${p.like}${p.doing ? ' · ' + e(p.doing) : ''}</span></td></tr>`).join('')}</table>`;
    if (jTab === 3) body = j.recent.length ? `<ul>${j.recent.map(r => `<li><b>${e(r.when)}</b> ${e(you(r.text))}</li>`).join('')}</ul>` : '<p class="dim">Nothing yet.</p>';
    hud.open({
      kind: 'journal', title: 'Journal', sub: `${e(j.now)} · ${e(j.moneyText)} · ${e(j.place)}`, tabs, body,
      foot: '<span class="dim">1–4 pages · Esc close</span> <button data-act="new">New game</button>',
      onTab: i => { jTab = i; openJournal(); },
      onAct: a => { if (a === 'new') confirmNewGame(); },
    });
  }

  // ------------------------------------------------------------ insides: arriving, sitting, things and doors near the body
  const lotOfPlace = id => get(life.state, id)?.site?.building?.slice(4) ?? null;
  function ensureLive(lotId) {
    if (inter.live.has(lotId)) return inter.live.get(lotId);
    if (inter.live.size >= (inter.stats().slots)) {
      const p = P(); let far = null, fd = -1;
      for (const id of inter.live.keys()) { const l = inter.lots.get(id).entry, d = Math.hypot(l.x - p.x, l.z - p.z); if (d > fd) { fd = d; far = id; } }
      inter.drop(far);
    }
    return inter.build(lotId);
  }
  /** Put the body inside a building (an arrival across town, a debug jump): just inside its street door. */
  function enterPlace(x, debug = false) {
    if (!inter) return false;
    const lotId = String(x).startsWith('lot:') ? String(x).slice(4) : lotOfPlace(x);
    if (!lotId || !inter.lots.has(lotId) || !inter.factsOf(lotId)) return false;
    if (!inter.placeOfLot(lotId)) { if (!debug) return false; inter.forced.add(lotId); }
    const e = ensureLive(lotId), d = e.it.doors.find(q => q.kind === 'street');
    const room = e.it.rooms.find(r => r.id === d.a);
    const lz = Math.min(room.z1 - 60, d.z + 160), lx = Math.max(room.x0 + 60, Math.min(room.x1 - 60, d.x));
    const w = inter.toWorldOf(e, lx, lz), h = inter.headingOf(e, 0);
    world.placePlayer(w.x, w.z, h, e.floors[0]);
    inside = inter.locate(w.x, w.z, e.floors[0]);
    triedRoom = null;
    if (e.place && luis().place !== e.place) { const r = propose(life, { verb: 'go', actor: LUIS, to: e.place, room: room.id, by: { kind: 'player' } }); dirty = true; report(life.log.length - 1); void r; }
    inter.jump();
    return true;
  }
  function enterAt(x, z, h, y) {
    for (const [id, l] of inter.lots) {
      if (!l.entry || !inter.drawable(id)) continue;
      if (x < l.x0 - 1 || x > l.x1 + 1 || z < l.z0 - 1 || z > l.z1 + 1) continue;
      ensureLive(id);
      world.placePlayer(x, z, h, y);
      return true;
    }
    return false;
  }
  /** Sitting down (or lying down) puts the body on the seat. */
  function seatPlayer(fid) {
    if (!inside?.e.place) return;
    const site = siteOf(life, inside.e.place), f = site && site.interior.fixtures.find(q => q.id === fid);
    if (!f) return;
    const sp = (KINDS[f.kind].spots ?? [])[0] ?? { x: 0, z: 0, r: 0 };
    const [dx, dz] = turnOf(sp.x, sp.z, f.rot);
    const w = inter.toWorldOf(inside.e, f.x + dx, f.z + dz);
    world.placePlayer(w.x, w.z, inter.headingOf(inside.e, (sp.r + f.rot) & 3), inside.e.floors[f.floor]);
  }
  const turnOf = (lx, lz, rot) => [[lx, lz], [lz, -lx], [-lx, -lz], [-lz, lx]][rot & 3];
  function camLimit() {
    if (!inside?.room) return null;
    const e = inside.e, f = inside.floor;
    return { dist: 3.3, ceil: e.g.yOf(f) + e.g.hOf(f) - 0.22 };
  }
  /** What is within reach: a fixture inside, a door (locked ones are worth a prompt), a stranger's door outside. */
  function nearThing() {
    const p = P();
    if (inside?.room) {
      const e = inside.e;
      const d = inter.doorNear(e, inside.x, inside.z, inside.floor);
      if (d && e.place) {
        const da = doorActs(life, e.place, d.id);
        if (da?.locked || (d.kind === 'street' && offstage())) return { door: d, acts: da, e };
      }
      const f = inter.fixtureNear(e, inside.x, inside.z, inside.floor);
      if (f && e.place) { const acts = fixtureActs(life, f.id); if (acts.length) return { fixture: f, acts, e }; }
      return null;
    }
    for (const [id, e] of inter?.live ?? []) {
      if (!e.place) continue;
      const d = inter.doorOf(id);
      if (Math.hypot(d.x + d.nx * 0.6 - p.x, d.z + d.nz * 0.6 - p.z) < 1.6) {
        const da = doorActs(life, e.place, d.door.id);
        if (da?.locked) return { door: d.door, acts: da, e };
      }
    }
    for (const [id, l] of inter?.lots ?? []) {
      if (!l.entry || inter.live.has(id) || inter.placeOfLot(id)) continue;
      if (Math.abs(l.entry.x - p.x) > 2 || Math.abs(l.entry.z - p.z) > 2) continue;
      if (Math.hypot(l.entry.x - p.x, l.entry.z - p.z) < 1.5 && inter.factsOf(id)) return { stranger: id };
    }
    return null;
  }
  const cap = s => s.charAt(0).toUpperCase() + s.slice(1);
  function openFixture(fid) {
    const site = inside?.e.place && siteOf(life, inside.e.place), f = site && site.interior.fixtures.find(q => q.id === fid);
    if (!f) return false;
    const acts = fixtureActs(life, fid);
    const options = acts.map(a => ({ label: a.label, group: CTX_GROUP[a.group] ?? cap(a.group), act: a }));
    options.push({ label: 'Other things to do…', group: ' ', more: true });
    const notes = [...new Set(acts.filter(a => a.notice).map(a => a.notice))].map(n => `<p class="dim">${hud.esc(n)}</p>`).join('');
    hud.open({
      kind: 'fixture', title: cap(KINDS[f.kind].name.replace(/^(a|an|the) /, '')), sub: hud.esc(roomById(site, f.room)?.name ?? ''), body: notes, options,
      onPick: i => { const o = options[i]; hud.close(); if (o.more) { openActions(); return; } const r = perform(o.act); if (r?.ok) afterAct(o.act, r); },
    });
    return true;
  }
  function afterAct(act, r) {
    const v = act.action?.verb, o = r.event?.outcome ?? {};
    if (v === 'buy') toast(`You pay ${dollars(o.cents ?? 0, true)}.`);
    if (v === 'serve' && o.visit) toast(`You take the order: ${o.wares?.length ? o.wares.length + ' item' + (o.wares.length > 1 ? 's' : '') : 'a coffee'}, ${dollars(o.cents ?? 0)}.`);
    if (v === 'serve' && o.steady) toast('You serve whoever comes, until ' + clockText(o.steady) + '.');
    if (v === 'read') toast('You read it.');
    if (v === 'use' && o.say) toast(o.say);
  }
  function openDoor(t) {
    const da = t.acts, opts = da.acts.filter(a => a.group === 'door' || a.action?.verb === 'travel' || (a.action?.verb === 'go' && t.door.kind === 'street' && offstage()));
    if (t.door.kind === 'street' && offstage()) { const back = goTo(life, 'place:street', LUIS); if (back) opts.unshift({ ...back, label: 'Head back to South Park' }); }
    const options = opts.map(a => ({ label: a.label, group: a.unlawful ? 'Break in' : 'The door', act: a }));
    options.push({ label: 'Leave it', group: ' ', leave: true });
    hud.open({
      kind: 'door', title: 'The door', body: da.reason ? `<p>${hud.esc(da.reason)}</p>` : '', options,
      onPick: i => {
        const o = options[i]; hud.close(); if (o.leave) return;
        if (o.act.unlawful) { confirmForce(o.act); return; }
        perform(o.act);
      },
    });
  }
  function confirmForce(act) {
    hud.open({
      kind: 'confirm', title: 'Force the lock?', body: '<p>Breaking in is a crime. Anyone who sees you will remember it, and the owners will find the damage.</p>',
      options: [{ label: 'Force it' }, { label: 'Leave it' }],
      onPick: i => { hud.close(); if (i === 0) { const r = perform(act); if (r?.ok) { const saw = (r.event.outcome?.witnesses ?? []).filter(w => w.noticed).map(w => shortOf(w.id)); toast(saw.length ? 'The lock gives. ' + saw.join(' and ') + ' saw you.' : 'The lock gives. Nobody seems to have seen.'); } } },
    });
  }

  // ------------------------------------------------------------ keys
  function key(e) {
    if (hud.kind === 'journal' && /^Digit[1-4]$/.test(e.code)) { jTab = +e.code.slice(5) - 1; openJournal(); return true; }
    if (hud.kind === 'journal' && e.code === 'KeyJ') { hud.close(); return true; }
    if (hud.kind === 'actions' && e.code === 'KeyF') { hud.close(); return true; }
    if (hud.key(e)) return true;
    if (e.code === 'KeyE') {
      const t = talkable();
      if (t.length) openTalk(t[0].id);
      else { const n = nearBodies()[0]; if (n) toast(shortOf(n.id) + ' is ' + doingText(life, get(life.state, n.id)) + '.'); else toast('Nobody to talk to here.'); }
      return true;
    }
    if (e.code === 'KeyF') {
      const t = nearThing();
      if (t?.fixture) openFixture(t.fixture.id);
      else if (t?.door) openDoor(t);
      else if (t?.stranger) toast(inter.strangerDoor(t.stranger).reason);
      else openActions();
      return true;
    }
    if (e.code === 'KeyJ') { openJournal(); return true; }
    return false;
  }

  // ------------------------------------------------------------ every frame
  const W = () => innerWidth, H = () => innerHeight;
  function project(x, y, z) { v3.set(x, y, z).project(camera); return v3.z < 1 && Math.abs(v3.x) < 1.1 && Math.abs(v3.y) < 1.1 ? { x: (v3.x + 1) / 2 * W(), y: (1 - v3.y) / 2 * H() } : null; }
  let hudT = 0, insideOf = new Map(), standing = false;
  function update(dt) {
    hud.start();
    world.state.timeScale = hud.kind ? 0 : 30; // the clock stops while a panel is open
    if (!hud.kind) syncClock();
    syncZone();
    stepWalk(Math.min(dt, 0.1));
    let named = walkers.update(life, Math.min(dt, 0.1), jumped), ins = [];
    if (inter) { if (jumped) inter.jump(); inter.update(Math.min(dt, 0.1), P()); ins = inter.people(Math.min(dt, 0.1)); named = named.concat(ins); }
    world.state.named = named;
    jumped = false;
    // sitting: the body sits while Luis is seated; walking off stands him up
    { const L0 = luis(), seated = !!(L0.seat && L0.seat.place === L0.place);
      if (seated && P().moving && !standing && !hud.kind) { standing = true; perform({ action: { verb: 'stand', actor: LUIS, by: { kind: 'player' } } }); }
      if (!seated) standing = false;
      const act = inter?.playerAct();
      P().pose = seated && !P().moving ? 'sit' : act && !P().moving ? act.pose : undefined; }
    // labels: named people near the player, and doors with people inside
    const p = P(), items = [];
    for (const [id, b] of walkers.bodies) {
      if (!b.visible) continue;
      const d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d > LABEL_R) continue;
      const s = project(b.x, (b.pose === 'sit' ? 1.45 : 2.05) + 0.15, b.z);
      if (s) items.push({ ...s, name: nameOf(id), sub: d < 8 ? doingText(life, get(life.state, id)) : '', alpha: Math.min(1, (LABEL_R - d) / 5) });
    }
    for (const b of ins) {
      if (!b.named) continue;
      const d = Math.hypot(b.x - p.x, b.z - p.z);
      if (d > 12 || Math.abs(b.y - p.y) > 2.5) continue;
      const s = project(b.x, b.y + (b.pose === 'sit' ? 1.45 : 2.05) + 0.15, b.z);
      if (s) items.push({ ...s, name: nameOf(b.named), sub: d < 6 ? doingText(life, get(life.state, b.named)) : '', alpha: Math.min(1, (12 - d) / 4) });
    }
    // what people say: short lines over their heads (customers ordering, servers, talk at the tables, reactions)
    if (inter) {
      const said = inter.speech().map(q => ({ q, d: Math.hypot(q.x - p.x, q.z - p.z) })).filter(o => o.d < 11 && Math.abs(o.q.y - 2 - p.y) < 2.5).sort((a, b) => a.d - b.d).slice(0, 5);
      // labels hang above their point (bottom centre); sizes are estimated from the text (12 px type, bubbles wrap at 220 px)
      const box = (x, y, w, h) => ({ x0: x - w / 2, x1: x + w / 2, y0: y - h, y1: y });
      const placed = items.map(i => box(i.x, i.y, Math.max(String(i.name ?? '').length, String(i.sub ?? '').length) * 7 + 8, 30));
      const hits = b => placed.some(o => b.x0 < o.x1 && o.x0 < b.x1 && b.y0 < o.y1 && o.y0 < b.y1);
      for (const { q, d } of said) {
        const s = project(q.x, q.y + 0.35, q.z); if (!s) continue;
        const text = q.me ? 'You: ' + q.text : q.text, tw = text.length * 6.6 + 16, w = Math.min(220, tw), h = Math.ceil(tw / 220) * 17 + 8;
        s.y = Math.max(s.y, 150 + h); // a head close to the camera would put its bubble over the status lines
        // people talking side by side: a bubble that would cover another moves until both can be read
        // (nearest free place, trying up first, then down)
        const y0 = s.y; let b = box(s.x, y0, w, h);
        for (let k = 1; hits(b) && k <= 40; k++) { s.y = y0 + (k % 2 ? -1 : 1) * 12 * Math.ceil(k / 2); b = box(s.x, s.y, w, h); }
        placed.push(b);
        items.push({ ...s, name: text, sub: '', alpha: Math.min(1, (11 - d) / 3), say: true });
      }
    }
    const indoors = !!inside;
    for (const a of anchors.values()) {
      if (a.kind !== 'door' || indoors) continue;
      const d = Math.hypot(a.x - p.x, a.z - p.z);
      if (d > 16) continue;
      const inside = insideOf.get(a.place) ?? [];
      const s = project(a.x, 3.1, a.z);
      if (s) items.push({ ...s, name: a.short, sub: inside.length ? 'inside: ' + inside.join(', ') : '', alpha: Math.min(1, (16 - d) / 4), door: true });
    }
    hud.setLabels(items);
    // the status block and the prompt (a few times a second is plenty)
    hudT -= dt;
    if (hudT > 0) return;
    hudT = 0.2;
    insideOf = new Map();
    for (const q of list(life.state, 'person', q => q.id !== LUIS && !(q.transit && q.transit.arr > life.state.t))) { if (!insideOf.has(q.place)) insideOf.set(q.place, []); insideOf.get(q.place).push(q.short); }
    const L = luis(), pl = placeRec(), e = hud.esc;
    let where = e(pl?.name ?? '');
    if (pl && !pl.outdoor) {
      const others = list(life.state, 'person', q => q.place === L.place && q.id !== LUIS && !(q.transit && q.transit.arr > life.state.t));
      where = (pl.offstage ? 'At ' : 'In ') + where + (others.length ? `<span>${others.map(q => e(q.short) + ' (' + e(doingText(life, q)) + ')').join(', ')}</span>` : '');
    }
    let work = '';
    if (L.shift && L.shift.until > life.state.t) {
      const biz = businessNow(life, L.shift.org, viewMinute());
      const post = stationOf(life, LUIS, L.shift.org), atPost = !post || post.rooms.includes(roomOf(life, LUIS));
      const steady = !atPost ? " · away from your post" : L.shift.steady > life.state.t ? ' · serving' : '';
      work = `<div class="work">On shift until ${clockText(L.shift.until)}${steady}${biz ? ` · ${biz.customers} customer${biz.customers === 1 ? "" : "s"} today · takings ${dollars(biz.takings)}${biz.queue ? ` · ${biz.queue} waiting` : ''}` : ''}</div>`;
    } else if (L.place && list(life.state, 'organisation', o => o.place === L.place && o.business).length) {
      const org = list(life.state, 'organisation', o => o.place === L.place && o.business)[0], biz = businessNow(life, org.id, viewMinute());
      work = `<div class="work">${biz.open ? 'Open' : 'Closed'} · ${biz.customers} customer${biz.customers === 1 ? '' : 's'} today · takings ${dollars(biz.takings)}${biz.queue ? ` · ${biz.queue} waiting` : ''}</div>`;
    }
    hud.setStatus(`<div class="who">Luis Delgado</div><div class="money">${dollars(L.cents)} <span>· energy ${L.energy}</span></div><div class="where">${where}</div>${work}`);
    if (hud.kind) { hud.setPrompt(''); return; }
    const t = talkable(), doors = offstage() || inside ? [] : doorsNear(anchors, p.x, p.z, 4).filter(d => d.place !== L.place && !inter?.live.has(lotOfPlace(d.place)));
    const bits = [], near = inter ? nearThing() : null;
    if (t.length) bits.push(`<b>E</b> talk to ${e(nameOf(t[0].id))}`);
    if (near?.fixture) bits.push(`<b>F</b> ${e(near.acts[0].label.replace(/^./, c => c.toLowerCase()))}${near.acts.length > 1 ? ' …' : ''}`);
    else if (near?.door) bits.push(near.acts.locked ? '<b>F</b> try the door (locked)' : '<b>F</b> the door');
    else if (near?.stranger) bits.push('<b>F</b> try the door');
    else if (doors.length) bits.push(`<b>F</b> go into ${e(doors[0].short)}`);
    else bits.push('<b>F</b> things to do');
    bits.push('<b>J</b> journal');
    hud.setPrompt(bits.join(' &nbsp; '));
  }

  return {
    update, key, get modal() { return !!hud.kind; }, get blocked() { return !!hud.kind || (offstage() && !inside); }, save, life: () => life, anchor: id => anchors.get(id), body: id => walkers.bodies.get(id),
    camLimit, interiorStats: () => inter?.stats() ?? null,
    debugEnter(x) { return enterPlace(x, true); },
    debugLeave() { if (!inside) return true; const e = inside.e, d = inter.doorOf(e.lotId); inter.forced.clear(); world.placePlayer(d.x + d.nx * 3, d.z + d.nz * 3, Math.atan2(d.nx, d.nz)); inside = null; return true; },
    debugSites() { const story = list(life.state, 'place', q => !!q.site).map(q => q.id); const gen = []; for (const l of world.layout.lots) { if (gen.length >= 6) break; const f = inter?.factsOf(l.id); if (f && !f.real && !inter.placeOfLot(l.id) && l.entry) gen.push('lot:' + l.id); } return [...story, ...gen]; },
    debugFixture(id) { return openFixture(id); },
    inside: () => inside && { lot: inside.lotId, room: inside.room?.id, floor: inside.floor, place: inside.e.place },
  };
}
