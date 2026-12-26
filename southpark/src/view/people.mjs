// PEOPLE builder owns this file. Placeholder: player capsule.
export function build({ THREE, tex }) {
  const player = new THREE.Mesh(new THREE.CapsuleGeometry(0.25, 1.2, 4, 8), tex.mat.cloth);
  player.castShadow = true;
  return {
    group: player,
    update(state) { const p = state.player; player.position.set(p.x, p.y + 0.85, p.z); player.rotation.y = p.heading; },
  };
}
