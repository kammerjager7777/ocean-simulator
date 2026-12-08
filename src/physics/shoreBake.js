// Shore-wave bake: where the crests of a plane wave go once the seabed turns them.
//
// For one wave period and one arrival direction, over the real seabed, on a square grid:
//   S(x)   the phase (radians) of the first arrival, from the eikonal |grad S| = k(x), with k
//          the finite-depth wavenumber at the local still depth (the same Newton solve as the
//          sea's own dispersion). Solved by fast sweeping from the plane wave on the upwind
//          border; land (still depth under LAND_DEPTH) is an obstacle, and so is the cut line.
//   A(x)   the amplitude relative to the open sea, Ks Kr. For the island, Kr comes from rays
//          traced over the same bed and counted per cell (so a shadow is a shadow), less what
//          the reef flat takes (and, for the beach's swell, what its breaking takes: BEACH_BREAK),
//          plus a little diffraction into the shadows. Without rays (the
//          straight-beach checks) it is the conservation of energy flux div(A^2 cg n) = 0 along
//          the eikonal, with a little diffusion along the crest. Kr is capped at 2 either way.
// Stored per cell as (psi, A, dpsi/dx, dpsi/dz) with psi = S - k0 d.x, the phase the bed adds to
// the plane wave: 0 upwind, smooth, a few tens of radians at most. psi is tapered to 0 and A to
// 1 over the outer fifth of the map (a phase taper: still one wave, continuous phase).
// The island is baked for two arrivals per band (bakeShore below).
//
// Pure and deterministic: no DOM, no clock in the result. Runs in shoreBakeWorker.js for the
// page and directly in tools/shore-bake-test.mjs.
import { GRAVITY } from "./gravity.js";
import { SWELL_GAMMA } from "./swellLimits.js";
import { wavenumber } from "./spectrum.js";
import { islandAt, sandbarBed, setReefMode } from "./island.js";

export const SHORE_N = 256;       // cells per side of one baked tile
export const SHORE_BANDS = 3;     // the wind sea's: b0 visible chop, b1 the spectral peak, b2 its longest waves
// One more band after the wind sea's, baked the same way: the swell, a separate long-period sea
// with its own period and direction (shoreWaves.js). Its tiles are zero while the swell is off.
export const SHORE_SWELL = SHORE_BANDS;
export const SHORE_TILE_BANDS = SHORE_BANDS + 1;
export const LAND_DEPTH = 0.3;    // metres of still water below which a cell is land to the wave
export const KR_MAX = 2;
// Diffusion of the amplitude along the crest, as a share of the open wavelength (its standard
// deviation). It stands in for diffraction, which puts a little of the wave behind the island
// where a single ray bundle leaves none.
export const CREST_SPREAD = 0.1;
export const SHORE_ARRIVALS = 2;  // per band: the two sides of the sea's spread of directions
// Half the angle between a band's two arrivals, radians: chop, peak, swell. A wind sea spreads
// about 25 degrees (rms) at its peak and 40 and more well above it; swell is narrow.
export const SHORE_SPREAD = [0.45, 0.35, 0.25];
// The same for the swell: it has travelled far and is nearly one direction (7 degrees each side).
export const SWELL_SPREAD = 0.12;
export const REEF_DEPTH = 2;      // metres: shallower than this a ray is on the reef flat
export const REEF_LOSS = 30;      // depths of travel on the flat for the wave's energy to fall by e
// On the beach a sand bed takes no such toll until the swash: under this much water only. (With the
// reef's 2 m the whole of a 2-3 m beach shelf was a reef flat, and the swell reached the sandbar
// at three quarters of its height, too low to break on it.) What holds the beach's swell down in
// 0.6 to 2 m of water is its breaking (BEACH_BREAK below), not the bed.
export const BEACH_LOSS_DEPTH = 0.6;
// The beach's swell breaks in the bake: depth-limited, with memory (Dally, Dean and Dalrymple 1985,
// on the significant height). A ray's wave starts to break where its Hs passes BEACH_BREAK.on of the
// still depth, and from there loses energy at BEACH_BREAK.k / d per metre toward a stable Hs of
// BEACH_BREAK.stable d, where it stops breaking (it reforms: a wave that broke on the bar runs on
// across the deeper trough lower, and breaks again only on the face). Hs never passes
// BEACH_BREAK.cap d (Miche, 0.78), wherever the bed rises faster than the loss can follow. The open
// sea round the island carries at most the stable height of its own depth: a 2.5 m swell is not
// 2.5 m in a sea 2 m deep, it is what is left once it has broken down to what that depth holds. The bake needs the swell's height for this (it is in the bake key, on the beach).
// The reef and the rocky island are baked as before. (Without it the bake's swell kept every bit of
// its energy: on the 250 m sea's 2 m shelf it reached the 1 m bar crest at Hs 2.84 m, 2.8 times the
// depth, and the surf drawn from it was saturated white.)
// (k 0.10, inside the 0.1 to 0.2 the model is fitted with; at its laboratory 0.15 a 2.5 m swell that
// starts to break 4.8 m deep on the 1000 m sea's shoreface was down to Hs 0.50 of the depth on the
// outer bar's crest, a third of it under the surf's threshold; at 0.10, 0.56 and none.)
export const BEACH_BREAK = Object.freeze({ on: 0.6 * SWELL_GAMMA / 0.78, stable: 0.42, k: 0.10, cap: SWELL_GAMMA });   // (brief 22: ?swellbreak= scales the onset and the cap; 0.78: on 0.6, cap 0.78 as before)
export const RAY_SMOOTH = 3;      // metres: blur of the counted ray energy (takes the count's grain off, no more)
export const DIFFRACT_RANGE = 40;  // metres: the range the diffraction into a shadow is worked out for (the island's own scale)
// #8 (34.38) the wind sea's wrap: its three bands work their diffraction into the island's shadow out to
// this range (metres) instead of DIFFRACT_RANGE, about the reach of the shadow behind the island, so the
// turned crests carry their share round both sides and on into the lee, where the two meet (the swell keeps
// DIFFRACT_RANGE), and fill it at DIFFRACT_WRAP_K of the blurred height, not a half (a wind sea's wide spread of
// directions feeds the lee from both sides). The wide blur takes every few cells of its kernel (blurE's hop), so the
// bake costs no more. bakeShore's wrap: false (the page's ?wrap=old) bakes them as before.
export const DIFFRACT_WRAP = 150;
export const DIFFRACT_WRAP_K = 0.75;
// 0.10 #98 the swell wraps too. Its band kept DIFFRACT_RANGE and a half: 40 m of leak behind an island 400 m across, so
// the lee shore had a fifth of the exposed side's swell (0.20 m of 1.09 m Hs in 1 to 1.6 m of water, 2.5 m 8 s swell,
// 1000 m sea) and the flanks fell off within a few tens of metres of the shadow's edge. It now works its diffraction out
// to DIFFRACT_WRAP like the wind sea, at SWELL_WRAP_K of the blurred height (a swell is narrow in direction, so less
// than the wind sea's three quarters feeds the lee): the turned crests keep their eikonal phase (they arrive later, having
// gone round) and carry 0.6 to 0.7 m round the flanks, 0.5 m at 125 degrees off the swell and 0.3 m in the dead lee.
// bakeShore's swellWrap: false (the page's ?swellwrap=old) bakes the swell as before.
export const SWELL_WRAP_K = 0.6;
export const SEAM_CORE = 2.5;     // cells either side of the cut line with no amplitude at all (0.10 #98 seam)
export const SHORE_CUT = 0.3;     // the cut line, radians past an arrival's own downwind line
export const TAPER = 0.2;         // share of the map span, on each side, over which psi -> 0, A -> 1

function groupSpeed(omega, k, h) {
  const kh = Math.min(k * h, 40);
  return 0.5 * (omega / k) * (1 + (2 * kh) / Math.sinh(2 * kh));
}

// One field. bed(x, z) is the ground height (negative under water); cells sit at the centres
// originX + (i + 0.5) span / n, the frame of the coast heightmap.
// Returns Float32Array n*n*4 (psi, A, dpsi/dx, dpsi/dz) and, for tests, the raw phase S.
export function bakeShoreField({ n = SHORE_N, span, originX, originZ, bed, depth, period, dirX, dirZ, heights = null, keepS = false, crestSpread = CREST_SPREAD, wall = null, blur = 0, rays = null, diffract = 0, holdBorder = false, lossDepth = REEF_DEPTH, breaking = null, ampScale = 1, diffractK = 0.5, diffractHop = false, unbroken = false }) {
  const N = n * n;
  const cell = span / n;
  const omega = (2 * Math.PI) / period;
  const dl = Math.hypot(dirX, dirZ) || 1;
  const dx = dirX / dl, dz = dirZ / dl;
  const k0 = wavenumber(omega, depth, GRAVITY);
  const cg0 = groupSpeed(omega, k0, depth);
  const h = heights || new Float32Array(N);
  if (!heights) for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) h[j * n + i] = -bed(originX + (i + 0.5) * cell, originZ + (j + 0.5) * cell);
  const land = new Uint8Array(N);
  const kk = new Float64Array(N);
  const cg = new Float64Array(N);
  // The cut line: a ray from (wall.x, wall.z) along wall.angle that the wave cannot cross, a cell
  // and a half thick so no diagonal step leaks through it.
  if (wall) {
    const wx = Math.cos(wall.angle), wz = Math.sin(wall.angle);
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const rx = originX + (i + 0.5) * cell - wall.x, rz = originZ + (j + 0.5) * cell - wall.z;
      const along = rx * wx + rz * wz;
      // (0.10 #98 seam) wall.wob: the line wanders (bakeShore), a cell thick each side so its slope does not open it
      if (along > 0 && Math.abs(rx * wz - rz * wx + (wall.wob ? wall.wob(along) : 0)) < (wall.wob ? 1.0 : 0.8) * cell) land[j * n + i] = 1;
    }
  }
  for (let c = 0; c < N; c += 1) {
    if (land[c]) continue;
    if (!(h[c] >= LAND_DEPTH)) { land[c] = 1; continue; }
    kk[c] = wavenumber(omega, h[c], GRAVITY);
    cg[c] = groupSpeed(omega, kk[c], h[c]);
  }
  // The plane wave, held on the two border rows of every side the wave comes in through, where
  // the border is open sea. A border that is not open sea (a synthetic beach) is left to the solve.
  // holdBorder (the island) holds it on every wet incoming border cell instead: the island's bed
  // may still be well above the set depth at the edge of the map (it runs off the slice on its
  // slope), and that border is still where the open sea's plane wave comes in.
  const BIG = 1e30;
  const S = new Float64Array(N).fill(BIG);
  const fixed = new Uint8Array(N);
  const plane = (i, j) => k0 * (dx * (originX + (i + 0.5) * cell) + dz * (originZ + (j + 0.5) * cell));
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const inX = (i < 2 && dx > 1e-6) || (i >= n - 2 && dx < -1e-6);
    const inZ = (j < 2 && dz > 1e-6) || (j >= n - 2 && dz < -1e-6);
    if (!(inX || inZ)) continue;
    const c = j * n + i;
    if (land[c] || (!holdBorder && h[c] < 0.98 * depth)) continue;
    S[c] = plane(i, j); fixed[c] = 1;
  }
  // Fast sweeping (Zhao 2005), upwind update (second order where it can be), four orderings a round. A plane wave over a
  // flat bed is reproduced exactly. Rounds repeat until nothing moves: rays that bend round the
  // island need more than one.
  let rounds = 0;
  for (; rounds < 24; rounds += 1) {
    let moved = 0;
    for (let o = 0; o < 4; o += 1) {
      const i0 = o & 1 ? n - 1 : 0, i1 = o & 1 ? -1 : n, is = o & 1 ? -1 : 1;
      const j0 = o & 2 ? n - 1 : 0, j1 = o & 2 ? -1 : n, js = o & 2 ? -1 : 1;
      for (let j = j0; j !== j1; j += js) for (let i = i0; i !== i1; i += is) {
        const c = j * n + i;
        if (land[c] || fixed[c]) continue;
        // Upwind neighbour on each axis; second-order one-sided difference (3S - 4S1 + S2) / 2
        // where the cell behind it is wet, solved and not later than it (first order otherwise).
        let a = BIG, wa = 1, b = BIG, wb = 1;
        {
          const sl = i > 0 ? S[c - 1] : BIG, sr = i < n - 1 ? S[c + 1] : BIG;
          const st = sl <= sr ? -1 : 1, s1 = sl <= sr ? sl : sr;
          a = s1;
          const i2 = i + 2 * st;
          if (s1 < BIG && i2 >= 0 && i2 < n) { const s2 = S[c + 2 * st]; if (s2 <= s1) { a = (4 * s1 - s2) / 3; wa = 1.5; } }
        }
        {
          const sl = j > 0 ? S[c - n] : BIG, sr = j < n - 1 ? S[c + n] : BIG;
          const st = sl <= sr ? -1 : 1, s1 = sl <= sr ? sl : sr;
          b = s1;
          const j2 = j + 2 * st;
          if (s1 < BIG && j2 >= 0 && j2 < n) { const s2 = S[c + 2 * st * n]; if (s2 <= s1) { b = (4 * s1 - s2) / 3; wb = 1.5; } }
        }
        if (a >= BIG && b >= BIG) continue;
        const f = kk[c] * cell;
        // (wa (S - a))^2 + (wb (S - b))^2 = f^2, the larger root; one axis alone when the other
        // neighbour is later than that root (the wave comes along a grid line).
        let t = Math.min(a + f / wa, b + f / wb);
        if (a < BIG && b < BIG) {
          const qa = wa * wa + wb * wb, qb = wa * wa * a + wb * wb * b, qc = wa * wa * a * a + wb * wb * b * b - f * f;
          const disc = qb * qb - qa * qc;
          if (disc >= 0) { const r = (qb + Math.sqrt(disc)) / qa; if (r >= a && r >= b) t = r; }
        }
        if (t < S[c] - 1e-9) { if (S[c] - t > moved) moved = S[c] - t; S[c] = t; }
      }
    }
    if (moved < 1e-5) { rounds += 1; break; }
  }
  // Phase gradient: central where both neighbours are water, one-sided at the shore, then set
  // to the eikonal's own length k so the stored wavevector has the right wavelength.
  const gx = new Float64Array(N), gz = new Float64Array(N);
  const ok = (c) => !land[c] && S[c] < BIG;
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const c = j * n + i;
    if (!ok(c)) continue;
    const l = i > 0 && ok(c - 1), r = i < n - 1 && ok(c + 1), u = j > 0 && ok(c - n), v = j < n - 1 && ok(c + n);
    let ax = l && r ? (S[c + 1] - S[c - 1]) / (2 * cell) : r ? (S[c + 1] - S[c]) / cell : l ? (S[c] - S[c - 1]) / cell : k0 * dx;
    let az = u && v ? (S[c + n] - S[c - n]) / (2 * cell) : v ? (S[c + n] - S[c]) / cell : u ? (S[c] - S[c - n]) / cell : k0 * dz;
    const len = Math.hypot(ax, az);
    if (len > 1e-9) { ax *= kk[c] / len; az *= kk[c] / len; } else { ax = kk[c] * dx; az = kk[c] * dz; }
    gx[c] = ax; gz[c] = az;
  }
  // Where the wave really goes. The eikonal fills every shadow with the earliest wave to creep
  // round the obstacle, and the donor-cell transport below hands that creeping wave the energy of
  // the rays it peels off: a fan of spokes behind the island that the sea does not have. With
  // rays = { x, z, radius } (the bank's centre and reach) the energy is instead counted from the
  // rays themselves, d theta / ds = (n_perp . grad k) / k with the same k, traced across the bank
  // from upwind until they land or leave: the rays through a cell, against the open sea's, is
  // Kr^2 (a ray tube's width), and no ray is no wave. Outside the radius the sea is open (1).
  let rayE = null;
  // (0.12 #112) unbroken: the same rays counted a second time with nothing taken from them (no reef-flat loss, no
  // BEACH_BREAK): the height the wave would have had if it never broke, which is what a break criterion
  // (breakers.js: McCowan's 0.78 of the depth) has to be asked of. rayE itself is counted exactly as before.
  let rayE0 = null;
  if (rays) {
    rayE = new Float64Array(N);
    if (unbroken) rayE0 = new Float64Array(N);
    const px = -dz, pz = dx; // across the wave
    const R = rays.radius;
    const kAt = (x, z) => { // k and its gradient at a point, bilinear over the cell centres; null on land
      const u = (x - originX) / cell - 0.5, v = (z - originZ) / cell - 0.5;
      const i = Math.floor(u), j = Math.floor(v);
      if (i < 0 || j < 0 || i >= n - 1 || j >= n - 1) return null;
      const c = j * n + i, tx = u - i, tz = v - j;
      const near = (tz < 0.5 ? c : c + n) + (tx < 0.5 ? 0 : 1);
      if (land[near]) return null;
      if (land[c] || land[c + 1] || land[c + n] || land[c + n + 1]) return [kk[near], 0, 0, c, tx, tz, near];
      const k00 = kk[c], k10 = kk[c + 1], k01 = kk[c + n], k11 = kk[c + n + 1];
      return [(k00 * (1 - tx) + k10 * tx) * (1 - tz) + (k01 * (1 - tx) + k11 * tx) * tz,
        ((k10 - k00) * (1 - tz) + (k11 - k01) * tz) / cell, ((k01 - k00) * (1 - tx) + (k11 - k10) * tx) / cell, c, tx, tz, near];
    };
    const ds = 0.6 * cell, db = 0.25 * cell, maxSteps = Math.ceil((4 * R) / ds);
    const unit = (db * ds) / (cell * cell); // one step's share of a cell's open-sea count
    const th0 = Math.atan2(dz, dx);
    for (let b = -R + 0.5 * db; b < R; b += db) {
      const half = Math.sqrt(Math.max(R * R - b * b, 0));
      let x = rays.x - half * dx + b * px, z = rays.z - half * dz + b * pz, th = th0;
      let left = unit; // what the ray still carries
      let brk = false; // (breaking) the ray's wave is breaking
      let dead = false; // (unbroken) the ray has nothing left to count but is still traced for rayE0
      for (let q = 0; q < maxSteps; q += 1) {
        const a = kAt(x, z);
        if (!a) break;
        const c = a[3], tx = a[4], tz = a[5];
        if (rayE0) {
          rayE0[c] += unit * (1 - tx) * (1 - tz); rayE0[c + 1] += unit * tx * (1 - tz);
          rayE0[c + n] += unit * (1 - tx) * tz; rayE0[c + n + 1] += unit * tx * tz;
        }
        if (!dead) {
        // On the reef flat (under REEF_DEPTH of water; lossDepth, less on the beach) a wave loses energy to the bed as it runs:
        // an e-fold in REEF_LOSS depths. A wave that crosses the flat to the beach keeps most of
        // it; one that skims round the island along the flat does not arrive.
        const hr = h[a[6]];
        if (hr < lossDepth) { left *= Math.exp(-ds / (REEF_LOSS * Math.max(hr, LAND_DEPTH))); if (left < 0.002 * unit) { if (rayE0) dead = true; else break; } }
        if (!dead) {
        // Depth-limited breaking (BEACH_BREAK): e0 is what the ray carries when the wave's Hs here
        // equals the depth (breaking.hs: its Hs where the ray set out; shoaled by Ks).
        if (breaking) {
          const hb = Math.max(hr, LAND_DEPTH), kr = hb / (breaking.hs * Math.sqrt(cg0 / Math.max(cg[a[6]], 1e-6)));
          const e0 = unit * kr * kr;
          if (!brk && left > BEACH_BREAK.on * BEACH_BREAK.on * e0) brk = true;
          if (brk) {
            const es = BEACH_BREAK.stable * BEACH_BREAK.stable * e0;
            if (left > es) left = es + (left - es) * Math.exp((-BEACH_BREAK.k * ds) / hb); else brk = false;
          }
          left = Math.min(left, BEACH_BREAK.cap * BEACH_BREAK.cap * e0);
        }
        rayE[c] += left * (1 - tx) * (1 - tz); rayE[c + 1] += left * tx * (1 - tz);
        rayE[c + n] += left * (1 - tx) * tz; rayE[c + n + 1] += left * tx * tz;
        }
        }
        // midpoint step
        const thm = th + (0.5 * ds * (-Math.sin(th) * a[1] + Math.cos(th) * a[2])) / a[0];
        const m = kAt(x + 0.5 * ds * Math.cos(th), z + 0.5 * ds * Math.sin(th));
        if (!m) break;
        th += (ds * (-Math.sin(thm) * m[1] + Math.cos(thm) * m[2])) / m[0];
        x += ds * Math.cos(thm); z += ds * Math.sin(thm);
        const rx = x - rays.x, rz = z - rays.z;
        if (rx * rx + rz * rz > R * R) break;
      }
    }
    // open sea outside the traced disc (its last two cells are eased, the splat thins there)
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const c = j * n + i;
      const r = Math.hypot(originX + (i + 0.5) * cell - rays.x, originZ + (j + 0.5) * cell - rays.z);
      const w = Math.min(1, Math.max(0, (R - r) / (3 * cell) - 0.5));
      rayE[c] = land[c] ? 0 : w * rayE[c] + (1 - w);
      if (rayE0) rayE0[c] = land[c] ? 0 : w * rayE0[c] + (1 - w);
    }
  }
  // Energy: donor-cell transport of E cg n in order of arrival (increasing S). What a cell sends
  // through a face is what its neighbour receives, so energy is conserved; a cell behind the land
  // receives only what turns in from the sides.
  const order = [];
  if (!rayE) { for (let c = 0; c < N; c += 1) if (ok(c)) order.push(c); order.sort((p, q) => S[p] - S[q]); }
  const E = new Float64Array(N);
  for (let c = 0; c < N; c += 1) if (fixed[c]) E[c] = 1;
  for (let pass = 0; pass < (rayE ? 0 : 2); pass += 1) {
    for (let q = 0; q < order.length; q += 1) {
      const c = order[q];
      if (fixed[c]) continue;
      const i = c % n, j = (c - i) / n;
      const fx = (cg[c] * gx[c]) / kk[c], fz = (cg[c] * gz[c]) / kk[c];
      const out = Math.abs(fx) + Math.abs(fz);
      if (!(out > 1e-9)) { E[c] = 0; continue; }
      let inn = 0;
      if (i > 0 && ok(c - 1)) { const f = (cg[c - 1] * gx[c - 1]) / kk[c - 1]; if (f > 0) inn += E[c - 1] * f; }
      if (i < n - 1 && ok(c + 1)) { const f = (cg[c + 1] * gx[c + 1]) / kk[c + 1]; if (f < 0) inn -= E[c + 1] * f; }
      if (j > 0 && ok(c - n)) { const f = (cg[c - n] * gz[c - n]) / kk[c - n]; if (f > 0) inn += E[c - n] * f; }
      if (j < n - 1 && ok(c + n)) { const f = (cg[c + n] * gz[c + n]) / kk[c + n]; if (f < 0) inn -= E[c + n] * f; }
      E[c] = inn / out;
    }
  }
  // Amplitude, Kr capped, then diffusion along the crest over about a tenth of the open
  // wavelength (longer waves leak further round a corner).
  let A = new Float64Array(N);
  for (let c = 0; c < N; c += 1) {
    if (!ok(c)) continue;
    const ks = Math.sqrt(cg0 / Math.max(cg[c], 1e-6));
    A[c] = rayE ? ks * Math.min(Math.sqrt(rayE[c]), KR_MAX) : Math.min(Math.sqrt(Math.max(E[c], 0)), KR_MAX * ks);
  }
  const sigmaCells = Math.max(1, (crestSpread * 2 * Math.PI) / k0 / cell);
  const stride = Math.max(1, sigmaCells / 4);
  const passes = Math.min(64, Math.max(2, Math.round(2 * (sigmaCells / stride) * (sigmaCells / stride))));
  const at = (F, x, z, self) => {
    const i = Math.floor(x), j = Math.floor(z);
    if (i < 0 || j < 0 || i >= n - 1 || j >= n - 1) return self;
    const c = j * n + i;
    if (!ok(c) || !ok(c + 1) || !ok(c + n) || !ok(c + n + 1)) return self;
    const tx = x - i, tz = z - j;
    return (F[c] * (1 - tx) + F[c + 1] * tx) * (1 - tz) + (F[c + n] * (1 - tx) + F[c + n + 1] * tx) * tz;
  };
  const spreadAlong = (A) => {
  for (let p = 0; p < passes; p += 1) {
    const B = new Float64Array(N);
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const c = j * n + i;
      if (!ok(c)) continue;
      if (fixed[c]) { B[c] = A[c]; continue; }
      const tx = -gz[c] / kk[c], tz = gx[c] / kk[c];
      B[c] = 0.5 * A[c] + 0.25 * (at(A, i + stride * tx, j + stride * tz, A[c]) + at(A, i - stride * tx, j - stride * tz, A[c]));
    }
    A = B;
  }
  return A;
  };
  A = spreadAlong(A);
  // A blur of the energy over `metres` (water cells only, so nothing leaks through the land).
  // hop: take every hop-th cell of the kernel only (a wide, smooth blur; #8's wrap), its cost held to a narrow one's.
  const blurE = (Ain, metres, hop = 1) => {
    const sig = metres / cell, rad = Math.max(1, Math.ceil(2.5 * sig));
    const wgt = new Float64Array(rad + 1);
    for (let q = 0; q <= rad; q += 1) wgt[q] = Math.exp(-0.5 * (q / sig) * (q / sig));
    let Ecur = new Float64Array(N);
    for (let c = 0; c < N; c += 1) Ecur[c] = Ain[c] * Ain[c];
    for (const step of [1, n]) {
      const Enew = new Float64Array(N);
      for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
        const c = j * n + i;
        if (!ok(c)) continue;
        const t = step === 1 ? i : j;
        let s = wgt[0] * Ecur[c], ws = wgt[0];
        // out from the cell each way, stopping at land: the far side of a spit is not a neighbour
        for (let q = hop; q <= rad && t + q < n && ok(c + q * step); q += hop) { s += wgt[q] * Ecur[c + q * step]; ws += wgt[q]; }
        for (let q = hop; q <= rad && t - q >= 0 && ok(c - q * step); q += hop) { s += wgt[q] * Ecur[c - q * step]; ws += wgt[q]; }
        Enew[c] = s / ws;
      }
      Ecur = Enew;
    }
    const out = new Float64Array(N);
    for (let c = 0; c < N; c += 1) if (ok(c)) out[c] = Math.sqrt(Ecur[c]);
    return out;
  };
  const finish = (A) => {
  if (blur > 0) A = blurE(A, blur);
  // Diffraction: behind a sharp shadow edge the wave is half its height at the edge and dies away
  // over about half of sqrt(wavelength x range). The same blur, that wide, at a quarter of the
  // energy, fills the shadows; it never lowers lit water.
  if (diffract > 0) {
    const dm = 0.5 * Math.sqrt(((2 * Math.PI) / k0) * diffract);
    const F = blurE(A, dm, diffractHop ? Math.max(1, Math.floor(dm / cell / 5)) : 1);
    for (let c = 0; c < N; c += 1) if (ok(c)) A[c] = Math.max(A[c], diffractK * F[c]);
  }
  return A;
  };
  A = finish(A);
  // (0.12 #112) the unbroken height, as a share of the open sea's, shaped exactly as A is
  let A0 = null;
  if (rayE0) {
    A0 = new Float64Array(N);
    for (let c = 0; c < N; c += 1) if (ok(c)) A0[c] = Math.sqrt(cg0 / Math.max(cg[c], 1e-6)) * Math.min(Math.sqrt(rayE0[c]), KR_MAX);
    A0 = finish(spreadAlong(A0));
  }
  // (breaking) where rays converge their sum can still pass the cap: held to it
  if (breaking) for (let c = 0; c < N; c += 1) if (ok(c)) A[c] = Math.min(A[c], (BEACH_BREAK.cap * Math.max(h[c], LAND_DEPTH)) / breaking.hs);
  // psi and its gradient; land cells take the mean of their wet neighbours, a few cells deep,
  // so a bilinear tap across the waterline reads something finite and close.
  const psi = new Float64Array(N), px = new Float64Array(N), pz = new Float64Array(N);
  const have = new Uint8Array(N);
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const c = j * n + i;
    if (!ok(c)) continue;
    psi[c] = S[c] - plane(i, j); px[c] = gx[c] - k0 * dx; pz[c] = gz[c] - k0 * dz; have[c] = 1;
  }
  for (let it = 0; it < 12; it += 1) {
    const add = [];
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const c = j * n + i;
      if (have[c]) continue;
      let s0 = 0, s1 = 0, s2 = 0, s3 = 0, m = 0;
      for (const q of [i > 0 ? c - 1 : -1, i < n - 1 ? c + 1 : -1, j > 0 ? c - n : -1, j < n - 1 ? c + n : -1]) {
        if (q < 0 || !have[q]) continue;
        s0 += psi[q]; s1 += A[q]; s2 += px[q]; s3 += pz[q]; m += 1;
      }
      if (m) add.push([c, s0 / m, s1 / m, s2 / m, s3 / m]);
    }
    if (!add.length) break;
    for (const [c, a0, a1, a2, a3] of add) { psi[c] = a0; A[c] = a1; px[c] = a2; pz[c] = a3; have[c] = 1; }
  }
  const out = new Float32Array(N * 4);
  const sm = (t) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
  const dsm = (t) => (t <= 0 || t >= 1 ? 0 : 6 * t * (1 - t));
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const c = j * n + i;
    const u = (i + 0.5) / n, v = (j + 0.5) / n;
    const eu = Math.min(u, 1 - u), ev = Math.min(v, 1 - v);
    const wu = sm(eu / TAPER), wv = sm(ev / TAPER);
    const w = wu * wv;
    // d w / dx: u runs over the span, the near side rises, the far side falls
    const wx = (dsm(eu / TAPER) / TAPER / span) * (u < 0.5 ? 1 : -1) * wv;
    const wz = (dsm(ev / TAPER) / TAPER / span) * (v < 0.5 ? 1 : -1) * wu;
    const p = have[c] ? psi[c] : 0;
    out[c * 4] = w * p;
    // (ampScale: the open sea's share of the height the shader is handed; 1 but for the beach's swell)
    out[c * 4 + 1] = ampScale + w * ((have[c] ? A[c] * ampScale : 0) - ampScale);
    out[c * 4 + 2] = w * px[c] + p * wx;
    out[c * 4 + 3] = w * pz[c] + p * wz;
  }
  return { data: out, k0, cg0, rounds, passes, S: keepS ? S : null, land, h, A0 };
}

// The band periods for a sea: b1 the spectral peak, b0 the chop that shows in the shallows
// (about 2.5 crest spacings of the drawn sea; 4.0 s at 12 m/s), b2 the longest waves the wind
// sea carries (its low-frequency band's low edge, 0.72 of the peak frequency).
export function shoreBandPeriods(peakPeriod) {
  const tp = Math.min(20, Math.max(1.2, Number(peakPeriod) || 5.8));
  return [tp / 1.45, tp, tp / 0.72];
}

// The tiles for the live island: SHORE_TILE_BANDS x SHORE_ARRIVALS of them, tile 2 b + a for band b,
// arrival a. dir is the direction the waves travel toward, radians (x = cos, z = sin, the sea's
// own convention).
//
// Two arrivals. A wind sea is not one direction: it arrives over a spread of some tens of
// degrees, wider above the spectral peak than at it. Each band is baked for two directions,
// SHORE_SPREAD[b] to either side of the wind, each carrying half the band's energy. Arrival 0
// heads to the left of the wind (it passes the island on its right and runs on across the lee),
// arrival 1 is its mirror. Behind the island the two cross, and the water neither reaches is the
// calm patch against the lee shore.
// The cut line. One arrival alone wraps round both sides of the island and meets itself in a
// kinked seam inside its own shadow. A cut line from the island centre, swung SHORE_CUT past the
// arrival's own downwind line (so on the far side of its shadow), blocks the wave that wraps
// round the far side: the near-side wave runs on through the shadow instead of meeting it. The
// amplitude is eased to nothing at the line itself, where the two sides of it do not match.
// swell = { dir, period } (the direction it travels toward, radians, and its period, s) bakes the
// swell band too, with its own two arrivals SWELL_SPREAD either side of its own direction; null
// leaves its two tiles zero.
// swell.spread (#42, radians, default SWELL_SPREAD) sets the half-angle between its two arrivals: the
// Spread control, Clean (lined up) to Mixed (crossed). tide (#42, m) bakes over the bed at that tide.
export function bakeShore({ size, depth, type, dir, periods, n = SHORE_N, key = "", crestSpread = CREST_SPREAD, spread = SHORE_SPREAD, cut = SHORE_CUT, swell = null, tide = 0, reef = null, wrap = true, soft = true, swellWrap = true, seam = true, curl = false }) {
  setReefMode(reef); // (#41: the page's ?reef=old / ?reefseed, which a worker cannot read for itself)
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const I = islandAt(size, depth, type, { tide });
  const D = Math.max(0.5, Number(depth) || 40);
  const cell = I.mapSpan / n;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    heights[j * n + i] = -sandbarBed(I.mapOriginX + (i + 0.5) * cell, I.mapOriginZ + (j + 0.5) * cell, D, I);
  }
  const tiles = new Float32Array(SHORE_TILE_BANDS * SHORE_ARRIVALS * n * n * 4);
  const sw = swell && swell.period > 0 && Number.isFinite(swell.dir) ? { dir: swell.dir, period: swell.period, height: Number(swell.height) > 0 ? Number(swell.height) : 0, spread: Number(swell.spread) > 0 ? Number(swell.spread) : SWELL_SPREAD } : null;
  // The beach's swell breaks in the bake (BEACH_BREAK): it sets out from the open sea at its height
  // there, at most BEACH_BREAK.stable of the depth (hsOpen), and the tiles hand the shader the height as a
  // share of the swell's own (ampScale).
  const hsOpen = sw && I.type === "beach" && sw.height > 0 ? Math.min(sw.height, BEACH_BREAK.stable * D) : 0;
  // (0.12 #112, curl) the swell's unbroken height as a share of its open-sea height (hsOpen on the beach), one n x n
  // field per arrival, eased at the cut line as its tile is: what breakers.js finds the break line from.
  const swellA0 = curl && sw ? new Float32Array(SHORE_ARRIVALS * n * n) : null;
  const bands = [];
  const rayR = Math.min(0.48 * I.mapSpan, 1.1 * I.Rbank + 8); // the reach of the traced rays (the island's shadow)
  const sm = (t) => { const u = Math.min(1, Math.max(0, t)); return u * u * (3 - 2 * u); };
  for (let b = 0; b < SHORE_TILE_BANDS; b += 1) {
    if (b === SHORE_SWELL && !sw) break;
    // the band's own direction, spread and period: the wind's for the wind sea, the swell's for the swell
    const bDir = b === SHORE_SWELL ? sw.dir : dir, bSpread = b === SHORE_SWELL ? sw.spread : spread[b], bPeriod = b === SHORE_SWELL ? sw.period : periods[b];
    const fields = [];
    const headings = [];
    for (let a = 0; a < SHORE_ARRIVALS; a += 1) {
      const sg = a === 0 ? 1 : -1;
      const heading = bDir + sg * bSpread;
      // 0.10 #98 seam (seam, the page's default; ?wrapseam=old: as before). The phase steps across the cut (the wave
      // that came round the near side against the one from the far side, radians apart), and the amplitude was eased to
      // nothing along a line that wanders up to a tenth of the way out off the straight cut: so up to a third of the
      // height was left standing on the step itself, a stepped line in ?shoredbg and, in the drawn sea, a row of blocky
      // foam where the slope across it was read as a steep wave. The cut now wanders with the ease (wob), and the
      // amplitude is nothing for SEAM_CORE cells either side of it, so no filtered read mixes the step into a wave.
      const wob = soft && seam ? (along) => along * (0.07 * Math.sin(along / 90 + 1.3 + a) + 0.03 * Math.sin(along / 37 + 4.1 * a)) : null;
      const wall = cut > 0 ? { x: I.cx, z: I.cz, angle: bDir + sg * (bSpread + cut), wob } : null;
      const f = bakeShoreField({ n, span: I.mapSpan, originX: I.mapOriginX, originZ: I.mapOriginZ, depth: D, period: bPeriod, dirX: Math.cos(heading), dirZ: Math.sin(heading), heights, crestSpread, wall, blur: RAY_SMOOTH, holdBorder: true,
        rays: { x: I.cx, z: I.cz, radius: rayR }, diffract: b === SHORE_SWELL ? (swellWrap ? DIFFRACT_WRAP : DIFFRACT_RANGE) : wrap ? DIFFRACT_WRAP : DIFFRACT_RANGE, diffractK: b === SHORE_SWELL ? (swellWrap ? SWELL_WRAP_K : 0.5) : wrap ? DIFFRACT_WRAP_K : 0.5, diffractHop: b === SHORE_SWELL ? swellWrap : wrap, lossDepth: I.type === "beach" ? BEACH_LOSS_DEPTH : REEF_DEPTH,
        breaking: b === SHORE_SWELL && hsOpen > 0 ? { hs: hsOpen } : null, ampScale: b === SHORE_SWELL && hsOpen > 0 ? hsOpen / sw.height : 1, unbroken: b === SHORE_SWELL && !!swellA0 });
      const a0 = f.A0 && swellA0 ? swellA0.subarray(a * n * n, (a + 1) * n * n) : null;
      if (a0) a0.set(f.A0);
      if (wall) {
        // Ease the amplitude to 0 over a few cells (more, further out) either side of the cut.
        // 0.10 #96 (soft, the page's default; ?surffoam=old: as before): over a quarter of the way out and more, along
        // a line that wanders (two slow sines of the distance out, up to a tenth of it either way), so the cut is a soft
        // shadow between the two arrivals, not a ruled seam a few cells wide.
        const wx = Math.cos(wall.angle), wz = Math.sin(wall.angle);
        for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
          const rx = I.mapOriginX + (i + 0.5) * cell - wall.x, rz = I.mapOriginZ + (j + 0.5) * cell - wall.z;
          const along = rx * wx + rz * wz;
          if (along <= 0) continue;
          if (soft) {
            const wob = along * (0.07 * Math.sin(along / 90 + 1.3 + a) + 0.03 * Math.sin(along / 37 + 4.1 * a));
            const off = Math.abs(rx * wz - rz * wx + wob);
            const ez = seam ? sm((off - SEAM_CORE * cell) / Math.max(8 * cell, 0.28 * along)) : sm(off / Math.max(8 * cell, 0.28 * along));
            f.data[(j * n + i) * 4 + 1] *= ez;
            if (a0) a0[j * n + i] *= ez;
            continue;
          }
          const off = Math.abs(rx * wz - rz * wx);
          const ez = sm((off - 1.5 * cell) / Math.max(3 * cell, 0.07 * along));
          f.data[(j * n + i) * 4 + 1] *= ez;
          if (a0) a0[j * n + i] *= ez;
        }
      }
      tiles.set(f.data, (b * SHORE_ARRIVALS + a) * n * n * 4);
      fields.push(f); headings.push(heading);
    }
    // What the two arrivals together do on the shallow ring (still depth 1 to 3 m), by side:
    // facing the waves, across them, and behind the island. Root mean energy, each arrival half.
    const ring = { front: [0, 0], side: [0, 0], lee: [0, 0] };
    const dirX = Math.cos(bDir), dirZ = Math.sin(bDir);
    let psiMax = 0;
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const c = j * n + i;
      let e = 0;
      for (const f of fields) { psiMax = Math.max(psiMax, Math.abs(f.data[c * 4])); e += f.data[c * 4 + 1] * f.data[c * 4 + 1] / fields.length; }
      if (!(heights[c] >= 1 && heights[c] <= 3)) continue;
      const x = I.mapOriginX + (i + 0.5) * cell - I.cx, z = I.mapOriginZ + (j + 0.5) * cell - I.cz;
      const along = (x * dirX + z * dirZ) / (Math.hypot(x, z) || 1);
      const slot = along < -0.5 ? ring.front : along > 0.5 ? ring.lee : ring.side;
      slot[0] += e; slot[1] += 1;
    }
    const mean = (s) => (s[1] ? Math.round(Math.sqrt(s[0] / s[1]) * 1000) / 1000 : null);
    bands.push({ period: bPeriod, k0: fields[0].k0, spread: bSpread, headings, rounds: Math.max(...fields.map((f) => f.rounds)), passes: fields[0].passes, psiMax: Math.round(psiMax * 100) / 100, ringA: { front: mean(ring.front), side: mean(ring.side), lee: mean(ring.lee) } });
  }
  const ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return { key, tiles, n, rayR, size: I.size, depth: D, type: I.type, dir, periods: periods.slice(), spread: spread.slice(), swell: sw, tide: I.tide || 0, mapSpan: I.mapSpan, bands, ms, swellA0, hsOpen };
}
