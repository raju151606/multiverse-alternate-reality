// TEXTURES builder owns this file. Placeholder library: flat colours.
// Contract: createTextureLibrary(THREE, renderer, quality) → { mat: {name: Material}, tex: {name: Texture}, makeCanvasTexture, makeSignAtlas }
export function createTextureLibrary(THREE, renderer, quality) {
  const mats = {};
  const base = {
    asphalt: '#3a3a3c', asphaltWorn: '#4a4846', sidewalk: '#a9a49a', curb: '#b5b0a5', lawn: '#5d7a3a', path: '#b8a27c', lot: '#8d887e',
    brickRed: '#8e4a36', brickOxblood: '#7a3b2e', brickPainted: '#d8cbb0', stucco: '#c9bda4', woodSiding: '#8f9e83', trim: '#ece6d8',
    glass: '#2a3a48', metalDark: '#2b2d30', metalPaint: '#5a6a5e', roof: '#3b3a38', concrete: '#9a958b', paintWhite: '#e8e4da', paintYellow: '#d9b440',
    carPaint: '#ffffff', tire: '#151515', chrome: '#c8ccd0', skin: '#c89a7a', cloth: '#556070', foliage: '#3f5a2a', bark: '#4a3b2e',
  };
  for (const [k, c] of Object.entries(base)) mats[k] = new THREE.MeshStandardMaterial({ color: c, roughness: 0.85 });
  const mat = new Proxy(mats, { get(t, k) { if (!(k in t) && typeof k === 'string') { console.warn('[tex] missing material', k); t[k] = new THREE.MeshStandardMaterial({ color: '#ff00ff' }); } return t[k]; } });
  function makeCanvasTexture(w, h, draw, { repeat = true, srgb = true } = {}) {
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    draw(c.getContext('2d'), w, h);
    const t = new THREE.CanvasTexture(c);
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  }
  return { mat, tex: {}, makeCanvasTexture, makeSignAtlas: null };
}
