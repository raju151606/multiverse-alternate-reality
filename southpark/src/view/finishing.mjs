// FINISHING builder owns this file. Placeholder: sun + sky colour + fog, plain render.
import { FAR_EXTENT } from './roads.mjs';
export function build({ THREE, scene, tex }) {
  // Interim (coordinator): image-based light from the texture library's golden-hour sky, until the finishing builder lands.
  if (tex?.envMap) { scene.environment = tex.envMap; scene.environmentIntensity = 1.0; }
  scene.background = new THREE.Color('#c9b9a0');
  scene.fog = new THREE.Fog('#c9b9a0', 120, FAR_EXTENT); // opaque by the edge of the drawn world
  const hemi = new THREE.HemisphereLight('#bcd0e6', '#5a4a3a', 0.25);
  const sun = new THREE.DirectionalLight('#ffd2a0', 3);
  sun.position.set(-120, 45, 90); sun.castShadow = true;
  const sc = sun.shadow.camera; sc.left = sc.bottom = -140; sc.right = sc.top = 140; sc.far = 500;
  sun.shadow.mapSize.set(2048, 2048);
  const group = new THREE.Group(); group.add(hemi, sun, sun.target);
  const hud = document.getElementById('hud-clock');
  if (tex?.uniforms?.sunDir) tex.uniforms.sunDir.value.copy(sun.position).normalize();
  if (tex?.uniforms?.sunColor) tex.uniforms.sunColor.value.set('#ffd2a0');
  return {
    group,
    update(state) {
      if (!hud) return;
      const m = Math.floor(state.time.minutes), h = Math.floor(m / 60) % 24;
      hud.textContent = `${((h + 11) % 12) + 1}:${String(m % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
    },
  };
}
