// 0.12 #66 curling and crashing waves. Stage 1 (#112): where the waves break on the island, and how.
//
// The FFT sea and the shore layer are heightfields: they cannot overturn. Everything a breaking wave does
// that a heightfield cannot (the lip, the barrel, the whitewater it throws) is a separate layer, and this
// module tells that layer where, how high and of which kind. It reads the shore bake (shoreBake.js): for a
// wave train (the swell; the wind sea's peak band) the bake holds the height the bed has shoaled and
// refracted it to as a share of its open-sea height, over the island's map.
//
//  - Shoaling: Ks = sqrt(cg0 / cg) with the finite-depth dispersion, times the rays' Kr: the bake's own
//    numbers. For the swell the bake counts its rays a second time with nothing taken from them (swellA0:
//    no reef-flat loss, no beach breaking), because a break criterion has to be asked of the wave that has
//    not broken yet.
//  - The break point: McCowan (1894), a single wave breaks where its height reaches 0.78 of the still
//    depth under it (BREAK_GAMMA). Along each of BREAK_RAYS lines in to the island centre the outermost
//    such point is found: together they are the break line.
//  - The kind of breaker: the Iribarren number (Battjes 1974) xi0 = tan(beta) / sqrt(H0 / L0), with beta
//    the bed's slope at the break point along the wave's own heading there (a wave running along a shore
//    feels less of its slope), H0 the deep-water height (the open-sea height unshoaled) and
//    L0 = g T^2 / 2 pi. Spilling under 0.5, plunging 0.5 to 3.3, collapsing or surging above.
//
// ?curl=old: none of this runs, the bake is asked for nothing more, and the page is 0.11's exactly.
// ?curldbg=1: the break lines drawn on the bed, coloured by kind (view.js, createBreakDebug).
import { GRAVITY } from "./gravity.js";
import { SWELL_GAMMA } from "./swellLimits.js";
import { wavenumber } from "./spectrum.js";
import { sandbarBed } from "./island.js";
import { SHORE_ARRIVALS, SHORE_SWELL, LAND_DEPTH } from "./shoreBake.js";

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const CURL_OLD = Q.get("curl") === "old";
export const CURL_ON = !CURL_OLD;
export const CURL_DBG = CURL_ON && Q.get("curldbg") !== null && Q.get("curldbg") !== "0" ? Number(Q.get("curldbg")) || 1 : 0;

export const BREAK_GAMMA = SWELL_GAMMA;     // McCowan: Hb / hb (0.78; brief 22: ?swellbreak=)
export const XI_SPILL = 0.5, XI_PLUNGE = 3.3; // Battjes (1974)
export const BREAK_RAYS = 720;              // lines in to the island centre (every half degree)
// The kinds, as the numbers the break line carries. NONE: the wave reaches the waterline unbroken on that
// line (the lee, or a wave too low to break before the bake's land depth).
export const BREAK_NONE = 0, BREAK_SPILL = 1, BREAK_PLUNGE = 2, BREAK_SURGE = 3;
export const BREAK_NAMES = Object.freeze(["none", "spilling", "plunging", "collapsing/surging"]);
// One break point: x, z, bed y, hb, Hb, heading x, heading z, slope (tan beta, along the heading), xi0, kind,
// the bed's full slope, radius.
export const BREAK_STRIDE = 12;

export function groupSpeed(omega, k, h) {
  const kh = Math.min(k * h, 40);
  return 0.5 * (omega / k) * (1 + (2 * kh) / Math.sinh(2 * kh));
}
// Ks at depth h for period T, against deep water.
export function shoalKs(T, h) {
  const w = (2 * Math.PI) / T, k = wavenumber(w, h, GRAVITY);
  return Math.sqrt(GRAVITY / (2 * w) / groupSpeed(w, k, h));
}
export const deepLength = (T) => (GRAVITY * T * T) / (2 * Math.PI);
export function iribarren(slope, H0, T) {
  return H0 > 0 ? Math.max(0, slope) / Math.sqrt(H0 / deepLength(T)) : Infinity;
}
export function breakerKind(xi) {
  return xi < XI_SPILL ? BREAK_SPILL : xi <= XI_PLUNGE ? BREAK_PLUNGE : BREAK_SURGE;
}

// The radial tables of one bake: for every line, from the outside in, the still depth and each train's
// height share squared (the two arrivals' mean energy). Built once a bake; a change of height alone only
// rescans them. bake: what shoreWaves.js keeps ({ tiles, n, depth, dir, spread, periods, swell, swellA0 }).
function buildTables(bake, I) {
  const n = bake.n, nn = n * n, D = bake.depth;
  const ox = I.mapOriginX, oz = I.mapOriginZ, span = I.mapSpan;
  const rOut = Math.min(0.47 * span, 1.03 * I.Rbank + 2);
  const dr = Math.max(0.5, rOut / 500), nr = Math.ceil(rOut / dr) + 1;
  const trains = [];
  if (bake.swell && bake.swellA0) {
    trains.push({ id: "swell", T: bake.swell.period, heads: [bake.swell.dir + bake.swell.spread, bake.swell.dir - bake.swell.spread], dir: bake.swell.dir, band: SHORE_SWELL,
      amp: (a, c) => bake.swellA0[a * nn + c] });
  }
  trains.push({ id: "wind", T: bake.periods[1], heads: [bake.dir + bake.spread[1], bake.dir - bake.spread[1]], dir: bake.dir, band: 1,
    amp: (a, c) => bake.tiles[((SHORE_ARRIVALS + a) * nn + c) * 4 + 1] });
  for (const t of trains) { t.k0 = wavenumber((2 * Math.PI) / t.T, D, GRAVITY); t.e = new Float32Array(BREAK_RAYS * nr); }
  const h = new Float32Array(BREAK_RAYS * nr), cnt = new Uint16Array(BREAK_RAYS);
  // bilinear weights over the bake's cell centres
  const tap = { c: 0, tx: 0, tz: 0 };
  const cellAt = (x, z) => {
    const u = Math.min(n - 1.001, Math.max(0, ((x - ox) / span) * n - 0.5)), v = Math.min(n - 1.001, Math.max(0, ((z - oz) / span) * n - 0.5));
    const i = Math.floor(u), j = Math.floor(v);
    tap.c = j * n + i; tap.tx = u - i; tap.tz = v - j;
  };
  const bil = (f) => { const c = tap.c, tx = tap.tx, tz = tap.tz; return (f(c) * (1 - tx) + f(c + 1) * tx) * (1 - tz) + (f(c + n) * (1 - tx) + f(c + n + 1) * tx) * tz; };
  // a train's energy share at a point: the mean of its two arrivals' (each carries half the train's energy)
  const energyAt = (t) => { let e = 0; for (let a = 0; a < SHORE_ARRIVALS; a += 1) { const v = bil((c) => t.amp(a, c)); e += v * v; } return e / SHORE_ARRIVALS; };
  for (let q = 0; q < BREAK_RAYS; q += 1) {
    const th = (q * 2 * Math.PI) / BREAK_RAYS, cx = Math.cos(th), cz = Math.sin(th);
    let m = 0;
    for (; m < nr; m += 1) {
      const r = rOut - m * dr;
      if (r <= 0) break;
      const x = I.cx + r * cx, z = I.cz + r * cz;
      const d = -sandbarBed(x, z, D, I);
      h[q * nr + m] = d;
      cellAt(x, z);
      for (const t of trains) t.e[q * nr + m] = energyAt(t);
      if (d < LAND_DEPTH) { m += 1; break; } // the bake's land: no wave past here
    }
    cnt[q] = m;
  }
  // a train's heading at a point: its arrivals' wavevectors (the open sea's plus the bake's turn), by energy
  const headingAt = (t, x, z, out) => {
    cellAt(x, z);
    const c = (tap.tz < 0.5 ? tap.c : tap.c + n) + (tap.tx < 0.5 ? 0 : 1);
    let sx = 0, sz = 0;
    for (let a = 0; a < SHORE_ARRIVALS; a += 1) {
      const o = ((t.band * SHORE_ARRIVALS + a) * nn + c) * 4;
      const kx = t.k0 * Math.cos(t.heads[a]) + bake.tiles[o + 2], kz = t.k0 * Math.sin(t.heads[a]) + bake.tiles[o + 3];
      const w = t.amp(a, c), l = Math.hypot(kx, kz) || 1;
      sx += (w * w * kx) / l; sz += (w * w * kz) / l;
    }
    const l = Math.hypot(sx, sz);
    if (l > 1e-9) { out[0] = sx / l; out[1] = sz / l; } else { out[0] = Math.cos(t.dir); out[1] = Math.sin(t.dir); }
  };
  return { key: bake.key, trains, h, cnt, nr, dr, rOut, D, energyAt, cellAt, headingAt };
}

// The break line of one train at open-sea height H (m; what the swell box asks for, or the wind sea's Hs).
function scanTrain(T, t, H, I) {
  const { h, cnt, nr, dr, rOut, D } = T;
  const pts = new Float32Array(BREAK_RAYS * BREAK_STRIDE);
  const H0 = H / shoalKs(t.T, D), L0 = deepLength(t.T);
  const head = [0, 0];
  const f = (r, cx, cz) => { // H - gamma h at radius r on a line, and the two terms
    const x = I.cx + r * cx, z = I.cz + r * cz;
    const d = -sandbarBed(x, z, D, I);
    T.cellAt(x, z);
    const Hl = H * Math.sqrt(T.energyAt(t));
    return [Hl - BREAK_GAMMA * d, d, Hl];
  };
  for (let q = 0; q < BREAK_RAYS; q += 1) {
    const th = (q * 2 * Math.PI) / BREAK_RAYS, cx = Math.cos(th), cz = Math.sin(th);
    const o = q * BREAK_STRIDE, m1 = cnt[q];
    let hit = -1;
    for (let m = 0; m < m1; m += 1) {
      const d = h[q * nr + m];
      if (d < LAND_DEPTH) break;
      if (H * Math.sqrt(t.e[q * nr + m]) >= BREAK_GAMMA * d) { hit = m; break; }
    }
    let r, d, Hl, kind = -1;
    if (hit < 0) {
      // unbroken to the bake's land depth: the point there, kind none
      r = rOut - Math.max(0, m1 - 1) * dr; const v = f(r, cx, cz); d = v[1]; Hl = v[2]; kind = BREAK_NONE;
    } else if (hit === 0) {
      r = rOut; const v = f(r, cx, cz); d = v[1]; Hl = v[2]; // already breaking where the tables start (a shelf too shallow for it)
    } else {
      let lo = rOut - hit * dr, hi = lo + dr; // f(lo) >= 0, f(hi) < 0
      for (let it = 0; it < 18; it += 1) { const mid = 0.5 * (lo + hi); if (f(mid, cx, cz)[0] >= 0) lo = mid; else hi = mid; }
      r = lo; const v = f(r, cx, cz); d = v[1]; Hl = v[2];
    }
    const x = I.cx + r * cx, z = I.cz + r * cz;
    T.headingAt(t, x, z, head);
    const s = 1; // metres either side
    const along = (sandbarBed(x + head[0] * s, z + head[1] * s, D, I) - sandbarBed(x - head[0] * s, z - head[1] * s, D, I)) / (2 * s);
    const gx = (sandbarBed(x + s, z, D, I) - sandbarBed(x - s, z, D, I)) / (2 * s), gz = (sandbarBed(x, z + s, D, I) - sandbarBed(x, z - s, D, I)) / (2 * s);
    const slope = Math.max(0, along), xi = iribarren(slope, H0, t.T);
    if (kind < 0) kind = breakerKind(xi);
    pts[o] = x; pts[o + 1] = z; pts[o + 2] = -d; pts[o + 3] = d; pts[o + 4] = Hl; pts[o + 5] = head[0]; pts[o + 6] = head[1];
    pts[o + 7] = slope; pts[o + 8] = Number.isFinite(xi) ? xi : 1e6; pts[o + 9] = kind; pts[o + 10] = Math.hypot(gx, gz); pts[o + 11] = r;
  }
  return { id: t.id, H, T: t.T, H0, L0, dir: t.dir, pts, summary: summarise(pts, t.dir, I, H0, t.T) };
}

const median = (a) => { if (!a.length) return null; const s = a.slice().sort((p, q) => p - q); return s[s.length >> 1]; };
// The line by side: facing the train (within 60 degrees of where it comes from), its flanks, its lee.
// For each: the share of the line that breaks at all, of each kind among the breaking part, and the
// medians of the breaking part. `point` is the one line straight into the train.
function summarise(pts, dir, I, H0, T) {
  const sides = { front: [], side: [], lee: [] };
  for (let q = 0; q < BREAK_RAYS; q += 1) {
    const o = q * BREAK_STRIDE, x = pts[o] - I.cx, z = pts[o + 1] - I.cz, l = Math.hypot(x, z) || 1;
    const c = -(x * Math.cos(dir) + z * Math.sin(dir)) / l;
    (c > 0.5 ? sides.front : c < -0.5 ? sides.lee : sides.side).push(q);
  }
  const row = (qs) => {
    const br = qs.filter((q) => pts[q * BREAK_STRIDE + 9] > 0);
    const col = (k) => br.map((q) => pts[q * BREAK_STRIDE + k]);
    const share = (k) => (br.length ? br.filter((q) => pts[q * BREAK_STRIDE + 9] === k).length / br.length : 0);
    const xi = median(col(8)), slope = median(col(7));
    return { rays: qs.length, breaking: qs.length ? br.length / qs.length : 0, hb: median(col(3)), Hb: median(col(4)), gamma: median(br.map((q) => pts[q * BREAK_STRIDE + 4] / pts[q * BREAK_STRIDE + 3])),
      slope, slopeDeg: slope === null ? null : (Math.atan(slope) * 180) / Math.PI, bedSlopeDeg: br.length ? (Math.atan(median(col(10))) * 180) / Math.PI : null, xi0: xi,
      kind: xi === null ? BREAK_NONE : breakerKind(xi), spilling: share(BREAK_SPILL), plunging: share(BREAK_PLUNGE), surging: share(BREAK_SURGE) };
  };
  const q0 = ((Math.round(((dir + Math.PI) / (2 * Math.PI)) * BREAK_RAYS) % BREAK_RAYS) + BREAK_RAYS) % BREAK_RAYS, o = q0 * BREAK_STRIDE;
  const point = { x: pts[o], z: pts[o + 1], hb: pts[o + 3], Hb: pts[o + 4], gamma: pts[o + 4] / pts[o + 3], slope: pts[o + 7], slopeDeg: (Math.atan(pts[o + 7]) * 180) / Math.PI,
    bedSlopeDeg: (Math.atan(pts[o + 10]) * 180) / Math.PI, xi0: pts[o + 8], kind: pts[o + 9], r: pts[o + 11] };
  return { H0, L0: deepLength(T), point, front: row(sides.front), side: row(sides.side), lee: row(sides.lee) };
}

// The break lines of a bake, pure (the page's createBreakers below, and tools/breakers-table.mjs).
// heights: { swell: open-sea height of the swell (m), wind: the wind sea's significant height (m) }.
export function detectBreakers(bake, I, heights, tables = null) {
  const T = tables || buildTables(bake, I);
  const trains = [];
  for (const t of T.trains) {
    const H = Number(heights[t.id]) || 0;
    if (H > 0.02) trains.push(scanTrain(T, t, H, I));
  }
  return { key: bake.key, type: I.type, depth: T.D, rays: BREAK_RAYS, stride: BREAK_STRIDE, trains, tables: T };
}

// The page's copy: redone when the bake changes, or a train's height by a centimetre or more (at most
// every quarter second while a height is being eased). Returns { trains: [...], version } or null.
export function createBreakers() {
  let tables = null, last = null, lastKey = "", lastAt = -1e9, version = 0;
  function update({ bake, I, swellHs, windHs, now }) {
    if (!CURL_ON || !bake || !I) return null;
    // On the beach the bake's open sea carries at most its depth's stable height (shoreBake.js, hsOpen).
    const hsOpen = bake.hsOpen > 0 && bake.swell && bake.swell.height > 0 ? swellHs * (bake.hsOpen / bake.swell.height) : swellHs;
    const key = `${bake.key}|${(hsOpen || 0).toFixed(2)}|${(windHs || 0).toFixed(2)}`;
    if (key === lastKey) return last;
    if (last && tables && tables.key === bake.key && now - lastAt < 250) return last;
    if (!tables || tables.key !== bake.key) tables = buildTables(bake, I);
    const t0 = typeof performance !== "undefined" ? performance.now() : 0;
    last = detectBreakers(bake, I, { swell: hsOpen, wind: windHs }, tables);
    version += 1; last.version = version; last.ms = (typeof performance !== "undefined" ? performance.now() : 0) - t0;
    lastKey = key; lastAt = now;
    if (typeof globalThis !== "undefined") globalThis.__breakers = last;
    return last;
  }
  return { update };
}
