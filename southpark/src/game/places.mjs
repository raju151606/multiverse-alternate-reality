// Where the life simulation's places are on the block: each life place gets an anchor (a door on the
// sidewalk, a park bench, a gateway off the map) and the ped-graph node beside it. Also the reverse:
// which life place the player's body is in. Plain data: no three.js, no DOM (tested in node).
import { namedLots, lotDoor, findLot } from '../sim/landmarks.mjs';

const hyp = Math.hypot;

export function nearestNode(graph, x, z, pred) {
  let best = -1, bd = Infinity;
  graph.nodes.forEach((n, i) => { if (pred && !pred(n, i)) return; const d = hyp(n.x - x, n.z - z); if (d < bd) { bd = d; best = i; } });
  return best;
}

/** Builds anchors for every place in the life world's initial data. */
export function placeAnchors(layout, graph, places) {
  const named = namedLots(layout);
  const busStop = layout.furniture.find(f => f.kind === 'busstop');
  const portals = graph.nodes.map((n, i) => ({ n, i })).filter(o => o.n.kind === 2);
  const benches = layout.park.benches;
  const out = new Map();
  for (const pl of places) {
    let a = null;
    if (pl.offstage) {
      // reached through a gateway: the bus shelter, or the sidewalk where the block meets the city
      if (pl.gateway === 'bus' && busStop) { const node = nearestNode(graph, busStop.x, busStop.z, n => n.busNode) ; a = { kind: 'gateway', x: graph.nodes[node].x, z: graph.nodes[node].z, node }; }
      else {
        const dir = { south: [0, 1], north: [0, -1], east: [1, 0], west: [-1, 0] }[pl.gateway] ?? [0, 1];
        const p = portals.sort((A, B) => (B.n.x * dir[0] + B.n.z * dir[1]) - (A.n.x * dir[0] + A.n.z * dir[1]))[0];
        if (p) a = { kind: 'gateway', x: p.n.x, z: p.n.z, node: p.i };
      }
    } else if (pl.kind === 'park') {
      const b = benches[Math.floor(benches.length / 2)] ?? { x: 0, z: 2.6, heading: Math.PI };
      a = { kind: 'park', x: b.x, z: b.z, node: nearestNode(graph, b.x, b.z), benches };
    } else if (pl.outdoor) {
      const s = layout.spawn;
      a = { kind: 'street', x: s.x, z: s.z, node: nearestNode(graph, s.x, s.z) };
    } else {
      const lot = findLot(layout, pl.view, named);
      if (lot) { const d = lotDoor(lot); a = { kind: 'door', x: d.x, z: d.z, nx: d.nx, nz: d.nz, lot: lot.id, node: nearestNode(graph, d.x, d.z) }; }
    }
    if (a) out.set(pl.id, { ...a, place: pl.id, name: pl.name, short: pl.short ?? pl.name });
  }
  return out;
}

/** Is (x, z) in the park (the lawn and its paths, inside the inner curb)? */
export function inPark(layout, x, z) { return layout.stadiumDist(x, z) < layout.SP.innerCurb - 0.3; }

/** The outdoor life place the body stands in: the park or the street. */
export function outdoorZone(layout, x, z) { return inPark(layout, x, z) ? 'place:park' : 'place:street'; }

/** Doors of life places within `r` metres of (x, z), nearest first. */
export function doorsNear(anchors, x, z, r = 6) {
  return [...anchors.values()].filter(a => a.kind === 'door').map(a => ({ a, d: hyp(a.x - x, a.z - z) })).filter(o => o.d <= r).sort((p, q) => p.d - q.d).map(o => o.a);
}

/** Shortest walking route between two graph nodes (Dijkstra on edge lengths; crossings ignore signals). */
export function route(graph, from, to, cache) {
  if (from === to) return [from];
  const key = from + '>' + to;
  if (cache?.has(key)) return cache.get(key);
  const N = graph.nodes.length, dist = new Float64Array(N).fill(Infinity), prev = new Int32Array(N).fill(-1), done = new Uint8Array(N);
  dist[from] = 0;
  for (;;) {
    let u = -1, bd = Infinity;
    for (let i = 0; i < N; i++) if (!done[i] && dist[i] < bd) { bd = dist[i]; u = i; }
    if (u < 0 || u === to) break;
    done[u] = 1;
    for (const ei of graph.nodes[u].adj) {
      const e = graph.edges[ei], v = e.a === u ? e.b : e.a;
      const nd = dist[u] + e.len;
      if (nd < dist[v]) { dist[v] = nd; prev[v] = u; }
    }
  }
  const path = [];
  if (dist[to] < Infinity) for (let v = to; v >= 0; v = prev[v]) path.unshift(v);
  else path.push(from, to);
  cache?.set(key, path);
  return path;
}
