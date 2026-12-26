// Standard viewpoints (RULEBOOK §8). pos / target in world metres.
export const CAMS = {
  aerial:            { pos: [-150, 150, 190], target: [0, 0, 0], fov: 45 },
  park:              { pos: [-70, 1.7, 2], target: [40, 2.5, -1], fov: 60 },
  sp_street:         { pos: [-40, 1.7, -22], target: [20, 3, -24], fov: 60 },
  corner_2nd_bryant: { pos: [134, 1.7, 93], target: [100, 6, 60], fov: 60 }, // across the junction, on the far corner sidewalk, looking back at the block corner
  brannan:           { pos: [-90, 1.7, -73], target: [40, 6, -84], fov: 60 }, // on the north sidewalk, clear of the parking lane
  player:            null, // default third-person camera at spawn
};
