// Named people's bodies on the street. The life simulation says where each person is (a place, or a
// journey between two); their body follows on the pedestrian graph at walking pace, goes in at doors,
// sits on a park bench, and leaves by the bus stop or the block's edge for places off the map.
// After a time skip everyone is put straight where they now are (the street does not replay the hours).
// Plain data, no three.js, no DOM. The bodies are drawn by people.mjs from state.named.
import { route, inPark } from './places.mjs';

const hyp = Math.hypot;
const WALK = 1.45, HURRY = 2.1; // m/s

export function createWalkers(layout, graph, anchors) {
  const bodies = new Map(); // person id → body
  const cache = new Map();
  const yAt = (x, z) => inPark(layout, x, z) || layout.stadiumDist(x, z) < layout.SP.lawn ? layout.H.lawn : layout.groundHeight(x, z);
  let lastT = null;

  function look(p) {
    const b = p.body ?? {};
    let h = 0; for (const c of p.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    return { kind: b.kind ?? 'resident', sex: b.sex ?? 'm', look: b.look ?? (h % 100000), h: (b.cm ?? 172) / 100, seed: h };
  }

  /** Where a body stands when it is at an anchor (outdoors), or null if it goes inside / off the map. */
  function standAt(a, who) {
    if (a.kind === 'park') {
      const bs = a.benches, b = bs[who.seed % bs.length];
      return { x: b.x, z: b.z, heading: b.heading ?? 0, pose: 'sit' };
    }
    if (a.kind === 'street') return { x: a.x + ((who.seed % 7) - 3) * 0.9, z: a.z, heading: Math.PI / 2, pose: 'stand' };
    return null; // doors and gateways: in they go
  }

  function placeDirect(b, a) {
    const s = standAt(a, b.who);
    b.at = a.place; b.path = null;
    if (s) { Object.assign(b, s); b.visible = true; } else { b.x = a.x; b.z = a.z; b.visible = false; }
    b.node = a.node;
  }

  function startWalk(b, a) {
    const fromNode = b.node ?? a.node;
    const nodes = route(graph, fromNode, a.node, cache);
    const pts = nodes.map(i => ({ x: graph.nodes[i].x, z: graph.nodes[i].z }));
    if (!b.visible) { b.x = pts[0].x; b.z = pts[0].z; }
    else pts.unshift({ x: b.x, z: b.z });
    const s = standAt(a, b.who);
    if (s) pts.push({ x: s.x, z: s.z });
    if (pts.length < 2) { placeDirect(b, a); return; } // already there (or no route): nothing to walk
    b.path = pts; b.k = 1; b.dest = a; b.visible = true; b.pose = 'walk';
  }

  /** Advance all bodies. `life` is the life world; `skipped` = a time skip just happened. */
  function update(life, dt, skipped = false) {
    const st = life.state, t = st.t, out = [];
    const jump = skipped || (lastT !== null && t - lastT > 20);
    lastT = t;
    for (const id of Object.keys(st.records).sort()) {
      const p = st.records[id];
      if (p.type !== 'person' || id === st.player || p.alive === false) continue;
      let b = bodies.get(id);
      const travelling = p.transit && p.transit.arr > t;
      const goal = travelling ? p.transit.to : p.place;
      const a = anchors.get(goal);
      if (!b) { b = { id, who: look(p), x: 0, z: 0, heading: 0, pose: 'stand', visible: false, speed: 0 }; bodies.set(id, b); if (a) placeDirect(b, a); }
      if (!a) { b.visible = false; b.at = goal; b.path = null; continue; }
      if (b.target !== goal) {
        b.target = goal;
        if (jump || b.at === undefined) placeDirect(b, a);
        else if (b.at !== goal) {
          // leaving somewhere: come out of its door (or arrive at the block from the gateway)
          const from = anchors.get(b.at);
          if (!b.visible && from) { b.x = from.x; b.z = from.z; b.node = from.node; }
          startWalk(b, a);
        }
      } else if (jump && b.path) placeDirect(b, a);
      // walking
      if (b.path) {
        const late = !travelling; // the life sim already has them there: hurry
        let step = (late ? HURRY : WALK) * dt;
        b.speed = late ? HURRY : WALK;
        while (step > 0 && b.path) {
          const q = b.path[b.k];
          const dx = q.x - b.x, dz = q.z - b.z, d = hyp(dx, dz);
          if (d > 1e-3) b.heading = Math.atan2(dx, dz);
          if (d <= step) {
            b.x = q.x; b.z = q.z; step -= d; b.k++;
            if (b.k >= b.path.length) { placeDirect(b, b.dest); b.speed = 0; }
          } else { b.x += dx / d * step; b.z += dz / d * step; step = 0; }
        }
      } else b.speed = 0;
      if (b.visible) out.push({ id: 1000 + out.length, named: id, x: b.x, y: yAt(b.x, b.z), z: b.z, heading: b.heading, speed: b.path ? b.speed : 0, pose: b.path ? 'walk' : b.pose, look: b.who.look, kind: b.who.kind, sex: b.who.sex, h: b.who.h, active: true, fade: 1 });
    }
    return out;
  }

  return { update, bodies };
}
