// v30.23 seabed relief (Michael, Nov 1): gentle slopes, dunes, ripple marks and a few rocks instead of a
// flat bed. One formula, in JS (buoy readings, cross-section, depth gauge) and GLSL (walls, floor rim,
// the wall sand band), so every view agrees. The depth setting stays the MEAN depth: the slope and the
// dunes are zero-mean sinusoids/linear terms over the block; rocks add a small positive bias (< 1% of D).
// Relief scales with depth (amp = min(0.22 D, 5 m)) so a 2 m sea never gets a bed above the water.
const ROCKS = [[0.31, -0.22, 1.0], [-0.27, 0.18, 0.8], [0.08, 0.37, 0.6], [-0.38, -0.31, 0.9], [0.42, 0.29, 0.7]]; // (x/S, z/S, height share)
export const BED_ON = typeof location === "undefined" || new URLSearchParams(location.search).get("bed") !== "flat";
// Lagged wave direction. The 95 m and 58 m dunes stay put (they are the bathymetry
// the reef is seated on). The ~2 m megaripple turns with the sea.
let ripDir = [0, 1];
let ripAmp = 1;
export function setBedRippleDir(x, z, amp = ripAmp) {
  const l = Math.hypot(x, z) || 1;
  ripDir = [x / l, z / l];
  ripAmp = Math.max(0, Math.min(1, Number.isFinite(amp) ? amp : 1));
}
// The ~2.4 m megaripple, unit height. Not one sine along a constant heading (that read as a grating
// from above): the crests are warped at two scales (curved crests, wavelength drifting ~2-3 m), a
// second set 20 deg off at 2.9 m beats against the first (crests end and fork where the two slip half
// a wave), and the height is patchy. Static and seeded; the heading still eases with the sea (ripDir).
// The same formula, term for term, in GLSL (MEGA_GLSL), so the drawn floor and the coral seat agree.
const TAU = 2 * Math.PI;
export function bedMega(x, z, dx, dz) {
  const a = x * dx + z * dz, c = -x * dz + z * dx;
  const w = 0.7 * Math.sin(TAU * c / 19 + 0.6 + 0.9 * Math.sin(TAU * a / 31)) + 0.35 * Math.sin(TAU * (0.8 * c + 0.45 * a) / 8.3 + 2.1);
  const a2 = 0.9397 * a + 0.342 * c;
  const P = 0.55 + 0.45 * Math.sin(TAU * c / 13 + 1.1) * Math.sin(TAU * a / 17 + 0.3);
  return P * (0.72 * Math.sin(TAU * (a + w) / 2.4) + 0.28 * Math.sin(TAU * (a2 + 0.6 * w) / 2.9 + 0.8));
}
export function bedRelief(x, z, S, D) {
  if (!BED_ON) return 0;
  const amp = Math.min(0.22 * D, 5);
  const u = x / S, v = z / S;
  let r = amp * 0.45 * (0.6 * u - 0.8 * v);                                   // a gentle slope across the block
  const a = 0.0105 * (x * 0.83 + z * 0.56), b = 0.0172 * (x * -0.41 + z * 0.91);
  r += amp * 0.32 * Math.sin(2 * Math.PI * a + 0.7 * Math.sin(2 * Math.PI * 0.004 * z)); // dunes (~95 m crests, meandering)
  r += amp * 0.14 * Math.sin(2 * Math.PI * b + 1.3);                           // a cross set of smaller dunes (~58 m)
  // The 2.4 m bedform is cut by the sea. A calm sea has not left a bullseye of it.
  r += ripAmp * Math.min(0.1, 0.02 * D) * bedMega(x, z, ripDir[0], ripDir[1]);
  for (const [rx, rz, h] of ROCKS) { const dx = x - rx * S, dz = z - rz * S, w = 0.035 * S; r += amp * 0.55 * h * Math.exp(-(dx * dx + dz * dz) / (w * w)); }
  return Math.min(r, D - 0.3);
}
export const bedY = (x, z, S, D) => -D + bedRelief(x, z, S, D);
// The block's drawn floor and wall bottoms sit at this share of the real column (fftView: the 38% visual
// cut), so the side is not a 40 m slab. Physics, the buoy and the depth gauge stay on the real bed.
export const VISUAL_CUT = 0.38;
// #106 (0.11) island off: the floor is drawn at the depth chosen (no 38% slice), which is the depth the dispersion and
// the shoaling use, and the depth stops at 300 m (OPEN_MAX, island.js): deeper than half the open-sea wavelength of
// a ~20 s swell nothing changes. ?seadepth=old: the 0.10 slice (38% to 40 m, true 100-250 m) and the 4000 m abyss.
export const SEADEPTH_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("seadepth") === "old";
export const visualBedY = (x, z, S, D) => VISUAL_CUT * bedY(x, z, S, D);
// #11 deep floor (island off only; the island caps the depth at 80 m). #47: up to OPEN_TRUE_MAX (250 m)
// the slice is drawn to its true depth. The drawn share of the column, cutOf(D), eases from VISUAL_CUT at
// CUT_RAMP[0] (40 m, so the shallow look is unchanged) to 1 at CUT_RAMP[1] (100 m): the drawn depth
// cutOf(D) x D rises strictly with D and equals D from 100 to 250 m. Past 250 m the block stays 250 m
// tall (drawDepth caps the column the view is drawn for) and abyssOf goes from 0 at 250 m to 1 by 500 m:
// the view hides the floor, its caustics and the wall's sand strip and darkens the column instead.
// The shaders take cutT(D) (uCutT: 0 = the VISUAL_CUT slice, 1 = the true column); unset it reads 0.
export const OPEN_TRUE_MAX = SEADEPTH_OLD ? 250 : 300, ABYSS_FULL = SEADEPTH_OLD ? 500 : 600;
export const DRAW_DEPTH_MAX = OPEN_TRUE_MAX;
export const CUT_RAMP = Object.freeze([40, 100]);
export const drawDepth = (D) => Math.min(Number(D) || 0, DRAW_DEPTH_MAX);
export function cutT(D) {
  if (!SEADEPTH_OLD) return 1; // #106: the true column at every depth
  const t = Math.max(0, Math.min(1, ((Number(D) || 0) - CUT_RAMP[0]) / (CUT_RAMP[1] - CUT_RAMP[0])));
  return t * t * (3 - 2 * t);
}
// The drawn / real height of the island-off slice (the GLSL mix(0.38, 1.0, uCutT)).
export const cutOf = (D) => { const t = cutT(D); return t > 0 ? VISUAL_CUT + (1 - VISUAL_CUT) * t : VISUAL_CUT; };
// The island-off drawn floor at (x, z): the bed for the drawn column at the drawn share.
export const openBedY = (x, z, S, D) => cutOf(D) * bedY(x, z, S, drawDepth(D));
// The mean drawn depth of the island-off slice (positive metres).
export const drawnDepth = (D) => cutOf(D) * drawDepth(D);
export function abyssOf(D) {
  const t = Math.max(0, Math.min(1, ((Number(D) || 0) - OPEN_TRUE_MAX) / (ABYSS_FULL - OPEN_TRUE_MAX)));
  return t * t * (3 - 2 * t);
}
// GLSL: float bedRelief(vec2 xz) with uniforms uBedS (block size) and depth (already declared by callers).
export const MEGA_GLSL = `
float bedMega(vec2 xz, vec2 d) {
  float a = dot(xz, d), c = -xz.x * d.y + xz.y * d.x;
  float w = 0.7 * sin(6.2831853 * c / 19.0 + 0.6 + 0.9 * sin(6.2831853 * a / 31.0)) + 0.35 * sin(6.2831853 * (0.8 * c + 0.45 * a) / 8.3 + 2.1);
  float a2 = 0.9397 * a + 0.342 * c;
  float P = 0.55 + 0.45 * sin(6.2831853 * c / 13.0 + 1.1) * sin(6.2831853 * a / 17.0 + 0.3);
  return P * (0.72 * sin(6.2831853 * (a + w) / 2.4) + 0.28 * sin(6.2831853 * (a2 + 0.6 * w) / 2.9 + 0.8));
}
`;
export const BED_GLSL = `
uniform float uBedS;
uniform vec2 uRipDir;
uniform float uBedRip;
${MEGA_GLSL}float bedRelief(vec2 xz, float D) {
  if (${BED_ON ? "false" : "true"} || uBedS < 1.0) return 0.0;
  float S = uBedS, amp = min(0.22 * D, 5.0);
  vec2 uv = xz / S;
  float r = amp * 0.45 * (0.6 * uv.x - 0.8 * uv.y);
  float a = 0.0105 * (xz.x * 0.83 + xz.y * 0.56), b = 0.0172 * (xz.x * -0.41 + xz.y * 0.91);
  r += amp * 0.32 * sin(6.2831853 * a + 0.7 * sin(6.2831853 * 0.004 * xz.y));
  r += amp * 0.14 * sin(6.2831853 * b + 1.3);
  r += uBedRip * min(0.1, 0.02 * D) * bedMega(xz, uRipDir);
${ROCKS.map(([rx, rz, h]) => `  { vec2 d = xz - vec2(${rx.toFixed(3)}, ${rz.toFixed(3)}) * S; float w = 0.035 * S; r += amp * ${(0.55 * h).toFixed(4)} * exp(-dot(d, d) / (w * w)); }`).join("\n")}
  return min(r, D - 0.3);
}
// Analytic slope (d/dx, d/dz) of the bedforms above: the cross-block slope, the two dune sets and the
// ~2.4 m megaripple (rocks left out). The drawn floor mesh is far too coarse to carry a 2.4 m form, so
// the floor shades with this instead; megaripple scales the 2.4 m term (0: a pixel wider than it). Its
// slope is a central difference of bedMega (the warped field has no tidy closed form).
vec2 bedReliefGrad(vec2 xz, float D, float megaripple) {
  if (${BED_ON ? "false" : "true"} || uBedS < 1.0) return vec2(0.0);
  float S = uBedS, amp = min(0.22 * D, 5.0), tau = 6.2831853;
  vec2 g = amp * 0.45 * vec2(0.6, -0.8) / S;
  float a = 0.0105 * (xz.x * 0.83 + xz.y * 0.56), b = 0.0172 * (xz.x * -0.41 + xz.y * 0.91);
  float pa = tau * a + 0.7 * sin(tau * 0.004 * xz.y);
  g += amp * 0.32 * cos(pa) * (tau * 0.0105 * vec2(0.83, 0.56) + vec2(0.0, 0.7 * cos(tau * 0.004 * xz.y) * tau * 0.004));
  g += amp * 0.14 * cos(tau * b + 1.3) * tau * 0.0172 * vec2(-0.41, 0.91);
  if (megaripple > 0.001) {
    const float e = 0.12;
    g += megaripple * uBedRip * min(0.1, 0.02 * D) * vec2(bedMega(xz + vec2(e, 0.0), uRipDir) - bedMega(xz - vec2(e, 0.0), uRipDir),
                                                         bedMega(xz + vec2(0.0, e), uRipDir) - bedMega(xz - vec2(0.0, e), uRipDir)) / (2.0 * e);
  }
  return g;
}
`;
