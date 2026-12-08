// Heightmap island. Ground height is meters relative to sea level (positive is
// land). The island is centered on the slice origin. The whole shape is one
// radial profile with named parameters (islandAt), so a later island builder
// only has to change those numbers. Two types share the dry sand:
//   reef:  beach face, a reef flat at about -1.7 m, a reef edge with a short
//          rounded shoulder, then a fore-reef at a mean 35 degrees down to the
//          shelf, and the flat shelf past its foot.
//   beach: a 1:8 swash face through the waterline (coarser sand, the same on every sea)
//          down to about a metre, onto a gentle Dean shoreface h = A x^(2/3) (A 0.1 m^1/3,
//          x from the shoreline) down to the closure depth, then a toe no steeper than the
//          beach cap (0.02) to the shelf.
//   rocky: a compact rock crown (no sand), a 70 degree cliff into the water, a narrow,
//          nearly flat rock bench at about -1.2 m, then a 40 degree drop to the shelf
//          with the same toe shoulders. The type for deep water close in.
// The depth setting is the open-shelf depth, and the box shows it: the toe lands on the
// shelf at or inside the shallowest lumped radius of the wall (Rland), and the bed holds the
// shelf from there out to the corners. The slider stops at maxShelfDepth, the deepest shelf
// the type's own slope reaches by Rland; islandAt still steepens the toe (toeForced) for a
// deeper shelf asked of it directly, so it never fails to land. On
// the beach the Dean shoreface is kept to 35% of the room between the waterline and Rland
// (or to the closure depth, if that is nearer), then a 1:10 nearshore zone runs to about
// 3.5 m, and the scarp takes the rest (at least a quarter of the room).
// 512x512 over 400 m (at 250 m) is 0.78 m cells, finer than the shoreline mesh.
// Ocean size does not scale this grid; a smaller sea crops it and a larger
// one shows more open floor.
import { VISUAL_CUT, SEADEPTH_OLD } from "../render/seabed.js";

const N = 512;
const MAP_SPAN = 400;
const CX = 0;
const CZ = 0;
const BASE_SIZE = 250;
// The open-shelf depth the page starts at with the island on (main.js). The island-off
// page keeps its own 40 m (index.html), so its frames do not change.
export const SHELF_DEFAULT = 60;
// A 1000 m sea must not grow an 9 m dune. Below the cap, heights scale with
// the radii, so the beach slope stays 0.08. Above it the slope only gets gentler.
const PEAK_CAP = 4;

// The real bed on the box wall itself (|x| or |z| = size / 2), over 720 angles: the
// shallowest and deepest still-water depth there. This is what the side walls show.
export function wallDepths(I, size = I.size, depth = I.depth) {
  let lo = Infinity, hi = -Infinity;
  for (let a = 0; a < 720; a += 1) {
    const th = (a * Math.PI) / 360, c = Math.cos(th), sn = Math.sin(th);
    const t = (size / 2) / Math.max(Math.abs(c), Math.abs(sn));
    const d = -sandbarBed(I.cx + c * t, I.cz + sn * t, depth, I);
    lo = Math.min(lo, d); hi = Math.max(hi, d);
  }
  return [lo, hi];
}

export const ISLAND_TYPES = Object.freeze(["reef", "beach", "rocky"]);
export function islandTypeOf(v) {
  const t = String(v || "").toLowerCase();
  return t === "beach" ? "beach" : t === "rocky" ? "rocky" : "reef";
}
// ?islandtype=beach or rocky. Anything else (or nothing) is the reef.
export function islandTypeFromSearch(search) {
  try { return islandTypeOf(new URLSearchParams(search || "").get("islandtype")); } catch { return "reef"; }
}
const URL_TYPE = typeof location !== "undefined" ? islandTypeFromSearch(location.search) : "reef";
// The page's island type: fixed for the page (a type pick reloads), so the shaders are built for it alone.
export const ISLAND_PAGE_TYPE = URL_TYPE;
// The reef's irregular bathymetry (#41): reefBed. ?reef=old: the radial reef (one profile all the way
// round). ?reefseed=N: another fixed layout (the default is hand-set: the wide flat on +x, the terrace on
// the swell side of the default 330 deg swell, a pass in the lee).
const REEF_Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const REEF_OLD = REEF_Q.get("reef") === "old";
// The page's reef mode, for the shore bake's worker (whose own location has no page query): it sets it
// from the bake's parameters (setReefMode) before it builds the island.
let reefOld = REEF_OLD;
function reefLayout(seed) {
  if (!Number.isFinite(seed)) return { thW: 0.25, thT: 2.55, nCh: 2, ch: [0.25 + Math.PI + 0.3, 0.25 - 1.6, 0] };
  let t = (Math.floor(seed) * 2654435761) >>> 0;
  const rnd = () => { t = (t + 0x6d2b79f5) >>> 0; let x = Math.imul(t ^ (t >>> 15), 1 | t); x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x; return ((x ^ (x >>> 14)) >>> 0) / 4294967296; };
  const thW = 2 * Math.PI * rnd() - Math.PI, thT = thW + 1.6 + 1.6 * rnd(), nCh = 1 + Math.floor(3 * rnd());
  const ch = [0, 1, 2].map((i) => (i < nCh ? thW + Math.PI * (0.7 + 0.6 * rnd()) + (i * 2 * Math.PI) / 3 : 0));
  return { thW, thT, nCh, ch };
}
const REEF_SEED = REEF_Q.has("reefseed") ? Number(REEF_Q.get("reefseed")) : NaN;
let reefSeed = REEF_SEED;
// 0.10 #item6 (?beachshelf=old: as 0.9.2): the beach's shelf. Its toe was a 1:50 run from the end of the nearshore zone,
// and with that in the box the 250 m sea's beach stopped at a 2 m shelf (6 m at 1000 m): the shoreface had no room and
// the whole box was a shallow lagoon. Now the toe is the drop-off a sand island has past its closure depth: as gentle as
// the room lets it be (1:50 at best) and up to BEACH_TOE_MAX (1:3.3, ~17 deg, a sand slope's angle of repose is ~30)
// before it counts as forced, and the 1:10 nearshore zone ends by half the room (was 3/4), so the drop-off starts there.
const BEACH_SHELF_OLD = REEF_Q.get("beachshelf") === "old";
let beachShelfOld = BEACH_SHELF_OLD;
// Brief 24 (#159), ?bedramp= (beach only; brief 25: on by default, ?bedramp=0 the old toe): the toe seaward of the bar is a two-part
// approach, a gentle ramp at a slope of BED_RAMP.slope (?bedramp=1: 0.2; or the slope itself, 0.05-0.5)
// from the end of the nearshore zone (Rt0) down to BED_RAMP.knee m (?bedrampd=, default 5), then a
// steeper scarp to the shelf, its foot at the shallowest wall radius (Rwall) instead of Rland. The bar,
// trough, inner beach, face and crown do not move. Only where the old toe is steeper than the ramp and
// the two parts fit in the room (islandShape). The worker gets it from the bake (setReefMode).
const BED_RAMP_Q = REEF_Q.get("bedramp");
const BED_RAMP = (() => {
  // Brief 25: on by default (no ?bedramp, or not a number = 0.2 / 5 m); ?bedramp=0 the old toe exactly.
  const v = BED_RAMP_Q === null || BED_RAMP_Q === "" || !Number.isFinite(Number(BED_RAMP_Q)) ? 1 : Number(BED_RAMP_Q);
  if (v <= 0) return null;
  const kq = Number(REEF_Q.get("bedrampd"));
  return { slope: v === 1 ? 0.2 : Math.min(0.5, Math.max(0.05, v)), knee: Number.isFinite(kq) && kq > 0 ? Math.min(15, Math.max(2, kq)) : 5 };
})();
let bedRamp = BED_RAMP;
const BEACH_TOE_MAX = 0.3;
// The page uses the deeper beach shelf (the clusters keep their heads off its drop-off).
export const BEACH_SHELF10 = !BEACH_SHELF_OLD;
export const REEF_MODE = { old: REEF_OLD, seed: Number.isFinite(REEF_SEED) ? REEF_SEED : null, shelfOld: BEACH_SHELF_OLD, ramp: BED_RAMP };
export function setReefMode(m) { if (m) { reefOld = !!m.old; reefSeed = Number.isFinite(m.seed) ? m.seed : NaN; beachShelfOld = !!m.shelfOld; bedRamp = m.ramp && m.ramp.slope > 0 ? { slope: m.ramp.slope, knee: m.ramp.knee } : null; } }

// The builder knobs. Slopes are rise over run.
export const ISLAND_DEFAULTS = Object.freeze({
  // Reef type. Mean angle of the fore-reef from the reef edge down to the shelf, in
  // degrees (30-45 on a real reef). A box too narrow to finish the drop at this angle
  // inside Rland gets a steeper scarp instead (toeForced), so the shelf is always reached.
  foreReefDeg: 35,
  // Metres at each end of the fore-reef spent turning into and out of it (the rounded
  // reef edge and the foot), at most a quarter of the face. Not scaled with the sea.
  reefShoulder: 6,
  // Beach type. Dean's A (m^1/3) of the shoreface and the slope of the sand face
  // through the waterline. The Dean curve is shifted so its slope at the waterline is
  // beachFace: h = A ((x + x0)^(2/3) - x0^(2/3)), x0 = (2A / 3 beachFace)^3 (under
  // 0.1 m, so this is A x^(2/3) from the shoreline: 4.5 m at 300 m, 10 m at 1 km).
  deanA: 0.1,
  beachFace: 0.15,
  // The swash face itself (#19): 1:8 from the berm down to faceDepth (0.4 of the shelf, held to
  // 0.45-1 m), not scaled with the sea, so a 1000 m beach has the same steep face as a 100 m one.
  // beachFace above (scaled) now only sets where the Dean curve starts (its x0), so the shoreface
  // past the face, Rt0 and the depth cap are as they were.
  swashFace: 0.125,
  // Closure depth: where the Dean shoreface hands over to the toe (at most 0.8 of the shelf,
  // and no further out than 35% of the room from the waterline to Rland).
  shorefaceDepth: 8,
  // The nearshore zone between a cut-short Dean shoreface and the scarp: its slope (scaled with
  // the island's slopes) and the depth it runs down to (at most 0.6 of the shelf).
  nearSlope: 0.1,
  nearDepth: 3.5,
  // The beach's mean slope from the closure depth to the shelf (1:50) when the box has the
  // room; steeper (toeForced) when it does not. The toe eases from the Dean slope into it
  // and onto the shelf, peaking about 1.3x this.
  beachMaxSlope: 0.02,
  // The drawn bank keeps the real height down to this depth (islandVisMap).
  visKeep: 4,
  // Rocky type. Mean angle of the cliff from the crown edge to the rock bench, the bench's
  // width (m at 250 m, scaled with the sea), its depth at the cliff foot (m, not scaled:
  // wave-cut benches stay shallow) and its seaward dip, the crown radius (m at 250 m), and the
  // mean angle of the drop from the bench edge to the shelf (25-45 on a steep volcanic coast),
  // which sets the depth cap. The drop turns in and out over rockyShoulder like the fore-reef.
  rockyCliffDeg: 70,
  rockyBenchWidth: 8,
  rockyBenchDepth: 1.2,
  rockyBenchDip: 0.03,
  rockyCoreR: 12,
  rockySlopeDeg: 40,
  rockyShoulder: 6,
});
// The share of the cliff's run spent at each end turning from the crown into the face and
// from the face onto the bench (so the cliff top and foot are rounded, not creased).
const ROCK_FILLET = 0.2;

// The drop 0..1 over u 0..1 with slope s0 at the start and s1 at the end (in drop / span
// units), held at m through the middle, each change spread over a share b of the span. Its
// area is 1 because m = (1 - b (s0 + s1) / 2) / (1 - b). The rocky cliff's shape.
export function rockFace(u, s0, s1, b) {
  const m = (1 - (b * (s0 + s1)) / 2) / (1 - b);
  if (u < b) return s0 * u + ((m - s0) * u * u) / (2 * b);
  if (u > 1 - b) { const v = 1 - u; return 1 - s1 * v - ((m - s1) * v * v) / (2 * b); }
  return (b * (s0 + m)) / 2 + m * (u - b);
}
// Rock relief on the crown, -1..1: low ridges and knobs about 4-13 m across at 250 m (scaled with
// the island), the same sines in ISLAND_CORE_GLSL. u, v are metres from the centre over the scale.
export function rockRelief(u, v) {
  return 0.45 * Math.sin(0.52 * u + 0.9) * Math.sin(0.47 * v + 2.3) + 0.3 * Math.sin(0.38 * u + 0.61 * v + 1.1) + 0.25 * Math.sin(1.15 * u - 0.83 * v + 0.4);
}
// The rocky crown, cliff and bench (r under Rt0): the bed before the decorations. The crown is
// a flat-ended dome from peak - crownRelief to the cliff top (a 70 degree end slope on so short a
// crown would overshoot the peak) with rock relief of up to crownRelief on it (so its top is the
// peak), faded out over the outer 30% so the cliff top is a clean edge; the cliff runs at a mean
// cliffDeg from (Rcore, yTop) to (Rshore, yBench), rounded at both ends, and the bench dips at
// benchDip to (Rt0, yT0). dx, dz: metres from the island centre.
function rockyInner(r, I, dx, dz) {
  if (r <= I.Rberm) {
    const t = r / Math.max(I.Rberm, 1);
    const k = Math.min(1, Math.max(0, (t - 0.7) / 0.3));
    const fade = 1 - k * k * (3 - 2 * k);
    return hermite(t, I.peak - I.crownRelief, I.yBerm, 0, -I.crownSlope * I.Rberm) + I.crownRelief * 0.5 * (1 + rockRelief(dx / I.scale, dz / I.scale)) * fade;
  }
  if (r < I.Rshore) {
    const W = Math.max(I.Rshore - I.Rberm, 1e-3), H = I.yBerm - I.yFace;
    return I.yBerm - H * rockFace((r - I.Rberm) / W, (I.crownSlope * W) / H, (I.shelfSlope * W) / H, ROCK_FILLET);
  }
  return I.yFace - I.shelfSlope * (r - I.Rshore);
}

// The 250 m island, scaled by L/250. Radii scale all the way. Heights scale
// until PEAK_CAP, which is why a 100 m sea gets a low sandbar that a developed
// wave can flood, and a 1000 m sea gets a wider island whose crown stops at 4 m.
// The slopes below the reef flat or the Dean shoreface are not scaled: they are the
// type's own (35 degrees, 0.02), so a small beach island stays shallow near its sand.
export function islandAt(size, depth = SHELF_DEFAULT, type = "reef", opts = {}) {
  const { tide = 0, ...shapeOpts } = opts || {};
  const I = islandShape(size, depth, type, shapeOpts);
  // #42: the tide, metres of water above the chart's still water (z = 0). See islandTideBed.
  I.tide = clampTide(tide);
  // The bed at the wall (the shelf, all round, now that the toe lands inside it).
  // visSquash stays 0: the island is drawn at its real height all the way down, so the
  // floor is at the slider depth and the walls, the buoy and the section agree with it.
  // (1 would draw the shelf at the island-off 38% cut; the shader path is kept for that.)
  const [wMin, wMax] = wallDepths(I, I.size, I.depth);
  I.wallMin = wMin;
  I.wallMax = wMax;
  I.visSquash = 0;
  return I;
}

// The depth slider's range. With the island on, the top of it is maxShelfDepth below.
// v32-realism fix 3: down to 0.5 m (ankle to waist deep, where real sand caustics are sharpest), in half
// metres under SHELF_FINE and whole metres from there; the island caps stay whole metres from SHELF_FINE.
export const SHELF_MIN = 0.5;
export const SHELF_FINE = 2;
const roundShelf = (v) => (v < SHELF_FINE ? Math.round(v * 2) / 2 : Math.round(v));
export const SHELF_MAX = 80;
// #11 deep floor: with the island off the floor goes on past the shelf to the abyss, OPEN_MAX (4000 m).
// Whole metres up to SHELF_MAX as before, then the coarse stops DEEP_STOPS (log-spaced; between two
// stops a depth snaps to the nearer in log). Island on keeps SHELF_MAX / maxShelfDepth.
export const OPEN_MAX = SEADEPTH_OLD ? 4000 : 300; // #106 (0.11): 300 m (?seadepth=old: 4000)
export const DEEP_STOPS = Object.freeze(SEADEPTH_OLD ? [80, 100, 150, 200, 250, 500, 1000, 2000, 4000] : [80, 100, 150, 200, 250, 300]);
export function snapOpenDepth(v) {
  const d = Number(v) || 0;
  if (d <= SHELF_MAX) return roundShelf(d);
  if (d >= OPEN_MAX) return OPEN_MAX;
  for (let i = 1; i < DEEP_STOPS.length; i += 1) {
    const a = DEEP_STOPS[i - 1], b = DEEP_STOPS[i];
    if (d <= b) return Math.log(d / a) < Math.log(b / d) ? a : b;
  }
  return OPEN_MAX;
}
// One key press deeper (dir 1) or shallower (-1) from d: a metre (fine: 10 m) on the shelf, a stop past it.
export function stepOpenDepth(d, dir, fine = 1) {
  const v = snapOpenDepth(d);
  if (dir > 0 ? v < SHELF_MAX : v <= SHELF_MAX) return Math.min(SHELF_MAX, v + dir * fine);
  const i = DEEP_STOPS.indexOf(v);
  return DEEP_STOPS[Math.max(0, Math.min(DEEP_STOPS.length - 1, i + (dir > 0 ? 1 : -1)))];
}

// The deepest whole-metre shelf this sea and type can hold with the type's own outer slope
// (foreReefDeg on the reef, beachMaxSlope on the beach): the toe, from where the reef flat or
// the nearshore zone ends (Rt0, yT0) down to the shelf, lands inside Rland without the box
// forcing a steeper scarp (toeForced). The inner profile moves a little with the depth on the
// beach (the closure and zone depths are capped by it), so this asks islandShape itself, from
// SHELF_MAX down, rather than solving D = m (Rland - Rt0) - yT0 once. Never under SHELF_FINE (2 m).
const capCache = new Map();
export function maxShelfDepth(size, type = "reef", opts = null) {
  const L = Math.max(40, Number(size) || BASE_SIZE);
  const kind = islandTypeOf(type);
  const key = opts ? null : `${L}|${kind}`;
  if (key && capCache.has(key)) return capCache.get(key);
  let cap = SHELF_FINE;
  for (let D = SHELF_MAX; D >= SHELF_FINE; D -= 1) {
    if (!islandShape(L, D, kind, opts || {}).toeForced) { cap = D; break; }
  }
  if (key) capCache.set(key, cap);
  return cap;
}
// A depth the slider may hold for this sea: half metres under SHELF_FINE, whole metres above, SHELF_MIN..cap
// (#11: OPEN_MAX with the island off, on the DEEP_STOPS past SHELF_MAX).
export function clampShelfDepth(depth, size, type, islandOn = true) {
  const hi = islandOn ? maxShelfDepth(size, type) : OPEN_MAX;
  return Math.max(SHELF_MIN, Math.min(hi, snapOpenDepth(depth)));
}
// The depth the user asked for, kept while the cap holds the live depth under it (#20). The live
// depth is clampShelfDepth(request): min(request, cap) inside SHELF_MIN..SHELF_MAX, so a cap that
// falls drops it and a cap that rises (a bigger sea, a type with more room) lets it come back up
// to the request. Only an edit (edit()) changes the request; a cap never does. It goes through
// maxShelfDepth, so any island type gets the same behaviour.
export function depthRequest(initial = SHELF_DEFAULT) {
  const whole = (v) => clampShelfDepth(v, 0, null, false);
  let req = whole(initial);
  return {
    get request() { return req; },
    edit(v) { if (Number.isFinite(Number(v))) req = whole(v); return req; },
    live(size, type, islandOn = true) { return clampShelfDepth(req, size, type, islandOn); },
  };
}

// islandAt without the wall pass: the profile only.
function islandShape(size, depth, type, opts) {
  const L = Math.max(40, Number(size) || BASE_SIZE);
  const D = Math.max(0.5, Number(depth) || SHELF_DEFAULT);
  const kind = islandTypeOf(type);
  const P = { ...ISLAND_DEFAULTS, ...opts };
  const s = L / BASE_SIZE;
  const hScale = Math.min(s, PEAK_CAP / 2.2);
  const slopeK = hScale / s;
  const mapSpan = MAP_SPAN * s;
  const slope = 0.08 * slopeK;
  // From just offshore of the waterline to inland of a storm run-up.
  const cross = 3.2 / Math.max(slope, 0.02);
  const rOut = 48 * s + cross * 0.62;
  const sweSpan = Math.max(96, 2 * rOut);
  const DX = 0.35;
  let sweN = Math.ceil(sweSpan / DX);
  sweN = Math.max(160, Math.min(1600, sweN));
  const sweDx = sweSpan / sweN;
  const peak = 2.2 * hScale;
  const yBerm = 1.4 * hScale;
  const Rbeach = 48 * s;
  const Rface = 66.75 * s;
  const yFace = -1.5 * hScale;
  let shelfSlope = 0.03 * slopeK;
  const ease = 8 * s;
  const reefWidth = Math.max(0, Number.isFinite(P.reefWidth) ? P.reefWidth : 7.25 * s);
  const foreDeg = Math.min(60, Math.max(5, Number(P.foreReefDeg) || 35));
  const deanA = Math.max(0.02, Number(P.deanA) || 0.1);
  let faceSlope, Rberm, Rt0, yT0, a0, m, B, deanX0 = 0, Rshelf, yShelf;
  let drop, Rdean = 0, zoneSlope = 0;
  let Rshore = 0, crownSlope = 0, crownRelief = 0, cliffDeg = null, rockyDeg = null, yTop = yBerm, yBench = yFace, RbeachR = Rbeach;
  // Beach only (0 on the reef): the crown's exponent, the face's depth and where its straight part
  // ends, the knee onto the terrace, and the depth over which the terrace hands over to the shoreface.
  let crownK = 0, hFace = 0, RfaceS = 0, kneeW = 0, blendK = 0;
  // Beach only: the surf-zone bars (#18). nBars 0, 1 or 2; the trough's foot and depth, each crest's
  // radius and depth, the outer trough's; barVar, how much the crests rise and fall alongshore.
  let nBars = 0, RtrC = 0, yTr = 0, Rc1 = 0, yC1 = 0, Rtr2 = 0, yTr2 = 0, Rc2 = 0, yC2 = 0, barVar = 0;
  // The shallowest lump-normalised radius of the wall, and where the toe must have landed.
  let Rwall = Infinity;
  for (let a = 0; a < 1440; a += 1) {
    const th = (a * Math.PI) / 720, c = Math.cos(th), sn = Math.sin(th);
    const lump = 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4);
    Rwall = Math.min(Rwall, (L / 2) / Math.max(Math.abs(c), Math.abs(sn)) / Math.max(1 + lump, 0.75));
  }
  const Rland = 0.96 * Rwall;
  let forced = false;
  if (kind === "beach") {
    const shelfOld = P.shelfOld ?? beachShelfOld;
    // The Dean curve keeps the old face's start (x0 from beachFace x slopeK), so the shoreface
    // past the swash face and everything from Rt0 out are as they were.
    const deanFace = Math.max(0.02, Number(P.beachFace) || 0.15) * slopeK;
    deanX0 = Math.pow((2 * deanA) / (3 * deanFace), 3);
    faceSlope = Math.max(0.02, Number(P.swashFace) || 0.125);
    Rberm = Rbeach - yBerm / faceSlope;
    // The crown falls into the berm as peak - rise (r / Rberm)^k, k so the slope at the berm is the
    // face's: flat on top and C1 into the face, without the dome a cubic overshoots into.
    crownK = Math.max(1.5, (faceSlope * Rberm) / Math.max(peak - yBerm, 0.05));
    const hsf0 = Math.max(0.2, Math.min(Number(P.shorefaceDepth) || 8, 0.8 * D));
    const xsf0 = Math.pow(hsf0 / deanA + Math.pow(deanX0, 2 / 3), 1.5) - deanX0;
    // The room from the waterline to where the toe must have landed. The Dean shoreface keeps
    // 35% of it (or stops at the closure depth, if that is nearer). When it is cut short, a
    // nearshore zone follows: the slope eases from Dean's into nearSlope (1:10) and holds it
    // down to nearDepth, over at most 75% of the room in all, so the swell shoals and breaks
    // over a band of depths instead of all at once on a ~1 m shelf edge. The scarp takes the rest.
    const room = Rland - Rbeach;
    const dean = (x) => deanA * (Math.pow(x + deanX0, 2 / 3) - Math.pow(deanX0, 2 / 3));
    const xsf = Math.max(0.5, Math.min(xsf0, 0.35 * room));
    const hD = Math.min(dean(xsf), 0.8 * D);
    const aD = (2 / 3) * deanA * Math.pow(xsf + deanX0, -1 / 3);
    let Lz = 0, sZ = 0, hZ = hD;
    if (xsf < xsf0) {
      sZ = Math.max((Number(P.nearSlope) || 0.1) * slopeK, aD);
      const want = Math.min(Number(P.nearDepth) || 3.5, 0.6 * D) - hD;
      if (want > 0.05 && sZ > aD + 1e-4) {
        // Depth gained over Lz: the slope ramps aD -> sZ over e = min(6, Lz / 2), then holds sZ.
        Lz = want / (0.75 * sZ + 0.25 * aD);
        if (Lz > 12) Lz = (want + 3 * (sZ - aD)) / sZ;
        Lz = Math.min(Lz, Math.max(0, (shelfOld ? 0.75 : 0.5) * room - xsf));
        if (Lz < 0.5) Lz = 0;
      }
      if (Lz > 0) {
        const e = Math.min(6, 0.5 * Lz);
        hZ = hD + 0.5 * (aD + sZ) * e + sZ * (Lz - e);
      }
    }
    Rdean = Lz > 0 ? Rbeach + xsf : 0;
    zoneSlope = Lz > 0 ? sZ : 0;
    Rt0 = Rbeach + xsf + Lz;
    yT0 = -hZ;
    a0 = Lz > 0 ? sZ : aD;
    m = Math.max(0.002, Number(P.beachMaxSlope) || 0.02);
    Rshelf = Rt0;
    yShelf = yT0;
    drop = Math.max(yT0 + D, 0.01);
    if (Rt0 + drop / m > Rland) { m = drop / Math.max(Rland - Rt0, 1); forced = shelfOld || m > BEACH_TOE_MAX; }
    // A long, even turn from the Dean slope into the toe and out onto the shelf.
    B = 0.25;
    // The swash face: straight at faceSlope to 0.85 hFace, then a knee (the slope eases to 0)
    // onto a terrace at hFace. Where the shoreface (Dean, zone) is deeper than the terrace it takes
    // over, blended over blendK of depth (sandbarBed). hFace stays above the toe start so the
    // shoreface is the bed again, exactly, well before Rt0.
    hFace = Math.min(Math.min(1, Math.max(0.45, 0.4 * D)), 0.75 * -yT0);
    RfaceS = Rbeach + (0.85 * hFace) / faceSlope;
    kneeW = (2 * 0.15 * hFace) / faceSlope;
    blendK = Math.min(0.25, 0.5 * (-yT0 - hFace));
    // The surf-zone bar (#18), between the face and Rt0, so the toe and the cap do not move. Off the
    // foot of the face a trough; then a bar with its crest in about 0.4 of the shelf's depth (1.2-3 m,
    // at most half of it); on a shelf of 6 m and more with the room, a lower outer bar. On a 2-3 m
    // shelf the bar shrinks and stays under water and above the toe start. Their widths are the
    // design's, scaled to the room (at most 2x); no flank is steeper than 0.25 on the mean. Past the
    // last crest the bed holds the crest's depth until the shoreface is deeper (the same hand-over).
    {
      const room = Rt0 - RfaceS;
      const y0 = -0.85 * hFace;
      const two = D >= 6 && room > 50;
      const wantT = Math.min(12, Math.max(5, 6 * Math.min(s, 1.5)));
      const wantB = Math.min(28, Math.max(8, 12 * Math.min(s, 1.8)));
      const wantG = two ? Math.min(14, Math.max(6, 6 * Math.min(s, 1.5))) : 0;
      const wantB2 = two ? Math.min(24, Math.max(10, 10 * Math.min(s, 1.8))) : 0;
      const need = wantT + 0.45 * wantB + (two ? 0.55 * wantB + wantG + 0.4 * wantB2 : 0);
      const sc = Math.min(2, (room - Math.max(2, 0.12 * room)) / need);
      const Wt = wantT * sc, Wr = 0.45 * wantB * sc, Wf = (0.55 * wantB + 0.5 * wantG) * sc, Wr2 = (0.5 * wantG + 0.4 * wantB2) * sc;
      // Depths, as designed (design-profiles.mjs, proposedBeachFeatures).
      const crestDeep = Math.min(3, Math.max(1.2, 0.4 * D), 0.5 * D);
      const barH = Math.min(2.5, Math.max(0.45, 0.4 * D));
      let yC = Math.min(-0.35, -crestDeep);
      let yT = yC - barH;
      if (yT < -0.85 * D) {
        yT = -0.85 * D;
        if (yC - yT < 0.3) yC = Math.min(-0.35, yT + Math.max(0.3, 0.2 * D));
      }
      if (yT > -hFace - 0.2) yT = Math.min(-hFace - 0.25, yC - 0.3);
      // Flanks no steeper than 0.25 on the mean, crest 0.2 m clear of the toe start.
      yT = Math.max(yT, y0 - 0.25 * Wt);
      yC = Math.max(Math.min(yC, yT + 0.25 * Wr), yT0 + 0.2);
      yT = Math.max(yT, yC - 0.25 * Wr);
      if (Wr >= 2 && yC - yT >= 0.2 && yT <= y0 - 0.15 && yC <= -0.3) {
        nBars = 1;
        RtrC = RfaceS + Wt; yTr = yT;
        Rc1 = RtrC + Wr; yC1 = yC;
        if (two) {
          let yT2 = Math.max(-Math.min(5, 0.8 * D), yT - 0.8);
          let yCc = Math.min(-3.2, yT2 + Math.min(1.6, 0.25 * D));
          yCc = Math.min(Math.max(yCc, yT2 + 0.5), -0.5);
          yT2 = Math.max(yT2, yC - 0.25 * Wf);
          yCc = Math.max(Math.min(yCc, yT2 + 0.25 * Wr2), yT0 + 0.2);
          yT2 = Math.max(yT2, yCc - 0.25 * Wr2);
          if (yCc - yT2 >= 0.3 && yC - yT2 >= 0.3) {
            nBars = 2;
            Rtr2 = Rc1 + Wf; yTr2 = yT2;
            Rc2 = Rtr2 + Wr2; yC2 = yCc;
          }
        }
        const yLast = nBars === 2 ? yC2 : yC1;
        barVar = Math.max(0, Math.min(0.1, (0.5 * (yLast - yT0 - 0.2)) / -yLast));
        blendK = Math.min(blendK, 0.5 * (yLast * (1 + barVar) - yT0));
      }
    }
  } else if (kind === "rocky") {
    // The crown edge (Rberm), the cliff to its foot (Rshore), the bench to Rt0, then the drop.
    cliffDeg = Math.min(85, Math.max(30, Number(P.rockyCliffDeg) || 70));
    rockyDeg = Math.min(60, Math.max(5, Number(P.rockySlopeDeg) || 40));
    const benchDip = Math.max(0, Number.isFinite(P.rockyBenchDip) ? P.rockyBenchDip : 0.03);
    yTop = 1.6 * hScale;
    yBench = -Math.min(1.8, Math.max(0.8, Number(P.rockyBenchDepth) || 1.2));
    faceSlope = Math.tan((cliffDeg * Math.PI) / 180);
    Rberm = (Number(P.rockyCoreR) || 12) * s;
    crownRelief = 0.5 * hScale;
    crownSlope = Math.min(1.6 * (peak - crownRelief - yTop), 0.4 * Rberm) / Math.max(Rberm, 1);
    Rshore = Rberm + Math.max(0.4, (yTop - yBench) / faceSlope);
    Rt0 = Rshore + Math.max(0, Number.isFinite(P.rockyBenchWidth) ? P.rockyBenchWidth : 8) * s;
    yT0 = yBench - benchDip * (Rt0 - Rshore);
    shelfSlope = benchDip;
    Rshelf = Rt0;
    yShelf = yT0;
    a0 = benchDip;
    m = Math.tan((rockyDeg * Math.PI) / 180);
    drop = Math.max(yT0 + D, 0.01);
    if (Rt0 + drop / m > Rland) { m = drop / Math.max(Rland - Rt0, 1); forced = true; }
    const shoulder = Math.max(0.5, Number(P.rockyShoulder) || 6);
    B = Math.min(0.25, Math.max(0.02, shoulder / Math.max(drop / m, 1)));
    // The waterline on the cliff face (what the swash and the run-up call the shoreline).
    const H = yTop - yBench, W = Rshore - Rberm;
    let lo = 0, hi = 1;
    for (let i = 0; i < 50; i += 1) { const u = 0.5 * (lo + hi); if (yTop - H * rockFace(u, (crownSlope * W) / H, (benchDip * W) / H, ROCK_FILLET) > 0) lo = u; else hi = u; }
    RbeachR = Rberm + 0.5 * (lo + hi) * W;
  } else {
    faceSlope = 0.08 * slopeK;
    Rberm = 30.5 * s;
    Rshelf = Rface + reefWidth;
    // The reef flat ends where the face ease has finished, at the earliest.
    Rt0 = Math.max(Rshelf, Rface + ease);
    yT0 = yFace - shelfSlope * (Rt0 - Rface);
    yShelf = yT0;
    a0 = shelfSlope;
    m = Math.tan((foreDeg * Math.PI) / 180);
    drop = Math.max(yT0 + D, 0.01);
    // A box too narrow to finish the drop at foreDeg gets a steeper scarp, landing at Rland.
    if (Rt0 + drop / m > Rland) { m = drop / Math.max(Rland - Rt0, 1); forced = true; }
    const shoulder = Math.max(0.5, Number(P.reefShoulder) || 6);
    B = Math.min(0.25, Math.max(0.02, shoulder / Math.max(drop / m, 1)));
  }
  // The toe runs at its mean slope m to the shelf, at Rland at the latest (over at least the
  // 1 m span sandbarBed reads it on, for a shelf just under the reef flat).
  let Rbank = Rt0 + Math.max(drop / m, 1);
  // Toe slopes in units of drop / span: starts at the reef-flat or Dean slope, holds
  // toeM through the middle, and lands on the shelf with slope 0.
  let toeA0 = Math.min((a0 * (Rbank - Rt0)) / drop, 1.6 / B);
  const toeM = (1 - (B * toeA0) / 2) / (1 - B);
  // Brief 24 (?bedramp=): the two-part beach toe (islandToeRamp), in the same drop / span units:
  // a0 -> ramp slope over e, ramp to uK, ramp -> scarp over e, scarp, scarp -> 0 over e.
  let toeRamp = [0, 0, 0, 0];
  if (kind === "beach" && bedRamp && m > bedRamp.slope && bedRamp.knee > -yT0 + 0.5) {
    const RbankR = Math.max(Rbank, Rwall), span = RbankR - Rt0;
    const e = Math.min(0.15, 4 / span), a0n = (a0 * span) / drop, sR = (bedRamp.slope * span) / drop;
    const A1 = (e * (a0n + sR)) / 2, uK = e + ((bedRamp.knee + yT0) / drop - A1) / sR;
    const sM = (1 - A1 - sR * (uK - e) - (e * sR) / 2) / (1 - e - uK);
    // (Not where the scarp would be steeper than 3, 72 degrees: a deep shelf on a small sea keeps the old toe.)
    if (uK > e && uK < 1 - 3 * e && sM > sR && (sM * drop) / span <= 3 && a0n < 1.6 / e) { Rbank = RbankR; toeA0 = a0n; toeRamp = [sR, uK, sM, e]; }
  }
  // Spurs and grooves on the toe, zero slope at both ends of it. At most 0.08 of the
  // drop, so they add under a quarter of the mean slope and never dig below the shelf.
  const spur = Math.min(0.55 * peak, 0.08 * drop) * (kind === "beach" ? 0.5 : 1);

  const I = {
    id: "sandbar",
    type: kind,
    size: L,
    depth: D,
    scale: s,
    hScale,
    cx: CX,
    cz: CZ,
    // Beach band only, at about 0.35 m, including when the sea is 1000 m.
    // The old 360² grid stretched to 3.6 m cells and drew the film as stairs.
    span: sweSpan,
    nx: sweN,
    ny: sweN,
    sweDx,
    mapN: N,
    mapSpan,
    mapOriginX: CX - mapSpan / 2,
    mapOriginZ: CZ - mapSpan / 2,
    // Parameters (the builder knobs, resolved for this sea).
    foreReefDeg: kind === "reef" ? foreDeg : null,
    maxSlope: m,
    toeShoulder: B,
    reefWidth,
    deanA: kind === "beach" ? deanA : Number(P.deanA) || 0.1,
    deanX0,
    beachFace: kind === "beach" ? faceSlope : Number(P.beachFace) || 0.15,
    crownK,
    nBars,
    RtrC,
    yTr,
    Rc1,
    yC1,
    Rtr2,
    yTr2,
    Rc2,
    yC2,
    barVar,
    hFace,
    RfaceS,
    kneeW,
    blendK,
    shorefaceDepth: kind === "beach" ? -yT0 : Number(P.shorefaceDepth) || 8,
    // End of the Dean shoreface where a nearshore zone follows it (0: none), and the zone's slope.
    Rdean,
    zoneSlope,
    visKeep: Math.max(0.2, Number(P.visKeep) || 4),
    // Rocky: the cliff's and the drop's mean angles (null on the other types), the cliff foot,
    // and the crown's end slope (the cliff top's inner side).
    cliffDeg,
    rockySlopeDeg: rockyDeg,
    Rshore,
    crownSlope,
    // The highest the swash may stand above still water (islandR2). Stockdon's run-up is for a beach
    // and caps its slope at 0.2, so a 70 degree cliff got the most of any type (5-7 m in a gale, over the
    // 1.6 m cliff). On the rocky island what reaches the cliff has crossed the bench and broken there,
    // at most 0.78 of its depth high (0.94 m on the 1.2 m bench), and that is as high as it climbs the
    // face. No bound on the reef and the beach.
    runupMax: kind === "rocky" ? 0.78 * -yBench : Infinity,
    crownRelief,
    // Radii and heights. On the rocky type Rberm is the crown edge (the cliff top), yBerm the
    // cliff top's height, yFace the bench at the cliff foot and shelfSlope the bench's dip.
    Rbeach: RbeachR,
    Rberm,
    yBerm: yTop,
    faceSlope,
    Rface,
    yFace: yBench,
    shelfSlope,
    Rshelf,
    yShelf,
    Rt0,
    yT0,
    toeSlope: m,
    toeA0,
    toeM,
    // Brief 24: [ramp slope, ramp end u, scarp slope, ease] in drop / span units; all 0 = the old toe.
    toeRamp,
    // Where the toe lands on the shelf (lump-normalised radius), never past Rland.
    Rbank,
    Rwall,
    Rland,
    // True when the box set the toe's slope (steeper than foreReefDeg / beachMaxSlope).
    toeForced: forced,
    spur,
    peak,
    shelf: -2 * hScale,
    // The sand-ripple lee band keeps the old 122 m bank, so the ripple turn and lee do not move.
    leeBank: 122 * s,
    dLo: 2,
    dHi: 6,
    shoreRefine: 82 * s,
    ease,
    bedFloor: -200,
  };
  if (kind === "reef" && !reefOld) I.reef = reefLayout(reefSeed);
  return I;
}

// The run-up the swash solver and the drawn sheet use for this island: Stockdon's, held under the
// type's own bound (runupMax: the rocky island's depth-limited bore; none on the reef and the beach).
export function islandR2(I, hs, tp) {
  const r = stockdonR2(hs, tp, I.faceSlope);
  return I.runupMax > 0 ? Math.min(r, I.runupMax) : r;
}

// Stockdon et al. 2006, the 2% run-up. Vertical metres above still water.
export function stockdonR2(hs, tp, slope) {
  const H = Math.max(0.05, Number(hs) || 0.05);
  const T = Math.max(2, Number(tp) || 5);
  const beta = Math.max(0.02, Math.min(0.2, Number(slope) || 0.08));
  const L0 = 9.81 * T * T / (2 * Math.PI);
  const hl = Math.sqrt(H * L0);
  const setup = 0.35 * beta * hl;
  const swash = 0.5 * Math.sqrt(H * L0 * (0.563 * beta * beta + 0.004));
  return 1.1 * (setup + swash);
}

// #42 Tide. Still water stays at z = 0 for every reader (the sea surface, the FFT, the shore bake,
// the swash solver, the floor and the caustics all measure depth from it), so a tide of +t metres is
// the island's bed let down by t: the shoreline climbs the beach, less reef stands dry, the waves
// break further in, and every one of those readers agrees because they all read this one bed
// (sandbarBed here, islandBedRel in ISLAND_GLSL, the heightmap baked from sandbarBed). The open
// floor is not moved: the shift eases in over the TIDE_EASE metres above the shelf (C1), so the
// open sea round the island and the island-off page are unchanged, and at tide 0 the bed is the
// same number bit for bit.
export const TIDE_RANGE = Object.freeze([-0.8, 0.8]);
export const TIDE_EASE = 8;
export function clampTide(t) {
  const v = Number(t);
  return Number.isFinite(v) ? Math.min(TIDE_RANGE[1], Math.max(TIDE_RANGE[0], v)) : 0;
}
export function islandTideBed(y, yFloor, tide) {
  if (!tide) return y;
  const R = Math.min(TIDE_EASE, Math.max(0.375, -0.75 * yFloor));
  const u = Math.min(1, Math.max(0, (y - yFloor) / R));
  return Math.max(y - tide * u * u * (3 - 2 * u), yFloor);
}
let liveTide = 0;
// The page's tide (main.js sets it from #tide every frame; a change rebuilds the live island).
export function setIslandTide(t) { liveTide = clampTide(t); return liveTide; }
export function islandTide() { return liveTide; }

// Frozen 250 m reef on the default shelf. Live drawing uses currentIsland(), which
// follows the sea size, depth and type.
export const ISLAND = Object.freeze(islandAt(BASE_SIZE, SHELF_DEFAULT, "reef"));
let live = URL_TYPE === ISLAND.type ? ISLAND : islandAt(BASE_SIZE, SHELF_DEFAULT, URL_TYPE);

// The one live island. Every reader (shaders, heightmap, swash solver, buoy,
// boat, coral, ripples) goes through this, so a size, depth or type change
// rebuilds the same object for all of them. A missing argument keeps the last value.
export function useIsland(size, depth, type) {
  const L = Math.max(40, Number(size) || live.size || BASE_SIZE);
  const D = Number(depth) > 0 ? Math.max(0.5, Number(depth)) : live.depth;
  const T = type ? islandTypeOf(type) : live.type;
  if (live.size !== L || live.depth !== D || live.type !== T || (live.tide || 0) !== liveTide) live = islandAt(L, D, T, { tide: liveTide });
  return live;
}

// Size only: keeps the live depth and type.
export function useIslandSize(size) {
  return useIsland(size);
}

export function currentIsland() {
  return live;
}

function hermite(s, y0, y1, m0, m1) {
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  return h00 * y0 + h10 * m0 + h01 * y1 + h11 * m1;
}

// Keep a hull in water. If the point is on land or shallower than minDepth,
// slide it out from the island centre to the nearest deep-enough contour.
export function clampToWater(x, z, depth, minDepth = 1.2, I = currentIsland()) {
  if (sandbarBed(x, z, depth, I) <= -minDepth) return [x, z];
  let dx = x - I.cx;
  let dz = z - I.cz;
  let len = Math.hypot(dx, dz);
  if (len < 1e-3) { dx = 1; dz = 0; len = 1; }
  const ux = dx / len;
  const uz = dz / len;
  let lo = len;
  let hi = Math.max(len + 1, I.Rbank * 1.12);
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) * 0.5;
    const bed = sandbarBed(I.cx + ux * mid, I.cz + uz * mid, depth, I);
    if (bed > -minDepth) lo = mid;
    else hi = mid;
  }
  return [I.cx + ux * hi, I.cz + uz * hi];
}

// Still-water depth at a point. Positive offshore, 0 on dry sand. The buoy,
// the section and the handles use this when the island is on, instead of the
// open-ocean relief, so they agree with the clamp.
export function stillDepth(x, z, depth, I = currentIsland()) {
  return Math.max(0, -sandbarBed(x, z, depth, I));
}

// The toe: 0 at the start, 1 on the floor. Slope a0 at the start, m through
// the middle, 0 on the floor, each change spread over a share b of the span.
// Its area is 1 because m = (1 - b a0 / 2) / (1 - b).
// Brief 24: the two-part toe (?bedramp=). Slope a0 eases to the ramp's sR over e, holds it to uK, eases
// to the scarp's sM over e, holds it, and eases to 0 over the last e. Area 1 (sM is solved for it).
export function islandToeRamp(u, a0, sR, uK, sM, e) {
  const A1 = (e * (a0 + sR)) / 2, A2 = A1 + sR * (uK - e), A3 = A2 + (e * (sR + sM)) / 2;
  if (u < e) return a0 * u + ((sR - a0) * u * u) / (2 * e);
  if (u < uK) return A1 + sR * (u - e);
  if (u < uK + e) { const t = u - uK; return A2 + sR * t + ((sM - sR) * t * t) / (2 * e); }
  if (u < 1 - e) return A3 + sM * (u - uK - e);
  return 1 - (sM * (1 - u) * (1 - u)) / (2 * e);
}
export function islandToe(u, a0, m, b) {
  if (u < b) return a0 * u + ((m - a0) * u * u) / (2 * b);
  if (u > 1 - b) return 1 - (m * (1 - u) * (1 - u)) / (2 * b);
  return (b * (a0 + m)) / 2 + m * (u - b);
}

function crownFade(t) {
  const k = Math.min(1, Math.max(0, (t - 0.75) / 0.25));
  return 1 - k * k * (3 - 2 * k);
}

// The physics bed. Buoy, boat, swash solver, heightmap and still-water depth
// read this. islandBedRel in ISLAND_GLSL is the same curve, term for term.
export function sandbarBed(x, z, depth, I = currentIsland()) {
  const dx = x - I.cx, dz = z - I.cz;
  const th = Math.atan2(dz, dx);
  // Lumpy outline. The same angles are in the GLSL.
  const lump = 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4);
  const r = Math.hypot(dx, dz) / Math.max(1 + lump, 0.75);
  const yFloor = -Math.max(depth, 0.5);
  // Past the foot of the toe (Rbank, inside the wall) the bed holds the shelf out to the corners.
  if (r >= I.Rbank) return yFloor;
  const Rb = I.Rberm;
  let y;
  let Rt0 = I.Rt0;
  if (I.type === "rocky" && r < I.Rt0) {
    y = rockyInner(r, I, dx, dz);
  } else if (I.reef && r > Rb) {
    const q = reefBed(r, th, I, yFloor);
    y = q[0]; Rt0 = q[1];
  } else if (r <= Rb) {
    // Flat crown into the berm. Slope is 0 at the centre and the face slope
    // where the beach starts, so the join is not a kink.
    if (I.crownK > 0) y = I.peak - (I.peak - I.yBerm) * Math.pow(r / Math.max(Rb, 1e-3), I.crownK);
    else y = hermite(r / Math.max(Rb, 1), I.peak, I.yBerm, 0, -I.faceSlope * Rb);
  } else if (r >= I.Rt0) {
    // Out to the shelf: the fore-reef (or the beach toe) with soft shoulders, C1 at both ends.
    const span = Math.max(I.Rbank - I.Rt0, 1);
    const R = I.toeRamp;
    y = I.yT0 - Math.max(I.yT0 - yFloor, 0) * (R && R[0] > 0 ? islandToeRamp((r - I.Rt0) / span, I.toeA0, R[0], R[1], R[2], R[3]) : islandToe((r - I.Rt0) / span, I.toeA0, I.toeM, I.toeShoulder));
  } else if (I.type === "beach") {
    y = beachFaceBed(r, th, I);
    if (r > I.Rbeach) {
      // The shoreface: Dean, then the nearshore zone (the slope eases from Dean's to zoneSlope over e).
      let yo;
      if (!(I.Rdean > 0) || r <= I.Rdean) yo = -I.deanA * (Math.pow(r - I.Rbeach + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3));
      else {
        const xd = I.Rdean - I.Rbeach;
        const yD = -I.deanA * (Math.pow(xd + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3));
        const aD = (2 / 3) * I.deanA * Math.pow(xd + I.deanX0, -1 / 3);
        const sZ = I.zoneSlope, t = r - I.Rdean, e = Math.min(6, 0.5 * (I.Rt0 - I.Rdean));
        yo = yD - (t < e ? aD * t + ((sZ - aD) * t * t) / (2 * e) : 0.5 * (aD + sZ) * e + sZ * (t - e));
      }
      // Where the shoreface is deeper than the face's bed it takes over, over blendK of depth:
      // exactly the face where it is not deeper, exactly the shoreface blendK past it, C1, and
      // never more than 1.15x the steeper of the two (beachHandOver).
      const d = y - yo;
      if (d > 0) y -= I.blendK * beachHandOver(d / I.blendK);
    }
  } else {
    const ease = I.ease > 0 ? I.ease : 8;
    const join0 = I.Rface - ease;
    const join1 = I.Rface + ease;
    if (r <= join0) {
      y = I.yBerm - I.faceSlope * (r - Rb);
    } else if (r < join1) {
      // Ease 0.08 down to 0.03 so the face does not meet the reef flat in a corner.
      const y0 = I.yBerm - I.faceSlope * (join0 - Rb);
      const y1 = I.yFace - I.shelfSlope * (join1 - I.Rface);
      const span = Math.max(join1 - join0, 1);
      y = hermite((r - join0) / span, y0, y1, -I.faceSlope * span, -I.shelfSlope * span);
    } else {
      y = I.yFace - I.shelfSlope * (r - I.Rface);
    }
  }
  // Berm crest and low crown dunes on the dry sand. Spurs and grooves on the
  // toe, so it is not a circular slope. Heights follow the peak scale.
  const scH = I.peak;
  // (Not on the rocky type: there Rb is the cliff top, and a crest would stand a lip on it and
  // lift the bench.)
  if (I.type !== "rocky") y += 0.16 * scH * Math.exp(-Math.pow((r - Rb) / 4, 2));
  // The dunes fade out over the outer quarter of the crown. They used to stop at Rberm, a step of up to 0.2 m.
  if (r < Rb && I.type !== "rocky") y += 0.1 * scH * Math.sin(0.42 * r + 2 * th) * Math.sin(0.28 * r - 3 * th) * crownFade(r / Rb);
  const uS = Math.min(1, Math.max(0, (r - Rt0) / Math.max(I.Rbank - Rt0, 1)));
  const sp = Math.sin(Math.PI * uS);
  y += I.spur * Math.sin(7 * th + 0.8) * sp * sp;
  return islandTideBed(Math.max(y, yFloor), yFloor, I.tide || 0);
}

// The reef's inner bed (r over the berm): the beach face, its ease onto the flat, the flat.
function reefInnerY(r, I) {
  const ease = I.ease > 0 ? I.ease : 8;
  const join0 = I.Rface - ease, join1 = I.Rface + ease;
  if (r <= join0) return I.yBerm - I.faceSlope * (r - I.Rberm);
  if (r < join1) {
    const y0 = I.yBerm - I.faceSlope * (join0 - I.Rberm);
    const y1 = I.yFace - I.shelfSlope * (join1 - I.Rface);
    const span = Math.max(join1 - join0, 1);
    return hermite((r - join0) / span, y0, y1, -I.faceSlope * span, -I.shelfSlope * span);
  }
  return I.yFace - I.shelfSlope * (r - I.Rface);
}
const reefDth = (a, b) => { const d = a - b; return d - 2 * Math.PI * Math.floor(d / (2 * Math.PI) + 0.5); };
// The reef's irregular bed outside the berm (#41), [y, reef edge radius]. All in the lump-normalised radius
// r and the angle th, and the same in the GLSL (reefBedG), term for term. Rface (the beach face) and Rbank
// (where the toe lands on the shelf) are the radial reef's, so the shelf cap, Rwall / Rland and the
// solver's depth bands are as they were; between them:
// - the reef edge Rt0 moves with the angle, from Rface (the flat only the face's 2 ease wide) out to 0.45 of
//   the way from the radial edge to Rbank, or less where that would steepen the toe past 1.35x the radial one
//   or 40 deg (reefWiden): 8 m to 25 m of flat at 250 m, 32 to 85 at 1000 (3x, 2.7x), wide round thW, narrow
//   elsewhere. The toe runs from there to Rbank, its start slope the flat's, so it is
//   steeper where the flat is wide.
// - passes: nCh channels about 5 sqrt(s) m half-wide (s = size / 250) cut across the flat and the crest,
//   deepening to 2.5 sqrt(s) m under the flat seaward.
// - spur and groove on the crest and the upper fore-reef, about 7.5 m apart on the radial reef edge (the spacing
//   and the height wander along it), 0.2 to 1.8 m of relief (less under a shallow flat, so it never dries).
// - a terrace on the fore-reef round thT, 3.5 + 1.5 sqrt(s) m deep (at most half the shelf), out to 0.55 of the
//   toe, where it drops to the toe again: the swell starts breaking further out over it.
function reefBed(r, th, I, yFloor) {
  const L = I.reef, sq = Math.sqrt(I.size / 250);
  const sm = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const ease = I.ease > 0 ? I.ease : 8, Rf = I.Rface;
  const qa = 0.5 + 0.5 * (0.62 * Math.cos(th - L.thW) + 0.25 * Math.sin(2 * (th - L.thW) + 1.3) + 0.13 * Math.sin(5 * th + L.thW));
  const Rhi = I.Rt0 + reefWiden(I.Rbank - I.Rt0, I.yT0 - yFloor);
  const R0 = Rf + (Rhi - Rf) * qa * qa;
  const spanT = Math.max(I.Rbank - R0, 1);
  let y;
  if (r >= R0) {
    const y0 = reefInnerY(R0, I);
    const sl0 = (reefInnerY(R0 - 0.5, I) - y0) / 0.5;
    const dropT = Math.max(y0 - yFloor, 0.01), B = I.toeShoulder;
    const a0 = Math.min((sl0 * spanT) / dropT, 1.6 / B), mT = (1 - (B * a0) / 2) / (1 - B);
    y = y0 - dropT * islandToe((r - R0) / spanT, a0, mT, B);
  } else {
    y = reefInnerY(r, I);
  }
  const wIn = sm(Rf - ease, Rf - 0.4 * ease, r);
  if (wIn > 0 && L.nCh > 0) {
    const yCh = I.yFace - 0.6 - 2.5 * sq * sm(Rf - 0.5 * ease, R0 + 0.15 * spanT, r);
    let g = 0;
    for (let i = 0; i < 3; i += 1) if (i < L.nCh) { const u = (reefDth(th, L.ch[i]) * r) / (5 * sq); g = Math.max(g, Math.exp(-u * u)); }
    y += (Math.min(y, yCh) - y) * g * wIn;
  }
  const wS = sm(R0 - 0.35 * (R0 - (Rf - ease)), R0, r) * (1 - sm(R0 + 0.1 * spanT, R0 + 0.3 * spanT, r));
  if (wS > 0) {
    const aS = 0.9 * (0.6 + 0.4 * Math.sin(3 * th + 2.1 + L.thW)) * (0.65 + 0.35 * Math.sin(17 * th + 1.1)) * Math.min(1, -I.yT0 / 2.5);
    y += aS * wS * Math.sin(reefSpurN(I) * th + 1.3 * Math.sin(2 * th + L.thW) + 0.9 * Math.sin(9 * th + 0.7));
  }
  if (r > R0) {
    // (never shallower than the flat's deepest point, so the terrace cannot lift the bed where the toe starts)
    const dT = Math.max(Math.min(3.5 + 1.5 * sq, 0.5 * -yFloor), 1 - I.yT0 + 0.45 * I.shelfSlope * (I.Rbank - I.Rt0));
    const uT = reefDth(th, L.thT) / 0.5;
    const gT = Math.exp(-uT * uT) * (1 - sm(R0 + 0.55 * spanT, R0 + 0.75 * spanT, r));
    y += (Math.max(y, -dT - 0.03 * (r - R0)) - y) * gT;
  }
  return [y, R0];
}
// How far the widest flat runs past the radial reef edge: 0.45 of the toe, but never so far that the toe's
// mean slope passes 1.35 times the radial one or 40 deg, whichever is steeper, and always a metre short of
// Rbank (span, drop: the radial toe's).
const reefWiden = (span, drop) => Math.max(0, Math.min(Math.min(0.45 * span, span - 1), span - drop / Math.max((1.35 * drop) / Math.max(span, 1), 0.84)));
const reefSpurN = (I) => Math.max(8, Math.round((2 * Math.PI * I.Rt0) / 7.5));

// The hand-over, in units of blendK: g(u) for u = (face bed - shoreface) / blendK, 0 with slope 0
// at u = 0, and u itself from u = 1 on (slope 1). Its slope rises to 1.15 by u = 0.15 and eases back to 1,
// so the bed is never more than 1.15x as steep as the shoreface it is catching up with.
function beachHandOver(u) {
  if (u >= 1) return u;
  if (u <= 0.15) return (1.15 * u * u) / 0.3;
  const v = u - 0.15;
  return 0.08625 + 1.15 * v - (0.15 * v * v) / 1.7;
}
// The beach inside Rt0 before the shoreface takes over: the swash face (#19), straight from the berm
// at faceSlope down to 0.85 hFace (RfaceS). Without a bar: a knee over kneeW where the slope eases
// to 0, then a terrace at hFace. With one (#18): the face runs on into the trough (C1, flat at its
// foot), a cosine up to the crest, then either the crest's depth held or a cosine down into the
// outer trough and up to the outer crest, held. The crests rise and fall a little alongshore
// (barVar). ISLAND_CORE_GLSL has the same lines.
function beachCos(u, a, b) {
  return a + (b - a) * (0.5 - 0.5 * Math.cos(Math.PI * Math.min(1, Math.max(0, u))));
}
function beachFaceBed(r, th, I) {
  if (r <= I.RfaceS) return I.yBerm - I.faceSlope * (r - I.Rberm);
  if (!(I.nBars > 0)) {
    const t = Math.min(r - I.RfaceS, I.kneeW);
    return -0.85 * I.hFace - I.faceSlope * (t - (t * t) / (2 * I.kneeW));
  }
  if (r < I.RtrC) {
    const w = I.RtrC - I.RfaceS;
    return hermite((r - I.RfaceS) / w, -0.85 * I.hFace, I.yTr, -I.faceSlope * w, 0);
  }
  const v = 1 + I.barVar * (0.67 * Math.sin(2 * th + 0.6) + 0.33 * Math.sin(5 * th + 2.3));
  const c1 = I.yC1 * v;
  if (r < I.Rc1) return beachCos((r - I.RtrC) / (I.Rc1 - I.RtrC), I.yTr, c1);
  if (!(I.nBars > 1)) return c1;
  if (r < I.Rtr2) return beachCos((r - I.Rc1) / (I.Rtr2 - I.Rc1), c1, I.yTr2);
  return beachCos((r - I.Rtr2) / (I.Rc2 - I.Rtr2), I.yTr2, I.yC2 * v);
}

// The visual sister. With the island off the block draws its open floor at
// VISUAL_CUT (38%) of the real column. With it on, the drawn island is the physics
// bed passed through one map: kept at real height down to K (the shallows, so the
// waterline does not move), then, by the island's visSquash (0..1), squeezed so
// that -depth lands on the drawn 38% floor T. visSquash is 1 only when the whole
// wall has reached the shelf; a bed that has not is drawn at its real height, so
// the side walls, the buoy, the section and the bake all show the same bed. The
// map is C1 at K (slope 1) and monotone for any squash.
// The drawn shelf under the open-floor height T (38% of -depth + relief): T itself
// at full squash, the real -depth + relief at none.
export function islandDrawnShelf(T, squash) {
  const q = Math.min(1, Math.max(0, squash));
  return T + (T / VISUAL_CUT - T) * (1 - q);
}
export function islandVisMap(y, T, depth, keep, squash = 1) {
  const K = Math.min(keep, 0.75 * -T);
  if (y >= -K) return y;
  const q = Math.min(1, Math.max(0, squash));
  const D = Math.max(depth, 0.5);
  const span = Math.max(D - K, 1e-3);
  const u = Math.min(1, Math.max(0, (-K - y) / span));
  const c = Math.min(1, Math.max(0.02, (-K - T) / span));
  const a = 1 / c - 1;
  const v = Math.max(-K - (span * u) / (1 + a * u), T);
  return Math.max(y + (v - y) * q, islandDrawnShelf(T, q));
}
// The drawn floor and wall-bottom vertex height for a visual bed height yv over
// the drawn shelf Tv: sunk 8 cm under the analytic sand on the bank (none
// on the open shelf), and under the free surface at the waterline.
export function islandFloorSink(yv, Tv) {
  const t = Math.min(1, Math.max(0, (yv - Tv) / 0.4));
  let y = yv - 0.08 * t * t * (3 - 2 * t);
  if (yv < 0.2) y = Math.min(y, -0.14);
  return y;
}
export function sandbarBedVisual(x, z, depth, I, yOpenV) {
  return islandVisMap(sandbarBed(x, z, depth, I), yOpenV, depth, I.visKeep, I.visSquash);
}
// One floor-grid / wall-bottom vertex (fftView islandFloorV), island on.
export function islandFloorVisual(x, z, depth, I, yOpenV) {
  return islandFloorSink(sandbarBedVisual(x, z, depth, I, yOpenV), islandDrawnShelf(yOpenV, I.visSquash));
}

// The beach page's bound on the bed's slope (view.js: the four-tap bed box stands down where the
// centre is too deep for any shore paint, and this is what bounds the box mean from the centre). The
// largest |grad| of sandbarBed over the beach outside the crown, on a polar grid (128 angles, 0.2 m),
// with 30% and 0.02 of margin; the sampled taps the skip can reach stay under it (0.13-0.32 against
// 0.30-0.44 at the caps). The crown (r < Rberm, where the ripples' angle term is not smooth at the
// centre) is left out: it stands above yBerm, more than 1.7 m of this slope from any centre deep
// enough to skip, or the bound is made too large to skip at all. 0 off the beach (unused).
const TAP_SLOPE = new WeakMap();
function islandTapSlope(I) {
  if (I.type !== "beach") return 0;
  if (TAP_SLOPE.has(I)) return TAP_SLOPE.get(I);
  const D = I.depth, NA = 128, dr = 0.2, dt = (2 * Math.PI) / NA / 8;
  let g = 0;
  for (let a = 0; a < NA; a += 1) {
    const th = (a / NA) * 2 * Math.PI, c = Math.cos(th), sn = Math.sin(th), c2 = Math.cos(th + dt), s2 = Math.sin(th + dt);
    for (let r = I.Rberm; r < I.Rbank + 1; r += dr) {
      const b0 = sandbarBed(I.cx + r * c, I.cz + r * sn, D, I);
      const gr = (sandbarBed(I.cx + (r + dr) * c, I.cz + (r + dr) * sn, D, I) - b0) / dr;
      const gt = (sandbarBed(I.cx + r * c2, I.cz + r * s2, D, I) - b0) / (r * dt);
      g = Math.max(g, Math.hypot(gr, gt));
    }
  }
  let G = 1.3 * g + 0.02;
  if (!((I.yBerm + 0.8) / G > 1.7)) G = 1e3;
  TAP_SLOPE.set(I, G);
  return G;
}
function islandDeanK(I) {
  if (I.type !== "beach") return [I.crownK || 0, 0, 0, 0];
  const x23 = Math.pow(I.deanX0, 2 / 3);
  if (!(I.Rdean > 0)) return [I.crownK || 0, x23, 0, 0];
  const xd = I.Rdean - I.Rbeach;
  return [I.crownK || 0, x23, -I.deanA * (Math.pow(xd + I.deanX0, 2 / 3) - x23), (2 / 3) * I.deanA * Math.pow(xd + I.deanX0, -1 / 3)];
}
// Uniform values for ISLAND_GLSL. Every program that draws the island sets these.
export function islandUniformVecs(I, cx = I.cx, cz = I.cz) {
  return {
    uIslandC: [cx, cz],
    uIsA: [I.Rberm, I.type === "rocky" ? I.Rshore : I.Rface, I.type === "rocky" ? I.crownSlope : I.ease, I.peak],
    uIsB: [I.yBerm, I.yFace, I.faceSlope, I.shelfSlope],
    uIsC: [I.type === "beach" ? 1 : 0, I.type === "rocky" ? I.scale : I.deanA, I.deanX0, I.Rbeach],
    uIsD: [I.Rt0, I.yT0, I.Rbank, I.toeA0],
    uIsE: [I.toeM, I.spur, I.visKeep, I.toeShoulder],
    uIsF: [Number.isFinite(I.visSquash) ? I.visSquash : 1, I.Rdean > 0 ? I.Rdean : 0, I.type === "rocky" ? I.crownRelief : I.zoneSlope || 0, I.type === "rocky" ? 1 : 0],
    uIsG: [I.hFace || 0, I.RfaceS || 0, I.kneeW || 0, I.blendK || 0],
    // The beach's crown exponent, then the Dean terms that depend on the island alone, worked out once
    // here instead of in every bed call of every pixel: x0^(2/3), and the depth and slope where the Dean
    // shoreface hands over to the nearshore zone (0 without a zone).
    uIsK: islandDeanK(I),
    uIsH: [I.nBars > 0 ? I.RtrC : 0, I.yTr || 0, I.Rc1 || 0, I.yC1 || 0],
    uIsI: [I.nBars > 1 ? I.Rtr2 : 0, I.yTr2 || 0, I.Rc2 || 0, I.yC2 || 0],
    // .z: the tide (#42, islandTideBed), m
    uIsJ: [I.barVar || 0, islandTapSlope(I), I.tide || 0, 0],
    uIsR: I.reef ? [I.reef.thW, I.reef.thT, I.reef.nCh, reefSpurN(I)] : [0, 0, 0, 0],
    uIsS: I.reef ? [I.reef.ch[0], I.reef.ch[1], I.reef.ch[2], I.size / 250] : [0, 0, 0, 1],
    // Brief 24: the beach's two-part toe (?bedramp=), islandToeRamp; all 0 = the old toe.
    uIsT: I.toeRamp ? I.toeRamp.slice() : [0, 0, 0, 0],
  };
}
export function setIslandUniforms(gl, program, I, cx, cz) {
  const v = islandUniformVecs(I, Number.isFinite(cx) ? cx : I.cx, Number.isFinite(cz) ? cz : I.cz);
  for (const [name, val] of Object.entries(v)) {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) continue;
    if (val.length === 2) gl.uniform2f(loc, val[0], val[1]);
    else gl.uniform4f(loc, val[0], val[1], val[2], val[3]);
  }
}

// The island in GLSL, scalar only, so tools/island-profile.mjs can run this very
// text on the CPU against sandbarBed. Needs the uniforms in ISLAND_GLSL.
// It is built for one type: the type is fixed for the page (a type pick reloads), and the GPU
// pays for every line of a shader, branched off or not (the compiler may flatten the branch
// and keeps the registers). So the reef's bed has no rock or beach lines in it, the beach's no
// rock or reef flat, the rocky's no beach or reef flat (#17-#19: about 4 fps on the reef).
const GLSL_TOE = `  } else if (r >= Rt0) {
    float spanT = max(Rbank - Rt0, 1.0);
    y = yT0 - max(yT0 - yFloor, 0.0) * islandToe((r - Rt0) / spanT, uIsD.w, uIsE.x, uIsE.w);
`;
const GLSL_REEF_IRR = `float reefInnerY(float r) {
  float ease = uIsA.z > 0.0 ? uIsA.z : 8.0;
  float join0 = uIsA.y - ease, join1 = uIsA.y + ease;
  if (r <= join0) return uIsB.x - uIsB.z * (r - uIsA.x);
  if (r < join1) {
    float y0 = uIsB.x - uIsB.z * (join0 - uIsA.x);
    float y1 = uIsB.y - uIsB.w * (join1 - uIsA.y);
    float span = max(join1 - join0, 1.0);
    return iHermite((r - join0) / span, y0, y1, -uIsB.z * span, -uIsB.w * span);
  }
  return uIsB.y - uIsB.w * (r - uIsA.y);
}
float reefDth(float a, float b) { float d = a - b; return d - 6.2831853 * floor(d / 6.2831853 + 0.5); }
// (#41) island.js reefBed, term for term: the reef edge radius on this angle, and the bed outside the berm.
float reefRt0(float th, float yFloor) {
  float qa = 0.5 + 0.5 * (0.62 * cos(th - uIsR.x) + 0.25 * sin(2.0 * (th - uIsR.x) + 1.3) + 0.13 * sin(5.0 * th + uIsR.x));
  float spanB = uIsD.z - uIsD.x, dropB = uIsD.y - yFloor;
  float Rhi = uIsD.x + max(0.0, min(min(0.45 * spanB, spanB - 1.0), spanB - dropB / max(1.35 * dropB / max(spanB, 1.0), 0.84)));
  return uIsA.y + (Rhi - uIsA.y) * qa * qa;
}
float reefBedG(float r, float th, float yFloor, float R0) {
  float sq = sqrt(uIsS.w);
  float ease = uIsA.z > 0.0 ? uIsA.z : 8.0, Rf = uIsA.y;
  float spanT = max(uIsD.z - R0, 1.0);
  float y;
  if (r >= R0) {
    float y0 = reefInnerY(R0);
    float sl0 = (reefInnerY(R0 - 0.5) - y0) / 0.5;
    float dropT = max(y0 - yFloor, 0.01), B = uIsE.w;
    float a0 = min(sl0 * spanT / dropT, 1.6 / B), mT = (1.0 - B * a0 * 0.5) / (1.0 - B);
    y = y0 - dropT * islandToe((r - R0) / spanT, a0, mT, B);
  } else {
    y = reefInnerY(r);
  }
  float wIn = smoothstep(Rf - ease, Rf - 0.4 * ease, r);
  if (wIn > 0.0 && uIsR.z > 0.5) {
    float yCh = uIsB.y - 0.6 - 2.5 * sq * smoothstep(Rf - 0.5 * ease, R0 + 0.15 * spanT, r);
    float g = 0.0, u;
    u = reefDth(th, uIsS.x) * r / (5.0 * sq); g = max(g, exp(-u * u));
    if (uIsR.z > 1.5) { u = reefDth(th, uIsS.y) * r / (5.0 * sq); g = max(g, exp(-u * u)); }
    if (uIsR.z > 2.5) { u = reefDth(th, uIsS.z) * r / (5.0 * sq); g = max(g, exp(-u * u)); }
    y += (min(y, yCh) - y) * g * wIn;
  }
  float wS = smoothstep(R0 - 0.35 * (R0 - (Rf - ease)), R0, r) * (1.0 - smoothstep(R0 + 0.1 * spanT, R0 + 0.3 * spanT, r));
  if (wS > 0.0) {
    float aS = 0.9 * (0.6 + 0.4 * sin(3.0 * th + 2.1 + uIsR.x)) * (0.65 + 0.35 * sin(17.0 * th + 1.1)) * min(1.0, -uIsD.y / 2.5);
    y += gSpurK * aS * wS * sin(uIsR.w * th + 1.3 * sin(2.0 * th + uIsR.x) + 0.9 * sin(9.0 * th + 0.7));
  }
  if (r > R0) {
    float dT = max(min(3.5 + 1.5 * sq, 0.5 * -yFloor), 1.0 - uIsD.y + 0.45 * uIsB.w * (uIsD.z - uIsD.x));
    float u = reefDth(th, uIsR.y) / 0.5;
    float gT = exp(-u * u) * (1.0 - smoothstep(R0 + 0.55 * spanT, R0 + 0.75 * spanT, r));
    y += (max(y, -dT - 0.03 * (r - R0)) - y) * gT;
  }
  return y;
}
`;
const GLSL_BED = {
  reefIrr: `  if (r <= Rb) {
    y = iHermite(r / max(Rb, 1.0), peak, yB, 0.0, -face * Rb);
  } else {
    Rt0 = reefRt0(th, yFloor);
    y = reefBedG(r, th, yFloor, Rt0);
  }
`,
  reef: `  if (r <= Rb) {
    y = iHermite(r / max(Rb, 1.0), peak, yB, 0.0, -face * Rb);
${GLSL_TOE}  } else {
    float Rf = uIsA.y;
    float ease = uIsA.z > 0.0 ? uIsA.z : 8.0;
    float join0 = Rf - ease;
    float join1 = Rf + ease;
    if (r <= join0) {
      y = yB - face * (r - Rb);
    } else if (r < join1) {
      float y0 = yB - face * (join0 - Rb);
      float y1 = uIsB.y - uIsB.w * (join1 - Rf);
      float spanJ = max(join1 - join0, 1.0);
      y = iHermite((r - join0) / spanJ, y0, y1, -face * spanJ, -uIsB.w * spanJ);
    } else {
      y = uIsB.y - uIsB.w * (r - Rf);
    }
  }
`,
  beach: `  if (r <= Rb) {
    y = peak - (peak - yB) * pow(max(r / max(Rb, 0.001), 1e-6), uIsK.x);
${GLSL_TOE}  } else {
    float Rw = uIsC.w;
    if (r <= uIsG.y) y = yB - face * (r - Rb);
    else if (uIsH.x <= 0.0) {
      float tk = min(r - uIsG.y, uIsG.z);
      y = -0.85 * uIsG.x - face * (tk - tk * tk / (2.0 * uIsG.z));
    } else if (r < uIsH.x) {
      float wT = uIsH.x - uIsG.y;
      y = iHermite((r - uIsG.y) / wT, -0.85 * uIsG.x, uIsH.y, -face * wT, 0.0);
    } else {
      // The crests' alongshore rise and fall, 0.67 sin(2 th + 0.6) + 0.33 sin(5 th + 2.3), from the unit
      // vector's powers (no trig), and one bar segment picked, then drawn once.
      float bv = 1.0 + uIsJ.x * (${trig("2", 0.6, 0.67)} + ${trig("5", 2.3, 0.33)});
      float c1 = uIsH.w * bv;
      float uB = 1.0, yA = c1, yZ = c1;
      if (r < uIsH.z) { uB = (r - uIsH.x) / (uIsH.z - uIsH.x); yA = uIsH.y; }
      else if (uIsI.x <= 0.0) uB = 1.0;
      else if (r < uIsI.x) { uB = (r - uIsH.z) / (uIsI.x - uIsH.z); yZ = uIsI.y; }
      else { uB = (r - uIsI.x) / (uIsI.z - uIsI.x); yA = uIsI.y; yZ = uIsI.w * bv; }
      y = beachCos(uB, yA, yZ);
    }
    if (r > Rw) {
      float yo = 0.0;
      if (uIsF.y <= 0.0 || r <= uIsF.y) yo = -uIsC.y * (pow(r - Rw + uIsC.z, 2.0 / 3.0) - uIsK.y);
      else {
        float yD = uIsK.z;
        float aD = uIsK.w;
        float sZ = uIsF.z;
        float t = r - uIsF.y;
        float e = min(6.0, 0.5 * (Rt0 - uIsF.y));
        yo = yD - (t < e ? aD * t + (sZ - aD) * t * t / (2.0 * e) : 0.5 * (aD + sZ) * e + sZ * (t - e));
      }
      float dd = y - yo;
      if (dd > 0.0) y -= uIsG.w * beachHandOver(dd / uIsG.w);
    }
  }
`,
  // Rocky: crown (uIsA.z its end slope), cliff to uIsA.y, bench at uIsB.y dipping at uIsB.w.
  rocky: `  if (r < Rt0) {
    float Rs = uIsA.y;
    if (r <= Rb) {
      float tC = r / max(Rb, 1.0);
      float relief = uIsF.z;
      y = iHermite(tC, peak - relief, yB, 0.0, -uIsA.z * Rb) + relief * 0.5 * (1.0 + rockRelief(rx / uIsC.y, rz / uIsC.y)) * (1.0 - smoothstep(0.7, 1.0, tC));
    }
    else if (r < Rs) {
      float W = max(Rs - Rb, 0.001);
      float H = yB - uIsB.y;
      y = yB - H * rockFace((r - Rb) / W, uIsA.z * W / H, uIsB.w * W / H, ${ROCK_FILLET.toFixed(4)});
    } else y = uIsB.y - uIsB.w * (r - Rs);
${GLSL_TOE.replace("  } else if (r >= Rt0) {", "  } else {")}  }
`,
};
const GLSL_HELPERS = {
  reef: "",
  beach: `float beachCos(float u, float a, float b) {
  return a + (b - a) * (0.5 - 0.5 * cos(3.14159265 * clamp(u, 0.0, 1.0)));
}
float beachHandOver(float u) {
  if (u >= 1.0) return u;
  if (u <= 0.15) return 1.15 * u * u / 0.3;
  float v = u - 0.15;
  return 0.08625 + 1.15 * v - 0.15 * v * v / 1.7;
}
`,
  rocky: `float rockRelief(float u, float v) {
  return 0.45 * sin(0.52 * u + 0.9) * sin(0.47 * v + 2.3) + 0.3 * sin(0.38 * u + 0.61 * v + 1.1) + 0.25 * sin(1.15 * u - 0.83 * v + 0.4);
}
float rockFace(float u, float s0, float s1, float b) {
  float m = (1.0 - b * (s0 + s1) * 0.5) / (1.0 - b);
  if (u < b) return s0 * u + (m - s0) * u * u / (2.0 * b);
  if (u > 1.0 - b) return 1.0 - s1 * (1.0 - u) - (m - s1) * (1.0 - u) * (1.0 - u) / (2.0 * b);
  return b * (s0 + m) * 0.5 + m * (u - b);
}
`,
};
// The sand crown's berm bump and its low ripples (not on the rocky crown, which has its own relief).
const GLSL_CROWN_SAND = `  float rb4 = (r - Rb) / 4.0;
  y += 0.16 * peak * exp(-rb4 * rb4);
  if (r < Rb) y += 0.1 * peak * sin(0.42 * r + 2.0 * th) * sin(0.28 * r - 3.0 * th) * (1.0 - smoothstep(0.75, 1.0, r / max(Rb, 1.0)));
`;
// a sin(n th + b) from the unit vector's n-th power (zc, zs: cos and sin of n th), for the beach page.
function trig(n, b, a = 1) {
  const f = (v) => v.toFixed(8);
  return `${f(a * Math.cos(b))} * zs${n} + ${f(a * Math.sin(b))} * zc${n}`;
}
// The angle terms in the beach's bed. The beach's toe runs out to the box wall, so nearly every sea
// pixel and vertex runs the whole bed, at 15-17 call sites a program. Its atan and 8 sines of the
// angle cost more than the rest of the beach bed: here they are cos / sin (n th) from the powers of the
// unit vector (complex products, exact to float). The same numbers as the JS bed's own trig (1e-6 m).
const GLSL_HEAD_ANGLE = {
  polar: `  float th = rx * rx + rz * rz < 1e-6 ? 0.0 : atan(rz, rx); // (#140: atan(0, 0) at the centre is NaN)
  float lump = 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4);
  float r = sqrt(rx * rx + rz * rz) / max(1.0 + lump, 0.75);
`,
  powers: `  float rho = sqrt(rx * rx + rz * rz);
  float zc1 = rho > 0.0 ? rx / rho : 1.0, zs1 = rho > 0.0 ? rz / rho : 0.0;
  float zc2 = zc1 * zc1 - zs1 * zs1, zs2 = 2.0 * zc1 * zs1;
  float zc3 = zc2 * zc1 - zs2 * zs1, zs3 = zs2 * zc1 + zc2 * zs1;
  float zc5 = zc3 * zc2 - zs3 * zs2, zs5 = zs3 * zc2 + zc3 * zs2;
  float zc7 = zc5 * zc2 - zs5 * zs2, zs7 = zs5 * zc2 + zc5 * zs2;
  float zc8 = zc5 * zc3 - zs5 * zs3, zs8 = zs5 * zc3 + zc5 * zs3;
  float lump = 0.055 * zs3 + 0.032 * (${trig("5", 1.7)}) + 0.018 * (${trig("8", 0.4)});
  float r = rho / max(1.0 + lump, 0.75);
`,
};
// The beach's crown ripples: sin(0.42 r + 2 th) sin(0.28 r - 3 th), expanded on the same powers.
const GLSL_CROWN_SAND_POWERS = GLSL_CROWN_SAND.replace(
  "sin(0.42 * r + 2.0 * th) * sin(0.28 * r - 3.0 * th)",
  "(sin(0.42 * r) * zc2 + cos(0.42 * r) * zs2) * (sin(0.28 * r) * zc3 - cos(0.28 * r) * zs3)");
export function islandCoreGlsl(type = URL_TYPE) {
  const t = islandTypeOf(type);
  const pw = t === "beach";
  return `
float iHermite(float s, float y0, float y1, float m0, float m1) {
  float s2 = s * s;
  float s3 = s2 * s;
  return (2.0 * s3 - 3.0 * s2 + 1.0) * y0 + (s3 - 2.0 * s2 + s) * m0 + (-2.0 * s3 + 3.0 * s2) * y1 + (s3 - s2) * m1;
}
float islandToe(float u, float a0, float m, float b) {
  if (u < b) return a0 * u + (m - a0) * u * u / (2.0 * b);
  if (u > 1.0 - b) return 1.0 - m * (1.0 - u) * (1.0 - u) / (2.0 * b);
  return b * (a0 + m) * 0.5 + m * (u - b);
}
${t === "beach" && bedRamp ? `float islandToeRamp(float u, float a0, float sR, float uK, float sM, float e) {
  float A1 = e * (a0 + sR) * 0.5;
  float A2 = A1 + sR * (uK - e);
  float A3 = A2 + e * (sR + sM) * 0.5;
  if (u < e) return a0 * u + (sR - a0) * u * u / (2.0 * e);
  if (u < uK) return A1 + sR * (u - e);
  if (u < uK + e) { float t = u - uK; return A2 + sR * t + (sM - sR) * t * t / (2.0 * e); }
  if (u < 1.0 - e) return A3 + sM * (u - uK - e);
  return 1.0 - sM * (1.0 - u) * (1.0 - u) / (2.0 * e);
}
` : ""}${GLSL_HELPERS[t]}// (#41) How much of the spur-and-groove relief the drawn bed shows: 1 (all of it, the physics bed, and
// island.js reefBed's own) unless a drawing stage fades it out under a coarse pixel footprint, where its
// 7.5 m spacing read as a comb. It never moves the physics: only the floor's drawn height and colour and
// the sea's depth tint at range set it.
float gSpurK = 1.0;
${t === "reef" && !reefOld ? GLSL_REEF_IRR : ""}float islandBedRel(float rx, float rz, float D) {
${GLSL_HEAD_ANGLE[pw ? "powers" : "polar"]}  float yFloor = -max(D, 0.5);
  float Rbank = uIsD.z;
  if (r >= Rbank) return yFloor;
  float Rb = uIsA.x;
  float peak = uIsA.w;
  float yB = uIsB.x;
  float face = uIsB.z;
  float Rt0 = uIsD.x;
  float yT0 = uIsD.y;
  float y = 0.0;
${t === "beach" && bedRamp ? GLSL_BED.beach.replace("islandToe((r - Rt0) / spanT, uIsD.w, uIsE.x, uIsE.w)", "(uIsT.x > 0.0 ? islandToeRamp((r - Rt0) / spanT, uIsD.w, uIsT.x, uIsT.y, uIsT.z, uIsT.w) : islandToe((r - Rt0) / spanT, uIsD.w, uIsE.x, uIsE.w))") : GLSL_BED[t === "reef" && !reefOld ? "reefIrr" : t]}${t === "rocky" ? "" : pw ? GLSL_CROWN_SAND_POWERS : GLSL_CROWN_SAND}  float uS = clamp((r - Rt0) / max(Rbank - Rt0, 1.0), 0.0, 1.0);
  float sp = sin(3.14159265 * uS);
  y += uIsE.y * ${pw ? `(${trig("7", 0.8)})` : "sin(7.0 * th + 0.8)"} * sp * sp;
  y = max(y, yFloor);
  // #42 the tide (uIsJ.z, islandTideBed): the bed let down by it, eased to nothing at the shelf
  float tR = min(${TIDE_EASE.toFixed(1)}, max(0.375, -0.75 * yFloor));
  float tU = clamp((y - yFloor) / tR, 0.0, 1.0);
  return max(y - uIsJ.z * tU * tU * (3.0 - 2.0 * tU), yFloor);
}
float islandDrawnShelf(float T) {
  return T + (T / ${VISUAL_CUT.toFixed(4)} - T) * (1.0 - clamp(uIsF.x, 0.0, 1.0));
}
float islandVisMap(float y, float T, float D) {
  float K = min(uIsE.z, 0.75 * -T);
  if (y >= -K) return y;
  float q = clamp(uIsF.x, 0.0, 1.0);
  float span = max(max(D, 0.5) - K, 0.001);
  float u = clamp((-K - y) / span, 0.0, 1.0);
  float c = clamp((-K - T) / span, 0.02, 1.0);
  float a = 1.0 / c - 1.0;
  float v = max(-K - span * u / (1.0 + a * u), T);
  return max(y + (v - y) * q, islandDrawnShelf(T));
}
float islandFloorSink(float yv, float Tv) {
  float y = yv - 0.08 * smoothstep(0.0, 0.4, yv - Tv);
  if (yv < 0.2) y = min(y, -0.14);
  return y;
}
`;
}
export const ISLAND_CORE_GLSL = islandCoreGlsl(URL_TYPE);
// Declarations and the physics bed, for any program (vertex or fragment).
export const ISLAND_GLSL = `
uniform vec2 uIslandC;
uniform vec4 uIsA; // Rberm, Rface, ease, peak (rocky: crown edge, cliff foot, crown end slope, peak)
uniform vec4 uIsB; // yBerm, yFace, faceSlope, shelfSlope (rocky: cliff top, bench, cliff mean slope, bench dip)
uniform vec4 uIsC; // type (0 reef, 1 beach), Dean A (rocky: the island scale, size / 250), Dean x0, Rbeach (waterline)
uniform vec4 uIsD; // toe start radius, toe start height, Rbank, toe start slope (drop / span units)
uniform vec4 uIsE; // toe mid slope (drop / span units), spur height, visual keep depth, toe shoulder
uniform vec4 uIsF; // visual squash (1: drawn at the 38% cut, 0: real height), end of the Dean shoreface before the nearshore zone (0: none), zone slope (rocky: crown relief), rocky (1) or not (0)
uniform vec4 uIsG; // beach swash face: terrace depth hFace, end of its straight part, knee length, shoreface blend depth
uniform vec4 uIsK; // beach crown exponent (0: the reef's cubic crown or the rocky crown), Dean x0^(2/3), depth and slope at the end of the Dean shoreface (beach)
uniform vec4 uIsH; // beach bar: trough foot radius (0: no bar), trough depth, crest radius, crest depth
uniform vec4 uIsI; // beach outer bar: trough foot radius (0: none), its depth, crest radius, crest depth
uniform vec4 uIsJ; // beach bar crests' alongshore rise and fall (share of the depth), the bed's slope bound (view.js), the tide (m, #42), unused
uniform vec4 uIsR; // the reef's layout (#41, reefBed): wide-flat angle thW, terrace angle thT, passes nCh, spur count
uniform vec4 uIsS; // the reef's pass angles (3), size / 250
uniform vec4 uIsT; // brief 24, the beach's two-part toe (?bedramp=): ramp slope, ramp end, scarp slope, ease (drop / span units); 0 = old
${ISLAND_CORE_GLSL}
float islandBedD(vec2 xz, float D) {
  vec2 rel = xz - uIslandC;
  return islandBedRel(rel.x, rel.y, D);
}
`;
// The beach page's sea programs ask for the bed at their own point several times a vertex or pixel (the
// sea fragment four times at vSea.xy: the shallows' column, the foam's shoal fade, the surf, the shore
// box), and on the beach the bed runs out to the box wall, so nearly every one of them runs it whole.
// islandBedOnce(src, sites) gives src islandBedAt(xz): the bed, kept for the last point it was asked
// for, so the same point costs one bed. Each site (its exact text, once in src) is switched to it. The
// value is islandBed's own, bit for bit. Built in on the beach page only (the reef's and rocky's text
// is as it was).
export function islandBedOnce(src, sites) {
  const def = "float islandBed(vec2 xz) { return islandBedD(xz, depth); }\n";
  const one = (a, b) => { if (src.split(a).length !== 2) throw new Error(`islandBedOnce: "${a}" is not once in the program`); src = src.replace(a, b); };
  one(def, def + "vec2 gBedK = vec2(1e30);\nfloat gBedV = 0.0;\nfloat islandBedAt(vec2 xz) { if (xz != gBedK) { gBedK = xz; gBedV = islandBed(xz); } return gBedV; }\n");
  for (const s of sites) one(s, s.replace("islandBed(", "islandBedAt("));
  return src;
}
// The physics bed and its visual sister in a program with the depth uniform and
// bedRelief (BED_GLSL): islandBed, islandBedVis (the drawn bank) and islandFloorV
// (the floor grid and wall-bottom vertex height, over the drawn shelf).
// The swash solver's drawn weight at its outer edge (#41). It was 1 - smoothstep(0.80, 0.96) of the
// Euclidean distance over the half span: a perfect disc that the refraction rings hugged. Now the fade
// runs on the bed's lump-normalised radius, pushed in and out by a fixed ±10 % ripple of the position
// (a few lobes round the grid, the same on every load), and it never takes the solver away where the
// depth weight still wants it (wD, 1 in under uDLo of water) unless the rounded, rippled edge of the
// solver's own square does: a rounded (cube-norm), rippled (±8 %) edge that ends at least 2 % inside
// the square, so the grid's straight sides never print. fftView.js (drawn), islandGpu.js (GPU probe and its CPU copy) all use this. ?swefade=old: the disc.
export const SWEFADE_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("swefade") === "old";
export const SWE_EDGE_GLSL = SWEFADE_OLD ? `
float sweEdgeW(vec2 q, float half_, float wD) { return 1.0 - smoothstep(0.80, 0.96, length(q) / max(half_, 1.0)); }
` : `
float sweEdgeW(vec2 q, float half_, float wD) {
  vec2 u = q / max(half_, 1.0);
  float th = length(q) < 1e-3 ? 0.0 : atan(u.y, u.x); // (#140: atan(0, 0) at the centre is NaN)
  float lump = 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4);
  float n = 0.6 * sin(5.3 * u.x + 2.0 * sin(3.1 * u.y) + 1.1) + 0.4 * sin(6.7 * u.y - 1.7 * sin(4.3 * u.x) + 0.4);
  float eR = 1.0 - smoothstep(0.80, 0.96, length(u) / max(1.0 + lump, 0.75) * (1.0 + 0.1 * n));
  vec2 a = abs(u);
  float sq = pow(pow(a.x, 3.0) + pow(a.y, 3.0), 1.0 / 3.0) * (1.0 + 0.08 * n);
  return min(max(eR, wD), 1.0 - smoothstep(0.76, 0.90, sq));
}
`;
export function sweEdgeW(qx, qz, half, wD) {
  const sm = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const h = Math.max(half, 1), ux = qx / h, uz = qz / h;
  if (SWEFADE_OLD) return 1 - sm(0.80, 0.96, Math.hypot(ux, uz));
  const th = Math.atan2(uz, ux);
  const lump = 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4);
  const n = 0.6 * Math.sin(5.3 * ux + 2 * Math.sin(3.1 * uz) + 1.1) + 0.4 * Math.sin(6.7 * uz - 1.7 * Math.sin(4.3 * ux) + 0.4);
  const eR = 1 - sm(0.80, 0.96, Math.hypot(ux, uz) / Math.max(1 + lump, 0.75) * (1 + 0.1 * n));
  const sq = Math.pow(Math.pow(Math.abs(ux), 3) + Math.pow(Math.abs(uz), 3), 1 / 3) * (1 + 0.08 * n);
  return Math.min(Math.max(eR, wD), 1 - sm(0.76, 0.90, sq));
}

export const ISLAND_VIS_GLSL = `
${ISLAND_GLSL}
float islandBed(vec2 xz) { return islandBedD(xz, depth); }
float islandOpenV(vec2 xz) { return ${VISUAL_CUT.toFixed(4)} * (-depth + bedRelief(xz, depth)); }
float islandBedVis(vec2 xz) { return islandVisMap(islandBed(xz), islandOpenV(xz), depth); }
float islandFloorV(vec2 xz) {
  float T = islandOpenV(xz);
  return islandFloorSink(islandVisMap(islandBed(xz), T, depth), islandDrawnShelf(T));
}
`;

export function coastWeight(depthStill, I = currentIsland()) {
  if (depthStill >= I.dHi) return 0;
  if (depthStill <= I.dLo) return 1;
  const t = (depthStill - I.dLo) / (I.dHi - I.dLo);
  const s = t * t * (3 - 2 * t);
  return 1 - s;
}

function roundSandbar(depth, I = currentIsland()) {
  const n = I.mapN;
  const h = new Float32Array(n * n);
  const ox = I.mapOriginX;
  const oz = I.mapOriginZ;
  const cell = I.mapSpan / n;
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const x = ox + (i + 0.5) * cell;
      const z = oz + (j + 0.5) * cell;
      // The real bed all the way to the border. The old border was forced to
      // -depth, which on a deep sea is now a hidden cliff (the toe of a gentle
      // slope can reach past the map). Nothing samples past the map: the swash
      // grid is well inside it, coastShadow returns lit outside it, and the
      // shadow bake fades to lit over the outer 5%.
      h[j * n + i] = sandbarBed(x, z, depth, I);
    }
  }
  return h;
}

const PRESETS = {
  sandbar: roundSandbar,
};

export function islandById(id, depth, I = currentIsland()) {
  const make = PRESETS[id] || PRESETS.sandbar;
  const heights = make(depth, I);
  return {
    v: 1,
    id: PRESETS[id] ? id : "sandbar",
    meters: I.mapSpan,
    origin: [I.mapOriginX, I.mapOriginZ],
    nx: I.mapN,
    ny: I.mapN,
    heights,
  };
}

// Versioned document. height is little-endian float32, base64. Not for the URL.
export function serializeIsland(island) {
  const bytes = new Uint8Array(island.heights.buffer, island.heights.byteOffset, island.heights.byteLength);
  let raw = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) raw += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return {
    v: 1,
    id: island.id,
    meters: island.meters,
    origin: [island.origin[0], island.origin[1]],
    nx: island.nx,
    ny: island.ny,
    height: btoa(raw),
  };
}

export function deserializeIsland(doc) {
  if (!doc || doc.v !== 1 || !doc.height) throw new Error("island document is not v1");
  const bin = atob(doc.height);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const heights = new Float32Array(bytes.buffer);
  if (heights.length !== doc.nx * doc.ny) throw new Error("island heightmap size does not match");
  return {
    v: 1,
    id: doc.id || "sandbar",
    meters: doc.meters,
    origin: [doc.origin[0], doc.origin[1]],
    nx: doc.nx,
    ny: doc.ny,
    heights,
  };
}

// Past the map the analytic bed (when the profile is given), not a step to -depth.
export function sampleIsland(island, x, z, depth, I = null) {
  const [ox, oz] = island.origin;
  const fx = ((x - ox) / island.meters) * island.nx - 0.5;
  const fz = ((z - oz) / island.meters) * island.ny - 0.5;
  if (fx < -0.5 || fz < -0.5 || fx > island.nx - 0.5 || fz > island.ny - 0.5) return I ? sandbarBed(x, z, depth, I) : -depth;
  const x0 = Math.max(0, Math.min(island.nx - 1, Math.floor(fx)));
  const z0 = Math.max(0, Math.min(island.ny - 1, Math.floor(fz)));
  const x1 = Math.min(island.nx - 1, x0 + 1);
  const z1 = Math.min(island.ny - 1, z0 + 1);
  const tx = Math.min(1, Math.max(0, fx - x0));
  const tz = Math.min(1, Math.max(0, fz - z0));
  const h00 = island.heights[z0 * island.nx + x0];
  const h10 = island.heights[z0 * island.nx + x1];
  const h01 = island.heights[z1 * island.nx + x0];
  const h11 = island.heights[z1 * island.nx + x1];
  const h = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  return h < -190 ? -depth : h;
}

// 0 = blocked, 1 = lit. A few rays so the edge is soft. Rebaked when the sun moves.
export function bakeShadow(heights, nx, ny, span, sun, depth = 40) {
  const out = new Float32Array(nx * ny);
  const cell = span / nx;
  const sx0 = sun[0];
  const sy = sun[1];
  const sz0 = sun[2];
  const horiz = Math.hypot(sx0, sz0);
  // No light above the horizon: leave the map lit. A flat night fill on the
  // land was a dark disc, and a fill of the whole grid was a dark square.
  // The caller passes the moon once the sun has set, so the dome still shades.
  if (!(sy > 0.03) || horiz < 1e-4) {
    out.fill(1);
    return out;
  }
  const base = Math.atan2(sz0, sx0);
  const rise = sy / horiz;
  const steps = 24;
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const h0 = heights[j * nx + i];
      let blocked = 0;
      for (let k = -1; k <= 1; k += 1) {
        const ang = base + k * 0.12;
        const dx = Math.cos(ang);
        const dz = Math.sin(ang);
        for (let s = 1; s <= steps; s += 1) {
          const dist = s * cell * 1.6;
          const ix = Math.round(i + (dx * dist) / cell);
          const iy = Math.round(j + (dz * dist) / cell);
          if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) break;
          if (heights[iy * nx + ix] > h0 + dist * rise + 0.2) {
            blocked += 1;
            break;
          }
        }
      }
      let lit = 1 - blocked / 3;
      // The open floor is not in the island's shadow. A hard cutoff at the
      // stored map was the dark square around the bank.
      if (h0 <= -depth + 0.75) lit = 1;
      const u = (i + 0.5) / nx;
      const v = (j + 0.5) / ny;
      const edge = Math.min(u, 1 - u, v, 1 - v) / 0.05;
      const f = Math.min(1, Math.max(0, edge));
      out[j * nx + i] = lit * f + (1 - f);
    }
  }
  return out;
}
