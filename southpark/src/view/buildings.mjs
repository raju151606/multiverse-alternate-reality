// BUILDINGS builder owns this file. Placeholder: one box per lot.
export function build({ THREE, layout, tex }) {
  const group = new THREE.Group();
  for (const l of layout.lots) {
    if (l.arch === 'parking') continue;
    const h = l.arch === 'victorian' ? l.stories * 3.3 + 1.2 : 4.2 + (l.stories - 1) * 3.8;
    const m = new THREE.Mesh(new THREE.BoxGeometry(l.x1 - l.x0, h, l.z1 - l.z0), tex.mat.brickRed);
    m.position.set((l.x0 + l.x1) / 2, h / 2, (l.z0 + l.z1) / 2);
    m.castShadow = m.receiveShadow = true;
    group.add(m);
  }
  return { group };
}
