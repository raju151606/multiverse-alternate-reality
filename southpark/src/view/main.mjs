// Coordinator-owned entry point: renderer, loop, camera, input → sim. See RULEBOOK §5, §9.
import * as THREE from 'three/webgpu';
import { createWorld, FIXED_DT } from '../sim/world.mjs';
import { makeRng } from '../sim/rng.mjs';
import { createTextureLibrary } from './textures.mjs';
import * as roads from './roads.mjs';
import * as buildings from './buildings.mjs';
import * as cars from './cars.mjs';
import * as people from './people.mjs';
import * as finishing from './finishing.mjs';
import { CAMS } from './cams.mjs';

const params = new URLSearchParams(location.search);
const quality = params.get('q') || localStorage.getItem('sp2000.q') || 'high';
const fixedCam = params.get('cam');
const paused = params.get('pause') === '1';
const startT = params.get('t'); // "HH:MM"
const startMinutes = startT ? (+startT.split(':')[0]) * 60 + (+startT.split(':')[1] || 0) : undefined;

async function main() {
if (params.has('shot')) document.body.classList.add('shot');
const canvas = document.getElementById('view');
// WebGPU first, automatic WebGL2 fallback (?gl=1 forces WebGL2).
const renderer = new THREE.WebGPURenderer({ canvas, antialias: false, powerPreference: 'high-performance', forceWebGL: params.get('gl') === '1' });
await renderer.init();
window.__backend = renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl2';
document.body.dataset.backend = window.__backend;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap; // PCFSoft was removed in WebGPURenderer; finishing may switch to VSM
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(60, 1, 0.1, 1400);

globalThis.__RAPIER_WASM_URL__ = new URL('assets/rapier.wasm', location.href).href;
const world = await createWorld({ seed: +(params.get('seed') || 2000), startMinutes });
const tex = await createTextureLibrary(THREE, renderer, quality);
const off = new Set((params.get('off') || '').split(',').filter(Boolean)); // debug: features to switch off (RULEBOOK §9)
const ctx = { off, THREE, scene, renderer, camera, layout: world.layout, tex, quality, rng: s => makeRng('view:' + s), world: null };
// world is NOT exposed to view modules for writing; they receive state in update().

const modules = [];
for (const [name, mod] of [['roads', roads], ['buildings', buildings], ['cars', cars], ['people', people], ['finishing', finishing]]) {
  const t0 = performance.now();
  try {
    const m = (await mod.build(ctx)) || {};
    if (m.group) { m.group.name = name; scene.add(m.group); }
    m.name = name; modules.push(m);
  } catch (e) { console.error('[build]', name, e); }
  (window.__buildTimes ||= {})[name] = Math.round(performance.now() - t0);
}
const fin = modules.find(m => m.name === 'finishing') || {};

// ---------- input ----------
const keys = new Set();
const input = { moveX: 0, moveZ: 0, run: false, fastTime: false };
addEventListener('keydown', e => {
  keys.add(e.code);
  if (e.code === 'KeyT') input.fastTime = !input.fastTime;
  if (e.code === 'KeyQ') { const tiers = ['low', 'medium', 'high']; localStorage.setItem('sp2000.q', tiers[(tiers.indexOf(quality) + 1) % 3]); location.reload(); }
  if (e.code === 'KeyH') document.body.classList.toggle('nohud');
});
addEventListener('keyup', e => keys.delete(e.code));
addEventListener('blur', () => keys.clear());

const cam = { yaw: world.state.player.heading + Math.PI, pitch: 0.28, dist: 5.2, x: 0, y: 0, z: 0, init: false };
let dragging = false, lastX = 0, lastY = 0;
canvas.addEventListener('pointerdown', e => {
  if (e.pointerType === 'touch') return;
  dragging = true; lastX = e.clientX; lastY = e.clientY; canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener('pointermove', e => {
  if (!dragging) return;
  cam.yaw -= (e.clientX - lastX) * 0.005; cam.pitch += (e.clientY - lastY) * 0.004;
  lastX = e.clientX; lastY = e.clientY;
});
canvas.addEventListener('pointerup', () => { dragging = false; });
canvas.addEventListener('wheel', e => { cam.dist = Math.min(14, Math.max(2.5, cam.dist * (1 + Math.sign(e.deltaY) * 0.1))); e.preventDefault(); }, { passive: false });

// touch: left half = stick, right half = camera drag
const touch = { stick: null, look: null, sx: 0, sz: 0 };
canvas.addEventListener('touchstart', e => {
  for (const t of e.changedTouches) {
    if (t.clientX < innerWidth / 2 && !touch.stick) touch.stick = { id: t.identifier, x: t.clientX, y: t.clientY };
    else if (!touch.look) touch.look = { id: t.identifier, x: t.clientX, y: t.clientY };
  }
  e.preventDefault();
}, { passive: false });
canvas.addEventListener('touchmove', e => {
  for (const t of e.changedTouches) {
    if (touch.stick && t.identifier === touch.stick.id) {
      const dx = (t.clientX - touch.stick.x) / 50, dy = (t.clientY - touch.stick.y) / 50;
      touch.sx = Math.max(-1.6, Math.min(1.6, dx)); touch.sz = Math.max(-1.6, Math.min(1.6, dy));
    } else if (touch.look && t.identifier === touch.look.id) {
      cam.yaw -= (t.clientX - touch.look.x) * 0.006; cam.pitch += (t.clientY - touch.look.y) * 0.005;
      touch.look.x = t.clientX; touch.look.y = t.clientY;
    }
  }
  e.preventDefault();
}, { passive: false });
canvas.addEventListener('touchend', e => {
  for (const t of e.changedTouches) {
    if (touch.stick && t.identifier === touch.stick.id) { touch.stick = null; touch.sx = touch.sz = 0; }
    if (touch.look && t.identifier === touch.look.id) touch.look = null;
  }
});

function readInput() {
  let f = 0, s = 0;
  if (keys.has('KeyW') || keys.has('ArrowUp')) f += 1;
  if (keys.has('KeyS') || keys.has('ArrowDown')) f -= 1;
  if (keys.has('KeyD') || keys.has('ArrowRight')) s += 1;
  if (keys.has('KeyA') || keys.has('ArrowLeft')) s -= 1;
  f -= touch.sz; s += touch.sx;
  // camera-relative → world direction. Camera looks along (−sin yaw, −cos yaw).
  const fx = -Math.sin(cam.yaw), fz = -Math.cos(cam.yaw);
  const rx = -fz, rz = fx; // right = forward × up
  input.moveX = fx * f + rx * s; input.moveZ = fz * f + rz * s;
  input.run = keys.has('ShiftLeft') || keys.has('ShiftRight') || Math.hypot(touch.sx, touch.sz) > 1.3;
}

// ---------- camera ----------
let camDist = 5.2;
function updateCamera(dt) {
  if (fixedCam && CAMS[fixedCam]) {
    const c = CAMS[fixedCam];
    camera.position.set(...c.pos); camera.lookAt(...c.target);
    if (camera.fov !== c.fov) { camera.fov = c.fov; camera.updateProjectionMatrix(); }
    return;
  }
  cam.pitch = Math.max(-0.15, Math.min(1.2, cam.pitch));
  const p = world.state.player;
  // ease the camera behind the player while walking (GTA-style), unless the user is dragging
  if (p.moving && !dragging && !touch.look) {
    let want = p.heading + Math.PI, d = want - cam.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    cam.yaw += d * Math.min(1, dt * 1.2);
  }
  const tx = p.x, ty = p.y + 1.55, tz = p.z;
  if (!cam.init) { cam.x = tx; cam.y = ty; cam.z = tz; cam.init = true; }
  const k = Math.min(1, dt * 10);
  cam.x += (tx - cam.x) * k; cam.y += (ty - cam.y) * k; cam.z += (tz - cam.z) * k;
  let dist = cam.dist;
  // pull the camera in rather than through walls (physics ray from the head toward the camera)
  const dx = Math.sin(cam.yaw) * Math.cos(cam.pitch), dy = Math.sin(cam.pitch), dz = Math.cos(cam.yaw) * Math.cos(cam.pitch);
  const hit = world.raycast(cam.x, cam.y, cam.z, dx, dy, dz, cam.dist + 0.3);
  if (hit !== null) dist = Math.max(0.8, hit - 0.3);
  camDist += (dist - camDist) * Math.min(1, dt * (dist < camDist ? 20 : 3));
  dist = camDist;
  camera.position.set(
    cam.x + Math.sin(cam.yaw) * Math.cos(cam.pitch) * dist,
    Math.max(world.layout.groundHeight(cam.x, cam.z) + 0.4, cam.y + Math.sin(cam.pitch) * dist),
    cam.z + Math.cos(cam.yaw) * Math.cos(cam.pitch) * dist);
  camera.lookAt(cam.x, cam.y + 0.1, cam.z);
  if (camera.fov !== 60) { camera.fov = 60; camera.updateProjectionMatrix(); }
}

// ---------- loop ----------
function resize() {
  const w = innerWidth, h = innerHeight;
  // Pixel budget (RULEBOOK §2): never render more than ~1080p worth of pixels, so post targets stay inside the GPU cap.
  const tierMax = quality === 'high' ? 1.5 : 1;
  renderer.setPixelRatio(Math.min(devicePixelRatio, tierMax, Math.sqrt((1920 * 1080) / (w * h))));
  renderer.setSize(w, h, false); camera.aspect = w / h; camera.updateProjectionMatrix();
  fin.resize?.(w, h);
}
addEventListener('resize', resize); resize();

let acc = 0, last = performance.now(), frames = 0, fpsT = 0, fps = 0;
const stats = window.__stats = { calls: 0, triangles: 0, fps: 0, textures: 0, geometries: 0, frames: 0 };
function frame(now = performance.now()) {
  const dt = Math.max(0, Math.min(0.1, (now - last) / 1000)); last = now; // rAF time can predate `last` on the first frame
  readInput();
  if (!paused) {
    acc += dt;
    let n = 0;
    while (acc >= FIXED_DT && n++ < 6) { world.step(FIXED_DT, input); acc -= FIXED_DT; }
    if (n >= 6) acc = 0;
  }
  updateCamera(dt);
  for (const m of modules) { try { m.update?.(world.state, dt, ctx); } catch (e) { if (!m._err) console.error('[update]', m.name, e); m._err = true; } }
  if (fin.render) fin.render(renderer, scene, camera, dt); else renderer.render(scene, camera);
  frames++; fpsT += dt; if (fpsT > 1) { fps = frames / fpsT; frames = 0; fpsT = 0; }
  Object.assign(stats, { calls: renderer.info.render.drawCalls, triangles: renderer.info.render.triangles, fps: Math.round(fps), textures: renderer.info.memory.textures, geometries: renderer.info.memory.geometries, backend: window.__backend });
  stats.frames++;
  if (stats.frames === 8) { window.__ready = true; document.body.classList.add('ready'); }
}
renderer.setAnimationLoop(frame);
}
main().catch(e => { console.error(e); document.getElementById('loading').textContent = 'Could not start: ' + e.message; });
