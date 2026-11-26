// The shore-wave layer's page side: when to bake (shoreBake.js, in a worker), and the dozen
// analytic wave components the sea's vertex shader adds in the shallows from that bake.
//
// The bake is redone, debounced, when the sea size, the depth, the island type, the wind
// direction or the peak period (wind speed, sea age) changes. The last bake stays in the atlas
// and on screen until the new one arrives. With the periods left alone, everything a frame draws
// is a function of the sim time and the bake, so a fixed-step capture is repeatable.
import { GRAVITY } from "./gravity.js";
import { wavenumber, peakAngularFrequency } from "./spectrum.js";
import { peakScale } from "./steepness.js";
import { SHORE_N, SHORE_BANDS, SHORE_ARRIVALS, SHORE_SPREAD, shoreBandPeriods, bakeShore } from "./shoreBake.js";

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
// ?island=1 only, and on unless ?shore=0. Off, every shader and the atlas are as they were.
export const SHORE_ON = Q.get("island") === "1" && Q.get("shore") !== "0";
// ?shoreswe=0: the layer is drawn, but the swash solver is still handed the plain FFT sea (the
// reef flat it draws then keeps its straight crests). For comparison only.
export const SHORE_SWE = SHORE_ON && Q.get("shoreswe") !== "0";
// ?shoredbg=1 (or b1): the baked crest lines and amplitude of the peak band, drawn on the water.
// b0 / b2 pick the chop or the swell band; a trailing r (b1r) picks the band's second arrival.
const DBG = Q.get("shoredbg");
export const SHORE_DBG = SHORE_ON && DBG !== null && DBG !== "0" ? (DBG.startsWith("b0") ? 0 : DBG.startsWith("b2") ? 2 : 1) : -1;
export const SHORE_DBG_ARRIVAL = SHORE_DBG >= 0 && DBG.endsWith("r") ? 1 : 0;
// ?shoreT=<s>: bake the peak band at this period (to compare the overlay with a reference figure).
const FORCE_T = Number(Q.get("shoreT")) > 0 ? Number(Q.get("shoreT")) : 0;
// ?shorerot=0: the faded FFT sea's chop, sparkle and foam keep the wind's direction in the
// shallows (as they did before they were turned). For comparison only.
export const SHORE_ROT = SHORE_ON && Q.get("shorerot") !== "0";
// The turned chop and foam are read in frames turned by whole steps of this angle (9 degrees), the
// two nearest steps cross-faded, so each read is a rigid turn and nothing is stretched.
export const SHORE_ROT_BIN = 0.05 * Math.PI;
export const SHORE_COMPS = 4 * SHORE_BANDS;
// Two tiles wide, one row of tiles per band (its two arrivals side by side): six 256-cell tiles
// in a 512 x 768 block of atlas rows. Tile 2 b + a is band b, arrival a.
export const SHORE_ROWS = SHORE_ON ? SHORE_BANDS * SHORE_N : 0;
// The second arrival's copy of component j runs this much ahead in phase (radians), so the two
// trains are not the same wave seen twice.
export const shoreArrivalPhase = (j) => 1.9 + 2.4 * j;
// The FFT sea keeps this share of its height in the shallowest water (some texture stays).
export const FFT_FLOOR = 0.25;
// Share of the wind-sea band's energy that is above 1.25 of the peak frequency (PM), drawn by b0.
const WIND_SEA_HIGH = 0.4;
// Shortest peak period baked: under it the chop band is shorter than the mesh can draw.
const MIN_PEAK = 3.0;

// Fixed, seeded scatter of the four components of a band: frequency (as a share of the +-15%),
// heading off the wind (radians), share of the band's energy, phase (turns).
const SCATTER = [
  [-0.86, 0.11, 0.22, 0.137], [-0.31, -0.06, 0.30, 0.618], [0.27, 0.04, 0.28, 0.381], [0.83, -0.13, 0.20, 0.854],
];

export function peakPeriodFor(windSpeed, age) {
  const w = peakAngularFrequency(Math.max(0, Number(windSpeed) || 0), GRAVITY) * peakScale(age);
  return Math.max(MIN_PEAK, (2 * Math.PI) / w);
}

// The components for a bake: omega, k (open sea), k / the band's k, energy share, phase, and a
// heading for each of the band's two arrivals (the arrival's own direction plus the scatter).
function componentsFor(periods, depth, dir, spread = SHORE_SPREAD) {
  const out = [];
  for (let b = 0; b < SHORE_BANDS; b += 1) {
    const wb = (2 * Math.PI) / periods[b];
    const kb = wavenumber(wb, depth, GRAVITY);
    for (let j = 0; j < 4; j += 1) {
      const s = SCATTER[j];
      const w = wb * (1 + 0.15 * s[0]);
      const k = wavenumber(w, depth, GRAVITY);
      const flip = b === 1 ? -1 : 1;
      out.push({ band: b, omega: w, k, ratio: k / kb, headings: [dir + spread[b] + flip * s[1], dir - spread[b] - flip * s[1]], share: s[2], phase: 2 * Math.PI * ((s[3] + 0.29 * b) % 1) });
    }
  }
  return out;
}

export function createShoreWaves() {
  let worker = null;
  let workerBroken = false;
  let wantKey = "";       // what the sea is now
  let askedKey = "";      // what the worker was last asked for
  let dueAt = 0;          // when the debounce lets the next ask go
  let pending = null;     // its parameters
  let busy = false;
  let bake = null;        // the bake in the atlas: { key, periods, depth, dir, comps, ... }
  let mix = 0;            // eased 0 -> 1 after the first bake lands
  let mixAt = 0;
  let last = null;        // what update() last returned
  const phaseAcc = new Float64Array(SHORE_COMPS); // each component's phase now (radians)
  let phaseT = null;      // the sim time phaseAcc is at
  const sw0 = new Float32Array(SHORE_COMPS * 4);
  const sw1 = new Float32Array(SHORE_COMPS * 4);
  const stats = { bakes: 0, ms: 0, workerMs: 0, key: "", worker: true };
  if (typeof globalThis !== "undefined") globalThis.__shoreBake = stats;

  function land(r, upload) {
    busy = false;
    if (!r || r.error) { if (r && r.error) console.error("shore bake:", r.error); return; }
    upload(r.tiles, r.n);
    bake = { key: r.key, tiles: r.tiles, n: r.n, periods: r.periods, depth: r.depth, dir: r.dir, spread: r.spread, comps: componentsFor(r.periods, r.depth, r.dir, r.spread), bands: r.bands };
    stats.bakes += 1; stats.ms = r.ms; stats.key = r.key; stats.bands = r.bands; stats.periods = r.periods;
    stats.roundTripMs = performance.now() - stats.askedAt;
    if (mixAt === 0) mixAt = performance.now();
  }

  function ask(params, upload) {
    busy = true; askedKey = params.key; stats.askedAt = performance.now();
    if (!worker && !workerBroken) {
      try {
        worker = new Worker(new URL("./shoreBakeWorker.js", import.meta.url), { type: "module" });
        worker.onerror = (e) => { console.error("shore bake worker:", e.message || e); workerBroken = true; stats.worker = false; worker = null; busy = false; askedKey = ""; };
      } catch (err) { console.error(err); workerBroken = true; stats.worker = false; }
    }
    if (worker) {
      worker.onmessage = (e) => land(e.data, upload);
      worker.postMessage(params);
    } else {
      // No worker (an old browser, a file: page): the same bake on this thread, off the frame.
      setTimeout(() => land(bakeShore(params), upload), 0);
    }
  }

  // Once a frame. upload(tiles, n) puts a finished bake in the atlas. Returns what the sea
  // shader needs this frame, or null while there is nothing to draw.
  function update({ size, depth, type, dir, windSpeed, age, bands, ampScale, simTime, upload }) {
    if (!SHORE_ON) return null;
    const tp = peakPeriodFor(windSpeed, age);
    const periods = shoreBandPeriods(tp);
    if (FORCE_T) periods[1] = FORCE_T;
    const key = `${size}|${Number(depth).toFixed(2)}|${type}|${((dir * 180) / Math.PI).toFixed(1)}|${periods.map((p) => p.toFixed(2)).join(",")}`;
    const now = performance.now();
    if (key !== wantKey) { wantKey = key; pending = { key, size, depth, type, dir, periods }; dueAt = bake ? now + 150 : now; }
    if (pending && !busy && now >= dueAt && pending.key !== askedKey) { const p = pending; pending = null; ask(p, upload); }
    else if (pending && pending.key === askedKey) pending = null;
    if (!bake) return null;
    mix = Math.min(1, (now - mixAt) / 300);
    // Each band carries the drawn sea's own energy in its part of the spectrum (variance of the
    // FFT sea's lattice, m^2): the swell band for b2; the wind sea below 1.25 of the peak frequency
    // for b1; the rest of the wind sea and the chop band for b0. On a Pierson-Moskowitz spectrum
    // the wind-sea band (0.95 to 1.7 of the peak) holds 40% of its energy above 1.25.
    const variance = [0, 0, 0];
    for (const band of bands || []) {
      const v = (band.latticeVariance || 0) * ampScale * ampScale;
      if (band.id === "swell") variance[2] += v;
      else if (band.id === "wind-sea") { variance[1] += (1 - WIND_SEA_HIGH) * v; variance[0] += WIND_SEA_HIGH * v; }
      else variance[0] += v;
    }
    const TAU = 2 * Math.PI;
    // Each component's phase is carried from frame to frame (less omega dt each step), not worked
    // out as omega t. Until the periods change that is the same number; when a new bake brings new
    // periods (the wind speed or sea age moved) every wave runs on from where it is instead of
    // jumping to where its new frequency would have had it by now.
    const stepT = phaseT === null ? 0 : simTime - phaseT;
    for (let i = 0; i < SHORE_COMPS; i += 1) {
      const c = bake.comps[i];
      if (phaseT === null) phaseAcc[i] = c.phase - ((c.omega * simTime) % TAU);
      else phaseAcc[i] = (phaseAcc[i] - c.omega * stepT) % TAU;
      const ph = phaseAcc[i];
      // each of the band's two arrivals carries half its energy
      sw0[i * 4] = Math.sqrt((2 * variance[c.band] * c.share) / SHORE_ARRIVALS);
      sw0[i * 4 + 1] = c.k;
      sw0[i * 4 + 2] = ((ph % TAU) + TAU) % TAU;
      sw0[i * 4 + 3] = c.ratio;
      sw1[i * 4] = Math.cos(c.headings[0]);
      sw1[i * 4 + 1] = Math.sin(c.headings[0]);
      sw1[i * 4 + 2] = Math.cos(c.headings[1]);
      sw1[i * 4 + 3] = Math.sin(c.headings[1]);
    }
    phaseT = simTime;
    // The FFT fades over the depth where its peak wave starts to feel the bed (half its open-sea
    // wavelength), measured against the open floor: at the floor's own depth the weight is exactly
    // 1, so the open sea is untouched whatever the depth slider says.
    const kp = wavenumber(TAU / bake.periods[1], bake.depth, GRAVITY);
    const fadeDepth = Math.max(0.5, Math.min(bake.depth, Math.PI / kp) * 0.9999);
    const dbg = SHORE_DBG >= 0 ? [wavenumber(TAU / bake.periods[SHORE_DBG], bake.depth, GRAVITY), Math.cos(bake.dir + (SHORE_DBG_ARRIVAL ? -1 : 1) * bake.spread[SHORE_DBG]), Math.sin(bake.dir + (SHORE_DBG_ARRIVAL ? -1 : 1) * bake.spread[SHORE_DBG]), 2 * SHORE_DBG + SHORE_DBG_ARRIVAL] : null;
    // The chop band's two arrivals in the open sea (wavevectors), and the wind: what the turn of
    // the fine chop and the foam is measured from.
    const k0 = wavenumber(TAU / bake.periods[0], bake.depth, GRAVITY);
    const hL = bake.dir + bake.spread[0], hR = bake.dir - bake.spread[0];
    const turn = { k: [k0 * Math.cos(hL), k0 * Math.sin(hL), k0 * Math.cos(hR), k0 * Math.sin(hR)], wind: [Math.cos(bake.dir), Math.sin(bake.dir)] };
    stats.mix = mix; stats.variance = variance; stats.fadeDepth = fadeDepth;
    last = { mix, n: SHORE_N, fadeDepth, floor: FFT_FLOOR, sw0, sw1, dbg, turn, t: simTime };
    return last;
  }

  // One baked tile at (x, z), bilinear: the shader's shoreTile.
  const tap = [0, 0, 0, 0];
  function tileAt(t, x, z, I) {
    const n = bake.n, T = bake.tiles, o = t * n * n * 4;
    const gx = Math.min(n - 1, Math.max(0, ((x - I.mapOriginX) / I.mapSpan) * n - 0.5)), gz = Math.min(n - 1, Math.max(0, ((z - I.mapOriginZ) / I.mapSpan) * n - 0.5));
    const i0 = Math.floor(gx), j0 = Math.floor(gz), fx = gx - i0, fz = gz - j0, i1 = Math.min(i0 + 1, n - 1), j1 = Math.min(j0 + 1, n - 1);
    for (let c = 0; c < 4; c += 1) {
      const a = T[o + (j0 * n + i0) * 4 + c], b = T[o + (j0 * n + i1) * 4 + c], d = T[o + (j1 * n + i0) * 4 + c], e = T[o + (j1 * n + i1) * 4 + c];
      tap[c] = (a + (b - a) * fx) * (1 - fz) + (d + (e - d) * fx) * fz;
    }
    return tap;
  }
  // The sea height the shaders draw at (x, z), before the island's own blending: the FFT height
  // eta there, faded with the still depth D, plus the shore waves. The same sum, term for term,
  // as shoreMod (fftView.js) and shoreEta (islandGpu.js), from the same bake and this frame's
  // components. I is the island (its map frame).
  function etaAt(x, z, eta, D, I) {
    if (!bake || !last || !(last.mix > 0)) return eta;
    const ux = (x - I.mapOriginX) / I.mapSpan, uz = (z - I.mapOriginZ) / I.mapSpan;
    const e = Math.min(ux, 1 - ux, uz, 1 - uz);
    if (e <= 0) return eta;
    const se = Math.min(1, e / 0.08), edge = se * se * (3 - 2 * se);
    const wD = last.floor + (1 - last.floor) * Math.min(1, Math.max(0, D / last.fadeDepth));
    const wF = 1 + (wD - 1) * last.mix * edge;
    if (wF >= 0.9999) return eta;
    const wS = Math.sqrt(Math.max(0, 1 - wF * wF));
    let hS = 0, vr = 0;
    for (let b = 0; b < SHORE_BANDS; b += 1) for (let r = 0; r < SHORE_ARRIVALS; r += 1) {
      const B = tileAt(b * SHORE_ARRIVALS + r, x, z, I);
      if (B[1] < 0.004) continue;
      for (let j = 0; j < 4; j += 1) {
        const i = (4 * b + j) * 4;
        const amp = sw0[i] * B[1] * wS;
        const ph = sw0[i + 1] * (sw1[i + 2 * r] * x + sw1[i + 2 * r + 1] * z) + sw0[i + 3] * B[0] + sw0[i + 2] + r * shoreArrivalPhase(j);
        hS += amp * Math.sin(ph);
        vr += 0.5 * amp * amp;
      }
    }
    return wF * eta + Math.min(1, (0.78 * D) / Math.max(4 * Math.sqrt(vr), 1e-4)) * hS;
  }

  return { update, etaAt, get bake() { return bake; }, stats };
}
