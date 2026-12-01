// v30.4 boat: a generic ~8 m fishing boat floating on the sea (true scale, a size reference).
// Real buoyancy: the sea height is sampled at 12 hull points (GPU probe, read back
// asynchronously, ~1-3 frames old). Each point is a column of the waterplane: Archimedes force
// rho g A_i d_i (d_i = immersion, capped at the hull depth) plus a heave damping on its vertical
// speed, so the hull heaves, pitches and rolls. Wind windage and a weak current drift it, and a
// soft mooring spring keeps it near the centre of the sea.
import { GRAVITY } from "./gravity.js";
import { clampToWater, currentIsland, sandbarBed } from "./island.js";
const BOAT_DRIFT = typeof location !== "undefined" && new URLSearchParams(location.search).get("boatdrift") === "1";
// #57 the default boat is Michael's 35 m pirate ship (assets/ship.glb, boatView.js); ?boat=old keeps the
// v31.8 procedural 8 m sloop with every constant below as it was.
// #59 the Boat group's picker writes ?boat=sloop; ?boat=old stays a synonym. No ?boat= is the pirate ship.
export const BOAT_OLD = typeof location !== "undefined" && /^(old|sloop)$/.test(new URLSearchParams(location.search).get("boat") || "");
// The ship's draft (the keel under the still waterline, boatView.js puts the mesh there). #58 2.3 m, was 3.5:
// the lower gun ports' frames start 2.53 m over the keel (openings 2.75-3.06 m), so in calm water the frames
// clear the sea by 0.23 m and the openings by 0.45 m; the upper row (3.27-4.00 m) by about 1 m.
// SHIP_RISE is how far the hull came up from 34.26: the deck, chase and Storm cameras and the shade follow it.
export const SHIP_DRAFT = 2.3, SHIP_RISE = 3.5 - SHIP_DRAFT;
// #58 how far the hull reaches from the body origin in plan (the buoy keeps clear of it as the boat swings):
// the sloop's 4.2 m, the ship's 22 m (the bowsprit's tip; the stern is 13 m aft).
export const BOAT_REACH = BOAT_OLD ? 4.2 : 22;
const RHO = 1025;
// Old sloop: 6.5 t, 8 m. The ship: the hull's waterline is about 20.5 m by 7.2 m (35 m overall with the
// bowsprit), about 200 t. Its columns' mean immersion is MASS / (RHO A), 1.84 m, so the probe points sit
// that far under the body origin and the origin floats at the still waterline. Heave carries 50% added
// mass, the rig and the long hull make pitch and roll inertias large: heave ~3.3 s, pitch ~3.6 s, roll ~6 s
// (the sloop's are about 1.2 s and 1.1 s), and the damping is about half critical.
// #58 the draft is 2.3 m: the mean immersion (1.84 m, the still-water equilibrium) stays inside it, so the
// origin still floats at the waterline; a column's immersion caps at 1.6 HULL_D = 3.7 m (2x the still
// water's). IXK 5 -> 5.6 keeps the roll inertia (BEAM^2 + HULL_D^2) and so the ~6 s roll period of 34.26.
const K = BOAT_OLD ? {
  MASS: 6500, LEN: 8.0, BEAM: 2.8, HULL_D: 1.1, PROBE_Y: -0.8, WP: 0.78, IXK: 1.4, IZK: 0.9, ADDED: 1, DAMP: 2600, PMAX: 0.6, RMAX: 0.8, VANE: 0.02,
} : {
  MASS: 200000, LEN: 20.5, BEAM: 7.2, HULL_D: SHIP_DRAFT, PROBE_Y: -1.84, WP: 0.72, IXK: 5.6, IZK: 2, ADDED: 1.5, DAMP: 47000, PMAX: 0.3, RMAX: 0.4, VANE: 0.01,
};
const { MASS, LEN, BEAM, HULL_D } = K;
const IX = MASS * (BEAM * BEAM + HULL_D * HULL_D) / 12 * K.IXK; // roll
const IZ = MASS * (LEN * LEN) / 12 * K.IZK;                     // pitch
const IY = MASS * (LEN * LEN + BEAM * BEAM) / 12;               // yaw
// body frame: x along the boat (bow +), z across (starboard +), y up (sloop: keel at y = -0.8; ship: the
// still waterline at y = 0, the waterline's midpoint at x = 0)
const PTS = [];
for (const fx of [-0.42, -0.14, 0.14, 0.40]) for (const fz of [-0.42, 0, 0.42]) {
  const narrow = fx > 0.3 ? 0.55 : 1; // the bow narrows
  PTS.push([fx * LEN, K.PROBE_Y, fz * BEAM * narrow]);
}
const AREA = (LEN * BEAM * K.WP) / PTS.length;
// Just off the beach, on a 250 m slice (the wall is at 125 m). The old pin
// (158, 25) sat in the void. place() pulls this inside the current sea.
const HOME_X = 76, HOME_Z = 12;
// Still-water depth the boat is parked in when the island is on.
export const BANK_DEPTH = 2.2;
// #57 the ship parks past the bank's drop-off: still water at least SHIP_DEPTH deep under the keel's
// span (the centre and 8 points 13 m round it), and the 17.5 m half length plus a margin inside the walls.
const SHIP_DEPTH = SHIP_DRAFT + 1.5, SHIP_KEEL_R = 13, SHIP_WALL = 21;
function shipHome(x0, z0, half, depth, I) {
  const lim = Math.max(20, half - SHIP_WALL);
  const inside = (x, z) => Math.abs(x) <= lim && Math.abs(z) <= lim;
  const minDepth = (x, z) => {
    let d = -sandbarBed(x, z, depth, I);
    for (let k = 0; k < 8; k++) d = Math.min(d, -sandbarBed(x + SHIP_KEEL_R * Math.cos(k * Math.PI / 4), z + SHIP_KEEL_R * Math.sin(k * Math.PI / 4), depth, I));
    return d;
  };
  // the home's bearing first, then turning either way by up to 60 degrees toward the slice's corners
  const th0 = Math.atan2(z0 - I.cz, x0 - I.cx), r0 = Math.hypot(x0 - I.cx, z0 - I.cz);
  let best = null;
  for (let k = 0; k <= 8; k++) for (const sg of k ? [1, -1] : [1]) {
    const th = th0 + sg * k * 0.13, ux = Math.cos(th), uz = Math.sin(th);
    for (let r = r0; ; r += 2) {
      const x = I.cx + ux * r, z = I.cz + uz * r;
      if (!inside(x, z)) break;
      const d = minDepth(x, z);
      if (d >= SHIP_DEPTH) return [x, z];
      if (!best || d > best[2]) best = [x, z, d];
    }
  }
  if (best) return [best[0], best[1]];
  return [Math.max(-lim, Math.min(lim, x0)), Math.max(-lim, Math.min(lim, z0))];
}
export function createBoat() {
  let shipKey = null, shipAt = null;
  const b = { x: HOME_X, y: BOAT_OLD ? -0.2 : 0, z: HOME_Z, vx: 0, vy: 0, vz: 0, yaw: 0.6, pitch: 0, roll: 0, wy: 0, wp: 0, wr: 0, length: LEN, homeX: HOME_X, homeZ: HOME_Z };
  // Stay on the slice: half the sea, minus 15 m so an 8 m hull does not hang
  // off the wall. Then off the sandbar, unless that water is already outside
  // the slice (a very small sea is mostly island).
  b.place = (size, depth, island) => {
    if (!BOAT_OLD) return placeShip(size, depth, island);
    const half = Math.max(Number(size) || 250, 40) / 2;
    const maxR = Math.max(24, half - 15);
    // On the bank's outer edge on a 250 m sea, about (82, 13) in 2.2 m of
    // water: the 1.1 m hull floats clear and the sand under it still reads
    // tan, so its shadow has sand to fall on. 3 m was already the drop-off,
    // where the depth colour is deep blue. Other sizes keep that relationship
    // instead of pinning a 250 m home against the wall.
    // #69 with the island off the sloop homes at the centre of the slice, as the ship does (#58); island on it
    // keeps the bank's outer edge below.
    const s = (Number(size) || 250) / 250;
    let x = island ? HOME_X * s : 0, z = island ? HOME_Z * s : 0;
    const pr = Math.hypot(x, z) || 1;
    if (pr > maxR) { x *= maxR / pr; z *= maxR / pr; }
    if (island) {
      const w = clampToWater(x, z, depth > 0 ? depth : 40, BANK_DEPTH);
      if (Math.hypot(w[0], w[1]) <= maxR + 0.5) { x = w[0]; z = w[1]; }
    }
    b.homeX = x; b.homeZ = z;
    if (!BOAT_DRIFT) { b.x = x; b.z = z; b.vx = 0; b.vz = 0; }
    else {
      const r = Math.hypot(b.x, b.z);
      if (r > maxR && r > 1e-3) { b.x *= maxR / r; b.z *= maxR / r; }
      if (island) {
        const hull = clampToWater(b.x, b.z, depth > 0 ? depth : 40, 2.0);
        if (Math.hypot(hull[0], hull[1]) <= maxR + 0.5) { b.x = hull[0]; b.z = hull[1]; }
      }
    }
  };
  // The ship's home: island on, the sloop's bearing and scale, then out past the drop-off (shipHome); island
  // off, the centre of the slice (#58). Kept until
  // the sea, the shelf depth or the island (its type or tide) changes.
  function placeShip(size, depth, island) {
    const half = Math.max(Number(size) || 250, 40) / 2, lim = Math.max(20, half - SHIP_WALL);
    const s = (Number(size) || 250) / 250, I = island ? currentIsland() : null;
    const dd = depth > 0 ? depth : 40;
    if (!shipAt || shipKey.size !== size || shipKey.depth !== dd || shipKey.I !== I) {
      shipKey = { size, depth: dd, I };
      // #58 with the island off the ship homes at the centre of the slice
      shipAt = I ? shipHome(HOME_X * s, HOME_Z * s, half, dd, I) : [0, 0];
    }
    b.homeX = shipAt[0]; b.homeZ = shipAt[1];
    if (!BOAT_DRIFT) { b.x = shipAt[0]; b.z = shipAt[1]; b.vx = 0; b.vz = 0; return; }
    b.x = Math.max(-lim, Math.min(lim, b.x)); b.z = Math.max(-lim, Math.min(lim, b.z));
    if (I) {
      const hull = clampToWater(b.x, b.z, dd, SHIP_DRAFT + 0.5);
      if (Math.abs(hull[0]) <= lim + 0.5 && Math.abs(hull[1]) <= lim + 0.5) { b.x = hull[0]; b.z = hull[1]; }
    }
  }
  function world(p) {
    const [px, py, pz] = p;
    const cp = Math.cos(b.pitch), sp = Math.sin(b.pitch), cr = Math.cos(b.roll), sr = Math.sin(b.roll), cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
    // roll about x, pitch about z, then yaw about y
    let x = px, y = py * cr - pz * sr, z = py * sr + pz * cr;
    const x2 = x * cp - y * sp, y2 = x * sp + y * cp; x = x2; y = y2;
    return [b.x + x * cy + z * sy, b.y + y, b.z - x * sy + z * cy];
  }
  b.probePoints = () => { const a = new Float32Array(32); PTS.forEach((p, i) => { const w = world(p); a[i * 2] = w[0]; a[i * 2 + 1] = w[2]; }); return a; };
  b.step = (dt, heights, wind) => {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    let fy = -MASS * GRAVITY, tp = 0, tr = 0;
    if (heights) PTS.forEach((p, i) => {
      const w = world(p); const h = heights[i * 4];
      const d = Math.min(Math.max(h - w[1], 0), HULL_D * 1.6);
      // vertical speed of this hull point (heave + pitch/roll rates, small angles)
      const vp = b.vy + b.wp * p[0] - b.wr * p[2];
      const f = RHO * GRAVITY * AREA * d - (d > 0 ? K.DAMP * vp : 0);
      fy += f; tp += f * p[0] * Math.cos(b.pitch); tr -= f * p[2] * Math.cos(b.roll);
    });
    else fy = 0;
    b.vy += (fy / (MASS * K.ADDED)) * dt; b.vy *= Math.exp(-0.3 * dt);
    b.wp += (tp / IZ - 0.8 * b.wp) * dt; b.wr += (tr / IX - 0.6 * b.wr) * dt;
    b.y += b.vy * dt; b.pitch += b.wp * dt; b.roll += b.wr * dt;
    b.pitch = Math.max(-K.PMAX, Math.min(K.PMAX, b.pitch)); b.roll = Math.max(-K.RMAX, Math.min(K.RMAX, b.roll));
    // drift: windage ~2.5% of the wind + 0.1 m/s current, soft mooring to the centre, water drag
    const wdx = Math.cos(wind.direction), wdz = Math.sin(wind.direction);
    const ax = 0.012 * wind.speed * wdx + 0.05 - 0.004 * (b.x - b.homeX) - 0.6 * b.vx;
    const az = 0.012 * wind.speed * wdz - 0.004 * (b.z - b.homeZ) - 0.6 * b.vz;
    b.vx += ax * dt; b.vz += az * dt; b.x += b.vx * dt; b.z += b.vz * dt;
    // Pinned just off the beach unless ?boatdrift=1 (heave, pitch, roll, yaw still free).
    // place() owns the pin, including the slice clamp, so a size change moves it.
    // weathervanes slowly bow-to-wind-ish
    const tgt = Math.atan2(-wdz, wdx) + Math.PI; let dy = tgt - b.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    b.wy += (K.VANE * dy - 0.5 * b.wy) * dt; b.yaw += b.wy * dt;
  };
  b.matrix = () => { // column-major model matrix
    const o = world([0, 0, 0]), ex = world([1, 0, 0]), ey = world([0, 1, 0]), ez = world([0, 0, 1]);
    const X = ex.map((v, i) => v - o[i]), Y = ey.map((v, i) => v - o[i]), Z = ez.map((v, i) => v - o[i]);
    return new Float32Array([...X, 0, ...Y, 0, ...Z, 0, ...o, 1]);
  };
  return b;
}
