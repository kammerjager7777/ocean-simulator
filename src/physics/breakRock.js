// 0.13 #129, stage 1: waves on rock. Where the swell's break line (breakers.js) is collapsing or surging the lip
// tracker (breakLip.js) carries nothing: there is no barrel on a surge. Those stations are this module's.
//
//  - buildRock() (pure; the page's tracker below and tools/rock-table.mjs): the surging stretches of the swell's line
//    (the same rules as the lip's: the median Iribarren number of 13 stations, no stretch under 8 stations, eased in
//    over 6 from each end, the line smoothed along the stretch). From each station's break point the broken wave is
//    followed along its heading over the bed (sandbarBed, 0.25 m steps) to the waterline. Where the bed there is
//    steeper than 45 degrees it is a cliff station: the wave arrives as a bore and hits a wall.
//      The bore's height on the way: Dally, Dean & Dalrymple (1985), d(E cg)/dx = -(K / h)(E cg - (E cg)_stable),
//      K = 0.15, the stable height 0.4 h, from Hb at the break point, over the real depth. cg is taken constant along
//      the path, as the plan's tools/bore.py does (ROCK_SHOAL: with cg = sqrt(g h) the bore also shoals up the drop,
//      and comes out a third higher; the table tool prints both).
//      At the cliff's foot (where the bed turns steeper than 45 degrees), in the depth h1 there, the bore of height
//      Hw is a hydraulic jump: c = sqrt(g h2 (h1 + h2) / (2 h1)), h2 = h1 + Hw; the water behind it moves at
//      u = c (1 - h1 / h2); Fr = c / sqrt(g h1) (Favre 1935: under about 1.3 an undular front, no impact jet).
//      On the wall: green water to R_green = Hw + u^2 / g (a model choice, PLAN 1.4), a jet of v0 = u f(Fr),
//      f = smoothstep(1.25, 1.8, Fr) (times kappa, stage 3's). What goes back out to sea off the drop:
//      Kr = tanh(a xi0^b) (Zanuttigh & van der Meer 2008), roughness factor 0.7 (rough, impermeable rock).
//  - createRockTracker(): once a frame, for each cliff station, the time since the bore of the last wave reached the
//    cliff: tauW = tau - Tp, tau the time since that wave's crest passed its break point (the lip tracker's crest
//    phase: Z = sum a e^(i phase) of the swell's eight sines) and Tp the bore's travel time along the path (the sum
//    of dx / c). It runs from -0.3 T (the next bore on its way) to 0.7 T. The wave's own height scales Hw, v0 and
//    R_green (H / Hb of the line), held from the moment of the impact so that a burst does not change under way.
//    Written into the lip tracker's array as rows 4 to 6 of a station (lipView.js uploads them with the rest):
//      row 4: the cliff point x, z; the face's outward normal x, z
//      row 5: tauW, Hw, v0, strength (0: no impact here)
//      row 6: R_green, Lp (the path's length), yTop (the cliff's top), Kr
// ?rock=0: none of it (LIP_ROWS stays 4, the page is 0.12.1's). ?curl=old: never built.
import { GRAVITY } from "./gravity.js";
import { wavenumber } from "./spectrum.js";
import { sandbarBed } from "./island.js";
import { SHORE_ARRIVALS, SHORE_SWELL } from "./shoreBake.js";
import { BREAK_STRIDE, BREAK_NONE, BREAK_RAYS, BREAK_GAMMA, XI_PLUNGE, CURL_DBG } from "./breakers.js";
import { LIP_ROWS, ROCK_ON } from "./breakLip.js";

export { ROCK_ON };
// ?rockdbg=1 (or ?curldbg=1 without ?rockdbg=0): the cliff points drawn on the bed, coloured by the bore's height
// there, and a line in the break line's table (breakDebug.js)
const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const ROCK_DBG = ROCK_ON && Q.get("rockdbg") !== "0" && (Q.get("rockdbg") === "1" || !!CURL_DBG);
export const ROCK_DBG_HW = 2.5;                  // the debug colours' full scale, m of bore height
export const ROCK_K = 0.15, ROCK_STABLE = 0.4;   // Dally, Dean & Dalrymple (1985): the decay rate, the stable H / h
export const ROCK_GF = 0.7;                      // Zanuttigh & van der Meer's roughness factor: rough, impermeable rock
export const ROCK_CLIFF = 1;                     // a cliff: the bed at the waterline steeper than tan 45 degrees
export const ROCK_STEP = 0.25;                   // the march's step, m
export const ROCK_FR0 = 1.25, ROCK_FR1 = 1.8;    // no jet off an undular bore; a full one off a turbulent front
export const ROCK_SHOAL = false;                 // true: E cg with cg = sqrt(g h), the bore shoals as the bed comes up; false: cg constant, the plan's numbers (tools/bore.py)
export const ROCK_WIN = 0.3;                     // tauW runs from -ROCK_WIN T to (1 - ROCK_WIN) T

const sstep = (a, b, x) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u); };
// The bore of height H on water h deep (a hydraulic jump): its speed, the speed of the water behind it, its Froude number.
export function boreOf(h, H) {
  const h2 = h + H, c = Math.sqrt((GRAVITY * h2 * (h + h2)) / (2 * h));
  return { c, u: c * (1 - h / h2), Fr: c / Math.sqrt(GRAVITY * h) };
}
export function rockKr(xi, gf = ROCK_GF) {
  const a = 0.167 * (1 - Math.exp(-3.2 * gf)), b = 1.49 * (gf - 0.38) ** 2 + 0.86;
  return Math.tanh(a * Math.min(xi, 50) ** b);
}
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };

// The rock stations of a break line. B: detectBreakers' result; bake: the shore bake; I: the island.
// opts.shoal: ROCK_SHOAL's override (the table tool prints both).
export function buildRock(B, bake, I, opts = {}) {
  const t = B.trains.find((x) => x.id === "swell");
  if (!t || !bake.swell) return null;
  const shoal = opts.shoal === undefined ? ROCK_SHOAL : !!opts.shoal;
  const n = BREAK_RAYS, P = t.pts, S = BREAK_STRIDE, N = bake.n, nn = N * N, D = bake.depth;
  const w = new Float32Array(n), r = new Float32Array(n), xiM = new Float32Array(n);
  for (let q = 0; q < n; q += 1) r[q] = P[q * S + 11];
  const step = (a, b) => Math.abs(r[a] - r[b]) > 1.5 + 6 * ((2 * Math.PI) / n) * Math.max(r[a], r[b]);
  // the kind of a stretch: the median Iribarren number over 6 stations either side (breakLip.js, the same)
  const med = [];
  for (let q = 0; q < n; q += 1) {
    if (P[q * S + 9] === BREAK_NONE) continue;
    med.length = 0; med.push(P[q * S + 8]);
    for (const dir of [-1, 1]) for (let j = 1; j <= 6; j += 1) {
      const a = (q + dir * j + n) % n, a0 = (q + dir * (j - 1) + n) % n;
      if (P[a * S + 9] === BREAK_NONE || step(a0, a)) break;
      med.push(P[a * S + 8]);
    }
    med.sort((x, y) => x - y);
    xiM[q] = med[med.length >> 1];
    w[q] = xiM[q] > XI_PLUNGE ? 1 : 0;
  }
  for (let q = 0; q < n; q += 1) if (step(q, (q + 1) % n)) { w[q] = 0; w[(q + 1) % n] = 0; }
  for (let q = 0; q < n; q += 1) {
    if (!w[q] || w[(q - 1 + n) % n]) continue;
    let len = 0; while (len < n && w[(q + len) % n]) len += 1;
    if (len < 8) for (let k = 0; k < len; k += 1) w[(q + k) % n] = 0;
  }
  const str = new Float32Array(n);
  for (let q = 0; q < n; q += 1) {
    if (!w[q]) continue;
    let d = 7;
    for (let k = 1; k <= 6; k += 1) if (!w[(q + k) % n] || !w[(q - k + n) % n]) { d = k; break; }
    const u = Math.min(1, (d - 0.5) / 6); str[q] = u * u * (3 - 2 * u);
  }
  const sm = (k) => { const out = new Float32Array(n); for (let q = 0; q < n; q += 1) { let acc = P[q * S + k], m = 1;
    if (w[q]) for (const dir of [-1, 1]) for (let j = 1; j <= 12; j += 1) { const a = (q + dir * j + n) % n; if (!w[a]) break; const g = Math.exp(-(j * j) / 50); acc += g * P[a * S + k]; m += g; }
    out[q] = acc / m; } return out; };
  const X = sm(0), Z = sm(1), HX = sm(5), HZ = sm(6), HB = sm(3), HBW = sm(4), SL = sm(7);
  const omega = (2 * Math.PI) / t.T;
  const A = new Float32Array(n * 8), PH = new Float32Array(n * 8), K = new Float32Array(n), C = new Float32Array(n);
  const tileAt = (tile, c, ch) => bake.tiles[((tile * nn) + c) * 4 + ch];
  // per station: is it a cliff; the cliff point and the face's normal; the path; the bore at the cliff's foot
  const cliff = new Uint8Array(n), CX = new Float32Array(n), CZ = new Float32Array(n), NX = new Float32Array(n), NZ = new Float32Array(n);
  const Lp = new Float32Array(n), Tp = new Float32Array(n), H1 = new Float32Array(n), Hw = new Float32Array(n), Cb = new Float32Array(n), Ub = new Float32Array(n);
  const Fr = new Float32Array(n), Rg = new Float32Array(n), V0 = new Float32Array(n), Kr = new Float32Array(n), faceDeg = new Float32Array(n);
  const bed = (x, z) => sandbarBed(x, z, D, I);
  const grad = (x, z, out) => { const e = 0.1; out[0] = (bed(x + e, z) - bed(x - e, z)) / (2 * e); out[1] = (bed(x, z + e) - bed(x, z - e)) / (2 * e); return Math.hypot(out[0], out[1]); };
  const g2 = [0, 0], hs = [], Hs = [], ts = [];
  for (let q = 0; q < n; q += 1) {
    const hl = Math.hypot(HX[q], HZ[q]) || 1; HX[q] /= hl; HZ[q] /= hl;
    K[q] = wavenumber(omega, Math.max(HB[q], 0.3), GRAVITY); C[q] = omega / K[q];
    if (!w[q]) continue;
    Kr[q] = rockKr(xiM[q]);
    // the bake's phase and height at the station, bilinear (breakLip.js, the same)
    {
      const u = Math.min(N - 1.001, Math.max(0, ((X[q] - I.mapOriginX) / I.mapSpan) * N - 0.5)), v = Math.min(N - 1.001, Math.max(0, ((Z[q] - I.mapOriginZ) / I.mapSpan) * N - 0.5));
      const i = Math.floor(u), j = Math.floor(v), tx = u - i, tz = v - j, c0 = j * N + i;
      const bil = (tile, ch) => (tileAt(tile, c0, ch) * (1 - tx) + tileAt(tile, c0 + 1, ch) * tx) * (1 - tz) + (tileAt(tile, c0 + N, ch) * (1 - tx) + tileAt(tile, c0 + N + 1, ch) * tx) * tz;
      for (let a = 0; a < SHORE_ARRIVALS; a += 1) { const tile = SHORE_SWELL * SHORE_ARRIVALS + a; A[q * 8 + a] = bil(tile, 1); PH[q * 8 + a] = bil(tile, 0); }
    }
    // the march: along the heading until the bed comes out of the water, or the path has passed the island by
    const hx = HX[q], hz = HZ[q];
    let h = -bed(X[q], Z[q]);
    if (!(h > 0.05)) continue;
    let H = Math.max(HBW[q], 1e-3), s = 0, time = 0, hit = false;
    hs.length = 0; Hs.length = 0; ts.length = 0; hs.push(h); Hs.push(H); ts.push(0);
    for (let m = 1; m < 4000; m += 1) {
      const x = X[q] + hx * m * ROCK_STEP, z = Z[q] + hz * m * ROCK_STEP;
      if ((x - I.cx) * hx + (z - I.cz) * hz > 0 && m * ROCK_STEP > 2) break; // past the island's centre line: it missed
      const h1 = -bed(x, z);
      if (h1 <= 0) {
        // the waterline, between the last step and this one
        let lo = (m - 1) * ROCK_STEP, hi = m * ROCK_STEP;
        for (let it = 0; it < 12; it += 1) { const mid = 0.5 * (lo + hi); if (bed(X[q] + hx * mid, Z[q] + hz * mid) < 0) lo = mid; else hi = mid; }
        s = 0.5 * (lo + hi); hit = true; break;
      }
      // over this step: shoaled to the mean depth (Green's law, with ROCK_SHOAL), the decay there toward the stable
      // height (none under it), shoaled on to the new depth
      const hm = 0.5 * (h + h1), Hm0 = shoal ? H * Math.pow(h / hm, 0.25) : H, Fs = (ROCK_STABLE * hm) ** 2, Fm = Hm0 * Hm0;
      const Hm = Fm > Fs ? Math.sqrt(Fs + (Fm - Fs) * Math.exp((-ROCK_K * ROCK_STEP) / hm)) : Hm0;
      H = shoal ? Hm * Math.pow(hm / h1, 0.25) : Hm; h = h1;
      time += ROCK_STEP / boreOf(hm, Hm).c;
      hs.push(h); Hs.push(H); ts.push(time);
    }
    if (!hit) continue;
    const cx = X[q] + hx * s, cz = Z[q] + hz * s;
    const slope = grad(cx, cz, g2);
    faceDeg[q] = (Math.atan(slope) * 180) / Math.PI;
    CX[q] = cx; CZ[q] = cz; Lp[q] = s;
    if (slope > 1e-6) { NX[q] = -g2[0] / slope; NZ[q] = -g2[1] / slope; }
    if (!(slope > ROCK_CLIFF)) continue;
    // the cliff's foot: back along the path to where the bed is no steeper than 45 degrees
    let i = hs.length - 1;
    while (i > 0 && grad(X[q] + hx * i * ROCK_STEP, Z[q] + hz * i * ROCK_STEP, g2) > ROCK_CLIFF) i -= 1;
    let hFoot = hs[i];
    // (a low wave's break point is on the face itself: it has not broken when it gets there. Its foot is behind it,
    // out along the path, and the wave arrives at its break height)
    if (i === 0) for (let m = 0; m >= -40; m -= 1) { const x = X[q] + hx * m * ROCK_STEP, z = Z[q] + hz * m * ROCK_STEP; hFoot = -bed(x, z); if (!(grad(x, z, g2) > ROCK_CLIFF)) break; }
    const h1 = Math.max(hFoot, 0.05), b = boreOf(h1, Hs[i]);
    cliff[q] = 1; H1[q] = h1; Hw[q] = Hs[i]; Cb[q] = b.c; Ub[q] = b.u; Fr[q] = b.Fr;
    Tp[q] = ts[i] + Math.max(0, s - i * ROCK_STEP) / b.c;
    Rg[q] = Hs[i] + (b.u * b.u) / GRAVITY;
    V0[q] = b.u * sstep(ROCK_FR0, ROCK_FR1, b.Fr);
  }
  // the table: one row a cliff station, and the medians of the side facing the swell (within 60 degrees), and of all
  const stations = [];
  for (let q = 0; q < n; q += 1) {
    if (!cliff[q]) continue;
    const x = CX[q] - I.cx, z = CZ[q] - I.cz, l = Math.hypot(x, z) || 1;
    stations.push({ q, x: CX[q], z: CZ[q], nx: NX[q], nz: NZ[q], front: -(x * Math.cos(t.dir) + z * Math.sin(t.dir)) / l > 0.5, str: str[q], faceDeg: faceDeg[q], xi0: xiM[q],
      hb: HB[q], Hb: HBW[q], h1: H1[q], Lp: Lp[q], Tp: Tp[q], Hw: Hw[q], c: Cb[q], u: Ub[q], Fr: Fr[q], R_green: Rg[q], v0: V0[q], Kr: Kr[q] });
  }
  const row = (list) => { const o = { count: list.length }; for (const k of ["hb", "Hb", "h1", "Lp", "Tp", "Hw", "c", "u", "Fr", "R_green", "v0", "Kr", "faceDeg", "xi0"]) o[k] = median(list.map((s) => s[k])); return o; };
  let surging = 0; for (let q = 0; q < n; q += 1) if (w[q]) surging += 1;
  const summary = { H: t.H, T: t.T, yTop: I.yBerm, shoal, surging, cliff: stations.length, front: row(stations.filter((s) => s.front)), all: row(stations) };
  return { t, w, str, cliff, X, Z, HX, HZ, HB, HBW, SL, K, C, A, PH, CX, CZ, NX, NZ, Lp, Tp, H1, Hw, Cb, Ub, Fr, Rg, V0, Kr, yTop: I.yBerm, stations, summary };
}

// The page's tracker. update() writes rows 4 to 6 into the lip tracker's array (lip.data) and returns the stations
// of the line (for the debug view), or null.
export function createRockTracker() {
  const n = BREAK_RAYS;
  let version = -1, st = null;
  const held = new Float32Array(n).fill(1);
  const stats = { version: 0, stations: [], summary: null, live: 0, maxHw: 0 };
  if (typeof globalThis !== "undefined") globalThis.__rock = stats;
  function update({ B, bake, shoreU, I, lip }) {
    if (!ROCK_ON || !B || !bake || !shoreU || !I || !lip || LIP_ROWS < 7) return null;
    if (B.version !== version) {
      st = buildRock(B, bake, I); version = B.version; held.fill(1);
      stats.version = version; stats.stations = st ? st.stations : []; stats.summary = st ? st.summary : null;
      if (st) st.version = version;
    }
    const data = lip.data, R = LIP_ROWS * 4;
    if (!st) { for (let q = 0; q < n; q += 1) data.fill(0, q * R + 16, q * R + 28); return null; }
    const { str, cliff, X, Z, HB, HBW, SL, K, C, A, PH, CX, CZ, NX, NZ, Lp, Tp, Hw, Rg, V0, Kr, yTop, t } = st;
    const sw0 = shoreU.sw0, sw1 = shoreU.sw1, wW = shoreU.swell * shoreU.mix, T = t.T;
    let live = 0, maxHw = 0;
    for (let q = 0; q < n; q += 1) {
      const o = q * R + 16;
      if (!cliff[q] || !(wW > 0)) { data.fill(0, o, o + 12); data[o + 4] = -99; continue; }
      // the swell's wave at the station's break point: breakLip.js's sum, the same
      const x = X[q], z = Z[q];
      let re = 0, im = 0, vr = 0;
      for (let a = 0; a < SHORE_ARRIVALS; a += 1) for (let j = 0; j < 4; j += 1) {
        const i = (4 * SHORE_SWELL + j) * 4;
        const amp = sw0[i] * A[q * 8 + a] * wW;
        const ph = sw0[i + 1] * (sw1[i + 2 * a] * x + sw1[i + 2 * a + 1] * z) + sw0[i + 3] * PH[q * 8 + a] + sw0[i + 2] + a * (1.9 + 2.4 * j);
        re += amp * Math.cos(ph); im += amp * Math.sin(ph); vr += 0.5 * amp * amp;
      }
      const hb = HB[q], Hb = Math.max(HBW[q], 1e-3), slope = Math.max(SL[q], 0.06);
      const cap = Math.min(1, (BREAK_GAMMA * hb) / Math.max(4 * Math.sqrt(vr), 1e-4));
      const H = 2 * Math.hypot(re, im) * cap;
      let dth = Math.PI / 2 - Math.atan2(im, re);
      dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
      const hbW = hb * Math.min(1.6, H / Hb);
      const shift = Math.min(8, Math.max(-8, (hb - hbW) / slope));
      const tau = (dth / K[q] - shift) / C[q];
      // since the bore reached the cliff: the wave that last did (or the next, from 0.3 T before it does)
      let tauW = tau - Tp[q];
      tauW -= T * Math.floor((tauW + ROCK_WIN * T) / T);
      // this wave against the line's: held from the impact on
      if (tauW < 0) held[q] = Math.min(1.6, H / Hb);
      const sc = held[q], strength = str[q] * sstep(0.25, 0.6, sc);
      if (strength > 0 && tauW >= 0 && tauW < 2) { live += 1; if (Hw[q] * sc > maxHw) maxHw = Hw[q] * sc; }
      data[o] = CX[q]; data[o + 1] = CZ[q]; data[o + 2] = NX[q]; data[o + 3] = NZ[q];
      data[o + 4] = tauW; data[o + 5] = Hw[q] * sc; data[o + 6] = V0[q] * sc; data[o + 7] = strength;
      data[o + 8] = Rg[q] * sc; data[o + 9] = Lp[q]; data[o + 10] = yTop; data[o + 11] = Kr[q];
    }
    stats.live = live; stats.maxHw = maxHw;
    return st;
  }
  return { update, stats };
}
