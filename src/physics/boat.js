// v30.4 boat: a generic ~8 m fishing boat floating on the sea (true scale, a size reference).
// Real buoyancy: the sea height is sampled at 12 hull points (GPU probe, read back
// asynchronously, a frame or more old, extrapolated to now with the water's own rise rate, #77). Each point is a
// column of the waterplane: Archimedes force rho g A_i d_i (d_i = immersion, capped at the hull depth) plus a
// damping on its speed relative to the water, so the hull heaves, pitches and rolls with the sea. Wind windage and a weak current drift it, and a
// soft mooring spring keeps it near the centre of the sea.
import { GRAVITY } from "./gravity.js";
import { clampToWater, currentIsland, sandbarBed } from "./island.js";
// #67 (34.34) ?shipspeed=<m/s>: the ship sails a slow circle round its home at that speed (so its wake and
// trail can be seen); globalThis.__oceanShipSpeed changes it at run time. 0 (the default) leaves it moored.
const SHIP_SPEED_Q = typeof location !== "undefined" ? Number(new URLSearchParams(location.search).get("shipspeed") || 0) : 0;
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
// #146 (item 5) the Grab3D sloop (?boat=sloop, the default sloop model) floats on physics sized to the model: SLOOP_PHYS.
// ?sloopphys=old keeps the 8 m / 6.5 t sloop's below; ?sloop=old (or ?assets=old: the procedural sloop) always does.
const BQ = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const SLOOP_PHYS = BOAT_OLD && BQ.get("sloop") !== "old" && BQ.get("assets") !== "old" && BQ.get("sloopphys") !== "old";
// #146 (item 6) the sail's heeling moment on the new sloop physics; ?sloopheel=0 turns it off (item 5's physics)
const SLOOP_HEEL = SLOOP_PHYS && BQ.get("sloopheel") !== "0";
// #146 (item 6) ?sloopdamp=old: item 5's shared pitch / roll damping (with ?sloopheel=0: 660e59c's sloop physics exactly)
const SLOOP_DAMP_OLD = BQ.get("sloopdamp") === "old";
// the Grab3D sloop's reach: the bowsprit's tip 10.3 m forward of the waterline's midpoint (the stern 6.3 m aft)
export const BOAT_REACH = SLOOP_PHYS ? 10.3 : BOAT_OLD ? 4.2 : 22;
const RHO = 1025;
// Old sloop: 6.5 t, 8 m. The ship: the hull's waterline is about 20.5 m by 7.2 m (35 m overall with the
// bowsprit), about 200 t. Its columns' mean immersion is MASS / (RHO A), 1.84 m, so the probe points sit
// that far under the body origin and the origin floats at the still waterline. #77 (34.34): heave carries 20%
// added mass (was 50%), pitch and roll inertias IZK 1.2 / IXK 2.2 (were 2 / 5.6): heave ~3.0 s, pitch ~2.7 s,
// roll ~3.9 s (were 3.3, 3.6, 6 s, longer than the waves they rode, so they trailed them); damping ~0.6 of
// critical on the speed relative to the water, plus RD for the roll (the bilges).
// #58 the draft is 2.3 m: the mean immersion (1.84 m, the still-water equilibrium) stays inside it, so the
// origin still floats at the waterline; a column's immersion caps at 1.6 HULL_D = 3.7 m (2x the still
// water's).
// #146 (item 5) the Grab3D sloop, measured on its glb below the painted waterline (the boot stripe's foot):
// waterline 10.92 m by 3.24 m, waterplane 29.1 m2 (WP 0.82), the keel 1.00 m under it, 15.8 m3 under water. MASS is
// that volume's seawater, 16.2 t (a heavy gaff cutter: DLR ~350). PROBE_Y is its mean immersion MASS / (RHO A),
// 0.54 m, so the body origin (the model's painted waterline) floats at the still water. ADDED 3.1: a shallow beamy
// hull's heave added mass, ~rho pi B^2 / 8 per metre x 0.75 for the ends = 2.1 x MASS (heave ~2.5 s); IZK / IXK for
// pitch ~3 s and roll ~3.5 s (the probe columns' own stiffness is ~1.4x (pitch) and ~2x (roll) the hull's real
// waterplane / GM, the inertias carry that); DAMP heave at the galleon's ~0.6 of critical. WINDAGE, VANE: the old
// sloop's scaled by the sail area (61.7 m2 against 15.1 m2) over the mass and the yaw inertia.
// #146 (item 6) PDK / RLK: the share of the columns' linear damping (DAMP, on the speed relative to the water) that the
// pitch / roll torques take (the heave keeps it whole): free pitch and roll ring ~2-3 cycles
// (zeta ~0.17, to 5% in ~3 cycles) instead of settling in under one (the shared DAMP gave 0.54 / 0.48). 1 = the shared damping (the
// galleon, the old sloop). HEEL: the sail's heeling moment (sailHeel below); GM the hull's physical metacentric height.
// Old sloop and galleon: PDK = RLK = 1, HEEL 0 (their arithmetic is untouched).
const K = SLOOP_PHYS ? {
  MASS: 16200, LEN: 10.92, BEAM: 3.24, HULL_D: 1.0, PROBE_Y: null, WP: 0.82, IXK: 5.6, IZK: 4.6, ADDED: 3.1, DAMP: 12000, QD: 1100, RD: 0, AIR: 0.05, PMAX: 0.6, RMAX: 0.8, VANE: 0.025, WINDAGE: 0.0197,
  PDK: SLOOP_DAMP_OLD ? 1 : 0.3, RLK: SLOOP_DAMP_OLD ? 1 : 0.3, HEEL: SLOOP_HEEL ? 1 : 0, GM: 0.94,
} : BOAT_OLD ? {
  MASS: 6500, LEN: 8.0, BEAM: 2.8, HULL_D: 1.1, PROBE_Y: -0.8, WP: 0.78, IXK: 1.4, IZK: 0.9, ADDED: 1, DAMP: 2600, QD: 300, RD: 0, AIR: 0.05, PMAX: 0.6, RMAX: 0.8, VANE: 0.02, WINDAGE: 0.012,
} : {
  MASS: 200000, LEN: 20.5, BEAM: 7.2, HULL_D: SHIP_DRAFT, PROBE_Y: -1.84, WP: 0.72, IXK: 2.2, IZK: 1.2, ADDED: 1.2, DAMP: 50000, QD: 4500, RD: 120000, AIR: 0.05, PMAX: 0.3, RMAX: 0.4, VANE: 0.01, WINDAGE: 0.012,
};
// ?boatk=DAMP:80000,ADDED:1.2 (tuning only) overrides the constants above
if (typeof location !== "undefined") for (const kv of (new URLSearchParams(location.search).get("boatk") || "").split(",").filter(Boolean)) { const [k, v] = kv.split(":"); if (k in K && Number.isFinite(Number(v))) K[k] = Number(v); }
if (K.PROBE_Y === null) K.PROBE_Y = -K.MASS / (RHO * K.LEN * K.BEAM * K.WP);
const ROT_SPLIT = (K.PDK ?? 1) !== 1 || (K.RLK ?? 1) !== 1;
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
// #146 (item 6) the sloop's wind heel. The sails (tools/build-sloop.mjs, one face of each two-sided sheet): main 36.5 m2 +
// jib 25.3 m2 = 61.7 m2, their centre of effort 5.33 m over the painted waterline (area-weighted: main 5.37, jib 5.27).
// Force: 0.5 rho_air V^2 A C_H(AWA), V the apparent wind (sailPose's own formula: the true wind less the boat's drift,
// the speed it is pinned at, so ~the true wind) and C_H the side-force (heeling) coefficient over the apparent wind angle
// (0 head to wind .. 180 dead run): luffing to 20 deg, 1.1 close-hauled (45), the peak 1.3 on a beam reach (90), 1.0 at
// 120, 0.5 at 150, 0 dead downwind (the force is then along the boat), a typical gaff sloop's (CL max ~1.3-1.5, Marchaj).
// Over 10 m/s the rig is reefed: V^2 counts 0.3 of the excess to 14 m/s (the first reef), 0.05 above (the second reef,
// then storm canvas: in waves the beam sea's own roll adds to the heel, so it stays well short of the 46 deg roll stop).
// Moment = force x cos(heel) (the heeled sail's smaller face to the wind) x 5.33 m x cos(heel), to leeward (the
// side the rig swings to: sailPose's cross > 0, the wind toward starboard, rolls starboard down, +roll). The hull's own
// righting is MASS g GM sin(heel), GM 0.94 m (KB 0.675 m over the keel + BM_T 1.267 m - KG ~1.0 m, an estimate for a
// ballasted gaff sloop), while the sim's columns right it as if GM were GM_EFF (~1.9 m): the moment is scaled by
// GM_EFF / GM so the steady heel is the physical one (~10 deg at 10 m/s on a beam reach). The apparent wind counts the
// centre of effort's own roll speed, so the drawing sails also damp the roll (more with the wind; none on a dead run
// or in a calm, as on a real boat).
const SAIL_A = 61.7, SAIL_CE = 5.33, RHO_AIR = 1.225;
const CH_T = [[0, 0], [20, 0], [45, 1.1], [90, 1.3], [120, 1.0], [150, 0.5], [180, 0]];
const chOf = (deg) => { for (let i = 1; i < CH_T.length; i++) if (deg <= CH_T[i][0]) { const [a0, c0] = CH_T[i - 1], [a1, c1] = CH_T[i]; return c0 + (c1 - c0) * (deg - a0) / (a1 - a0); } return 0; };
const GM_EFF = RHO * AREA * PTS.reduce((s, p) => s + p[2] * p[2], 0) / MASS;
export function sailHeel(b, wind) { // the heeling moment (N m, + rolls starboard down) and its parts, for the sim and for tests
  const spd = wind && Number.isFinite(wind.speed) ? wind.speed : 0, dir = wind && Number.isFinite(wind.direction) ? wind.direction : 0;
  const ax = Math.cos(dir) * spd - (b.vx || 0), az = Math.sin(dir) * spd - (b.vz || 0), cy = Math.cos(b.yaw), sy = Math.sin(b.yaw);
  // the centre of effort's own sideways speed as the hull rolls (wr x 5.33 m: + roll moves it to starboard) takes off
  // the wind across the sail: rolling to leeward eases the force, to windward adds to it (the rig damps the roll)
  const along = ax * cy - az * sy, cross = ax * sy + az * cy - (b.wr || 0) * SAIL_CE * Math.cos(b.roll), v2 = along * along + cross * cross;
  const awa = Math.abs(Math.atan2(-cross, -along)) * 180 / Math.PI, ch = chOf(awa);
  const v2e = v2 <= 100 ? v2 : v2 <= 196 ? 100 + 0.3 * (v2 - 100) : 128.8 + 0.05 * (v2 - 196);
  const cr = Math.cos(b.roll), m = 0.5 * RHO_AIR * v2e * SAIL_A * ch * SAIL_CE * cr * cr * Math.sign(cross);
  return { m, awa, ch, cross, aw: Math.sqrt(v2), heelPhys: Math.asin(Math.max(-1, Math.min(1, m / (MASS * GRAVITY * (K.GM || 1))))) };
}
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
  const b = { x: HOME_X, y: BOAT_OLD && !SLOOP_PHYS ? -0.2 : 0, z: HOME_Z, vx: 0, vy: 0, vz: 0, yaw: 0.6, pitch: 0, roll: 0, wy: 0, wp: 0, wr: 0, length: LEN, homeX: HOME_X, homeZ: HOME_Z, isSloop: BOAT_OLD };
  // #67 under way: a circle of radius R round home (inside the walls), counter-clockwise; from the mooring it
  // spirals out to R. The speed eases in and out (~8 s); stopped, it is moored where it lies.
  let phi = null, rad = 0, spd = 0, sailHalf = 125, moor = null;
  const sailing = () => !BOAT_OLD && (Number(globalThis.__oceanShipSpeed ?? SHIP_SPEED_Q) > 0 || spd > 0.02);
  function course(dt) {
    const want = Math.max(0, Math.min(8, Number(globalThis.__oceanShipSpeed ?? SHIP_SPEED_Q) || 0));
    const R = Math.max(25, Math.min(60, sailHalf - 55));
    if (phi === null) {
      const dx = b.x - b.homeX, dz = b.z - b.homeZ; rad = Math.hypot(dx, dz);
      phi = rad > 1 ? Math.atan2(dz, dx) : Math.atan2(Math.sin(b.yaw), Math.cos(b.yaw));
      if (SHIP_SPEED_Q > 0 && b.simT < 1) { rad = R; spd = want; } // ?shipspeed starts under way, on the circle (the wake shot)
    }
    spd += (want - spd) * (1 - Math.exp(-dt / 8));
    const r0 = rad; rad += (R - rad) * (1 - Math.exp(-dt / 25)); const vr = (rad - r0) / dt;
    const vt = Math.sqrt(Math.max(0, spd * spd - vr * vr));
    phi += (vt / Math.max(rad, 5)) * dt;
    const x = b.homeX + rad * Math.cos(phi), z = b.homeZ + rad * Math.sin(phi);
    b.vx = -Math.sin(phi) * vt + Math.cos(phi) * vr; b.vz = Math.cos(phi) * vt + Math.sin(phi) * vr;
    b.x = x; b.z = z;
    if (Math.hypot(b.vx, b.vz) > 0.05) b.yaw = Math.atan2(-b.vz, b.vx);
    b.wy = vt / Math.max(rad, 5);
    if (spd < 0.02 && want === 0) { b.course = null; b.vx = 0; b.vz = 0; phi = null; moor = [b.x, b.z]; }
  }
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
      shipAt = I ? shipHome(HOME_X * s, HOME_Z * s, half, dd, I) : [0, 0]; moor = null;
    }
    b.homeX = shipAt[0]; b.homeZ = shipAt[1]; sailHalf = half;
    if (sailing()) { b.course = course; moor = null; return; }
    if (!BOAT_DRIFT) { b.x = (moor || shipAt)[0]; b.z = (moor || shipAt)[1]; b.vx = 0; b.vz = 0; return; }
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
  // #77 (34.34) buoyancy, rebuilt. 34.33 lagged the sea by ~0.8 s (heave), ~1 s (pitch) and ~1.7 s (roll):
  //  - the hull points' damping (DAMP) and the extra exp(-0.3 dt), -0.8 wp, -0.6 wr terms acted on the hull's
  //    ABSOLUTE vertical speed, so they fought every rise and fall with the sea (a low-pass filter);
  //  - the 50% added mass was carried out of the water too (a crest dropping away left the hull falling at g/1.5);
  //  - the heights were a readback 1-3 frames old, used as if current;
  //  - the probe read the FFT height at the undisplaced xz (gpuSurface PROBE_FS now inverts the chop shift).
  // Now: each point is a waterplane column, Archimedes rho g A d, damping on the speed RELATIVE to the water's
  // own vertical speed (linear + quadratic), and the added mass's share of the water's acceleration
  // (relative-motion / Morison form, (m + a) y'' = k (h - y) + b (h' - y') + a h''). The added mass counts only
  // for wet columns, so a hull clear of the water falls at g. The water's height, speed and acceleration at each
  // point come from the last three readbacks (their own sim times) and are extrapolated to the substep's time.
  // Fixed 120 Hz substeps (semi-implicit Euler).
  const SUB = 1 / 120, NP = PTS.length;
  let heelM = 0; // the wind's heeling moment (sim-scaled), refreshed once a step
  const hist = PTS.map(() => []); let histT = -1, simLast = 0, acc = 0;
  const wat = PTS.map(() => ({ t: 0, h: 0, w: 0, a: 0, ok: false }));
  b.hull = PTS.map(() => ({ x: 0, z: 0, y: 0, d: 0, vr: 0, h: 0 })); // per point, for the wake and foam (#67)
  b.simT = 0;
  function takeHeights(heights, tp) {
    if (!heights) return;
    if (!(tp > histT)) return;
    histT = tp;
    PTS.forEach((_, i) => {
      const H = hist[i]; const h = heights[i * 4];
      if (!Number.isFinite(h)) return;
      if (H.length && tp - H[H.length - 1][0] > 0.3) H.length = 0;
      H.push([tp, h]); if (H.length > 3) H.shift();
      const W = wat[i]; W.t = tp; W.h = h; W.ok = true;
      if (H.length >= 3) {
        const [[t0, h0], [t1, h1], [t2, h2]] = H;
        const d01 = (h1 - h0) / Math.max(1e-4, t1 - t0), d12 = (h2 - h1) / Math.max(1e-4, t2 - t1);
        const a = 2 * (d12 - d01) / Math.max(1e-4, t2 - t0);
        W.a = Math.max(-1.5 * GRAVITY, Math.min(1.5 * GRAVITY, a));
        W.w = Math.max(-15, Math.min(15, d12 + 0.5 * W.a * (t2 - t1)));
      } else if (H.length === 2) { W.w = Math.max(-15, Math.min(15, (H[1][1] - H[0][1]) / Math.max(1e-4, H[1][0] - H[0][0]))); W.a = 0; }
      else { W.w = 0; W.a = 0; }
    });
  }
  const DMAX = HULL_D * 1.6, WET = 0.25 * HULL_D, ADDM = MASS * (K.ADDED - 1) / NP;
  function sub(h, tau) {
    let fy = -MASS * GRAVITY, tp = 0, tr = 0, mw = 0;
    const cp = Math.cos(b.pitch), cr = Math.cos(b.roll);
    PTS.forEach((p, i) => {
      const w = world(p), W = wat[i], o = b.hull[i];
      const e = Math.max(0, Math.min(0.12, tau - W.t));
      const hs = W.h + W.w * e + 0.5 * W.a * e * e, ws = W.w + W.a * e;
      const d = Math.min(Math.max(hs - w[1], 0), DMAX), wet = Math.min(1, d / WET);
      const vp = b.vy + b.wp * p[0] * cp - b.wr * p[2] * cr; // this hull point's vertical speed
      const vr = vp - ws;                                   // relative to the water's
      const f = RHO * GRAVITY * AREA * d - wet * (K.DAMP * vr + K.QD * vr * Math.abs(vr)) + wet * ADDM * W.a;
      mw += wet;
      if (!ROT_SPLIT) { fy += f; tp += f * p[0] * cp; tr -= (f - wet * K.RD * vr) * p[2] * cr; } // RD: the bilge's roll damping
      else { // #146 (item 6) in the pitch / roll torques the columns' linear damping (on the speed relative to the water) counts
        // PDK / RLK of DAMP; the heave keeps it whole. The water's own speed drives through the same term, so the waves'
        // grip on pitch and roll scales with it (a hull's wave excitation follows its damping): lighter, not more lively.
        fy += f;
        tp += (f + wet * K.DAMP * (1 - K.PDK) * vr) * p[0] * cp;
        tr -= (f - wet * K.RD * vr + wet * K.DAMP * (1 - K.RLK) * vr) * p[2] * cr;
      }
      o.x = w[0]; o.z = w[2]; o.y = w[1]; o.d = d; o.vr = vr; o.h = hs;
    });
    if (heelM) { const c = Math.cos(b.roll); tr += heelM * c * c; }
    const m = MASS + ADDM * mw, wf = mw / NP;
    b.vy += (fy / m) * h;
    // the rotational inertias carry their added share the same way (K.IXK / K.IZK are the wet values)
    const dz = K.IZK > 1 ? 1 / K.IZK : 1, dx = K.IXK > 1 ? 1 / K.IXK : 1;
    const iz = IZ * (dz + (1 - dz) * wf), ix = IX * (dx + (1 - dx) * wf);
    b.wp += (tp / iz - K.AIR * b.wp) * h; b.wr += (tr / ix - K.AIR * b.wr) * h;
    b.y += b.vy * h; b.pitch += b.wp * h; b.roll += b.wr * h;
    if (Math.abs(b.pitch) > K.PMAX) { b.pitch = Math.sign(b.pitch) * K.PMAX; if (b.wp * b.pitch > 0) b.wp = 0; }
    if (Math.abs(b.roll) > K.RMAX) { b.roll = Math.sign(b.roll) * K.RMAX; if (b.wr * b.roll > 0) b.wr = 0; }
  }
  b.step = (dt, heights, wind, probeT, simT) => {
    if (!(dt > 0)) return;
    dt = Math.min(dt, 0.05);
    const now = Number.isFinite(simT) ? simT : simLast + dt; simLast = now; b.simT = now;
    takeHeights(heights, Number.isFinite(probeT) && probeT >= 0 ? probeT : now - dt);
    if (K.HEEL) { const hz = sailHeel(b, wind), c = Math.cos(b.roll); heelM = hz.m / Math.max(1e-6, c * c) * (GM_EFF / K.GM); b.heel = hz; }
    if (heights && wat.every((W) => W.ok)) {
      acc = Math.min(acc + dt, 0.1);
      let tau = now - acc;
      while (acc >= SUB) { tau += SUB; sub(SUB, tau); acc -= SUB; }
    }
    // drift: windage ~2.5% of the wind + 0.1 m/s current, soft mooring to the centre, water drag
    const wdx = Math.cos(wind.direction), wdz = Math.sin(wind.direction);
    if (b.course) { b.course(dt); return; }
    const ax = K.WINDAGE * wind.speed * wdx + 0.05 - 0.004 * (b.x - b.homeX) - 0.6 * b.vx;
    const az = K.WINDAGE * wind.speed * wdz - 0.004 * (b.z - b.homeZ) - 0.6 * b.vz;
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
  globalThis.__oceanBoatBody = b; // read-only probe for test harnesses (pitch, roll, heave traces)
  return b;
}
