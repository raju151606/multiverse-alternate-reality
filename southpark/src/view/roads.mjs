// ROADS builder owns this file. Placeholder: one ground plane.
export function build({ THREE, tex }) {
  const g = new THREE.Mesh(new THREE.PlaneGeometry(700, 700).rotateX(-Math.PI / 2), tex.mat.asphalt);
  g.receiveShadow = true;
  return { group: g };
}
