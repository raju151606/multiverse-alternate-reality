// BUILDINGS builder owns this file: every lot's building plus the context frontage across the streets.
// RULEBOOK §3 sizes, §4 map, §6 style, §7a layers 1, 2, 5, 6, 11 and 14, §10 conventions.
//
// How it works
//  * Pass 1 gives every lot a spec from its seed: archetype variant, storeys, heights, materials, paint.
//  * Pass 2 measures each side of each lot from the layout: street-facing, open (parking or gap), or against a
//    neighbour (and how tall that neighbour is), so exposed side walls get a real treatment and hidden ones stay cheap.
//  * Pass 3 emits geometry in facade frames (a = metres along the facade, left to right seen from outside;
//    y = up; d = metres out of the wall plane) straight into buckets keyed by material and chunk
//    (4 block quadrants + 4 context sides, §10). Every vertex carries metre UVs (U along the facade, V up)
//    and a vertex colour = paint tint × baked AO (window reveals, soffits, under cornices, wall-base grime,
//    roof edges against parapets).
//  * Each bucket becomes one merged mesh per material per chunk. Repeated details (windows, fire escapes, rooftop
//    units) are merged rather than instanced: merging keeps per-chunk frustum culling and costs no extra draw call
//    per detail type, and the triangle count is the same.
//
// Derived materials (RULEBOOK §2 ruling): no new textures. All are TSL clones of tex.mat entries:
//  * <name>VC   vertex-colour versions of tex.mat.brickRed / trim / stucco / … (paint tint × baked AO)
//  * window     tex.mat.windowLit (interior mapping) with emissive × (lit attribute ≤ windowLevel): windows switch on
//               in stages. group.userData.windowLevel is the uniform (0..1); update() drives it from the clock unless
//               finishing sets group.userData.autoWindows = false and drives it itself.
//  * windowFlat context LOD: the windowLit atlas sampled flat (no interior mapping), same lit staging
//  * ghost      the sign atlas at reduced opacity: old painted wall signs faded into the brick
import * as TSL from 'three/tsl';
import { namedLots } from '../sim/landmarks.mjs';
import { victorianGarage } from '../sim/sites.mjs';

const { attribute, uniform, float, vec3, texture, uv, smoothstep, mix, dot, materialEmissive, mx_noise_float, positionWorld, normalView, positionViewDirection, normalWorld, cameraPosition, vec2, fract, select, min, floor, step, sin, max } = TSL;

// ---------- detail sizes (RULEBOOK §3 / §6), not map data ----------
const VIC_STOREY = 3.3, VIC_BASE = 1.2, VIC_GARAGE_BASE = 2.6;
const LOFT_G = 4.2, LOFT_U = 3.8;
const COM_G = 4.4, COM_U = 3.4;
const SHOP_ROOM = [4, 3.6, 3.2]; // storefront room tile (m): glass from the bulkhead to the transom top fits one cell
const MAX_PROJ = 0.9;            // §10: bays, stoops, awnings, fire escapes project ≤ 0.9 m
const PAL = {                    // §6 palette
  oxblood: '#7a3b2e', red: '#8e4a36', cream: '#d8cbb0',
  sage: '#8f9e83', blue: '#7d8fa3', butter: '#d9c48a', rose: '#b98179', trim: '#ece6d8',
};
// targets the texture library tints each set to (textures.mjs); vertex colours are relative to these
const BASE = { steel: '#2b2d30', woodSiding: '#ebe8e2', trim: '#ece6d8', trimS: '#ece6d8', stucco: '#c9bda4', brickPainted: '#d8cbb0', corrugated: '#8c8e8a', metalPaint: '#5a6a5e', concrete: '#9a958b', metalDark: '#2b2d30',
  brickRed: '#8e4a36', brickOxblood: '#7a3b2e', roofTar: '#3b3a38', roofGravel: '#8f8a80' };
const WALLISH = new Set(['brickRed', 'brickOxblood', 'brickPainted', 'woodSiding', 'stucco', 'concrete', 'corrugated']);

export async function build(ctx) {
  const T0 = performance.now();
  const { THREE, layout: L, tex } = ctx;
  const Q = ctx.quality === 'low' ? 0 : ctx.quality === 'medium' ? 1 : 2;
  const OFF = ctx.off instanceof Set ? ctx.off : new Set();
  const DETAIL = !OFF.has('buildings-detail');
  const DECALS = !OFF.has('decals') && Q > 0;
  const group = new THREE.Group();
  group.name = 'buildings';
  const AW = tex.atlas.windowLit, AD = tex.atlas.wallDecals;

  // =====================================================================================
  // Materials
  // =====================================================================================
  const windowLevel = uniform(0.3);
  // daylight glow: a lamp-lit room reads as a glow at night but only as a faint warmth behind the reflection by day
  const glowK = uniform(1);
  // glass: what is behind the pane fades out toward grazing angles, where the reflection takes over (Schlick-like)
  const behind = float(1).sub(float(1).sub(dot(normalView, positionViewDirection).abs().clamp(0, 1)).pow(3).mul(0.88));
  const litOn = smoothstep(attribute('lit', 'float').sub(0.03), attribute('lit', 'float'), windowLevel);
  // shops: lit = 3 + closing rank (0..1; 1.5 = open all night). shopLevel climbs 0→1 through the evening and shops
  // whose rank it passes close; it falls back to 0 through the morning. Open shops glow warm after dark, closed
  // ones keep a night light; by day the interior shows by daylight only.
  const shopLevel = uniform(0);
  const litA = attribute('lit', 'float'), isShop = litA.greaterThan(2.5);
  const shopOn = smoothstep(shopLevel, shopLevel.add(0.03), select(isShop, litA.sub(3), float(0.5)));
  const nightK = glowK.sub(0.3).div(0.7).clamp(0, 1);
  const shopK = shopOn.mul(mix(float(0.06), float(1), nightK)).add(shopOn.oneMinus().mul(nightK).mul(0.12));
  const stageK = select(isShop, shopK, litOn.mul(glowK));   // emissive scale for atlas panes (windows or flat shop glass)
  /** first texture found in a node graph (to reuse a library image without a new texture) */
  function findTexture(node, seen = new Set(), depth = 0) {
    if (!node || typeof node !== 'object' || seen.has(node) || depth > 40) return null;
    seen.add(node);
    if (node.isTextureNode && node.value?.isTexture) return node.value;
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (v && typeof v === 'object' && (v.isNode || Array.isArray(v))) { const t = Array.isArray(v) ? v.map(x => findTexture(x, seen, depth + 1)).find(Boolean) : findTexture(v, seen, depth + 1); if (t) return t; }
    }
    return null;
  }
  const vcMat = (name) => { const m = tex.mat[name].clone(); m.vertexColors = true; m.name = name + 'VC'; return m; };
  const winMat = (() => {
    const src = tex.mat.windowLit, m = src.clone();
    m.name = 'windowLitStaged'; m.vertexColors = true;
    if (src.emissiveNode) m.emissiveNode = src.emissiveNode.mul(stageK).mul(behind);
    if (src.colorNode) m.colorNode = src.colorNode.mul(0.85).mul(behind);   // darker room by day so the sky reflection reads
    m.envMapIntensity = 1.25;
    return m;
  })();
  const winFlat = (() => {
    const src = tex.mat.windowLit, m = src.clone();
    m.name = 'windowFlat'; m.vertexColors = true;
    const atlasTex = tex.tex?.windowLit;
    if (atlasTex) {
      const c = texture(atlasTex, uv()).rgb;
      m.colorNode = c.mul(0.36).mul(behind);
      m.emissiveNode = c.mul(materialEmissive).mul(stageK).mul(behind);
      m.envMapIntensity = 1.25;
    }
    return m;
  })();
  // sign atlas: business names via names.mjs keys (makeSignAtlas resolves key → nameOf), generic trade words otherwise
  const SIGN_DEFS = [
    ['cafe', { key: 'cafe', style: { kind: 'painted', bg: '#2f4a35', fg: '#efe4c4' } }],
    ['cafeAwn', { key: 'cafe', aspect: 7, style: { kind: 'awning', bg: '#2f4a35', fg: '#f2e8d0' } }],
    ['cafe2', { key: 'cafe2', style: { kind: 'painted', bg: '#6e2620', fg: '#f2e8d0' } }],
    ['cafe2Awn', { key: 'cafe2', aspect: 7, style: { kind: 'awning', bg: '#6e2620', fg: '#f2e8d0' } }],
    ['deli', { key: 'deli', style: { kind: 'painted', bg: '#e9dfc4', fg: '#9a2a1e' } }],
    ['print', { key: 'printshop', style: { kind: 'painted', bg: '#2b4a7a', fg: '#f4f0e4' } }],
    ['auto', { key: 'autobody', style: { kind: 'painted', bg: '#d9c48a', fg: '#2a2622' } }],
    ['stA', { key: 'startupA', sub: 'NOW HIRING', style: { kind: 'vinyl', bg: '#f2f2ee', fg: '#1d5fa8' } }],
    ['stB', { key: 'startupB', sub: 'WE\'RE GROWING', style: { kind: 'vinyl', bg: '#2a2a30', fg: '#f0a030' } }],
    ['stC', { key: 'startupC', style: { kind: 'vinyl', bg: '#e8e6dc', fg: '#3a7a3a' } }],
    ['open', { text: 'OPEN', aspect: 2, style: { kind: 'neon', bg: '#121212', fg: '#ff4a3a' } }],
    ['liquor', { text: 'LIQUOR', aspect: 2.6, style: { kind: 'neon', bg: '#121212', fg: '#4ad8ff' } }],
    ['espresso', { text: 'Espresso', aspect: 3, style: { kind: 'neon', bg: '#121212', fg: '#ffb04a' } }],
    ['lease', { text: 'FOR LEASE', sub: 'LOFT SPACE  415-555-0142', style: { kind: 'painted', bg: '#f0ece0', fg: '#b02a1e' } }],
    ['lunch', { text: 'LUNCH · SANDWICHES', style: { kind: 'painted', bg: '#e8dcc0', fg: '#3a2a1e' } }],
    ['market', { text: 'MARKET', sub: 'BEER · WINE · LOTTO', style: { kind: 'painted', bg: '#f2ead2', fg: '#1e4a2a' } }],
    ['copies', { text: 'COPIES · FAX', sub: 'PAGERS · NOTARY', style: { kind: 'painted', bg: '#1e3a6a', fg: '#f2e8d0' } }],
    ['shoe', { text: 'SHOE REPAIR', style: { kind: 'painted', bg: '#3a2a22', fg: '#e8d8a8' } }],
    ['clean', { text: 'DRY CLEANERS', style: { kind: 'painted', bg: '#e8eef0', fg: '#1d4a8a' } }],
    ['hardware', { text: 'HARDWARE', style: { kind: 'painted', bg: '#9a2a1e', fg: '#f2e8d0' } }],
    ['frames', { text: 'FRAMING · ART SUPPLY', style: { kind: 'painted', bg: '#2a2622', fg: '#d9c48a' } }],
    ['tailor', { text: 'TAILOR · ALTERATIONS', style: { kind: 'painted', bg: '#e9dfc4', fg: '#2a2622' } }],
    ['machine', { text: 'MACHINE SHOP', style: { kind: 'painted', bg: '#e8e2d0', fg: '#1e2a3a' } }],
    ['smog', { text: 'SMOG CHECK', sub: 'BRAKES · TIRES · TUNE-UP', style: { kind: 'painted', bg: '#f0e8c8', fg: '#a01e1a' } }],
    ['storage', { text: 'WAREHOUSE', sub: 'SHIPPING & RECEIVING', style: { kind: 'painted', bg: '#3a4a3a', fg: '#efe8d4' } }],
    ['driveway', { text: 'DRIVEWAY', sub: 'DO NOT BLOCK', aspect: 2.2, style: { kind: 'painted', bg: '#f4f0e4', fg: '#b01e1a' } }],
    ['ghost1', { text: 'FIREPROOF STORAGE', sub: 'MOVING · PACKING · SHIPPING', style: { kind: 'painted', bg: '#2a2420', fg: '#efe4c8' } }],
    ['ghost2', { text: 'COFFEE · TEA · SPICES', sub: 'WHOLESALE', style: { kind: 'painted', bg: '#3a2a20', fg: '#f0e0b8' } }],
    ['ghost3', { text: 'PAPER BOX CO.', sub: 'FOLDING BOXES · CARTONS', style: { kind: 'painted', bg: '#1e2a22', fg: '#e8dcc0' } }],
    ['ghost4', { text: 'PRINTING & BINDING', style: { kind: 'painted', bg: '#5a2a1e', fg: '#f2e4c4' } }],
    ['ghost5', { text: 'HOTEL', sub: 'ROOMS BY DAY OR WEEK', style: { kind: 'painted', bg: '#20262a', fg: '#efe8d0' } }],
    ['ghost6', { text: 'FURNITURE', sub: 'MANUFACTURERS', style: { kind: 'painted', bg: '#2a2a2a', fg: '#e8c878' } }],
  ];
  const signAtlas = tex.makeSignAtlas(SIGN_DEFS.map(d => d[1]), { width: 2048, cellH: 128, seed: 'buildings' });
  const SC = Object.fromEntries(SIGN_DEFS.map((d, i) => [d[0], signAtlas.cells[i]]));
  const signMat = signAtlas.material; signMat.name = 'buildingSigns';
  const ghostMat = signMat.clone();
  ghostMat.name = 'ghostSigns'; ghostMat.transparent = true; ghostMat.opacity = 0.42; ghostMat.depthWrite = false;
  ghostMat.polygonOffset = true; ghostMat.polygonOffsetFactor = -1; ghostMat.polygonOffsetUnits = -2;
  ghostMat.emissive = new THREE.Color(0); ghostMat.emissiveMap = null; ghostMat.roughness = 0.95;
  { // weathering: paint flaked off in patches and washed toward the wall colour (TSL noise, no texture)
    const n1 = mx_noise_float(positionWorld.mul(vec3(1.3, 2.1, 1.3))).mul(0.5).add(0.5);
    const n2 = mx_noise_float(positionWorld.mul(vec3(7, 11, 7))).mul(0.5).add(0.5);
    ghostMat.opacityNode = smoothstep(0.28, 0.72, n1.mul(0.65).add(n2.mul(0.35))).mul(0.62);
    const c = texture(signAtlas.texture, uv()).rgb;
    ghostMat.colorNode = mix(c, vec3(dot(c, vec3(0.3, 0.59, 0.11))), 0.45).mul(0.92);
  }
  const signFlat = signMat; // signs sit 1–4 cm proud of the wall

  // Material folding (draw calls, RULEBOOK §2 shares): the context frontage on every tier, and everything on low, folds
  // near-identical materials into one; the vertex colour is rescaled so the folded surface keeps its tint.
  const FOLD_CTX = { stucco: 'brickPainted', concrete: 'trim', trimS: 'trim', metalPaint: 'trim', storefront: 'windowFlat', window: 'windowFlat', roofGravel: 'roofTar', brickOxblood: 'brickRed' };
  // roofGravel and roofTar share one texture (only the tint differs); skylight and sawtooth glass take the window shader
  const FOLD_HIGH = Q === 2 ? { roofGravel: 'roofTar', windowFlat: 'window' } : { trimS: 'trim', roofGravel: 'roofTar', windowFlat: 'window' };
  // window steel (frames, mullions, glazing bars) is painted smooth: the rusty metalDark texture read as noise on glass
  const foldOf = (mk, ch) => { if (mk === 'steel') mk = 'trimS'; if (mk === 'storefront' && ch[0] !== 'c') return mk; return (Q === 0 || ch[0] === 'c' ? FOLD_CTX[mk] : FOLD_HIGH[mk]) || mk; };
  const GLASS_FLAT = Q === 0;  // low: block windows and shop glass use the flat atlas too
  const MATS = {
    brickRed: vcMat('brickRed'), brickOxblood: vcMat('brickOxblood'), brickPainted: vcMat('brickPainted'),
    woodSiding: tex.mat.woodSiding, trim: null, trimS: null, stucco: vcMat('stucco'), concrete: vcMat('concrete'),
    corrugated: vcMat('corrugated'), roofTar: vcMat('roofTar'), roofGravel: vcMat('roofGravel'), metalPaint: vcMat('metalPaint'),
    metalDark: vcMat('metalDark'), window: winMat, windowFlat: winFlat, storefront: (() => {
      // shops keep their lights on in business hours: the interior reads through the glass by day, reflections on top
      const m = vcMat('storefrontGlass');
      m.emissiveIntensity = 1;   // scaled per shop by its hours below
      m.envMapIntensity = 1.3;
      // Shop interior: a box room raycast behind the glass (back wall = the library's shop image with muted goods,
      // side walls, a ceiling with fluorescent strips, a floor), under a grimy pane whose reflection never quite vanishes.
      const shopTex = tex.tex?.storefront || findTexture(tex.mat.storefrontGlass.emissiveNode) || findTexture(tex.mat.storefrontGlass.colorNode);
      if (shopTex && Q === 0) {
        // low: the shop image straight on the pane (sharp shelf rows, no parallax), muted, under the same grime
        const sc = texture(shopTex, fract(uv().div(vec2(SHOP_ROOM[0], SHOP_ROOM[1])))).rgb;
        const room = mix(sc, vec3(dot(sc, vec3(0.3, 0.59, 0.11))), 0.5).mul(0.78);
        const fres = float(1).sub(dot(cameraPosition.sub(positionWorld).normalize(), normalWorld).clamp(0, 1)).pow(4);
        const hours = shopOn.mul(mix(float(0.02), float(0.3), nightK)).add(shopOn.oneMinus().mul(nightK).mul(0.07));
        m.colorNode = room.mul(0.42).mul(float(1).sub(fres.mul(0.7)));
        m.emissiveNode = room.mul(materialEmissive).mul(mix(vec3(1), vec3(1, 0.9, 0.74), shopOn)).mul(hours)
          .add(vec3(0.46, 0.46, 0.44).mul(fres.mul(0.45).add(0.06)).mul(float(1.25).sub(glowK).clamp(0.25, 1)));
      } else if (shopTex) {
        const RW = SHOP_ROOM[0], RH = SHOP_ROOM[1], RD = SHOP_ROOM[2];
        const Vw = cameraPosition.sub(positionWorld).normalize(), N = normalWorld;
        const dx = dot(Vw, vec3(N.z, 0, N.x.negate())).negate(), dy = Vw.y.negate(), dz = dot(Vw, N).max(0.06);   // ray into the room
        const cellP = fract(uv().div(vec2(RW, RH))), px = cellP.x.mul(RW), py = cellP.y.mul(RH);
        const tX = select(dx.greaterThan(0), float(RW).sub(px), px).div(dx.abs().max(0.0001));
        const tY = select(dy.greaterThan(0), float(RH).sub(py), py).div(dy.abs().max(0.0001));
        const tZ = float(RD).div(dz);
        const t = min(min(tX, tY), tZ);
        const hx = px.add(dx.mul(t)).div(RW).clamp(0.002, 0.998), hy = py.add(dy.mul(t)).div(RH).clamp(0.002, 0.998), hz = dz.mul(t).div(RD).clamp(0, 1);
        const raw = texture(shopTex, vec2(hx, hy.mul(1.12).sub(0.04).clamp(0.002, 0.998))).rgb;
        const lum = dot(raw, vec3(0.3, 0.59, 0.11));
        const backC = mix(raw, vec3(lum), 0.5).mul(0.78);                                      // muted goods
        const strip = smoothstep(0.035, 0.0, fract(hx.mul(2)).sub(0.5).abs()).mul(0.9);       // two fluorescent tubes
        const ceilC = vec3(0.34, 0.33, 0.31).mul(mix(float(0.5), float(1), hz.oneMinus())).add(vec3(0.9, 0.9, 0.85).mul(strip));
        const floorC = vec3(0.26, 0.23, 0.2).mul(mix(float(0.6), float(1), hz.oneMinus()));
        // side walls carry shelving too (the same image, run along the wall), darker toward the back
        const sRaw = texture(shopTex, vec2(hz.mul(0.8).add(0.1), hy.mul(1.12).sub(0.04).clamp(0.002, 0.998))).rgb;
        const sideC = mix(sRaw, vec3(dot(sRaw, vec3(0.3, 0.59, 0.11))), 0.55).mul(mix(float(0.62), float(0.3), hz));
        const hitZ = tZ.lessThanEqual(min(tX, tY)), hitY = tY.lessThan(tX);
        const room = select(hitZ, backC, select(hitY, select(dy.greaterThan(0), ceilC, floorC), sideC));
        // grime: a soft haze and streaks on the pane, and a reflection floor that stays faintly visible head-on
        const grime = mx_noise_float(positionWorld.mul(vec3(2.2, 0.9, 2.2))).mul(0.5).add(0.5).mul(mx_noise_float(positionWorld.mul(vec3(9, 3, 9))).mul(0.25).add(0.75));
        const fres = float(1).sub(dz.clamp(0, 1)).pow(4);
        const refl = vec3(0.46, 0.46, 0.44).mul(fres.mul(0.45).add(0.06)).mul(float(1.25).sub(glowK).clamp(0.25, 1));   // street and facades opposite
        const seen = float(1).sub(fres.mul(0.7));
        m.colorNode = room.mul(0.42).mul(seen).add(vec3(0.42, 0.4, 0.36).mul(grime.mul(0.12)));
        const hours = shopOn.mul(mix(float(0.02), float(0.3), nightK)).add(shopOn.oneMinus().mul(nightK).mul(0.07));
        const warm = mix(vec3(1), vec3(1, 0.9, 0.74), shopOn);
        m.emissiveNode = room.mul(materialEmissive).mul(warm).mul(hours).mul(seen).mul(float(1).sub(grime.mul(0.18))).add(refl);
      } else {
        if (m.colorNode) m.colorNode = m.colorNode.mul(0.7).mul(behind);
        if (m.emissiveNode) m.emissiveNode = m.emissiveNode.mul(behind);
      }
      return m;
    })(),
    awning: tex.mat.awningVC, signs: signFlat, ghost: ghostMat, decals: tex.mat.wallDecals,
  };
  MATS.trim = MATS.trimS = vcMat('trim'); // trimS = small trim (sashes, casings, shopfront joinery): same material, never casts
  // Live interiors (phase2 interiors): when a building's inside is drawn for real, its painted window rooms and its
  // street door leaf step aside. Up to LIVE_N buildings at once: glass inside a live lot's box is discarded, and so is
  // anything in its door-leaf box (wood, metal or glass). Boxes far away (default) never match.
  const LIVE_N = 3;
  const liveLot = [], liveDoor = [];
  for (let i = 0; i < LIVE_N; i++) { liveLot.push([uniform(new THREE.Vector3(1e5, 1e5, 1e5)), uniform(new THREE.Vector3(1e5, 1e5, 1e5))]); liveDoor.push([uniform(new THREE.Vector3(1e5, 1e5, 1e5)), uniform(new THREE.Vector3(1e5, 1e5, 1e5))]); }
  const P_ = positionWorld;
  const inBox = ([lo, hi]) => P_.x.greaterThanEqual(lo.x).and(P_.x.lessThanEqual(hi.x)).and(P_.y.greaterThanEqual(lo.y)).and(P_.y.lessThanEqual(hi.y)).and(P_.z.greaterThanEqual(lo.z)).and(P_.z.lessThanEqual(hi.z));
  const outside = boxes => boxes.map(inBox).reduce((a, b) => a.or(b)).not();
  const glassMask = outside([...liveLot, ...liveDoor]), leafMask = outside(liveDoor);
  for (const mk of ['window', 'windowFlat', 'storefront']) MATS[mk].maskNode = glassMask;
  for (const mk of ['trim', 'metalDark', 'metalPaint']) MATS[mk].maskNode = leafMask;
  const OWNED = new Set([...Object.values(MATS), signMat].filter(m => m && m !== tex.mat.woodSiding && m !== tex.mat.awningVC && m !== tex.mat.wallDecals));
  // shadow casters (§2: only things whose shadow reads): wall shells everywhere, cornices and bays (trim) in the block on high
  const CAST = new Set(['brickRed', 'brickOxblood', 'brickPainted', 'woodSiding', 'stucco', 'corrugated']); // roofs need not cast: the wall tops already form the outline

  // =====================================================================================
  // Colour helpers (vertex colour = tint relative to the library's base colour × AO)
  // =====================================================================================
  const linC = hex => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
  const rel = (mat, hex) => { const a = linC(hex), b = linC(BASE[mat]); return [a[0] / b[0], a[1] / b[1], a[2] / b[2]]; };
  const mulC = (c, k) => [c[0] * k, c[1] * k, c[2] * k];
  const mixC = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
  const ONE = [1, 1, 1];

  // =====================================================================================
  // Buckets
  // =====================================================================================
  // ---- protrusion tracking: AABBs of whatever a lot draws past its property line (camera colliders) ----
  let curLot = null, curPart = null;
  const PROT = new Map();
  function protrude(x, y, z) {
    const l = curLot, dx = x < l.x0 ? l.x0 - x : x > l.x1 ? x - l.x1 : 0, dz = z < l.z0 ? l.z0 - z : z > l.z1 ? z - l.z1 : 0;
    const stoop = curPart === 'stoop';
    if (dx <= (stoop ? 0.02 : 0.3) && dz <= (stoop ? 0.02 : 0.3)) return;
    const side = dx > dz ? (x < l.x0 ? '-x' : '+x') : (z < l.z0 ? '-z' : '+z');
    const key = l.id + '|' + side + '|' + (curPart || 'b' + Math.floor((y - L.H.lot) / 4));
    let b = PROT.get(key);
    if (!b) PROT.set(key, b = { lot: l, side, part: curPart || 'part', x0: x, x1: x, y0: y, y1: y, z0: z, z1: z });
    if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (y < b.y0) b.y0 = y; if (y > b.y1) b.y1 = y; if (z < b.z0) b.z0 = z; if (z > b.z1) b.z1 = z;
  }
  class Bk {
    constructor(mk, chunk, lit) { this.mk = mk; this.chunk = chunk; this.P = []; this.N = []; this.U = []; this.C = []; this.I = []; this.L = lit ? [] : null; this.wall = WALLISH.has(mk); }
    v(x, y, z, nx, ny, nz, u, w, r, g, b, lit) {
      const i = this.P.length / 3;
      this.P.push(x, y, z); this.N.push(nx, ny, nz); this.U.push(u, w); this.C.push(r, g, b);
      if (curLot) protrude(x, y, z);
      if (this.L) this.L.push(lit);
      return i;
    }
    ok(a, b, c) { // does a→b→c wind counter-clockwise around the stored normal of a?
      const P = this.P, N = this.N;
      const ux = P[3 * b] - P[3 * a], uy = P[3 * b + 1] - P[3 * a + 1], uz = P[3 * b + 2] - P[3 * a + 2];
      const vx = P[3 * c] - P[3 * a], vy = P[3 * c + 1] - P[3 * a + 1], vz = P[3 * c + 2] - P[3 * a + 2];
      return (uy * vz - uz * vy) * N[3 * a] + (uz * vx - ux * vz) * N[3 * a + 1] + (ux * vy - uy * vx) * N[3 * a + 2] >= 0;
    }
    q(a, b, c, d) { if (this.ok(a, b, c)) this.I.push(a, b, c, a, c, d); else this.I.push(a, c, b, a, d, c); }
    t(a, b, c) { if (this.ok(a, b, c)) this.I.push(a, b, c); else this.I.push(a, c, b); }
  }
  /** a source material's view onto a (possibly folded) bucket: rescales vertex colour to the target's base */
  class BkView {
    constructor(bk, k, wall, uvK = 1) { this.bk = bk; this.k = k; this.wall = wall; this.uvK = uvK; }
    v(x, y, z, nx, ny, nz, u, w, r, g, b, lit) { const k = this.k, s = this.uvK; return this.bk.v(x, y, z, nx, ny, nz, u * s, w * s, r * k[0], g * k[1], b * k[2], lit); }
    q(a, b, c, d) { this.bk.q(a, b, c, d); }
    t(a, b, c) { this.bk.t(a, b, c); }
  }
  const buckets = new Map(), views = new Map();
  // tiny meshes (a few hundred triangles in all) are one draw for the whole area: per-chunk culling would save nothing
  const GLOBAL_MK = new Set(['signs', 'ghost', 'awning']);
  let chunk = 'qEN';
  function B(mk) {
    const vkey = mk + '|' + chunk;
    let view = views.get(vkey);
    if (view) return view;
    const tk = foldOf(mk, chunk), ch = GLOBAL_MK.has(tk) ? 'all' : chunk, key = tk + '|' + ch;
    let b = buckets.get(key);
    if (!b) { b = new Bk(tk, ch, tk === 'window' || tk === 'windowFlat' || tk === 'storefront'); buckets.set(key, b); }
    const k = tk !== mk && BASE[mk] && BASE[tk] ? (() => { const a = linC(BASE[mk]), c = linC(BASE[tk]); return [a[0] / c[0], a[1] / c[1], a[2] / c[2]]; })() : ONE;
    // small joinery and window steel: stretch the plank texture so a mullion reads as one painted board, not clapboard
    view = new BkView(b, k, WALLISH.has(mk), mk === 'trimS' || mk === 'steel' ? 0.08 : 1);
    views.set(vkey, view);
    return view;
  }

  // facade frame: origin at the left end (seen from outside), t along the facade, n out of the wall
  class Fr {
    constructor(ox, oz, tx, tz) { this.ox = ox; this.oz = oz; this.tx = tx; this.tz = tz; this.nx = -tz; this.nz = tx; this.u0 = ox * tx + oz * tz; this.n0 = ox * this.nx + oz * this.nz; }
    X(a, d) { return this.ox + this.tx * a + this.nx * d; }
    Z(a, d) { return this.oz + this.tz * a + this.nz * d; }
    /** sub-frame at local (a, d), turned by ang (radians, toward +n) */
    rot(a, d, ang) { const c = Math.cos(ang), s = Math.sin(ang); return new Fr(this.X(a, d), this.Z(a, d), this.tx * c + this.nx * s, this.tz * c + this.nz * s); }
  }

  // current building context for wall-base grime and under-cornice darkening (layer 5)
  const cur = { y0: 0, top: 0 };
  function grime(y) {
    const t = (y - cur.y0) / 1.4;
    let k = t >= 1 ? 1 : t <= 0 ? 0.6 : 0.6 + 0.4 * t * t * (3 - 2 * t);
    if (cur.top && y < cur.top + 0.001) { const s = (y - (cur.top - 1.3)) / 1.3; if (s > 0) k *= 1 - 0.24 * s * s * (3 - 2 * s); }
    return k;
  }
  function V(bk, f, a, y, d, na, ny, nd, u, w, c, ao, lit = 0) {
    const k = bk.wall ? ao * grime(y) : ao;
    return bk.v(f.ox + f.tx * a + f.nx * d, y, f.oz + f.tz * a + f.nz * d, f.tx * na + f.nx * nd, ny, f.tz * na + f.nz * nd, u, w, c[0] * k, c[1] * k, c[2] * k, lit);
  }
  /** quad from 4 local points [a, y, d], local normal [na, ny, nd]; uvf(p) → [u, v]; ao number or 4-array */
  function q4(bk, f, pts, n, uvf, c, ao = 1, lit = 0) {
    // drop zero-area quads (an edge under 1 mm on both sides of the quad)
    const e = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    if ((e(pts[0], pts[1]) < 0.001 && e(pts[2], pts[3]) < 0.001) || (e(pts[1], pts[2]) < 0.001 && e(pts[3], pts[0]) < 0.001)) return;
    const i = [];
    for (let k = 0; k < 4; k++) {
      const p = pts[k], t = uvf(p);
      i.push(V(bk, f, p[0], p[1], p[2], n[0], n[1], n[2], t[0], t[1], c, typeof ao === 'number' ? ao : ao[k], lit));
    }
    bk.q(i[0], i[1], i[2], i[3]);
  }
  const uvF = f => p => [f.u0 + p[0], p[1]];           // facade-parallel faces: U along facade, V up
  const uvS = f => p => [f.n0 + p[2], p[1]];           // faces facing ±a
  const uvH = f => p => [f.u0 + p[0], f.n0 + p[2]];    // horizontal faces
  /** facade-parallel rectangle at depth d (back = faces −n) */
  function rect(bk, f, a0, a1, y0, y1, d, c, ao = 1, back = false, swap = false) {
    const uvf = swap ? (p => [p[1], f.u0 + p[0]]) : uvF(f);
    q4(bk, f, [[a0, y0, d], [a1, y0, d], [a1, y1, d], [a0, y1, d]], [0, 0, back ? -1 : 1], uvf, c, ao);
  }
  // box faces: 1 +d (front), 2 −d, 4 −a, 8 +a, 16 top, 32 bottom
  const FF = 1, FB = 2, FL = 4, FR = 8, FT = 16, FD = 32, ALL = 63;
  function box(bk, f, a0, a1, y0, y1, d0, d1, c, faces = ALL, ao = 1) {
    if (a1 - a0 < 0.001 || y1 - y0 < 0.001 || d1 - d0 < 0.001) return;
    if (faces & FF) q4(bk, f, [[a0, y0, d1], [a1, y0, d1], [a1, y1, d1], [a0, y1, d1]], [0, 0, 1], uvF(f), c, ao);
    if (faces & FB) q4(bk, f, [[a0, y0, d0], [a1, y0, d0], [a1, y1, d0], [a0, y1, d0]], [0, 0, -1], uvF(f), c, ao * 0.85);
    if (faces & FL) q4(bk, f, [[a0, y0, d0], [a0, y0, d1], [a0, y1, d1], [a0, y1, d0]], [-1, 0, 0], uvS(f), c, ao * 0.88);
    if (faces & FR) q4(bk, f, [[a1, y0, d0], [a1, y0, d1], [a1, y1, d1], [a1, y1, d0]], [1, 0, 0], uvS(f), c, ao * 0.88);
    if (faces & FT) q4(bk, f, [[a0, y1, d0], [a1, y1, d0], [a1, y1, d1], [a0, y1, d1]], [0, 1, 0], uvH(f), c, ao);
    if (faces & FD) q4(bk, f, [[a0, y0, d0], [a1, y0, d0], [a1, y0, d1], [a0, y0, d1]], [0, -1, 0], uvH(f), c, ao * 0.6);
  }
  /** horizontal quad in local coords (normal up or down) */
  function hquad(bk, f, pts, y, c, ao = 1, down = false) {
    q4(bk, f, pts.map(p => [p[0], y, p[1]]), [0, down ? -1 : 1, 0], uvH(f), c, ao);
  }
  /** beam between two world points with a w × h section (rails, stringers, braces, antenna rods) */
  const _up = [0, 1, 0];
  function beam(bk, p0, p1, w, h, c, ao = 1, ends = false) {
    let dx = p1[0] - p0[0], dy = p1[1] - p0[1], dz = p1[2] - p0[2];
    const len = Math.hypot(dx, dy, dz); if (len < 1e-4) return;
    dx /= len; dy /= len; dz /= len;
    let sx = dy * _up[2] - dz * _up[1], sy = dz * _up[0] - dx * _up[2], sz = dx * _up[1] - dy * _up[0];
    let sl = Math.hypot(sx, sy, sz);
    if (sl < 1e-3) { sx = 1; sy = 0; sz = 0; sl = 1; }
    sx /= sl; sy /= sl; sz /= sl;
    const ux = sy * dz - sz * dy, uy = sz * dx - sx * dz, uz = sx * dy - sy * dx;
    const hw = w / 2, hh = h / 2;
    const corner = (p, s, u) => [p[0] + sx * hw * s + ux * hh * u, p[1] + sy * hw * s + uy * hh * u, p[2] + sz * hw * s + uz * hh * u];
    const faces = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (const [s, u] of faces) {
      const nx = sx * s + ux * u, ny = sy * s + uy * u, nz = sz * s + uz * u;
      const a = s !== 0 ? [s, -1] : [-1, u], b = s !== 0 ? [s, 1] : [1, u];
      const c0 = corner(p0, a[0], a[1]), c1 = corner(p0, b[0], b[1]), c2 = corner(p1, b[0], b[1]), c3 = corner(p1, a[0], a[1]);
      const k = ao * (ny < -0.5 ? 0.65 : 1);
      const i0 = bk.v(...c0, nx, ny, nz, 0, 0, c[0] * k, c[1] * k, c[2] * k, 0), i1 = bk.v(...c1, nx, ny, nz, w, 0, c[0] * k, c[1] * k, c[2] * k, 0);
      const i2 = bk.v(...c2, nx, ny, nz, w, len, c[0] * k, c[1] * k, c[2] * k, 0), i3 = bk.v(...c3, nx, ny, nz, 0, len, c[0] * k, c[1] * k, c[2] * k, 0);
      bk.q(i0, i1, i2, i3);
    }
    if (ends) for (const [p, sgn] of [[p0, -1], [p1, 1]]) {
      const cs = [corner(p, -1, -1), corner(p, 1, -1), corner(p, 1, 1), corner(p, -1, 1)];
      const ids = cs.map(q => bk.v(...q, dx * sgn, dy * sgn, dz * sgn, q[0], q[2], c[0] * ao, c[1] * ao, c[2] * ao, 0));
      bk.q(ids[0], ids[1], ids[2], ids[3]);
    }
  }
  /** vertical cylinder (world), metre UVs */
  function cylY(bk, x, y0, z, r, h, seg, c, top = true, ao = 1) {
    const ring = [];
    for (let i = 0; i <= seg; i++) {
      const t = i / seg * Math.PI * 2, cx = Math.cos(t), cz = Math.sin(t);
      ring.push([bk.v(x + cx * r, y0, z + cz * r, cx, 0, cz, t * r, y0, c[0] * ao * 0.8, c[1] * ao * 0.8, c[2] * ao * 0.8, 0),
        bk.v(x + cx * r, y0 + h, z + cz * r, cx, 0, cz, t * r, y0 + h, c[0] * ao, c[1] * ao, c[2] * ao, 0)]);
    }
    for (let i = 0; i < seg; i++) bk.q(ring[i][0], ring[i + 1][0], ring[i + 1][1], ring[i][1]);
    if (top) {
      const o = bk.v(x, y0 + h, z, 0, 1, 0, x, z, c[0] * ao, c[1] * ao, c[2] * ao, 0);
      const rim = [];
      for (let i = 0; i <= seg; i++) { const t = i / seg * Math.PI * 2; rim.push(bk.v(x + Math.cos(t) * r, y0 + h, z + Math.sin(t) * r, 0, 1, 0, x + Math.cos(t) * r, z + Math.sin(t) * r, c[0] * ao, c[1] * ao, c[2] * ao, 0)); }
      for (let i = 0; i < seg; i++) bk.t(o, rim[i], rim[i + 1]);
    }
  }
  /** segmental arch through (a0, ys), (a1, ys) with the given rise; n segments */
  function arcPts(a0, a1, ys, rise, n) {
    const hw = (a1 - a0) / 2, am = (a0 + a1) / 2;
    const R = (hw * hw + rise * rise) / (2 * rise), cy = ys + rise - R;
    const pL = Math.atan2(ys - cy, -hw), pR = Math.atan2(ys - cy, hw);
    const pts = [];
    for (let i = 0; i <= n; i++) { const p = pL + (pR - pL) * i / n; pts.push([am + R * Math.cos(p), cy + R * Math.sin(p), p]); }
    return { pts, am, cy, R };
  }

  /** wall rectangle minus rectangular holes, split into horizontal bands (extra y breaks carry the AO gradients) */
  // openings of each lot's walls (doors, windows, storefronts), so an interior drawn inside can cut the same holes
  const OPENINGS = new Map();
  function wallHoles(bk, f, a0, a1, y0, y1, holes, c, d = 0, breaks = []) {
    if (y1 <= y0 + 1e-4 || a1 <= a0 + 1e-4) return;
    if (curLot && holes.length && bk.wall) {
      let o = OPENINGS.get(curLot.id); if (!o) OPENINGS.set(curLot.id, o = []);
      o.push({ nx: f.nx, nz: f.nz, n0: f.n0 + d, u0: f.u0, tx: f.tx, tz: f.tz, a0, a1, y0, y1, holes: holes.map(h => ({ a0: h.a0, a1: h.a1, y0: h.y0, y1: h.y1 })) });
    }
    const ys = [y0, y1];
    for (const h of holes) { if (h.y0 > y0 && h.y0 < y1) ys.push(h.y0); if (h.y1 > y0 && h.y1 < y1) ys.push(h.y1); }
    for (const b of breaks) if (b > y0 + 0.05 && b < y1 - 0.05) ys.push(b);
    ys.sort((p, q) => p - q);
    for (let i = 0; i + 1 < ys.length; i++) {
      const ya = ys[i], yb = ys[i + 1];
      if (yb - ya < 1e-3) continue;
      const cut = holes.filter(h => h.y0 <= ya + 1e-4 && h.y1 >= yb - 1e-4 && h.a1 > a0 && h.a0 < a1).sort((p, q) => p.a0 - q.a0);
      let a = a0;
      for (const h of cut) { if (h.a0 > a + 1e-3) rect(bk, f, a, Math.min(h.a0, a1), ya, yb, d, c); a = Math.max(a, h.a1); }
      if (a1 > a + 1e-3) rect(bk, f, a, a1, ya, yb, d, c);
    }
  }
  /** a-intervals of [a0, a1] not cut by any hole at height y */
  function freeAt(a0, a1, holes, y) {
    const cut = holes.filter(h => h.y0 < y && h.y1 > y).sort((p, q) => p.a0 - q.a0);
    const out = []; let a = a0;
    for (const h of cut) { if (h.a0 > a + 0.01) out.push([a, Math.min(h.a0, a1)]); a = Math.max(a, h.a1); }
    if (a1 > a + 0.01) out.push([a, a1]);
    return out;
  }

  // =====================================================================================
  // Windows, doors, storefronts (layer 1 depth, layer 5 reveal AO, layer 6 glass, layer 11 lit staging)
  // =====================================================================================
  const kindsW = AW.kinds;
  function pickCell(r, use) {
    // use: 'office' | 'home' | 'shop' | 'dark' ; returns [cellIndex, litRank]
    const roll = r.next();
    let kind;
    if (use === 'office') kind = roll < 0.42 ? 'crt' : roll < 0.62 ? 'blinds' : roll < 0.74 ? 'warm' : 'dark';
    else if (use === 'home') kind = roll < 0.5 ? 'warm' : roll < 0.72 ? 'blinds' : roll < 0.78 ? 'crt' : 'dark';
    else if (use === 'shop') kind = roll < 0.5 ? 'blinds' : roll < 0.8 ? 'warm' : 'dark';
    else kind = roll < 0.75 ? 'dark' : 'blinds';
    const list = kindsW[kind] && kindsW[kind].length ? kindsW[kind] : kindsW.dark;
    const cell = list[Math.floor(r.next() * list.length)];
    const rank = kind === 'dark' ? 2 : kind === 'crt' ? 0.04 + 0.32 * r.next() : kind === 'blinds' ? 0.18 + 0.6 * r.next() : 0.3 + 0.66 * r.next();
    return [cell, rank];
  }
  function glassQuad(f, a0, a1, y0, y1, d, cell, lit, flat, archP) {
    const gb = B(flat ? 'windowFlat' : 'window');
    // flat-atlas panes (context, low) have no interior depth: by day many read as dark glass reflecting the sky
    let tint = ONE;
    if (flat || GLASS_FLAT) {
      const h = Math.abs(Math.sin(f.X(a0, 0) * 12.9898 + y0 * 78.233 + f.Z(a0, 0) * 37.719) * 43758.5453) % 1;
      if (h < 0.45 && lit < 2.5) { cell = kindsW.dark[Math.floor(h * 997) % kindsW.dark.length]; lit = 2; tint = [0.78, 0.88, 1.08].map(v => v * (1.25 + h)); }
      else tint = [0.82, 0.84, 0.9];
    }
    const cl = AW.cells[cell];
    const top = archP ? Math.max(...archP.pts.map(p => p[1])) : y1;
    const U = a => cl[0] + (cl[2] - cl[0]) * (a - a0) / (a1 - a0), W = y => cl[1] + (cl[3] - cl[1]) * (y - y0) / (top - y0);
    const ao = y => 1 - 0.28 * (y - y0) / (top - y0);
    const vert = (a, y) => V(gb, f, a, y, d, 0, 0, 1, U(a), W(y), tint, ao(y), lit);
    const i0 = vert(a0, y0), i1 = vert(a1, y0), i2 = vert(a1, y1), i3 = vert(a0, y1);
    gb.q(i0, i1, i2, i3);
    if (archP) {
      const o = vert(archP.am, y1);
      const ids = archP.pts.map(p => vert(p[0], p[1]));
      for (let i = 0; i + 1 < ids.length; i++) gb.t(o, ids[i], ids[i + 1]);
    }
  }
  /**
   * Window in a wall opening. o: { f, a0, a1, y0, y1 (top incl. arch), rise, r (reveal), wall, wc, head, sill, frame,
   *   cols, rows, cell, lit, flat, det, trimC, sashC, steelC, casing }
   * Returns the hole rectangle for wallHoles.
   */
  function windowUnit(o) {
    const { f, a0, a1, y0, y1, r } = o;
    const rise = o.rise || 0, ys = y1 - rise, det = o.det ?? 2;
    const wb = B(o.wall), wc = o.wc;
    const ap = rise > 0 ? arcPts(a0, a1, ys, rise, det >= 2 ? 7 : 4) : null;
    // reveals: AO from 0.92 at the face to 0.55 at the glass
    q4(wb, f, [[a0, y0, 0], [a0, y0, -r], [a0, ys, -r], [a0, ys, 0]], [1, 0, 0], uvS(f), wc, [0.92, 0.55, 0.55, 0.92]);
    q4(wb, f, [[a1, y0, 0], [a1, y0, -r], [a1, ys, -r], [a1, ys, 0]], [-1, 0, 0], uvS(f), wc, [0.92, 0.55, 0.55, 0.92]);
    q4(wb, f, [[a0, y0, 0], [a1, y0, 0], [a1, y0, -r], [a0, y0, -r]], [0, 1, 0], uvH(f), wc, [0.95, 0.95, 0.62, 0.62]);
    if (!ap) q4(wb, f, [[a0, y1, 0], [a1, y1, 0], [a1, y1, -r], [a0, y1, -r]], [0, -1, 0], uvH(f), wc, [0.66, 0.66, 0.42, 0.42]);
    else {
      for (let i = 0; i < ap.pts.length - 1; i++) {
        const p = ap.pts[i], q = ap.pts[i + 1];
        const mx = (p[0] + q[0]) / 2 - ap.am, my = (p[1] + q[1]) / 2 - ap.cy, ml = Math.hypot(mx, my);
        q4(wb, f, [[p[0], p[1], 0], [q[0], q[1], 0], [q[0], q[1], -r], [p[0], p[1], -r]], [-mx / ml, -my / ml, 0], uvS(f), wc, [0.66, 0.66, 0.42, 0.42]);
      }
      // spandrels between the arch and the hole's top corners
      const mid = Math.floor(ap.pts.length / 2);
      const cL = V(wb, f, a0, y1, 0, 0, 0, 1, f.u0 + a0, y1, wc, 1), cR = V(wb, f, a1, y1, 0, 0, 0, 1, f.u0 + a1, y1, wc, 1);
      const ids = ap.pts.map(p => V(wb, f, p[0], p[1], 0, 0, 0, 1, f.u0 + p[0], p[1], wc, 1));
      for (let i = 0; i < ap.pts.length - 1; i++) wb.t(i < mid ? cL : cR, ids[i], ids[i + 1]);
      wb.t(cL, ids[mid], cR);
    }
    glassQuad(f, a0, a1, y0, ys, -r, o.cell, o.lit, o.flat, ap);
    // frame
    if (o.frame === 'steel' && det >= 1) {
      const m = B('steel'), sc = o.steelC || ONE, tb = det >= 2 ? 0.045 : 0.06, z0 = -r, z1 = -r + 0.045;
      box(m, f, a0, a0 + tb, y0, ys, z0, z1, sc, FF | FR);
      box(m, f, a1 - tb, a1, y0, ys, z0, z1, sc, FF | FL);
      box(m, f, a0, a1, y0, y0 + tb * 1.4, z0, z1 + 0.01, sc, FF | FT);
      box(m, f, a0, a1, ys - tb, ys, z0, z1, sc, FF | FD);
      const cols = det >= 2 ? o.cols : Math.min(o.cols, 2), rows = det >= 2 ? o.rows : Math.min(o.rows, 2);
      for (let i = 1; i < cols; i++) { const x = a0 + (a1 - a0) * i / cols; box(m, f, x - tb / 2, x + tb / 2, y0, ys, z0, z1, sc, FF | FL | FR); }
      for (let j = 1; j < rows; j++) { const y = y0 + (ys - y0) * j / rows; box(m, f, a0, a1, y - tb / 2, y + tb / 2, z0, z1, sc, FF | FT | FD); }
      if (ap && det >= 2) {
        for (let i = 0; i < ap.pts.length - 1; i++) {
          const p = ap.pts[i], q = ap.pts[i + 1];
          const sh = (pp) => { const dx = pp[0] - ap.am, dy = pp[1] - ap.cy, l = Math.hypot(dx, dy); return [pp[0] - dx / l * 0.02, pp[1] - dy / l * 0.02]; };
          const P = sh(p), Qq = sh(q);
          beam(m, [f.X(P[0], z0 + 0.02), P[1], f.Z(P[0], z0 + 0.02)], [f.X(Qq[0], z0 + 0.02), Qq[1], f.Z(Qq[0], z0 + 0.02)], 0.045, 0.045, sc);
        }
        const am = ap.am; box(m, f, am - tb / 2, am + tb / 2, ys, y1 - 0.03, z0, z1, sc, FF | FL | FR);
      }
    } else if (o.frame === 'sash' && det >= 1) {
      const m = B('trimS'), sc = o.sashC || o.trimC || ONE, tb = 0.065, z0 = -r, z1 = -r + 0.05;
      box(m, f, a0, a0 + tb, y0, ys, z0, z1, sc, FF | FR);
      box(m, f, a1 - tb, a1, y0, ys, z0, z1, sc, FF | FL);
      box(m, f, a0, a1, y0, y0 + tb * 1.3, z0, z1, sc, FF | FT);
      box(m, f, a0, a1, ys - tb, ys, z0, z1, sc, FF | FD);
      const ym = y0 + (ys - y0) * 0.52;
      box(m, f, a0, a1, ym - 0.035, ym + 0.035, z0, z1 + 0.025, sc, FF | FT | FD);
      if (o.cols >= 2 && det >= 2) { const x = (a0 + a1) / 2; box(m, f, x - 0.02, x + 0.02, ym, ys, z0, z1, sc, FF | FL | FR); }
      if (ap) { const x = ap.am; box(m, f, x - 0.025, x + 0.025, ys, y1 - 0.02, z0, z1, sc, FF | FL | FR); box(m, f, a0, a1, ys - 0.03, ys + 0.03, z0, z1, sc, FF | FT | FD); }
    }
    // head
    const hc = o.headC || wc;
    if (o.head === 'arch' && ap) {
      const ring = det >= 2 ? 0.24 : 0.2, n = ap.pts.length;
      let s = 0; const ids = [];
      for (let i = 0; i < n; i++) {
        const p = ap.pts[i], cx = Math.cos(p[2]), cy = Math.sin(p[2]);
        if (i > 0) s += Math.hypot(p[0] - ap.pts[i - 1][0], p[1] - ap.pts[i - 1][1]);
        const ai = p[0], yi = p[1], ao2 = ap.am + (ap.R + ring) * cx, yo = ap.cy + (ap.R + ring) * cy;
        ids.push([V(wb, f, ai, yi, 0.014, 0, 0, 1, s, 0, hc, 0.95), V(wb, f, ao2, yo, 0.014, 0, 0, 1, s, ring, hc, 1)]);
      }
      for (let i = 0; i < n - 1; i++) wb.q(ids[i][0], ids[i + 1][0], ids[i + 1][1], ids[i][1]);
      if (o.keystone) { const kc = o.kc || ONE; box(B('concrete'), f, ap.am - 0.13, ap.am + 0.13, y1 - 0.05, y1 + ring + 0.05, 0, 0.05, kc, FF | FL | FR | FT | FD); }
    } else if (o.head === 'lintel') {
      box(B('concrete'), f, a0 - 0.12, a1 + 0.12, y1, y1 + 0.26, 0, 0.035, o.lintelC || ONE, FF | FT | FD | FL | FR);
      if (o.keystone) box(B('concrete'), f, (a0 + a1) / 2 - 0.12, (a0 + a1) / 2 + 0.12, y1 - 0.04, y1 + 0.32, 0, 0.06, o.lintelC || ONE, FF | FT | FD | FL | FR);
    } else if (o.head === 'steel') {
      box(B('metalDark'), f, a0 - 0.1, a1 + 0.1, y1, y1 + 0.18, 0, 0.016, o.steelC || ONE, FF | FT | FD | FL | FR);
    } else if (o.head === 'soldier') {
      rect(wb, f, a0 - 0.06, a1 + 0.06, y1, y1 + 0.24, 0.012, mulC(hc, 0.92), 1, false, true);
      q4(wb, f, [[a0 - 0.06, y1, 0], [a1 + 0.06, y1, 0], [a1 + 0.06, y1, 0.012], [a0 - 0.06, y1, 0.012]], [0, -1, 0], uvH(f), hc, 0.6);
    } else if (o.head === 'hood' && det >= 1) {
      const m = B('trimS'), tc = o.trimC || ONE;
      box(m, f, a0 - 0.2, a1 + 0.2, y1 + 0.02, y1 + 0.24, 0, 0.06, tc, FF | FL | FR | FD);
      box(m, f, a0 - 0.27, a1 + 0.27, y1 + 0.24, y1 + 0.31, 0, 0.13, tc, ALL);
      if (det >= 2) for (const x of [a0 - 0.16, a1 + 0.08]) box(m, f, x, x + 0.08, y1 - 0.22, y1 + 0.02, 0, 0.09, tc, FF | FL | FR | FD);
    }
    // casing (wood buildings)
    if (o.casing && det >= 1) {
      const m = B('trimS'), tc = o.trimC || ONE;
      box(m, f, a0 - 0.12, a0, y0 - 0.02, y1 + 0.02, 0, 0.03, tc, FF | FL | FR);
      box(m, f, a1, a1 + 0.12, y0 - 0.02, y1 + 0.02, 0, 0.03, tc, FF | FL | FR);
      if (o.head !== 'hood') box(m, f, a0 - 0.12, a1 + 0.12, y1, y1 + 0.12, 0, 0.03, tc, FF | FT | FL | FR);
    }
    // sill
    if (o.sill === 'stone') box(B('concrete'), f, a0 - 0.08, a1 + 0.08, y0 - 0.09, y0 + 0.012, -r * 0.5, 0.06, o.sillC || ONE, FF | FT | FD | FL | FR);
    else if (o.sill === 'wood' && det >= 1) {
      const m = B('trimS'), tc = o.trimC || ONE;
      box(m, f, a0 - 0.17, a1 + 0.17, y0 - 0.05, y0 + 0.01, -r, 0.07, tc, FF | FT | FD | FL | FR);
      box(m, f, a0 - 0.04, a1 + 0.04, y0 - 0.2, y0 - 0.05, 0, 0.025, tc, FF | FD | FL | FR);
    } else if (o.sill === 'metal') box(B('metalDark'), f, a0 - 0.04, a1 + 0.04, y0 - 0.03, y0 + 0.01, -r, 0.05, o.steelC || ONE, FF | FT | FD);
    return { a0, a1, y0, y1 };
  }
  /** personnel door in a recess, optional transom. o: { f, a0, a1, y0, h, r, wall, wc, kind: 'wood'|'metal'|'glass', doorC, transom, cell, lit, flat, det } */
  function doorUnit(o) {
    const { f, a0, a1, y0, h, r } = o;
    const wb = B(o.wall), wc = o.wc, top = y0 + h + (o.transom ? 0.55 : 0);
    q4(wb, f, [[a0, y0, 0], [a0, y0, -r], [a0, top, -r], [a0, top, 0]], [1, 0, 0], uvS(f), wc, [0.9, 0.55, 0.55, 0.9]);
    q4(wb, f, [[a1, y0, 0], [a1, y0, -r], [a1, top, -r], [a1, top, 0]], [-1, 0, 0], uvS(f), wc, [0.9, 0.55, 0.55, 0.9]);
    q4(wb, f, [[a0, top, 0], [a1, top, 0], [a1, top, -r], [a0, top, -r]], [0, -1, 0], uvH(f), wc, [0.66, 0.66, 0.42, 0.42]);
    q4(B('concrete'), f, [[a0, y0 + 0.02, 0.04], [a1, y0 + 0.02, 0.04], [a1, y0 + 0.02, -r], [a0, y0 + 0.02, -r]], [0, 1, 0], uvH(f), ONE, [1, 1, 0.7, 0.7]);
    const dc = o.doorC || ONE, det = o.det ?? 2;
    if (o.kind === 'glass') {
      const m = B('metalDark');
      const mid = (a0 + a1) / 2, dbl = a1 - a0 > 1.4;
      const leaves = dbl ? [[a0, mid], [mid, a1]] : [[a0, a1]];
      for (const [l0, l1] of leaves) {
        const sL = o.shopL ?? 3.5;   // a shop door follows its shop's hours
        if (o.flat || GLASS_FLAT) glassQuad(f, l0 + 0.08, l1 - 0.08, y0 + 0.25, y0 + h - 0.1, -r + 0.01, kindsW.warm[0], sL, true, null);
        else q4(B('storefront'), f, [[l0 + 0.08, y0 + 0.25, -r + 0.01], [l1 - 0.08, y0 + 0.25, -r + 0.01], [l1 - 0.08, y0 + h - 0.1, -r + 0.01], [l0 + 0.08, y0 + h - 0.1, -r + 0.01]], [0, 0, 1], uvF(f), ONE, 1, sL);
        box(m, f, l0, l0 + 0.08, y0, y0 + h, -r, -r + 0.05, ONE, FF | FR);
        box(m, f, l1 - 0.08, l1, y0, y0 + h, -r, -r + 0.05, ONE, FF | FL);
        box(m, f, l0, l1, y0, y0 + 0.25, -r, -r + 0.05, ONE, FF | FT);
        box(m, f, l0, l1, y0 + h - 0.1, y0 + h, -r, -r + 0.05, ONE, FF | FD);
        if (det >= 2) box(m, f, l0 + 0.15, l1 - 0.15, y0 + 1.0, y0 + 1.05, -r + 0.05, -r + 0.09, mulC(ONE, 1.6), ALL);
      }
    } else {
      const mk = o.kind === 'metal' ? 'metalPaint' : 'trimS';
      rect(B(mk), f, a0, a1, y0, y0 + h, -r, dc);
      if (det >= 1 && o.kind !== 'metal') { // stiles and rails proud of recessed panels; a glazed upper panel on house doors
        const pm = B(mk), w = a1 - a0, sd = 0.035, sc = mulC(dc, 1.08), d0 = -r, d1 = -r + sd;
        const lo = [0.15, 0.95], hi = [1.12, h - 0.15];
        box(pm, f, a0, a0 + 0.12, y0, y0 + h, d0, d1, sc, FF | FR);
        box(pm, f, a1 - 0.12, a1, y0, y0 + h, d0, d1, sc, FF | FL);
        box(pm, f, a0, a1, y0, y0 + lo[0], d0, d1, sc, FF | FT);
        box(pm, f, a0, a1, y0 + lo[1], y0 + hi[0], d0, d1, sc, FF | FT | FD);
        box(pm, f, a0, a1, y0 + hi[1], y0 + h, d0, d1, sc, FF | FD);
        if (w > 1.3) box(pm, f, a0 + w / 2 - 0.05, a0 + w / 2 + 0.05, y0, y0 + h, d0, d1, sc, FF | FL | FR);
        rect(pm, f, a0 + 0.12, a1 - 0.12, y0 + lo[0], y0 + lo[1], -r + 0.004, mulC(dc, 0.82), 0.8);
        if (o.glazed) glassQuad(f, a0 + 0.14, a1 - 0.14, y0 + hi[0] + 0.02, y0 + hi[1] - 0.02, -r + 0.008, o.cell, o.lit, o.flat, null);
        else rect(pm, f, a0 + 0.12, a1 - 0.12, y0 + hi[0], y0 + hi[1], -r + 0.004, mulC(dc, 0.82), 0.8);
      }
      if (det >= 1) box(B('metalDark'), f, a1 - 0.17, a1 - 0.1, y0 + 0.98, y0 + 1.04, -r, -r + 0.07, mulC(ONE, 2.2), FF | FT | FL | FR);
    }
    if (o.transom) {
      glassQuad(f, a0 + 0.05, a1 - 0.05, y0 + h + 0.06, top - 0.04, -r + 0.02, o.cell, o.lit, o.flat, null);
      box(B(o.kind === 'glass' ? 'metalDark' : 'trimS'), f, a0, a1, y0 + h, y0 + h + 0.07, -r, -r + 0.06, o.kind === 'glass' ? ONE : (o.trimC || ONE), FF | FT | FD);
    }
    return { a0, a1, y0, y1: top };
  }
  /** roll-up loading door. o: { f, a0, a1, y0, h, wall, wc, doorC, det, tag } */
  function rollupUnit(o) {
    const { f, a0, a1, y0, h } = o, r = 0.32, wb = B(o.wall), wc = o.wc;
    q4(wb, f, [[a0, y0, 0], [a0, y0, -r], [a0, y0 + h, -r], [a0, y0 + h, 0]], [1, 0, 0], uvS(f), wc, [0.9, 0.55, 0.55, 0.9]);
    q4(wb, f, [[a1, y0, 0], [a1, y0, -r], [a1, y0 + h, -r], [a1, y0 + h, 0]], [-1, 0, 0], uvS(f), wc, [0.9, 0.55, 0.55, 0.9]);
    q4(wb, f, [[a0, y0 + h, 0], [a1, y0 + h, 0], [a1, y0 + h, -r], [a0, y0 + h, -r]], [0, -1, 0], uvH(f), wc, [0.66, 0.66, 0.42, 0.42]);
    const pm = B('metalPaint'), dc = o.doorC;
    q4(pm, f, [[a0, y0, -r + 0.06], [a1, y0, -r + 0.06], [a1, y0 + h, -r + 0.06], [a0, y0 + h, -r + 0.06]], [0, 0, 1], uvF(f), dc, [0.78, 0.78, 0.55, 0.55]);
    const md = B('metalDark');
    box(md, f, a0, a1, y0, y0 + 0.08, -r + 0.06, -r + 0.11, ONE, FF | FT);
    if ((o.det ?? 2) >= 1) {
      box(md, f, a0, a0 + 0.09, y0, y0 + h, -r + 0.02, -r + 0.12, ONE, FF | FR);
      box(md, f, a1 - 0.09, a1, y0, y0 + h, -r + 0.02, -r + 0.12, ONE, FF | FL);
      box(md, f, a0 + 0.2, a0 + 0.32, y0 + 0.08, y0 + 0.14, -r + 0.11, -r + 0.16, ONE, ALL); // pull handle
    }
    box(md, f, a0 - 0.12, a1 + 0.12, y0 + h, y0 + h + 0.2, 0, 0.02, ONE, FF | FT | FD | FL | FR);
    return { a0, a1, y0, y1: y0 + h };
  }
  /**
   * Storefront with bulkhead, display glass (storefrontGlass interior mapping), transom band, recessed entry.
   * o: { f, a0, a1, y0, h, wall, wc, trimC, entry: 'l'|'c'|'r'|'none', flat, det, r, neon: [cellKey...] }
   */
  function storefrontUnit(o) {
    const { f, a0, a1, y0, h } = o, det = o.det ?? 2, rs = 0.24, tc = o.trimC || ONE;
    const wb = B(o.wall), wc = o.wc, tm = B('trimS');
    const glassB = o.flat ? null : B('storefront');   // low block shops too (a flat shop image there); context shops use the atlas
    // opening reveals (the pier returns) in cast stone, not painted boards
    const st = B('concrete');
    q4(st, f, [[a0, y0, 0], [a0, y0, -rs], [a0, y0 + h, -rs], [a0, y0 + h, 0]], [1, 0, 0], uvS(f), ONE, [0.9, 0.6, 0.6, 0.9]);
    q4(st, f, [[a1, y0, 0], [a1, y0, -rs], [a1, y0 + h, -rs], [a1, y0 + h, 0]], [-1, 0, 0], uvS(f), ONE, [0.9, 0.6, 0.6, 0.9]);
    q4(tm, f, [[a0, y0 + h, 0], [a1, y0 + h, 0], [a1, y0 + h, -rs], [a0, y0 + h, -rs]], [0, -1, 0], uvH(f), tc, [0.62, 0.62, 0.42, 0.42]);
    const tb = y0 + Math.min(2.85, h - 0.55);  // transom bar
    const bh = 0.5;                             // bulkhead height
    const w = a1 - a0;
    let e0 = null, e1 = null;
    if (o.entry && o.entry !== 'none') {
      const ew = w > 5 ? 1.8 : 1.15;
      if (typeof o.entry === 'number') e0 = Math.max(a0 + 0.35, Math.min(a1 - 0.35 - ew, o.entry - ew / 2));
      else if (o.entry === 'c') { e0 = a0 + (w - ew) / 2; } else if (o.entry === 'l') { e0 = a0 + 0.35; } else { e0 = a1 - 0.35 - ew; }
      e1 = e0 + ew;
    }
    const segs = e0 === null ? [[a0, a1]] : [[a0, e0], [e1, a1]].filter(s => s[1] - s[0] > 0.2);
    const glassAt = (gb, fa, ga0, ga1, gy0, gy1, d, cellish) => {
      if (gb) q4(gb, fa, [[ga0, gy0, d], [ga1, gy0, d], [ga1, gy1, d], [ga0, gy1, d]], [0, 0, 1], p => [fa.u0 + p[0], p[1] - y0], ONE, [1, 1, 0.8, 0.8], shopL);
      else glassQuad(fa, ga0, ga1, gy0, gy1, d, cellish[0], cellish[1], true, null);
    };
    // closing rank: delis, liquor stores and cafés stay open late (a few all night), the rest close 17:00–22:00
    const hN = Math.abs(Math.sin((o.seedN || 0) * 91.17) * 43758.5453) % 1;
    const late = o.neon && (o.neon.includes('liquor') || o.neon.includes('espresso'));
    const shopL = 3 + (late ? (hN < 0.5 ? 1.5 : 0.8 + 0.19 * hN) : 0.05 + 0.85 * hN);
    const flatCell = o.flat ? [kindsW.warm[(o.seedN || 0) % kindsW.warm.length], shopL] : null;
    for (const [s0, s1] of segs) {
      // bulkhead with panel moulding
      box(tm, f, s0, s1, y0, y0 + bh, -rs, -rs + 0.1, tc, FF | FT);
      if (det >= 2) box(tm, f, s0 + 0.12, s1 - 0.12, y0 + 0.1, y0 + bh - 0.1, -rs + 0.1, -rs + 0.12, mulC(tc, 1.06), FF | FT | FD | FL | FR);
      glassAt(glassB, f, s0, s1, y0 + bh, tb, -rs + 0.02, flatCell);
      // mullions every ≤ 2.2 m
      const n = Math.max(1, Math.round((s1 - s0) / 2.2));
      for (let i = 0; i <= n; i++) { const x = s0 + (s1 - s0) * i / n; box(tm, f, Math.max(s0, x - 0.05), Math.min(s1, x + 0.05), y0 + bh, tb, -rs, -rs + 0.1, tc, FF | FL | FR); }
    }
    // transom band (small panes)
    box(tm, f, a0, a1, tb, tb + 0.12, -rs, -rs + 0.11, tc, FF | FT | FD);
    glassAt(glassB, f, a0, a1, tb + 0.12, y0 + h, -rs + 0.02, flatCell);
    if (det >= 2) { const n = Math.max(2, Math.round(w / 0.6)); for (let i = 1; i < n; i++) { const x = a0 + w * i / n; box(tm, f, x - 0.025, x + 0.025, tb + 0.12, y0 + h, -rs, -rs + 0.05, tc, FF | FL | FR); } }
    // recessed entry
    if (e0 !== null) {
      const rd = 1.1;
      q4(B('concrete'), f, [[e0, y0 + 0.012, 0.02], [e1, y0 + 0.012, 0.02], [e1, y0 + 0.012, -rd], [e0, y0 + 0.012, -rd]], [0, 1, 0], uvH(f), mulC(ONE, 0.85), [1, 1, 0.65, 0.65]);
      q4(tm, f, [[e0, tb, -rs], [e1, tb, -rs], [e1, tb, -rd], [e0, tb, -rd]], [0, -1, 0], uvH(f), tc, 0.45);
      // side glass returns (display windows wrap into the recess)
      for (const [x, sgn] of [[e0, 1], [e1, -1]]) {
        const sf = f.rot(x, -rs, sgn > 0 ? -Math.PI / 2 : Math.PI / 2);
        // in sf, a runs along −d of f (into the recess) for the left return
        const len = rd - rs;
        if (sgn > 0) {
          box(tm, sf, 0, len, y0, y0 + bh, -0.1, 0, tc, FF);
          glassAt(glassB, sf, 0, len, y0 + bh, tb, -0.02, flatCell);
        } else {
          box(tm, sf, -len, 0, y0, y0 + bh, -0.1, 0, tc, FF);
          glassAt(glassB, sf, -len, 0, y0 + bh, tb, -0.02, flatCell);
        }
      }
      doorUnit({ f: f.rot(0, -rd, 0), a0: e0, a1: e1, y0, h: tb - y0, r: 0.05, wall: 'trimS', wc: tc, kind: 'glass', det, flat: o.flat, shopL });
    }
    // neon in the window, just inside the glass
    if (o.neon && det >= 1) {
      let x = a0 + 0.4;
      for (const key of o.neon) {
        const c = SC[key]; if (!c) continue;
        const hh = 0.42, ww = hh * c.aspect;
        if (x + ww > (e0 !== null && x < e0 ? e0 - 0.2 : a1 - 0.3)) { if (e0 !== null && x < e0) x = e1 + 0.3; else break; }
        if (x + ww > a1 - 0.3) break;
        signQuad(B('signs'), f, x, x + ww, tb - 0.75, tb - 0.75 + hh, -rs + 0.035, c);
        x += ww + 0.3;
      }
    }
    return { a0, a1, y0, y1: y0 + h };
  }
  function signQuad(bk, f, a0, a1, y0, y1, d, c, back = false) {
    const pts = back ? [[a1, y0, d], [a0, y0, d], [a0, y1, d], [a1, y1, d]] : [[a0, y0, d], [a1, y0, d], [a1, y1, d], [a0, y1, d]];
    const uvs = [[c.u0, c.v0], [c.u1, c.v0], [c.u1, c.v1], [c.u0, c.v1]];
    const ids = pts.map((p, k) => V(bk, f, p[0], p[1], p[2], 0, 0, back ? -1 : 1, uvs[k][0], uvs[k][1], ONE, 1));
    bk.q(ids[0], ids[1], ids[2], ids[3]);
  }
  /** painted sign on a board: trim frame + sign face. Returns width used. */
  function signBoard(f, ac, yc, h, c, maxW, d = 0, frameC = null) {
    const w = Math.min(maxW, h * c.aspect), hh = w / c.aspect;
    const a0 = ac - w / 2, a1 = ac + w / 2, y0 = yc - hh / 2, y1 = yc + hh / 2;
    if (frameC) box(B('trimS'), f, a0 - 0.06, a1 + 0.06, y0 - 0.06, y1 + 0.06, d, d + 0.04, frameC, FF | FT | FD | FL | FR);
    signQuad(B('signs'), f, a0, a1, y0, y1, d + (frameC ? 0.045 : 0.015), c);
    return w;
  }
  /** canvas awning projecting ≤ 0.9 m, optional stripes and printed valance */
  function awningUnit(f, a0, a1, yTop, col, stripe, valCell, det) {
    const proj = Math.min(MAX_PROJ - 0.04, 0.86), drop = 0.7, val = 0.26, bk = B('awning');
    const n = Math.hypot(proj, drop), nn = [0, proj / n, drop / n];
    const strips = stripe ? Math.max(2, Math.round((a1 - a0) / 0.45)) : 1;   // same awning on every tier
    for (let i = 0; i < strips; i++) {
      const s0 = a0 + (a1 - a0) * i / strips, s1 = a0 + (a1 - a0) * (i + 1) / strips;
      const c = stripe && i % 2 ? stripe : col;
      q4(bk, f, [[s0, yTop, 0], [s1, yTop, 0], [s1, yTop - drop, proj], [s0, yTop - drop, proj]], nn, p => [f.u0 + p[0], p[1] + p[2]], c, [0.85, 0.85, 1, 1]);
      q4(bk, f, [[s0, yTop - drop - val, proj], [s1, yTop - drop - val, proj], [s1, yTop - drop, proj], [s0, yTop - drop, proj]], [0, 0, 1], uvF(f), c, [0.9, 0.9, 1, 1]);
    }
    for (const [x, sgn] of [[a0, -1], [a1, 1]]) {
      const ids = [[x, yTop, 0], [x, yTop - drop, proj], [x, yTop - drop, 0]].map(p => V(bk, f, p[0], p[1], p[2], sgn, 0, 0, f.n0 + p[2], p[1], col, 0.9));
      bk.t(ids[0], ids[1], ids[2]);
      q4(bk, f, [[x, yTop - drop - val, proj - 0.05], [x, yTop - drop - val, proj], [x, yTop - drop, proj], [x, yTop - drop, proj - 0.05]], [sgn, 0, 0], uvS(f), col, 0.9);
    }
    if (det >= 1) beam(B('metalDark'), [f.X(a0, proj - 0.02), yTop - drop - 0.02, f.Z(a0, proj - 0.02)], [f.X(a1, proj - 0.02), yTop - drop - 0.02, f.Z(a1, proj - 0.02)], 0.03, 0.03, ONE);
    if (valCell) {
      const w = Math.min(a1 - a0 - 0.3, val * 0.9 * valCell.aspect), ac = (a0 + a1) / 2;
      signQuad(B('signs'), f, ac - w / 2, ac + w / 2, yTop - drop - val * 0.95, yTop - drop - val * 0.05, proj + 0.006, valCell);
    }
  }
  /** wall decal quad (wallDecals atlas cell) */
  function decal(f, a0, a1, y0, y1, d, kind, r) {
    if (!DECALS) return;
    const list = AD.kinds[kind]; if (!list) return;
    const cl = AD.cells[list[Math.floor(r.next() * list.length)]];
    const bk = B('decals');
    const flip = r.next() < 0.5;
    const ua = flip ? cl[2] : cl[0], ub = flip ? cl[0] : cl[2];
    const ids = [[a0, y0, ua, cl[1]], [a1, y0, ub, cl[1]], [a1, y1, ub, cl[3]], [a0, y1, ua, cl[3]]].map(p => V(bk, f, p[0], p[1], d, 0, 0, 1, p[2], p[3], ONE, 1));
    bk.q(ids[0], ids[1], ids[2], ids[3]);
  }
  /** rain leader from a parapet scupper to the sidewalk */
  function downspout(f, a, yTop, y0, d = 0.07, kick = true) {
    const m = B('metalDark'), c = [1.1, 1.1, 1.1];
    box(m, f, a - 0.16, a + 0.16, yTop - 0.45, yTop - 0.1, 0, d + 0.12, c, FF | FL | FR | FD | FT);
    box(m, f, a - 0.045, a + 0.045, y0 + 0.3, yTop - 0.45, d - 0.045, d + 0.045, c, FF | FL | FR);
    if (kick) beam(m, [f.X(a, d), y0 + 0.34, f.Z(a, d)], [f.X(a, d + 0.22), y0 + 0.06, f.Z(a, d + 0.22)], 0.09, 0.09, c, 1, true);
  }
  /** security bars over a ground-floor window */
  function bars(f, a0, a1, y0, y1) {
    const m = B('metalDark'), c = [0.9, 0.9, 0.9], d = 0.04;
    for (const y of [y0 + 0.08, (y0 + y1) / 2, y1 - 0.08]) box(m, f, a0 - 0.05, a1 + 0.05, y - 0.02, y + 0.02, d - 0.01, d + 0.015, c, FF | FT | FD);
    const n = Math.max(3, Math.round((a1 - a0) / 0.13));
    for (let i = 0; i <= n; i++) { const x = a0 + (a1 - a0) * i / n; box(m, f, x - 0.012, x + 0.012, y0, y1, d - 0.012, d + 0.012, c, FF | FL | FR); }
  }
  /** cast-iron fire escape over a[a0, a1], platforms at each y in ys (layer 1; rust decals below) */
  function fireEscape(f, a0, a1, ys, det, r) {
    const m = B('metalDark'), c = [0.85, 0.85, 0.85], p = MAX_PROJ - 0.05;
    const W = (x, y, d) => [f.X(x, d), y, f.Z(x, d)];
    ys.forEach((y, i) => {
      box(m, f, a0, a1, y - 0.05, y, 0.03, p, c, ALL);
      // rails
      box(m, f, a0, a1, y + 0.95, y + 1.0, p - 0.04, p, c, ALL);
      box(m, f, a0, a1, y + 0.45, y + 0.48, p - 0.035, p - 0.005, c, FF | FT | FD);
      for (const x of [a0, a1 - 0.04]) { box(m, f, x, x + 0.04, y + 0.95, y + 1.0, 0.03, p, c, FT | FD | FL | FR); box(m, f, x, x + 0.04, y, y + 0.95, p - 0.04, p, c, FF | FL | FR); }
      const nPost = Math.max(2, Math.round((a1 - a0) / 1.2));
      for (let k = 1; k < nPost; k++) { const x = a0 + (a1 - a0) * k / nPost; box(m, f, x - 0.02, x + 0.02, y, y + 0.95, p - 0.04, p, c, FF | FL | FR); }
      if (det >= 2) for (let x = a0 + 0.15; x < a1 - 0.1; x += 0.15) box(m, f, x - 0.008, x + 0.008, y, y + 0.95, p - 0.025, p - 0.01, c, FF);
      // brackets to the wall
      for (const x of [a0 + 0.25, a1 - 0.25]) beam(m, W(x, y - 0.75, 0.02), W(x, y - 0.06, p - 0.1), 0.05, 0.05, c);
      // stair to the next platform
      if (i + 1 < ys.length) {
        const y2 = ys[i + 1], xs = a0 + 0.35, xe = a1 - 0.6;
        for (const d of [0.32, 0.78]) beam(m, W(xs, y, d), W(xe, y2, d), 0.04, 0.16, c);
        if (det >= 1) { const nT = Math.round((y2 - y) / 0.24); for (let k = 1; k < nT; k++) { const t = k / nT; const x = xs + (xe - xs) * t, yy = y + (y2 - y) * t; box(m, f, x - 0.1, x + 0.1, yy - 0.02, yy, 0.33, 0.77, c, FT | FF | FD); } }
        beam(m, W(xs, y + 0.95, 0.32), W(xe, y2 + 0.95, 0.32), 0.035, 0.035, c);
      }
      if (r && DECALS) for (const x of [a0 + 0.25, a1 - 0.25]) decal(f, x - 0.35, x + 0.35, y - 1.7, y - 0.05, 0.012, 'rust', r);
    });
    // drop ladder from the lowest platform
    const y = ys[0], x0 = a1 - 0.55, x1 = a1 - 0.15, d = p - 0.18;
    for (const x of [x0, x1]) box(m, f, x - 0.02, x + 0.02, y - 2.4, y, d - 0.02, d + 0.02, c, FF | FL | FR | FB);
    if (det >= 1) for (let yy = y - 2.3; yy < y - 0.1; yy += 0.3) box(m, f, x0, x1, yy - 0.015, yy + 0.015, d - 0.015, d + 0.015, c, FF | FT | FD);
  }

  // =====================================================================================
  // Roofs and rooftop dressing
  // =====================================================================================
  /** flat roof over front-frame rect a∈[0,W], d∈[−D,0], with an AO ring against the parapets */
  function roofFlat(S, y, mk, inset = 0.3) {
    const { fr: f, W, D } = S, bk = B(mk), c = S.roofC;
    const ax0 = inset, ax1 = W - inset, dz0 = -D + inset, dz1 = -inset, ring = Math.min(0.9, W / 4, D / 4);
    const outer = [[ax0, dz0], [ax1, dz0], [ax1, dz1], [ax0, dz1]];
    const inner = [[ax0 + ring, dz0 + ring], [ax1 - ring, dz0 + ring], [ax1 - ring, dz1 - ring], [ax0 + ring, dz1 - ring]];
    hquad(bk, f, inner, y, c, 1);
    // re-roofing patches: a few quads in a different tone, 1 cm proud
    if (S.det >= 1 && W > 5 && D > 5) {
      const r = S.r, np = r.int(1, 4);
      for (let k = 0; k < np; k++) {
        const pw = r.range(1.5, Math.min(7, W * 0.5)), pd = r.range(1.5, Math.min(7, D * 0.5));
        const pa = r.range(ax0 + ring, ax1 - ring - pw), pz = -r.range(-dz1 + ring, -dz0 - ring - pd);
        if (!(pa > ax0) || !(pz < dz1)) continue;
        hquad(bk, f, [[pa, pz], [pa + pw, pz], [pa + pw, pz - pd], [pa, pz - pd]], y + 0.01, mulC(c, r.range(0.7, 1.3)), 0.95);
      }
    }
    // membrane seams every roll width (0.91 m), running front to back
    if (S.det >= 1 && S.roofMk === 'roofTar' && W > 4) {
      const sc = mulC(c, 0.72);
      for (let a = ax0 + ring + 0.91; a < ax1 - ring - 0.2; a += 0.91) hquad(bk, f, [[a - 0.04, dz1 - ring], [a + 0.04, dz1 - ring], [a + 0.04, dz0 + ring], [a - 0.04, dz0 + ring]], y + 0.006, sc, 0.9);
    }
    for (let i = 0; i < 4; i++) {
      const j = (i + 1) % 4;
      q4(bk, f, [[outer[i][0], y, outer[i][1]], [outer[j][0], y, outer[j][1]], [inner[j][0], y, inner[j][1]], [inner[i][0], y, inner[i][1]]], [0, 1, 0], uvH(f), c, [0.55, 0.55, 1, 1]);
    }
  }
  /** inner parapet faces and coping along every side whose top is above the roof */
  function parapets(S, roofY, copingMk = 'concrete', copingC = null) {
    for (const s of S.sides) {
      const top = s.top; if (top <= roofY + 0.05) continue;
      const wb = B(s.wallMk || S.wall), wc = s.wallC || S.wallC;
      rect(wb, s.f, 0.3, s.len - 0.3, roofY, top, -0.3, mulC(wc, 0.9), 1, true);
      if (!s.noCoping) box(B(copingMk), s.f, -0.03, s.len + 0.03, top, top + 0.09, -0.34, 0.05, copingC || S.copingC || ONE, FF | FB | FT | FD | FL | FR);
    }
  }
  function roofItems(S, y, n, kinds, r) {
    if (!DETAIL || n <= 0) return;
    const { fr: f, W, D } = S;
    const placed = [];
    const mp = B('metalPaint'), md = B('metalDark');
    for (let tries = 0; tries < n * 6 && placed.length < n; tries++) {
      const kind = r.pick(kinds);
      const sz = kind === 'hvac' ? [r.range(1.2, 2.2), r.range(0.9, 1.4)] : kind === 'heater' ? [0.7, 0.7] : kind === 'skylight' ? [r.range(1.2, 2.4), r.range(1.2, 2.0)] : kind === 'hatch' ? [0.9, 0.9] : kind === 'turbine' ? [0.6, 0.6] : kind === 'duct' ? [r.range(2, 4), 0.6] : [0.3, 0.3];
      const a = r.range(1.2 + sz[0] / 2, W - 1.2 - sz[0] / 2), d = -r.range(1.4 + sz[1] / 2, D - 1.2 - sz[1] / 2);
      if (W < 3 + sz[0] || D < 3 + sz[1]) continue;
      if (placed.some(p => Math.abs(p[0] - a) < (p[2] + sz[0]) / 2 + 0.4 && Math.abs(p[1] - d) < (p[3] + sz[1]) / 2 + 0.4)) continue;
      placed.push([a, d, sz[0], sz[1]]);
      const grey = mulC(rel('metalPaint', r.pick(['#a7aaa6', '#b8b6ae', '#9aa0a0', '#c4c0b4'])), r.range(0.85, 1.05));
      if (kind === 'hvac') {
        const h = r.range(0.9, 1.3);
        box(B('concrete'), f, a - sz[0] / 2 - 0.1, a + sz[0] / 2 + 0.1, y, y + 0.12, d - sz[1] / 2 - 0.1, d + sz[1] / 2 + 0.1, ONE, FF | FB | FL | FR | FT);
        box(mp, f, a - sz[0] / 2, a + sz[0] / 2, y + 0.12, y + 0.12 + h, d - sz[1] / 2, d + sz[1] / 2, grey, FF | FB | FL | FR | FT);
        if (S.det >= 2) { // fan shroud + grille + side louvres
          cylY(md, f.X(a, d), y + 0.12 + h, f.Z(a, d), Math.min(sz[0], sz[1]) * 0.36, 0.12, 10, ONE, true);
          for (let k = 0; k < 5; k++) box(md, f, a - sz[0] / 2 + 0.1, a + sz[0] / 2 - 0.1, y + 0.3 + k * 0.14, y + 0.33 + k * 0.14, d + sz[1] / 2, d + sz[1] / 2 + 0.02, ONE, FF | FT);
        }
        beam(md, [f.X(a + sz[0] / 2, d), y + 0.5, f.Z(a + sz[0] / 2, d)], [f.X(a + sz[0] / 2 + 0.6, d), y + 0.5, f.Z(a + sz[0] / 2 + 0.6, d)], 0.12, 0.12, ONE);
      } else if (kind === 'heater') {
        cylY(mp, f.X(a, d), y, f.Z(a, d), 0.3, 1.5, S.det >= 2 ? 10 : 7, mulC(rel('metalPaint', '#d8d4c8'), 0.95), true);
        cylY(md, f.X(a, d), y + 1.5, f.Z(a, d), 0.06, 0.6, 6, ONE, true);
        cylY(md, f.X(a, d), y + 2.1, f.Z(a, d), 0.11, 0.08, 6, ONE, true);
      } else if (kind === 'skylight') {
        box(mp, f, a - sz[0] / 2, a + sz[0] / 2, y, y + 0.35, d - sz[1] / 2, d + sz[1] / 2, grey, FF | FB | FL | FR);
        const gb = B('windowFlat'), cl = AW.cells[kindsW.dark[0]];
        const pts = [[a - sz[0] / 2, y + 0.35, d - sz[1] / 2], [a + sz[0] / 2, y + 0.35, d - sz[1] / 2], [a + sz[0] / 2, y + 0.6, d + sz[1] / 2], [a - sz[0] / 2, y + 0.6, d + sz[1] / 2]];
        const ids = pts.map((p, k) => V(gb, f, p[0], p[1], p[2], 0, 0.95, 0.3, k === 1 || k === 2 ? cl[2] : cl[0], k >= 2 ? cl[3] : cl[1], ONE, 0.7, 2));
        gb.q(ids[0], ids[1], ids[2], ids[3]);
        q4(mp, f, [[a - sz[0] / 2, y + 0.35, d + sz[1] / 2], [a + sz[0] / 2, y + 0.35, d + sz[1] / 2], [a + sz[0] / 2, y + 0.6, d + sz[1] / 2], [a - sz[0] / 2, y + 0.6, d + sz[1] / 2]], [0, 0, 1], uvF(f), grey);
        for (const x of [a - sz[0] / 2, a + sz[0] / 2]) { const ids2 = [[x, y + 0.35, d - sz[1] / 2], [x, y + 0.35, d + sz[1] / 2], [x, y + 0.6, d + sz[1] / 2]].map(p => V(mp, f, p[0], p[1], p[2], x < a ? -1 : 1, 0, 0, p[2], p[1], grey, 0.85)); mp.t(ids2[0], ids2[1], ids2[2]); }
      } else if (kind === 'hatch') {
        box(mp, f, a - 0.45, a + 0.45, y, y + 0.5, d - 0.45, d + 0.45, grey, FF | FB | FL | FR | FT);
      } else if (kind === 'turbine') {
        cylY(md, f.X(a, d), y, f.Z(a, d), 0.12, 0.5, 6, ONE, false);
        cylY(mp, f.X(a, d), y + 0.5, f.Z(a, d), 0.28, 0.32, S.det >= 2 ? 10 : 6, grey, true);
      } else if (kind === 'duct') {
        box(mp, f, a - sz[0] / 2, a + sz[0] / 2, y + 0.25, y + 0.75, d - 0.25, d + 0.25, grey, FF | FB | FT | FL | FR);
        for (const x of [a - sz[0] / 2 + 0.2, a + sz[0] / 2 - 0.2]) box(md, f, x - 0.04, x + 0.04, y, y + 0.25, d - 0.2, d + 0.2, ONE, FF | FB | FL | FR);
      } else { // vent stack
        cylY(md, f.X(a, d), y, f.Z(a, d), r.range(0.05, 0.09), r.range(0.4, 0.9), 6, ONE, true);
      }
    }
  }

  // =====================================================================================
  // Pass 1: specs
  // =====================================================================================
  const lots = L.lots;
  const built = lots.filter(l => l.arch !== 'parking');
  const lotFrame = (l, n) => {
    // side with outward normal n = [nx, nz]: frame + length
    const [nx, nz] = n, tx = nz, tz = -nx;
    const e = nx > 0 ? [[l.x1, l.z0], [l.x1, l.z1]] : nx < 0 ? [[l.x0, l.z0], [l.x0, l.z1]] : nz > 0 ? [[l.x0, l.z1], [l.x1, l.z1]] : [[l.x0, l.z0], [l.x1, l.z0]];
    const da = e[0][0] * tx + e[0][1] * tz, db = e[1][0] * tx + e[1][1] * tz;
    const o = da <= db ? e[0] : e[1];
    return { f: new Fr(o[0], o[1], tx, tz), len: Math.abs(db - da), n };
  };
  const FRONT_N = { '+z': [0, 1], '-z': [0, -1], '+x': [1, 0], '-x': [-1, 0] };
  const pickW = (r, obj) => { let t = 0; for (const k in obj) t += obj[k]; let x = r.next() * t; for (const k in obj) { x -= obj[k]; if (x <= 0) return k; } return Object.keys(obj).pop(); };

  // named businesses: deterministic from the layout (src/sim/landmarks.mjs, shared with the game layer)
  const named = namedLots(L);
  const GENERIC_SHOPS = ['shoe', 'clean', 'hardware', 'frames', 'tailor', 'copies', 'market', 'lunch'];
  const GHOSTS = ['ghost3', 'ghost5', 'ghost1', 'ghost6', 'ghost2', 'ghost4'];
  let ghostN = 0;

  const specs = new Map(), loftSpecs = [];
  const touches = (a, b) => {
    const ovZ = Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0), ovX = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
    return ((Math.abs(a.x1 - b.x0) < 0.06 || Math.abs(b.x1 - a.x0) < 0.06) && ovZ > 0.3) || ((Math.abs(a.z1 - b.z0) < 0.06 || Math.abs(b.z1 - a.z0) < 0.06) && ovX > 0.3);
  };
  for (const l of built) {
    const r = ctx.rng('buildings:' + l.seed);
    const ctxLot = !!l.context;
    const det = !DETAIL ? 0 : ctxLot ? (Q === 2 ? 1 : 0) : Q === 2 ? 2 : Q === 1 ? 1 : 0;
    const fn = FRONT_N[l.front];
    const front = lotFrame(l, fn);
    const back = lotFrame(l, [-fn[0], -fn[1]]);
    const D = fn[0] !== 0 ? l.x1 - l.x0 : l.z1 - l.z0;
    void back;
    const S = { lot: l, r, rs: ctx.rng('buildings-signs:' + l.seed), det, flat: ctxLot, fr: front.f, W: front.len, D, y0: L.H.lot, name: named.get(l.id) || null, arch: l.arch, n: l.stories };
    const brickPick = () => pickW(r, { brickRed: 0.45, brickOxblood: 0.35, brickPainted: 0.2 });
    const brickTint = mk => mk === 'brickPainted'
      ? rel('brickPainted', r.pick([PAL.cream, PAL.cream, '#cfc8b4', '#c9cbbd', '#e2d8c2', '#b9b4a6']))
      : mulC([r.range(0.88, 1.1), r.range(0.86, 1.06), r.range(0.84, 1.04)], r.range(0.9, 1.08));
    // flat roofs: black tar, weathered grey, silver aluminium coating, or pea gravel
    S.roofMk = r.chance(0.4) ? 'roofGravel' : 'roofTar';
    S.roofC = S.roofMk === 'roofGravel' ? mulC([r.range(0.95, 1.05), 1, r.range(0.95, 1.05)], r.range(0.8, 1.15)) : mulC(ONE, pickW(r, { tar: 0.35, grey: 0.35, silver: 0.3 }) === 'silver' ? r.range(2.6, 3.4) : r.range(0.9, 1.9));
    if (l.arch === 'victorian') {
      { const c = r.chance(0.32); void c; S.garage = victorianGarage(l); } // same draw as before; the answer is shared with the interiors (sim/sites.mjs)
      S.yb = S.y0 + (S.garage ? VIC_GARAGE_BASE : VIC_BASE);
      S.roofY = S.yb + S.n * VIC_STOREY;
      S.gable = r.chance(0.35);
      S.top = S.roofY + (S.gable ? 0.21 : 0.3);
      S.wall = 'woodSiding';
      const paint = r.pick([PAL.sage, PAL.blue, PAL.butter, PAL.rose, PAL.sage, PAL.blue, '#c9c4b2', '#a9b3a8']);
      S.wallC = mulC(rel('woodSiding', paint), r.range(0.94, 1.06));
      S.trimC = r.chance(0.8) ? ONE : rel('trim', r.pick(['#e2d6b8', '#d8cfc0']));
      S.accentC = rel('trim', r.pick(['#2f4a35', '#6a2a24', '#2b3a5a', '#3a3430', '#ece6d8', '#7a5a2a']));
      S.plinthC = rel('stucco', r.pick(['#a9a49a', '#9d988c', '#b4ab98', '#8f8a80']));
      S.doorC = rel('trim', r.pick(['#4a2e1e', '#3a2a20', '#5a3a22', '#2f4a35', '#5a2420', '#2b3a5a', '#1e1e1e']));   // varnished oak or deep paint
      S.entryLeft = r.chance(0.5);
      S.pediment = !S.gable && r.chance(0.35);
    } else if (l.arch === 'loft') {
      S.gH = r.range(LOFT_G - 0.2, LOFT_G + 0.6); S.uH = r.range(LOFT_U - 0.3, LOFT_U + 0.4);
      S.par = r.range(0.9, 1.5);
      S.wall = r.chance(0.16) ? 'stucco' : brickPick();
      S.wallC = S.wall === 'stucco' ? rel('stucco', r.pick(['#cfc6b0', '#bdb6a4', '#d6c9a8', '#b8b8ac'])) : brickTint(S.wall);
      S.bayW = r.range(4.6, 6.4);
      S.winPerBay = r.pick([1, 2, 2, 3]);
      S.winW = S.winPerBay === 1 ? r.pick([1.8, 2.2]) : S.winPerBay === 3 ? 1.1 : 1.4;
      S.head = S.wall === 'stucco' ? 'lintel' : pickW(r, { arch: 0.4, lintel: 0.2, steel: 0.2, soldier: 0.2 });
      S.topArch = S.head !== 'arch' && S.wall !== 'stucco' && r.chance(0.35);
      S.cornice = pickW(r, { corbel: 0.55, metal: 0.25, simple: 0.2 });
      S.corniceC = rel('trim', r.pick(['#5a6460', '#3e4a44', '#8a8478', '#6a5a48', '#c8c0aa']));
      S.steelC = mulC(rel('metalDark', r.pick(['#2b2d30', '#2a3a30', '#3a2a22', '#4a4a48', '#22282e'])), 1);
      S.sillC = mulC(ONE, r.range(0.9, 1.1));
      S.fireEscape = S.n >= 3 && r.chance(0.6);
      S.loading = r.chance(0.6);
      S.groundStyle = pickW(r, { glaze: 0.5, store: 0.3, mixed: 0.2 });
      S.use = r.chance(0.75) ? 'office' : 'home';
      S.keystone = r.chance(0.4);
      S.piers = S.cornice === 'corbel' && r.chance(0.6);
      S.bars = r.chance(0.3);
      S.downspout = r.chance(0.7);
      // neighbouring lofts on the same street must not read as one wall: change everything a passer-by compares
      const nb = loftSpecs.find(o => o.lot.street === l.street && o.lot.front === l.front && touches(o.lot, l));
      if (nb) {
        const walls = ['brickRed', 'brickOxblood', 'brickPainted', 'stucco'].filter(w => w !== nb.wall);
        if (S.wall === nb.wall) { S.wall = r.pick(walls); S.wallC = S.wall === 'stucco' ? rel('stucco', r.pick(['#cfc6b0', '#bdb6a4', '#d6c9a8', '#b8b8ac'])) : brickTint(S.wall); }
        if (S.head === nb.head || S.wall === 'stucco') S.head = S.wall === 'stucco' ? 'lintel' : r.pick(['arch', 'lintel', 'steel', 'soldier'].filter(h => h !== nb.head));
        if (S.cornice === nb.cornice) S.cornice = r.pick(['corbel', 'metal', 'simple'].filter(c => c !== nb.cornice));
        if (Math.abs(S.bayW - nb.bayW) < 0.9) S.bayW = nb.bayW > 5.5 ? r.range(4.3, nb.bayW - 0.9) : r.range(nb.bayW + 0.9, 6.9);
        if (S.winPerBay === nb.winPerBay) S.winPerBay = nb.winPerBay === 2 ? r.pick([1, 3]) : 2;
        S.winW = S.winPerBay === 1 ? r.pick([1.8, 2.2]) : S.winPerBay === 3 ? 1.1 : 1.4;
        if (Math.abs(S.uH - nb.uH) < 0.3) S.uH = nb.uH > LOFT_U ? nb.uH - r.range(0.35, 0.6) : nb.uH + r.range(0.35, 0.6);
        if (Math.abs(S.gH - nb.gH) < 0.3) S.gH = nb.gH > LOFT_G + 0.2 ? nb.gH - 0.45 : nb.gH + 0.45;
        if (Math.abs(S.par - nb.par) < 0.35) S.par = nb.par > 1.2 ? nb.par - 0.5 : nb.par + 0.5;
        S.piers = S.cornice === 'corbel' && !nb.piers;
        S.topArch = S.head !== 'arch' && S.wall !== 'stucco' && !nb.topArch;
        if (S.groundStyle === nb.groundStyle) S.groundStyle = r.pick(['glaze', 'store', 'mixed'].filter(g => g !== nb.groundStyle));
      }
      S.roofY = S.y0 + S.gH + (S.n - 1) * S.uH;
      S.top = S.roofY + S.par;
      loftSpecs.push(S);
    } else if (l.arch === 'commercial') {
      S.roofY = S.y0 + COM_G + (S.n - 1) * COM_U;
      S.par = r.range(0.7, 1.7);
      S.top = S.roofY + S.par;
      S.wall = pickW(r, { stucco: 0.45, brickPainted: 0.2, brickRed: 0.2, brickOxblood: 0.15 });
      S.wallC = S.wall === 'stucco' ? rel('stucco', r.pick(['#e0d4b8', '#c9cdb4', '#d8b49a', '#c8c2b2', '#d9c590', '#b9c4bc', '#e4dccb'])) : brickTint(S.wall);
      S.trimC = rel('trim', r.pick(['#2f4a35', '#6a2a24', '#2b3a5a', '#2a2a2a', '#ece6d8', '#5a4a3a', '#7a6a4a']));
      S.unitW = r.range(5.5, 8);
      S.cornice = pickW(r, { metal: 0.45, corbel: S.wall.startsWith('brick') ? 0.35 : 0, simple: 0.3 });
      S.corniceC = rel('trim', r.pick(['#ece6d8', '#5a6460', '#8a8478', '#2f4a35', '#c8c0aa']));
      S.stepped = r.chance(0.35);
      S.awningC = rel('trim', r.pick(['#2f5a3a', '#7a2a24', '#2b3a5a', '#b89a6a', '#4a4640', '#8a3a2a', '#3a5a6a']));
      S.upperWin = S.wall === 'stucco' || S.wall === 'brickPainted' ? 'sash' : 'steel';
      S.use = 'home';
      S.downspout = r.chance(0.5);
    } else { // industrial
      S.H = r.range(5.8, 7.2);
      S.roof = pickW(r, { bow: 0.45, saw: 0.35, flat: 0.2 });
      S.rise = S.roof === 'bow' ? Math.min(r.range(2.2, 3.4), S.W * 0.2) : 0;
      S.roofY = S.y0 + S.H;
      S.top = S.roof === 'bow' ? S.roofY : S.roofY + 0.8;
      S.wall = pickW(r, { corrugated: 0.55, brickRed: 0.2, brickOxblood: 0.1, concrete: 0.15 });
      S.wallC = S.wall === 'corrugated' ? rel('corrugated', r.pick(['#8c8e8a', '#9a9c96', '#a4553a', '#6f8466', '#c9c2a8', '#7a8a9a', '#8a7a62'])) : S.wall === 'concrete' ? rel('concrete', r.pick(['#a9a49a', '#b8b0a0', '#9a958b'])) : brickTint(S.wall);
      S.doorC = rel('metalPaint', r.pick(['#a8a8a2', '#b0aea4', '#7a8a7a', '#8a5a3a', '#c8c4b4', '#5a6a7a']));
      S.steelC = rel('metalDark', r.pick(['#2b2d30', '#3a4a3a', '#4a3a2a']));
    }
    S.copingC = mulC(ONE, r.range(0.85, 1.1));
    specs.set(l.id, S);
  }

  // =====================================================================================
  // Pass 2: sides and exposure
  // =====================================================================================
  const EPS = 0.06;
  const topOf = S => S.top;
  for (const S of specs.values()) {
    const l = S.lot;
    const fn = FRONT_N[l.front];
    const normals = [fn, [fn[1], -fn[0]], [-fn[0], -fn[1]], [-fn[1], fn[0]]];
    S.sides = normals.map((n, i) => {
      const s = lotFrame(l, n);
      s.role = i === 0 ? 'front' : 'party';
      s.idx = i;
      // neighbours along this edge
      let cov = 0, nbH = 0;
      const ivs = [], toA = (x, z) => (x - s.f.ox) * s.f.tx + (z - s.f.oz) * s.f.tz;
      for (const o of built) {
        if (o === l) continue;
        let touch = false, ov = 0, iv = null;
        if (n[0] !== 0) {
          const ex = n[0] > 0 ? l.x1 : l.x0, ox = n[0] > 0 ? o.x0 : o.x1;
          if (Math.abs(ex - ox) < EPS) { const z0 = Math.max(l.z0, o.z0), z1 = Math.min(l.z1, o.z1); ov = z1 - z0; touch = ov > 0.3; iv = [toA(ex, z0), toA(ex, z1)]; }
        } else {
          const ez = n[1] > 0 ? l.z1 : l.z0, oz = n[1] > 0 ? o.z0 : o.z1;
          if (Math.abs(ez - oz) < EPS) { const x0 = Math.max(l.x0, o.x0), x1 = Math.min(l.x1, o.x1); ov = x1 - x0; touch = ov > 0.3; iv = [toA(x0, ez), toA(x1, ez)]; }
        }
        if (touch) { cov += ov; nbH = Math.max(nbH, topOf(specs.get(o.id))); ivs.push([Math.min(...iv), Math.max(...iv)]); }
      }
      s.cov = cov / s.len; s.nbH = nbH;
      // stretches of this side no neighbour covers (a street ending against a back wall, a gap between buildings)
      s.gaps = [];
      if (ivs.length) {
        ivs.sort((p, q) => p[0] - q[0]);
        let a = 0;
        for (const [p, q] of ivs) { if (p - a > 2.5) s.gaps.push([a, p]); a = Math.max(a, q); }
        if (s.len - a > 2.5) s.gaps.push([a, s.len]);
      }
      if (i > 0) {
        const mx = s.f.X(s.len / 2, 1.6), mz = s.f.Z(s.len / 2, 1.6);
        const surf = L.surfaceAt(mx, mz);
        if (s.cov < 0.5) s.role = (surf === 'sidewalk' || surf === 'road') ? 'street' : 'open';
        else s.role = i === 2 ? 'back' : 'party';
        if (s.role === 'street' && S.flat && i === 2) s.role = 'open';
      }
      s.top = S.top;
      return s;
    });
    // corner neighbours (for cornice returns): p1 of a side = p0 of the next
    S.sides.forEach(s => { s.p0 = [s.f.X(0, 0), s.f.Z(0, 0)]; s.p1 = [s.f.X(s.len, 0), s.f.Z(s.len, 0)]; });
    S.sides.forEach(s => {
      const close = (p, q) => Math.abs(p[0] - q[0]) < 0.01 && Math.abs(p[1] - q[1]) < 0.01;
      const prev = S.sides.find(o => o !== s && close(o.p1, s.p0)), next = S.sides.find(o => o !== s && close(o.p0, s.p1));
      const treated = o => o && (o.role === 'front' || o.role === 'street');
      s.ext0 = treated(prev) ? 1 : 0; s.ext1 = treated(next) ? 1 : 0;
    });
  }
  // driveways from the layout (roll-up doors line up with the curb cuts): along on the street axis, side × half-width across it
  const driveways = (L.curbs?.driveways || []).map(d => {
    const st = L.streetById?.[d.street] || L.streets.find(x => x.id === d.street), off = st.at + d.side * L.STREET.halfWidth;
    return { ...d, x: st.axis === 'x' ? d.along : off, z: st.axis === 'x' ? off : d.along };
  });

  // =====================================================================================
  // Pass 3: archetypes
  // =====================================================================================
  // chunks (§10): high/medium = 4 block quadrants + 4 context quadrants (each an L of one side's half, the corner block
  // and the adjoining side's half: about half the radius of a whole side); low = 2 block halves + 1 context chunk
  function chunkFor(l) {
    const cx = (l.x0 + l.x1) / 2, cz = (l.z0 + l.z1) / 2;
    if (Q === 0) return l.context ? 'c' : 'q' + (cx > 0 ? 'E' : 'W');
    return (l.context ? 'c' : 'q') + (cx > 0 ? 'E' : 'W') + (cz > 0 ? 'S' : 'N');
  }
  /** front-frame distance of a side-local point from the front line (0 at the facade, D at the back) */
  const depthOf = (S, s, a) => { const x = s.f.X(a, 0), z = s.f.Z(a, 0); return -((x - S.fr.ox) * S.fr.nx + (z - S.fr.oz) * S.fr.nz); };

  // ---------- plain side / back wall (party, open, back) ----------
  // An exposed side gets one deliberate treatment, never scattered windows:
  //  * 'court'  light-court / rear windows on a regular column grid, aligned to the storeys (whole columns may be blind)
  //  * 'blank'  a blank party wall: ghost sign, the silhouette of a demolished neighbour, bricked-up openings, soot
  //  * 'clere'  (industrial) a clerestory band of steel sash under the eave
  function plainSide(S, s, o = {}) {
    const { y0, det, r } = S, f = s.f, top = o.top ?? s.top;
    const wmk = s.wallMk || S.wall, wc = s.wallC || S.wallC;
    const isOpen = s.role === 'open' || s.role === 'street';
    const inGap = a => (s.gaps || []).some(([p, q]) => a > p + 0.6 && a < q - 0.6);
    const hasGap = !isOpen && (s.gaps || []).length > 0;
    const exposedFrom = isOpen || hasGap ? y0 : Math.max(y0, s.nbH);
    const expAt = a => isOpen || inGap(a) ? y0 : Math.max(y0, s.nbH);
    const expH = top - exposedFrom, brick = wmk.startsWith('brick');
    const holes = [];
    let mode = 'none';
    if (o.clerestory && expH > 2.4) mode = 'clere';
    else if (o.floors && o.floors.length && expH > 2.6) {
      // a wall standing fully in the open (no neighbour, seen across a lot or the park) always gets windows;
      // only party walls rising above a lower neighbour may stay blank (ghost sign, bricked-up openings)
      if (s.role === 'back' || !brick || isOpen) mode = 'court';
      else mode = r.next() < 0.3 ? 'court' : 'blank';
    } else if (expH > 3) mode = 'blank';
    s.mode = mode;
    // regular columns, kept clear of the front and back corners
    const spacing = o.spacing || 3.4;
    const nCol = Math.max(1, Math.floor((s.len - 1.6) / spacing)), step = (s.len - 1.6) / nCol;
    const cols = [];
    for (let i = 0; i < nCol; i++) {
      const ac = 0.8 + step * (i + 0.5);
      if (s.idx === 2) { if (ac < 1.2 || ac > s.len - 1.2) continue; }
      else { const dd = depthOf(S, s, ac); if (dd < 1.4 || dd > S.D - 0.9) continue; }
      cols.push(ac);
    }
    const floorsUp = (o.floors || []).filter(fy => fy + 0.9 > exposedFrom + 0.3 && fy + 0.9 + o.winH < top - 0.4);
    const upAt = (fy, ac) => fy + 0.9 > expAt(ac) + 0.3;
    if (mode === 'court' && cols.length) {
      const blind = cols.length > 2 ? new Set(cols.filter(() => r.next() < 0.2)) : new Set();
      const use = o.use || 'home', w = o.winW;
      for (const fy of floorsUp) for (const ac of cols) {
        if (blind.has(ac) || !upAt(fy, ac)) continue;
        const [cell, lit] = pickCell(r, use);
        holes.push(windowUnit({ f, a0: ac - w / 2, a1: ac + w / 2, y0: fy + 0.9, y1: fy + 0.9 + o.winH, r: S.flat ? 0.12 : o.reveal || 0.18, wall: wmk, wc, head: S.flat ? 'none' : o.head || 'lintel', sill: S.flat ? 'none' : o.sill || 'stone', frame: S.flat ? 'none' : o.frame || 'steel', cols: 2, rows: 3, cell, lit, flat: S.flat, det: Math.min(det, 1), trimC: S.trimC, sashC: S.accentC, steelC: S.steelC, casing: o.casing }));
      }
    } else if (mode === 'blank' && brick && isOpen && floorsUp.length && cols.length && (det >= 1 || S.flat)) {
      // bricked-up openings of an older use, aligned to the grid on one storey
      const fy = floorsUp[Math.floor(r.next() * floorsUp.length)], w = o.winW || 1.2, h = Math.min(o.winH || 2, 2.2);
      if (r.next() < 0.55) for (const ac of cols) {
        const hb = { a0: ac - w / 2, a1: ac + w / 2, y0: fy + 0.9, y1: fy + 0.9 + h };
        holes.push(hb);
        const wb = B(wmk);
        q4(wb, f, [[hb.a0, hb.y0, 0], [hb.a0, hb.y0, -0.07], [hb.a0, hb.y1, -0.07], [hb.a0, hb.y1, 0]], [1, 0, 0], uvS(f), wc, [0.9, 0.7, 0.7, 0.9]);
        q4(wb, f, [[hb.a1, hb.y0, 0], [hb.a1, hb.y0, -0.07], [hb.a1, hb.y1, -0.07], [hb.a1, hb.y1, 0]], [-1, 0, 0], uvS(f), wc, [0.9, 0.7, 0.7, 0.9]);
        q4(wb, f, [[hb.a0, hb.y1, 0], [hb.a1, hb.y1, 0], [hb.a1, hb.y1, -0.07], [hb.a0, hb.y1, -0.07]], [0, -1, 0], uvH(f), wc, 0.6);
        rect(wb, f, hb.a0, hb.a1, hb.y0, hb.y1, -0.07, mulC(wc, 0.86), 0.9);
        rect(wb, f, hb.a0 - 0.06, hb.a1 + 0.06, hb.y1, hb.y1 + 0.24, 0.01, mulC(wc, 0.92), 1, false, true); // soldier head
        box(B('concrete'), f, hb.a0 - 0.06, hb.a1 + 0.06, hb.y0 - 0.08, hb.y0, -0.03, 0.05, ONE, FF | FT | FD | FL | FR);
      }
    } else if (mode === 'clere') {
      const cy0 = Math.max(exposedFrom + 0.6, top - 2.0), cy1 = top - 0.45;
      if (cy1 - cy0 > 0.8) for (const ac of cols.length ? cols : [s.len / 2]) {
        if (cy0 < expAt(ac) + 0.3) continue;
        if (expAt(ac) <= y0 + 0.01 && cy0 > y0 + 3.2) { // exposed to the ground: barred steel sash below the clerestory
          const [c2, l2] = pickCell(r, 'shop'), gw = Math.min(1.8, step - 0.8);
          if (gw > 0.9) { holes.push(windowUnit({ f, a0: ac - gw / 2, a1: ac + gw / 2, y0: y0 + 1.1, y1: y0 + 2.6, r: 0.12, wall: wmk, wc, head: brick ? 'soldier' : 'steel', sill: wmk === 'corrugated' ? 'metal' : 'stone', frame: 'steel', cols: 3, rows: 3, cell: c2, lit: l2, flat: S.flat, det: Math.min(det, 1), steelC: S.steelC })); if (det >= 1) bars(f, ac - gw / 2, ac + gw / 2, y0 + 1.1, y0 + 2.6); }
        }
        const w = Math.min(2.0, step - 0.6), [cell, lit] = pickCell(r, 'dark');
        if (w > 0.8) holes.push(windowUnit({ f, a0: ac - w / 2, a1: ac + w / 2, y0: cy0, y1: cy1, r: 0.12, wall: wmk, wc, head: brick ? 'soldier' : 'none', sill: wmk === 'corrugated' ? 'metal' : 'stone', frame: 'steel', cols: 4, rows: 2, cell, lit, flat: S.flat, det: Math.min(det, 1), steelC: S.steelC }));
      }
    }
    cur.y0 = y0; cur.top = 0;
    const base = o.plinth;
    if (base) { wallHoles(B(base.mk), f, 0, s.len, y0 - 0.03, base.top, holes, base.c, 0, [y0 + 1.4]); }
    wallHoles(B(wmk), f, 0, s.len, base ? base.top : y0 - 0.03, top, holes, wc, 0, [y0 + 1.4, top - 0.8]);
    // metal flashing where no parapet coping caps the wall (industrial sides under a curved or sawtooth roof)
    if (o.flash) box(B('metalDark'), f, -0.02, s.len + 0.02, top, top + 0.1, -0.12, 0.06, S.steelC || ONE, FF | FT | FD | FL | FR);
    if (mode === 'blank' && brick && (det >= 1 || S.flat) && Q >= 1) {
      // silhouette of a demolished neighbour: darker, cleaner brick in the shape of its wall and gable
      if (isOpen && r.next() < 0.6) {
        const a0 = r.range(0, s.len * 0.2), a1 = r.range(s.len * 0.65, s.len), yE = Math.min(top - 1.6, y0 + r.range(4.5, 8.5));
        if (yE > y0 + 3 && a1 - a0 > 4) {
          const sc = mixC(mulC(wc, 0.78), linC('#6a5a50'), 0.12), wb = B(wmk), gh = Math.min((a1 - a0) * 0.22, top - 0.8 - yE);
          rect(wb, f, a0, a1, Math.max(y0, exposedFrom), yE, 0.008, sc, 1);
          if (gh > 0.6) { const ids = [[a0, yE], [a1, yE], [(a0 + a1) / 2, yE + gh]].map(p => V(wb, f, p[0], p[1], 0.008, 0, 0, 1, f.u0 + p[0], p[1], sc, 1)); wb.t(ids[0], ids[1], ids[2]); }
        }
      }
      // ghost sign
      if (r.next() < 0.85) {
        const c = SC[GHOSTS[ghostN++ % GHOSTS.length]];
        const yHi = top - 1.0, yLo = Math.max(isOpen ? y0 + 3.5 : s.nbH + 0.8, y0 + 3);
        const hMax = Math.min(yHi - yLo, 5.5), wMax = Math.min(s.len - 2, 16);
        if (hMax > 1.6 && wMax > 4) {
          let w = wMax * r.range(0.7, 1), h = w / c.aspect;
          if (h > hMax) { h = hMax; w = h * c.aspect; }
          const ac = s.len / 2 + r.range(-0.15, 0.15) * (s.len - w), yc = yHi - h / 2 - r.range(0, Math.max(0, hMax - h));
          signQuad(B('ghost'), f, ac - w / 2, ac + w / 2, yc - h / 2, yc + h / 2, 0.012, c);
        }
      }
    }
    if (!S.flat && det >= 1) {
      // soot from the coping, salt and splash at the base
      const n = Math.floor(s.len / 4);
      for (let i = 0; i < n; i++) if (r.next() < 0.6) { const ac = r.range(0.5, s.len - 1.5), w = r.range(0.8, 2.2), h = r.range(1.2, Math.min(4, expH - 0.5)); if (h > 0.6 && freeAt(ac, ac + w, holes, top - h / 2).length === 1) decal(f, ac, ac + w, top - h, top - 0.05, 0.016, 'soot', r); }
      if (exposedFrom <= y0 + 0.1) for (let a = 0.3; a < s.len - 1; a += r.range(2.5, 5)) { const w = r.range(1.2, 3); decal(f, a, Math.min(s.len - 0.1, a + w), y0, y0 + r.range(0.5, 1.0), 0.016, r.next() < 0.7 ? 'splash' : 'salt', r); }
    }
    return holes;
  }

  // lot.entry (layout): the main door is centred on it, so pedestrians enter where the door is drawn.
  // Returns its position along facade f, or null; ENTRY_LOG records where each door actually landed.
  const ENTRY_LOG = [];
  const entryA = (S, f) => S.lot.entry ? (S.lot.entry.x - f.ox) * f.tx + (S.lot.entry.z - f.oz) * f.tz : null;
  const logEntry = (S, ea, dc) => { if (ea !== null) ENTRY_LOG.push({ lot: S.lot.id, arch: S.lot.arch, err: Math.abs(dc - ea) }); };

  // ---------- VICTORIAN ----------
  function victorian(S) {
    const { fr: f, W, y0, yb, roofY, det, r } = S, n = S.n;
    const sid = B('woodSiding'), tm = B('trim'), wc = S.wallC, tc = S.trimC;
    const ew = 1.6, bp = MAX_PROJ - 0.32;   // bay 0.58 m + its cornice (0.28 m, ends turned 45°) stays ≤ 0.87 m of the 0.9 m limit
    const ea = entryA(S, f);
    const e0 = ea !== null ? Math.max(0.32, Math.min(W - 0.32 - ew, ea - ew / 2)) : S.entryLeft ? 0.32 : W - 0.32 - ew, e1 = e0 + ew;
    logEntry(S, ea, (e0 + e1) / 2);
    // bays: one per free run beside the entry wide enough for one (a double lot gets two), the wider run first
    const bays = [];
    {
      const runs = [[0.3, e0 - 0.35], [e1 + 0.35, W - 0.3]].filter(([p, q]) => q - p > 2.0).sort((a, b) => (b[1] - b[0]) - (a[1] - a[0]));
      // a double lot with a side entry has one long run: it takes both bays, one at each end
      if (W > 9.5 && runs.length && runs[0][1] - runs[0][0] >= 6.8 && (runs.length < 2 || runs[1][1] - runs[1][0] < 2.6)) { const [p, q] = runs[0]; bays.push([p + 0.05, p + 3.05], [q - 3.05, q - 0.05]); runs.length = 0; }
      for (const [p, q] of runs.slice(0, W > 9.5 ? 2 : 1)) {
        const bw = Math.min(3.0, q - p), c = W > 9.5 ? (q - p > 3.6 ? (p < e0 ? p + 0.05 + bw / 2 : q - 0.05 - bw / 2) : (p + q) / 2) : (p + q) / 2;
        bays.push([c - bw / 2, c + bw / 2]);
      }
      bays.sort((a, b) => a[0] - b[0]);
    }
    const entryTop = yb + 2.75, dr = S.garage ? 3.5 : 1.9;
    cur.y0 = y0; cur.top = roofY - 0.45;
    const holesP = [], holesS = [];
    // entry opening (spans plinth and first storey)
    holesP.push({ a0: e0, a1: e1, y0: y0 - 0.1, y1: entryTop }); holesS.push({ a0: e0, a1: e1, y0: y0 - 0.1, y1: entryTop });
    // garage door under the bay
    if (S.garage && bays.length) {
      const [b0, b1] = bays[0], gw = Math.min(2.6, b1 - b0 - 0.2), gc = (b0 + b1) / 2;
      holesP.push(rollupUnit({ f, a0: gc - gw / 2, a1: gc + gw / 2, y0, h: 2.25, wall: 'stucco', wc: S.plinthC, doorC: rel('metalPaint', r.pick(['#ddd8c8', '#c8c0aa', '#a8a8a2'])), det }));
    }
    // wall windows above the entry and beside the bays
    const flatWins = [];
    for (let s = 1; s < n; s++) flatWins.push([(e0 + e1) / 2, yb + s * VIC_STOREY]);
    const freeRuns = [];
    {
      const occ = [[e0, e1], ...bays].sort((a, b) => a[0] - b[0]);
      let a = 0; for (const [p, q] of occ) { if (p - a > 1.5) freeRuns.push([a, p]); a = Math.max(a, q); }
      if (W - a > 1.5) freeRuns.push([a, W]);
      for (const [p, q] of freeRuns) for (let s = 0; s < n; s++) flatWins.push([(p + q) / 2, yb + s * VIC_STOREY]);
    }
    for (const [ac, ys] of flatWins) {
      const [cell, lit] = pickCell(r, 'home');
      holesS.push(windowUnit({ f, a0: ac - 0.45, a1: ac + 0.45, y0: ys + 0.75, y1: ys + 2.65, r: 0.13, wall: 'woodSiding', wc, head: 'hood', sill: 'wood', frame: 'sash', cols: r.chance(0.5) ? 2 : 1, cell, lit, flat: S.flat, det, trimC: tc, sashC: S.accentC, casing: true }));
    }
    // front walls
    wallHoles(B('stucco'), f, 0, W, y0 - 0.03, yb, holesP, S.plinthC, 0, [y0 + 1.0]);
    wallHoles(sid, f, 0, W, yb, S.top, holesS, wc, 0, [roofY - 1.75, roofY - 0.45]);
    // plinth cap and storey belts (trim)
    for (const [p, q] of freeAt(0, W, holesP, yb - 0.01)) box(tm, f, p, q, yb - 0.08, yb + 0.06, 0, 0.06, tc, FF | FT | FD | FL | FR);
    for (let s = 1; s < n; s++) for (const [p, q] of freeAt(0, W, holesS, yb + s * VIC_STOREY)) box(tm, f, p, q, yb + s * VIC_STOREY - 0.07, yb + s * VIC_STOREY + 0.07, 0, 0.035, tc, FF | FT | FD);
    // corner boards
    for (const x of [0, W - 0.16]) box(tm, f, x, x + 0.16, yb, roofY - 0.45, 0, 0.03, tc, FF | FL | FR);
    // plinth vents
    if (det >= 1) for (const [p, q] of freeAt(0, W, holesP, y0 + 0.5)) if (q - p > 1.2) box(B('metalDark'), f, (p + q) / 2 - 0.25, (p + q) / 2 + 0.25, y0 + 0.4, y0 + 0.62, -0.02, 0.01, ONE, FF);

    // ---- entry recess, stair, door ----
    {
      const sideMk = 'woodSiding';
      for (const [x, nA] of [[e0, 1], [e1, -1]]) {
        q4(B('stucco'), f, [[x, y0, 0], [x, y0, -dr], [x, yb, -dr], [x, yb, 0]], [nA, 0, 0], uvS(f), S.plinthC, [0.85, 0.55, 0.55, 0.85]);
        q4(B(sideMk), f, [[x, yb, 0], [x, yb, -dr], [x, entryTop, -dr], [x, entryTop, 0]], [nA, 0, 0], uvS(f), wc, [0.85, 0.5, 0.5, 0.85]);
      }
      q4(tm, f, [[e0, entryTop, 0], [e1, entryTop, 0], [e1, entryTop, -dr], [e0, entryTop, -dr]], [0, -1, 0], uvH(f), tc, [0.6, 0.6, 0.35, 0.35]);
      // back wall with door + transom
      const [cell, lit] = pickCell(r, 'home');
      const dw = 1.0, dc = (e0 + e1) / 2;
      const dh = doorUnit({ f: f.rot(0, -dr, 0), a0: dc - dw / 2, a1: dc + dw / 2, y0: yb, h: 2.2, r: 0.08, wall: sideMk, wc, kind: 'wood', glazed: true, doorC: S.doorC, transom: true, cell, lit: Math.max(lit, 0.5), flat: S.flat, det, trimC: tc });
      wallHoles(B(sideMk), f.rot(0, -dr, 0), e0, e1, yb, entryTop, [dh], mulC(wc, 0.8));
      // stair: steps rise from the sidewalk to the landing, inside the recess (≤ 0.6 m beyond the facade)
      const rise = yb - y0, ns = Math.max(5, Math.round(rise / 0.19)), dFront = 0.55, dLand = -(dr - 1.0);
      const tread = (dFront - dLand) / ns, stC = mulC(S.plinthC, 1.05);
      curPart = 'stoop';
      const stairMk = 'concrete';
      for (let k = 0; k < ns; k++) {
        const yT = y0 + (k + 1) * rise / (ns + 0), dA = dFront - (k + 1) * tread, dB = dFront - k * tread;
        if (k === ns - 1) break;
        box(B(stairMk), f, e0 + 0.02, e1 - 0.02, y0, yT, dA, dB, stC, FF | FT | (dB > 0 ? FL | FR : 0));
        if (det >= 2) box(B(stairMk), f, e0 + 0.02, e1 - 0.02, yT - 0.03, yT, dB, dB + 0.03, stC, FF | FD);
      }
      box(B(stairMk), f, e0 + 0.02, e1 - 0.02, y0, yb, -dr, dLand + tread, stC, FT | FF);
      // iron handrails both sides
      if (det >= 1) {
        const md = B('metalDark'), hc = mulC(ONE, 0.9);
        for (const x of [e0 + 0.1, e1 - 0.1]) {
          const P0 = [f.X(x, dFront - 0.05), y0 + 0.95, f.Z(x, dFront - 0.05)], P1 = [f.X(x, dLand), yb + 0.92, f.Z(x, dLand)];
          beam(md, P0, P1, 0.04, 0.04, hc);
          beam(md, [P0[0], y0, P0[2]], [P0[0], P0[1] + 0.05, P0[2]], 0.05, 0.05, hc, 1, true);
          if (det >= 2) for (let k = 1; k < ns; k++) {
            const t = k / ns, dd = dFront - 0.05 + (dLand - dFront + 0.05) * t, yy = y0 + rise * t;
            beam(md, [f.X(x, dd), yy, f.Z(x, dd)], [f.X(x, dd), y0 + 0.95 + (yb + 0.92 - y0 - 0.95) * t, f.Z(x, dd)], 0.018, 0.018, hc);
          }
        }
      }
      curPart = null;
      // porch casings and hood
      box(tm, f, e0 - 0.18, e0, yb - 0.08, entryTop + 0.02, 0, 0.05, tc, FF | FL | FR);
      box(tm, f, e1, e1 + 0.18, yb - 0.08, entryTop + 0.02, 0, 0.05, tc, FF | FL | FR);
      box(tm, f, e0 - 0.28, e1 + 0.28, entryTop, entryTop + 0.34, 0, 0.08, tc, FF | FD | FL | FR);
      box(tm, f, e0 - 0.34, e1 + 0.34, entryTop + 0.34, entryTop + 0.42, 0, 0.17, tc, ALL);
      if (det >= 2) for (const x of [e0 - 0.16, e1 + 0.04]) box(tm, f, x, x + 0.12, entryTop - 0.3, entryTop + 0.02, 0, 0.15, tc, FF | FL | FR | FD);
    }

    // ---- bays (three-sided, stacked, wrapped by the cornice) ----
    for (const [b0, b1] of bays) {
      const P = [[b0, 0], [b0 + bp, bp], [b1 - bp, bp], [b1, 0]];
      const yBot = S.garage ? yb : y0;
      for (let k = 0; k < 3; k++) {
        const [pa, pd] = P[k], [qa, qd] = P[k + 1];
        const len = Math.hypot(qa - pa, qd - pd), ang = Math.atan2(qd - pd, qa - pa);
        const bf = f.rot(pa, pd, ang);
        const holes = [];
        const ww = k === 1 ? Math.min(1.0, len - 0.4) : Math.min(0.62, len - 0.3);
        for (let s = 0; s < n; s++) {
          const ys = yb + s * VIC_STOREY, [cell, lit] = pickCell(r, 'home');
          holes.push(windowUnit({ f: bf, a0: len / 2 - ww / 2, a1: len / 2 + ww / 2, y0: ys + 0.75, y1: ys + 2.65, r: 0.1, wall: 'woodSiding', wc, head: 'none', sill: 'wood', frame: 'sash', cols: k === 1 ? 2 : 1, cell, lit, flat: S.flat, det, trimC: tc, sashC: S.accentC, casing: det >= 2 }));
          // panel under each window, storey belt
          if (det >= 2) box(tm, bf, 0.12, len - 0.12, ys + 0.14, ys + 0.55, 0, 0.018, tc, FF | FT | FD | FL | FR);
          box(tm, bf, -0.02, len + 0.02, ys - 0.07, ys + 0.07, 0, 0.04, tc, FF | FT | FD);
          if (det >= 1) box(tm, bf, len / 2 - ww / 2 - 0.12, len / 2 + ww / 2 + 0.12, ys + 2.65, ys + 2.85, 0, 0.05, tc, FF | FT | FD | FL | FR);
        }
        wallHoles(sid, bf, 0, len, yb, roofY - 0.45, holes, wc, 0, [roofY - 1.75]);
        if (!S.garage) {
          wallHoles(B('stucco'), bf, 0, len, y0 - 0.03, yb, [], S.plinthC, 0, [y0 + 1.0]);
          if (!S.flat && det >= 1) { decal(bf, 0.04, len - 0.04, yb - r.range(0.6, 1.0), yb - 0.08, 0.012, 'waterStain', r); decal(bf, 0.04, len - 0.04, y0, y0 + r.range(0.35, 0.6), 0.014, r.next() < 0.6 ? 'splash' : 'salt', r); }
        }
        // cornice around the bay
        vicCornice(S, bf, -0.02, len + 0.02, true);
      }
      // corner posts
      for (const [pa, pd] of P) box(tm, f, pa - 0.07, pa + 0.07, yBot, roofY - 0.45, pd - 0.07, pd + 0.07, tc, FF | FL | FR);
      // bay cap and (garage) soffit with brackets
      const capY = roofY + 0.215;
      hquad(tm, f, [[P[0][0], P[0][1] + 0.02], [P[3][0], P[3][1] + 0.02], [P[2][0], P[2][1]], [P[1][0], P[1][1]]], capY, tc);
      if (S.garage) {
        hquad(tm, f, [[P[0][0], 0], [P[3][0], 0], [P[2][0], P[2][1]], [P[1][0], P[1][1]]], yb, tc, 0.55, true);
        for (const a of [b0 + 0.35, b1 - 0.45]) box(tm, f, a, a + 0.1, yb - 0.6, yb, 0, bp - 0.05, tc, FF | FL | FR | FD);
      }
    }
    // main cornice along the wall outside the bays
    {
      const occ = bays.slice().sort((a, b) => a[0] - b[0]);
      let a = -S.sides[0].ext0 * 0.4;
      for (const [p, q] of occ) { vicCornice(S, f, a, p + 0.02, false); a = q - 0.02; }
      vicCornice(S, f, a, W + S.sides[0].ext1 * 0.4, false);
    }
    // top: pediment or gable
    if (S.gable) {
      const gh = Math.min(2.8, W * 0.36), yE = roofY + 0.21, apex = yE + gh;
      const backF = S.sides[2].f;
      const idsB = [[0, yE], [W, yE], [W / 2, apex]].map(p => V(sid, backF, p[0], p[1], 0, 0, 0, 1, backF.u0 + p[0], p[1], wc, 0.9));
      sid.t(idsB[0], idsB[1], idsB[2]);
      // rake boards and roof planes
      const ov = 0.35;
      for (const sg of [-1, 1]) {
        const ea = sg < 0 ? -ov : W + ov, ey = yE - ov * gh / (W / 2);
        beam(tm, [f.X(ea, 0.18), ey, f.Z(ea, 0.18)], [f.X(W / 2, 0.18), apex + 0.06, f.Z(W / 2, 0.18)], 0.1, 0.24, tc);
        const rb = B('roofTar'), rc = mulC(S.roofC, 0.9);
        const pts = [[ea, ey, 0.3], [W / 2, apex + 0.08, 0.3], [W / 2, apex + 0.08, -S.D - 0.2], [ea, ey, -S.D - 0.2]];
        const nx = -sg * gh / (W / 2), nl = Math.hypot(nx, 1);
        q4(rb, f, pts, [nx / nl, 1 / nl, 0], p => [Math.hypot(p[0] - W / 2, p[1] - apex), f.n0 + p[2]], rc, [0.85, 1, 1, 0.85]);
      }
      // attic window
      const [cell, lit] = pickCell(r, 'home');
      const aw = 0.7, ay = yE + 0.35, ah = Math.min(1.2, gh - 0.9);
      let hole = null;
      if (ah > 0.6) {
        const h = hole = windowUnit({ f, a0: W / 2 - aw / 2, a1: W / 2 + aw / 2, y0: ay, y1: ay + ah, rise: aw / 2, r: 0.1, wall: 'woodSiding', wc, head: 'none', sill: 'wood', frame: 'sash', cols: 1, cell, lit, flat: S.flat, det, trimC: tc, sashC: S.accentC });
        // patch the triangle behind the window: the gable is one triangle, so carve with a trim surround instead
        box(tm, f, h.a0 - 0.12, h.a1 + 0.12, h.y0 - 0.14, h.y0 - 0.02, 0, 0.06, tc, FF | FT | FD | FL | FR);
      }
      gableWall(sid, f, W, yE, apex, hole, wc);
    } else if (S.pediment && det >= 1) {
      const pw = Math.min(2.8, W * 0.4), ph = 0.65, yP = roofY + 0.21, ac = W / 2;
      const ids = [[ac - pw / 2, yP], [ac + pw / 2, yP], [ac, yP + ph]].map(p => V(tm, f, p[0], p[1], 0.05, 0, 0, 1, f.u0 + p[0], p[1], tc, 1));
      tm.t(ids[0], ids[1], ids[2]);
      for (const sg of [-1, 1]) beam(tm, [f.X(ac + sg * (pw / 2 + 0.1), 0.12), yP - 0.03, f.Z(ac + sg * (pw / 2 + 0.1), 0.12)], [f.X(ac, 0.12), yP + ph + 0.06, f.Z(ac, 0.12)], 0.12, 0.12, tc);
    }
    // soot under the cornice, water stains under bay windows
    if (!S.flat && det >= 1) {
      for (const [p, q] of freeRuns) decal(f, p + 0.1, q - 0.1, roofY - 1.6, roofY - 0.45, 0.04, 'soot', r);
      decal(f, 0.05, W - 0.05, y0, y0 + 0.7, 0.012, 'splash', r);
      // the stucco plinth weathers hardest: rain streaks from the cap, salt bloom at the sidewalk
      for (const [p, q] of freeAt(0, W, holesP, y0 + 0.6)) if (q - p > 0.8) {
        decal(f, p + 0.05, q - 0.05, yb - r.range(0.7, 1.1), yb - 0.08, 0.014, 'waterStain', r);
        if (r.next() < 0.6) decal(f, p + 0.05, Math.min(q - 0.05, p + r.range(1, 2.5)), y0, y0 + r.range(0.3, 0.55), 0.016, 'salt', r);
      }
    }
    // sides, back, roof
    const floors = []; for (let s = 0; s < n; s++) floors.push(yb + s * VIC_STOREY - 0.15);
    for (const s of S.sides.slice(1)) {
      s.top = S.gable ? roofY + 0.21 : S.top;
      plainSide(S, s, { floors, winW: 0.9, winH: 1.9, head: 'hood', sill: 'wood', frame: 'sash', casing: true, use: 'home', reveal: 0.12, spacing: 3.6, plinth: { mk: 'stucco', top: yb, c: S.plinthC } });
    }
    if (S.gable) {
      for (const s of [S.sides[1], S.sides[3]]) s.noCoping = true;
      S.sides[2].noCoping = true;
    } else {
      roofFlat(S, roofY + 0.1, S.roofMk);
      S.sides[0].top = S.top;
      parapets(S, roofY + 0.1, 'trim', tc);
      if (DETAIL) {
        // chimney against a side wall, vent stacks, the odd TV antenna (2000)
        const ch = B('brickRed'), cc = mulC([1, 0.95, 0.92], r.range(0.8, 1));
        const ca = r.chance(0.5) ? 0.9 : W - 0.9, cd = -r.range(4, S.D - 4), chH = r.range(1.2, 2.0);
        box(ch, f, ca - 0.35, ca + 0.35, roofY, S.top + chH, cd - 0.5, cd + 0.5, cc, FF | FB | FL | FR);
        box(B('concrete'), f, ca - 0.42, ca + 0.42, S.top + chH, S.top + chH + 0.1, cd - 0.57, cd + 0.57, ONE, ALL);
        if (det >= 1) for (const dd of [-0.22, 0.22]) cylY(B('metalDark'), f.X(ca, cd + dd), S.top + chH + 0.1, f.Z(ca, cd + dd), 0.08, 0.3, 6, ONE, true);
        if (det >= 1 && r.chance(0.45)) {
          const aa = W / 2 + r.range(-1.5, 1.5), ad = -r.range(3, 6), md = B('metalDark');
          const base = [f.X(aa, ad), roofY + 0.1, f.Z(aa, ad)], tip = [base[0], roofY + 3.2, base[2]];
          beam(md, base, tip, 0.04, 0.04, ONE);
          for (let k = 0; k < 4; k++) { const y = roofY + 2.0 + k * 0.32, hw = 0.9 - k * 0.15; beam(md, [f.X(aa - hw, ad), y, f.Z(aa - hw, ad)], [f.X(aa + hw, ad), y, f.Z(aa + hw, ad)], 0.02, 0.02, ONE); }
        }
        roofItems(S, roofY + 0.1, det >= 2 ? 3 : 1, ['vent', 'vent', 'skylight', 'hatch'], r);
      }
    }
  }
  /** triangular gable wall (siding) with an optional rectangular hole */
  function gableWall(bk, f, W, yE, apex, h, c) {
    const xl = y => (W / 2) * (y - yE) / (apex - yE), xr = y => W - xl(y);
    const band = (ya, yb, la, lb, ra, rb) => q4(bk, f, [[la, ya, 0], [ra, ya, 0], [rb, yb, 0], [lb, yb, 0]], [0, 0, 1], uvF(f), c, 1);
    if (!h) { const ids = [[0, yE], [W, yE], [W / 2, apex]].map(p => V(bk, f, p[0], p[1], 0, 0, 0, 1, f.u0 + p[0], p[1], c, 1)); bk.t(ids[0], ids[1], ids[2]); return; }
    band(yE, h.y0, xl(yE), xl(h.y0), xr(yE), xr(h.y0));
    band(h.y0, h.y1, xl(h.y0), xl(h.y1), h.a0, h.a0);
    band(h.y0, h.y1, h.a1, h.a1, xr(h.y0), xr(h.y1));
    const ids = [[xl(h.y1), h.y1], [xr(h.y1), h.y1], [W / 2, apex]].map(p => V(bk, f, p[0], p[1], 0, 0, 0, 1, f.u0 + p[0], p[1], c, 1));
    bk.t(ids[0], ids[1], ids[2]);
  }
  function vicCornice(S, f, a0, a1, onBay) {
    const { roofY, det, trimC: tc } = S, tm = B('trim');
    if (a1 - a0 < 0.05) return;
    box(tm, f, a0, a1, roofY - 0.45, roofY - 0.05, 0, 0.03, tc, FF | FD);
    if (det >= 1) { const n = Math.max(1, Math.round((a1 - a0) / 0.62)); for (let i = 0; i <= n; i++) { if (onBay && (i === 0 || i === n)) continue; const x = a0 + (a1 - a0) * i / n; box(tm, f, Math.max(a0, x - 0.05), Math.min(a1, x + 0.05), roofY - 0.42, roofY - 0.05, 0.03, onBay ? 0.2 : 0.34, tc, FF | FL | FR | FD, 0.95); } }
    const pc = onBay ? 0.24 : 0.4;
    box(tm, f, a0 - (onBay ? 0.1 : 0), a1 + (onBay ? 0.1 : 0), roofY - 0.05, roofY + 0.15, 0, pc, tc, ALL);
    box(tm, f, a0 - (onBay ? 0.12 : 0), a1 + (onBay ? 0.12 : 0), roofY + 0.15, roofY + 0.215, 0, pc + 0.04, tc, FF | FT | FD | FL | FR);
  }

  // ---------- LOFT ----------
  function loftFacade(S, s) {
    const { y0, det, r } = S, f = s.f, len = s.len, front = s.role === 'front';
    const gTop = y0 + S.gH, roofY = S.roofY, top = S.top, n = S.n, U = S.uH;
    const wmk = S.wall, wb = B(wmk), wc = S.wallC;
    const corniceY = roofY - 0.15;
    cur.y0 = y0; cur.top = corniceY;
    const holes = [];
    const nb = Math.max(1, Math.round(len / S.bayW)), bw = len / nb;
    const pwE = 0.75, pw = 0.55;
    const pil = []; for (let i = 0; i <= nb; i++) { const a = i * bw; pil.push(i === 0 ? [0, pwE] : i === nb ? [len - pwE, len] : [a - pw / 2, a + pw / 2]); }
    const inner = i => [pil[i][1] + 0.25, pil[i + 1][0] - 0.25];
    // one window grid per bay, shared by the upper floors and the ground-floor glazing below them
    const bayWins = i => {
      const [ia0, ia1] = inner(i), iw = ia1 - ia0;
      const k = Math.max(1, Math.min(S.winPerBay, Math.floor((iw + 0.5) / (S.winW + 0.5))));
      const w = Math.min(S.winW, (iw - (k - 1) * 0.5) / k), gap = k > 1 ? (iw - k * w) / (k - 1) : 0;
      const out = []; for (let j = 0; j < k; j++) { const a0 = k === 1 ? (ia0 + ia1) / 2 - w / 2 : ia0 + j * (w + gap); out.push([a0, a0 + w]); }
      return out;
    };
    // ground floor bay types
    const types = new Array(nb).fill(S.groundStyle === 'store' ? 'store' : 'glaze');
    if (S.groundStyle === 'mixed') for (let i = 0; i < nb; i++) types[i] = i % 2 ? 'store' : 'glaze';
    const ea = front ? entryA(S, f) : null;
    if (front) {
      // the entry bay is the one holding lot.entry; the door slides within it onto lot.entry
      const ei = ea !== null ? Math.max(0, Math.min(nb - 1, Math.floor(ea / bw))) : nb === 1 ? 0 : r.chance(0.5) ? 0 : nb - 1;
      types[ei] = 'entry';
      // lot.entry near a pilaster: slide that pilaster (all storeys, so the grid stays aligned) to make room for the door
      if (ea !== null) {
        const [ia0, ia1] = inner(ei), half = (ia1 - ia0 > 3.2 ? 1.8 : 1.1) / 2 + 0.4;
        if (ea - half < ia0 && ei > 0) { const d = ia0 - (ea - half); pil[ei] = [pil[ei][0] - d, pil[ei][1] - d]; }
        if (ea + half > ia1 && ei < nb - 1) { const d = ea + half - ia1; pil[ei + 1] = [pil[ei + 1][0] + d, pil[ei + 1][1] + d]; }
      }
      if (S.loading && nb >= 2) { let li = ei < nb / 2 ? nb - 1 : 0; if (nb >= 3 && r.chance(0.5) && Math.floor(nb / 2) !== ei) li = Math.floor(nb / 2); types[li] = 'load'; }
      // a driveway in front of this lot: put the loading door on it
      const dw = driveways.find(d => d.lot === S.lot.id);
      if (dw) { const a = (dw.x - f.ox) * f.tx + (dw.z - f.oz) * f.tz; const bi = Math.max(0, Math.min(nb - 1, Math.floor(a / bw))); if (types[bi] !== 'entry') types[bi] = 'load'; }
    } else if (S.loading && nb >= 3 && r.chance(0.4)) types[nb - 1] = 'load';
    const glazeUse = S.use === 'office' ? 'office' : 'shop';
    for (let i = 0; i < nb; i++) {
      const [ia0, ia1] = inner(i), iw = ia1 - ia0, ac = (ia0 + ia1) / 2;
      const t = types[i];
      if (t === 'entry') {
        const dwid = iw > 3.2 ? 1.8 : 1.1, [cell, lit] = pickCell(r, glazeUse);
        const m = Math.min(0.4, Math.max(0, (iw - dwid) / 2)), ac = ea !== null ? Math.max(ia0 + dwid / 2 + m, Math.min(ia1 - dwid / 2 - m, ea)) : (ia0 + ia1) / 2;
        logEntry(S, ea, ac);
        holes.push(doorUnit({ f, a0: ac - dwid / 2, a1: ac + dwid / 2, y0, h: 2.5, r: 0.45, wall: wmk, wc, kind: r.chance(0.6) ? 'glass' : 'metal', doorC: S.doorC || rel('metalPaint', '#3a3a38'), transom: true, cell, lit, flat: S.flat, det, trimC: S.corniceC }));
        // stone surround + canopy sign
        if (det >= 1) {
          box(B('concrete'), f, ac - dwid / 2 - 0.3, ac - dwid / 2, y0, y0 + 3.05, 0, 0.06, S.sillC, FF | FL | FR);
          box(B('concrete'), f, ac + dwid / 2, ac + dwid / 2 + 0.3, y0, y0 + 3.05, 0, 0.06, S.sillC, FF | FL | FR);
          box(B('concrete'), f, ac - dwid / 2 - 0.4, ac + dwid / 2 + 0.4, y0 + 3.05, y0 + 3.4, 0, 0.12, S.sillC, ALL);
        }
        // small windows either side of the door
        for (const sg of [-1, 1]) {
          const x0 = sg < 0 ? ia0 + 0.2 : ac + dwid / 2 + 0.6, x1 = sg < 0 ? ac - dwid / 2 - 0.6 : ia1 - 0.2;
          if (x1 - x0 > 0.9) { const [c2, l2] = pickCell(r, glazeUse); holes.push(windowUnit({ f, a0: x0, a1: x1, y0: y0 + 0.9, y1: y0 + 3.0, r: 0.22, wall: wmk, wc, head: 'steel', sill: 'stone', frame: 'steel', cols: Math.max(1, Math.round((x1 - x0) / 0.55)), rows: 4, cell: c2, lit: l2, flat: S.flat, det, steelC: S.steelC, sillC: S.sillC })); }
        }
      } else if (t === 'load') {
        const lw = Math.min(iw - 0.2, 3.8);
        holes.push(rollupUnit({ f, a0: ac - lw / 2, a1: ac + lw / 2, y0, h: 3.6, wall: wmk, wc, doorC: rel('metalPaint', r.pick(['#a8a8a2', '#8a8e88', '#6a7a6a', '#8a5a3a', '#4a4a4a'])), det }));
        if (det >= 1 && !S.flat && r.chance(0.5)) signBoard(f, ac, y0 + 2.4, 0.42, SC.driveway, 1.0, -0.26);
        if (!S.flat && r.chance(0.35)) decal(f, ac - lw / 2 + 0.2, ac - lw / 2 + 1.6, y0 + 0.4, y0 + 1.6, -0.25, 'tag', r);
      } else if (t === 'store') {
        holes.push(storefrontUnit({ f, a0: ia0 + 0.05, a1: ia1 - 0.05, y0, h: 3.5, wall: wmk, wc, trimC: S.corniceC, entry: iw > 3.5 ? r.pick(['l', 'c', 'r']) : 'none', flat: S.flat, det, seedN: S.lot.seed + i }));
      } else { // tall glazed opening
        const bwins = bayWins(i), span = bwins[bwins.length - 1][1] - bwins[0][0];
        const gw = Math.max(1.4, Math.min(iw - 0.2, span)), rise = S.head === 'arch' ? Math.min(0.6, gw * 0.18) : 0;
        const [cell, lit] = pickCell(r, glazeUse);
        holes.push(windowUnit({ f, a0: ac - gw / 2, a1: ac + gw / 2, y0: y0 + 0.75, y1: y0 + 3.55 + rise, rise, r: 0.25, wall: wmk, wc, head: S.head === 'arch' ? 'arch' : 'steel', sill: 'stone', frame: 'steel', cols: Math.max(2, Math.round(gw / 0.55)), rows: 5, cell, lit, flat: S.flat, det, steelC: S.steelC, sillC: S.sillC, keystone: S.keystone }));
        if (S.bars && det >= 1) bars(f, ac - gw / 2, ac + gw / 2, y0 + 0.75, y0 + 2.9);
      }
    }
    // upper floors
    const sillYs = [];
    for (let fl = 1; fl < n; fl++) {
      const fy = gTop + (fl - 1) * U, sy = fy + 0.85;
      sillYs.push(sy);
      const topFl = fl === n - 1;
      for (let i = 0; i < nb; i++) {
        for (const [a0, a1w] of bayWins(i)) {
          const w = a1w - a0;
          const archW = S.head === 'arch' || (topFl && S.topArch);
          const rise = archW ? (topFl && S.topArch ? Math.min(w * 0.42, 0.7) : 0.3) : 0;
          // keep every head clear of the next sill and of the cornice and pilaster caps
          const room = (topFl ? corniceY - 0.4 : sy + U - 0.35) - sy;
          const hgt = Math.max(1.5, Math.min(2.4 - (topFl && S.topArch ? 0.2 : 0), room - rise));
          const [cell, lit] = pickCell(r, S.use);
          holes.push(windowUnit({ f, a0, a1: a0 + w, y0: sy, y1: sy + hgt + rise, rise, r: S.flat ? 0.16 : 0.22, wall: wmk, wc, head: archW ? 'arch' : S.head, sill: 'stone', frame: 'steel', cols: w > 1.6 ? 4 : w > 1.2 ? 3 : 2, rows: 4, cell, lit, flat: S.flat, det, steelC: S.steelC, sillC: S.sillC, lintelC: S.sillC, keystone: S.keystone && archW }));
          if (!S.flat && det >= 1 && fl < n - 1 && r.next() < 0.35) decal(f, a0 - 0.1, a0 + w + 0.1, sy - r.range(0.6, 1.1), sy - 0.09, 0.012, 'waterStain', r);
        }
      }
    }
    // walls: concrete plinth band, brick above
    wallHoles(B('concrete'), f, 0, len, y0 - 0.03, y0 + 0.6, holes, S.sillC, 0);
    wallHoles(wb, f, 0, len, y0 + 0.6, top, holes, wc, 0, [y0 + 1.4, gTop, corniceY - 1.3, corniceY]);
    const ext0 = s.ext0, ext1 = s.ext1;
    for (const [p, q] of freeAt(0, len, holes, y0 + 0.62)) box(B('concrete'), f, p - (p < 0.01 ? ext0 * 0.05 : 0), q + (q > len - 0.01 ? ext1 * 0.05 : 0), y0 + 0.58, y0 + 0.66, 0, 0.05, S.sillC, FF | FT | FL | FR);
    // pilasters with caps
    for (const [p, q] of pil) {
      // ground-storey piers framing shop glass are cast stone (whitewashed brick read as boards at arm's length)
      const stoneG = S.wall === 'brickPainted' || S.groundStyle !== 'glaze';
      if (stoneG) box(B('concrete'), f, p, q, y0 + 0.66, gTop - 0.05, 0, 0.11, S.sillC, FF | FL | FR);
      box(wb, f, p, q, stoneG ? gTop - 0.05 : y0 + 0.66, corniceY, 0, 0.1, mulC(wc, 0.97), FF | FL | FR);
      if (det >= 1) box(B('concrete'), f, p - 0.05, q + 0.05, corniceY - 0.28, corniceY, 0, 0.15, S.sillC, FF | FL | FR | FD);
    }
    // belt course over the ground floor
    for (const [p, q] of freeAt(0, len, holes, gTop + 0.05)) box(B('concrete'), f, p - (p < 0.01 ? ext0 * 0.07 : 0), q + (q > len - 0.01 ? ext1 * 0.07 : 0), gTop - 0.05, gTop + 0.22, 0, 0.07, S.sillC, FF | FT | FD | FL | FR);
    // cornice
    const e0 = -ext0 * 0.3, e1 = len + ext1 * 0.3;
    if (S.cornice === 'corbel') {
      box(wb, f, e0, e1, corniceY, corniceY + 0.12, 0, 0.06, wc, FF | FD | FL | FR);
      if (det >= 2) for (let a = 0.12; a < len - 0.2; a += 0.32) box(wb, f, a, a + 0.14, corniceY + 0.12, corniceY + 0.3, 0, 0.13, wc, FF | FL | FR | FD);
      else box(wb, f, e0, e1, corniceY + 0.12, corniceY + 0.3, 0, 0.09, mulC(wc, 0.9), FF | FD | FL | FR);
      box(wb, f, e0, e1, corniceY + 0.3, corniceY + 0.42, 0, 0.16, wc, FF | FD | FL | FR);
      box(wb, f, e0, e1, corniceY + 0.42, corniceY + 0.56, 0, 0.25, wc, FF | FD | FT | FL | FR);
      if (S.piers && det >= 1) for (let i = 0; i <= nb; i += (nb > 4 ? 2 : 1)) {
        const [p, q] = pil[i];
        box(wb, f, p, q, corniceY + 0.56, top + 0.35, -0.3, 0.12, wc, FF | FL | FR | FB);
        box(B('concrete'), f, p - 0.05, q + 0.05, top + 0.35, top + 0.45, -0.35, 0.17, ONE, ALL);
      }
    } else if (S.cornice === 'metal') {
      const tm = B('trim'), cc = S.corniceC;
      box(tm, f, e0, e1, corniceY - 0.4, corniceY, 0, 0.04, cc, FF | FD | FL | FR);
      if (det >= 1) for (let i = 0; i <= nb * 2; i++) { const a = Math.min(len - 0.2, Math.max(0.05, i * bw / 2 - 0.09)); box(tm, f, a, a + 0.18, corniceY - 0.55, corniceY + 0.4, 0.04, 0.52, cc, FF | FL | FR | FD); }
      box(tm, f, e0 - 0.1, e1 + 0.1, corniceY + 0.4, corniceY + 0.75, 0, 0.6, cc, ALL);
      box(tm, f, e0 - 0.15, e1 + 0.15, corniceY + 0.75, corniceY + 0.82, 0, 0.66, mulC(cc, 1.05), FF | FT | FD | FL | FR);
    } else {
      box(B('concrete'), f, e0, e1, corniceY, corniceY + 0.3, 0, 0.1, S.sillC, ALL);
    }
    if (front && S.downspout && det >= 1 && !S.flat) { const a = r.chance(0.5) ? pwE / 2 : len - pwE / 2; downspout(f, a, top, y0, 0.16); decal(f, a - 0.4, a + 0.4, top - 3.5, top - 0.4, 0.105, 'waterStain', r); }
    // fire escape, banner, decals (front only)
    let feSpan = null;
    if (front && S.fireEscape && n >= 3 && det >= 1) {
      const cands = []; for (let i = 0; i < nb; i++) if (types[i] !== 'entry') cands.push(i);
      const bi = cands.length ? cands[Math.floor(r.next() * cands.length)] : 0;
      let [a0, a1] = [pil[bi][1] + 0.1, pil[bi + 1][0] - 0.1];
      if (a1 - a0 > 4.6) { const c = (a0 + a1) / 2; a0 = c - 2.3; a1 = c + 2.3; }
      if (a1 - a0 > 2.2) { fireEscape(f, a0, a1, sillYs.map(y => y - 0.08), det, S.flat ? null : r); feSpan = [a0 - 0.3, a1 + 0.3]; }
    }
    if (front && S.name && SC[S.name] && n >= 3) {
      const c = SC[S.name], bh = 1.25;
      // hang it on the stretch of wall the fire escape leaves free
      const run = feSpan ? (feSpan[0] > len - feSpan[1] ? [pwE, feSpan[0]] : [feSpan[1], len - pwE]) : [0, len];
      const bwid = Math.min((run[1] - run[0]) * 0.86, len * 0.62, bh * c.aspect), hb = bwid / c.aspect;
      const yc = gTop + U * (n >= 4 ? 1 : 0) + 3.25 + (U + 0.85 - 3.25) / 2 + 0.1;
      const ac = (run[0] + run[1]) / 2;
      // sagging vinyl: three columns of vertices
      const bk = B('signs'), d = 0.17;
      const cols = [0, 0.5, 1].map(t => ac - bwid / 2 + bwid * t);
      const ids = cols.map((a, k) => [V(bk, f, a, yc - hb / 2 - (k === 1 ? 0.06 : 0), d + (k === 1 ? 0.02 : 0), 0, 0, 1, c.u0 + (c.u1 - c.u0) * k / 2, c.v0, ONE, 1), V(bk, f, a, yc + hb / 2 - (k === 1 ? 0.04 : 0), d + (k === 1 ? 0.02 : 0), 0, 0, 1, c.u0 + (c.u1 - c.u0) * k / 2, c.v1, ONE, 1)]);
      for (let k = 0; k < 2; k++) bk.q(ids[k][0], ids[k + 1][0], ids[k + 1][1], ids[k][1]);
      if (det >= 1) for (const a of [cols[0], cols[2]]) for (const y of [yc - hb / 2 + 0.05, yc + hb / 2 - 0.05]) beam(B('metalDark'), [f.X(a, d), y, f.Z(a, d)], [f.X(a + (a < ac ? -0.25 : 0.25), 0.02), y + 0.1, f.Z(a + (a < ac ? -0.25 : 0.25), 0.02)], 0.012, 0.012, ONE);
    } else if (front && !S.name && !S.flat && S.rs.chance(0.18) && n >= 3) {
      signBoard(f, len / 2, gTop + 0.65 + 0.6, 0.9, SC.lease, Math.min(4, len * 0.4), 0.12, null);
    }
    if (!S.flat && det >= 1) {
      for (const [p, q] of pil) if (r.next() < 0.7) decal(f, p - 0.02, q + 0.02, corniceY - r.range(1.5, 4.5), corniceY - 0.28, 0.112, 'soot', r);
      for (let i = 0; i < nb; i++) if (r.next() < 0.5) { const [ia0, ia1] = inner(i); decal(f, ia0, ia1, corniceY - r.range(0.6, 0.85), corniceY, 0.012, 'soot', r); }
      for (const [p, q] of freeAt(0, len, holes, y0 + 0.4)) if (q - p > 0.6) decal(f, p, q, y0 - 0.02, y0 + r.range(0.6, 1.1), 0.06, 'splash', r);
    }
  }
  function loft(S) {
    const r = S.r;
    for (const s of S.sides) {
      chunk = chunkFor(S.lot);
      if (s.role === 'front' || s.role === 'street') loftFacade(S, s);
      else {
        const floors = []; for (let fl = 1; fl < S.n; fl++) floors.push(S.y0 + S.gH + (fl - 1) * S.uH - 0.05);
        plainSide(S, s, { floors, winW: 1.4, winH: 2.3, head: S.head === 'arch' ? 'lintel' : S.head, sill: 'stone', frame: 'steel', use: S.use, spacing: 3.6 });
      }
    }
    roofFlat(S, S.roofY, S.roofMk);
    parapets(S, S.roofY, 'concrete');
    if (DETAIL && S.det >= 1 && S.n >= 3 && r.chance(0.55) && S.D > 10 && S.W > 8) { // stair / elevator penthouse
      const f = S.fr, pa = r.range(2.5, S.W - 5.5), pd = -r.range(5, S.D - 5), ph = 3.0, wb = B(S.wall), wc = mulC(S.wallC, 0.92);
      cur.y0 = S.roofY; cur.top = 0;
      box(wb, f, pa, pa + 3.2, S.roofY, S.roofY + ph, pd - 3.2, pd, wc, FF | FB | FL | FR);
      box(B('concrete'), f, pa - 0.05, pa + 3.25, S.roofY + ph, S.roofY + ph + 0.12, pd - 3.25, pd + 0.05, ONE, ALL);
      rect(B('metalPaint'), f, pa + 1.1, pa + 2.0, S.roofY, S.roofY + 2.1, 0.01, rel('metalPaint', '#6a6a64'));
    }
    roofItems(S, S.roofY, S.det >= 2 ? Math.min(8, Math.round(3 + S.W / 6)) : S.det >= 1 ? 4 : 1, ['hvac', 'hvac', 'heater', 'vent', 'vent', 'skylight', 'skylight', 'duct', 'hatch'], r);
  }

  // ---------- COMMERCIAL ----------
  function commercialFacade(S, s) {
    const { y0, det, r, rs } = S, f = s.f, len = s.len, front = s.role === 'front';
    const roofY = S.roofY, top = S.top, n = S.n, wmk = S.wall, wb = B(wmk), wc = S.wallC, tc = S.trimC;
    const corniceY = roofY - 0.1;
    cur.y0 = y0; cur.top = corniceY;
    const holes = [];
    // storefront units across the front. A street side (corner lot) is a second facade: the shop glass turns the corner
    // for the front half of the side, then the back half is high display windows with a painted wall sign over them.
    let units = [], backBays = [];
    const nU = Math.max(1, Math.round(len / S.unitW)), uw = len / nU;
    const spans = []; for (let i = 0; i < nU; i++) spans.push([i * uw + (i === 0 ? 0.45 : 0.3), (i + 1) * uw - (i === nU - 1 ? 0.45 : 0.3)]);
    if (front) units = spans;
    else {
      const frontAtStart = depthOf(S, s, 0) < 0.5, ord = frontAtStart ? spans : spans.slice().reverse();
      const nShop = Math.max(1, Math.ceil(nU * 0.5));
      units = ord.slice(0, nShop); backBays = ord.slice(nShop);
    }
    const shopKey = S.name || null;
    // back half of a street side: high steel windows (stock-room light) alternating with painted wall signs
    const wallKeys = shopKey === 'deli' ? ['market', 'deli'] : shopKey ? [shopKey, rs.pick(['market', 'lunch', 'copies'])] : [rs.pick(['market', 'lunch', 'copies', 'hardware'])];
    let signN = 0;
    backBays.forEach(([u0, u1], j) => {
      const iw = u1 - u0, ac = (u0 + u1) / 2;
      const painted = backBays.length === 1 || j % 2 === 1;
      if (painted) {
        const c = SC[wallKeys[signN++ % wallKeys.length]];
        if (!c || (S.flat && Q < 1)) return;
        const hMax = 2.2, ww = Math.min(iw - 0.5, hMax * c.aspect), hh = ww / c.aspect;
        if (hh > 0.5) signQuad(B('signs'), f, ac - ww / 2, ac + ww / 2, y0 + 2.1 - hh / 2 + 0.25, y0 + 2.1 + hh / 2 + 0.25, 0.012, c);
        return;
      }
      if (iw < 2.6) return;
      const ww = Math.min(iw - 0.8, 2.6), [cell, lit] = pickCell(r, 'shop');
      holes.push(windowUnit({ f, a0: ac - ww / 2, a1: ac + ww / 2, y0: y0 + 1.7, y1: y0 + 3.2, r: 0.18, wall: wmk, wc, head: wmk.startsWith('brick') ? 'soldier' : 'lintel', sill: 'stone', frame: 'steel', cols: 4, rows: 2, cell, lit, flat: S.flat, det, steelC: rel('metalDark', '#2b2d30'), lintelC: ONE }));
      if (det >= 1) bars(f, ac - ww / 2, ac + ww / 2, y0 + 1.7, y0 + 3.2);
    });
    // the unit nearest lot.entry has its recessed door centred on it
    const ea = front ? entryA(S, f) : null;
    // lot.entry near a unit edge: move the party pier between units so the door's unit holds it with its reveals
    if (ea !== null) {
      const i = units.findIndex(([u0, u1], k) => ea < u1 + (k < units.length - 1 ? 0.3 : 99));
      if (i >= 0) {
        const ew = units[i][1] - units[i][0] > 5 ? 1.8 : 1.15, n0 = ea - ew / 2 - 0.35, n1 = ea + ew / 2 + 0.35;
        if (n0 < units[i][0] && i > 0 && n0 - 0.6 - units[i - 1][0] > 2.5) { units[i] = [n0, units[i][1]]; units[i - 1] = [units[i - 1][0], n0 - 0.6]; }
        if (n1 > units[i][1] && i < units.length - 1 && units[i + 1][1] - n1 - 0.6 > 2.5) { units[i] = [units[i][0], n1]; units[i + 1] = [n1 + 0.6, units[i + 1][1]]; }
      }
    }
    const mainU = ea === null ? -1 : units.reduce((bi, [u0, u1], i) => { const d = ea < u0 ? u0 - ea : ea > u1 ? ea - u1 : 0, [b0, b1] = units[bi]; return d < (ea < b0 ? b0 - ea : ea > b1 ? ea - b1 : 0) ? i : bi; }, 0);
    units.forEach(([u0, u1], i) => {
      let iw = u1 - u0, entry = !front ? 'none' : iw > 4 ? rs.pick(['c', 'l', 'r']) : rs.pick(['l', 'r']);
      if (i === mainU) { entry = ea; const ew = iw > 5 ? 1.8 : 1.15; logEntry(S, ea, Math.max(u0 + 0.35, Math.min(u1 - 0.35 - ew, ea - ew / 2)) + ew / 2); }
      const neon = shopKey === 'deli' ? ['liquor', 'open'] : shopKey === 'cafe' || shopKey === 'cafe2' ? ['espresso', 'open'] : shopKey === 'market' ? ['open'] : rs.chance(0.3) ? ['open'] : null;
      holes.push(storefrontUnit({ f, a0: u0, a1: u1, y0, h: 3.5, wall: wmk, wc, trimC: tc, entry, flat: S.flat, det, neon: i === 0 || !front ? neon : (rs.chance(0.3) ? ['open'] : null), seedN: S.lot.seed + i }));
      // sign band
      const key = i === 0 && shopKey ? shopKey : (rs.chance(S.flat ? 0.6 : 0.85) ? GENERIC_SHOPS[Math.floor(rs.next() * GENERIC_SHOPS.length)] : null);
      if (key && SC[key]) signBoard(f, (u0 + u1) / 2, y0 + 3.98, 0.6, SC[key], iw - 0.4, 0.02, S.wall === 'stucco' ? null : tc);
      // awning (cafés always)
      const cafe = key === 'cafe' || key === 'cafe2';
      if (cafe || rs.chance(0.5)) {
        const valKey = key === 'cafe' ? 'cafeAwn' : key === 'cafe2' ? 'cafe2Awn' : null;
        awningUnit(f, u0 - 0.08, u1 + 0.08, y0 + 3.45, cafe ? rel('trim', key === 'cafe' ? '#2f4a35' : '#6e2620') : S.awningC, cafe && key === 'cafe' ? rel('trim', '#d6c9aa') : (rs.chance(0.25) ? rel('trim', '#cfc3a6') : null), valKey ? SC[valKey] : null, det);
      }
      // café blade sign
      if (cafe && det >= 1) {
        const ac = i === 0 ? u0 - 0.15 : u1 + 0.15, sf = f.rot(ac, 0, Math.PI / 2), c = SC[key];
        const bwid = 0.8, bh = bwid / c.aspect * 1.0;
        signQuad(B('signs'), sf, 0.08, 0.08 + bwid, y0 + 3.0, y0 + 3.0 + Math.max(0.3, bh), 0.015, c);
        signQuad(B('signs'), sf, 0.08, 0.08 + bwid, y0 + 3.0, y0 + 3.0 + Math.max(0.3, bh), -0.015, c, true);
        box(B('metalDark'), sf, 0, 0.9, y0 + 3.0 + Math.max(0.3, bh) + 0.02, y0 + 3.0 + Math.max(0.3, bh) + 0.06, -0.02, 0.02, ONE, ALL);
      }
    });
    if (front && S.downspout && det >= 1 && !S.flat && n >= 2) downspout(f, r.chance(0.5) ? 0.22 : len - 0.22, top, y0 + COM_G - 0.3, 0.07, false);
    // pier bases and sign-band mouldings
    for (const [p, q] of freeAt(0, len, holes, y0 + 0.2)) box(B('concrete'), f, p, q, y0 - 0.02, y0 + 0.5, 0, 0.04, ONE, FF | FT | FL | FR);
    // cast-stone pier facings between the shop openings (painted brick read as boards at arm's length)
    for (const [p, q] of freeAt(0, len, holes, y0 + 2)) if (q - p < 3) box(B('concrete'), f, p, q, y0 + 0.5, y0 + 3.5, 0, 0.025, mulC(ONE, 1.05), FF | FL | FR);
    box(B('trim'), f, -s.ext0 * 0.15, len + s.ext1 * 0.15, y0 + 3.5, y0 + 3.6, 0, 0.07, tc, FF | FT | FD | FL | FR);
    box(B('trim'), f, -s.ext0 * 0.2, len + s.ext1 * 0.2, y0 + COM_G - 0.12, y0 + COM_G, 0, 0.12, tc, ALL);
    // upper floors
    for (let fl = 1; fl < n; fl++) {
      const fy = y0 + COM_G + (fl - 1) * COM_U, sy = fy + 0.85;
      const sash = S.upperWin === 'sash', w = sash ? 1.0 : 1.4, hgt = sash ? 1.95 : 2.2;
      const nw = Math.max(1, Math.floor((len - 1) / (sash ? 2.1 : 2.6)));
      const step = (len - 1) / nw;
      for (let i = 0; i < nw; i++) {
        const ac = 0.5 + step * (i + 0.5), [cell, lit] = pickCell(r, S.use);
        holes.push(windowUnit({ f, a0: ac - w / 2, a1: ac + w / 2, y0: sy, y1: sy + hgt, r: 0.16, wall: wmk, wc, head: sash ? (S.wall === 'stucco' ? 'hood' : 'lintel') : 'soldier', sill: 'stone', frame: sash ? 'sash' : 'steel', cols: 2, rows: 3, cell, lit, flat: S.flat, det, trimC: S.corniceC, sashC: ONE, steelC: rel('metalDark', '#2b2d30'), lintelC: ONE }));
      }
    }
    wallHoles(wb, f, 0, len, y0 - 0.03, top, holes, wc, 0, [y0 + 1.4, corniceY - 1.3, corniceY]);
    // cornice + parapet shape
    const e0 = -s.ext0 * 0.3, e1 = len + s.ext1 * 0.3, cc = S.corniceC;
    if (S.cornice === 'metal') {
      const tm = B('trim');
      box(tm, f, e0, e1, corniceY - 0.3, corniceY, 0, 0.04, cc, FF | FD | FL | FR);
      if (det >= 1) { const nbk = Math.max(2, Math.round(len / 1.6)); for (let i = 0; i <= nbk; i++) { const a = Math.min(len - 0.16, Math.max(0.02, len * i / nbk - 0.08)); box(tm, f, a, a + 0.16, corniceY - 0.42, corniceY + 0.3, 0.04, 0.42, cc, FF | FL | FR | FD); } }
      box(tm, f, e0 - 0.08, e1 + 0.08, corniceY + 0.3, corniceY + 0.58, 0, 0.5, cc, ALL);
    } else if (S.cornice === 'corbel') {
      box(wb, f, e0, e1, corniceY, corniceY + 0.12, 0, 0.06, wc, FF | FD | FL | FR);
      box(wb, f, e0, e1, corniceY + 0.12, corniceY + 0.26, 0, 0.13, wc, FF | FD | FL | FR);
      box(wb, f, e0, e1, corniceY + 0.26, corniceY + 0.4, 0, 0.2, wc, FF | FD | FT | FL | FR);
    } else {
      box(B('concrete'), f, e0, e1, corniceY + 0.1, corniceY + 0.3, 0, 0.08, ONE, ALL);
    }
    if (front && S.stepped && len > 7) { // raised centre panel: a broken skyline
      const pw = Math.min(len * 0.4, 6), ac = len / 2, ph = 0.7;
      const pholes = [];
      wallHoles(wb, f, ac - pw / 2, ac + pw / 2, top, top + ph, pholes, wc);
      box(wb, f, ac - pw / 2, ac - pw / 2 + 0.01, top, top + ph, -0.3, 0, wc, FL);
      box(wb, f, ac + pw / 2 - 0.01, ac + pw / 2, top, top + ph, -0.3, 0, wc, FR);
      rect(wb, f, ac - pw / 2, ac + pw / 2, top, top + ph, -0.3, mulC(wc, 0.85), 1, true);
      box(B('concrete'), f, ac - pw / 2 - 0.05, ac + pw / 2 + 0.05, top + ph, top + ph + 0.1, -0.35, 0.06, ONE, ALL);
    }
    if (!S.flat && det >= 1) {
      for (let a = 0.2; a < len - 1; a += r.range(1.5, 3.5)) if (r.next() < 0.6) decal(f, a, a + r.range(0.6, 1.5), corniceY - r.range(0.7, 1.4), corniceY - 0.02, 0.012, 'soot', r);
      if (r.chance(0.3)) { const fr2 = freeAt(0, len, holes, y0 + 1); const pick = fr2[Math.floor(r.next() * fr2.length)]; if (pick && pick[1] - pick[0] > 0.5) decal(f, pick[0], pick[1], y0 + 0.5, y0 + 1.6, 0.045, 'tag', r); }
    }
  }
  function commercial(S) {
    const r = S.r;
    for (const s of S.sides) {
      if (s.role === 'front' || s.role === 'street') commercialFacade(S, s);
      else {
        const floors = []; for (let fl = 1; fl < S.n; fl++) floors.push(S.y0 + COM_G + (fl - 1) * COM_U - 0.05);
        plainSide(S, s, { floors, winW: 1.0, winH: 1.9, head: 'lintel', sill: 'stone', frame: S.upperWin, use: 'home', spacing: 3.4 });
      }
    }
    roofFlat(S, S.roofY, S.roofMk);
    parapets(S, S.roofY, 'concrete');
    roofItems(S, S.roofY, S.det >= 2 ? 4 : S.det >= 1 ? 3 : 1, ['hvac', 'vent', 'vent', 'heater', 'skylight', 'hatch'], r);
  }

  // ---------- INDUSTRIAL ----------
  function industrialFacade(S, s) {
    const { y0, det, r } = S, f = s.f, len = s.len, front = s.role === 'front';
    const H = S.H, eave = y0 + H, wmk = S.wall, wb = B(wmk), wc = S.wallC;
    const plinthTop = wmk === 'corrugated' ? y0 + 1.0 : y0 + 0.5;
    cur.y0 = y0; cur.top = 0;
    const holes = [];
    const doorH = H >= 6.6 ? 4.2 : 3.6, doorW = doorH >= 4.2 ? 4.2 : 3.6;
    const doors = [];
    if (front) {
      const dw = driveways.find(d => d.lot === S.lot.id);
      const ea = entryA(S, f);
      if (dw) doors.push((dw.x - f.ox) * f.tx + (dw.z - f.oz) * f.tz);
      else {
        // keep the roll-up clear of the personnel door at lot.entry
        let a = len * r.range(0.3, 0.6);
        if (ea !== null && Math.abs(a - ea) < doorW / 2 + 1.4) { const lo = ea - doorW / 2 - 1.4, hi = ea + doorW / 2 + 1.4; a = lo - 0.6 > doorW / 2 && (ea > len / 2 || hi + doorW / 2 > len - 0.6) ? lo : hi; }
        doors.push(a);
      }
      if (len > 15 && r.chance(0.6)) { const a2 = doors[0] < len / 2 ? doors[0] + doorW + r.range(1.2, 3) : doors[0] - doorW - r.range(1.2, 3); if (a2 - doorW / 2 > 0.8 && a2 + doorW / 2 < len - 0.8 && (ea === null || Math.abs(a2 - ea) > doorW / 2 + 1.4)) doors.push(a2); }
    }
    for (const ac of doors) {
      const a0 = Math.max(0.6, Math.min(len - 0.6 - doorW, ac - doorW / 2));
      holes.push(rollupUnit({ f, a0, a1: a0 + doorW, y0, h: doorH, wall: wmk, wc, doorC: S.doorC, det }));
      if (!S.flat && det >= 1 && r.chance(0.6)) signBoard(f, a0 + doorW / 2, y0 + 2.2, 0.4, SC.driveway, 1.0, -0.26);
      if (!S.flat && r.chance(0.4)) decal(f, a0 + 0.3, a0 + 1.8, y0 + 0.3, y0 + 1.6, -0.25, 'tag', r);
    }
    // personnel door + office window
    if (front) {
      const occ = holes.map(h => [h.a0 - 0.4, h.a1 + 0.4]);
      const fits = a => !occ.some(([p, q]) => a + 1.1 > p && a < q);
      const ea = entryA(S, f);
      // at lot.entry; if a roll-up (on its driveway) is there, right beside it on the nearer side
      const near = ea === null ? [] : [ea - 0.5, ...occ.flatMap(([p, q]) => [q, p - 1.1]).sort((a, b) => Math.abs(a + 0.5 - ea) - Math.abs(b + 0.5 - ea))];
      let pa = [...near, 0.8, len - 2.0, len / 2].find(a => fits(a) && a > 0.5 && a + 1.1 < len - 0.4);
      if (ea !== null) logEntry(S, ea, pa === undefined ? Infinity : pa + 0.5);
      if (pa !== undefined) {
        holes.push(doorUnit({ f, a0: pa, a1: pa + 1.0, y0, h: 2.2, r: 0.15, wall: wmk, wc, kind: 'metal', doorC: S.doorC, det }));
        const wa = pa + 1.6;
        if (wa + 1.6 < len - 0.4 && !occ.some(([p, q]) => wa + 1.6 > p && wa < q)) { const [cell, lit] = pickCell(r, 'shop'); holes.push(windowUnit({ f, a0: wa, a1: wa + 1.6, y0: y0 + 1.0, y1: y0 + 2.3, r: 0.15, wall: wmk, wc, head: 'steel', sill: wmk === 'corrugated' ? 'metal' : 'stone', frame: 'steel', cols: 3, rows: 2, cell, lit, flat: S.flat, det, steelC: S.steelC })); if (det >= 1 && r.chance(0.6)) bars(f, wa, wa + 1.6, y0 + 1.0, y0 + 2.3); }
      }
    }
    // a street-facing side or back (corner lot, or a back on the park road) is a working wall: steel sash with bars,
    // a personnel door, then the clerestory
    if (!front) {
      const nW = Math.max(1, Math.floor((len - 2.4) / 4.2)), stepW = (len - 2.4) / nW, dAt = r.chance(0.5) ? 0 : nW - 1;
      for (let i = 0; i < nW; i++) {
        const ac = 1.2 + stepW * (i + 0.5);
        if (i === dAt && det >= 0) { holes.push(doorUnit({ f, a0: ac - 0.5, a1: ac + 0.5, y0, h: 2.2, r: 0.15, wall: wmk, wc, kind: 'metal', doorC: S.doorC, det })); continue; }
        const ww = Math.min(2.2, stepW - 1.2); if (ww < 1) continue;
        const [cell, lit] = pickCell(r, 'shop');
        holes.push(windowUnit({ f, a0: ac - ww / 2, a1: ac + ww / 2, y0: y0 + 1.1, y1: y0 + 2.7, r: 0.15, wall: wmk, wc, head: wmk.startsWith('brick') ? 'soldier' : 'steel', sill: wmk === 'corrugated' ? 'metal' : 'stone', frame: 'steel', cols: 3, rows: 3, cell, lit, flat: S.flat, det, steelC: S.steelC }));
        if (det >= 1) bars(f, ac - ww / 2, ac + ww / 2, y0 + 1.1, y0 + 2.7);
      }
    }
    // clerestory band
    const cy0 = y0 + (front ? Math.max(4.3, doorH + 0.7) : 3.4), cy1 = eave - 0.45;
    if (cy1 - cy0 > 0.8 && (front || s.role === 'street' || (s.role === 'open' && r.chance(0.5)))) {
      const nw = Math.max(1, Math.floor((len - 1.2) / 2.8)), step = (len - 1.2) / nw;
      for (let i = 0; i < nw; i++) {
        const ac = 0.6 + step * (i + 0.5), w = Math.min(2.0, step - 0.6), [cell, lit] = pickCell(r, 'dark');
        holes.push(windowUnit({ f, a0: ac - w / 2, a1: ac + w / 2, y0: cy0, y1: cy1, r: 0.14, wall: wmk, wc, head: wmk.startsWith('brick') ? 'soldier' : 'none', sill: wmk === 'corrugated' ? 'metal' : 'stone', frame: 'steel', cols: 4, rows: 2, cell, lit, flat: S.flat, det, steelC: S.steelC }));
      }
    }
    const wallTop = S.roof === 'flat' && (front || s.role === 'street') ? S.top : front && S.roof === 'saw' ? S.top : eave;
    wallHoles(B('concrete'), f, 0, len, y0 - 0.03, plinthTop, holes, ONE, 0, [y0 + 0.9]);
    wallHoles(wb, f, 0, len, plinthTop, wallTop, holes, wc, 0, [y0 + 1.4]);
    if (wmk === 'corrugated') for (const [p, q] of freeAt(0, len, holes, plinthTop + 0.01)) box(B('metalDark'), f, p, q, plinthTop - 0.02, plinthTop + 0.06, 0, 0.05, S.steelC, FF | FT | FD);
    // corner trim on corrugated
    if (wmk === 'corrugated') for (const x of [0, len - 0.1]) box(B('metalDark'), f, x, x + 0.1, plinthTop, wallTop, 0, 0.04, S.steelC, FF | FL | FR);
    if (wallTop <= eave + 0.01 && !(front && S.roof === 'bow')) box(B('metalDark'), f, -0.02, len + 0.02, wallTop, wallTop + 0.1, -0.12, 0.06, S.steelC, FF | FT | FD | FL | FR); // flashing
    if (!front && !S.flat && wmk.startsWith('brick') && Q >= 1 && det >= 1 && len > 8) { // old painted sign above the sash
      const c = SC[GHOSTS[ghostN++ % GHOSTS.length]], hMax = Math.min(wallTop - 0.5 - (y0 + 3.0), 2.4), w = Math.min(len - 3, hMax * c.aspect), h = w / c.aspect;
      if (h > 0.9) signQuad(B('ghost'), f, len / 2 - w / 2, len / 2 + w / 2, wallTop - 0.5 - h, wallTop - 0.5, 0.012, c);
    }
    if (front && S.roof === 'bow') {
      // curved parapet following the bow truss
      const ap = arcPts(0, len, eave, S.rise, det >= 1 ? 10 : 6);
      const o = V(wb, f, len / 2, eave, 0, 0, 0, 1, f.u0 + len / 2, eave, wc, 1);
      const ids = ap.pts.map(p => V(wb, f, p[0], p[1], 0, 0, 0, 1, f.u0 + p[0], p[1], wc, 1));
      for (let i = 0; i + 1 < ids.length; i++) wb.t(o, ids[i], ids[i + 1]);
      for (let i = 0; i + 1 < ap.pts.length; i++) { const p = ap.pts[i], q = ap.pts[i + 1]; beam(B('metalDark'), [f.X(p[0], 0.03), p[1] + 0.03, f.Z(p[0], 0.03)], [f.X(q[0], 0.03), q[1] + 0.03, f.Z(q[0], 0.03)], 0.14, 0.1, S.steelC); }
    }
    // painted sign
    if (front) {
      const key = S.name || (S.rs.chance(0.75) ? S.rs.pick(['machine', 'smog', 'storage', 'copies']) : null);
      if (key && SC[key]) {
        const yc = S.roof === 'bow' ? eave + Math.min(S.rise * 0.45, 1.2) : (cy1 - cy0 > 0.8 ? cy0 - 0.45 : y0 + doorH + 0.55);
        const hgt = S.roof === 'bow' ? Math.min(1.1, S.rise * 0.6) : 0.7;
        signBoard(f, len / 2, yc, hgt, SC[key], len * 0.6, 0.015, null);
      }
    }
    if (!S.flat && det >= 1) {
      for (const [p, q] of freeAt(0, len, holes, y0 + 0.3)) if (q - p > 0.6) decal(f, p, q, y0 - 0.02, y0 + r.range(0.6, 1.0), 0.012, 'splash', r);
      if (wmk.startsWith('brick') || wmk === 'concrete') for (let a = 0.3; a < len - 1; a += r.range(2, 4)) if (r.next() < 0.5) decal(f, a, a + r.range(0.8, 1.8), wallTop - r.range(1, 2.2), wallTop - 0.05, 0.012, 'soot', r);
      else for (let a = 0.3; a < len - 1; a += r.range(2.5, 5)) if (r.next() < 0.45) decal(f, a, a + r.range(0.4, 1.0), wallTop - r.range(1.5, 3), wallTop - 0.1, 0.03, 'rust', r);
    }
  }
  function industrial(S) {
    const { fr: f, W, D, y0, det, r } = S, eave = y0 + S.H, wb = B(S.wall), wc = S.wallC;
    for (const s of S.sides) {
      if (s.role === 'front' || s.role === 'street') industrialFacade(S, s);
      else plainSide(S, s, { top: eave, floors: [], winW: 0, winH: 0, clerestory: s.role !== 'party' || r.next() < 0.5, spacing: 3.0, flash: true, plinth: S.wall === 'corrugated' ? { mk: 'concrete', top: y0 + 1.0, c: ONE } : null });
    }
    cur.y0 = y0; cur.top = 0;
    if (S.roof === 'bow') {
      const ap = arcPts(0, W, eave, S.rise, det >= 1 ? 10 : 6), rb = B('roofTar'), rc = S.roofC;
      let sAcc = 0; const ring = [];
      for (let i = 0; i < ap.pts.length; i++) {
        const p = ap.pts[i]; if (i > 0) sAcc += Math.hypot(p[0] - ap.pts[i - 1][0], p[1] - ap.pts[i - 1][1]);
        const nx = Math.cos(p[2]), ny = Math.sin(p[2]);
        ring.push([V(rb, f, p[0], p[1] + 0.02, 0.18, nx, ny, 0, sAcc, f.n0 + 0.18, rc, 1), V(rb, f, p[0], p[1] + 0.02, -D - 0.12, nx, ny, 0, sAcc, f.n0 - D - 0.12, rc, 1)]);
      }
      for (let i = 0; i + 1 < ring.length; i++) rb.q(ring[i][0], ring[i + 1][0], ring[i + 1][1], ring[i][1]);
      // back gable fill
      const bf = S.sides[2].f;
      const ob = V(wb, f, W / 2, eave, -D, 0, 0, -1, bf.u0, eave, wc, 0.9);
      const idb = ap.pts.map(p => V(wb, f, p[0], p[1], -D, 0, 0, -1, f.u0 + p[0], p[1], wc, 0.9));
      for (let i = 0; i + 1 < idb.length; i++) wb.t(ob, idb[i], idb[i + 1]);
      if (DETAIL && det >= 1) for (let k = 0; k < 3; k++) { const dd = -D * (k + 1) / 4; cylY(B('metalDark'), f.X(W / 2, dd), eave + S.rise - 0.05, f.Z(W / 2, dd), 0.1, 0.45, 6, ONE, false); cylY(B('metalPaint'), f.X(W / 2, dd), eave + S.rise + 0.4, f.Z(W / 2, dd), 0.3, 0.32, det >= 2 ? 10 : 6, rel('metalPaint', '#b0b0a8'), true); }
    } else if (S.roof === 'saw') {
      const tl = Math.max(4, Math.min(6, (D - 1) / Math.max(2, Math.round((D - 1) / 5)))), th = Math.min(2.4, tl * 0.45);
      const rb = B('roofTar'), rc = S.roofC;
      // flat strip behind the parapet, then the teeth
      hquad(rb, f, [[0.3, -0.3], [W - 0.3, -0.3], [W - 0.3, -1.0], [0.3, -1.0]], eave, rc, 0.6);
      for (let d0 = -1.0; d0 - tl >= -D - 0.01; d0 -= tl) {
        const d1 = d0 - tl, ny = tl / Math.hypot(tl, th), nd = th / Math.hypot(tl, th);
        q4(rb, f, [[0, eave + th, d0], [W, eave + th, d0], [W, eave, d1], [0, eave, d1]], [0, ny, -nd], p => [f.u0 + p[0], Math.hypot(p[1] - eave, p[2] - d0)], rc, [1, 1, 0.75, 0.75]);
        // glazing facing the street side, steel-framed panes
        const np = Math.max(2, Math.round(W / 1.6));
        for (let i = 0; i < np; i++) {
          const a0 = W * i / np + 0.05, a1 = W * (i + 1) / np - 0.05, [cell, lit] = pickCell(r, 'dark');
          glassQuad(f, a0, a1, eave + 0.1, eave + th - 0.08, d0, cell, lit, true, null);
        }
        box(B('metalDark'), f, 0, W, eave + th - 0.08, eave + th, d0 - 0.05, d0 + 0.03, S.steelC, FF | FT | FD);
        box(B('metalDark'), f, 0, W, eave, eave + 0.1, d0 - 0.05, d0 + 0.03, S.steelC, FF | FT);
        if (det >= 1) for (let i = 0; i <= np; i++) { const x = Math.min(W - 0.05, Math.max(0, W * i / np - 0.025)); box(B('metalDark'), f, x, x + 0.05, eave, eave + th, d0 - 0.02, d0 + 0.03, S.steelC, FF | FL | FR); }
        // side-wall triangles
        for (const [a, na] of [[0, -1], [W, 1]]) { const ids = [[a, eave, d0], [a, eave + th, d0], [a, eave, d1]].map(p => V(wb, f, p[0], p[1], p[2], na, 0, 0, f.n0 + p[2], p[1], wc, 0.95)); wb.t(ids[0], ids[1], ids[2]); }
      }
      { let dl = -1.0; while (dl - tl >= -D - 0.01) dl -= tl; if (dl > -D + 0.1) hquad(rb, f, [[0, dl], [W, dl], [W, -D], [0, -D]], eave, rc, 0.8); }
      parapets({ ...S, sides: [S.sides[0]] }, eave, 'concrete');
    } else {
      roofFlat(S, eave, S.roofMk);
      S.sides.forEach(s => { if (s.role !== 'front' && s.role !== 'street') s.top = eave; else s.top = S.top; });
      parapets(S, eave, 'concrete');
      roofItems(S, eave, det >= 2 ? 5 : det >= 1 ? 3 : 1, ['turbine', 'turbine', 'skylight', 'skylight', 'vent', 'hvac'], r);
    }
  }

  // =====================================================================================
  // Build all lots
  // =====================================================================================
  for (const S of specs.values()) {
    chunk = chunkFor(S.lot); curLot = S.lot; curPart = null;
    if (S.arch === 'victorian') victorian(S);
    else if (S.arch === 'loft') loft(S);
    else if (S.arch === 'commercial') commercial(S);
    else industrial(S);
  }
  curLot = null;
  // camera boxes: each protrusion grown back to its property line so it joins the lot box; stoops (the stair on the
  // sidewalk, from the facade line out) for player colliders
  const camBoxes = [], stoops = [];
  for (const b of PROT.values()) {
    const l = b.lot;
    if (b.side === '+x') b.x0 = l.x1; else if (b.side === '-x') b.x1 = l.x0; else if (b.side === '+z') b.z0 = l.z1; else b.z1 = l.z0;
    const r2 = v => Math.round(v * 100) / 100;
    if (b.y1 - b.y0 < 0.06) { b.y0 -= 0.03; b.y1 += 0.03; }   // flat plates (sills, canopy tops) get some thickness
    const box = { x0: r2(b.x0), x1: r2(b.x1), y0: r2(Math.max(0, b.y0)), y1: r2(b.y1), z0: r2(b.z0), z1: r2(b.z1) };
    camBoxes.push(box);
    if (b.part === 'stoop') stoops.push({ x0: box.x0, x1: box.x1, z0: box.z0, z1: box.z1, top: box.y1, lot: l.id });
  }

  // =====================================================================================
  // Buckets → meshes
  // =====================================================================================
  const windowMaterials = new Set(), signMaterials = new Set();
  const NO_RECEIVE = new Set(['decals', 'ghost', 'signs', 'window', 'windowFlat']);
  for (const bk of buckets.values()) {
    if (!bk.I.length) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(bk.P, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(bk.N, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(bk.U, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(bk.C, 3));
    if (bk.L) g.setAttribute('lit', new THREE.Float32BufferAttribute(bk.L, 1));
    const nv = bk.P.length / 3;
    g.setIndex(nv > 65535 ? new THREE.Uint32BufferAttribute(bk.I, 1) : new THREE.Uint16BufferAttribute(bk.I, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const m = MATS[bk.mk];
    const mesh = new THREE.Mesh(g, m);
    mesh.name = `${bk.mk}:${bk.chunk}`;
    mesh.castShadow = CAST.has(bk.mk) || (Q === 2 && DETAIL && bk.mk === 'trim' && bk.chunk[0] === 'q');
    mesh.receiveShadow = !NO_RECEIVE.has(bk.mk);
    if (bk.mk === 'decals' || bk.mk === 'ghost') mesh.renderOrder = 2;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    group.add(mesh);
    if (bk.mk === 'window' || bk.mk === 'windowFlat' || bk.mk === 'storefront') windowMaterials.add(m);
    if (bk.mk === 'signs') signMaterials.add(m);
  }

  // =====================================================================================
  // Far city: the street grid continued (the roads module draws a second ring of streets at 3× the near ones; a
  // third, undrawn ring at 5× bounds the fill) with SoMa warehouse and loft blocks as plain boxes. A street wall of
  // parcels follows every property line, skipping what the context lots already occupy; lower backfill covers the
  // block interiors. One window-grid material (TSL, from metre UVs), no shadows; 4 chunks on high, 2 on low.
  // =====================================================================================
  if (!OFF.has('buildings-far')) {
    const fr = ctx.rng('buildings-far');
    const PO = L.STREET.propertyOffset ?? 12.6;
    const ring = axis => [...new Set(L.streets.filter(s => s.axis === axis).flatMap(s => [s.at, 3 * s.at, 5 * s.at]))].sort((a, b) => a - b);
    const XL = ring('z'), ZL = ring('x');                      // street centre lines at fixed x / fixed z
    const nearX = L.streets.filter(s => s.axis === 'z').map(s => s.at), nearZ = L.streets.filter(s => s.axis === 'x').map(s => s.at);
    const bx0 = Math.min(...nearX), bx1 = Math.max(...nearX), bz0 = Math.min(...nearZ), bz1 = Math.max(...nearZ);
    const ctxRects = L.lots.filter(l => l.context).map(l => [l.x0 - 0.3, l.x1 + 0.3, l.z0 - 0.3, l.z1 + 0.3]);
    const hitsCtx = (x0, x1, z0, z1) => ctxRects.some(([a0, a1, c0, c1]) => x0 < a1 && x1 > a0 && z0 < c1 && z1 > c0);
    const PAL = ['#8e4a36', '#7a3b2e', '#9c5a42', '#a8644a', '#d6cbb2', '#c9b994', '#bfb4a0', '#a39d92', '#b8b2a6', '#c4a27a', '#ddd5c4', '#8f8a80', '#6f6a62'];
    const palC = PAL.map(h => linC(h));
    const chunkOfFar = (x, z) => Q === 0 ? (z > 0 ? 'S' : 'N') : (x > 0 ? 'E' : 'W') + (z > 0 ? 'S' : 'N');
    const fb = {};
    const bucketF = k => fb[k] || (fb[k] = { P: [], N: [], U: [], C: [], F: [], I: [] });
    // one box: 4 walls (UV = metres along the wall from its left corner, metres up) + roof
    function farBox(x0, x1, z0, z1, yb, yt, c, seed) {
      const b = bucketF(chunkOfFar((x0 + x1) / 2, (z0 + z1) / 2)), h = yt - yb;
      const push = (x, y, z, nx, ny, nz, u, v) => { b.P.push(x, y, z); b.N.push(nx, ny, nz); b.U.push(u, v); b.C.push(c[0], c[1], c[2]); b.F.push(seed, h); return b.P.length / 3 - 1; };
      const wall = (ax, az, bx, bz, nx, nz) => {
        const w = Math.hypot(bx - ax, bz - az);
        const i0 = push(ax, yb, az, nx, 0, nz, 0, 0), i1 = push(bx, yb, bz, nx, 0, nz, w, 0), i2 = push(bx, yt, bz, nx, 0, nz, w, h), i3 = push(ax, yt, az, nx, 0, nz, 0, h);
        b.I.push(i0, i1, i2, i0, i2, i3);
      };
      wall(x0, z1, x1, z1, 0, 1); wall(x1, z0, x0, z0, 0, -1); wall(x1, z1, x1, z0, 1, 0); wall(x0, z0, x0, z1, -1, 0);
      const r0 = push(x0, yt, z0, 0, 1, 0, -1, -1), r1 = push(x0, yt, z1, 0, 1, 0, -1, -1), r2 = push(x1, yt, z1, 0, 1, 0, -1, -1), r3 = push(x1, yt, z0, 0, 1, 0, -1, -1);
      b.I.push(r0, r1, r2, r0, r2, r3);
    }
    const GROUND = -0.3, STOREY = 3.6;
    const storeysEdge = () => { const t = fr.next(); return t < 0.05 ? 1 : t < 0.28 ? 2 : t < 0.58 ? 3 : t < 0.78 ? 4 : t < 0.9 ? 5 : t < 0.95 ? 6 : 7 + Math.floor(fr.next() * 6); };
    const storeysBack = () => { const t = fr.next(); return t < 0.3 ? 1 : t < 0.7 ? 2 : t < 0.9 ? 3 : 4; };
    function parcel(x0, x1, z0, z1, n) {
      const top = L.H.lot + 4.4 + (n - 1) * STOREY + 0.8, c = palC[Math.floor(fr.next() * palC.length)].map(v => v * (0.9 + 0.2 * fr.next()));
      const seed = fr.next();
      farBox(x0, x1, z0, z1, GROUND, top, c, seed);
      // rooftop: a stair/elevator penthouse or a setback storey on some
      const w = x1 - x0, d = z1 - z0;
      if (n >= 3 && fr.chance(0.3) && w > 8 && d > 8) {
        const pw = Math.min(6, w * 0.3), pd = Math.min(5, d * 0.3), px = x0 + (w - pw) * fr.next(), pz = z0 + (d - pd) * fr.next();
        farBox(px, px + pw, pz, pz + pd, top - 0.8, top + 2.6, c.map(v => v * 0.85), seed);
      } else if (n >= 5 && fr.chance(0.25)) farBox(x0 + 2, x1 - 2, z0 + 2, z1 - 2, top - 0.8, top + STOREY, c, seed);
    }
    // split [a0, a1] into parcel widths of 8–30 m (the last absorbs the remainder)
    const splitRun = (a0, a1) => { const out = []; let a = a0; while (a1 - a > 0.01) { let w = 8 + 22 * fr.next() * fr.next(); if (a1 - (a + w) < 8) w = a1 - a; out.push([a, a + w]); a += w; } return out; };
    // free stretches of a strip after removing context lots (and the central block)
    const freeRuns = (alongX, a0, a1, c0, c1) => {
      const occ = ctxRects.filter(([x0, x1, z0, z1]) => alongX ? (z0 < c1 && z1 > c0) : (x0 < c1 && x1 > c0)).map(([x0, x1, z0, z1]) => alongX ? [x0, x1] : [z0, z1]).sort((p, q) => p[0] - q[0]);
      const out = []; let a = a0;
      for (const [p, q] of occ) { if (q <= a) continue; if (p > a) out.push([a, Math.min(p, a1)]); a = Math.max(a, q); if (a >= a1) break; }
      if (a < a1) out.push([a, a1]);
      return out.filter(([p, q]) => q - p > 4);
    };
    const DE = 20;   // street-wall depth (the context lots' depth, so the rows line up)
    for (let i = 0; i < XL.length - 1; i++) for (let j = 0; j < ZL.length - 1; j++) {
      const cx0 = XL[i], cx1 = XL[i + 1], cz0 = ZL[j], cz1 = ZL[j + 1];
      if (cx0 >= bx0 && cx1 <= bx1 && cz0 >= bz0 && cz1 <= bz1) continue;     // the play block
      const X0 = cx0 + PO, X1 = cx1 - PO, Z0 = cz0 + PO, Z1 = cz1 - PO;
      if (X1 - X0 < 2 * DE + 4 || Z1 - Z0 < 2 * DE + 4) continue;
      // street walls: the two rows along x take the corners, the two along z fit between them
      for (const [za, zb] of [[Z0, Z0 + DE], [Z1 - DE, Z1]]) for (const [p, q] of freeRuns(true, X0, X1, za, zb)) for (const [a, b] of splitRun(p, q)) {
        const dd = Math.min(DE, 14 + 10 * fr.next()), z0 = za === Z0 ? Z0 : Z1 - dd;
        parcel(a, b, z0, z0 + dd, storeysEdge());
        if (dd < DE - 1) parcel(a, b, za === Z0 ? Z0 + dd : Z1 - DE, za === Z0 ? Z0 + DE : Z1 - dd, storeysBack());
      }
      for (const [xa, xb] of [[X0, X0 + DE], [X1 - DE, X1]]) for (const [p, q] of freeRuns(false, Z0 + DE, Z1 - DE, xa, xb)) for (const [a, b] of splitRun(p, q)) {
        const dd = Math.min(DE, 14 + 10 * fr.next()), x0 = xa === X0 ? X0 : X1 - dd;
        parcel(x0, x0 + dd, a, b, storeysEdge());
      }
      // backfill: a coarse grid of low warehouses over the interior (an alley down the middle)
      const ix0 = X0 + DE + 1, ix1 = X1 - DE - 1, iz0 = Z0 + DE + 1, iz1 = Z1 - DE - 1;
      const nI = Math.max(1, Math.round((ix1 - ix0) / 36)), nJ = Math.max(1, Math.round((iz1 - iz0) / 36));
      for (let a = 0; a < nI; a++) for (let b = 0; b < nJ; b++) {
        const x0 = ix0 + (ix1 - ix0) * a / nI, x1 = ix0 + (ix1 - ix0) * (a + 1) / nI, z0 = iz0 + (iz1 - iz0) * b / nJ, z1 = iz0 + (iz1 - iz0) * (b + 1) / nJ;
        if (hitsCtx(x0, x1, z0, z1) || fr.chance(0.12)) continue;   // a yard or a parking lot now and then
        parcel(x0 + 1, x1 - 1, z0 + 1, z1 - 1, storeysBack());
      }
    }
    // material: window grid from metre UVs (u along the wall, v up), staged like the near windows
    const farMat = new THREE.MeshStandardNodeMaterial({ roughness: 0.92, metalness: 0 });
    farMat.name = 'farCity';
    {
      const U = uv(), fbA = attribute('fb', 'vec2'), seed = fbA.x, bh = fbA.y, base = attribute('color', 'vec3');
      const roof = U.x.lessThan(-0.5);
      const colW = mix(float(2.9), float(4.2), fract(seed.mul(7.31))), wr = mix(float(0.42), float(0.7), fract(seed.mul(3.17)));
      const cu = U.x.div(colW), fu = fract(cu), v = U.y.sub(0.45);
      const upper = v.greaterThan(4.4).and(v.lessThan(bh.sub(1.4)));
      const cv = v.sub(4.4).div(STOREY), fv = fract(cv);
      const inWin = step(wr.mul(-0.5).add(0.5), fu).mul(step(fu, wr.mul(0.5).add(0.5))).mul(step(0.28, fv)).mul(step(fv, 0.8));
      const shop = step(0.08, fu).mul(step(fu, 0.92)).mul(step(0.5, v)).mul(step(v, 3.4)).mul(step(0.55, fract(seed.mul(13.7))));
      const winM = select(upper, inWin, select(v.lessThan(4.4), shop, float(0))).mul(select(roof, float(0), float(1)));
      const h = fract(sin(dot(vec3(floor(cu), floor(cv), seed.mul(97)), vec3(12.9898, 78.233, 37.719))).mul(43758.5453));
      const glass = mix(vec3(0.07, 0.08, 0.1), vec3(0.3, 0.36, 0.44), h.mul(h).mul(0.8));
      const parapet = step(bh.sub(0.95), v).mul(0.18);
      const wallC = base.mul(float(1).add(parapet)).mul(mix(float(0.92), float(1.04), fract(cv.mul(0.5).floor().mul(0.37))));
      farMat.colorNode = select(roof, base.mul(0.45).add(vec3(0.05)), mix(wallC, glass, winM));
      const lit = step(h, windowLevel.mul(0.7)), cool = step(0.72, fract(h.mul(13.1)));
      const lampC = mix(vec3(1, 0.74, 0.42), vec3(0.72, 0.82, 1), cool);
      farMat.emissiveNode = lampC.mul(winM).mul(lit).mul(nightK).mul(0.1);
    }
    OWNED.add(farMat);
    for (const [k, b] of Object.entries(fb)) {
      if (!b.I.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.P, 3));
      g.setAttribute('normal', new THREE.Float32BufferAttribute(b.N, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(b.U, 2));
      g.setAttribute('color', new THREE.Float32BufferAttribute(b.C, 3));
      g.setAttribute('fb', new THREE.Float32BufferAttribute(b.F, 2));
      g.setIndex(b.P.length / 3 > 65535 ? new THREE.Uint32BufferAttribute(b.I, 1) : new THREE.Uint16BufferAttribute(b.I, 1));
      g.computeBoundingSphere(); g.computeBoundingBox();
      const mesh = new THREE.Mesh(g, farMat);
      mesh.name = 'far:' + k; mesh.castShadow = false; mesh.receiveShadow = false;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      group.add(mesh);
    }
  }
  // per-lot facts an interior needs to line up with the outside: floor levels and the street door's leaf
  const lotSpecs = new Map();
  for (const S of specs.values()) {
    const fl = [];
    if (S.arch === 'victorian') for (let s = 0; s < S.n; s++) fl.push(S.yb + s * VIC_STOREY);
    else if (S.arch === 'loft') for (let s = 0; s < S.n; s++) fl.push(S.y0 + (s ? S.gH + (s - 1) * S.uH : 0));
    else if (S.arch === 'commercial') for (let s = 0; s < S.n; s++) fl.push(S.y0 + (s ? COM_G + (s - 1) * COM_U : 0));
    else fl.push(S.y0);
    lotSpecs.set(S.lot.id, { floors: fl, roofY: S.roofY ?? S.y0 + (S.H ?? 4), y0: S.y0, arch: S.arch, wallC: S.wallC, wall: S.wall, garage: !!S.garage });
  }
  group.userData.lotSpecs = lotSpecs;
  group.userData.openings = OPENINGS;
  /** Show the real inside of up to three buildings: slot 0..2, the lot's box and its door-leaf box (world AABBs), or null. */
  group.userData.setLive = (slot, lotBox, doorBox) => {
    const far = 1e5;
    const set = (pair, b) => { if (b) { pair[0].value.set(b.x0, b.y0, b.z0); pair[1].value.set(b.x1, b.y1, b.z1); } else { pair[0].value.set(far, far, far); pair[1].value.set(far, far, far); } };
    set(liveLot[slot], lotBox); set(liveDoor[slot], doorBox);
  };
  group.userData.liveSlots = LIVE_N;
  group.userData.windowMaterials = [...windowMaterials];
  group.userData.signMaterials = [...signMaterials];
  group.userData.windowLevel = windowLevel;          // TSL uniform: windows with lit rank ≤ level glow
  group.userData.autoWindows = true;                 // finishing sets false to drive windowLevel / windowGlow itself
  group.userData.shopLevel = shopLevel;              // TSL uniform: shops with closing rank below it are closed
  group.userData.windowGlow = glowK;                 // TSL uniform: emissive scale of lit windows (≈0.3 by day, 1 at night)
  let envSeen = tex.mat.windowLit.envMap;
  group.userData.chunks = [...new Set(group.children.map(c => c.name.split(':')[1]))];
  group.userData.entries = ENTRY_LOG;
  group.userData.camBoxes = camBoxes;    // world AABBs {x0,x1,y0,y1,z0,z1} of everything drawn > 0.3 m past a property line
  group.userData.stoops = stoops;        // {x0,x1,z0,z1,top,lot}: Victorian stoop stairs on the sidewalk, facade line outward
  group.userData.stats = (() => {
    let tris = 0, cast = 0, calls = 0;
    const per = {};
    for (const o of group.children) {
      const t = o.geometry.index.count / 3; tris += t; calls++; if (o.castShadow) cast += t;
      const k = o.name.split(':')[0]; per[k] = (per[k] || 0) + Math.round(t);
    }
    return { calls, tris: Math.round(tris), castTris: Math.round(cast), castShare: +(cast / Math.max(1, tris)).toFixed(3), buildMs: Math.round(performance.now() - T0), perMaterial: per };
  })();
  if (typeof window !== 'undefined') window.__buildingStats = group.userData.stats;

  // windows switch on in stages with the clock (offices first, homes through the evening, then off again late)
  const lerp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
  const glowAt = m => {
    const h = ((m / 60) % 24 + 24) % 24;
    if (h < 6 || h >= 18.5) return 1;
    if (h < 8) return lerp(1, 0.3, (h - 6) / 2);
    if (h < 16) return 0.3;
    return lerp(0.3, 1, (h - 16) / 2.5);
  };
  const levelAt = m => {
    const h = ((m / 60) % 24 + 24) % 24;
    if (h < 6) return lerp(0.32, 0.14, (h - 0) / 6);
    if (h < 8) return lerp(0.14, 0.3, (h - 6) / 2);
    if (h < 16) return 0.3;
    if (h < 19) return lerp(0.3, 0.96, (h - 16) / 3);
    if (h < 22) return 0.96;
    return lerp(0.96, 0.32, (h - 22) / 2);
  };
  const shopAt = m => {
    const h = ((m / 60) % 24 + 24) % 24;
    if (h < 6) return 1;
    if (h < 9) return lerp(1, 0, (h - 6) / 3);
    if (h < 17) return 0;
    if (h < 22) return lerp(0, 1, (h - 17) / 5);
    return 1;
  };
  return {
    group,
    update(state) {
      if (group.userData.autoWindows && state?.time) { windowLevel.value = levelAt(state.time.minutes); glowK.value = glowAt(state.time.minutes); shopLevel.value = shopAt(state.time.minutes); }
      // follow the library's environment map if finishing swaps it (setEnvMap updates only library materials)
      const env = tex.mat.windowLit.envMap;
      if (env !== envSeen) { envSeen = env; for (const m of [winMat, winFlat, MATS.storefront]) { m.envMap = env; m.needsUpdate = true; } }
    },
    /** free geometries, the materials this module cloned and its sign atlas (library materials are the library's) */
    dispose() {
      for (const o of group.children) o.geometry?.dispose();
      for (const m of OWNED) m?.dispose?.();
      signAtlas.texture?.dispose?.();
      group.clear();
    },
  };
}
