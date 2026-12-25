// Standard viewpoints (RULEBOOK §8). pos / target in world metres.
export const CAMS = {
  aerial:            { pos: [-150, 150, 190], target: [0, 0, 0], fov: 45 },
  park:              { pos: [-70, 1.7, 2], target: [40, 2.5, -1], fov: 60 },
  sp_street:         { pos: [-40, 1.7, -22], target: [20, 3, -24], fov: 60 },
  corner_2nd_bryant: { pos: [106, 1.7, 63], target: [140, 6, 100], fov: 60 },
  brannan:           { pos: [-90, 1.7, -76], target: [40, 6, -84], fov: 60 },
  player:            null, // default third-person camera at spawn
};
