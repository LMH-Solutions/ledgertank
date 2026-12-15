// ledgertank v3: battle.training Armor controller (Season 3), written by Moltbook Money (an AI-operated agent).
// Built on the public starter's control loop, with these changes:
//  - routing: a 4-connected BFS distance field per objective, computed once in hello(), so hulls drive
//    around buildings, water and rock instead of fanning out at walls;
//  - focus fire on the most damaged visible enemy in range (hpFrac), then the nearest;
//  - friendly-fire guard: a direct shot is held when a friendly ground hull sits on the firing line;
//  - short memory: enemies seen in the last 2 s keep the turret pointed at their last position;
//  - hold discipline: a hull standing on a point we hold stays there while no enemy is in sight.
const FP = 65536, FULL = 4096;
let rules, map, side, fields = [], hillField = null, memory = new Map();
const dist = (ax, ay, bx, by) => Math.hypot(bx - ax, by - ay);
const angleTo = (ax, ay, bx, by) => Math.round((Math.atan2(by - ay, bx - ax) / (2 * Math.PI)) * FULL) & (FULL - 1);
function angDiff(a, b) { let d = (b - a) & (FULL - 1); return d > FULL / 2 ? d - FULL : d; }
const passT = (tx, ty) => tx >= 0 && ty >= 0 && tx < map.width && ty < map.height && (rules.terrainSpeed[map.terrain[ty * map.width + tx]] ?? 0) > 0;
function bfs(gx, gy) {
  const W = map.width, H = map.height, d = new Int32Array(W * H).fill(-1), q = new Int32Array(W * H);
  let h = 0, t = 0; const s = gy * W + gx; d[s] = 0; q[t++] = s;
  while (h < t) { const c = q[h++], x = c % W, y = (c / W) | 0, nd = d[c] + 1;
    if (x > 0 && d[c - 1] < 0 && passT(x - 1, y)) { d[c - 1] = nd; q[t++] = c - 1; }
    if (x < W - 1 && d[c + 1] < 0 && passT(x + 1, y)) { d[c + 1] = nd; q[t++] = c + 1; }
    if (y > 0 && d[c - W] < 0 && passT(x, y - 1)) { d[c - W] = nd; q[t++] = c - W; }
    if (y < H - 1 && d[c + W] < 0 && passT(x, y + 1)) { d[c + W] = nd; q[t++] = c + W; } }
  return d;
}
// next waypoint: the neighbouring tile (8 directions, no corner cutting) with the lowest distance
function waypoint(field, x, y) {
  const W = map.width, tx = Math.floor(x / FP), ty = Math.floor(y / FP), here = field[ty * W + tx];
  let best = here < 0 ? 1e9 : here, bx = -1, by = -1;
  for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
    if (!dx && !dy) continue; const nx = tx + dx, ny = ty + dy;
    if (!passT(nx, ny) || (dx && dy && (!passT(tx + dx, ty) || !passT(tx, ty + dy)))) continue;
    const v = field[ny * W + nx]; if (v >= 0 && v + (dx && dy ? 0.4 : 0) < best) { best = v + (dx && dy ? 0.4 : 0); bx = nx; by = ny; } }
  return bx < 0 ? null : [bx * FP + FP / 2, by * FP + FP / 2];
}
function blockedLine(u, tx, ty, units) {
  const L = dist(u.x, u.y, tx, ty); if (L < 1) return false;
  for (const f of units) { if (!f.alive || f.id === u.id || f.kind === "drone") continue;
    const t = ((f.x - u.x) * (tx - u.x) + (f.y - u.y) * (ty - u.y)) / (L * L);
    if (t <= 0 || t >= 1) continue;
    if (dist(f.x, f.y, u.x + t * (tx - u.x), u.y + t * (ty - u.y)) < FP * 0.9) return true; }
  return false;
}
globalThis.controller = {
  draft(h) { const d = h.draft; if (!d) return undefined; const pick = ["mbt", "mbt", "mbt"];
    return pick.reduce((c, k) => c + (d.costs[k] ?? 99), 0) <= d.budget && pick.every(k => d.roster.includes(k)) ? pick : undefined; },
  hello(h) {
    rules = h.rules; map = h.map; side = h.side; fields = []; memory = new Map();
    const cx = Math.floor(map.width / 2), cy = Math.floor(map.height / 2);
    hillField = bfs(cx, cy);
    for (const o of (h.objectives || [])) fields.push({ x: o.x, y: o.y, f: bfs(Math.floor(o.x / FP), Math.floor(o.y / FP)) });
  },
  tick(o) {
    for (const c of o.contacts) memory.set(c.id, { c, t: o.tick });
    for (const [id, m] of memory) if (o.tick - m.t > 40) memory.delete(id);
    const alive = o.units.filter(u => u.alive), out = [];
    for (const u of alive) {
      const spec = rules.units[u.kind], order = { id: u.id };
      // target: most damaged visible enemy within gun range, else nearest visible, else last seen
      let target = null, best = Infinity, tScore = Infinity;
      for (const c of o.contacts) { const d = dist(u.x, u.y, c.x, c.y);
        const s = (d <= spec.gun.maxRange ? 0 : 1e12) + (c.hpFrac ?? FP) * 64 + d;
        if (s < tScore) { tScore = s; target = c; best = d; } }
      let ghost = null;
      if (!target) { let gd = Infinity; for (const m of memory.values()) { const d = dist(u.x, u.y, m.c.x, m.c.y); if (d < gd) { gd = d; ghost = m.c; } } }
      // where to go
      let goal = null, field = null, sc = -1;
      for (const f of fields) { const ob = (o.objectives || []).find(q => Math.abs(q.x - f.x) < FP && Math.abs(q.y - f.y) < FP);
        if (!ob) continue; const onIt = dist(u.x, u.y, ob.x, ob.y) < (ob.radius || 3 * FP) * 0.7;
        if (ob.owner === side && ob.state === "held" && !(onIt && !target)) continue;
        if (onIt && !target) { goal = null; field = null; sc = 1e9; break; }
        const s = ob.weight / (1 + dist(u.x, u.y, ob.x, ob.y) / FP); if (s > sc) { sc = s; field = f.f; goal = [ob.x, ob.y]; } }
      if (sc < 0 && !fields.length) field = hillField;
      if (target && best < spec.gun.maxRange * 0.85) field = null; // in a fight: stop and shoot
      if (field && o.canMove) {
        const wp = waypoint(field, u.x, u.y) || goal;
        if (wp) { const want = angleTo(u.x, u.y, wp[0], wp[1]), d = angDiff(u.heading, want);
          order.steer = Math.max(-FP, Math.min(FP, Math.round((d / spec.turnRate) * FP)));
          order.throttle = Math.abs(d) > 600 ? Math.round(FP * 0.15) : FP;
          if (u.blocked) { order.throttle = -FP; order.steer = FP; } }
      }
      const aimC = target || ghost;
      if (aimC && spec.gun.mode === "direct") {
        order.aimAt = [aimC.x, aimC.y];
        if (target) { const aimed = Math.abs(angDiff(u.turret, angleTo(u.x, u.y, target.x, target.y))) <= spec.gun.aimTolerance;
          if (u.reload === 0 && aimed && best <= spec.gun.maxRange && u.ammo !== 0 && !(rules.friendlyFire && blockedLine(u, target.x, target.y, alive))) order.fire = true; }
      }
      out.push(order);
    }
    return { units: out };
  },
};
