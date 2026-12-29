// TEXTURES builder: the Poly Haven (CC0) PBR sets this slice ships, shared by
// tools/fetch-textures.mjs and tools/pack-textures.mjs. Keep it short: every set costs
// download weight (RULEBOOK §2).
//   id     Poly Haven asset id (https://polyhaven.com/a/<id>)
//   res    source resolution to download ('1k' | '2k'; 2k only for asphalt, sidewalk and brick)
//   size   colour map size shipped (px); normals ship at `nsize`, the ORH map (AO, rough, height) at `rsize`
//   rot    rotate 90° (vertical planks → horizontal clapboard)
//   tile   physical tile size in metres used at runtime (default: Poly Haven's own dimensions)
//   joints bake sidewalk expansion joints at the tile edges (offline procedural overlay)
//   hero   normal map as UASTC (+RDO, zstd); other normals are ETC1S in normal-map mode
//   disp   also fetch the displacement map: packed into ORH.b for parallax / relief
export const SETS = [
  { id: 'asphalt_02',                     res: '2k', size: 2048, nsize: 512, hero: true, rsize: 512, use: 'asphaltWorn (outer streets): weathered grey asphalt with tar-sealed cracks' },
  { id: 'clean_asphalt',                  res: '1k', size: 1024, nsize: 512, rsize: 512, use: 'asphalt (South Park St), wetAsphalt' },
  { id: 'tarred_gravel',                  res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'asphaltPatch, roofGravel, roofTar (tinted)' },
  { id: 'brushed_concrete_03',            res: '2k', size: 2048, nsize: 512, hero: true, rsize: 512, tile: 1.5, joints: true, disp: true, use: 'sidewalk, curb, gutter, concrete: broom-finished concrete, expansion joints baked every 1.5 m' },
  { id: 'cracked_concrete',               res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'lotPaving: cracked concrete' },
  { id: 'red_brick_03',                   res: '1k', size: 1024, nsize: 512, rsize: 512, hero: true, disp: true, use: 'brickRed: industrial red brick' },
  { id: 'brick_wall_10',                  res: '1k', size: 1024, nsize: 512, hero: true, rsize: 512, disp: true, use: 'brickOxblood: dark oxblood brick' },
  { id: 'whitewashed_brick',              res: '1k', size: 1024, nsize: 512, rsize: 512, disp: true, use: 'brickPainted: painted brick (tinted cream)' },
  { id: 'white_planks_clean',             res: '1k', size: 1024, nsize: 512, rsize: 512, rot: true, disp: true, use: 'woodSiding, trim: white painted boards (rotated to horizontal)' },
  { id: 'white_stucco',                   res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'stucco (tinted)' },
  { id: 'corrugated_iron_02',             res: '1k', size: 1024, nsize: 512,  rsize: 512, disp: true, use: 'corrugated: galvanised sheet' },
  { id: 'painted_metal_shutter',          res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'rollupDoor, metalPaint' },
  { id: 'leafy_grass',                    res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'lawn, lawnDry (tinted)' },
  { id: 'bark_platanus',                  res: '1k', size: 1024, nsize: 512,  rsize: 512, disp: true, use: 'bark: London plane (Platanus) mottled bark' },
  // interiors (phase2): walls, floorboards and office carpet inside the buildings that can be entered
  { id: 'painted_plaster_wall',           res: '1k', size: 1024, nsize: 256,  rsize: 256, use: 'interior walls and ceilings: painted plaster (tinted per room)' },
  { id: 'wood_floor_worn',                res: '1k', size: 1024, nsize: 256,  rsize: 256, use: 'interior floorboards (Victorian flats, back rooms)' },
  { id: 'dirty_carpet',                   res: '1k', size: 512,  nsize: 256,  rsize: 256, use: 'interior office carpet (tinted grey-blue)' },
  { id: 'stadium_limestone_gravel_floor', res: '1k', size: 1024, nsize: 512,  rsize: 512, use: 'path: decomposed granite' },
];
// Poly Haven map names per local file key.
export const MAPS = { diff: 'Diffuse', nor_gl: 'nor_gl', arm: 'arm', disp: 'Displacement' };
