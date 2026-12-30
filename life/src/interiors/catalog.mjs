// The furniture and fixture catalogue shared by the interior generator (where things go), the life rules (what
// can be done with them) and the views (what they look like; each view draws a kind its own way).
// Sizes are whole centimetres: w along the fixture's own x, d along its own z, h up. A fixture faces its own +z
// (a chair's sitter looks toward +z; a counter's customers stand on its +z side). Spots are where a person stands,
// sits or lies to use it, relative to the fixture's centre, with the way they face in quarter turns (0 = +z).
// No story names here: tags such as 'till' or 'window' let rules and scenarios find fixtures by role.

/** spot kinds: sit, sleep, serve (behind a counter), order (customer side), cook, work (at a desk), use, stand */
export const KINDS = {
  // ---- shop and café
  counter:      { w: 300, d: 70, h: 105, wall: false, name: 'the counter', spots: [{ k: 'serve', x: 0, z: 75, r: 2 }, { k: 'order', x: 0, z: -70, r: 0 }] },
  till:         { w: 42, d: 40, h: 25, on: 'counter', name: 'the till', uses: ['open', 'close'], tags: ['till'] },
  espresso:     { w: 70, d: 55, h: 50, on: 'backbar', name: 'the espresso machine', uses: ['use'] },
  grinder:      { w: 22, d: 30, h: 45, on: 'backbar', name: 'the grinder' },
  backbar:      { w: 240, d: 60, h: 92, wall: true, name: 'the back bar', spots: [{ k: 'serve', x: 0, z: 60, r: 2 }] },
  'pastry-case':{ w: 120, d: 70, h: 110, name: 'the pastry case' },
  'menu-board': { w: 180, d: 6, h: 100, wall: true, mount: 170, name: 'the menu board' },
  table2:       { w: 70, d: 70, h: 75, name: 'a small table' },
  table4:       { w: 90, d: 90, h: 75, name: 'a table' },
  'window-bar': { w: 200, d: 40, h: 105, wall: true, name: 'the window bar' },
  chair:        { w: 45, d: 45, h: 86, name: 'a chair', portable: true, uses: ['sit'], spots: [{ k: 'sit', x: 0, z: 0, r: 0 }] },
  stool:        { w: 38, d: 38, h: 76, name: 'a stool', portable: true, uses: ['sit'], spots: [{ k: 'sit', x: 0, z: 0, r: 0 }] },
  banquette:    { w: 150, d: 60, h: 95, wall: true, name: 'the banquette', uses: ['sit'], spots: [{ k: 'sit', x: -36, z: 4, r: 0 }, { k: 'sit', x: 36, z: 4, r: 0 }] },
  'news-rack':  { w: 60, d: 30, h: 120, wall: true, name: 'the newspaper rack' },
  // ---- kitchens
  stove:        { w: 90, d: 70, h: 92, wall: true, name: 'the stove', spots: [{ k: 'cook', x: 0, z: 70, r: 2 }] },
  fridge:       { w: 75, d: 70, h: 185, wall: true, name: 'the fridge', uses: ['open', 'close'] },
  sink:         { w: 80, d: 60, h: 92, wall: true, name: 'the sink', uses: ['use'], spots: [{ k: 'use', x: 0, z: 60, r: 2 }] },
  'prep-table': { w: 150, d: 70, h: 90, name: 'the prep table', spots: [{ k: 'cook', x: 0, z: 70, r: 2 }] },
  'kitchen-counter': { w: 180, d: 60, h: 92, wall: true, name: 'the kitchen counter', spots: [{ k: 'use', x: 0, z: 60, r: 2 }] },
  'kitchen-table': { w: 110, d: 75, h: 75, name: 'the kitchen table' },
  shelving:     { w: 120, d: 45, h: 200, wall: true, name: 'shelves' },
  // ---- offices
  desk:         { w: 150, d: 75, h: 75, name: 'a desk', spots: [{ k: 'work', x: 0, z: 60, r: 2 }], uses: ['use'] },
  'office-chair': { w: 55, d: 55, h: 95, name: 'an office chair', portable: true, uses: ['sit'], spots: [{ k: 'sit', x: 0, z: 0, r: 0 }] },
  crt:          { w: 40, d: 42, h: 38, on: 'desk', name: 'a computer', uses: ['use'] },
  filing:       { w: 48, d: 65, h: 132, wall: true, name: 'a filing cabinet', uses: ['open', 'close'] },
  bookshelf:    { w: 90, d: 32, h: 200, wall: true, name: 'a bookshelf' },
  reception:    { w: 200, d: 75, h: 105, name: 'the reception desk', spots: [{ k: 'work', x: 0, z: 65, r: 2 }, { k: 'order', x: 0, z: -70, r: 0 }] },
  'meeting-table': { w: 240, d: 110, h: 75, name: 'the meeting table' },
  whiteboard:   { w: 180, d: 5, h: 110, wall: true, mount: 90, name: 'a whiteboard' },
  'server-rack':{ w: 60, d: 90, h: 200, wall: true, name: 'a server rack' },
  'water-cooler': { w: 32, d: 32, h: 130, wall: true, name: 'the water cooler', uses: ['use'] },
  foosball:     { w: 140, d: 75, h: 90, name: 'a foosball table', uses: ['use'] },
  beanbag:      { w: 80, d: 80, h: 60, name: 'a beanbag', portable: true, uses: ['sit'], spots: [{ k: 'sit', x: 0, z: 0, r: 0 }] },
  copier:       { w: 80, d: 60, h: 110, wall: true, name: 'the copier', uses: ['use'] },
  safe:         { w: 60, d: 60, h: 90, wall: true, name: 'the safe', uses: ['open', 'close'] },
  // ---- homes
  bed:          { w: 140, d: 200, h: 55, wall: true, name: 'the bed', uses: ['sleep', 'sit'], spots: [{ k: 'sleep', x: -30, z: 10, r: 0 }, { k: 'sleep', x: 30, z: 10, r: 0 }] },
  'single-bed': { w: 95, d: 200, h: 55, wall: true, name: 'a bed', uses: ['sleep', 'sit'], spots: [{ k: 'sleep', x: 0, z: 10, r: 0 }] },
  wardrobe:     { w: 110, d: 60, h: 195, wall: true, name: 'the wardrobe', uses: ['open', 'close'] },
  dresser:      { w: 100, d: 48, h: 85, wall: true, name: 'the dresser' },
  nightstand:   { w: 45, d: 40, h: 55, wall: true, name: 'a nightstand' },
  sofa:         { w: 200, d: 90, h: 85, wall: true, name: 'the sofa', uses: ['sit'], spots: [{ k: 'sit', x: -55, z: 5, r: 0 }, { k: 'sit', x: 0, z: 5, r: 0 }, { k: 'sit', x: 55, z: 5, r: 0 }] },
  armchair:     { w: 85, d: 85, h: 95, name: 'an armchair', uses: ['sit'], spots: [{ k: 'sit', x: 0, z: 5, r: 0 }] },
  'coffee-table': { w: 110, d: 55, h: 42, name: 'the coffee table' },
  tv:           { w: 80, d: 50, h: 110, wall: true, name: 'the television', uses: ['use'] },
  'dining-table': { w: 150, d: 90, h: 75, name: 'the dining table' },
  lamp:         { w: 40, d: 40, h: 160, wall: true, name: 'a lamp', light: true },
  plant:        { w: 45, d: 45, h: 120, name: 'a plant' },
  rug:          { w: 200, d: 140, h: 1, flat: true, name: 'a rug' },
  bathtub:      { w: 75, d: 165, h: 58, wall: true, name: 'the bath' },
  toilet:       { w: 40, d: 65, h: 78, wall: true, name: 'the toilet', uses: ['use'] },
  basin:        { w: 55, d: 45, h: 85, wall: true, name: 'the basin', uses: ['use'] },
  // ---- dressing (generate.mjs dress()): no uses, nothing to do with them; they make a room read as lived in.
  // ceiling: hangs from the ceiling (h measured down from it); mount: fixed this high on a wall (cm)
  pendant:      { w: 42, d: 42, h: 70, ceiling: true, light: true, decor: true, name: 'a pendant lamp' },
  'ceiling-lamp': { w: 45, d: 45, h: 22, ceiling: true, light: true, decor: true, name: 'a ceiling light' },
  fluoro:       { w: 122, d: 32, h: 8, ceiling: true, light: true, decor: true, name: 'a strip light' },
  radiator:     { w: 90, d: 14, h: 62, wall: true, mount: 12, decor: true, name: 'a radiator' },
  frame:        { w: 52, d: 3, h: 40, wall: true, mount: 135, decor: true, name: 'a framed photograph' },
  clock:        { w: 34, d: 4, h: 34, wall: true, mount: 205, decor: true, name: 'a wall clock' },
  'coat-rack':  { w: 45, d: 45, h: 178, decor: true, name: 'a coat rack' },
  cups:         { w: 34, d: 22, h: 11, on: 'table', decor: true, name: 'cups' },
  napkins:      { w: 12, d: 9, h: 11, on: 'table', decor: true, name: 'a napkin holder' },
  boxes:        { w: 62, d: 46, h: 48, decor: true, name: 'boxes' },
  'frame-l':    { w: 92, d: 3, h: 66, wall: true, mount: 128, decor: true, name: 'a framed print' },
  mirror:       { w: 120, d: 4, h: 80, wall: true, mount: 118, decor: true, name: 'a mirror' },
  sconce:       { w: 18, d: 16, h: 30, wall: true, mount: 196, light: true, decor: true, name: 'a wall light' },
  'notice-board': { w: 90, d: 3, h: 62, wall: true, mount: 118, decor: true, name: 'a notice board' },
  specials:     { w: 60, d: 3, h: 80, wall: true, mount: 108, decor: true, name: 'the specials board' },
  'sign-board': { w: 240, d: 4, h: 50, wall: true, mount: 280, decor: true, name: 'a painted sign' },
  poster:       { w: 60, d: 2, h: 86, wall: true, mount: 118, decor: true, name: 'a poster' },
  'wall-shelf': { w: 160, d: 26, h: 42, wall: true, mount: 150, decor: true, name: 'a shelf' },
  condiments:   { w: 90, d: 45, h: 100, wall: true, decor: true, name: 'the milk and sugar station' },
  'counter-things': { w: 90, d: 30, h: 30, on: 'counter', decor: true, name: 'cups and a tip jar' },
  'desk-things': { w: 120, d: 60, h: 12, on: 'desk', decor: true, name: 'papers and a phone' },
  'kitchen-things': { w: 150, d: 50, h: 30, on: 'kitchen-counter', decor: true, name: 'a kettle and a toaster' },
  'table-lamp': { w: 30, d: 30, h: 48, on: 'nightstand', light: true, decor: true, name: 'a bedside lamp' },
  // ---- workshops and storage
  workbench:    { w: 200, d: 75, h: 90, wall: true, name: 'a workbench', spots: [{ k: 'work', x: 0, z: 75, r: 2 }] },
  crates:       { w: 120, d: 80, h: 90, name: 'crates' },
};

/** Footprint of a fixture (axis-aligned in building coordinates, cm): rot is quarter turns. */
export function footprint(f) {
  const k = KINDS[f.kind], w = f.w ?? k.w, d = f.d ?? k.d;
  const [hw, hd] = (f.rot & 1) ? [d / 2, w / 2] : [w / 2, d / 2];
  return { x0: f.x - hw, x1: f.x + hw, z0: f.z - hd, z1: f.z + hd };
}

/** A local offset (lx, lz) on a fixture turned by `rot` quarter turns, in building coordinates. */
export function turn(lx, lz, rot) {
  switch (rot & 3) {
    case 0: return [lx, lz];
    case 1: return [lz, -lx];
    case 2: return [-lx, -lz];
    default: return [-lz, lx];
  }
}

/** The spots of a fixture in building coordinates: [{ id, k, x, z, r }]. */
export function spotsOf(f) {
  const k = KINDS[f.kind];
  const w = f.w ?? k.w, scale = k.spots && f.w && f.w !== k.w && f.kind === 'counter' ? f.w / k.w : 1;
  return (k.spots ?? []).map((s, i) => { const [dx, dz] = turn(Math.trunc(s.x * scale), s.z, f.rot); void w; return { id: f.id + '#' + i, k: s.k, x: f.x + dx, z: f.z + dz, r: (s.r + f.rot) & 3, fixture: f.id }; });
}
