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
//  - createRockTracker(): once a frame, for each station with a path, the time since the bore of the last wave reached
//    the path's end: tauW = tau - Tp, tau the time since that wave's crest passed its break point (the lip tracker's
//    crest phase: Z = sum a e^(i phase) of the swell's eight sines) and Tp the bore's travel time along the path (the
//    sum of dx / c). It runs from -a (the next bore: from 0.7 s before it breaks, or 0.3 T) to T - a. The wave's
//    own height scales Hw, v0, R_green and the path's heights (H / Hb of the line), held from the moment it breaks so
//    that a bore or a burst does not change under way.
//    Written into the lip tracker's array as rows 4 to 10 of a station (lipView.js uploads them with the rest):
//      row 4: the cliff point (or the waterline) x, z; the face's outward normal x, z
//      row 5: tauW, Hw, v0, strength (0: no impact here)
//      row 6: R_green, Lp (the path's length), yTop (the cliff's top), Kr
//      row 7: the path's start x, z; its heading x, z
//      row 8: Tp; metres along the line; the collapse's strength (surging stretches only); this wave's break height
//      row 9: where the bore's front is along the path at Tp / 4, Tp / 2, 3 Tp / 4 and Tp after the break (m)
//      row 10: the bore's height there (m, this wave's)
//      row 11 (stage 3, the burst: rockView.js): the jet's speed kappa v0 of this wave's impact, of the wave before's
//              (a slot holds one wave: the one before is at tauW + T); the wave before's strength, and its Hw
// Stage 2: which stations. Every breaking stretch of the line is followed in (not the surging ones alone): a
// plunging or spilling wave whose path ends on a cliff keeps its lip and roller at the break point and then hits the
// cliff as a bore like the rest (rows 4 to 6). The collapse (the whitewater from the face's foot, then the bore's
// roller across the bench: lipView.js, bvs) is the surging stretches' alone, cliff or gentle shore.
// ?rock=0: none of it (LIP_ROWS stays 4, the page is 0.12.1's). ?curl=old: never built.
import { GRAVITY } from "./gravity.js";
import { swellLim } from "./swellLimits.js";
import { wavenumber } from "./spectrum.js";
import { sandbarBed } from "./island.js";
import { SHORE_ARRIVALS, SHORE_SWELL } from "./shoreBake.js";
import { BREAK_STRIDE, BREAK_NONE, BREAK_RAYS, BREAK_GAMMA, XI_PLUNGE, XI_SPILL, CURL_DBG } from "./breakers.js";
import { LIP_ROWS, ROCK_ON } from "./breakLip.js";
import { SPRAY } from "./rockSpray.js";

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
export const ROCK_WIN = 0.3, ROCK_LEAD = 0.7;    // tauW runs from -a: a = the larger of ROCK_WIN T and Tp + ROCK_LEAD s (at most 0.85 T)
export const ROCK_SAMPLES = 4;                   // the path's samples in the texture (rows 9 and 10)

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
// Where the bore's front is along a station's path, and how high it is, tb seconds after the wave broke: straight
// between the path's samples (the roller's vertex shader, lipView.js boreFront, is the same). R: buildRock's result.
export function rockFrontAt(R, q, tb) {
  const N = ROCK_SAMPLES, u = Math.min(1, Math.max(0, tb / Math.max(R.Tp[q], 1e-3))) * N, i = Math.min(Math.floor(u), N - 1), f = u - i;
  const s0 = i === 0 ? 0 : R.PS[q * N + i - 1], H0 = i === 0 ? R.HBW[q] : R.PHH[q * N + i - 1];
  return [s0 + (R.PS[q * N + i] - s0) * f, H0 + (R.PHH[q * N + i] - H0) * f];
}
const median = (a) => { if (!a.length) return null; const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };

// The rock stations of a break line. B: detectBreakers' result; bake: the shore bake; I: the island.
// opts.shoal: ROCK_SHOAL's override (the table tool prints both).
export function buildRock(B, bake, I, opts = {}) {
  const t = B.trains.find((x) => x.id === "swell");
  if (!t || !bake.swell) return null;
  const shoal = opts.shoal === undefined ? ROCK_SHOAL : !!opts.shoal;
  const n = BREAK_RAYS, P = t.pts, S = BREAK_STRIDE, N = bake.n, nn = N * N, D = bake.depth;
  const w = new Float32Array(n), r = new Float32Array(n), xiM = new Float32Array(n), kind = new Uint8Array(n); // kind: 0 surging, 1 plunging, 2 spilling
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
    kind[q] = xiM[q] < XI_SPILL ? 2 : xiM[q] <= XI_PLUNGE ? 1 : 0; w[q] = 1;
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
  // the collapse is the surging stretches': its share eases over 4 stations either side where the kind changes
  const mC = new Float32Array(n);
  for (let q = 0; q < n; q += 1) { if (!w[q]) continue; let a = 0, m = 0; for (let j = -4; j <= 4; j += 1) { const i = (q + j + n) % n; if (!w[i]) continue; a += kind[i] === 0 ? 1 : 0; m += 1; } mC[q] = a / m; }
  const sm = (k) => { const out = new Float32Array(n); for (let q = 0; q < n; q += 1) { let acc = P[q * S + k], m = 1;
    if (w[q]) for (const dir of [-1, 1]) for (let j = 1; j <= 12; j += 1) { const a = (q + dir * j + n) % n; if (!w[a]) break; const g = Math.exp(-(j * j) / 50); acc += g * P[a * S + k]; m += g; }
    out[q] = acc / m; } return out; };
  const X = sm(0), Z = sm(1), HX = sm(5), HZ = sm(6), HB = sm(3), HBW = sm(4), SL = sm(7);
  const omega = (2 * Math.PI) / t.T;
  const A = new Float32Array(n * 8), PH = new Float32Array(n * 8), K = new Float32Array(n), C = new Float32Array(n), arc = new Float32Array(n);
  const path = new Uint8Array(n), PS = new Float32Array(n * ROCK_SAMPLES), PHH = new Float32Array(n * ROCK_SAMPLES);
  let total = 0;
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
    if (q > 0) total += Math.hypot(X[q] - X[q - 1], Z[q] - Z[q - 1]);
    arc[q] = total;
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
    CX[q] = cx; CZ[q] = cz; Lp[q] = s; path[q] = 1;
    if (slope > 1e-6) { NX[q] = -g2[0] / slope; NZ[q] = -g2[1] / slope; }
    // where the bore's run ends: at a cliff its foot (back along the path to where the bed is no steeper than 45
    // degrees), on a gentle shore the last step before the waterline
    let i = hs.length - 1, cEnd = boreOf(Math.max(hs[i], 0.02), Hs[i]).c;
    if (slope > ROCK_CLIFF) {
      while (i > 0 && grad(X[q] + hx * i * ROCK_STEP, Z[q] + hz * i * ROCK_STEP, g2) > ROCK_CLIFF) i -= 1;
      let hFoot = hs[i];
      // (a low wave's break point is on the face itself: it has not broken when it gets there. Its foot is behind it,
      // out along the path, and the wave arrives at its break height)
      if (i === 0) for (let m = 0; m >= -40; m -= 1) { const x = X[q] + hx * m * ROCK_STEP, z = Z[q] + hz * m * ROCK_STEP; hFoot = -bed(x, z); if (!(grad(x, z, g2) > ROCK_CLIFF)) break; }
      const h1 = Math.max(hFoot, 0.05), b = boreOf(h1, Hs[i]);
      cliff[q] = 1; H1[q] = h1; Hw[q] = Hs[i]; Cb[q] = b.c; Ub[q] = b.u; Fr[q] = b.Fr; cEnd = b.c;
      Rg[q] = Hs[i] + (b.u * b.u) / GRAVITY;
      V0[q] = b.u * sstep(ROCK_FR0, ROCK_FR1, b.Fr);
    }
    Tp[q] = ts[i] + Math.max(0, s - i * ROCK_STEP) / cEnd;
    // the front's place and height at equal times along the way (the roller's shader goes straight between them)
    for (let j = 1, m = 0; j <= ROCK_SAMPLES; j += 1) {
      const tj = (Tp[q] * j) / ROCK_SAMPLES;
      while (m < i && ts[m + 1] <= tj) m += 1;
      let sj, Hj;
      if (m >= i) { sj = Math.min(s, i * ROCK_STEP + (tj - ts[i]) * cEnd); Hj = Hs[i]; }
      else { const f = (tj - ts[m]) / Math.max(ts[m + 1] - ts[m], 1e-6); sj = (m + f) * ROCK_STEP; Hj = Hs[m] + (Hs[m + 1] - Hs[m]) * f; }
      PS[q * ROCK_SAMPLES + j - 1] = j === ROCK_SAMPLES ? s : sj; PHH[q * ROCK_SAMPLES + j - 1] = Hj;
    }
  }
  // the table: one row a cliff station, and the medians of the side facing the swell (within 60 degrees), and of all
  const stations = [];
  for (let q = 0; q < n; q += 1) {
    if (!cliff[q]) continue;
    const x = CX[q] - I.cx, z = CZ[q] - I.cz, l = Math.hypot(x, z) || 1;
    stations.push({ q, x: CX[q], z: CZ[q], nx: NX[q], nz: NZ[q], front: -(x * Math.cos(t.dir) + z * Math.sin(t.dir)) / l > 0.5, kind: kind[q], str: str[q], faceDeg: faceDeg[q], xi0: xiM[q],
      hb: HB[q], Hb: HBW[q], h1: H1[q], Lp: Lp[q], Tp: Tp[q], Hw: Hw[q], c: Cb[q], u: Ub[q], Fr: Fr[q], R_green: Rg[q], v0: V0[q], Kr: Kr[q] });
  }
  const row = (list) => { const o = { count: list.length }; for (const k of ["hb", "Hb", "h1", "Lp", "Tp", "Hw", "c", "u", "Fr", "R_green", "v0", "Kr", "faceDeg", "xi0"]) o[k] = median(list.map((s) => s[k])); return o; };
  let surging = 0, breaking = 0, paths = 0, collapse = 0;
  for (let q = 0; q < n; q += 1) if (w[q]) { breaking += 1; if (kind[q] === 0) surging += 1; if (path[q]) { paths += 1; if (mC[q] > 0 && str[q] > 0) collapse += 1; } }
  const fr = stations.filter((s) => s.front), kinds = (list) => [0, 1, 2].map((k) => list.filter((s) => s.kind === k).length);
  // the front's place at tauW = 0 (tb = Tp) by the shader's own rule, for three stations of the side facing the swell
  const frontCheck = [fr[0], fr[fr.length >> 1], fr[fr.length - 1]].filter(Boolean).map((s) => ({ q: s.q, Lp: s.Lp, Tp: s.Tp, front: rockFrontAt({ Tp, PS, PHH, HBW }, s.q, s.Tp)[0], frontHalfway: rockFrontAt({ Tp, PS, PHH, HBW }, s.q, 0.5 * s.Tp)[0] }));
  const summary = { H: t.H, T: t.T, yTop: I.yBerm, shoal, breaking, surging, paths, collapse, cliff: stations.length, cliffKinds: kinds(stations), frontKinds: kinds(fr), front: row(fr), all: row(stations), frontCheck };
  return { t, w, str, mC, kind, path, arc, PS, PHH, cliff, X, Z, HX, HZ, HB, HBW, SL, K, C, A, PH, CX, CZ, NX, NZ, Lp, Tp, H1, Hw, Cb, Ub, Fr, Rg, V0, Kr, yTop: I.yBerm, stations, summary };
}

// The page's tracker. update() writes rows 4 to 6 into the lip tracker's array (lip.data) and returns the stations
// of the line (for the debug view), or null.
// Stage 4: the mesh the run-up sheet, the overtopping and the backwash's foam are drawn on (rockSheet.js). For every
// cliff station and SHEET_SUB slices to the next: a line through the cliff's waterline along the face's normal,
//   SHEET_NB points out over the bench (on still water, to 1.1 path lengths, at most 16 m),
//   SHEET_NF up the face from just under the water to the crown's edge (on the bed, 6 cm out from it),
//   SHEET_NC over the crown, 4 m in from the edge (on the bed).
// A vertex: x, y, z, the station (q + slice / SHEET_SUB), the part (0 bench, 1 face, 2 crown), its measure (metres
// out from the waterline; height above still water; metres in from the edge), metres along the line, metres to the
// nearer end of its stretch of cliff (the sheet tapers there).
export const SHEET_SUB = 4, SHEET_NB = 24, SHEET_NF = 24, SHEET_NC = 8, SHEET_NS = SHEET_NB + SHEET_NF + SHEET_NC, SHEET_V = 8;
export const ROCK_SHEET_ON = ROCK_ON && Q.get("rocksheet") !== "0";
export function buildRockSheet(R, D, I) {
  const n = BREAK_RAYS, out = new Float32Array(n * SHEET_SUB * SHEET_NS * SHEET_V);
  const bed = (x, z) => sandbarBed(x, z, D, I), yTop = R.yTop;
  // metres along the cliff to the nearer end of the stretch (a station that is no cliff, or a gap of 4 m)
  const end = new Float32Array(n).fill(1e3), gap = (a, b) => Math.hypot(R.CX[b] - R.CX[a], R.CZ[b] - R.CZ[a]);
  for (let pass = 0; pass < 2; pass += 1) for (let i = 0; i < 2 * n; i += 1) {
    const q = pass ? (2 * n - 1 - i) % n : i % n, p = pass ? (q + 1) % n : (q + n - 1) % n;
    if (!R.cliff[q]) { end[q] = 0; continue; }
    const g = R.cliff[p] ? gap(p, q) : 9; end[q] = g > 4 ? 0 : Math.min(end[q], end[p] + g);
  }
  for (let q = 0; q < n; q += 1) {
    const q1 = (q + 1) % n, pair = R.cliff[q] && R.cliff[q1] && Math.hypot(R.CX[q1] - R.CX[q], R.CZ[q1] - R.CZ[q]) < 4;
    for (let k = 0; k < SHEET_SUB; k += 1) {
      const t = k / SHEET_SUB, o0 = (q * SHEET_SUB + k) * SHEET_NS * SHEET_V, qf = q + t;
      for (let j = 0; j < SHEET_NS; j += 1) { out[o0 + j * SHEET_V + 3] = qf; out[o0 + j * SHEET_V + 4] = -1; }   // (part -1: no line here)
      if (!R.cliff[q]) continue;
      const u = pair ? t : 0;
      let nx = R.NX[q] + (R.NX[q1] - R.NX[q]) * u, nz = R.NZ[q] + (R.NZ[q1] - R.NZ[q]) * u; const nl = Math.hypot(nx, nz) || 1; nx /= nl; nz /= nl;
      let wx = R.CX[q] + (R.CX[q1] - R.CX[q]) * u, wz = R.CZ[q] + (R.CZ[q1] - R.CZ[q]) * u;
      // the waterline on this line (the straight piece between two stations' points is a little off it)
      if (u > 0 && bed(wx + nx, wz + nz) < 0 && bed(wx - nx, wz - nz) > 0) { let lo = -1, hi = 1; for (let it = 0; it < 12; it += 1) { const m = 0.5 * (lo + hi); if (bed(wx - nx * m, wz - nz * m) < 0) lo = m; else hi = m; } const m = 0.5 * (lo + hi); wx -= nx * m; wz -= nz * m; }
      // the crown's edge: in from the waterline to where the bed has come up to the top (or has levelled off)
      let xe = 4, yPrev = 0;
      for (let x = 0.05; x < 4; x += 0.05) { const y = bed(wx - nx * x, wz - nz * x); if (y >= yTop - 0.05 || (y > 0.5 * yTop && y - yPrev < 0.025)) { xe = x; break; } yPrev = y; }
      const arc = R.arc[q] + (pair ? (R.arc[q1] - R.arc[q]) * t : 0), Lb = Math.min(16, 1.1 * Math.max(R.Lp[q], 3));
      const dEnd = pair ? end[q] + (end[q1] - end[q]) * t : end[q];
      const put = (j, x, y, z, part, m) => { const o = o0 + j * SHEET_V; out[o] = x; out[o + 1] = y; out[o + 2] = z; out[o + 4] = part; out[o + 5] = m; out[o + 6] = arc; out[o + 7] = dEnd; };
      for (let j = 0; j < SHEET_NB; j += 1) { const d = Lb * Math.pow(j / (SHEET_NB - 1), 1.3); put(j, wx + nx * d, 0.03, wz + nz * d, 0, d); }
      for (let j = 0; j < SHEET_NF; j += 1) { const x = -0.3 + ((xe + 0.3) * j) / (SHEET_NF - 1), y = bed(wx - nx * x, wz - nz * x); put(SHEET_NB + j, wx - nx * (x - 0.06), y + 0.02, wz - nz * (x - 0.06), 1, y); }
      for (let j = 0; j < SHEET_NC; j += 1) { const e = 4 * Math.pow(j / (SHEET_NC - 1), 1.5), x = xe + e; put(SHEET_NB + SHEET_NF + j, wx - nx * x, bed(wx - nx * x, wz - nz * x) + 0.04, wz - nz * x, 2, e); }
    }
  }
  return out;
}

export function createRockTracker() {
  const n = BREAK_RAYS;
  let version = -1, st = null;
  const held = new Float32Array(n).fill(1), last = new Float32Array(n).fill(-99), arrivals = {};
  // the impact's own draw of kappa, the last wave's jet, strength and Hw (kept when the slot turns to the next wave)
  const kap = new Float32Array(n).fill(SPRAY.KAPPA), cur = new Float32Array(n * 3), prev = new Float32Array(n * 3);
  // One draw of the jet's factor an impact: the same along some metres of cliff (a noise along the line, in cells
  // 3 to 8 m long: the length and where the cells lie drawn anew each wave), another for each wave: some stretches
  // throw a tall plume and others a low splash, and not the same ones next time. Near enough normal: three hashes' sum.
  const h1 = (x) => { const v = Math.sin(x * 12.9898 + 78.233) * 43758.5453; return v - Math.floor(v); };
  const gaussAt = (cell, wave) => 2 * (h1(cell * 1.31 + wave * 7.77) + h1(cell * 2.17 + wave * 3.31 + 5) + h1(cell * 0.73 + wave * 11.3 + 9) - 1.5);
  const kappaAt = (arcM, wave) => { const x = arcM / (SPRAY.CELL[0] + (SPRAY.CELL[1] - SPRAY.CELL[0]) * h1(wave * 5.13 + 2)) + 17 * h1(wave * 3.71 + 4), i = Math.floor(x), f = x - i, u = f * f * (3 - 2 * f); return SPRAY.KAPPA * Math.exp(SPRAY.SIGMA_IMPACT * (gaussAt(i, wave) * (1 - u) + gaussAt(i + 1, wave) * u)); };
  const stats = { version: 0, stations: [], summary: null, live: 0, maxHw: 0, arrivals };
  if (typeof globalThis !== "undefined") globalThis.__rock = stats;
  function update({ B, bake, shoreU, I, lip, time = 0 }) {
    if (!ROCK_ON || !B || !bake || !shoreU || !I || !lip || LIP_ROWS < 12) return null;
    if (B.version !== version) {
      st = buildRock(B, bake, I); version = B.version; held.fill(1); last.fill(-99); kap.fill(SPRAY.KAPPA); cur.fill(0); prev.fill(0);
      stats.version = version; stats.stations = st ? st.stations : []; stats.summary = st ? st.summary : null;
      if (st) { st.version = version; st.sheet = ROCK_SHEET_ON ? buildRockSheet(st, bake.depth, I) : null; }
    }
    const data = lip.data, R = LIP_ROWS * 4, RW = R - 16;
    if (!st) { for (let q = 0; q < n; q += 1) data.fill(0, q * R + 16, q * R + R); return null; }
    const { str, mC, path, arc, PS, PHH, cliff, X, Z, HX, HZ, HB, HBW, SL, K, C, A, PH, CX, CZ, NX, NZ, Lp, Tp, Hw, Rg, V0, Kr, yTop, t } = st;
    const sw0 = shoreU.sw0, sw1 = shoreU.sw1, wW = shoreU.swell * shoreU.mix, T = t.T;
    let live = 0, maxHw = 0;
    for (let q = 0; q < n; q += 1) {
      const o = q * R + 16;
      if (!path[q] || !(wW > 0)) { data.fill(0, o, o + RW); data[o + 4] = -99; last[q] = -99; continue; }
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
      const cap = swellLim(hb, 4 * Math.sqrt(vr));   // (brief 22: the drawn clamp's profile)
      const H = 2 * Math.hypot(re, im) * cap;
      let dth = Math.PI / 2 - Math.atan2(im, re);
      dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
      const hbW = hb * Math.min(1.6, H / Hb);
      const shift = Math.min(8, Math.max(-8, (hb - hbW) / slope));
      const tau = (dth / K[q] - shift) / C[q];
      // since the bore reached the path's end: the wave that last did, or the next one from a little before it breaks
      const lead = Math.min(Math.max(ROCK_WIN * T, Tp[q] + ROCK_LEAD), 0.85 * T);
      let tauW = tau - Tp[q];
      tauW -= T * Math.floor((tauW + lead) / T);
      // this wave against the line's: held from when it breaks
      // (the slot has turned to the next wave: what it held is the wave before's now)
      if (last[q] > -90 && tauW < last[q] - 0.5 * T) { prev[q * 3] = cur[q * 3]; prev[q * 3 + 1] = cur[q * 3 + 1]; prev[q * 3 + 2] = cur[q * 3 + 2]; }
      if (tauW + Tp[q] < 0) { held[q] = Math.min(1.6, H / Hb); kap[q] = kappaAt(arc[q], Math.round((time - tauW) / T)); }
      const sc = held[q], big = sstep(0.25, 0.6, sc), strength = cliff[q] ? str[q] * big : 0;
      if (strength > 0 && tauW >= 0 && tauW < 2) { live += 1; if (Hw[q] * sc > maxHw) maxHw = Hw[q] * sc; }
      // (the gate's check: the front's place by the shader's rule on the frame the clock passes 0)
      if (cliff[q] && last[q] < 0 && tauW >= 0 && tauW - last[q] < 0.5) arrivals[q] = { q, tauW, front: rockFrontAt(st, q, tauW + Tp[q])[0], frontBefore: rockFrontAt(st, q, last[q] + Tp[q])[0], tauWBefore: last[q], Lp: Lp[q] };
      last[q] = tauW;
      cur[q * 3] = kap[q] * V0[q] * sc; cur[q * 3 + 1] = strength; cur[q * 3 + 2] = Hw[q] * sc;
      data[o] = CX[q]; data[o + 1] = CZ[q]; data[o + 2] = NX[q]; data[o + 3] = NZ[q];
      data[o + 4] = tauW; data[o + 5] = Hw[q] * sc; data[o + 6] = V0[q] * sc; data[o + 7] = strength;
      data[o + 8] = Rg[q] * sc; data[o + 9] = Lp[q]; data[o + 10] = yTop; data[o + 11] = Kr[q];
      data[o + 12] = x; data[o + 13] = z; data[o + 14] = HX[q]; data[o + 15] = HZ[q];
      data[o + 28] = cur[q * 3]; data[o + 29] = prev[q * 3]; data[o + 30] = prev[q * 3 + 1]; data[o + 31] = prev[q * 3 + 2];
      data[o + 16] = Tp[q]; data[o + 17] = arc[q]; data[o + 18] = str[q] * mC[q] * big; data[o + 19] = Hb * sc;
      for (let j = 0; j < ROCK_SAMPLES; j += 1) { data[o + 20 + j] = PS[q * ROCK_SAMPLES + j]; data[o + 24 + j] = PHH[q * ROCK_SAMPLES + j] * sc; }
    }
    stats.live = live; stats.maxHw = maxHw;
    { const fc = st.summary.frontCheck[1]; stats.frontTauW = fc ? data[fc.q * R + 20] : null; } // the clock of the middle station of the facing side (probes)
    return st;
  }
  return { update, stats };
}
