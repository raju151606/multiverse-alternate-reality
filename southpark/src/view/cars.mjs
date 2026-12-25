// CARS builder owns this file. Placeholder: one box per parked car (not instanced — replace).
export function build({ THREE, tex }) {
  const group = new THREE.Group();
  let built = false;
  return {
    group,
    update(state) {
      if (built) return; built = true;
      for (const p of state.parked) {
        const m = new THREE.Mesh(new THREE.BoxGeometry(1.8, 1.4, 4.7), tex.mat.carPaint);
        m.position.set(p.x, 0.7, p.z); m.rotation.y = p.heading; m.castShadow = true;
        group.add(m);
      }
    },
  };
}
