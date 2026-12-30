// Building insides in the 3D view (phase2 interiors). The life simulation owns what is inside a building (rooms,
// doors, fixtures, who is where, what is locked: life/src/interiors); this file draws it, makes it solid and lets
// the player walk in through the street door with no loading screen. It never decides anything: it reads the
// life world and proposes nothing (the game layer, index.mjs, proposes actions).
//
// Scaling: drawing works from a pool (interiors-stream.mjs): at most STREAM.slots insides exist at once, the
// nearest to the player, within a triangle budget. Furniture is one shared instanced box mesh for every live
// inside (one draw call); door leaves are two more (wood, glass). Each live inside adds a shell mesh and a glass
// mesh. Everything else on the street keeps its cheap painted rooms in the window glass until its inside is live.
import { lotFrame, toWorld, toLocal, headingOf, siteFacts } from '../sim/sites.mjs';
import { namedLots } from '../sim/landmarks.mjs';
import { interiorFor, siteOf, doorState, placements, movedFixtures, holdingSpot, roomById, strangerDoor, isMember, access } from '../../../life/src/interiors/index.mjs';
import { serverDoing, visitLines } from '../../../life/src/trade.mjs';
import { handOffset } from '../view/people.mjs';
import { KINDS, footprint, spotsOf } from '../../../life/src/interiors/catalog.mjs';
import { isOpen } from '../../../life/src/business.mjs';
import { navFor, findPath, navCacheSize } from '../../../life/src/interiors/nav.mjs';
import { get, list } from '../../../life/src/store.mjs';
import { buildInterior, standHeight, shapeBoxes } from './interiors-geo.mjs';
import { planStream, STREAM } from './interiors-stream.mjs';

const MAX_BOXES = 8192, MAX_LEAVES = 160, MAX_DECALS = 128, MAX_INDOOR_PEOPLE = 24;
const WALK = 120; // cm/s indoors

// ------------------------------------------------------------ the decal atlas (canvas, drawn once)
// u0 v0 u1 v1 in texture space (flipY: v = 1 at the canvas top). Menu: the top 560 px; photos: four below.
const AW = 1024, AH = 1408, PH = [[16, 600], [264, 600], [512, 600], [760, 600]];
const uvRect = (x, y, w, h) => [x / AW, 1 - (y + h) / AH, (x + w) / AW, 1 - y / AH];
function idHash(id) { let h = 0x811c9dc5; for (let i = 0; i < id.length; i++) { h ^= id.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; } return h; }
const DECAL = {
  'menu-board': { w: 1.74, h: 0.94, y: 0.5, z: 0.031, rect: () => uvRect(0, 0, 1024, 556) },
  frame: { w: 0.43, h: 0.31, y: 0.2, z: 0.007, rect: id => { const [x, y] = PH[idHash(id) % 4]; return uvRect(x, y, 248, 180); } },
  'frame-l': { w: 0.83, h: 0.57, y: 0.33, z: 0.005, rect: id => { const [x, y] = PH[(idHash(id) + 1) % 4]; return uvRect(x, y, 248, 180); } },
  'notice-board': { w: 0.83, h: 0.55, y: 0.31, z: 0.006, rect: () => uvRect(16, 792, 300, 210) },
  specials: { w: 0.53, h: 0.73, y: 0.4, z: 0.006, rect: () => uvRect(806, 792, 202, 222) },
  'sign-board': { w: 2.32, h: 0.44, y: 0.25, z: 0.005, rect: () => uvRect(0, 1040, 1024, 194) },
  poster: { w: 0.6, h: 0.86, y: 0.43, z: 0.001, rect: id => uvRect(332 + 156 * (idHash(id) % 3), 792, 146, 212) },
  clock: { w: 0.3, h: 0.3, y: 0.17, z: 0.004, rect: () => uvRect(0, 1250, 128, 128) },
};
/** The chalk menu (prices as they were in a South of Market café in January 2000) and four sepia city photographs. */
function makeDecalAtlas(THREE) {
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas'); cv.width = AW; cv.height = AH;
  const g = cv.getContext('2d');
  // the slate
  g.fillStyle = '#141714'; g.fillRect(0, 0, AW, 556);
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(200,200,190,${(0.015 + Math.random() * 0.03).toFixed(3)})`; g.fillRect(Math.random() * AW, Math.random() * 556, 2 + Math.random() * 30, 1 + Math.random() * 3); }
  const chalk = (t, x, y, size, col = '#ecebe2', align = 'left') => { g.font = `${size}px "Comic Sans MS", "Chalkboard", "Segoe Print", cursive`; g.textAlign = align; g.fillStyle = col; g.fillText(t, x, y); };
  chalk('COFFEE', 512, 70, 58, '#f4e9c8', 'center');
  g.strokeStyle = 'rgba(236,235,226,0.7)'; g.lineWidth = 3; g.beginPath(); g.moveTo(330, 88); g.lineTo(694, 88); g.stroke();
  // the four the counter sells (life/scenarios/cafe-lease.json: coffee 1.25, latte 2.50, muffin 1.75, sandwich 5.50) and the rest of the board
  const left = [['Coffee', '1.25'], ['Espresso', '1.35'], ['Cappuccino', '2.25'], ['Caffè latte', '2.50'], ['Mocha', '2.75'], ['Hot chocolate', '1.95'], ['Tea', '1.00']];
  const right = [['Blueberry muffin', '1.75'], ['Croissant', '1.75'], ['Bagel & cream cheese', '1.95'], ['Scone', '1.50'], ['Soup of the day', '3.25'], ['Turkey sandwich', '5.50'], ['Veggie panini', '5.25']];
  left.forEach(([a, p], i) => { chalk(a, 40, 150 + i * 56, 34); chalk('$' + p, 470, 150 + i * 56, 34, '#ffe9a0', 'right'); });
  right.forEach(([a, p], i) => { chalk(a, 540, 150 + i * 56, 34, i < 4 ? '#ecebe2' : '#cfe6d8'); chalk('$' + p, 990, 150 + i * 56, 34, '#ffe9a0', 'right'); });
  chalk('Today: lemon poppyseed muffins!', 512, 540, 26, '#f5c6c0', 'center');
  // four photographs, sepia: a skyline, a cable car, the bay with a bridge, a storefront with a striped awning
  const sep = (x, y, draw) => {
    const grd = g.createLinearGradient(0, y, 0, y + 180); grd.addColorStop(0, '#d8c7a4'); grd.addColorStop(1, '#8d7656');
    g.fillStyle = grd; g.fillRect(x, y, 248, 180); g.save(); g.beginPath(); g.rect(x, y, 248, 180); g.clip(); g.fillStyle = '#4a3a28'; g.strokeStyle = '#4a3a28'; draw(x, y); g.restore();
    g.strokeStyle = '#f1ead8'; g.lineWidth = 8; g.strokeRect(x + 4, y + 4, 240, 172);
  };
  sep(...PH[0], (x, y) => { for (let i = 0; i < 14; i++) { const w = 10 + (i * 37 % 23), h = 30 + (i * 53 % 90); g.fillRect(x + i * 18, y + 180 - h - 20, w, h + 20); } g.beginPath(); g.moveTo(x + 150, y + 180); g.lineTo(x + 160, y + 30); g.lineTo(x + 170, y + 180); g.fill(); });
  sep(...PH[1], (x, y) => { g.fillRect(x + 50, y + 80, 150, 60); g.fillRect(x + 40, y + 70, 170, 12); g.fillStyle = '#c9b48c'; for (let i = 0; i < 5; i++) g.fillRect(x + 60 + i * 28, y + 92, 18, 22); g.fillStyle = '#4a3a28'; g.fillRect(x, y + 150, 248, 6); g.beginPath(); g.moveTo(x, y + 170); g.lineTo(x + 248, y + 120); g.lineWidth = 3; g.stroke(); });
  sep(...PH[2], (x, y) => { g.fillStyle = '#a8957a'; g.fillRect(x, y + 110, 248, 70); g.fillStyle = '#4a3a28'; g.fillRect(x + 60, y + 40, 8, 80); g.fillRect(x + 180, y + 40, 8, 80); g.lineWidth = 3; g.beginPath(); g.moveTo(x, y + 100); g.quadraticCurveTo(x + 124, y + 120, x + 248, y + 100); g.moveTo(x + 64, y + 40); g.quadraticCurveTo(x + 124, y + 105, x + 184, y + 40); g.stroke(); g.fillRect(x, y + 98, 248, 4); });
  sep(...PH[3], (x, y) => { g.fillRect(x + 20, y + 40, 208, 140); g.fillStyle = '#d8c7a4'; for (let i = 0; i < 8; i++) if (i % 2) g.fillRect(x + 20 + i * 26, y + 60, 26, 26); g.fillStyle = '#c9b48c'; g.fillRect(x + 40, y + 100, 70, 60); g.fillRect(x + 140, y + 100, 60, 80); });
  // a cork notice board with flyers (rooms to rent, a lost cat, lessons), tear-off strips and pins
  {
    const x0 = 16, y0 = 792;
    g.fillStyle = '#9c7a52'; g.fillRect(x0, y0, 300, 210);
    for (let i = 0; i < 700; i++) { g.fillStyle = `rgba(${60 + (i * 37) % 60},${40 + (i * 13) % 40},20,0.25)`; g.fillRect(x0 + (i * 53) % 300, y0 + (i * 97) % 210, 2, 2); }
    const flyer = (x, y, w, h, bg, rot, lines, strips) => {
      g.save(); g.translate(x0 + x + w / 2, y0 + y + h / 2); g.rotate(rot); g.fillStyle = 'rgba(0,0,0,0.25)'; g.fillRect(-w / 2 + 3, -h / 2 + 3, w, h);
      g.fillStyle = bg; g.fillRect(-w / 2, -h / 2, w, h); g.fillStyle = '#222'; g.textAlign = 'center';
      lines.forEach(([t, sz, b], i) => { g.font = `${b ? 'bold ' : ''}${sz}px Arial, Helvetica, sans-serif`; g.fillText(t, 0, -h / 2 + 18 + i * (sz + 4)); });
      if (strips) for (let i = 0; i < 6; i++) { g.strokeStyle = '#888'; g.lineWidth = 1; g.strokeRect(-w / 2 + i * w / 6, h / 2 - 22, w / 6, 22); }
      g.fillStyle = '#c0302a'; g.beginPath(); g.arc(0, -h / 2 + 5, 4, 0, 7); g.fill(); g.restore();
    };
    flyer(10, 10, 96, 120, '#fffbe8', -0.05, [['ROOM', 16, 1], ['FOR RENT', 14, 1], ['Bernal Hts', 11], ['$850/mo', 13, 1], ['415-555-0142', 10]], true);
    flyer(112, 18, 84, 96, '#f6e27a', 0.06, [['LOST CAT', 13, 1], ['orange tabby', 10], ['"Mango"', 11], ['near the park', 10], ['555-0187', 10]], true);
    flyer(204, 8, 88, 84, '#cfe3f2', -0.03, [['Guitar', 13, 1], ['lessons', 13, 1], ['all levels', 10], ['555-0123', 10]], true);
    flyer(196, 100, 98, 100, '#ffffff', 0.04, [['YOGA', 16, 1], ['Tues & Thurs', 10], ['7 pm', 11], ['Brannan St', 10], ['first class free', 9]], false);
    flyer(60, 136, 112, 66, '#f3c3b8', 0.02, [['Y2K party pics', 11, 1], ['are up! ask Tomasz', 10], ['Happy 2000', 11]], false);
  }
  // three posters for office walls: a launch party flyer, the new ballpark opening at China Basin, a web conference
  {
    const P = (i, bg, draw) => { const x = 332 + 156 * i, y = 792; g.fillStyle = bg; g.fillRect(x, y, 146, 212); g.save(); g.beginPath(); g.rect(x, y, 146, 212); g.clip(); draw(x, y); g.restore(); };
    const txt = (t, x, y, sz, col, b = true) => { g.font = `${b ? 'bold ' : ''}${sz}px Arial, Helvetica, sans-serif`; g.fillStyle = col; g.textAlign = 'center'; g.fillText(t, x, y); };
    P(0, '#1d2a5a', (x, y) => { g.fillStyle = '#f2a93b'; g.beginPath(); g.arc(x + 73, y + 78, 46, 0, 7); g.fill(); g.fillStyle = '#e8434a'; g.fillRect(x, y + 128, 146, 6); txt('LAUNCH', x + 73, y + 70, 24, '#1d2a5a'); txt('PARTY', x + 73, y + 96, 24, '#1d2a5a'); txt('Thu 1/27 · 8 pm', x + 73, y + 156, 14, '#fff'); txt('2nd & Bryant', x + 73, y + 176, 13, '#fff', false); txt('open bar · DJ', x + 73, y + 196, 12, '#f2a93b', false); });
    P(1, '#e9e1cf', (x, y) => { g.fillStyle = '#e36d1f'; g.fillRect(x, y, 146, 50); txt('OPENING DAY', x + 73, y + 32, 18, '#fff'); g.fillStyle = '#2f5d3a'; g.beginPath(); g.moveTo(x + 10, y + 170); g.quadraticCurveTo(x + 73, y + 70, x + 136, y + 170); g.fill(); g.fillStyle = '#c9b88e'; g.beginPath(); g.moveTo(x + 73, y + 170); g.lineTo(x + 50, y + 140); g.lineTo(x + 73, y + 115); g.lineTo(x + 96, y + 140); g.fill(); txt('China Basin', x + 73, y + 190, 13, '#333'); txt('April 11, 2000', x + 73, y + 206, 12, '#333', false); });
    P(2, '#f4f4f0', (x, y) => { for (let i = 0; i < 8; i++) { g.fillStyle = ['#0a7bbf', '#59b947', '#f0c419', '#e8434a'][i % 4]; g.fillRect(x + 10 + i * 16, y + 20, 12, 60 + (i * 23) % 50); } txt('WEB 2000', x + 73, y + 160, 22, '#111'); txt('Moscone Center', x + 73, y + 182, 13, '#333', false); txt('Feb 8–10', x + 73, y + 200, 12, '#0a7bbf'); });
  }
  // a sign painted in gold leaf on a dark board, for over a café's counter (what it sells, not whose it is)
  {
    const y0 = 1040; g.fillStyle = '#2a1a0f'; g.fillRect(0, y0, 1024, 194);
    g.strokeStyle = '#c9a45a'; g.lineWidth = 6; g.strokeRect(14, y0 + 14, 996, 166); g.lineWidth = 2; g.strokeRect(26, y0 + 26, 972, 142);
    g.font = 'bold 84px Georgia, "Times New Roman", serif'; g.textAlign = 'center'; g.fillStyle = '#7a5a26'; g.fillText('ESPRESSO · BAKERY', 515, y0 + 122);
    g.fillStyle = '#e2c271'; g.fillText('ESPRESSO · BAKERY', 512, y0 + 119);
    g.font = 'italic 30px Georgia, serif'; g.fillStyle = '#d9bd7a'; g.fillText('coffee roasted in San Francisco', 512, y0 + 160);
  }
  // the specials board by the counter
  {
    const x0 = 806, y0 = 792;
    g.fillStyle = '#141714'; g.fillRect(x0, y0, 202, 222);
    for (let i = 0; i < 160; i++) { g.fillStyle = `rgba(200,200,190,${(0.02 + (i % 7) * 0.006).toFixed(3)})`; g.fillRect(x0 + (i * 71) % 202, y0 + (i * 43) % 222, 3 + (i % 9) * 3, 1 + (i % 3)); }
    const c2 = (t, y, sz, col = '#ecebe2') => { g.font = `${sz}px "Comic Sans MS", "Chalkboard", "Segoe Print", cursive`; g.textAlign = 'center'; g.fillStyle = col; g.fillText(t, x0 + 101, y0 + y); };
    c2('Specials', 36, 30, '#f4e9c8'); c2('Minestrone', 80, 20); c2('$3.25 a bowl', 104, 18, '#ffe9a0'); c2('Chai latte', 140, 20, '#cfe6d8'); c2('$2.75', 164, 18, '#ffe9a0'); c2('Pumpkin bread', 196, 18, '#f5c6c0');
  }
  // a round wall clock (schoolhouse style) on its dark plaque, at ten past ten
  {
    const x0 = 0, y0 = 1250, cx = x0 + 64, cy = y0 + 64;
    g.fillStyle = '#2b2622'; g.fillRect(x0, y0, 128, 128);
    g.fillStyle = '#7a5a34'; g.beginPath(); g.arc(cx, cy, 62, 0, 7); g.fill();
    g.fillStyle = '#f3efe4'; g.beginPath(); g.arc(cx, cy, 54, 0, 7); g.fill();
    g.strokeStyle = '#222'; g.lineCap = 'round';
    for (let i = 0; i < 12; i++) { const a = i * Math.PI / 6, r0 = i % 3 ? 46 : 40; g.lineWidth = i % 3 ? 2 : 4; g.beginPath(); g.moveTo(cx + Math.sin(a) * r0, cy - Math.cos(a) * r0); g.lineTo(cx + Math.sin(a) * 51, cy - Math.cos(a) * 51); g.stroke(); }
    const hand = (a, len, w) => { g.lineWidth = w; g.beginPath(); g.moveTo(cx, cy); g.lineTo(cx + Math.sin(a) * len, cy - Math.cos(a) * len); g.stroke(); };
    hand(-Math.PI / 6 * 1.83, 28, 5); hand(Math.PI / 6 * 2, 40, 3);
    g.fillStyle = '#222'; g.beginPath(); g.arc(cx, cy, 4, 0, 7); g.fill();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.generateMipmaps = true;
  return t;
}

export function createInteriors({ THREE, scene, world, buildings, tex = null, life, debugAll = false }) {
  const T = THREE.TSL;
  const layout = world.layout;
  const named = namedLots(layout);
  const lots = new Map(layout.lots.map(l => [l.id, l]));
  const specs = buildings?.userData.lotSpecs ?? new Map(), openings = buildings?.userData.openings ?? new Map();
  const setLive = buildings?.userData.setLive ?? (() => {});
  const slots = Math.min(STREAM.slots, buildings?.userData.liveSlots ?? STREAM.slots);
  const caps = { ...STREAM, slots };
  const forced = new Set(); // debug: buildings entered with debugEnter, live whatever the rules say

  // ------------------------------------------------------------ which buildings have insides, and whose
  function placeOfLot(lotId) {
    for (const p of list(life().state, 'place', p => !!p.site)) if (p.site.building === 'lot:' + lotId) return p;
    return null;
  }
  const factsCache = new Map();
  function factsOf(lotId) {
    if (!factsCache.has(lotId)) factsCache.set(lotId, siteFacts(lots.get(lotId), named));
    return factsCache.get(lotId);
  }
  /** Can this building's inside be drawn at all? Story places, and (debug) every invented-safe building. */
  function drawable(lotId) {
    if (placeOfLot(lotId)) return true;
    const f = factsOf(lotId);
    return !!f && (forced.has(lotId) || (debugAll && !f.real));
  }
  function interiorOfLot(lotId) {
    const p = placeOfLot(lotId);
    return p ? interiorFor(p.site.facts, p.site.hints) : interiorFor(factsOf(lotId));
  }

  // ------------------------------------------------------------ materials (TSL, vertex colour × pattern × baked light)
  const { attribute, vertexColor, uniform, float, vec3, fract, floor, step, sin, mix, positionWorld, abs } = T;
  const lamp = uniform(0.35); // indoor light level (lamps on at night, a little by day)
  const cell = attribute('cell', 'float'), uvm = attribute('uvm', 'vec2'), lightA = attribute('light', 'float');
  const band = (c, lo, hi) => step(lo, c).mul(step(c, hi));
  const hash1 = x => fract(sin(x.mul(12.9898)).mul(43758.5453));
  const boards = float(0.84).add(step(0.05, fract(uvm.x.mul(6.5))).mul(0.12)).add(hash1(floor(uvm.x.mul(6.5))).mul(0.1));
  const chequer = mix(float(1.1), float(0.3), fract(floor(uvm.x.mul(6.6)).add(floor(uvm.y.mul(6.6))).mul(0.5)).mul(2)) // 15 cm tiles, worn
    .mul(float(1).sub(T.min(step(fract(uvm.x.mul(6.6)), 0.04).add(step(fract(uvm.y.mul(6.6)), 0.04)), 1).mul(0.25)));
  // pressed tin: 61 cm stamped squares with a raised border, an inner ring and a centre boss, painted cream
  const tq = vec3(fract(uvm.x.div(0.61)).sub(0.5).abs(), fract(uvm.y.div(0.61)).sub(0.5).abs(), 0);
  const tm = T.max(tq.x, tq.y);
  const tin = float(1).sub(step(0.46, tm).mul(0.28)).sub(step(0.3, tm).mul(step(tm, 0.34)).mul(0.2)).add(step(tm, 0.3).mul(step(0.24, tm)).mul(0.08)).sub(step(tm, 0.09).mul(0.12));
  const carpet = float(0.94).add(hash1(floor(uvm.x.mul(40)).add(floor(uvm.y.mul(40)).mul(57))).mul(0.08));
  const lino = float(0.96).add(step(0.03, fract(uvm.x.mul(3.3))).mul(step(0.03, fract(uvm.y.mul(3.3)))).mul(0.05));
  // Poly Haven CC0 colour maps from the street's texture library (KTX2, already on the GPU), sampled in metres and
  // divided by the set's mean colour, so the room's own tint stays the average and the texture brings the grain:
  // painted plaster walls and ceilings, worn floorboards, office carpet, painted brick in lofts, concrete floors.
  const sets = tex?.tex?.sets ?? {}, LOW = tex?.quality === 'low';
  const lin = c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  const det = (id, k = 1, scale = 1) => {
    const S = sets[id];
    if (!S?.c || !S.mean || LOW) return null;
    const m = S.mean.map(lin);
    return mix(vec3(1), T.texture(S.c, uvm.div(S.tile * scale)).rgb.div(vec3(m[0], m[1], m[2])), k);
  };
  const one = vec3(1);
  const dPlaster = det('painted_plaster_wall', 0.9), dWood = det('wood_floor_worn', 1, 0.8), dCarpet = det('dirty_carpet', 0.8, 0.6);
  const dBrick = det('whitewashed_brick', 1), dConc = det('brushed_concrete_03', 0.8), dGrime = det('cracked_concrete', 0.35);
  // suspended ceiling tiles (600 mm grid, pale with dark seams); a panelled wainscot (raised fields, rails and stiles)
  const tiles = float(1).sub(T.min(step(fract(uvm.x.div(0.6)), 0.025).add(step(fract(uvm.y.div(0.6)), 0.025)), 1).mul(0.35));
  // panelled wainscot: 60 cm fields between 7 cm stiles, each stile with a shadowed and a lit moulding edge
  const pf = fract(uvm.x.div(0.6));
  const panel = float(1).sub(step(0.88, pf).mul(0.16)).sub(step(0.875, pf).mul(step(pf, 0.89)).mul(0.22)).add(step(pf, 0.012).mul(0.12));
  const texOf = (c, lo, hi, d) => (d ? band(c, lo, hi).mul(d.sub(one)) : vec3(0));
  const shellTex = one.add(texOf(cell, -0.5, 0.5, dPlaster)).add(texOf(cell, 0.5, 1.5, dWood)).add(texOf(cell, 1.5, 2.5, dGrime)).add(texOf(cell, 2.5, 3.5, dCarpet))
    .add(texOf(cell, 3.5, 4.5, dGrime)).add(texOf(cell, 4.5, 5.5, dConc)).add(texOf(cell, 8.5, 9.5, dBrick)).add(texOf(cell, 15.5, 16.5, dPlaster)).add(texOf(cell, 16.5, 17.5, dWood)).add(texOf(cell, 17.5, 18.5, dPlaster)).add(texOf(cell, 19.5, 20.5, dPlaster));
  // the hand-made patterns stay where no texture covers them (and at low quality)
  const shellPat = float(1).add(band(cell, 0.5, 1.5).mul(dWood ? float(0) : boards.sub(1))).add(band(cell, 1.5, 2.5).mul(chequer.sub(1))).add(band(cell, 2.5, 3.5).mul(dCarpet ? float(0) : carpet.sub(1)))
    .add(band(cell, 3.5, 4.5).mul(lino.sub(1))).add(band(cell, 4.5, 5.5).mul(dConc ? float(0) : carpet.sub(1).mul(0.6))).add(band(cell, 15.5, 16.5).mul(tiles.sub(1))).add(band(cell, 16.5, 18.5).mul(panel.sub(1))).add(band(cell, 19.5, 20.5).mul(tin.sub(1)));
  // warm tungsten indoors (offices under strip lights read a little cooler through their pale ceilings and carpet)
  const WARM = vec3(1.0, 0.86, 0.68);
  const shellCol = vertexColor().mul(shellTex).mul(shellPat).mul(lightA);
  // one shell material per pool slot, each with its own lamp: an empty office at midnight stays dark
  const slotLamp = [], slotDim = [], shellMats = [];
  for (let i = 0; i < STREAM.slots; i++) {
    const u = uniform(0.35), dm = uniform(1), m = new THREE.MeshStandardNodeMaterial({ roughness: 0.82, metalness: 0 });
    m.vertexColors = true; m.name = 'interiorShell' + i; m.colorNode = shellCol.mul(dm); m.emissiveNode = shellCol.mul(WARM).mul(u);
    slotLamp.push(u); slotDim.push(dm); shellMats.push(m);
  }
  const glassMat = new THREE.MeshStandardNodeMaterial({ color: 0x9fb4bb, roughness: 0.08, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false });
  glassMat.name = 'interiorGlass';
  // furniture: one instanced unit box; colour per instance, cell per instance (screens and lamp shades glow, books stripe)
  const icell = attribute('icell', 'float');
  const books = float(0.55).add(hash1(floor(positionWorld.x.add(positionWorld.z).mul(30))).mul(0.8));
  const grain = float(0.9).add(hash1(floor(positionWorld.y.mul(60)).add(floor(positionWorld.x.add(positionWorld.z).mul(4)).mul(7))).mul(0.18));
  const weave = float(0.92).add(hash1(floor(positionWorld.x.mul(90)).add(floor(positionWorld.y.mul(90)).mul(31)).add(floor(positionWorld.z.mul(90)).mul(17))).mul(0.14));
  const print = float(0.75).add(step(0.5, fract(positionWorld.y.mul(55))).mul(0.25));
  const leaves = float(0.7).add(hash1(floor(positionWorld.x.mul(25)).add(floor(positionWorld.y.mul(25)).mul(13)).add(floor(positionWorld.z.mul(25)).mul(29))).mul(0.6));
  const scrib = float(1).sub(step(0.93, fract(positionWorld.y.mul(14))).mul(step(0.4, hash1(floor(positionWorld.x.add(positionWorld.z).mul(9)).add(floor(positionWorld.y.mul(14)).mul(3))))).mul(0.5));
  const furnPat = float(1).add(band(icell, 6.5, 7.5).mul(books.sub(1))).add(band(icell, 0.5, 1.5).mul(grain.sub(1))).add(band(icell, 2.5, 3.5).mul(weave.sub(1)))
    .add(band(icell, 10.5, 11.5).mul(print.sub(1))).add(band(icell, 12.5, 13.5).mul(leaves.sub(1))).add(band(icell, 13.5, 14.5).mul(scrib.sub(1)));
  const glow = band(icell, 18.5, 19.5).mul(0.2).add(band(icell, 5.5, 6.5).mul(0.5)).add(band(icell, 7.5, 8.5).mul(1.6)).add(band(icell, 11.5, 12.5).mul(0.35)).add(band(icell, 14.5, 15.5).mul(2.2));
  const furnMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.75, metalness: 0 });
  furnMat.name = 'interiorFurniture';
  const fcol = T.instanceColor ? null : null; void fcol;
  furnMat.colorNode = vertexColor().mul(furnPat);
  furnMat.emissiveNode = T.diffuseColor.rgb.mul(WARM.mul(lamp).add(glow)); // diffuse here already carries the instance colour
  furnMat.vertexColors = true;
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  unitBox.translate(0, 0.5, 0);
  const furn = new THREE.InstancedMesh(unitBox, furnMat, MAX_BOXES);
  const icellAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BOXES), 1);
  unitBox.setAttribute('icell', icellAttr);
  furn.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_BOXES * 3), 3);
  furn.count = 0; furn.frustumCulled = false; furn.receiveShadow = true; furn.name = 'interiorFurniture';
  // vertex colours on the unit box are white, so instance colour carries the tint
  unitBox.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(unitBox.attributes.position.count * 3).fill(1), 3));
  const leafWood = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), new THREE.MeshStandardNodeMaterial({ color: 0x6b4a30, roughness: 0.7 }), MAX_LEAVES);
  const leafGlass = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1).translate(0, 0.5, 0), glassMat, MAX_LEAVES);
  for (const m of [leafWood, leafGlass]) { m.count = 0; m.frustumCulled = false; m.receiveShadow = true; }
  leafWood.material.emissiveNode = vec3(0.42, 0.29, 0.19).mul(lamp).mul(0.6);
  // decals: one shared canvas atlas (a chalk menu with 2000 prices, a few old photographs of the city) on one
  // instanced quad: the menu board's face and every picture frame's photo. One more draw call for all insides.
  const decalTex = makeDecalAtlas(THREE);
  const drect = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS * 4), 4);
  const decalGeo = new THREE.PlaneGeometry(1, 1); decalGeo.setAttribute('drect', drect);
  const decalMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.9, metalness: 0 });
  decalMat.name = 'interiorDecals';
  if (decalTex) {
    const r4 = attribute('drect', 'vec4'), uv0 = T.uv();
    decalMat.colorNode = T.texture(decalTex, T.vec2(mix(r4.x, r4.z, uv0.x), mix(r4.y, r4.w, uv0.y)));
  } else decalMat.colorNode = vec3(0.1);
  decalMat.emissiveNode = T.diffuseColor.rgb.mul(WARM.mul(lamp).mul(1.15));
  const decals = new THREE.InstancedMesh(decalGeo, decalMat, MAX_DECALS);
  decals.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS * 3), 3);
  decals.count = 0; decals.frustumCulled = false; decals.name = 'interiorDecals';
  const root = new THREE.Group(); root.name = 'interiors';
  root.add(furn, leafWood, leafGlass, decals);
  scene.add(root);
  void abs;

  // ------------------------------------------------------------ the pool
  const live = new Map(); // lotId → entry
  const freeSlots = Array.from({ length: slots }, (_, i) => i);
  let lastBuildMs = 0, builds = 0, drops = 0;

  function geometryOf(m, THREE_) {
    const g = new THREE_.BufferGeometry();
    g.setAttribute('position', new THREE_.Float32BufferAttribute(m.P, 3));
    g.setAttribute('normal', new THREE_.Float32BufferAttribute(m.N, 3));
    g.setAttribute('color', new THREE_.Float32BufferAttribute(m.C, 3));
    g.setAttribute('uvm', new THREE_.Float32BufferAttribute(m.U, 2));
    g.setAttribute('cell', new THREE_.Float32BufferAttribute(m.K, 1));
    g.setAttribute('light', new THREE_.Float32BufferAttribute(m.L, 1));
    const n = m.n / 4, idx = new (m.n > 65000 ? Uint32Array : Uint16Array)(n * 6);
    for (let i = 0; i < n; i++) { const a = i * 4; idx.set([a, a + 1, a + 2, a, a + 2, a + 3], i * 6); }
    g.setIndex(new THREE_.BufferAttribute(idx, 1));
    g.computeBoundingSphere();
    return g;
  }

  function doorFn(lotId) {
    const p = placeOfLot(lotId), site = p ? siteOf(life(), p.id) : null;
    // a door the player holds a key to is no obstacle to him: he lets himself in (the life world says if he may)
    // so is one somebody inside will open for him (the life world's access rule: a host lets him in)
    if (site) {
      const W = life(), who = W.state.player, key = isMember(W, who, p.id);
      const own = d => (d.a === 'outside' || site.rooms.has(d.a)) && (d.b === 'outside' || site.rooms.has(d.b));
      return d => {
        const s = doorState(W, site, d);
        if (!s.locked) return s;
        if (key && own(d)) return { ...s, locked: false, keyed: true };
        const sides = [d.a, d.b].filter(r => r !== 'outside');
        if (sides.length && sides.every(r => site.rooms.has(r) && access(W, who, p.id, r).enter)) return { ...s, locked: false, keyed: true };
        return s;
      };
    }
    const open = forced.has(lotId) || debugAll;
    return d => ({ locked: !open && d.b === 'outside', open: open ? true : !d.closed, forced: false });
  }
  /** What changes the drawing of a building: its saved changes and which doors are locked now. */
  function signature(lotId, it) {
    const p = placeOfLot(lotId), ds = doorFn(lotId);
    const ch = p ? JSON.stringify(life().state.interiors?.[p.site.building] ?? null) : '';
    const holds = p ? list(life().state, 'holding', h => h.holder === p.id && h.at).map(h => h.id).join(',') : '';
    return ch + '|' + holds + '|' + it.doors.map(d => { const s = ds(d); return (s.locked ? 'L' : '-') + (s.open ? 'o' : 'c'); }).join('');
  }

  function build(lotId) {
    const t0 = performance.now();
    const lot = lots.get(lotId), it = interiorOfLot(lotId), fr = lotFrame(lot);
    const spec = specs.get(lotId) ?? { floors: [layout.H.lot], roofY: layout.H.lot + 4 };
    const p = placeOfLot(lotId), site = p ? siteOf(life(), p.id) : null;
    const fixtures = site ? movedFixtures(life(), site) : it.fixtures;
    const g = buildInterior(it, { fr, floors: spec.floors, roofY: spec.roofY, openings: openings.get(lotId) }, { doorState: doorFn(lotId), fixtures });
    // things lying about (a letter on the desk): small boxes on their fixture
    if (p) for (const h of list(life().state, 'holding', h => h.holder === p.id && h.at)) {
      const s = holdingSpot(life(), h); if (!s) continue;
      const f = fixtures.find(x => x.id === s.fixture), r = roomById(site, s.room);
      const w = toWorld(fr, s.x, s.z);
      g.furniture.push({ id: 'holding:' + h.id, kind: 'paper', x: w.x, y: g.yOf(r?.floor ?? 0) + (s.on ?? 0) / 100 + 0.003, z: w.z, heading: headingOf(fr, f?.rot ?? 0) + 0.3, w: null });
    }
    const group = new THREE.Group(); group.name = 'interior:' + lotId;
    const shell = new THREE.Mesh(geometryOf(g.shell, THREE), shellMats[0]); shell.receiveShadow = true; shell.castShadow = false;
    const glass = new THREE.Mesh(geometryOf(g.glass, THREE), glassMat); glass.renderOrder = 2;
    group.add(shell, glass);
    root.add(group);
    const cols = world.addBoxes ? world.addBoxes(g.colliders) : [];
    world.setLotSolid?.(lotId, false);
    // the facade's painted rooms and its own door leaf step aside for the real ones
    const slot = freeSlots.shift();
    const pad = 0.6, c0 = toWorld(fr, -5, -pad * 100), c1 = toWorld(fr, it.w + 5, it.d);
    const lotBox = { x0: Math.min(c0.x, c1.x), x1: Math.max(c0.x, c1.x), z0: Math.min(c0.z, c1.z), z1: Math.max(c0.z, c1.z), y0: spec.floors[0] - 0.2, y1: spec.roofY - 0.05 };
    const sd = it.doors.find(d => d.kind === 'street');
    let doorBox = null;
    if (sd) {
      const a = toWorld(fr, sd.x - sd.w / 2 - 14, sd.z - 40), b = toWorld(fr, sd.x + sd.w / 2 + 14, sd.z + 22);
      doorBox = { x0: Math.min(a.x, b.x), x1: Math.max(a.x, b.x), z0: Math.min(a.z, b.z), z1: Math.max(a.z, b.z), y0: g.yOf(0) - 0.02, y1: g.yOf(0) + 2.45 };
    }
    setLive(slot, lotBox, doorBox);
    shell.material = shellMats[slot];
    queueMicrotask(() => relamp(world.state.player));
    const tris = (g.shell.n + g.glass.n) / 2;
    const e = { lotId, it, fr, g, group, cols, slot, lotBox, tris, sig: signature(lotId, it), place: p?.id ?? null, people: new Map(), crowd: [], walks: g.walks, floors: spec.floors };
    live.set(lotId, e);
    lastBuildMs = performance.now() - t0; builds++;
    dirtyInstances = true;
    return e;
  }
  function drop(lotId) {
    const e = live.get(lotId); if (!e) return;
    root.remove(e.group);
    for (const m of e.group.children) m.geometry.dispose();
    world.removeBoxes?.(e.cols);
    world.setLotSolid?.(lotId, true);
    setLive(e.slot, null, null);
    freeSlots.push(e.slot); freeSlots.sort((a, b) => a - b);
    live.delete(lotId); drops++;
    dirtyInstances = true;
  }
  function rebuild(lotId) { const keepPeople = live.get(lotId)?.people; drop(lotId); const e = build(lotId); if (keepPeople) e.people = keepPeople; drops--; builds--; }

  // ------------------------------------------------------------ instances: furniture boxes and door leaves
  let dirtyInstances = true;
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3(), _y = new THREE.Vector3(0, 1, 0), _c = new THREE.Color();
  const _o = new THREE.Matrix4(), _b = new THREE.Matrix4();
  function writeFurniture() {
    let n = 0;
    for (const e of live.values()) for (const f of e.g.furniture) {
      const k = e.dark ? 0.14 : 1; // a dark building at night: its furniture does not glow either
      _o.compose(_p.set(f.x, f.y, f.z), _q.setFromAxisAngle(_y, f.heading), _s.set(1, 1, 1));
      for (const [x0, x1, y0, y1, z0, z1, col, cl] of shapeBoxes(f.kind, f.w)) {
        if (n >= MAX_BOXES) break;
        _b.compose(_p.set((x0 + x1) / 2, y0, (z0 + z1) / 2), _q.identity(), _s.set(Math.max(0.005, x1 - x0), Math.max(0.004, y1 - y0), Math.max(0.005, z1 - z0)));
        _m.multiplyMatrices(_o, _b);
        furn.setMatrixAt(n, _m);
        _c.setRGB(col[0] * k, col[1] * k, col[2] * k); furn.setColorAt(n, _c);
        icellAttr.array[n] = e.dark ? 0 : (cl ?? 0);
        n++;
      }
    }
    // decals on the menu boards and picture frames
    let nd = 0;
    for (const e of live.values()) for (const f of e.g.furniture) {
      const d = DECAL[f.kind];
      if (!d || nd >= MAX_DECALS) continue;
      const rect = d.rect(f.id);
      _o.compose(_p.set(f.x, f.y, f.z), _q.setFromAxisAngle(_y, f.heading), _s.set(1, 1, 1));
      _b.compose(_p.set(0, d.y, d.z), _q.identity(), _s.set(d.w, d.h, 1));
      _m.multiplyMatrices(_o, _b);
      decals.setMatrixAt(nd, _m);
      const k = e.dark ? 0.14 : 1; _c.setRGB(k, k, k); decals.setColorAt(nd, _c);
      drect.array.set(rect, nd * 4);
      nd++;
    }
    decals.count = nd; decals.instanceMatrix.needsUpdate = true; decals.instanceColor.needsUpdate = true; drect.needsUpdate = true;
    furn.count = n; furnN = n; propN = 0; fullUpload = true;
    furn.instanceMatrix.clearUpdateRanges(); furn.instanceColor.clearUpdateRanges(); icellAttr.clearUpdateRanges();
    furn.instanceMatrix.needsUpdate = true; furn.instanceColor.needsUpdate = true; icellAttr.needsUpdate = true;
    dirtyInstances = false;
    return n;
  }
  // held things (cups, plates, money, a tray): a few more boxes of the same instanced mesh, after the furniture,
  // rewritten every frame (only their range is uploaded). No draw call of their own.
  let furnN = 0, propN = 0, fullUpload = false;
  const PROP = {
    cup: [0.075, 0.095, 0.075, [0.94, 0.93, 0.89]], take: [0.08, 0.13, 0.08, [0.84, 0.74, 0.58]], lid: [0.084, 0.012, 0.084, [0.96, 0.96, 0.95]],
    plate: [0.2, 0.014, 0.2, [0.95, 0.95, 0.93]], muffin: [0.07, 0.06, 0.07, [0.42, 0.25, 0.15]], sandwich: [0.15, 0.05, 0.08, [0.86, 0.72, 0.48]],
    money: [0.075, 0.006, 0.16, [0.47, 0.62, 0.42]], tray: [0.42, 0.02, 0.3, [0.27, 0.19, 0.13]], drawer: [0.32, 0.06, 0.22, [0.3, 0.3, 0.31]], notes: [0.26, 0.01, 0.15, [0.5, 0.66, 0.45]],
  };
  const MAX_PROPS = 96;
  function writeProps() {
    let k = 0;
    for (const pr of props) {
      if (k >= MAX_PROPS || furnN + k >= MAX_BOXES) break;
      const P = PROP[pr.kind]; if (!P) continue;
      _o.compose(_p.set(pr.x, pr.y, pr.z), _q.setFromAxisAngle(_y, pr.h), _s.set(1, 1, 1));
      _b.compose(_p.set(pr.dx ?? 0, pr.dy ?? 0, pr.dz ?? 0), _q.identity(), _s.set(P[0], P[1], P[2]));
      _m.multiplyMatrices(_o, _b);
      furn.setMatrixAt(furnN + k, _m);
      _c.setRGB(P[3][0], P[3][1], P[3][2]); furn.setColorAt(furnN + k, _c);
      icellAttr.array[furnN + k] = 0;
      k++;
    }
    if (k === 0 && propN === 0) return;
    const n = Math.max(k, propN); propN = k;
    furn.count = furnN + k;
    // (the furniture itself was rewritten this frame: the whole buffer goes up anyway)
    if (fullUpload) { fullUpload = false; furn.instanceMatrix.needsUpdate = furn.instanceColor.needsUpdate = icellAttr.needsUpdate = true; return; }
    furn.instanceMatrix.clearUpdateRanges(); furn.instanceMatrix.addUpdateRange(furnN * 16, n * 16); furn.instanceMatrix.needsUpdate = true;
    furn.instanceColor.clearUpdateRanges(); furn.instanceColor.addUpdateRange(furnN * 3, n * 3); furn.instanceColor.needsUpdate = true;
    icellAttr.clearUpdateRanges(); icellAttr.addUpdateRange(furnN, n); icellAttr.needsUpdate = true;
  }
  let leafKey = '';
  function writeLeaves(px, py, pz) {
    let nw = 0, ng = 0, key = '';
    for (const e of live.values()) {
      const ds = doorFn(e.lotId);
      for (const l of e.g.leaves) {
        const d = e.it.doors.find(x => x.id === l.door), s = ds(d);
        // an unlocked door swings open as someone comes up to it (the player, or anyone walking through)
        const cx = (l.closed.x0 + l.closed.x1) / 2, cz = (l.closed.z0 + l.closed.z1) / 2;
        const near = Math.hypot(px - cx, pz - cz) < 1.6 && Math.abs(py - l.closed.y0) < 1.5;
        const open = s.forced || (!s.locked && (s.open || near || e.busyDoors?.has(l.door)));
        const b = open ? l.open : l.closed;
        key += open ? 'o' : 'c';
        const mesh = l.glass && !open ? leafGlass : leafWood;
        const i = mesh === leafGlass ? ng++ : nw++;
        if (i >= MAX_LEAVES) continue;
        _m.compose(_p.set((b.x0 + b.x1) / 2, b.y0, (b.z0 + b.z1) / 2), _q.identity(), _s.set(b.x1 - b.x0, b.y1 - b.y0, b.z1 - b.z0));
        mesh.setMatrixAt(i, _m);
      }
    }
    if (key === leafKey && !dirtyLeaves) return;
    leafKey = key; dirtyLeaves = false;
    leafWood.count = Math.min(nw, MAX_LEAVES); leafGlass.count = Math.min(ng, MAX_LEAVES);
    leafWood.instanceMatrix.needsUpdate = true; leafGlass.instanceMatrix.needsUpdate = true;
  }
  let dirtyLeaves = true;

  // ------------------------------------------------------------ where the player is
  /** Building, floor and room under a world point, for live buildings: { lotId, e, x, z (cm), floor, room } or null. */
  function locate(wx, wz, wy) {
    for (const e of live.values()) {
      const l = toLocal(e.fr, wx, wz);
      if (l.x < 0 || l.x > e.it.w || l.z < -2 || l.z > e.it.d) continue;
      let floor = 0;
      for (let f = 0; f < e.floors.length; f++) if (wy >= e.floors[f] - 0.6) floor = f;
      const room = e.it.rooms.find(r => r.floor === floor && l.x >= r.x0 && l.x <= r.x1 && l.z >= r.z0 && l.z <= r.z1 && !(r.notch && l.x > r.notch.x0 && l.x < r.notch.x1 && l.z < r.notch.z1)) ?? null;
      return { lotId: e.lotId, e, x: l.x, z: l.z, floor, room };
    }
    return null;
  }
  /** Standing height inside live buildings (floors, stairs, the stoop up to the door), else null. */
  function groundAt(wx, wz, wy) {
    for (const e of live.values()) {
      const l = toLocal(e.fr, wx, wz);
      const ent = e.it.entry, rec = ent.recess ?? 0;
      // the porch: from the sidewalk up the stoop to the street door (Victorians stand on a raised first floor)
      if (l.z < rec + 2 && l.z > -70 && l.x > ent.a - ent.w / 2 - 30 && l.x < ent.a + ent.w / 2 + 30) {
        const y0 = layout.groundHeight(wx, wz), y1 = e.floors[0];
        if (y1 - y0 < 0.25) return Math.max(y0, l.z >= 0 ? y1 : y0);
        const t = Math.max(0, Math.min(1, (l.z + 58) / (rec + 58)));
        return y0 + (y1 - y0) * t;
      }
      if (l.x < 0 || l.x > e.it.w || l.z < 0 || l.z > e.it.d) continue; // (the porch recess itself is handled above)
      const h = standHeight(e.walks, l.x, l.z, wy);
      if (h !== null) return h;
    }
    return null;
  }
  world.setGroundOverride?.(groundAt);

  // ------------------------------------------------------------ people inside
  const indoor = new Map(); // person id → body { lotId, x, z (cm), y, floor, path, k, key, heading, pose }
  function look(p) {
    const b = p.body ?? {};
    let h = 0; for (const c of p.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return { kind: b.kind ?? 'resident', sex: b.sex ?? 'm', look: b.look ?? (h % 100000), h: (b.cm ?? 172) / 100 };
  }
  const yAtLocal = (e, x, z, y) => standHeight(e.walks, x, z, y) ?? e.floors[0];
  function startPath(e, b, gx, gz, gfloor) {
    const nav = navFor(e.it, e.g.furniture.length ? undefined : undefined, e.sig);
    const path = findPath(nav, { x: b.x, z: b.z, floor: b.floor }, { x: gx, z: gz, floor: gfloor });
    b.path = path && path.length > 1 ? path : null; b.k = 1;
    if (!b.path) { b.x = gx; b.z = gz; b.floor = gfloor; }
  }
  function stepBody(e, b, dt) {
    if (!b.path) return;
    let step = WALK * dt;
    while (step > 0 && b.path) {
      const q = b.path[b.k], dx = q.x - b.x, dz = q.z - b.z, d = Math.hypot(dx, dz);
      if (d > 0.5) { const w0 = toWorld(e.fr, b.x, b.z), w1 = toWorld(e.fr, q.x, q.z); b.heading = Math.atan2(w1.x - w0.x, w1.z - w0.z); }
      if (d <= step) { b.x = q.x; b.z = q.z; b.floor = q.floor; step -= d; b.k++; if (b.k >= b.path.length) { b.path = null; } }
      else { b.x += dx / d * step; b.z += dz / d * step; step = 0; }
    }
  }
  /** Bodies for the people.mjs pool: named people inside live story buildings, and the café's anonymous customers. */
  function people(dt) {
    const L = life(), out = [], seenIds = new Set();
    viewT = Math.max(L.state.t, world.clockMinutes?.() ?? L.state.t);
    props.length = 0; speech.length = 0; playerAct = null;
    for (const e of live.values()) {
      if (!e.place) continue;
      const pl = placements(L, e.place), sd = e.it.doors.find(d => d.kind === 'street');
      e.busyDoors = new Set();
      for (const [id, s] of pl) {
        if (id === L.state.player) continue;
        const q = get(L.state, id);
        if (s.pose === 'sleep') continue; // asleep under the covers: not drawn
        seenIds.add(id);
        let b = indoor.get(id);
        const room = roomById(siteOf(L, e.place), s.room);
        const gx = s.spot ? s.spot.x : room ? (room.x0 + room.x1) >> 1 : sd.x, gz = s.spot ? s.spot.z : room ? (room.z0 + room.z1) >> 1 : sd.z + 60;
        const gfloor = room?.floor ?? 0, key = e.lotId + '|' + gx + '|' + gz + '|' + gfloor;
        if (!b || b.lotId !== e.lotId) { b = { lotId: e.lotId, x: sd.x, z: sd.z + 40, floor: 0, y: e.floors[0], heading: 0, look: look(q), key: null }; indoor.set(id, b); if (jumpedPeople) { b.x = gx; b.z = gz; b.floor = gfloor; } }
        // a server at work, or a regular queuing for their coffee: where the trade puts them overrides their spot
        const tv = tradeGoal(e, L, id);
        if (tv) { if (b.key !== tv.key) { b.key = tv.key; if (jumpedPeople) { b.x = tv.x; b.z = tv.z; b.floor = 0; b.path = null; } else startPath(e, b, tv.x, tv.z, 0); } }
        else if (b.key !== key) { b.key = key; if (jumpedPeople) { b.x = gx; b.z = gz; b.floor = gfloor; b.path = null; } else startPath(e, b, gx, gz, gfloor); }
        stepBody(e, b, dt);
        if (!b.path) { b.pose = s.pose === 'sit' ? 'sit' : (q.mood ?? 60) < 40 && s.pose !== 'sit' ? 'wait' : 'stand'; if (s.spot) b.heading = headingOf(e.fr, s.spot.r ?? 0); } else b.pose = 'walk';
        if (tv && !b.path) { b.pose = tv.pose; if (tv.h !== undefined) b.heading = tv.h; if (tv.prop) holdProp(b, tv.prop, e); }
        if (tv?.say) say(b, tv.say, e);
        lookAt(id, b, e);
        b.y = yAtLocal(e, b.x, b.z, b.floor >= 1 ? e.floors[b.floor] + 0.2 : b.y + 0.2);
        if (Math.hypot(b.x - sd.x, b.z - sd.z) < 120) e.busyDoors.add(sd.id);
        out.push(bodyOut(e, b, id));
      }
      // the business's customers (life/src/trade.mjs visits) and whoever is serving them
      const org = list(L.state, 'organisation', o => o.place === e.place && o.business)[0];
      if (org?.trade) tradeBodies(e, L, org, pl, out, seenIds, dt);
    }
    for (const id of [...indoor.keys()]) if (!seenIds.has(id)) indoor.delete(id);
    jumpedPeople = false;
    // the player's own hands at the counter
    const P0 = world.state.player;
    if (playerAct?.prop && !P0.moving) {
      const hand = handOffset(playerAct.pose);
      if (hand) { const s = 1.78 / 1.775, c = Math.cos(P0.heading), sn = Math.sin(P0.heading), hx = hand[0] * s, hz = hand[2] * s;
        const x = P0.x + hx * c + hz * sn, z = P0.z - hx * sn + hz * c, y = P0.y + hand[1] * s - 0.04;
        props.push({ kind: playerAct.prop, x, y, z, h: P0.heading });
        if (playerAct.prop === 'take') props.push({ kind: 'lid', x, y: y + 0.13, z, h: P0.heading });
        if (playerAct.prop === 'plate') props.push({ kind: 'muffin', x, y: y + 0.014, z, h: P0.heading }); }
    }
    tillProps(L);
    writeProps();
    // the busiest first, so a full pool keeps the people nearest the counter
    return out.slice(0, MAX_INDOOR_PEOPLE);
  }
  let jumpedPeople = true;

  // ------------------------------------------------------------ trade: customers queuing, ordering, sitting; servers serving
  // Everything here is read off the business's visits (life/src/trade.mjs) at the view's clock minute: who walks in
  // when, who serves whom from when to when, who sits where and when they leave. The view only animates it.
  let viewT = 0, playerAct = null;
  const props = [], speech = [], looks = new Map(), lineCache = new Map();
  const SLOT = 125, QSTEP = 62;
  const near = (a, b, d = 0) => Math.abs(a - b) <= d;
  const headLocal = (fr, dx, dz) => Math.atan2(fr.tx * dx + fr.tz * dz, fr.tz * dx - fr.tx * dz);
  /** The counter a business serves from (a fixture tagged 'counter' with an order and a serve spot), its slots, the queue line. */
  function counterOf(L, e) {
    if (e.ctr && e.ctr.sig === e.sig) return e.ctr;
    const site = siteOf(L, e.place), fx = movedFixtures(L, site);
    let c = null;
    const spots = new Map();
    for (const f of fx) for (const sp of spotsOf(f)) spots.set(sp.id, sp);
    for (const f of fx) { const sp = spotsOf(f), o = sp.find(q => q.k === 'order'), v = sp.find(q => q.k === 'serve'); if (o && v && (f.tags ?? []).includes('counter')) { c = { f, o, v }; break; } }
    if (!c) { e.ctr = { sig: e.sig, none: true, spots }; return e.ctr; }
    const fp = footprint(c.f), ax = (c.f.rot & 1) === 0 ? [1, 0] : [0, 1];
    const lo = ax[0] ? fp.x0 : fp.z0, hi = ax[0] ? fp.x1 : fp.z1, at = ax[0] ? c.o.x : c.o.z;
    const offs = [0, 1, -1, 2, -2, 3, -3].map(k => k * SLOT).filter(d => at + d > lo + 40 && at + d < hi - 40);
    const sd = e.it.doors.find(d => d.kind === 'street');
    const dx = sd.x - c.o.x, dz = (sd.z + 60) - c.o.z, dl = Math.hypot(dx, dz) || 1;
    // a machine behind the counter (an espresso machine) the server turns to while making the order
    const mach = fx.find(f => (f.tags ?? []).includes('espresso'));
    e.ctr = { sig: e.sig, o: c.o, v: c.v, ax, offs, q: [dx / dl, dz / dl], qmax: Math.max(1, Math.floor((dl - 140) / QSTEP)), door: { x: sd.x, z: sd.z + 50 }, spots, mach };
    return e.ctr;
  }
  /** Counter slots for this minute: which server works at which place along the counter (the player at the one nearest him). */
  function slotsOf(e, L, org, C) {
    const slots = new Map(), used = new Set();
    const P0 = world.state.player, me = L.state.player;
    const meOn = serverDoing(org, me, viewT) || (get(L.state, me)?.shift?.org === org.id && get(L.state, me).shift.until > L.state.t);
    if (meOn) {
      const l = toLocal(e.fr, P0.x, P0.z), along = C.ax[0] ? l.x - C.v.x : l.z - C.v.z;
      let best = 0, bd = 1e9; C.offs.forEach((d, i) => { if (Math.abs(d - along) < bd) { bd = Math.abs(d - along); best = i; } });
      slots.set(me, best); used.add(best);
    }
    const ids = [org.owner, ...[...new Set((org.trade.visits ?? []).map(v => v.by).filter(Boolean))].sort()].filter((x, i, a) => x && x !== me && a.indexOf(x) === i);
    for (const id of ids) { let i = 0; while (used.has(i) && i < C.offs.length - 1) i++; slots.set(id, i); used.add(i); }
    return slots;
  }
  const slotPos = (C, i, side) => { const d = C.offs[Math.min(i ?? 0, C.offs.length - 1)] ?? 0, s0 = side === 'serve' ? C.v : C.o; return { x: s0.x + C.ax[0] * d, z: s0.z + C.ax[1] * d }; };
  const propOf = (org, v) => { const ws = v.wares.map(id => org.sells.find(w => w.id === id)); return ws.some(w => w?.drink) ? (v.sit ? 'cup' : 'take') : 'plate'; };
  /** Where a customer is and what they are doing at minute m: { x, z, pose, h, prop, key } or null (not in the shop). */
  function visitAt(e, L, org, C, v, m, slots, waiting) {
    if (m < v.at) return null;
    const fr = e.fr, faceCounter = headingOf(fr, C.o.r ?? 0);
    const queuePos = () => { const i = Math.min(C.qmax, Math.max(0, waiting.indexOf(v.id))); return { x: Math.round(C.o.x + C.q[0] * (90 + QSTEP * i)), z: Math.round(C.o.z + C.q[1] * (90 + QSTEP * i)) }; };
    const out = (pose, prop) => ({ ...C.door, pose, prop, key: 'door', leaving: true });
    if (v.balk) { if (m < v.q + 0.4) { const p = queuePos(); return { ...p, pose: 'stand', h: faceCounter, key: 'q' + p.x + ',' + p.z }; } return m < v.q + 3 ? out('walk') : null; }
    if (v.s === null || m < v.s) { const p = queuePos(); return { ...p, pose: m < v.q ? 'walk' : 'stand', h: faceCounter, key: 'q' + p.x + ',' + p.z }; }
    if (m < v.r + 0.25) {
      const p = slotPos(C, slots.get(v.by), 'order');
      const paying = m > v.r - 0.8 && m < v.r - 0.15, has = m >= v.r - 0.15;
      return { ...p, pose: paying ? 'give' : has ? 'carry' : 'stand', prop: paying ? 'money' : has ? propOf(org, v) : null, h: faceCounter, key: 'c' + p.x + ',' + p.z };
    }
    if (v.who.startsWith('person:')) return null; // named people: their day (placements) takes them to their seat
    const sp = v.sit && C.spots.get(v.sit);
    if (sp && m < v.out) {
      const there = m >= v.sitAt;
      const drink = there && (Math.floor((m - v.sitAt) * 2 + (hashN(v.id) % 7)) % 7 === 0);
      return { x: sp.x, z: sp.z, pose: there ? (drink ? 'sitdrink' : 'sitcup') : 'carry', prop: propOf(org, v), h: headingOf(fr, sp.r ?? 0), key: 's' + sp.id, sit: there };
    }
    const end = (v.sit ? v.out : v.r) + 3.5;
    return m < end ? out('carry', v.sit ? null : propOf(org, v)) : null;
  }
  /** What a server is doing at the counter at minute m (or null): { x, z, pose, h, prop, key }. */
  function serverAt(e, org, C, id, m, slots) {
    const d = serverDoing(org, id, m);
    if (!d) return null;
    const p = slotPos(C, slots.get(id), 'serve'), fr = e.fr;
    const toCust = headingOf(fr, C.v.r ?? 2), away = headingOf(fr, ((C.v.r ?? 2) + 2) & 3);
    if (d.phase === 'make') {
      // turned to the machine behind the counter, or just away from the customer
      const h = C.mach ? headLocal(fr, C.mach.x - p.x, C.mach.z - p.z) : away;
      return { ...p, pose: 'reach', h, key: 'v' + p.x + ',' + p.z };
    }
    return { ...p, pose: d.phase === 'hand' ? 'give' : 'stand', h: toCust, prop: d.phase === 'hand' ? propOf(org, d.visit) : null, key: 'v' + p.x + ',' + p.z };
  }
  /** For a named person indoors: a trade goal that overrides their spot (serving, or queuing for their coffee). */
  let tradeCtx = null;
  function tradeGoal(e, L, id) {
    const org = list(L.state, 'organisation', o => o.place === e.place && o.business && o.trade)[0];
    if (!org) return null;
    const C = counterOf(L, e); if (C.none) return null;
    const ctx = tradeFrame(e, L, org, C);
    const sv = serverAt(e, org, C, id, viewT, ctx.slots);
    if (sv) return sv;
    const vid = org.trade.named?.[id], v = vid && org.trade.visits.find(x => x.id === vid);
    return v ? visitAt(e, L, org, C, v, viewT, ctx.slots, ctx.waiting) : null;
  }
  /** This frame's slots and queue order for a business (computed once per frame and building). */
  function tradeFrame(e, L, org, C) {
    if (tradeCtx?.e === e && tradeCtx.t === viewT) return tradeCtx;
    const waiting = org.trade.visits.filter(v => v.at <= viewT && (v.s === null || v.s > viewT) && !(v.balk && viewT > v.q + 0.4)).sort((a, b) => a.q - b.q || (a.id < b.id ? -1 : 1)).map(v => v.id);
    tradeCtx = { e, t: viewT, slots: slotsOf(e, L, org, C), waiting };
    return tradeCtx;
  }
  /** The business's unnamed customers and staff, the player's own work at the counter, and what everyone says. */
  function tradeBodies(e, L, org, pl, out, seenIds, dt) {
    const C = counterOf(L, e); if (C.none) return;
    const ctx = tradeFrame(e, L, org, C), m = viewT;
    const at = new Map(); // visit id → body (for speech)
    for (const v of org.trade.visits) {
      if (v.own || v.who.startsWith('person:')) { if (v.who.startsWith('person:') && indoor.has(v.who)) at.set(v.id, indoor.get(v.who)); continue; }
      const g = visitAt(e, L, org, C, v, m, ctx.slots, ctx.waiting);
      if (!g) continue;
      const id = 'v:' + e.lotId + ':' + v.id;
      let b = indoor.get(id);
      if (!b) {
        const h = hashN(v.who);
        b = { lotId: e.lotId, x: C.door.x, z: C.door.z - 30, floor: 0, y: e.floors[0], heading: 0, key: null, look: { kind: 'resident', sex: h % 2 ? 'f' : 'm', look: h % 100000, h: 1.6 + (h >>> 8) % 28 / 100 } };
        indoor.set(id, b);
      }
      if (b.key !== g.key) { b.key = g.key; if (jumpedPeople) { b.x = g.x; b.z = g.z; b.path = null; } else startPath(e, b, g.x, g.z, 0); }
      stepBody(e, b, dt);
      if (g.leaving && !b.path && Math.hypot(b.x - C.door.x, b.z - C.door.z) < 30) continue; // out of the door
      b.pose = b.path ? (g.pose === 'carry' || g.prop ? 'carry' : 'walk') : g.pose === 'walk' ? 'stand' : g.pose;
      if (!b.path && g.h !== undefined) b.heading = g.h;
      b.y = yAtLocal(e, b.x, b.z, e.floors[0] + 0.2);
      if (g.prop && (!b.path || b.pose === 'carry')) holdProp(b, g.prop, e, !!b.path);
      seenIds.add(id); at.set(v.id, b);
      out.push({ ...bodyOut(e, b, null), speed: b.path ? 1.2 : 0, pose: b.path && b.pose !== 'carry' ? 'walk' : b.pose });
    }
    // the business's unnamed staff (taken on to cover): behind the counter while it is open
    if (isOpen(org, L.state.t)) for (let i = 1; i <= (org.extraStaff ?? 0); i++) {
      const sid = 'staff:' + org.id.slice(org.id.indexOf(':') + 1) + '-' + i, id = 'x:' + e.lotId + ':' + sid;
      const g = serverAt(e, org, C, sid, m, ctx.slots) ?? { ...slotPos(C, ctx.slots.get(sid) ?? i, 'serve'), pose: 'stand', h: headingOf(e.fr, C.v.r ?? 2), key: 'idle' };
      let b = indoor.get(id);
      if (!b) { const h = hashN(sid + org.id); b = { lotId: e.lotId, ...slotPos(C, i, 'serve'), floor: 0, y: e.floors[0], heading: 0, key: null, look: { kind: 'worker', sex: h % 2 ? 'f' : 'm', look: h % 100000, h: 1.62 + (h >>> 8) % 22 / 100 } }; indoor.set(id, b); }
      if (b.key !== g.key) { b.key = g.key; if (jumpedPeople) { b.x = g.x; b.z = g.z; b.path = null; } else startPath(e, b, g.x, g.z, 0); }
      stepBody(e, b, dt);
      b.pose = b.path ? 'walk' : g.pose; if (!b.path) b.heading = g.h;
      b.y = yAtLocal(e, b.x, b.z, e.floors[0] + 0.2);
      if (g.prop && !b.path) holdProp(b, g.prop, e);
      seenIds.add(id); at.set(sid, b);
      out.push(bodyOut(e, b, null));
    }
    // the player serving: his pose and what he holds (the game layer puts it on his body)
    const me = L.state.player, mine = serverAt(e, org, C, me, m, ctx.slots);
    if (mine && locate(world.state.player.x, world.state.player.z, world.state.player.y)?.lotId === e.lotId) playerAct = { pose: mine.pose, prop: mine.prop, h: mine.pose === 'reach' ? mine.h : null };
    // what is said: customers ordering, servers greeting and handing over, friends talking at their table
    for (const v of org.trade.visits) {
      if (v.own) continue;
      const ck = v.id + '|' + v.s + '|' + v.r + '|' + (v.talk?.t ?? '');
      let lines = lineCache.get(v.id);
      if (!lines || lines.k !== ck) { lines = { k: ck, l: visitLines(L, org, v) }; lineCache.set(v.id, lines); }
      for (const l of lines.l) {
        if (m < l.t || m >= l.t + 1.1) continue;
        const who = l.who === 'customer' ? at.get(v.id) : l.who === 'friend' ? at.get(v.with) : v.by === me ? 'player' : at.get(v.by) ?? indoor.get(v.by);
        if (!who) continue;
        if (who === 'player') { const P0 = world.state.player; speech.push({ x: P0.x, y: P0.y + 2.0, z: P0.z, text: l.text, me: true, lot: e.lotId }); continue; }
        const w = toWorld(e.fr, who.x, who.z);
        speech.push({ x: w.x, y: who.y + (who.pose?.startsWith('sit') ? 1.45 : 2.0), z: w.z, text: l.text, lot: e.lotId });
      }
    }
    if (lineCache.size > 400) lineCache.clear();
  }
  /** A prop in a body's right hand (from the pose's hand position, people.mjs handOffset). */
  function holdProp(b, kind, e, walking = false) {
    const hand = handOffset(walking ? 'carrywalk' : b.pose);
    if (!hand) return;
    const s = b.look.h / 1.775, w = toWorld(e.fr, b.x, b.z), c = Math.cos(b.heading), sn = Math.sin(b.heading);
    const hx = hand[0] * s, hz = hand[2] * s;
    const x = w.x + hx * c + hz * sn, z = w.z - hx * sn + hz * c, y = b.y + hand[1] * s - 0.04;
    props.push({ kind, x, y, z, h: b.heading });
    if (kind === 'take') props.push({ kind: 'lid', x, y: y + 0.13, z, h: b.heading });
    if (kind === 'plate') props.push({ kind: 'muffin', x, y: y + 0.014, z, h: b.heading });
  }
  /** An open till: its drawer out, with the notes in it. */
  function tillProps(L) {
    for (const e of live.values()) {
      if (!e.place) continue;
      const site = siteOf(L, e.place);
      for (const f of movedFixtures(L, site)) {
        if (!(f.tags ?? []).includes('till') || !(L.state.interiors?.[site.building]?.fx?.[f.id]?.open || tillOpenUntil.get(f.id) > performance.now())) continue;
        const w = toWorld(e.fr, f.x, f.z), h = headingOf(e.fr, f.rot), y = e.floors[f.floor] + 0.9;
        // the drawer slides out on the server's side (away from the customer), the notes sit in it
        const c = Math.cos(h), sn = Math.sin(h), dz = 0.26;
        props.push({ kind: 'drawer', x: w.x + dz * sn, y, z: w.z + dz * c, h });
        props.push({ kind: 'notes', x: w.x + dz * sn, y: y + 0.06, z: w.z + dz * c, h });
      }
    }
  }
  const tillOpenUntil = new Map();
  /** A line said by someone drawn here (a reaction, say). */
  function say(b, text, e) { const w = toWorld(e.fr, b.x, b.z); speech.push({ x: w.x, y: b.y + 2.0, z: w.z, text, lot: e.lotId }); }
  /** Someone turns to look at someone else for a moment (a reaction to what they did). */
  function lookAt(id, b, e) {
    const l = looks.get(id);
    if (!l) return;
    // it lasts `ms` from the first frame that draws it and at least 30 frames, so a skip or a run of slow
    // frames (the first frames after a jump) does not eat it before anyone could read it
    if (l.until === undefined) l.until = performance.now() + l.ms;
    l.frames = (l.frames ?? 0) + 1;
    if (performance.now() > l.until && l.frames > 30) { looks.delete(id); return; }
    const t = l.to === 'player' ? world.state.player : null, tb = !t && l.to && indoor.get(l.to);
    const tw = t ?? (tb && toWorld(e.fr, tb.x, tb.z));
    if (tw) { const w = toWorld(e.fr, b.x, b.z); b.heading = Math.atan2(tw.x - w.x, tw.z - w.z); }
    if (l.say) say(b, l.say, e); // a line with nobody to turn to (the till is short) is still said
  }
  function bodyOut(e, b, id) {
    const w = toWorld(e.fr, b.x, b.z);
    return { id: 2000 + hashN(id ?? b.key) % 1000, named: id, x: w.x, y: b.y, z: w.z, heading: b.heading, speed: b.path ? 1.2 : 0, pose: b.path ? 'walk' : b.pose, look: b.look.look, kind: b.look.kind, sex: b.look.sex, h: b.look.h, active: true, fade: 1, indoor: true };
  }

  // ------------------------------------------------------------ every frame
  let streamT = 0, lampT = 0;
  function update(dt, player) {
    streamT -= dt;
    if (streamT <= 0) {
      streamT = 0.5;
      const cands = [];
      for (const l of layout.lots) {
        if (l.arch === 'parking' || !l.entry || !drawable(l.id)) continue;
        const d = Math.hypot(l.entry.x - player.x, l.entry.z - player.z);
        if (d > caps.dropR + 10 && !live.has(l.id)) continue;
        const inside = !!live.get(l.id) && !!locate(player.x, player.z, player.y)?.room && locate(player.x, player.z, player.y).lotId === l.id;
        cands.push({ id: l.id, d, inside, tris: live.get(l.id)?.tris ?? 6000 });
      }
      const plan = planStream(cands, live, caps);
      for (const id of plan.drop) drop(id);
      if (plan.load) build(plan.load);
      // a door unlocked, a lock forced, a chair moved, a letter taken: draw it again
      for (const [id, e] of live) { const s = signature(id, e.it); if (s !== e.sig) { rebuild(id); dirtyLeaves = true; } }
    }
    if (dirtyInstances) { writeFurniture(); dirtyLeaves = true; }
    writeLeaves(player.x, player.y, player.z);
    lampT -= dt;
    if (lampT <= 0) { lampT = 2; relamp(player); }
  }
  /** Lamps: low by day; at night on only where somebody is in (or the player is), otherwise the room reads dark. */
  function relamp(player) {
    const m = world.state.time.minutes, night = m < 6.5 * 60 || m > 17.5 * 60;
    lamp.value = night ? 0.55 : 0.32;
    for (const e of live.values()) {
      const occupied = !e.place || e.people.size > 0 || e.crowd.length > 0 || placements(life(), e.place).size > 0 || (player && (q => q?.room && q.lotId === e.lotId)(locate(player.x, player.z, player.y)));
      slotLamp[e.slot].value = !night ? 0.32 : occupied ? 0.55 : 0.0;
      slotDim[e.slot].value = night && !occupied ? 0.22 : 1; // (the night exposure lifts everything; an empty room reads dark)
      const dark = night && !occupied;
      if (!!e.dark !== dark) { e.dark = dark; dirtyInstances = true; }
    }
  }

  function stats() {
    let tris = 0, verts = 0, cols = 0;
    for (const e of live.values()) { tris += e.tris; verts += e.g.shell.n + e.g.glass.n; cols += e.cols.length; }
    return { live: [...live.keys()], slots, tris, verts, colliders: cols, boxes: furn.count, leaves: leafWood.count + leafGlass.count, lastBuildMs: +lastBuildMs.toFixed(1), builds, drops, navCache: navCacheSize(), indoorPeople: indoor.size, lamps: slotLamp.map((u, i) => +u.value.toFixed(2) + '/' + slotDim[i].value) };
  }

  return {
    openings, specs, root,
    update, people, locate, groundAt, stats, live, drawable, factsOf, placeOfLot, interiorOfLot, lots, forced,
    build, drop,
    jump() { jumpedPeople = true; },
    /** Speech bubbles this frame: [{ x, y, z, text, me, lot }] (world metres). */
    speech: () => speech,
    /** The player's own serving pose this frame ({ pose, prop } or null). */
    playerAct: () => playerAct,
    /** Someone reacts: turns to `to` (a person id or 'player') and says `text` for `ms`. */
    react(id, to, text, ms = 6000) { looks.set(id, { to, say: text, ms }); },
    /** The till drawer is seen open for a moment (someone takes money out of it). */
    flashTill(fixtureId, ms = 2500) { tillOpenUntil.set(fixtureId, performance.now() + ms); },
    viewMinute: () => viewT,
    /** Where a worker stands to serve at a business's counter (a free place along it): world { x, z, h, y } or null. */
    servePlace(lotId) {
      const e = live.get(lotId); if (!e?.place) return null;
      const C = counterOf(life(), e); if (C.none) return null;
      const p = slotPos(C, C.offs.length > 1 ? 1 : 0, 'serve'), w = toWorld(e.fr, p.x, p.z);
      return { x: w.x, z: w.z, h: headingOf(e.fr, C.v.r ?? 2), y: e.floors[0], local: p };
    },
    /** A building door's world position and outward normal, from its interior street door. */
    doorOf(lotId) {
      const lot = lots.get(lotId), fr = lotFrame(lot), it = interiorOfLot(lotId), sd = it.doors.find(d => d.kind === 'street');
      const w = toWorld(fr, sd.x, sd.z), out = toWorld(fr, sd.x, sd.z - 100);
      return { x: w.x, z: w.z, nx: out.x - w.x, nz: out.z - w.z, door: sd, fr, it };
    },
    strangerDoor: lotId => strangerDoor(factsOf(lotId), lotName(lotId)),
    fixtureNear(e, lx, lz, floor) {
      // the nearest usable fixture within reach (distance from its footprint edge), on the player's floor
      const p = e.place ? siteOf(life(), e.place) : null;
      const fx = p ? movedFixtures(life(), p) : e.it.fixtures;
      let best = null, bd = 95;
      // something lying on a fixture (a letter on a desk) makes that fixture the one in reach, ahead of the chair at it
      const holds = new Set(p ? list(life().state, 'holding', h => h.holder === e.place).map(h => holdingSpot(life(), h)?.fixture).filter(Boolean) : []);
      for (const f of fx) {
        if (f.floor !== floor || f.taken) continue;
        const k = KINDS[f.kind]; if (!k || (!k.uses && !k.portable && !(f.tags ?? []).length)) continue;
        const fp = footprint(f), dx = Math.max(fp.x0 - lx, 0, lx - fp.x1), dz = Math.max(fp.z0 - lz, 0, lz - fp.z1), d = Math.hypot(dx, dz) - (holds.has(f.id) ? 60 : 0);
        if (d < bd) { bd = d; best = f; }
      }
      return best;
    },
    doorNear(e, lx, lz, floor) {
      let best = null, bd = 110;
      for (const d of e.it.doors) {
        if (d.floor !== floor) continue;
        const dd = Math.hypot(d.x - lx, d.z - lz);
        if (dd < bd) { bd = dd; best = d; }
      }
      return best;
    },
    toWorldOf: (e, x, z) => toWorld(e.fr, x, z),
    /** Debug and tests: a walking route (world points) from a world point to a spot in the same live building. */
    debugPath(lotId, from, to) {
      const e = live.get(lotId); if (!e) return null;
      const a = toLocal(e.fr, from.x, from.z), nav = navFor(e.it, undefined, e.sig);
      const path = findPath(nav, { x: a.x, z: a.z, floor: from.floor }, to);
      return path && path.map(q => ({ ...toWorld(e.fr, q.x, q.z), floor: q.floor }));
    },
    headingOf: (e, r) => headingOf(e.fr, r),
  };
  function lotName(lotId) { const k = named.get(lotId); return k ? null : null; }
}

function hashN(s) { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) >>> 0; } return h >>> 0; }
