// Shore-wave bake: where the crests of a plane wave go once the seabed turns them.
//
// For one wave period and one arrival direction, over the real seabed, on a square grid:
//   S(x)   the phase (radians) of the first arrival, from the eikonal |grad S| = k(x), with k
//          the finite-depth wavenumber at the local still depth (the same Newton solve as the
//          sea's own dispersion). Solved by fast sweeping from the plane wave on the upwind
//          border; land (still depth under LAND_DEPTH) is an obstacle.
//   A(x)   the amplitude relative to the open sea, Ks Kr, from the conservation of energy flux
//          div(A^2 cg n) = 0 along the same rays, a little diffusion along the crest (standing
//          in for diffraction), Kr capped at 2.
// Stored per cell as (psi, A, dpsi/dx, dpsi/dz) with psi = S - k0 d.x, the phase the bed adds to
// the plane wave: 0 upwind, smooth, a few tens of radians at most. psi is tapered to 0 and A to
// 1 over the outer fifth of the map (a phase taper: still one wave, continuous phase).
//
// Pure and deterministic: no DOM, no clock in the result. Runs in shoreBakeWorker.js for the
// page and directly in tools/shore-bake-test.mjs.
import { GRAVITY } from "./gravity.js";
import { wavenumber } from "./spectrum.js";
import { islandAt, sandbarBed } from "./island.js";

export const SHORE_N = 256;       // cells per side of one baked tile
export const SHORE_BANDS = 3;     // b0 visible chop, b1 the spectral peak, b2 the longest swell
export const LAND_DEPTH = 0.3;    // metres of still water below which a cell is land to the wave
export const KR_MAX = 2;
// Diffusion of the amplitude along the crest, as a share of the open wavelength (its standard
// deviation). It stands in for diffraction and for the sea's own spread of directions, both of
// which put waves behind the island that a single ray bundle leaves empty.
export const CREST_SPREAD = 0.1;
export const DIR_SPREAD = 0.5;    // radians to each side for the two side arrivals of the amplitude
export const TAPER = 0.2;         // share of the map span, on each side, over which psi -> 0, A -> 1

function groupSpeed(omega, k, h) {
  const kh = Math.min(k * h, 40);
  return 0.5 * (omega / k) * (1 + (2 * kh) / Math.sinh(2 * kh));
}

// One field. bed(x, z) is the ground height (negative under water); cells sit at the centres
// originX + (i + 0.5) span / n, the frame of the coast heightmap.
// Returns Float32Array n*n*4 (psi, A, dpsi/dx, dpsi/dz) and, for tests, the raw phase S.
export function bakeShoreField({ n = SHORE_N, span, originX, originZ, bed, depth, period, dirX, dirZ, heights = null, keepS = false, crestSpread = CREST_SPREAD }) {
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
  for (let c = 0; c < N; c += 1) {
    if (!(h[c] >= LAND_DEPTH)) { land[c] = 1; continue; }
    kk[c] = wavenumber(omega, h[c], GRAVITY);
    cg[c] = groupSpeed(omega, kk[c], h[c]);
  }
  // The plane wave, held on the two border rows of every side the wave comes in through, where
  // the border is open sea. A border that is not open sea (a synthetic beach) is left to the solve.
  const BIG = 1e30;
  const S = new Float64Array(N).fill(BIG);
  const fixed = new Uint8Array(N);
  const plane = (i, j) => k0 * (dx * (originX + (i + 0.5) * cell) + dz * (originZ + (j + 0.5) * cell));
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const inX = (i < 2 && dx > 1e-6) || (i >= n - 2 && dx < -1e-6);
    const inZ = (j < 2 && dz > 1e-6) || (j >= n - 2 && dz < -1e-6);
    if (!(inX || inZ)) continue;
    const c = j * n + i;
    if (land[c] || h[c] < 0.98 * depth) continue;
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
  // Energy: donor-cell transport of E cg n in order of arrival (increasing S). What a cell sends
  // through a face is what its neighbour receives, so energy is conserved; a cell behind the land
  // receives only what turns in from the sides.
  const order = [];
  for (let c = 0; c < N; c += 1) if (ok(c)) order.push(c);
  order.sort((p, q) => S[p] - S[q]);
  const E = new Float64Array(N);
  for (let c = 0; c < N; c += 1) if (fixed[c]) E[c] = 1;
  for (let pass = 0; pass < 2; pass += 1) {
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
    A[c] = Math.min(Math.sqrt(Math.max(E[c], 0)), KR_MAX * ks);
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
    out[c * 4 + 1] = 1 + w * ((have[c] ? A[c] : 0) - 1);
    out[c * 4 + 2] = w * px[c] + p * wx;
    out[c * 4 + 3] = w * pz[c] + p * wz;
  }
  return { data: out, k0, cg0, rounds, passes, S: keepS ? S : null, land, h };
}

// The band periods for a sea: b1 the spectral peak, b0 the chop that shows in the shallows
// (about 2.5 crest spacings of the drawn sea; 4.0 s at 12 m/s), b2 the longest swell the sea
// carries (the swell band's low edge, 0.72 of the peak frequency).
export function shoreBandPeriods(peakPeriod) {
  const tp = Math.min(20, Math.max(1.2, Number(peakPeriod) || 5.8));
  return [tp / 1.45, tp, tp / 0.72];
}

// The three tiles for the live island. dir is the direction the waves travel toward, radians
// (x = cos, z = sin, the sea's own convention). Returns the tiles one after another
// (SHORE_BANDS * n * n * 4 floats) and what the page needs to draw and report them.
export function bakeShore({ size, depth, type, dir, periods, n = SHORE_N, key = "", crestSpread = CREST_SPREAD, dirSpread = DIR_SPREAD }) {
  const t0 = typeof performance !== "undefined" ? performance.now() : Date.now();
  const I = islandAt(size, depth, type);
  const D = Math.max(0.5, Number(depth) || 40);
  const cell = I.mapSpan / n;
  const heights = new Float32Array(n * n);
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    heights[j * n + i] = -sandbarBed(I.mapOriginX + (i + 0.5) * cell, I.mapOriginZ + (j + 0.5) * cell, D, I);
  }
  const dirX = Math.cos(dir), dirZ = Math.sin(dir);
  const nh = n >> 1;
  const half = new Float32Array(nh * nh);
  for (let j = 0; j < nh; j += 1) for (let i = 0; i < nh; i += 1) {
    const c = 2 * j * n + 2 * i;
    // the shallowest of the four, so a half-grid cell is land wherever any of its quarter is
    half[j * nh + i] = Math.min(heights[c], heights[c + 1], heights[c + n], heights[c + n + 1]);
  }
  const tiles = new Float32Array(SHORE_BANDS * n * n * 4);
  const bands = [];
  for (let b = 0; b < SHORE_BANDS; b += 1) {
    const f = bakeShoreField({ n, span: I.mapSpan, originX: I.mapOriginX, originZ: I.mapOriginZ, depth: D, period: periods[b], dirX, dirZ, heights, crestSpread });
    // The sea is not one direction: its waves arrive over a spread of some tens of degrees, and the
    // ones from either side reach water that the central direction's rays leave in shadow. The
    // amplitude is the energy mean over three arrivals (the wind direction and DIR_SPREAD to each
    // side, weights 1/2, 1/4, 1/4); the two side arrivals are baked at half resolution, for their
    // amplitude only. The phase and its gradient stay the wind direction's.
    if (dirSpread > 0) {
      const sides = [-1, 1].map((sg) => bakeShoreField({ n: nh, span: I.mapSpan, originX: I.mapOriginX, originZ: I.mapOriginZ, depth: D, period: periods[b],
        dirX: Math.cos(dir + sg * dirSpread), dirZ: Math.sin(dir + sg * dirSpread), heights: half, crestSpread }).data);
      const tap = (F, i, j) => F[(Math.min(nh - 1, Math.max(0, j)) * nh + Math.min(nh - 1, Math.max(0, i))) * 4 + 1];
      for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
        // cell centres of the half grid sit at 2 i + 0.5 of the full one
        const fx = (i - 0.5) / 2, fz = (j - 0.5) / 2, i0 = Math.floor(fx), j0 = Math.floor(fz), tx = fx - i0, tz = fz - j0;
        let e = 0;
        for (const F of sides) {
          const a = (tap(F, i0, j0) * (1 - tx) + tap(F, i0 + 1, j0) * tx) * (1 - tz) + (tap(F, i0, j0 + 1) * (1 - tx) + tap(F, i0 + 1, j0 + 1) * tx) * tz;
          e += 0.25 * a * a;
        }
        const c = (j * n + i) * 4 + 1;
        f.data[c] = Math.sqrt(0.5 * f.data[c] * f.data[c] + e);
      }
    }
    tiles.set(f.data, b * n * n * 4);
    // What the amplitude does on the shallow ring (still depth 1 to 3 m), by side: facing the
    // waves, across them, and behind the island.
    const ring = { front: [0, 0], side: [0, 0], lee: [0, 0] };
    let psiMax = 0;
    for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
      const c = j * n + i;
      psiMax = Math.max(psiMax, Math.abs(f.data[c * 4]));
      if (!(heights[c] >= 1 && heights[c] <= 3)) continue;
      const x = I.mapOriginX + (i + 0.5) * cell - I.cx, z = I.mapOriginZ + (j + 0.5) * cell - I.cz;
      const along = (x * dirX + z * dirZ) / (Math.hypot(x, z) || 1);
      const slot = along < -0.5 ? ring.front : along > 0.5 ? ring.lee : ring.side;
      slot[0] += f.data[c * 4 + 1]; slot[1] += 1;
    }
    const mean = (s) => (s[1] ? Math.round((s[0] / s[1]) * 1000) / 1000 : null);
    bands.push({ period: periods[b], k0: f.k0, rounds: f.rounds, passes: f.passes, psiMax: Math.round(psiMax * 100) / 100, ringA: { front: mean(ring.front), side: mean(ring.side), lee: mean(ring.lee) } });
  }
  const ms = (typeof performance !== "undefined" ? performance.now() : Date.now()) - t0;
  return { key, tiles, n, size: I.size, depth: D, type: I.type, dir, periods: periods.slice(), mapSpan: I.mapSpan, bands, ms };
}
