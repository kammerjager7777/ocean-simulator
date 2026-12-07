// The shore-wave layer's page side: when to bake (shoreBake.js, in a worker), and the dozen
// analytic wave components the sea's vertex shader adds in the shallows from that bake.
//
// The swell is a second, separate sea beside the wind sea: long waves (8 to 18 s) from a direction
// of their own, set by the sea age and the wind (swellFromSea, below) unless the Swell box and the
// compass's swell arrow (#39) or ?swell=, ?swellH=, ?swellT=, ?swelldir= set it. It is not in the FFT sea at all: it is drawn only by this layer, as one more
// baked band (shoreBake.js, SHORE_SWELL) at full weight over the whole island map, so the bed
// turns it wherever it feels the bed. Off (the default), nothing of it is baked, fetched or added.
//
// The bake is redone, debounced, when the sea size, the depth, the island type, the wind
// direction, the peak period (wind speed, sea age) or the swell's direction or period changes
// (its height is only an amplitude: no bake). The last bake stays in the atlas
// and on screen until the new one arrives. With the periods left alone, everything a frame draws
// is a function of the sim time and the bake, so a fixed-step capture is repeatable.
import { GRAVITY } from "./gravity.js";
import { wavenumber, peakAngularFrequency } from "./spectrum.js";
import { peakScale } from "./steepness.js";
import { SHORE_N, SHORE_BANDS, SHORE_ARRIVALS, SHORE_SPREAD, SHORE_SWELL, SHORE_TILE_BANDS, SWELL_SPREAD, shoreBandPeriods, bakeShore } from "./shoreBake.js";
import { REEF_MODE, ISLAND_PAGE_TYPE } from "./island.js";
import { CURL_ON } from "./breakers.js";
import { SWELL_CAP, SWELL_GAMMA, swellLim } from "./swellLimits.js";

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
// ?island=1 only, and on unless ?shore=0. Off, every shader and the atlas are as they were.
export const SHORE_ON = Q.get("island") === "1" && Q.get("shore") !== "0";
// ?shoreswe=0: the layer is drawn, but the swash solver is still handed the plain FFT sea (the
// reef flat it draws then keeps its straight crests). For comparison only.
export const SHORE_SWE = SHORE_ON && Q.get("shoreswe") !== "0";
// ?shoredbg=1 (or b1): the baked crest lines and amplitude of the peak band, drawn on the water.
// b0 / b2 pick the chop band or the wind sea's longest; b3 the swell (when it is on); a trailing
// r (b1r) picks the band's second arrival.
const DBG = Q.get("shoredbg");
export const SHORE_DBG = SHORE_ON && DBG !== null && DBG !== "0" ? (DBG.startsWith("b0") ? 0 : DBG.startsWith("b2") ? 2 : DBG.startsWith("b3") ? 3 : 1) : -1;
export const SHORE_DBG_ARRIVAL = SHORE_DBG >= 0 && DBG.endsWith("r") ? 1 : 0;
// ?shoreT=<s>: bake the peak band at this period (to compare the overlay with a reference figure).
const FORCE_T = Number(Q.get("shoreT")) > 0 ? Number(Q.get("shoreT")) : 0;
// ?shorerot=0: the faded FFT sea's chop, sparkle and foam keep the wind's direction in the
// shallows (as they did before they were turned). For comparison only.
export const SHORE_ROT = SHORE_ON && Q.get("shorerot") !== "0";
// The turned chop and foam are read through one smooth map of the sea round the island, the
// conformal one w = -L log(-z / L) - L (z: the point from the island centre, real axis down the
// wind): it turns the read by exactly the point's bearing from the upwind side, so waves that run
// with the wind in the sea's own textures run toward the shore on every side, with no steps and
// nothing sheared (a conformal map only turns and scales; the scale is L / r, 1 at r = L). L is
// this share of the sea's tile. Straight downwind the map has a cut (the bearing jumps from pi
// to -pi); over SHORE_WRAP_SEAM radians each side of it the two sheets are cross-faded.
export const SHORE_WRAP_L = 0.3;
// 0.10 #96: ?surffoam=old also bakes the arrivals' cut lines hard (shoreBake.js, soft) and keeps the wrap's straight seam.
export const SURFFOAM_OLD = SHORE_ON && Q.get("surffoam") === "old";
export const SHORE_WRAP_SEAM = 0.45;
// 0.10 #97: ?swash=old hands the beach's swash solver the plain baked sea, as before (islandGpu.js, SWASH10).
export const SWASH_OLD = SHORE_ON && Q.get("swash") === "old";
// 0.10 #98: ?swellwrap=old bakes the swell with its old short diffraction (shoreBake.js, SWELL_WRAP_K) and keeps the
// swash's old measure of how much swell reaches a shore (islandGpu.js, boreIn).
export const SWELLWRAP_OLD = SHORE_ON && Q.get("swellwrap") === "old";
// 0.11 #101: ?recede=old keeps the 0.10 swash forcing and film drain (islandGpu.js, RECEDE11).
export const RECEDE_OLD = SHORE_ON && Q.get("recede") === "old";
// 0.10 #98 seam: ?wrapseam=old bakes each arrival's cut line straight under a wandering ease, as before (shoreBake.js, seam).
export const WRAPSEAM_OLD = SHORE_ON && Q.get("wrapseam") === "old";
// shoreWrap(p, centre, wind cos/sin, L, sheet): where to read; rc = cos, sin of the angle to turn
// a vector read there back by; scale = L / r; seam = the other sheet's weight (0 off the cut).
export const SHORE_WRAP_GLSL = `vec2 shoreWrap(vec2 p, vec2 o, vec2 wd, float L, float sheet, out vec2 rc, out float scale, out float seam) {
  vec2 d = p - o;
  vec2 pd = vec2(-wd.y, wd.x);
  float r = max(length(d), 0.2 * L);
  float beta = atan(-dot(d, pd), -dot(d, wd)); // 0 on the upwind side, +-pi straight downwind
${SURFFOAM_OLD ? `  seam = 0.5 * clamp((abs(beta) - (3.14159265 - ${SHORE_WRAP_SEAM.toFixed(4)})) / ${SHORE_WRAP_SEAM.toFixed(4)}, 0.0, 1.0);` : `  // (0.10 #96) the cross-fade is twice as wide and its edges wander with the distance out: no ruled line downwind
  float sW = ${(2 * SHORE_WRAP_SEAM).toFixed(4)} * (1.0 + 0.3 * sin(r / (2.3 * L) + 1.7));
  seam = 0.5 * smoothstep(0.0, 1.0, (abs(beta) - (3.14159265 - sW)) / sW);`}
  rc = vec2(cos(beta), sin(beta));
  scale = L / r;
  float bs = beta - sheet * (beta < 0.0 ? -6.28318531 : 6.28318531);
  return o + wd * (-L * log(r / L) - L) - pd * (L * bs);
}
`;
export const SHORE_COMPS = 4 * SHORE_TILE_BANDS;
// Two tiles wide, one row of tiles per band (its two arrivals side by side): eight 256-cell tiles
// (the wind sea's three bands, then the swell) in a 512 x 1024 block of atlas rows. Tile 2 b + a
// is band b, arrival a.
export const SHORE_ROWS = SHORE_ON ? SHORE_TILE_BANDS * SHORE_N : 0;

// Left to itself (no user override, below) the swell follows the sea age of the chop card and the wind:
//  - amount: none in a young sea (age 0.35 and under; the page starts at 0.28), all of it by
//    age 0.85, eased between;
//  - period: 8 s as it first appears, 13 s in the oldest sea, in steps of a quarter second (each
//    new period is a new bake);
//  - height (significant, in the open water of the box): the amount times an eighth of the wind
//    speed in m/s, held between 0.3 and 2.5 m, so 0.5 m at 4 m/s, 1.5 m at 12 m/s and 2.5 m at
//    20 m/s and over (an old sea in a gale; the wind slider goes to 25);
//  - direction: SWELL_OFFSET_DEG (25 degrees) off the wind's heading. A swell is old wind sea
//    from somewhere else and is seldom dead in line with the local wind; a quarter of a right
//    angle is enough for its crests to cross the wind sea's and wrap the island from their own
//    side.
export const SWELL_OFFSET_DEG = 25;
export const SWELL_PERIODS = Object.freeze([8, 13]);
// Brief 23: the beach (island=1&islandtype=beach) holds its derived swell at BEACH_SWELL_H (4 m, at most
// SWELL_CAP) whatever the wind and sea age: its period still follows the sea age. The user's own ?swellH=,
// ?swell=0 or the Swell box still win (resolveSwell). ?beachswell=0: the wind-derived swell as before.
// Reef, rocky, island off and ?shore=0 are unchanged.
export const BEACH_SWELL_H = SHORE_ON && ISLAND_PAGE_TYPE === "beach" && Q.get("beachswell") !== "0" ? Math.min(4, SWELL_CAP) : 0;
export const SWELL_HEIGHTS = Object.freeze([0.3, 2.5]);   // (the wind-derived swell's hold; brief 22: the user's cap is SWELL_CAP, ?swellcap=)
// age: 0 young .. 1 old. windSpeed: m/s. windDir: radians, the wind's heading (as the bake's dir).
// Returns { on, dir (radians, toward), period (s), height (m, significant), amount (0..1) }.
export function swellFromSea(age, windSpeed, windDir) {
  const t = Math.min(1, Math.max(0, ((Number(age) || 0) - 0.35) / 0.5));
  const amount = t * t * (3 - 2 * t);
  // #11: a sea age past 1 (older swell) lengthens it by up to 3 s (age 1.3), inside SWELL_LIMITS.period.
  const older = 10 * Math.min(0.3, Math.max(0, (Number(age) || 0) - 1));
  const period = Math.round(Math.min(18, SWELL_PERIODS[0] + (SWELL_PERIODS[1] - SWELL_PERIODS[0]) * amount + older) * 4) / 4;
  const height = BEACH_SWELL_H > 0 ? BEACH_SWELL_H : amount * Math.min(SWELL_HEIGHTS[1], Math.max(SWELL_HEIGHTS[0], 0.125 * Math.max(0, Number(windSpeed) || 0)));
  return { on: height > 0.005, dir: (Number(windDir) || 0) + (SWELL_OFFSET_DEG * Math.PI) / 180, period, height, amount, spread: SWELL_SPREAD };
}
// #70: with the island off (the open sea, no shore layer) the swell is its own sea, not the local
// wind's: while locked, or for any field the user has not set, its height and period still come
// from the sea age (swellFromSea) but its bearing is fixed, from SSW 200 degrees (toward 20, the
// Groundswell preset's), so turning the wind no longer turns it. With the shore layer on the
// derived bearing stays SWELL_OFFSET_DEG off the wind, so the swell wraps the island from its
// own side as before.
export const SWELL_OPEN_FROM_DEG = 200;
export function swellDerived(age, windSpeed, windDir, shore = SHORE_ON) {
  const s = swellFromSea(age, windSpeed, windDir);
  return shore ? s : { ...s, dir: (((SWELL_OPEN_FROM_DEG + 180) % 360) * Math.PI) / 180 };
}
// #42 Spread, Clean (0) to Mixed (1): the half-angle between the swell's two arrivals, from a lined-up
// 2.3 degrees to a crossed 26 degrees each side. Left alone it is SWELL_SPREAD (0.12 rad, 7 degrees),
// SWELL_SPREAD_DEFAULT on the control. The scatter of the band's four components in heading and
// frequency grows with it too (componentsFor), so Mixed is lumpier as well as wider.
export const SWELL_SPREAD_RANGE = Object.freeze([0.04, 0.45]);
export const swellSpreadRad = (u) => SWELL_SPREAD_RANGE[0] + (SWELL_SPREAD_RANGE[1] - SWELL_SPREAD_RANGE[0]) * Math.min(1, Math.max(0, Number(u) || 0));
export const SWELL_SPREAD_DEFAULT = (SWELL_SPREAD - SWELL_SPREAD_RANGE[0]) / (SWELL_SPREAD_RANGE[1] - SWELL_SPREAD_RANGE[0]);
// #39: the user can take any of the three over (the Swell box sets height and period, the compass's
// cyan arrow the direction; ?swellH=, ?swellT=, ?swelldir= carry them, ?swell=0 is off). A field the
// user has not touched is null and keeps following swellFromSea. The direction override is an
// absolute heading in degrees, counted like the wind control (toward), not an offset from the wind.
export const SWELL_LIMITS = Object.freeze({ period: [8, 18], height: [0, SWELL_CAP] });
// ?swell=1 with no ?swellH= turns it on at this height (as before 0030a81).
export const SWELL_ON_HEIGHT = 1.4;
export function swellUserFromSearch(search) {
  const q = new URLSearchParams(search || "");
  const num = (name, lo, hi) => { const v = q.get(name); const x = Number(v); return v !== null && v !== "" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : null; };
  // spread (#42): 0 Clean .. 1 Mixed (?swellspread=), null follows (SWELL_SPREAD)
  const user = { height: num("swellH", SWELL_LIMITS.height[0], SWELL_LIMITS.height[1]), period: num("swellT", SWELL_LIMITS.period[0], SWELL_LIMITS.period[1]), dir: null, spread: num("swellspread", 0, 1) };
  const d = num("swelldir", -3600, 3600);
  if (d !== null) user.dir = ((Math.round(d) % 360) + 360) % 360;
  const flag = q.get("swell");
  if (flag === "0") user.height = 0;
  else if (flag === "1" && user.height === null) user.height = SWELL_ON_HEIGHT;
  return user;
}
// The user's fields over the sea's. With nothing set it returns the derived swell as it is.
export function resolveSwell(derived, user) {
  const own = (k) => user && user[k] !== null && user[k] !== undefined;
  if (!own("height") && !own("period") && !own("dir") && !own("spread")) return derived;
  const height = own("height") ? user.height : derived.height;
  const period = own("period") ? user.period : derived.period;
  const dir = own("dir") ? (user.dir * Math.PI) / 180 : derived.dir;
  const spread = own("spread") ? swellSpreadRad(user.spread) : derived.spread;
  return { ...derived, on: height > 0.005, height, period, dir, spread };
}
// #42 the lock: the swell follows the wind sea (swellFromSea) while the user owns none of its fields.
export function swellLocked(user) {
  return !user || ["height", "period", "dir", "spread"].every((k) => user[k] === null || user[k] === undefined);
}
// The page's one copy, read at load and changed in place by the HUD (swell.js, arrow.js).
export const swellUser = swellUserFromSearch(typeof location !== "undefined" ? location.search : "");
if (typeof globalThis !== "undefined") globalThis.__swellUser = swellUser;
// How strongly the swell's own slope tilts the shading normal (fftView.js, shoreMod). A long low
// swell (13 s, 0.8 m) has a slope of 0.02 to 0.05, a fifth of the wind chop's beside it, so drawn at its
// true slope its crests are there but cannot be picked out from above. Its height, its shift, the
// solver's feed and the boat and buoy probe are untouched: only the light on it. 1 is the true
// slope.
export const SWELL_SHADE = 3;
// Depth-limited breaking (Miche): a swell wave higher than this share of the still depth under it
// breaks. The sea shader draws its surf there (view.js, the island's surf). On the beach the bake
// breaks the swell itself (shoreBake.js, BEACH_BREAK) and the surf follows the bake's breaking.
export const SWELL_BREAK = SWELL_GAMMA;   // (brief 22: ?swellbreak=, 0.78 the old sea)
// The swell band's four components sit closer together than a wind-sea band's: in frequency
// (+-6% against +-15%) and in heading (0.4 of the scatter).
const SWELL_FREQ = 0.06, SWELL_HEAD = 0.4;
// The second arrival's copy of component j runs this much ahead in phase (radians), so the two
// trains are not the same wave seen twice.
export const shoreArrivalPhase = (j) => 1.9 + 2.4 * j;
// #8 (34.38) The wind sea wraps the island. The bake turns its crests round both sides and on into the
// lee (shoreBake.js: the eikonal's phase, and DIFFRACT_WRAP's light in the shadow), but the FFT sea was
// handed over to it only by depth, so behind the island, where the water is as deep as the open sea's
// (the reef's 26 m, the beach's whole 2 m shelf), the straight FFT crests ran on and the turned ones were
// never drawn: the wind sea turned only in a thin ring at the shore. Now the FFT is also faded, to the
// same floor, over a wrap zone: the downwind half of the island's surroundings (eased in across the flanks,
// WRAP_SIDE: the cosine of the bearing off the wind), out to WRAP_ZONE[0] of the reach of the bake's traced
// rays and eased out by WRAP_ZONE[1] of it (inside the rays' disc, beyond which the bake knows no shadow).
// Further downwind the wind makes its own sea again (and #7's lee calm lifts). ?wrap=old: as before (the
// depth fade only, and the bake's old diffraction). ?wrapdebug=1: the peak band's heading on the water
// (fftView.js, view.js).
export const WRAP_OLD = SHORE_ON && Q.get("wrap") === "old";
export const WRAP_ON = SHORE_ON && !WRAP_OLD;
export const WRAP_DBG = WRAP_ON && Q.get("wrapdebug") === "1";
export const WRAP_SIDE = Object.freeze([-0.4, 0.3]);
export const WRAP_ZONE = Object.freeze([0.6, 0.92]);
export const WRAP_FLOOR = 0.25; // the FFT's share there (FFT_FLOOR's, as in the shallowest water)
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
// shoreLeeWrap's weight on the CPU: (dx, dz) from the island centre; z = [wind cos, sin, r0, r1].
export function shoreLeeWrapWeight(dx, dz, z, floor) {
  const r = Math.hypot(dx, dz);
  const g = smooth(WRAP_SIDE[0], WRAP_SIDE[1], (dx * z[0] + dz * z[1]) / Math.max(r, 1e-3)) * (1 - smooth(z[2], z[3], r));
  return 1 + (floor - 1) * g;
}
// The FFT sea keeps this share of its height in the shallowest water (some texture stays).
export const FFT_FLOOR = 0.25;
// The FFT sea's weight at still depth D (before the map-edge ease): 1 at the fade depth and
// deeper, falling with the square of the depth to the floor at the waterline. The shaders'
// SHORE_FADE_GLSL is the same expression.
export function shoreFadeWeight(D, fadeDepth, floor = FFT_FLOOR) {
  const t = Math.min(1, Math.max(0, D / fadeDepth));
  return floor + (1 - floor) * t * t;
}
// shoreFadeW(depth): uShoreAtlas.z is the fade depth, .w the floor.
export const SHORE_FADE_GLSL = `float shoreFadeW(float D) { float t = clamp(D / uShoreAtlas.z, 0.0, 1.0); return mix(uShoreAtlas.w, 1.0, t * t); }
${WRAP_ON ? `uniform vec4 uShoreWrapZ; // (#8) the wind's heading cos, sin; the wrap zone's inner and outer radius, m
float shoreLeeWrap(vec2 p) {
  vec2 d = p - (uMapOrigin + 0.5 * uMapSpan);
  float r = length(d);
  float g = smoothstep(${WRAP_SIDE[0].toFixed(3)}, ${WRAP_SIDE[1].toFixed(3)}, dot(d, uShoreWrapZ.xy) / max(r, 1e-3)) * (1.0 - smoothstep(uShoreWrapZ.z, uShoreWrapZ.w, r));
  return mix(1.0, ${WRAP_FLOOR.toFixed(3)}, g);
}
` : ""}`;
// The FFT weight at depth D and point p, as GLSL: the depth's fade, and (#8) the wrap zone's.
export const shoreFadeGLSL = (D, p) => (WRAP_ON ? `min(shoreFadeW(${D}), shoreLeeWrap(${p}))` : `shoreFadeW(${D})`);
// Share of the wind-sea band's energy that is above 1.25 of the peak frequency (PM), drawn by b0.
const WIND_SEA_HIGH = 0.4;
// Shortest peak period baked: under it the chop band is shorter than the mesh can draw.
const MIN_PEAK = 3.0;

// Fixed, seeded scatter of the four components of a band: frequency (as a share of the +-15%),
// heading off the wind (radians), share of the band's energy, phase (turns).
const SCATTER = [
  [-0.86, 0.11, 0.22, 0.137], [-0.31, -0.06, 0.30, 0.618], [0.27, 0.04, 0.28, 0.381], [0.83, -0.13, 0.20, 0.854],
];

// Component j of band b (the swell: SHORE_SWELL) starts at this phase, radians. The surf's wave count
// (fftView.js, gSwU on the beach) takes it in too.
export function shorePhase0(b, j) { return 2 * Math.PI * ((SCATTER[j][3] + 0.29 * b) % 1); }

// #65 the swell in the open ocean (the island off). With no shore layer to draw it, the same resolved
// swell (resolveSwell(swellFromSea(..), swellUser)) is handed to the FFT sea as eight explicit
// components (gpuSurface.js): the shore swell's four scattered components (SCATTER, SWELL_FREQ,
// SWELL_HEAD, grown with the spread as componentsFor does), each in its two arrivals at +-spread
// round the swell's heading. They are explicit because 8 to 18 s waves (100 to 506 m) are longer
// than a quarter of the 250 m tile, where fftSea.js already hands every wave to the explicit path
// (wFft = 0 below 3 dk); explicit waves are not periodic, so the swell never tiles. No lattice band
// carries this swell, so on a bigger tile (?size= up to 1000 m) all of it stays explicit too (share 1). Amplitudes come
// from the significant height (Hs = 4 sqrt(m0), m0 = sum a^2 / 2; each arrival takes half of its
// component's share), unshoaled, so the open water shows the height the Swell box asks for; k is the
// finite-depth wavenumber. Phases are shorePhase0 (the second arrival shoreArrivalPhase on) minus
// omega t at the sim time: the same time and swell give the same sea. Off or ~0 m: none.
export const OPEN_SWELL_COMPS = 8;
// The open swell's shading-slope gain (the light only, as SWELL_SHADE for the shore layer). A 2 m, 16 s
// swell has a slope of about 0.02; in open water there is no shoaling to steepen it, so it needs more
// than the shore layer's 3 to be picked out from the wind sea. The extra (gain - 1) fades out between 6 and
// 14 m/s of wind (gpuSurface.js). ?swellshade= overrides it (for tuning).
export const OPEN_SWELL_SHADE = (() => { const v = Number(Q.get("swellshade")); return Q.get("swellshade") !== null && Number.isFinite(v) && v >= 1 ? v : 8; })();
export function openSwellComponents(swell, depth, time) {
  if (!swell || !swell.on || !(swell.height > 0.005) || !(swell.period > 0) || !Number.isFinite(swell.dir)) return [];
  const sp = Number(swell.spread) > 0 ? Number(swell.spread) : SWELL_SPREAD, ratio = sp / SWELL_SPREAD;
  const head = SWELL_HEAD * ratio, freq = SWELL_FREQ * (0.5 + 0.5 * ratio);
  const wb = (2 * Math.PI) / swell.period, q = swell.height / 4, t = Number(time) || 0;
  const out = [];
  for (let j = 0; j < 4; j += 1) {
    const s = SCATTER[j];
    const omega = wb * (1 + freq * s[0]);
    const k = wavenumber(omega, depth, GRAVITY);
    const amplitude = q * Math.sqrt(s[2]);
    const p0 = shorePhase0(SHORE_SWELL, j) - ((omega * t) % (2 * Math.PI));
    out.push({ amplitude, breakAmplitude: amplitude, omega, k, direction: swell.dir + sp + head * s[1], phase: p0 });
    out.push({ amplitude, breakAmplitude: amplitude, omega, k, direction: swell.dir - sp - head * s[1], phase: p0 + shoreArrivalPhase(j) });
  }
  return out;
}

export function peakPeriodFor(windSpeed, age) {
  const w = peakAngularFrequency(Math.max(0, Number(windSpeed) || 0), GRAVITY) * peakScale(age);
  return Math.max(MIN_PEAK, (2 * Math.PI) / w);
}

// The components for a bake: omega, k (open sea), k / the band's k, energy share, phase, and a
// heading for each of the band's two arrivals (the arrival's own direction plus the scatter).
function componentsFor(periods, depth, dir, spread = SHORE_SPREAD, swell = null) {
  const out = [];
  for (let b = 0; b < SHORE_BANDS; b += 1) {
    const wb = (2 * Math.PI) / periods[b];
    const kb = wavenumber(wb, depth, GRAVITY);
    for (let j = 0; j < 4; j += 1) {
      const s = SCATTER[j];
      const w = wb * (1 + 0.15 * s[0]);
      const k = wavenumber(w, depth, GRAVITY);
      const flip = b === 1 ? -1 : 1;
      out.push({ band: b, omega: w, k, ratio: k / kb, headings: [dir + spread[b] + flip * s[1], dir - spread[b] - flip * s[1]], share: s[2], phase: shorePhase0(b, j) });
    }
  }
  // the swell band (nothing while the bake has no swell: amplitude 0, never read)
  const wb = swell ? (2 * Math.PI) / swell.period : 0;
  const kb = swell ? wavenumber(wb, depth, GRAVITY) : 1;
  // #42 the spread (SWELL_SPREAD unless set): the arrivals' half-angle, and the components' scatter in
  // heading and frequency grown with it (exactly SWELL_HEAD and SWELL_FREQ at the default).
  const sp = swell && Number(swell.spread) > 0 ? Number(swell.spread) : SWELL_SPREAD, ratio = sp / SWELL_SPREAD;
  const head = SWELL_HEAD * ratio, freq = SWELL_FREQ * (0.5 + 0.5 * ratio);
  for (let j = 0; j < 4; j += 1) {
    const s = SCATTER[j];
    if (!swell) { out.push({ band: SHORE_SWELL, absent: true, omega: 0, k: 0, ratio: 0, headings: [0, 0], share: 0, phase: 0 }); continue; }
    const w = wb * (1 + freq * s[0]);
    const k = wavenumber(w, depth, GRAVITY);
    out.push({ band: SHORE_SWELL, omega: w, k, ratio: k / kb, headings: [swell.dir + sp + head * s[1], swell.dir - sp - head * s[1]], share: s[2], phase: shorePhase0(SHORE_SWELL, j) });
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
  const phaseHas = new Uint8Array(SHORE_COMPS);   // 1 once that component has been running
  let phaseT = null;      // the sim time phaseAcc is at
  let swellW = -1;        // the swell's weight, eased in sim time (under 0: not seen yet)
  let swellH = -1;        // its significant height now, m, eased the same way
  const sw0 = new Float32Array(SHORE_COMPS * 4);
  const sw1 = new Float32Array(SHORE_COMPS * 4);
  const stats = { bakes: 0, ms: 0, workerMs: 0, key: "", worker: true };
  if (typeof globalThis !== "undefined") globalThis.__shoreBake = stats;

  function land(r, upload) {
    busy = false;
    if (!r || r.error) { if (r && r.error) console.error("shore bake:", r.error); return; }
    upload(r.tiles, r.n);
    bake = { key: r.key, swellA0: r.swellA0 || null, hsOpen: r.hsOpen || 0, tiles: r.tiles, n: r.n, rayR: r.rayR || 0, periods: r.periods, depth: r.depth, dir: r.dir, spread: r.spread, swell: r.swell || null, tide: r.tide || 0, comps: componentsFor(r.periods, r.depth, r.dir, r.spread, r.swell || null), bands: r.bands };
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
  // swell: { on, dir (radians, toward), period (s), height (m, significant) } or null.
  function update({ size, depth, type, dir, windSpeed, age, bands, ampScale, simTime, upload, swell = null, tide = 0 }) {
    if (!SHORE_ON) return null;
    const tp = peakPeriodFor(windSpeed, age);
    const periods = shoreBandPeriods(tp);
    if (FORCE_T) periods[1] = FORCE_T;
    const swOn = !!(swell && swell.on && swell.height > 0 && swell.period > 0);
    // (On the beach the swell breaks in the bake (shoreBake.js, BEACH_BREAK), so its height is in the key
    // there, to 5 cm; elsewhere it is only an amplitude.)
    const swH = swOn && type === "beach" ? Math.round(swell.height * 20) / 20 : 0;
    // #42: the spread and the tide join the key only when they are not the default.
    const swSp = swOn && Number(swell.spread) > 0 && Math.abs(swell.spread - SWELL_SPREAD) > 1e-6 ? Number(swell.spread) : 0;
    const tideM = Number(tide) || 0;
    const key = `${size}|${Number(depth).toFixed(2)}|${type}|${((dir * 180) / Math.PI).toFixed(1)}|${periods.map((p) => p.toFixed(2)).join(",")}${swOn ? `|swell ${((swell.dir * 180) / Math.PI).toFixed(1)},${swell.period.toFixed(2)}${swH ? `,${swH.toFixed(2)}` : ""}${swSp ? `,sp${swSp.toFixed(3)}` : ""}` : ""}${tideM ? `|tide ${tideM.toFixed(2)}` : ""}`;
    const now = performance.now();
    if (key !== wantKey) { wantKey = key; pending = { key, size, depth, type, dir, periods, tide: tideM, reef: REEF_MODE, wrap: !WRAP_OLD, soft: !SURFFOAM_OLD, swellWrap: !SWELLWRAP_OLD, seam: !WRAPSEAM_OLD, curl: CURL_ON /* 0.12 #112: the swell's unbroken height too (breakers.js) */, swell: swOn ? { dir: swell.dir, period: swell.period, height: swH, spread: swSp || SWELL_SPREAD } : null }; dueAt = bake ? now + 150 : now; }
    if (pending && !busy && now >= dueAt && pending.key !== askedKey) { const p = pending; pending = null; ask(p, upload); }
    else if (pending && pending.key === askedKey) pending = null;
    if (!bake) return null;
    mix = Math.min(1, (now - mixAt) / 300);
    // Each band carries the drawn sea's own energy in its part of the spectrum (variance of the
    // FFT sea's lattice, m^2): its low-frequency band for b2; the wind sea below 1.25 of the peak frequency
    // for b1; the rest of the wind sea and the chop band for b0. On a Pierson-Moskowitz spectrum
    // the wind-sea band (0.95 to 1.7 of the peak) holds 40% of its energy above 1.25.
    const variance = [0, 0, 0, 0];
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
    // The swell's weight and height, eased over half a second of sim time when they are changed
    // (at once the first time, so a capture that starts with the swell on has it from the start).
    // Its weight is 0 until a bake with the swell in it is in the atlas.
    const swTarget = swOn && bake.swell ? 1 : 0, hTarget = swOn ? swell.height : 0;
    const ease = 1 - Math.exp(-Math.max(0, stepT) / 0.5);
    swellW = swellW < 0 ? swTarget : swellW + (swTarget - swellW) * ease;
    swellH = swellH < 0 || swellW === 0 ? hTarget : swOn ? swellH + (hTarget - swellH) * ease : swellH;
    if (!bake.swell || (swTarget === 0 && swellW < 1e-3)) swellW = 0;
    variance[SHORE_SWELL] = (swellH / 4) * (swellH / 4); // significant height = 4 sigma
    for (let i = 0; i < SHORE_COMPS; i += 1) {
      const c = bake.comps[i];
      if (c.absent) { phaseHas[i] = 0; sw0[i * 4] = 0; sw0[i * 4 + 1] = 0; sw0[i * 4 + 2] = 0; sw0[i * 4 + 3] = 0; sw1[i * 4] = 1; sw1[i * 4 + 1] = 0; sw1[i * 4 + 2] = 1; sw1[i * 4 + 3] = 0; continue; }
      if (!phaseHas[i]) { phaseAcc[i] = c.phase - ((c.omega * simTime) % TAU); phaseHas[i] = 1; }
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
    // The FFT starts to fade at the depth where the wind sea's longest waves start to feel the bed
    // (half the open-sea wavelength of b2, about 1.9 times the peak's, so about twice as deep as
    // the peak's own half wavelength), and from there its weight falls with the square of the
    // depth (shoreFadeWeight): by the depth where the peak wave is turning it is most of the way
    // to its floor, and the turned shore waves carry the sea. The start is measured against the
    // open floor: at the floor's own depth the weight is exactly 1, so the open sea is untouched
    // whatever the depth slider says.
    const kLong = wavenumber(TAU / bake.periods[SHORE_BANDS - 1], bake.depth, GRAVITY);
    const fadeDepth = Math.max(0.5, Math.min(bake.depth, Math.PI / kLong) * 0.9999);
    const dbgT = SHORE_DBG === SHORE_SWELL ? (bake.swell ? bake.swell.period : 13) : SHORE_DBG >= 0 ? bake.periods[SHORE_DBG] : 1;
    const dbgH = (SHORE_DBG === SHORE_SWELL ? (bake.swell ? bake.swell.dir : 0) : bake.dir) + (SHORE_DBG_ARRIVAL ? -1 : 1) * (SHORE_DBG === SHORE_SWELL ? (bake.swell ? bake.swell.spread : SWELL_SPREAD) : bake.spread[Math.max(0, SHORE_DBG)]);
    const dbg = SHORE_DBG >= 0 ? [wavenumber(TAU / dbgT, bake.depth, GRAVITY), Math.cos(dbgH), Math.sin(dbgH), 2 * SHORE_DBG + SHORE_DBG_ARRIVAL] : null;
    // The wind's heading: the axis the turn of the fine chop and the foam is laid out on.
    const turn = { wind: [Math.cos(bake.dir), Math.sin(bake.dir)] };
    // #8 the wrap zone (shoreLeeWrap): the wind's heading, and its radii from the rays' reach
    const wrapZ = WRAP_ON ? [turn.wind[0], turn.wind[1], WRAP_ZONE[0] * bake.rayR, WRAP_ZONE[1] * bake.rayR] : null;
    stats.mix = mix; stats.variance = variance; stats.fadeDepth = fadeDepth; stats.swell = swellW > 0 ? { weight: swellW, height: swellH, dir: bake.swell.dir, period: bake.swell.period, spread: bake.swell.spread } : null; stats.tide = bake.tide || 0;
    // How much the wind sea is lifted on a swell crest and lowered in its trough, per metre of
    // the swell's height there (shoreMod, mQ): half as much again at the swell's significant
    // amplitude once the swell is 0.6 m high, less for a lower one, nothing under 0.1 m.
    const hsNow = swellW * swellH, tM = Math.min(1, Math.max(0, (hsNow - 0.1) / 0.5));
    const swMod = hsNow > 0.1 ? (0.5 * tM * tM * (3 - 2 * tM)) / (hsNow / 2) : 0;
    // swell: its weight (0 off). swellHs: its significant height as drawn in open water, m.
    // windT: the wind sea's peak period, s. chopT: its shortest band's.
    last = { mix, n: SHORE_N, fadeDepth, floor: FFT_FLOOR, sw0, sw1, dbg, turn, wrapZ, t: simTime, swell: swellW, swellHs: hsNow, swellT: bake.swell ? bake.swell.period : 0, swMod, windT: bake.periods[1], chopT: bake.periods[0] };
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
    let wD = shoreFadeWeight(D, last.fadeDepth, last.floor);
    if (last.wrapZ) wD = Math.min(wD, shoreLeeWrapWeight(x - (I.mapOriginX + 0.5 * I.mapSpan), z - (I.mapOriginZ + 0.5 * I.mapSpan), last.wrapZ, WRAP_FLOOR));
    const wF = 1 + (wD - 1) * last.mix * edge;
    const wW = last.swell * last.mix * edge; // the swell's weight: all of it, wherever the map is
    const wind = wF < 0.9999;
    if (!wind && !(wW > 0)) return eta;
    const wS = Math.sqrt(Math.max(0, 1 - wF * wF));
    let hS = 0, hQ = 0, vr = 0;
    for (let b = 0; b < SHORE_TILE_BANDS; b += 1) for (let r = 0; r < SHORE_ARRIVALS; r += 1) {
      if (b < SHORE_BANDS ? !wind : !(wW > 0)) continue;
      const wB = b < SHORE_BANDS ? wS : wW;
      const B = tileAt(b * SHORE_ARRIVALS + r, x, z, I);
      if (B[1] < 0.004) continue;
      for (let j = 0; j < 4; j += 1) {
        const i = (4 * b + j) * 4;
        const amp = sw0[i] * B[1] * wB;
        const ph = sw0[i + 1] * (sw1[i + 2 * r] * x + sw1[i + 2 * r + 1] * z) + sw0[i + 3] * B[0] + sw0[i + 2] + r * shoreArrivalPhase(j);
        if (b < SHORE_BANDS) hS += amp * Math.sin(ph); else hQ += amp * Math.sin(ph);
        vr += 0.5 * amp * amp;
      }
    }
    // the wind sea rides the swell (shoreMod, mQ)
    const mQ = 1 + Math.min(0.6, Math.max(-0.6, last.swMod * hQ));
    return mQ * wF * eta + swellLim(D, 4 * Math.sqrt(vr)) * (mQ * hS + hQ);
  }

  return { update, etaAt, get bake() { return bake; }, stats };
}
