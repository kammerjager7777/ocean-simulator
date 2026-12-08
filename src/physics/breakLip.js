// 0.12 #66, stage 2 (#113): the plunging breaker. Where the swell's break line (breakers.js) is plunging, each wave
// that crosses it steepens, stands, throws a lip and comes down. A heightfield can do none of that, so the breaking
// crest is its own piece of geometry (lipView.js) swept along the break line, and the sea's sheet is reshaped under
// and round it (fftView.js, breakerMove). This module is the part both share:
//
//  - createLipTracker(): once a frame, for each of the break line's 720 stations, where the swell's crest is and how
//    far through its break it is. The swell the shore layer draws at a station is eight sines (four components, two
//    arrivals: shoreWaves.js). Their sum as a complex number Z = sum a e^(i phase) is the local wave: |Z| its
//    amplitude (so a wave in the high part of a group is higher than one in the low part), arg Z its phase, and the
//    crest is (pi/2 - arg Z) / k along the wave's heading from the station. A wave higher than the line's (which was
//    found for the swell's significant height) breaks earlier, in deeper water; a lower one later: its own break
//    point is shifted along the heading by the difference in break depth over the bed's slope.
//  - LIP_SHAPE_GLSL: the breaking crest's cross-section in the vertical plane along the heading, as a function of
//    the wave's height H, the time tau since its crest passed its break point, and its wavenumber and speed.
//      before (tau < 0): from where the water is 1.8 times as deep as at the break point (LIP_BUILD_DEPTH; so over
//      a few metres of a steep reef's face, tens of a gentle beach's) the crest peaks (to 0.75 H above still water, from the linear sheet's
//      0.5 H), the trough in front of it flattens (to 0.2 H under still water) and the face between them steepens to
//      vertical: the shape of a shoaled wave at its break point.
//      after: the lip leaves the crest at 1.45 of the wave's speed and falls under gravity (each bit of it a
//      projectile, so the sheet is a parabola's arc, thinning to its edge), the face under it hollows back, and
//      the lip lands on the trough at aL = the fall time from the crest: with the crest's own travel in that time
//      the plunge distance is 2 to 3 breaker heights, as measured (Galvin 1969). Then the whole shape folds back
//      into the sheet over about a second (the whitewater that follows is stage 3, #114).
// Only stations whose breaker is plunging by its Iribarren number carry any of it: a collapsing or surging stretch
// gets no barrel, a spilling one no lip. ?curl=old: none of it.
import { GRAVITY } from "./gravity.js";
import { swellLim } from "./swellLimits.js";
import { wavenumber } from "./spectrum.js";
import { SHORE_ARRIVALS, SHORE_SWELL } from "./shoreBake.js";
import { BREAK_STRIDE, BREAK_NONE, BREAK_RAYS, BREAK_GAMMA, CURL_ON, XI_SPILL, XI_PLUNGE } from "./breakers.js";

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const num = (name, d) => { const v = Q.get(name); const x = Number(v); return v !== null && v !== "" && Number.isFinite(x) ? x : d; };
// The breaker layer is drawn (the island and its shore layer on, not ?curl=old; ?lip=0 leaves the detection only).
export const LIP_ON = CURL_ON && Q.get("island") === "1" && Q.get("shore") !== "0" && Q.get("lip") !== "0";
// 0.13 #129: breakRock.js writes rows 4 to 11 (the rock stations, their bores' paths, the impacts' jets). ?rock=0: none, 4 rows, the page as 0.12.1.
export const ROCK_ON = LIP_ON && Q.get("rock") !== "0";
// (brief 15, #156/#159) ?breakbore=1: once a wave has broken (tau > 0) its crest goes on at a bore's speed,
// sqrt(g (h_b + H)) at its own break depth, not the linear c: the speed of the broken wave (NOTES-13: FLIP's broken wave
// ran at 6.7-7.8 m/s, sqrt(g (h_b + H)) = 6.9, against the tracker's 5.3). The speed rises from c to it over the lip's
// fall time (smoothstep), so the crest does not jump. Everything placed from the station's crest (the sheet's breaker,
// the lip, its whitewater, a FLIP box's tracker) moves with it. Values in (0, 1.5] scale the extra speed; 0: off.
// (brief 19, Michael 10:35 PM) with the box's water on (?flip=1) the drawn wave goes on at bore speed after its break
// (breakbore 1) and its crest moves onto the front face (breakfront 4, below), so it and the box's wave line up; with flip
// off both stay 0. Either given in the address wins (breakbore=0&breakfront=0: the old path under flip=1).
const FLIP_PAGE = Q.get("flip") === "1";
export const BREAK_BORE = Math.min(1.5, Math.max(0, num("breakbore", FLIP_PAGE ? 1 : 0)));
// (brief 15) ?breakfront=k (0 off): NOTES-13 decision 1a's other half, the breaker on the front face. As a wave steepens to
// its break (tau from -Tb to 0) its crest moves forward onto what was the linear front face, by k wave heights (smoothstep),
// and stays there: a shoaling wave's crest runs ahead of the linear one (FLIP's by 5-8 m, NOTES-13 entry 7).
export const BREAK_FRONT = Math.min(6, Math.max(0, num("breakfront", FLIP_PAGE ? 4 : 0)));   // (brief 19: 4 under ?flip=1)
export const LIP_ROWS = ROCK_ON ? 12 : 4; // texel rows a station (lipView.js uploads them as they are)
export const LIP_JET = 1.45;          // the lip's speed as it leaves the crest, in wave speeds (0.45 c faster than the crest)
export const LIP_UP = 0.11;           // and its upward speed then, in wave speeds (the crest is still rising)
export const LIP_CREST = 0.25;        // how much higher than the linear sheet the breaking crest stands, in wave heights
export const LIP_TROUGH = 0.2;        // the trough in front of it, wave heights under still water
export const LIP_BUILD = 2.5;         // the wave steepens over at least this many wave heights of travel before it breaks ...
export const LIP_BUILD_DEPTH = 0.8;   // ... and from where the water is this much deeper than at its break point, in break depths
export const LIP_FRONT = 2.5;         // the piece reaches this many wave heights in front of the crest ...
export const LIP_BACK = 1.6;          // ... and behind it (plus the sea mesh's own cells: uLipCell)
// The fall time of the lip from the breaking crest to the trough (s): yc - yt = (0.5 + LIP_CREST + LIP_TROUGH) H
// less half the lip's own thickness, with the upward start.
export function lipLandTime(H, c) {
  const vu = LIP_UP * c, drop = (0.5 + LIP_CREST + LIP_TROUGH - 0.07) * H;
  return (vu + Math.sqrt(vu * vu + 2 * GRAVITY * drop)) / GRAVITY;
}

// Brief 25 (#159): the tracker's crest is solved on the drawn swell itself, not extrapolated. The linear crest, (pi / 2 -
// theta) / k(hb) from the break station, leaves the station's phase at the wavenumber of the break depth over up to half a
// wavelength. On the 500 m beach's long, gentle approach that put the tracker's crest 7-12 m ahead of the drawn sea's
// (and its tau about 1 s early). With it on, the same swell sum the sea shader draws (shoreMod) is evaluated along the
// heading, the bake's phase and height read along it, and the crest found where theta = pi / 2 (secant steps from the
// linear guess). ?breakcrest=1 on, 0 off; by default on where the sea is larger than 300 m, so the 250 m sea is as
// before.
const CREST_Q = Q.get("breakcrest");
const CREST_S0 = -32, CREST_DS = 1, CREST_NS = 49;   // samples along the heading: -32 .. +16 m from the station
export function lipCrestSolve(size) { return CREST_Q === "1" ? true : CREST_Q === "0" ? false : Number(size) > 300; }

export function createLipTracker() {
  const n = BREAK_RAYS;
  const data = new Float32Array(n * LIP_ROWS * 4);
  const extra = new Float32Array(n);   // (brief 15) each station's crest moved on past the linear one (breakfront + breakbore, m)
  let version = -1, st = null;
  const stats = { stations: 0, live: 0, maxH: 0, plunging: 0, spilling: 0 };
  const jump = new Uint8Array(n), ease = new Float32Array(n).fill(1);
  if (typeof globalThis !== "undefined") globalThis.__lip = stats;

  // The stations of a break line: built when the line changes.
  function build(B, bake, I) {
    const t = B.trains.find((x) => x.id === "swell");
    if (!t || !bake.swell) return null;
    const P = t.pts, S = BREAK_STRIDE, nn = bake.n * bake.n, N = bake.n;
    // ty: 1 a plunging stretch (the lip and the barrel), 2 a spilling one (whitewater down the face, #114); w: either
    const w = new Float32Array(n), r = new Float32Array(n), ty = new Uint8Array(n);
    for (let q = 0; q < n; q += 1) r[q] = P[q * S + 11];
    // a step of the line from one break zone to another (an outer bar; an arrival's cut line) ends a stretch
    const step = (a, b) => Math.abs(r[a] - r[b]) > 1.5 + 6 * ((2 * Math.PI) / n) * Math.max(r[a], r[b]);
    // The type of a stretch, not of one ray. The rays are half a degree apart (0.6 m of the 250 m island's reef edge)
    // and each has the bed's own bumps in its slope; a crest breaks as one over many of them. So the Iribarren number
    // is taken over 6 stations either side along the same line (the median: one odd ray says nothing).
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
      const xi = med[med.length >> 1];
      ty[q] = xi < XI_SPILL ? 2 : xi <= XI_PLUNGE ? 1 : 0; w[q] = ty[q] ? 1 : 0;
    }
    for (let q = 0; q < n; q += 1) if (step(q, (q + 1) % n)) { w[q] = 0; w[(q + 1) % n] = 0; }
    // a stretch shorter than 8 stations (about 5 m of the 250 m island's reef edge) is no breaker of its own
    for (let q = 0; q < n; q += 1) {
      if (!w[q] || w[(q - 1 + n) % n]) continue;
      let len = 0; while (len < n && w[(q + len) % n]) len += 1;
      if (len < 8) for (let k = 0; k < len; k += 1) w[(q + k) % n] = 0;
    }
    // the strength eases in over 6 stations from each end of a stretch (the lip tapers out, it does not stop)
    const str = new Float32Array(n);
    for (let q = 0; q < n; q += 1) {
      if (!w[q]) continue;
      let d = 7;
      for (let k = 1; k <= 6; k += 1) if (!w[(q + k) % n] || !w[(q - k + n) % n]) { d = k; break; }
      const u = Math.min(1, (d - 0.5) / 6); str[q] = u * u * (3 - 2 * u);
    }
    // where a stretch goes from plunging to spilling the one eases out as the other eases in, over 4 stations either side
    const share = (kind) => { const out = new Float32Array(n); for (let q = 0; q < n; q += 1) { if (!w[q]) continue; let a = 0, m = 0; for (let j = -4; j <= 4; j += 1) { const i = (q + j + n) % n; if (!w[i]) continue; a += ty[i] === kind ? 1 : 0; m += 1; } out[q] = a / m; } return out; };
    const mP = share(1), mS = share(2);
    // The line, the heading and the bed under it, smoothed along the stretch (a Gaussian, sigma 5 stations: 3 m
    // there, a tenth of the swell's length). The ray-by-ray line follows every bump of the reef's edge, some metres
    // in and out every few metres along; a crest does not break bump by bump (each piece on its own clock, the lip
    // in pieces), it breaks where the depth under a good width of it has come up to its height.
    const sm = (k) => { const out = new Float32Array(n); for (let q = 0; q < n; q += 1) { let acc = P[q * S + k], m = 1;
      if (w[q]) for (const dir of [-1, 1]) for (let j = 1; j <= 12; j += 1) { const a = (q + dir * j + n) % n; if (!w[a]) break; const g = Math.exp(-(j * j) / 50); acc += g * P[a * S + k]; m += g; }
      out[q] = acc / m; } return out; };
    const X = sm(0), Z = sm(1), HX = sm(5), HZ = sm(6), HB = sm(3), HBW = sm(4), SL = sm(7);
    const omega = (2 * Math.PI) / t.T;
    const A = new Float32Array(n * 8), PH = new Float32Array(n * 8), K = new Float32Array(n), C = new Float32Array(n), arc = new Float32Array(n);
    const tileAt = (tile, c, ch) => bake.tiles[((tile * nn) + c) * 4 + ch];
    let total = 0;
    for (let q = 0; q < n; q += 1) {
      const o = q * S, hl = Math.hypot(HX[q], HZ[q]) || 1; HX[q] /= hl; HZ[q] /= hl;
      K[q] = wavenumber(omega, Math.max(HB[q], 0.3), GRAVITY); C[q] = omega / K[q];
      if (q > 0) total += Math.hypot(X[q] - X[q - 1], Z[q] - Z[q - 1]);
      arc[q] = total;
      // the bake's phase and height at the station, bilinear (the shader's shoreTile)
      const u = Math.min(N - 1.001, Math.max(0, ((X[q] - I.mapOriginX) / I.mapSpan) * N - 0.5)), v = Math.min(N - 1.001, Math.max(0, ((Z[q] - I.mapOriginZ) / I.mapSpan) * N - 0.5));
      const i = Math.floor(u), j = Math.floor(v), tx = u - i, tz = v - j, c0 = j * N + i;
      const bil = (tile, ch) => (tileAt(tile, c0, ch) * (1 - tx) + tileAt(tile, c0 + 1, ch) * tx) * (1 - tz) + (tileAt(tile, c0 + N, ch) * (1 - tx) + tileAt(tile, c0 + N + 1, ch) * tx) * tz;
      for (let a = 0; a < SHORE_ARRIVALS; a += 1) {
        const tile = SHORE_SWELL * SHORE_ARRIVALS + a;
        A[q * 8 + a] = bil(tile, 1); PH[q * 8 + a] = bil(tile, 0); // per arrival: the height's share, the bake's psi
      }
    }
    // (brief 25) the bake's height share and phase along each working station's heading (lipCrestSolve)
    let AS = null, PS = null;
    if (lipCrestSolve(I.size)) {
      AS = new Float32Array(n * CREST_NS * 2); PS = new Float32Array(n * CREST_NS * 2);
      for (let q = 0; q < n; q += 1) {
        if (!(str[q] > 0)) continue;
        for (let k = 0; k < CREST_NS; k += 1) {
          const sx = X[q] + HX[q] * (CREST_S0 + k * CREST_DS), sz = Z[q] + HZ[q] * (CREST_S0 + k * CREST_DS);
          const u = Math.min(N - 1.001, Math.max(0, ((sx - I.mapOriginX) / I.mapSpan) * N - 0.5)), v = Math.min(N - 1.001, Math.max(0, ((sz - I.mapOriginZ) / I.mapSpan) * N - 0.5));
          const i = Math.floor(u), j = Math.floor(v), tx = u - i, tz = v - j, c0 = j * N + i;
          const bil = (tile, ch) => (tileAt(tile, c0, ch) * (1 - tx) + tileAt(tile, c0 + 1, ch) * tx) * (1 - tz) + (tileAt(tile, c0 + N, ch) * (1 - tx) + tileAt(tile, c0 + N + 1, ch) * tx) * tz;
          for (let a = 0; a < Math.min(2, SHORE_ARRIVALS); a += 1) { const tile = SHORE_SWELL * SHORE_ARRIVALS + a, o = (q * CREST_NS + k) * 2 + a; AS[o] = bil(tile, 1); PS[o] = bil(tile, 0); }
        }
      }
    }
    return { t, P, w, str, mP, mS, X, Z, HX, HZ, HB, HBW, SL, K, C, arc, A, PH, omega, AS, PS };
  }

  // Once a frame. B: the break lines (breakers.js); bake, shoreU: the shore layer's bake and this frame's components
  // (shoreWaves.js); I: the island. Returns { data, n, rows, version-free: the same array every frame } or null.
  function update({ B, bake, shoreU, I }) {
    if (!LIP_ON || !B || !bake || !shoreU || !I) return null;
    if (B.version !== version) { st = build(B, bake, I); version = B.version; }
    if (!st) return null;
    const { P, str, mP, mS, X, Z, HX, HZ, HB, HBW, SL, K, C, arc, A, PH, AS, PS } = st, S = BREAK_STRIDE;
    const sw0 = shoreU.sw0, sw1 = shoreU.sw1, wW = shoreU.swell * shoreU.mix;
    let live = 0, maxH = 0, stations = 0;
    for (let q = 0; q < n; q += 1) {
      const o = q * LIP_ROWS * 4, x = X[q], z = Z[q];
      let H = 0, tau = -99, d = 0, strength = 0, aL = 1, Tb = 1; extra[q] = 0;
      if (str[q] > 0 && wW > 0) {
        stations += 1;
        // Z = sum over the swell band's four components and two arrivals of amp e^(i phase): shoreMod's terms
        let re = 0, im = 0, vr = 0;
        for (let a = 0; a < SHORE_ARRIVALS; a += 1) for (let j = 0; j < 4; j += 1) {
          const i = (4 * SHORE_SWELL + j) * 4;
          const amp = sw0[i] * A[q * 8 + a] * wW;
          const ph = sw0[i + 1] * (sw1[i + 2 * a] * x + sw1[i + 2 * a + 1] * z) + sw0[i + 3] * PH[q * 8 + a] + sw0[i + 2] + a * (1.9 + 2.4 * j);
          re += amp * Math.cos(ph); im += amp * Math.sin(ph); vr += 0.5 * amp * amp;
        }
        const hb = HB[q], Hb = HBW[q], slope = Math.max(SL[q], 0.06);
        // the layer's own height cap (shoreMod: Hs at most 0.78 of the depth)
        const cap = swellLim(hb, 4 * Math.sqrt(vr));   // (brief 22: the drawn clamp's profile)
        H = 2 * Math.hypot(re, im) * cap;
        // sin(theta) is the height: the crest is where theta = pi / 2, (pi / 2 - theta) / k further along the heading
        let dth = Math.PI / 2 - Math.atan2(im, re);
        dth -= 2 * Math.PI * Math.round(dth / (2 * Math.PI));
        d = dth / K[q];
        if (AS) {
          // (brief 25) theta of the drawn swell sum at s m along the heading (the bake read along it, linearly)
          const thAt = (sv) => {
            const f = Math.min(CREST_NS - 1.001, Math.max(0, (sv - CREST_S0) / CREST_DS)), k0 = Math.floor(f), tf = f - k0;
            const px = x + HX[q] * sv, pz = z + HZ[q] * sv;
            let r2 = 0, i2 = 0;
            for (let a = 0; a < Math.min(2, SHORE_ARRIVALS); a += 1) {
              const o0 = (q * CREST_NS + k0) * 2 + a, o1 = o0 + 2, Aa = AS[o0] * (1 - tf) + AS[o1] * tf, Pa = PS[o0] * (1 - tf) + PS[o1] * tf;
              for (let j = 0; j < 4; j += 1) {
                const i = (4 * SHORE_SWELL + j) * 4, amp = sw0[i] * Aa * wW;
                const ph = sw0[i + 1] * (sw1[i + 2 * a] * px + sw1[i + 2 * a + 1] * pz) + sw0[i + 3] * Pa + sw0[i + 2] + a * (1.9 + 2.4 * j);
                r2 += amp * Math.cos(ph); i2 += amp * Math.sin(ph);
              }
            }
            return Math.atan2(i2, r2);
          };
          const wrap = (v) => v - 2 * Math.PI * Math.round(v / (2 * Math.PI));
          let sv = d;
          for (let it = 0; it < 4; it += 1) {
            const th = thAt(sv), g = wrap(thAt(sv + 0.5) - thAt(sv - 0.5));
            const step = wrap(Math.PI / 2 - th) / Math.max(g, 0.25 * K[q]);
            sv = Math.min(CREST_S0 + (CREST_NS - 1) * CREST_DS - 0.5, Math.max(CREST_S0 + 0.5, sv + Math.max(-12, Math.min(12, step))));
            if (Math.abs(step) < 0.02) break;
          }
          if (Math.abs(wrap(Math.PI / 2 - thAt(sv))) < 0.2) d = sv;
        }
        // this wave's own break point: at the depth where its height is 0.78 of it, along the heading
        const hbW = hb * Math.min(1.6, H / Math.max(Hb, 1e-3));
        const shift = Math.min(8, Math.max(-8, (hb - hbW) / slope));
        tau = (d - shift) / C[q];
        aL = lipLandTime(H, C[q]);
        // the time the wave takes to steepen: its travel up the slope from LIP_BUILD_DEPTH deeper, at most 0.4 of its length
        Tb = Math.min((0.4 * 2 * Math.PI) / K[q], Math.max(LIP_BUILD * H, (LIP_BUILD_DEPTH * hbW) / slope)) / C[q];
        const dLin = d;
        if (BREAK_FRONT > 0 && tau > -Tb) { const u = Math.min(1, (tau + Tb) / Tb); d += BREAK_FRONT * H * u * u * (3 - 2 * u); }
        if (BREAK_BORE > 0 && tau > 0) {
          // the extra travel since the break: (cb - c) times the integral of the speed's ramp, smoothstep over aL
          const cb = Math.sqrt(GRAVITY * (hbW + H)), Tr = Math.max(aL, 0.2), u = Math.min(1, tau / Tr);
          const ramp = tau < Tr ? Tr * (u * u * u - 0.5 * u * u * u * u) : 0.5 * Tr + (tau - Tr);
          d += BREAK_BORE * Math.max(0, cb - C[q]) * ramp;
        }
        extra[q] = d - dLin;
        const big = Math.min(1, Math.max(0, (H / Math.max(Hb, 1e-3) - 0.55) / 0.25));
        strength = str[q] * big * big * (3 - 2 * big);
        if (strength > 0 && tau > -Tb && tau < aL + 1.5) { live += 1; if (H > maxH) maxH = H; }
      }
      data[o] = x; data[o + 1] = z; data[o + 2] = HX[q]; data[o + 3] = HZ[q];
      data[o + 4] = d; data[o + 5] = H; data[o + 6] = tau; data[o + 7] = strength * mP[q];
      data[o + 8] = K[q]; data[o + 9] = C[q]; data[o + 10] = HB[q]; data[o + 11] = aL;
      data[o + 12] = arc[q]; data[o + 13] = P[q * S + 11]; data[o + 14] = Tb; data[o + 15] = strength * mS[q];
    }
    const R = LIP_ROWS * 4; // a station's floats
    // where the next station's crest is another wave (half a length away) the breaker has an end: it tapers out
    // over 5 stations either side, as at the ends of a stretch
    for (let q = 0; q < n; q += 1) {
      const o = q * R, o1 = ((q + 1) % n) * R;
      jump[q] = data[o + 7] + data[o + 15] > 0 && data[o1 + 7] + data[o1 + 15] > 0 && Math.abs(data[o + 4] - data[o1 + 4]) > 2.5 ? 1 : 0;
    }
    for (let q = 0; q < n; q += 1) {
      if (!jump[q]) continue;
      for (let j = -4; j <= 5; j += 1) { const a = (q + j + n) % n, dist = j <= 0 ? -j : j - 1, u = dist / 5; ease[a] = Math.min(ease[a], u * u * (3 - 2 * u)); }
    }
    for (let q = 0; q < n; q += 1) { if (ease[q] < 1) { data[q * R + 7] *= ease[q]; data[q * R + 15] *= ease[q]; ease[q] = 1; } }
    stats.stations = stations; stats.live = live; stats.maxH = maxH;
    { let a = 0, b = 0; for (let q = 0; q < n; q += 1) { if (data[q * R + 7] > 0) a += 1; if (data[q * R + 15] > 0) b += 1; } stats.plunging = a; stats.spilling = b; }
    return { data, n, rows: LIP_ROWS, cx: I.cx, cz: I.cz, extra };
  }
  return { update, stats };
}

// The cross-section, shared by the breaker's own mesh and the sea's sheet. All lengths in metres, xi along the
// heading from the crest, y above still water.
//   lipB(H, tau, Tb, aL): 0 the linear sheet .. 1 the wave at its break point (and back to 0 after it has landed)
//   lipW(b): how far the sea's own sheet has stood its face up and got out from under the breaker's skin (0..1)
//   lipSea(xi, ...): what the sea's sheet is moved by at xi: (along the heading, up). Up to lipW's start the sheet
//     alone is the steepening wave (the peaked crest, the face, the flattened trough: a heightfield still can);
//     from there it drops to the trough's level under the skin (the flat water under the barrel).
//   lipSection(part, f, ...): a point of the breaker's skin, (xi, y). part 0 the cap behind the crest, 1 the
//     lip's outer side, 2 its inner side (the roof of the barrel), 3 the face, 4 the trough in front; f 0..1.
export const LIP_SHAPE_GLSL = `
const float LIP_G = ${GRAVITY.toFixed(4)};
float lipB(float H, float tau, float Tb, float aL) {
  return smoothstep(-Tb, 0.0, tau) * (1.0 - smoothstep(2.0 * aL + 0.25, 2.0 * aL + 1.3, tau));
}
// (it starts once the skin is all there, lipView.js: the sheet's cells are half a metre and more, and their straight
// chords would stand through the skin's hollow face)
float lipW(float b) { return smoothstep(0.25, 0.5, b); }
// the trough's weight: the water in front of the wave is drawn down as it steepens
float lipBd(float b) { return smoothstep(0.1, 0.6, b); }
float lipLin(float xi, float H, float k) { return 0.5 * H * cos(clamp(k * xi, -3.14159, 3.14159)); }
float lipBack(float xi, float H, float k, float b) { return lipLin(xi, H, k) + ${LIP_CREST.toFixed(3)} * H * b * exp(min(xi, 0.0) / (0.9 * H)); }
float lipFront(float xi, float H, float k, float b) { float l = lipLin(xi, H, k); return l - lipBd(b) * max(0.0, l + ${LIP_TROUGH.toFixed(3)} * H); }
// the face: how far in front of the crest it is at the share t of the way down it (0 its top, 1 its foot). The
// linear sheet's own face (b 0), steepened to a quarter of an ellipse 0.9 H long (b 1): upright at the top,
// running out flat at the foot.
float lipFaceX(float t, float H, float k, float b) {
  float cF = cos(min(k * ${LIP_FRONT.toFixed(2)} * H, 3.1));
  float x0 = acos(clamp(1.0 - t * (1.0 - cF), -1.0, 1.0)) / k;
  float x1 = 0.9 * H * (1.0 - sqrt(max(1.0 - t * t, 0.0)));
  return mix(x0, x1, b);
}
float lipFootXi(float H, float k, float b) { return lipFaceX(1.0, H, k, b); }
vec2 lipSea(float xi, float H, float k, float b) {
  if (H < 0.05 || b <= 0.0) return vec2(0.0);
  float foot = lipFootXi(H, k, b);
  float y;
  if (xi <= 0.0) y = lipBack(xi, H, k, b);
  else if (xi >= foot) y = lipFront(xi, H, k, b);
  else {
    float lo = 0.0, hi = 1.0;
    for (int i = 0; i < 10; i += 1) { float mid = 0.5 * (lo + hi); if (lipFaceX(mid, H, k, b) < xi) lo = mid; else hi = mid; }
    y = mix(lipBack(0.0, H, k, b), lipFront(foot, H, k, b), 0.5 * (lo + hi));
  }
  // under the breaker's skin the sheet drops to the trough's level: the flat water under the barrel
  // (from well behind the barrel's back, 0.25 H behind the crest: the sheet's coarse cells must not cut through it)
  if (xi > -0.8 * H && xi < foot - 0.02) y = mix(y, lipFront(foot, H, k, b), lipW(b));
  return vec2(0.0, y - lipLin(xi, H, k));
}
// The barrel. Once the crest has broken (tau > 0) the face and the underside of the lip are one curve: an ellipse
// that the water runs round, up its back (the face), over its top (the roof) and down its front (the falling lip).
// phi is the angle round it; the face's foot is at lipPhi0 (the ellipse's lowest point), the lip's edge at lipSweep:
// a quarter of the way round as the crest breaks (the upright face), 300 degrees as the lip lands on the trough at
// aL, the fall time of a jet thrown from the crest (lipLandTime). The ellipse starts as the face's own quarter
// (0.9 H long, the crest to the trough high, upright) and closes to one 1.1 H long and 0.76 H across,
// tipped 25 degrees forward and down (the long, tilted tube of an overturning wave: Longuet-Higgins 1982), its
// back 0.25 H behind the crest and its top just in front of it: the roof falls away forward from the crest, and the
// lip's edge lands 0.75 H in front of it (where the jet's own 0.45 c carries it in its fall time). u: tau / aL, 0..1; th: the sheet's thickness over the roof.
// (eased in from nothing as the crest breaks, so the lip grows out of the crest along the line without a shoulder,
// then quickly over the top: three quarters of the way by half the fall time. Past LIP_JET, 240 degrees, the lip has
// left the tube: it is a jet falling forward and down along the tube's tangent there, bending down a little more as
// it goes; it reaches the trough at 339 degrees' worth of arc.)
const float LIP_JET = 3.7525;
float lipSweep(float u) { return 1.5708 + 3.770 * pow(smoothstep(0.0, 1.0, u), 0.6); }
struct LipTube { vec2 c; float a; float bv; float cs; float sn; float phi0; };
LipTube lipTubeOf(float H, float k, float b, float u, float th, float yc) {
  float s = smoothstep(0.0, 0.35, u);
  float tilt = 0.2967 * s;
  LipTube T; T.cs = cos(tilt); T.sn = sin(tilt);
  T.a = mix(0.9, 0.34, s) * H;
  // its half height: the crest to the trough while the lip's edge is still on its way up to the top, half that after
  float hy = (yc - th + ${LIP_TROUGH.toFixed(3)} * H) / (1.0 - cos(clamp(lipSweep(u), 1.5708, 3.14159)));
  T.bv = sqrt(max(hy * hy - T.a * T.a * T.sn * T.sn, 0.04 * H * H)) / T.cs;
  float hx = sqrt(T.a * T.a * T.cs * T.cs + T.bv * T.bv * T.sn * T.sn);
  hy = sqrt(T.a * T.a * T.sn * T.sn + T.bv * T.bv * T.cs * T.cs);
  T.c = vec2(hx - 0.25 * H * s, hy - ${LIP_TROUGH.toFixed(3)} * H);
  T.phi0 = -atan(T.a * T.sn, T.bv * T.cs);
  return T;
}
vec2 lipTubeAt(LipTube T, float phi, out vec2 nrm) {
  float d = max(phi - LIP_JET, 0.0); phi = min(phi, LIP_JET);
  vec2 p = vec2(-T.a * sin(phi), -T.bv * cos(phi)), m = normalize(vec2(-sin(phi) / T.a, -cos(phi) / T.bv));
  // the jet: on along the tangent, falling away under it
  if (d > 0.0) {
    vec2 tg = vec2(-T.a * cos(phi), T.bv * sin(phi));
    p += tg * d + vec2(0.0, -0.2 * T.bv * d * d);
    m = normalize(vec2(-(tg.y - 0.4 * T.bv * d), tg.x));
  }
  nrm = vec2(m.x * T.cs + m.y * T.sn, -m.x * T.sn + m.y * T.cs);
  return T.c + vec2(p.x * T.cs + p.y * T.sn, -p.x * T.sn + p.y * T.cs);
}
// (0.12 #120) the lip's sheet is not one thickness: gLipVar.x scales its edge's thickness (lipView.js sets it per
// station, from a noise along the crest and in time; 1 anywhere else), gLipVar.y is the phase of the lumps along its length
vec2 gLipVar = vec2(1.0, 0.0);
vec2 lipSection(int part, float f, float H, float tau, float k, float c, float aL, float Tb, float str) {
  float b = lipB(H, tau, Tb, aL) * str;
  float yc = lipBack(0.0, H, k, b);
  // how much of the barrel there is: none before the crest breaks. The face folds back to the sheet's once the lip
  // has landed; the lip itself does not go back (it breaks up where it is: lipView.js)
  // (toward the end of a plunging stretch the plunge weakens: there the lip gets less far round in its fall, a
  // shorter and shorter stub, instead of a full lip pulled back to the crest, which hung as a tongue)
  float wL = step(0.0, tau) * smoothstep(0.0, 0.2, str), wT = wL * (1.0 - smoothstep(2.0 * aL + 0.05, 2.0 * aL + 0.55, tau));
  float u = clamp(tau / aL, 0.0, 1.0) * str;
  float th = 0.06 * H * smoothstep(0.0, 0.25, u);
  LipTube T = lipTubeOf(H, k, b, u, th, yc);
  // (the root goes back under the crest slowly, over the first 60% of the fall: at once, it made a step in the crest
  // line where the lip starts)
  float sweep = lipSweep(u), root = min(sweep, 1.5708 + 0.6092 * smoothstep(0.0, 0.6, u));
  vec2 nrm;
  // where the lip's outer side leaves the back of the wave: over the tube's back, its root's thickness out from it
  // (as thick at its root as it takes to keep the lip's top at the crest's own height: the tube's root sinks under
  // the crest as the tube forms, and a lip of fixed thickness left a step down in the crest line where it started)
  // How far in front of the crest the lip lands is not chosen: it is where a jet leaving the crest LIP_JET times as
  // fast as the wave has got to, in the crest's frame, by the time it has fallen to the trough: (LIP_JET - 1) c aL.
  // The part of the lip in front of the tube's top is drawn out (or in) to end there.
  vec2 nTip; vec2 tipN = lipTubeAt(T, 1.5708 + 3.770, nTip);
  float kx = mix(1.0, clamp((0.450 * c * aL - T.c.x) / max(tipN.x - T.c.x, 0.05 * H), 0.4, 2.5), smoothstep(0.0, 0.35, u));
  vec2 rootP = lipTubeAt(T, root, nrm);
  // Which way the lip's top is laid on from its underside. Early on the underside is still the top of the face and
  // its normal points BACK: laid on along it, the young lip was a spike hooked back over the crest. So early it is
  // laid on from straight above (the lip's top is the crest's own top, carried forward), turning to the tube's
  // normal as the lip comes over (u 0.15 to 0.6).
  float eN = smoothstep(0.15, 0.6, u);
  vec2 oR = normalize(vec2(nrm.x * eN, nrm.y * eN + (1.0 - eN)));
  float thR = max(yc - rootP.y, 0.0) / max(oR.y, 0.6);
  vec2 crest = mix(vec2(0.0, yc), rootP + oR * thR, wL);
  if (part == 0) {
    // the cap behind the crest, bent up to the lip's root over its last third
    // (it runs straight to where the lip's root is: run to the crest line and then pulled back to the root, it made
    // a loop there)
    float xi = mix(-(0.6 * lipW(b) + 0.55) * H, crest.x, f);
    return vec2(xi, mix(lipBack(xi, H, k, b), crest.y, smoothstep(0.65, 1.0, f)));
  }
  float xFoot = lipFootXi(H, k, b);
  if (part == 4) { float xi = mix(xFoot, xFoot + 0.7 * H, f); return vec2(xi + 0.03, lipFront(xi, H, k, b)); }
  if (part == 3) {
    // the face: before the break the steepening sheet's; after it the barrel's back, from under the lip's root down
    float t = mix(f, sin(1.5708 * f), b);
    vec2 plain = vec2(lipFaceX(t, H, k, b), mix(yc, lipFront(xFoot, H, k, b), t));
    vec2 tube = lipTubeAt(T, mix(root, T.phi0, f), nrm);
    return mix(plain, tube, wT) + vec2(0.03, 0.0);
  }
  // (0.12 #120) The lip ends in a rounded nose: over the last 22% of its length its two sides come together round a
  // point half its thickness out from the tube's curve (so the lip's very end is half its edge thickness, 0.02 to
  // 0.06 H, further out than the curve's own end, which is where the throw puts it). ASSUMPTION: the 22%.
  float edgeT = 0.08 * H * gLipVar.x * smoothstep(0.0, 0.6, u);
  if (part == 2) { vec2 Q = lipTubeAt(T, mix(sweep, root - 0.03, f), nrm); Q.x = T.c.x + (Q.x - T.c.x) * (Q.x > T.c.x ? kx : 1.0);
    float ns = max(0.22 - f, 0.0) / 0.22, ns3 = ns * ns * ns, round2 = pow(max(1.0 - ns3 * ns3, 0.0), 0.1667);
    Q += normalize(vec2(nrm.x * eN, nrm.y * eN + (1.0 - eN))) * 0.5 * edgeT * (1.0 - round2);
    return mix(vec2(0.0, yc), Q, wL); }
  // the lip's outer side: from the crest over the roof to the edge, the sheet thinning to nothing there (it has
  // been stretching for as long as it has been out)
  vec2 P = lipTubeAt(T, mix(root, sweep, f), nrm); P.x = T.c.x + (P.x - T.c.x) * (P.x > T.c.x ? kx : 1.0);
  // as thick at its root as the crest it leaves, drawn out toward its edge, where it is still a rounded lip of water
  // about 0.08 H thick (ASSUMPTION, not from a source: 0.048 to 0.112 H with gLipVar.x, and lumps of a fifth of that
  // along its length; it was 0.008 H, a knife edge, the same everywhere); it follows the tube's curve all the way
  // from the root: a round shoulder, not a shelf. Its end is rounded off over its last twentieth.
  float nose = max(f - 0.78, 0.0) / 0.22, nose3 = nose * nose * nose, round1 = pow(max(1.0 - nose3 * nose3, 0.0), 0.1667);
  float lumps = 1.0 + 0.22 * sin(7.3 * f + gLipVar.y) + 0.12 * sin(17.1 * f + 2.3 * gLipVar.y);
  vec2 oP = normalize(vec2(nrm.x * eN, nrm.y * eN + (1.0 - eN)));
  P += oP * mix(thR, edgeT * lumps, pow(f, mix(1.0, 0.5, eN))) * 0.5 * (1.0 + round1);
  return mix(vec2(0.0, yc), P, wL);
}
// (0.12 #119) The lip's shadow, in a station's own section plane (the wave taken as the same along its crest for as far
// as the sun's ray runs along it: an approximation). p: the point, tip: the lip's edge, ytop: the top of the lip,
// l2: the way to the sun in the plane (forward, up). Under the lip (behind its edge) the sun reaches a point only
// from the front and only under the edge; in front of the edge the lip shades what the sun's ray, going back up
// from it, does not clear the top of the wave. 1: in shadow.
float lipShadeAt(vec2 p, vec2 tip, float ytop, vec2 l2, float H) {
  if (l2.y < 0.02) return 0.0;
  float e = 0.12 * H;
  if (p.x < tip.x) {
    // (only what is under the lip: the back of the wave, behind the tube, is in the open)
    float under = smoothstep(-0.7 * H, -0.35 * H, p.x);
    if (l2.x <= 1e-3) return under;
    return under * smoothstep(tip.y - e, tip.y + e, p.y + (tip.x - p.x) * l2.y / l2.x);
  }
  if (l2.x >= -1e-3) return 0.0;
  return 1.0 - smoothstep(ytop - e, ytop + e, p.y + (p.x - tip.x) * l2.y / -l2.x);
}
// The same on the sea's sheet, where it is worked out at the sheet's vertices only (fftView.js): soft, at least half
// a wave height across on level water however high the sun, and gone within a wave height in front of the lip's
// edge (ASSUMPTIONS, both: a sharp edge showed the sheet's triangles, and a low sun from behind laid a dark band
// far over the open water).
float lipShadeSea(vec2 p, vec2 tip, float ytop, vec2 l2, float H) {
  if (l2.y < 0.02) return 0.0;
  float e = 0.12 * H, under = p.x < tip.x ? smoothstep(-0.7 * H, -0.35 * H, p.x) : 1.0;
  float reach = 1.0 - smoothstep(0.2 * H, 1.0 * H, p.x - tip.x);
  if (l2.x > 1e-3) {
    float ey = max(e, 0.5 * H * l2.y / l2.x);
    return under * reach * smoothstep(tip.y - ey, tip.y + ey, p.y + (tip.x - p.x) * l2.y / l2.x);
  }
  if (p.x < tip.x) return under;
  float lx = max(-l2.x, 1e-3), ey = max(e, 0.5 * H * l2.y / lx);
  return reach * (1.0 - smoothstep(ytop, ytop + 2.0 * ey, p.y + (p.x - tip.x) * l2.y / lx));
}
// (only while there is a lip out over the face: from when its edge is well in front of the crest until it breaks up)
// the lip's edge, its top, and how much of a lip there is (0: none, no shadow)
void lipShadowOf(float H, float tau, float k, float c, float aL, float Tb, float str, out vec2 tip, out float ytop, out float w) {
  tip = vec2(0.0); ytop = 0.0; w = 0.0;
  if (tau <= 0.0 || str <= 0.0) return;
  tip = lipSection(2, 0.0, H, tau, k, c, aL, Tb, str);
  w = smoothstep(0.0, 0.2, str) * smoothstep(0.1, 0.35, tip.x / H) * (1.0 - smoothstep(2.0 * aL, 2.0 * aL + 0.3, tau));
  ytop = lipBack(0.0, H, k, lipB(H, tau, Tb, aL) * str) + 0.1 * H;
}
float lipShadow(vec2 p, float H, float tau, float k, float c, float aL, float Tb, float str, vec2 l2) {
  vec2 tip; float ytop, w; lipShadowOf(H, tau, k, c, aL, Tb, str, tip, ytop, w);
  return w > 0.0 ? w * lipShadeAt(p, tip, ytop, l2, H) : 0.0;
}
`;
