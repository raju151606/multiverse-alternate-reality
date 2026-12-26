// FINISHING builder owns this file (RULEBOOK §5, §7a layers 3, 4, 5, 6 (SSR), 9, 10 (steam, dust), 11, 12, 15).
//
//   build(ctx) → { group, update(state, dt), render(renderer, scene, camera, dt), resize(w, h), dispose() }
//
// LAYERS
//  3  sky light: one analytic sky (gradient + sun halo + disc + city glow + stars + downtown/bridge silhouette) drawn as
//     scene.backgroundNode (0 extra meshes). The same formula is baked on the CPU into a small HDR equirect that is the
//     scene environment and the library's envMap (tex.setEnvMap); re-baked when the sun has moved ≥ 0.35° (PMREM redone).
//  4  sun: NOAA solar position for 37.78°N 122.42°W, 14 Jan 2000, PST. One shadow-casting directional light; after dusk
//     it becomes the first-quarter moon (weak, cool). Shadow frustum is centred ahead of the camera, sized by tier and
//     camera height, and texel-snapped in light space so edges don't crawl when the camera moves.
//  5  GTAO (medium, high) from the scene pass's depth + normals, half resolution.
//  6  SSR (high only) on everything glossy (wet asphalt, puddles, gutter film, glass, paint), half resolution.
//  9  height fog with sun-tinted in-scatter whose colour is the sky's own horizon, so geometry fades into the sky; opaque
//     by FAR_EXTENT. God rays (high) from the sun's shadow map while the sun is up.
// 11  bloom on everything hot (lamps, windows, neon, car lights, sun glare). Street lamps switch on at civil dusk
//     (tex.mat.streetLamp emissive); on high the 5 lamps nearest the camera are real point lights.
// 12  the clock drives sun, moon, sky, fog, IBL, exposure, lamps and wetness.
// 15  TRAA (medium, high) or SMAA (low) after a filmic (ACES) curve; a light warm/teal grade, vignette and grain.
// 10  steam from roads' userData.steamVents (one instanced sprite draw); dust motes catching the sun near the camera (high).
//
// SHADER-ONLY MATERIALS (RULEBOOK §2 ruling): sky background node, fog node, steam and dust sprite materials.
//
// ?off= switches: post (plain render), ao, ssr, bloom, fog, godrays, aa, shadow, grade, steam, dust, lamps.
// Shadow layer for cars' shadow-only proxies: SHADOW_PROXY_LAYER (= 1), enabled on the sun's shadow camera.
import { FAR_EXTENT } from './roads.mjs';
import {
  Fn, uniform, vec2, vec3, vec4, float, mix, smoothstep, pow, max, min, exp, dot, normalize, length, clamp, fract, floor,
  abs, sin, step, positionWorld, positionWorldDirection, cameraPosition, pass, mrt, output, normalView, packNormalToRGB,
  unpackRGBToNormal, sample, metalness, roughness, velocity, renderOutput, uv, luminance, hash, instanceIndex, time, fog, screenUV,
  atan, select,
} from 'three/tsl';
import { ao } from 'three/addons/tsl/display/GTAONode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { bloom } from 'three/addons/tsl/display/BloomNode.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { smaa } from 'three/addons/tsl/display/SMAANode.js';
import { godrays } from 'three/addons/tsl/display/GodraysNode.js';

export const SHADOW_PROXY_LAYER = 1; // coordinator ruling: people and cars put shadow-only proxies on layer 1
const D2R = Math.PI / 180;
const LAT = 37.78, LON = -122.42, TZ = -8, DOY = 14;
const lerp = (a, b, t) => a + (b - a) * Math.min(1, Math.max(0, t));
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp3 = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t), lerp(a[2], b[2], t)];

/** NOAA solar position. minutes = local clock minutes (PST). Returns elevation and azimuth (degrees, az from north, clockwise). */
export function solar(minutes, hourAngleShift = 0, declOverride = null) {
  const g = 2 * Math.PI / 365 * (DOY - 1 + (minutes / 60 - 12) / 24);
  const eq = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = declOverride ?? (0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g));
  const tst = minutes + eq + 4 * LON - 60 * TZ;
  const ha = (tst / 4 - 180 + hourAngleShift) * D2R, lat = LAT * D2R;
  const cz = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  const el = Math.asin(Math.max(-1, Math.min(1, cz)));
  const az = Math.atan2(Math.sin(ha), Math.cos(ha) * Math.sin(lat) - Math.tan(decl) * Math.cos(lat)) + Math.PI;
  const refr = el > -0.04 ? 0.0098 / Math.tan(Math.max(0.02, el + 0.0031 / (el + 0.089))) : 0; // ~0.5° at the horizon
  return { el: el / D2R + refr * 0.0, elApp: (el + Math.min(refr, 0.0099)) / D2R, az: az / D2R };
}
/** world direction toward an (el, az): north = −Z, east = +X */
const dirOf = (el, az) => [Math.sin(az * D2R) * Math.cos(el * D2R), Math.sin(el * D2R), -Math.cos(az * D2R) * Math.cos(el * D2R)];

// Sky keyframes by sun elevation (degrees). zen = zenith, hs = horizon toward the sun, ha = horizon away, glow = halo.
const SKY_KEYS = [
  { el: -18, zen: [0.0016, 0.0024, 0.006], hs: [0.024, 0.018, 0.014], ha: [0.02, 0.016, 0.014], glow: [0, 0, 0], ground: [0.012, 0.009, 0.006] },
  { el: -10, zen: [0.003, 0.005, 0.013], hs: [0.04, 0.026, 0.018], ha: [0.026, 0.02, 0.018], glow: [0.01, 0.005, 0.002], ground: [0.014, 0.01, 0.007] },
  { el: -5, zen: [0.016, 0.028, 0.07], hs: [0.26, 0.12, 0.06], ha: [0.06, 0.055, 0.08], glow: [0.15, 0.06, 0.02], ground: [0.03, 0.024, 0.02] },
  { el: -1.5, zen: [0.05, 0.085, 0.2], hs: [0.75, 0.36, 0.14], ha: [0.2, 0.18, 0.24], glow: [0.6, 0.25, 0.07], ground: [0.07, 0.055, 0.045] },
  { el: 2, zen: [0.08, 0.15, 0.34], hs: [1.25, 0.66, 0.28], ha: [0.42, 0.42, 0.48], glow: [1.4, 0.7, 0.25], ground: [0.13, 0.1, 0.08] },
  { el: 8, zen: [0.1, 0.19, 0.4], hs: [1.25, 0.82, 0.46], ha: [0.6, 0.57, 0.58], glow: [1.5, 0.95, 0.5], ground: [0.18, 0.15, 0.12] },
  { el: 25, zen: [0.12, 0.25, 0.55], hs: [0.95, 0.9, 0.82], ha: [0.62, 0.68, 0.78], glow: [1.2, 1.0, 0.8], ground: [0.22, 0.2, 0.18] },
];
function skyKey(el) {
  let i = 0; while (i < SKY_KEYS.length - 2 && el > SKY_KEYS[i + 1].el) i++;
  const a = SKY_KEYS[i], b = SKY_KEYS[i + 1], t = sstep(a.el, b.el, el);
  const o = {}; for (const k of ['zen', 'hs', 'ha', 'glow', 'ground']) o[k] = lerp3(a[k], b[k], t);
  return o;
}
function sunColorAt(el) {
  if (el >= 15) return [1, 0.9, 0.78];
  if (el >= 6) return lerp3([1, 0.7, 0.44], [1, 0.9, 0.78], (el - 6) / 12);
  if (el >= 1) return lerp3([1, 0.56, 0.3], [1, 0.7, 0.44], (el - 1) / 5);
  return lerp3([1, 0.42, 0.18], [1, 0.6, 0.33], (el + 1.5) / 2.5);
}
const fhash = n => { const s = Math.sin(n * 127.1 + 311.7) * 43758.5453; return s - Math.floor(s); };
/** distant SF silhouette: downtown towers to the north, the Bay Bridge approach to the east. Height (radians) at azimuth a (rad, from north). */
function skylineH(a) {
  const deg = ((a / D2R) + 540) % 360 - 180; // −180..180, 0 = north
  let h = 0;
  if (deg > -48 && deg < 38) { // downtown / Financial District, tallest NNE
    const c = Math.floor(deg / 0.9), r = fhash(c);
    const env = Math.exp(-Math.pow((deg - 6) / 26, 2));
    h = (0.004 + Math.pow(r, 2.2) * 0.075 * env + 0.012 * env) * (fhash(c + 77) < 0.18 ? 0.35 : 1);
  }
  if (deg > 52 && deg < 98) h = Math.max(h, 0.008 + (Math.abs(((deg - 52) % 15) - 7.5) < 0.6 ? 0.03 : 0)); // bridge deck + towers
  return h;
}

export async function build(ctx) {
  const { THREE, scene, renderer, camera, tex, quality, off, layout } = ctx;
  const HIGH = quality === 'high', LOW = quality === 'low';
  const group = new THREE.Group(); group.name = 'finishing';
  const U = tex?.uniforms || {};
  const usePost = !off.has('post');
  const disposables = [];
  const quiet = []; // overlay materials that get mrtNode = zeros (alpha 0) so they leave the post data targets untouched

  // ---------------------------------------------------------------- shared uniforms (driven every frame)
  const u = {
    sunDir: uniform(new THREE.Vector3(0, 0.1, 1)),
    zen: uniform(new THREE.Color()), hs: uniform(new THREE.Color()), ha: uniform(new THREE.Color()), glow: uniform(new THREE.Color()),
    disc: uniform(0), sunCol: uniform(new THREE.Color(1, 0.8, 0.6)), stars: uniform(0), city: uniform(0), skyNight: uniform(0),
    fogDensity: uniform(1 / 520), fogMax: uniform(0.75), fogH: uniform(35), fogSunK: uniform(0.5),
  };

  // ---------------------------------------------------------------- layer 3: sky (background node) + CPU mirror for the IBL bake
  const skyBase = Fn(([d]) => {
    const dy = max(d.y, 0);
    const hz = normalize(vec3(d.x, 0.0001, d.z)), sh = normalize(vec3(u.sunDir.x, 0.0001, u.sunDir.z));
    const warm = pow(dot(hz, sh).mul(0.5).add(0.5), 3);
    const hor = mix(u.ha, u.hs, warm);
    const t = pow(float(1).sub(dy), 4);
    const cs = max(dot(d, u.sunDir), 0);
    const halo = pow(cs, 8).mul(0.5).add(pow(cs, 64).mul(1.6));
    const city = exp(dy.mul(-14)).mul(u.city); // sodium sky-glow of the city on the horizon at night
    return mix(u.zen, hor, t).add(u.glow.mul(halo)).add(vec3(0.05, 0.03, 0.016).mul(city));
  });
  const skyNode = Fn(() => {
    const d = positionWorldDirection.toVar();
    const base = skyBase(d).toVar();
    const cs = dot(d, u.sunDir);
    base.addAssign(u.sunCol.mul(smoothstep(0.99985, 0.99993, cs).mul(u.disc)));
    // stars: sparse, faint (city light pollution), only well above the horizon
    const p = d.mul(420); const c = floor(p);
    const h = hash(c.x.add(c.y.mul(157)).add(c.z.mul(113)));
    const star = step(0.9988, h).mul(smoothstep(0.05, 0.3, d.y)).mul(u.stars).mul(fract(h.mul(97)).mul(0.03).add(0.006));
    base.addAssign(vec3(star));
    // distant skyline silhouette (hazed toward the horizon colour); windows twinkle on at night
    const az = atan(d.x, d.z.negate()).mul(180 / Math.PI);
    const cell = floor(az.div(0.9)), r = hash(cell.add(1000));
    const env = exp(az.sub(6).div(26).pow(2).negate());
    const towerH = float(0.004).add(pow(r, 2.2).mul(0.075).mul(env)).add(env.mul(0.012)).mul(select(hash(cell.add(1077)).lessThan(0.18), float(0.35), float(1)));
    const inDown = step(-48, az).mul(step(az, 38));
    const bridgeT = step(abs(az.sub(52).mod(15).sub(7.5)), 0.6).mul(0.03).add(0.008);
    const inBridge = step(52, az).mul(step(az, 98));
    const hMax = max(towerH.mul(inDown), bridgeT.mul(inBridge));
    const elev = d.y; // ≈ radians near the horizon
    const isSil = step(elev, hMax).mul(step(-0.01, elev));
    const silCol = mix(skyBase(vec3(d.x, 0.0, d.z)), u.zen.mul(0.6).add(vec3(0.015, 0.016, 0.02)), 0.32);
    const win = step(0.93, hash(floor(az.mul(9)).add(floor(elev.mul(700)).mul(331)))).mul(u.skyNight).mul(0.06);
    const sil = silCol.add(vec3(win, win.mul(0.8), win.mul(0.5)));
    return mix(base, sil, isSil);
  })();
  if (!off.has('sky')) scene.backgroundNode = skyNode; else scene.background = new THREE.Color('#c9b9a0');

  let P = null; // current CPU sky parameters
  function skyRGB(dx, dy, dz) {
    const s = P.sun;
    if (dy < 0) { // ground and streets below the horizon
      const k = Math.exp(dy * 10);
      const hor = skyRGBAbove(dx, 0, dz);
      return [lerp(P.ground[0], hor[0], k * 0.6), lerp(P.ground[1], hor[1], k * 0.6), lerp(P.ground[2], hor[2], k * 0.6)];
    }
    let c = skyRGBAbove(dx, dy, dz);
    const a = Math.atan2(dx, -dz), hS = skylineH(a);
    if (dy < hS) { const hz = skyRGBAbove(dx, 0, dz); c = [lerp(hz[0], P.zen[0] * 0.6 + 0.015, 0.32), lerp(hz[1], P.zen[1] * 0.6 + 0.016, 0.32), lerp(hz[2], P.zen[2] * 0.6 + 0.02, 0.32)]; }
    const cs = dx * s[0] + dy * s[1] + dz * s[2];
    if (cs > 0.9996) { const k = P.disc * 0.4; c = [c[0] + P.sunCol[0] * k, c[1] + P.sunCol[1] * k, c[2] + P.sunCol[2] * k]; } // wider, dimmer disc for the blurred bake
    return c;
  }
  function skyRGBAbove(dx, dy, dz) {
    const s = P.sun; dy = Math.max(0, dy);
    const hl = Math.hypot(dx, dz) || 1, sl = Math.hypot(s[0], s[2]) || 1;
    const warm = Math.pow(((dx * s[0] + dz * s[2]) / (hl * sl)) * 0.5 + 0.5, 3);
    const t = Math.pow(1 - dy, 4);
    const cs = Math.max(0, dx * s[0] + dy * s[1] + dz * s[2]);
    const halo = Math.pow(cs, 8) * 0.5 + Math.pow(cs, 64) * 1.6;
    const city = Math.exp(-dy * 14) * P.city;
    return [0, 1, 2].map(i => lerp(P.zen[i], lerp(P.ha[i], P.hs[i], warm), t) + P.glow[i] * halo + [0.05, 0.03, 0.016][i] * city);
  }
  const EW = LOW ? 128 : 256, EH = EW / 2;
  const envData = new Uint16Array(EW * EH * 4);
  const envTex = new THREE.DataTexture(envData, EW, EH, THREE.RGBAFormat, THREE.HalfFloatType);
  envTex.mapping = THREE.EquirectangularReflectionMapping; envTex.colorSpace = THREE.LinearSRGBColorSpace;
  envTex.magFilter = envTex.minFilter = THREE.LinearFilter; envTex.generateMipmaps = false; envTex.flipY = false;
  const toH = THREE.DataUtils.toHalfFloat;
  function bakeEnv() {
    for (let y = 0; y < EH; y++) {
      const lat = ((y + 0.5) / EH - 0.5) * Math.PI, dy = Math.sin(lat), cl = Math.cos(lat);
      for (let x = 0; x < EW; x++) {
        const phi = ((x + 0.5) / EW - 0.5) * Math.PI * 2; // three equirect: dir.x = cos φ, dir.z = sin φ
        const c = skyRGB(Math.cos(phi) * cl, dy, Math.sin(phi) * cl);
        const i = (y * EW + x) * 4;
        envData[i] = toH(c[0]); envData[i + 1] = toH(c[1]); envData[i + 2] = toH(c[2]); envData[i + 3] = toH(1);
      }
    }
    envTex.needsUpdate = true; envTex.needsPMREMUpdate = true;
  }

  // ---------------------------------------------------------------- layer 9: height fog, sky-coloured, opaque by FAR_EXTENT
  if (!off.has('fog')) {
    scene.fogNode = Fn(() => {
      const toP = positionWorld.sub(cameraPosition);
      const dist = length(toP), dir = toP.div(max(dist, 0.001));
      const hk = exp(max(positionWorld.y.add(cameraPosition.y).mul(0.5), 0).div(u.fogH).negate()); // density at the ray's mean height
      const f = float(1).sub(exp(dist.mul(u.fogDensity).mul(hk.mul(0.7).add(0.3)).negate())).mul(u.fogMax);
      const wall = smoothstep(FAR_EXTENT * 0.6, FAR_EXTENT * 0.97, max(abs(positionWorld.x), abs(positionWorld.z))); // opaque at the drawn world's edge
      const col = skyBase(normalize(vec3(dir.x, max(dir.y, 0).mul(0.25), dir.z)));
      const scat = pow(max(dot(dir, u.sunDir), 0), 6).mul(u.fogSunK);
      return fog(col.add(u.sunCol.mul(scat).mul(0.25)), max(f, wall));
    })();
  }

  // ---------------------------------------------------------------- layer 4: sun / moon and shadows
  const sun = new THREE.DirectionalLight(0xffffff, 3);
  const SHADOW = !off.has('shadow');
  renderer.shadowMap.enabled = SHADOW;
  sun.castShadow = SHADOW;
  const mapSize = HIGH ? 4096 : 2048;
  sun.shadow.mapSize.set(mapSize, mapSize);
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = HIGH ? 0.03 : 0.05; sun.shadow.radius = 2;
  const sc = sun.shadow.camera; sc.near = 1; sc.far = 900;
  sc.layers.enable(SHADOW_PROXY_LAYER);
  group.add(sun, sun.target);
  const R_BASE = HIGH ? 105 : quality === 'medium' ? 85 : 70;
  const shadowCam = { R: 0 };
  const _f = new THREE.Vector3(), _r = new THREE.Vector3(), _up = new THREE.Vector3(), _c = new THREE.Vector3(), L = new THREE.Vector3();
  function placeShadow() {
    camera.getWorldDirection(_f); _f.y = 0; if (_f.lengthSq() < 1e-4) _f.set(0, 0, -1); _f.normalize();
    const R = Math.min(175, Math.round((R_BASE + Math.max(0, camera.position.y - 2) * 0.55) / 10) * 10);
    _c.copy(camera.position).addScaledVector(_f, R * 0.45); _c.y = 0;
    // texel snap in light space
    const fwd = L.clone().negate();
    _r.crossVectors(fwd, new THREE.Vector3(0, 1, 0)).normalize(); _up.crossVectors(_r, fwd).normalize();
    const texel = 2 * R / mapSize;
    const cx = Math.round(_c.dot(_r) / texel) * texel, cy = Math.round(_c.dot(_up) / texel) * texel, cz = _c.dot(L);
    _c.copy(_r).multiplyScalar(cx).addScaledVector(_up, cy).addScaledVector(L, cz);
    sun.target.position.copy(_c); sun.position.copy(_c).addScaledVector(L, 450);
    if (R !== shadowCam.R) { sc.left = sc.bottom = -R; sc.right = sc.top = R; sc.updateProjectionMatrix(); shadowCam.R = R; }
  }

  // ---------------------------------------------------------------- layer 11: lamps
  const lampHeads = [];
  for (const f of layout?.furniture || []) {
    if (f.kind === 'streetlight') lampHeads.push(new THREE.Vector3(f.x + Math.sin(f.heading) * 2.3, 8.3, f.z + Math.cos(f.heading) * 2.3));
    else if (f.kind === 'parklamp') lampHeads.push(new THREE.Vector3(f.x, 3.95, f.z));
  }
  const NL = HIGH && !off.has('lamps') ? 5 : 0;
  const lampLights = [];
  for (let i = 0; i < NL; i++) { const l = new THREE.PointLight(0xffa24a, 0, 26, 2); lampLights.push(l); group.add(l); }

  // pools of sodium light on the ground under every lamp (one instanced additive draw); real lights add on top near the camera
  const poolK = uniform(0);
  let poolMesh = null, dustMesh = null;
  if (lampHeads.length && !off.has('lamps')) {
    const g = new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2);
    const m = new THREE.MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -10 });
    const r = length(uv().sub(0.5)).mul(2);
    m.colorNode = vec3(1.0, 0.6, 0.24).mul(pow(float(1).sub(r).clamp(0, 1), 1.8)).mul(poolK);
    m.fog = false;
    const im = new THREE.InstancedMesh(g, m, lampHeads.length); im.name = 'lampPools';
    const M = new THREE.Matrix4(), Q = new THREE.Quaternion();
    lampHeads.forEach((p, i) => { const rad = p.y > 6 ? 9 : 5.5; M.compose(new THREE.Vector3(p.x, (layout.groundHeight?.(p.x, p.z) ?? 0) + 0.02, p.z), Q, new THREE.Vector3(rad, 1, rad)); im.setMatrixAt(i, M); });
    im.computeBoundingSphere(); im.renderOrder = 3; poolMesh = im;
    group.add(im); disposables.push(m, g); quiet.push(m);
  }

  // ---------------------------------------------------------------- layer 10: steam (one instanced sprite draw) and dust motes
  const roadsGroup = scene.getObjectByName('roads');
  const vents = roadsGroup?.userData?.steamVents || [];
  const steamCol = uniform(new THREE.Color(0.6, 0.6, 0.6));
  if (vents.length && !off.has('steam')) {
    const PER = LOW ? 14 : 24, N = PER * vents.length;
    const vbuf = vents.map(v => new THREE.Vector3(v.x, v.y, v.z));
    const vu = vbuf.map(v => uniform(v));
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false });
    const id = instanceIndex.toFloat();
    const vi = id.mod(vents.length);
    const seed = hash(id.add(17));
    const age = fract(time.mul(0.12).add(seed));
    let base = vu[0];
    for (let i = 1; i < vu.length; i++) base = select(vi.equal(i), vu[i], base);
    const drift = vec3(sin(time.mul(0.3).add(seed.mul(6.28))).mul(0.4).add(0.6), 0, hash(id.add(3)).sub(0.5).mul(0.6));
    m.positionNode = base.add(vec3(hash(id.add(5)).sub(0.5).mul(0.5), 0.05, hash(id.add(9)).sub(0.5).mul(0.5))).add(drift.mul(age.mul(1.6))).add(vec3(0, age.mul(age.oneMinus().mul(0.6).add(0.4)).mul(3.2), 0));
    m.scaleNode = vec2(age.mul(1.8).add(0.35));
    m.rotationNode = seed.mul(6.28).add(time.mul(0.2));
    const r = length(uv().sub(0.5)).mul(2);
    const soft = smoothstep(1, 0.1, r).mul(smoothstep(0, 0.12, age)).mul(age.oneMinus().pow(1.5)).mul(0.22);
    m.colorNode = vec4(steamCol, 1);
    m.opacityNode = soft;
    m.fog = true;
    const s = new THREE.Sprite(m); s.count = N; s.frustumCulled = false; s.name = 'steam'; s.renderOrder = 5;
    group.add(s); disposables.push(m); quiet.push(m);
  }
  const dustK = uniform(0);
  if (HIGH && !off.has('dust')) {
    const N = 260;
    const m = new THREE.SpriteNodeMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending });
    const id = instanceIndex.toFloat();
    const cell = vec3(hash(id), hash(id.add(1)), hash(id.add(2))).mul(vec3(16, 6, 16));
    const drift = vec3(time.mul(0.11), sin(time.mul(0.2).add(id)).mul(0.3), time.mul(0.07));
    // wrap motes into a 16 × 6 × 16 m box that follows the camera
    const box = vec3(16, 6, 16);
    const rel = fract(cell.add(drift).sub(cameraPosition).div(box)).sub(0.5).mul(box);
    m.positionNode = cameraPosition.add(rel).add(vec3(0, 1.2, 0));
    m.scaleNode = vec2(0.018);
    const toCam = normalize(rel);
    const phase = pow(max(dot(toCam.negate(), u.sunDir), 0), 6).mul(0.85).add(0.15); // forward scatter: glints toward the sun
    const r = length(uv().sub(0.5)).mul(2);
    m.colorNode = vec4(u.sunCol.mul(phase).mul(dustK).mul(smoothstep(1, 0, r)), 1);
    m.fog = false;
    const s = new THREE.Sprite(m); s.count = N; s.frustumCulled = false; s.name = 'dust'; dustMesh = s;
    group.add(s); disposables.push(m); quiet.push(m);
  }

  // ---------------------------------------------------------------- post (layers 5, 6, 9 god rays, 11 bloom, 15)
  const grade = uniform(1), vign = uniform(1), grainK = uniform(LOW ? 0 : 0.012);
  const bloomStrength = { day: 0.1, night: 0.32 };
  let pipeline = null, bloomPass = null, godPass = null, godK = uniform(0), aoPass = null;
  if (usePost) {
    const wantAO = !LOW && !off.has('ao'), wantSSR = HIGH && !off.has('ssr'), wantGod = HIGH && !off.has('godrays') && SHADOW;
    const wantTRAA = !LOW && !off.has('aa'), wantSMAA = LOW && !off.has('aa');
    const needMRT = wantAO || wantSSR || wantTRAA;
    const scenePass = pass(scene, camera);
    if (needMRT) {
      const outs = { output };
      if (wantAO || wantSSR) outs.normal = packNormalToRGB(normalView);
      if (wantSSR) outs.metalrough = vec2(metalness, roughness);
      if (wantTRAA) outs.velocity = velocity;
      scenePass.setMRT(mrt(outs));
      const zeros = {}; for (const k of Object.keys(outs)) if (k !== 'output') zeros[k] = vec4(0);
      for (const m of quiet) m.mrtNode = mrt(zeros);
      if (outs.normal) scenePass.getTexture('normal').type = THREE.UnsignedByteType;
      if (outs.metalrough) scenePass.getTexture('metalrough').type = THREE.UnsignedByteType;
    }
    const colorTex = scenePass.getTextureNode('output');
    const depthTex = scenePass.getTextureNode('depth');
    let col = colorTex;
    let nrm = null;
    let nrmS = null;
    if (wantAO || wantSSR) {
      const nTex = scenePass.getTextureNode('normal');
      nrm = unpackRGBToNormal(nTex);
      nrmS = sample(c => unpackRGBToNormal(nTex.sample(c)));
    }
    if (wantAO) {
      aoPass = ao(depthTex, nrmS, camera);
      aoPass.resolutionScale = 0.5; aoPass.radius.value = 0.6; aoPass.distanceExponent.value = 1.5; aoPass.thickness.value = 1.2;
      aoPass.samples.value = HIGH ? 16 : 10;
      const aoV = aoPass.getTextureNode().r;
      col = vec4(col.rgb.mul(mix(float(1), aoV, 0.8)), col.a);
    }
    if (wantSSR) {
      const mr = scenePass.getTextureNode('metalrough');
      const ssrPass = ssr(colorTex, depthTex, nrmS, { metalnessNode: mr.r, roughnessNode: mr.g, reflectNonMetals: true, camera });
      ssrPass.resolutionScale = 0.5; ssrPass.maxDistance.value = 40; ssrPass.thickness.value = 0.25; ssrPass.quality.value = 0.5;
      const s = ssrPass; // premultiplied reflected radiance, coverage in alpha, no BRDF
      const nv = clamp(nrm.z, 0, 1);
      const F = float(0.04).add(float(0.96).mul(pow(float(1).sub(nv), 5)));
      const rough = mr.g;
      const k = F.mul(smoothstep(0.45, 0.05, rough)).mul(0.8).add(mr.r.mul(0.3)).mul(step(0.01, rough)); // rough 0 = overlays that write no material data (library clamps ≥ 0.03)
      col = vec4(col.rgb.add(s.rgb.mul(k)), col.a);
    }
    if (wantGod) {
      godPass = godrays(depthTex, camera, sun);
      godPass.resolutionScale = 0.5; godPass.raymarchSteps.value = 40; godPass.density.value = 0.5; godPass.maxDensity.value = 0.45;
      col = vec4(col.rgb.add(u.sunCol.mul(godPass.getTextureNode().r).mul(godK)), col.a);
    }
    if (!off.has('bloom')) {
      bloomPass = bloom(col, bloomStrength.day, 0.25, 1.2);
      if (LOW) bloomPass.resolutionScale = 0.5;
      col = col.add(bloomPass);
    }
    if (wantTRAA) col = traa(col, depthTex, scenePass.getTextureNode('velocity'), camera);
    let out = renderOutput(col);
    if (!off.has('grade')) {
      const lum = luminance(out.rgb);
      const w = smoothstep(0.2, 0.85, lum);
      let g = out.rgb.mul(mix(vec3(0.965, 1.0, 1.035), vec3(1.035, 1.0, 0.955), w)); // teal shadows, warm highlights
      g = mix(out.rgb, g.mul(0.975).add(0.01), grade); // slightly lifted blacks
      const vv = length(screenUV.sub(0.5).mul(vec2(1.0, 0.8))).mul(1.4);
      g = g.mul(float(1).sub(pow(vv, 2.6).mul(0.32).mul(vign)));
      const n = hash(screenUV.x.mul(1931.7).add(screenUV.y.mul(7919.3)).add(fract(time.mul(13.1)).mul(311)));
      g = g.add(n.sub(0.5).mul(grainK));
      out = vec4(g, out.a);
    }
    if (wantSMAA) out = smaa(out);
    pipeline = new THREE.RenderPipeline(renderer);
    pipeline.outputColorTransform = false;
    pipeline.outputNode = out;
    const dbg = typeof location !== 'undefined' && new URLSearchParams(location.search).get('fdbg');
    if (dbg === 'mr' && wantSSR) pipeline.outputNode = vec4(scenePass.getTextureNode('metalrough').rg, 0, 1);
    if (dbg === 'n' && nrm) pipeline.outputNode = vec4(scenePass.getTextureNode('normal').rgb, 1);
  }

  // ---------------------------------------------------------------- HUD (small, top right; date under the clock)
  const hud = document.getElementById('hud-clock');
  let hudDate = document.getElementById('hud-date');
  if (hud && !hudDate) {
    hudDate = document.createElement('div'); hudDate.id = 'hud-date';
    Object.assign(hudDate.style, { position: 'absolute', top: '44px', right: '22px', fontSize: '11px', letterSpacing: '.18em', opacity: '.8', textShadow: '0 1px 3px #0008' });
    hud.parentNode.appendChild(hudDate);
    hud.style.fontFamily = '"Helvetica Neue",Arial,sans-serif';
  }
  const MON = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'];

  // ---------------------------------------------------------------- per-frame drive (layer 12)
  const buildingsGroup = scene.getObjectByName('buildings');
  const lampMat = tex?.mat?.streetLamp;
  const sunV = new THREE.Vector3(), tmpC = new THREE.Color();
  let lastBakeEl = 1e9, lastBakeMin = -1e9, lastHud = '', envSet = false;
  const finStats = window.__finStats = { quality, sunEl: 0, sunAz: 0, moon: false, lampOn: 0, exposure: 1, passes: [] };
  if (usePost) finStats.passes = ['scene', !LOW && !off.has('ao') && 'gtao', HIGH && !off.has('ssr') && 'ssr', HIGH && SHADOW && !off.has('godrays') && 'godrays', !off.has('bloom') && 'bloom', !off.has('aa') && (LOW ? 'smaa' : 'traa'), 'output'].filter(Boolean);
  let lampTimer = 0;

  function drive(minutes, dt) {
    const s = solar(minutes);
    const el = s.elApp;
    const sky = skyKey(el);
    const sd = dirOf(Math.max(el, -6), s.az);
    // light: sun above ~ −1.5°, moon (first quarter, ~90° east of the sun) once the sky is dark
    const sunI = 3.4 * sstep(-1.2, 3.5, el) * (0.75 + 0.25 * sstep(4, 20, el));
    const m = solar(minutes, -95, 2 * D2R);
    const moonI = 0.12 * sstep(-4, -10, el) * sstep(0, 12, m.elApp);
    const useMoon = sunI < 0.001 && moonI > 0;
    const ld = useMoon ? dirOf(m.elApp, m.az) : dirOf(Math.max(el, 0.5), s.az);
    L.set(ld[0], ld[1], ld[2]).normalize();
    const sc3 = sunColorAt(el);
    if (useMoon) { sun.color.setRGB(0.55, 0.65, 0.9); sun.intensity = moonI; } else { sun.color.setRGB(...sc3); sun.intensity = sunI; }
    sun.castShadow = SHADOW && (useMoon ? moonI > 0.02 : sunI > 0.02);
    placeShadow();

    const night = sstep(-2, -12, el); // 0 day → 1 night
    const lampOn = sstep(-0.5, -2.5, el); // photocells: civil dusk ≈ 17:20–17:30
    P = { sun: sd, zen: sky.zen, hs: sky.hs, ha: sky.ha, glow: sky.glow, ground: [sky.ground[0] + 0.03 * lampOn, sky.ground[1] + 0.02 * lampOn, sky.ground[2] + 0.008 * lampOn], disc: el > -1 ? 40 * sstep(-1, 1, el) : 0, sunCol: sc3, city: lampOn };
    u.sunDir.value.set(sd[0], sd[1], sd[2]).normalize();
    u.zen.value.setRGB(...sky.zen); u.hs.value.setRGB(...sky.hs); u.ha.value.setRGB(...sky.ha); u.glow.value.setRGB(...sky.glow);
    u.disc.value = P.disc; u.sunCol.value.setRGB(...sc3); u.stars.value = night; u.city.value = lampOn; u.skyNight.value = lampOn;
    // fog: thicker toward dusk (marine layer), lower and thinner by night so lamps read
    u.fogDensity.value = lerp(1 / 750, 1 / 560, sstep(6, -2, el)) * lerp(1, 0.85, night);
    u.fogMax.value = lerp(0.72, 0.8, night); u.fogSunK.value = 0.6 * sstep(-3, 2, el);
    // IBL bake at a low rate
    if (Math.abs(el - lastBakeEl) > 0.35 || Math.abs(minutes - lastBakeMin) > 6 || !envSet) {
      bakeEnv(); lastBakeEl = el; lastBakeMin = minutes;
      if (!envSet) { scene.environment = envTex; tex?.setEnvMap?.(envTex); envSet = true; }
    }
    scene.environmentIntensity = 1;
    // exposure: daylight 1.0, golden lifts a little, night opens up but stays dark
    const exposure = lerp(lerp(1.0, 1.2, sstep(8, 0, el)), 2.4, sstep(-1, -10, el));
    renderer.toneMappingExposure = exposure;
    // shared hooks for other parts
    if (U.sunDir) U.sunDir.value.copy(useMoon ? L : u.sunDir.value);
    if (U.sunColor) U.sunColor.value.setRGB(...(useMoon ? [0.1, 0.12, 0.16] : sc3.map(c => c * sstep(-1.5, 2, el) + 0.05)));
    if (U.translucency) U.translucency.value = 0.9 * sstep(-1, 3, el);
    if (U.wetness) U.wetness.value = 0.6 + 0.05 * night; // damp January day after rain; dew raises it a touch at night
    // lamps
    if (lampMat) lampMat.emissiveIntensity = lerp(0.15, 8, lampOn);
    lampTimer -= dt;
    if (NL && lampTimer <= 0) {
      lampTimer = 0.25;
      const cp = camera.position;
      camera.getWorldDirection(_f);
      const scored = lampHeads.map(p => { const dx = p.x - cp.x, dz = p.z - cp.z, d = Math.hypot(dx, dz); return [d - Math.max(0, (dx * _f.x + dz * _f.z) / Math.max(d, 1)) * 12, p]; }).sort((a, b) => a[0] - b[0]);
      for (let i = 0; i < NL; i++) lampLights[i].position.copy(scored[i][1]);
    }
    for (const l of lampLights) l.intensity = 70 * lampOn;
    poolK.value = 0.12 * lampOn;
    if (poolMesh) poolMesh.visible = lampOn > 0.001;
    // post uniforms
    if (bloomPass) { bloomPass.strength.value = lerp(bloomStrength.day, bloomStrength.night, lampOn); bloomPass.threshold.value = lerp(1.6, 1.1, lampOn); }
    godK.value = 0.35 * sstep(-0.5, 2, el) * (1 - sstep(15, 30, el));
    dustK.value = 0.5 * sstep(-0.5, 2, el) + 0.08 * lampOn;
    if (dustMesh) dustMesh.visible = dustK.value > 0.001;
    // steam: lit by the sky (and the lamps at night)
    tmpC.setRGB(sky.ha[0] * 0.5 + sky.zen[0] * 0.5 + sc3[0] * sunI * 0.04 + 0.12 * lampOn, sky.ha[1] * 0.5 + sky.zen[1] * 0.5 + sc3[1] * sunI * 0.04 + 0.07 * lampOn, sky.ha[2] * 0.5 + sky.zen[2] * 0.5 + sc3[2] * sunI * 0.04 + 0.03 * lampOn);
    steamCol.value.copy(tmpC);
    Object.assign(finStats, { sunEl: +el.toFixed(2), sunAz: +s.az.toFixed(1), moon: useMoon, lampOn: +lampOn.toFixed(2), exposure: +exposure.toFixed(2), shadowR: shadowCam.R });
  }

  return {
    group,
    update(state, dt) {
      const t = state.time;
      drive(t.minutes, dt || 0);
      if (hud) {
        const m = Math.floor(t.minutes), h = Math.floor(m / 60) % 24;
        const txt = `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
        if (txt !== lastHud) { hud.textContent = txt; lastHud = txt; if (hudDate) hudDate.textContent = `${(t.weekday || 'FRI').toUpperCase()} ${t.day} ${MON[(t.month || 1) - 1]} ${t.year || 2000}`; }
      }
    },
    render(r, s, c) {
      if (pipeline) pipeline.render(); else r.render(s, c);
    },
    resize() { /* RenderPipeline follows the renderer's drawing-buffer size */ },
    dispose() {
      pipeline?.dispose?.();
      for (const m of disposables) m.dispose();
      envTex.dispose();
      scene.backgroundNode = null; scene.fogNode = null; scene.environment = null;
      group.clear();
    },
  };
}
