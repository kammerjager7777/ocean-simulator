import { MEGA_GLSL } from "./seabed.js";
import { ISLAND_GLSL } from "../physics/island.js";
import { sunVector } from "../ui/v23/sky.js";
import { standardDepth, reversedDepth } from "./depth.js";
// Caustics and sun shadows for the underwater scene.
// Caustics: Evan Wallace. A coarse grid of the live surface is refracted along
// the clock sun and drawn into a small map; triangles that shrink are brighter.
// Shadows: the boat, the buoy and the reef cast into one depth map. Underwater
// the shadow fills back in with depth (scattered light).

const GRID = 256;
const CAUST = 1024;
// 2048 over the ~360 m light window is ~0.18 m a texel. At 512 (0.7 m) a
// hull was four texels wide and a rock's noon shadow, 0.2-0.4 m long, was
// smaller than one texel, so neither read on the sand.
const SHADOW = 2048;
// One draw. The grid is a little larger than the shallow window so a ray
// from just outside can still land inside it. 256² is the ceiling.
const SPAN = 1.12;
// One map across the tank. A 64 m tile sat on the dry crown and the bank,
// where the net has to read, only saw the wrapped edge.
const TILE = 280;
// One texture for both maps. The caustic block is unused (the net is
// procedural). Shadow depth is packed into RGB under it, because an 8-bit
// red channel over a kilometre of range cannot see a boat two metres off
// the sand. Two samplers would push the sea past the 16-unit Mac limit.
export const LIGHT_ATLAS = { w: Math.max(CAUST, SHADOW), h: CAUST + SHADOW, cau: CAUST, sh: SHADOW };

export function lightSampleGlsl() {
  const { w, h, cau, sh } = LIGHT_ATLAS;
  const yScale = (cau / h).toFixed(6);
  const xScale = (cau / w).toFixed(6);
  const xInset = (0.5 / w).toFixed(6);
  const yInset = (0.5 / h).toFixed(6);
  const yMax = ((cau - 12) / h).toFixed(6);
  const grad = (6 / w).toFixed(6);
  return `
// v32-realism3 #36: set by a caller of causLive that wants the calm floor caustic (causCalm, in causLiveGlsl).
bool gCausCalm = false;
uniform sampler2D uLight;
float cauEdge(vec2 uv) {
  return smoothstep(0.0, 0.22, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
}
float lightCau(vec2 uv) {
  vec2 f = clamp(uv, vec2(0.0), vec2(1.0));
  vec2 a = vec2(f.x * ${xScale}, f.y * ${yScale});
  a = clamp(a, vec2(${xInset}, ${yInset}), vec2(${((cau - 0.5) / w).toFixed(6)}, ${yMax}));
  vec2 gx = clamp(dFdx(a), vec2(-${grad}), vec2(${grad}));
  vec2 gy = clamp(dFdy(a), vec2(-${grad}), vec2(${grad}));
  return textureGrad(uLight, a, gx, gy).r;
}
float lightSh(vec2 uv) {
  vec2 f = clamp(uv, vec2(0.0), vec2(0.999));
  ivec2 p = ivec2(f * ${sh}.0);
  return texelFetch(uLight, ivec2(p.x, ${cau} + p.y), 0).r;
}
uniform float uCausT;      // kept for the bindings; the caustics no longer scroll with time
uniform float uCausRough; // v32 (C3): 0 at 6 m/s .. 1 at 20 m/s
uniform vec2 uCausMss;    // issue #28: the chop patch's and the FFT grid's resolved mean square slope (roughness.js)
uniform vec4 uCausK;       // issue #24 knobs: gap, soft, warm, ripple (CAUS_KNOBS)
`;
}

// v32 side water: caustics from the live surface. No lattice, no tile, no time scroll.
// Sunlight refracted through a surface with height Hessian H crosses the bed at depth d with its
// cross-section scaled by det(I + a H), a = d (1 - 1/n) (Evan Wallace's area ratio, near-vertical sun),
// so the bed sees 1 / |det|: bright where a crest focuses, dark under a diverging trough, and the
// sharp lines are the folds (det -> 0). H is the live surface at the point the refracted sun ray leaves
// from: the FFT (long waves, 6 taps on fftR1 / fftR2, central differences) plus the chop patch (the short
// waves the surface draws, 3 taps, forward differences), one texel wide at a mip that follows the pixel
// footprint, so far caustics blur out instead of shimmering. The entry point is found by refracting the
// sun through the FFT normal there, not a flat sea.
// Real sand caustics in 0.3-5 m are made by centimetre ripples the model does not carry; the 0.25-2.4 m
// patches only fold below ~5 m. The focal length is lifted (CAUS_FOCAL*) so they fold in the shallows,
// as CAUS_DISP_GAIN lifts the dispersion: every line is still a fold of the live waves, so it moves and
// changes with them, crest to trough. The rainbow fringe is that dispersion: red and blue see their own
// focal length (n 1.331 / 1.343, split x CAUS_DISP_GAIN, held at least CAUS_FRINGE in the shallows), so
// their folds sit either side of the green one.
// The host declares fftR1, fftR2, fftL, physN, uCausPix (radians per pixel), uCausRough, and for
// (unless ?causchop=0) also chopTex, chopSize, chopScale, chopN, chopOn and valueNoise().
// Chrome / ANGLE Metal: the sea shader with the chop and fine patch Hessians (4 taps each, and three
// inlined copies of the caustic) could not finish its Metal pipeline compile. The FFT alone folds only
// into blobs in the shallows, so the short waves are back as one cheap band: the chop patch's Hessian
// by forward differences, 3 taps on the already-bound chopTex (centre, +x, +z) with one phase turn,
// faded out below ~6 m where those folds blur anyway. One copy of causLive per program, as before.
// ?causchop=0 drops the chop band for an A/B. The fine patch stays out.
const CAUS_CHOP = !(typeof location !== "undefined" && /[?&]causchop=0\b/.test(location.search));
// Issue #24 look knobs. Read once from the address; the numbers go to the shaders as one uniform
// (uCausK, set with the other caustic uniforms), the switches that change the code as defines.
//   ?causgap=    1.0  gap darkness: 0 = the old look's 0.9 floor with the light on top, 1 = full-energy gaps
//   ?caussoft=   1.0  multiplier on the sun-disk floor of |det| and on the Hessian pre-blur (larger = softer)
//   ?causwarm=   1.0  lit bands toward a warm white, gaps toward blue (0 = no tint)
//   ?causripple= 1.0  strength of the shallow ripple shimmer (0 = off, and its code is left out)
//   ?causold=1        the exact pre-#24 shaping (thin pow-6 net on a 0.9 floor), for a live A/B
//   ?causdbg=1        the raw caustic multiplier as grey (value / 2) on the floor; 2 = after floorMul's fade;
//                     3 = raw at value / 4 (reads up to 4 without clipping)
//   ?causnorm=   0.8  issue #25: CAUS_NORM_SH, the shallow energy normalisation (#24 had 0.5)
//   ?causgaptint=old  issue #25: the #24 gap tint (0.12, 0.64, 1.85), for A/B
//   ?causchopk=  4.0  issue #28: the most the chop band's Hessian is raised to keep its mean square slope
//   ?caussmear=  0.4  issue #28: cap on the roughness (uCausRough, 0 at 6 m/s .. 1 at 20) that smears the focus
//   ?causrough=       override uCausRough (0..1), for A/B
//   ?caustint=old     v32-realism fix 2: the #24 / #25 caustic tints (the field now multiplies the sand untinted)
//   ?causknee=   3.5  v32-realism fix 3: the soft knee in the first 1.5 m (HDR peaks); ?causfocus=old: #24 focus and knee
const causQ = (name, def, lo, hi) => {
  const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get(name) : null;
  const v = q === null ? NaN : Number(q);
  return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;
};
export const CAUS_KNOBS = Object.freeze({
  gap: causQ("causgap", 1.0, 0, 1.5),
  soft: causQ("caussoft", 1.0, 0.25, 4),
  warm: causQ("causwarm", 1.0, 0, 2),
  ripple: causQ("causripple", 1.0, 0, 3),
  old: typeof location !== "undefined" && /[?&]causold=1\b/.test(location.search),
  dbg: causQ("causdbg", 0, 0, 3),
  rough: causQ("causrough", -1, -1, 1),
  chopk: causQ("causchopk", 4.0, 1, 8),
  smear: causQ("caussmear", 0.4, 0, 1),
  norm: causQ("causnorm", 0.8, 0, 3),
});
// v32-realism fix 1: ?shaftlook=net puts the #29 shafts back whole (the net fold, straight extrusion, no
// peak lift, SHAFT_K 6.5, SHAFT_KNEE 0.6), for A/B. fftSea.js reads the same switch for the fold.
export const SHAFT_LOOK29 = typeof location !== "undefined" && new URLSearchParams(location.search).get("shaftlook") === "net";
// v32-bundle3 rays follow-up: ?shaftlook=fix1 puts back the fix-1 look as v32-realism shipped it (SHAFT_K 10,
// SHAFT_PEAK 3, SHAFT_KNEE 1.6, no floor gain, and fix 3's +0.35 caustic softness left on below 4 m), for A/B.
export const SHAFT_LOOK_FIX1 = typeof location !== "undefined" && new URLSearchParams(location.search).get("shaftlook") === "fix1";
// v32-bundle3 rays round 3: ?shaftlook=fix2 puts back the first rays follow-up (875d7fe) as it shipped: the
// wall's grey-teal body and floor, no near-face streaks, the views down through the surface at fix 1's gain.
export const SHAFT_LOOK_FIX2 = typeof location !== "undefined" && new URLSearchParams(location.search).get("shaftlook") === "fix2";
// The round-3 look is on unless one of the older looks is asked for.
export const SHAFT_LOOK_FIX3 = !(SHAFT_LOOK29 || SHAFT_LOOK_FIX1 || SHAFT_LOOK_FIX2);
// v32-realism3 #36 (Michael: "our caustics are too extreme", hard white veins, dark gaps, odd colours in the first metre):
// calm caustics. ?caus=old is the whole 5e7e54f caustic (lace on, no calming). Knobs (causCalm): ?causgapk= the share of a
// gap's dip kept (0.18), ?causcon= of a broad patch's lift (0.15), ?causline= the extra lift of the sharp folds (1.0),
// ?causpeak= the soft ceiling over flat-sea light (1.1), ?causlift= the energy put back on the whole bed (0: the web carries it),
// ?causchroma= the share of the colour split kept (0.25); in causLive: ?caussmall= the shallow ripple cell scale (0.35),
// ?causrip= the shallow ripples' weight (1.0), ?causweb= the web's peak lift (1.5), ?causwebw= its line width in cells (0.09), ?causwarp= the bend of its lines (0.8).
export const CAUS_CALM = !(typeof location !== "undefined" && new URLSearchParams(location.search).get("caus") === "old");
// v32-realism fix 3: ?causfocus=old keeps the #24 focus-with-depth curve and the single knee (A/B).
const CAUS_FOCUS_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("causfocus") === "old";
export function causLiveGlsl() {
  return `
#define CAUS_CHOP ${CAUS_CHOP ? 1 : 0}
#define CAUS_OLD ${CAUS_KNOBS.old ? 1 : 0}
#define CAUS_RIPPLE ${CAUS_KNOBS.ripple > 0 && !CAUS_KNOBS.old ? 1 : 0}
// v32-light-subtle: a slight rainbow edge back on the bright shallow lines (sidewater2 look, not the
// 09bd7fd grease outline: that was gain 5.0, fringe 0.075 / max 0.09, chroma 0.8 / 1.4). The shallows
// (0.3-3 m) split red and blue 5% of the focal length either side of green at full chroma; past ~5 m it
// falls back to gain 3.0 (4% split) at 0.6 chroma, so deep folds stay near grey.
#define CAUS_DISP_GAIN 3.0
#define CAUS_FRINGE 0.05
#define CAUS_FRINGE_MAX 0.065
#define CAUS_CHROMA 0.6
#define CAUS_CHROMA_SH 1.0
#define CAUS_FOCAL0 2.5
#define CAUS_FOCAL_K 4.4
#define CAUS_FOCAL_MAX 12.0
#define CAUS_FFT_GAIN ${CAUS_CHOP ? "4.0" : "6.0"}
#define CAUS_CHOP_GAIN 1.0
#define CAUS_LINE 4.5
// Issue #24 shaping (see causShape). Knob defaults are in CAUS_KNOBS above (uCausK = gap, soft, warm, ripple).
#define CAUS_SOFT0 0.2
#define CAUS_KNEE 2.2
#define CAUS_KNEE_SH ${causQ("causknee", 3.5, 1, 10).toFixed(3)}
#define CAUS_FOCUS_OLD ${CAUS_FOCUS_OLD ? 1 : 0}
// v32-realism3 #36: the lace (19a1cd0) is off by default; ?causlace=1 (or ?caus=old) puts it back.
#define CAUS_LACE ${CAUS_FOCUS_OLD ? "0.0" : causQ("causlace", CAUS_CALM ? 0.0 : 1.0, 0, 3).toFixed(3)}
#define CAUS_CALM ${CAUS_CALM ? 1 : 0}
#define CAUS_CALM_CON ${causQ("causcon", 0.15, 0, 1).toFixed(3)}
#define CAUS_CALM_LINE ${causQ("causline", 1.0, 0, 2).toFixed(3)}
#define CAUS_CALM_LIFT ${causQ("causlift", 0.0, 0, 0.5).toFixed(3)}
#define CAUS_CALM_GAP ${causQ("causgapk", 0.18, 0, 1).toFixed(3)}
#define CAUS_CALM_PEAK ${causQ("causpeak", 1.1, 0.1, 4).toFixed(3)}
#define CAUS_CALM_RIP ${causQ("causrip", 1.0, 0, 4).toFixed(3)}
#define CAUS_CALM_WEB ${causQ("causweb", 1.5, 0, 4).toFixed(3)}
#define CAUS_CALM_WARP ${causQ("causwarp", 0.8, 0, 2).toFixed(3)}
#define CAUS_CALM_WEBW ${causQ("causwebw", 0.09, 0.02, 0.5).toFixed(3)}
#define CAUS_CALM_CHROMA ${causQ("causchroma", 0.25, 0, 1).toFixed(3)}
#define CAUS_CALM_SMALL ${causQ("caussmall", 0.35, 0.1, 1).toFixed(3)}
#define CAUS_LACE_HI 3.0
#define CAUS_LACE_K 9.0
#define CAUS_LACE_S 0.9
#define CAUS_LACE_WARP 6.0
#define CAUS_SKY ${CAUS_FOCUS_OLD ? "0.0" : causQ("caussky", 0.2, 0, 0.6).toFixed(3)}
#define CAUS_NORM_SH ${CAUS_KNOBS.norm.toFixed(3)}
#define CAUS_GAMMA 0.7
#define CAUS_RIP_AMP 0.5
#define CAUS_RIP_MEAN 0.42
#define CAUS_CHROMA_NEW 0.35
#define CAUS_CHROMA_NEW_SH 0.5
#define CAUS_TINT_LIT vec3(1.1, 1.0, 0.88)
// Issue #25: the gap tint keeps the water's teal and nearly its luma (0.92). The #24 tint (0.12, 0.64, 1.85)
// had luma 0.62 and lifted blue over green 2.9x, so over the shallow ring the gaps went navy (36-41% of the
// ring's pixels past hue 203) and were darkened a second time on top of the energy normalisation.
#define CAUS_TINT_GAP ${typeof location !== "undefined" && new URLSearchParams(location.search).get("causgaptint") === "old" ? "vec3(0.12, 0.64, 1.85)" : "vec3(0.66, 0.97, 1.14)"}
// v32-realism fix 2: the colour model. ?caustint=old: the #24 / #25 tints (CAUS_TINT_LIT / CAUS_TINT_GAP).
#define CAUS_TINT_OLD ${typeof location !== "undefined" && new URLSearchParams(location.search).get("caustint") === "old" ? 1 : 0}
#define CAUS_SUN_WARM vec3(1.06, 1.0, 0.9)
#define CAUS_LONG_FLOOR 0.55
#define CAUS_PREBLUR_C 0.25
#define CAUS_PREBLUR_F 1.8
// Issue #28: at high wind the model moves the short waves' slope out of the chop patch (its mean square
// slope falls from 0.0031 at 6 m/s to 0.00016 at 25, roughness.js) into the sub-grid lobe, while the FFT's
// rises 16x. The chop band's Hessian, which draws the fine net, is raised back to the slope it has at
// 6-12 m/s (CAUS_CHOP_MSS_REF), at most CAUS_CHOP_COMP_MAX x; and the C3 smear stops growing past
// rough CAUS_SMEAR (about 12 m/s), so a storm sea draws a busier net instead of blurring to blotches.
#define CAUS_CHOP_COMP_MAX ${CAUS_KNOBS.chopk.toFixed(3)}
#define CAUS_SMEAR ${CAUS_KNOBS.smear.toFixed(3)}
#define CAUS_CHOP_MSS_REF 0.0025
#if CAUS_CHOP
// One patch's slope (dh/dx, dh/dz) at q, every wave's phase turned by psi (the surface's anti-tile turn).
vec2 causPatch(sampler2D tex, float size, float scale, vec2 q, float lod, float psi) {
  vec4 c = (textureLod(tex, q / size, lod) * 255.0 - 128.0) * (scale / 127.0);
  float cs = cos(psi), sn = sin(psi);
  return vec2(c.x * cs + c.y * sn, c.z * cs + c.w * sn);
}
// Hessian (hxx, hzz, hxz) of the chop patch at p: forward differences one texel (at the footprint's
// mip) wide, 3 taps, every wave's phase turned by one slowly wandering psi (the surface's anti-tile
// turn, so the net does not repeat with the patch).
vec3 causChopHess(vec2 p, float fp) {
  float texel = chopSize / max(chopN, 1.0);
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.0, 7.0);
  float e = texel * exp2(lod);
  float psi = 6.2832 * (valueNoise(p / 41.0 + 11.0) + 0.6 * valueNoise(p / 17.0 + 23.0));
  vec2 s0 = causPatch(chopTex, chopSize, chopScale, p, lod, psi);
  vec2 sx = causPatch(chopTex, chopSize, chopScale, p + vec2(e, 0.0), lod, psi);
  vec2 sz = causPatch(chopTex, chopSize, chopScale, p + vec2(0.0, e), lod, psi);
  return vec3(sx.x - s0.x, sz.y - s0.y, 0.5 * ((sx.y - s0.y) + (sz.x - s0.x))) / e;
}
#endif
// Live FFT slope (dh/dx, dh/dz) at xz: fftR1.z and fftR2.x, the plain shading copy.
vec2 causFftSlope(vec2 xz, float lod) {
  vec2 uv = (xz + 0.5 * fftL) / fftL + 0.5 / float(physN);
  return vec2(textureLod(fftR1, uv, lod).z, textureLod(fftR2, uv, lod).x);
}
// v32-realism fix 1: where the sun ray through an in-water point xz, dR metres down, left the surface.
// A beam is a bundle of rays refracted by the live surface, not by a flat sea: each march sample finds
// the flat exit point, refracts the sun through the live FFT normal there (as causLiveHess does for the
// floor) and steps back up along that ray. Under a crest the rays tilt toward each other, so beams
// converge, part and wobble with the waves instead of running as parallel straight lines. The normal is
// read at mip SHAFT_BEND_LOD (3.5: the longer waves, several metres, that steer a whole beam), and the tilt
// is raised by SHAFT_BEND (7) near the top of the column, easing to the true tilt (1x) over the last 40% of the way to the
// bed (dBedR), so a beam still lands on the floor caustic's own exit point (causLiveHess at mip 1). The
// real tilt is only (1 - 1/n) of the slope, a few degrees, hence the gain. ?shaftbend=0 is the old
// straight extrusion; ?shaftbend= and ?shaftbendlod= try other values.
#define SHAFT_BEND ${causQ("shaftbend", SHAFT_LOOK29 ? 0 : 7.0, 0, 12).toFixed(3)}
#define SHAFT_BEND_LOD ${causQ("shaftbendlod", 3.5, 0, 6).toFixed(3)}
#define SHAFT_BEND_MAX ${causQ("shaftbendmax", 8.0, 0.1, 50).toFixed(3)}
// shaftExitS: the same with the surface slope s0 given. The views from above march a nearly vertical ray
// whose exit points stay within a few metres, so they read the slope once a pixel (shaftSlope) and pass
// it to every sample (a per-sample read there cost ~10 fps close over the sea); the wall's level march
// crosses many beams and reads it per sample (shaftExit).
vec2 shaftSlope(vec2 xz, vec3 sunDir) {
  vec3 Rf = refract(-normalize(sunDir), vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) Rf = vec3(0.0, -1.0, 0.0);
  return SHAFT_BEND <= 0.0 ? vec2(0.0) : causFftSlope(xz, SHAFT_BEND_LOD);
}
vec2 shaftExitS(vec2 xz, float dR, vec3 sunDir, float dBedR, vec2 s0);
vec2 shaftExit(vec2 xz, float dR, vec3 sunDir, float dBedR) {
  vec3 Ls = normalize(sunDir);
  vec3 Rf = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) Rf = vec3(0.0, -1.0, 0.0);
  vec2 xz0 = xz + dR * Rf.xz / Rf.y;
  if (SHAFT_BEND <= 0.0) return xz0;
  float u = clamp(dR / max(dBedR, 1.0), 0.0, 1.0);
  return shaftExitS(xz, dR, sunDir, dBedR, causFftSlope(xz0, mix(SHAFT_BEND_LOD, 1.0, smoothstep(0.6, 1.0, u))));
}
vec2 shaftExitS(vec2 xz, float dR, vec3 sunDir, float dBedR, vec2 s0) {
  vec3 Ls = normalize(sunDir);
  vec3 Rf = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) Rf = vec3(0.0, -1.0, 0.0);
  vec2 lean = Rf.xz / Rf.y;
  vec2 xz0 = xz + dR * lean;
  if (SHAFT_BEND <= 0.0) return xz0;
  float u = clamp(dR / max(dBedR, 1.0), 0.0, 1.0);
  vec3 Rn = refract(-Ls, normalize(vec3(-s0.x, 1.0, -s0.y)), 1.0 / 1.333);
  if (Rn.y > -0.02) Rn = Rf;
  // A low sun already leans the beams, and its long slanted path turns a large gain into sample-to-sample
  // noise (fine streaks on a wall at 07:45): the extra gain falls off as Rf.y^4 (0.28x at 07:45, 0.85x at
  // 11:17), and the shift is soft-capped at SHAFT_BEND_MAX metres.
  float G = 1.0 + (SHAFT_BEND - 1.0) * pow(-Rf.y, 4.0);
  vec2 D = dR * (Rn.xz / Rn.y - lean) * (mix(G, 1.0, smoothstep(0.6, 1.0, u)) - 1.0);
  return xz0 + dR * (Rn.xz / Rn.y - lean) + D / (1.0 + length(D) / SHAFT_BEND_MAX);
}
vec3 causFftHess(vec2 xz, float fp) {
  float texel = fftL / float(physN);
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.5, 5.0);
  float e = texel * exp2(lod);
  vec2 uv = (xz + 0.5 * fftL) / fftL + 0.5 / float(physN);
  vec2 du = vec2(e / fftL, 0.0);
  float hxx = textureLod(fftR1, uv + du, lod).z - textureLod(fftR1, uv - du, lod).z;
  float hxz = textureLod(fftR2, uv + du, lod).x - textureLod(fftR2, uv - du, lod).x;
  float hzz = textureLod(fftR2, uv + du.yx, lod).x - textureLod(fftR2, uv - du.yx, lod).x;
  return vec3(hxx, hzz, hxz) / (2.0 * e);
}
// The live surface Hessian over the bed point bedP (y = -depth), lit by sunDir, read over a footprint of
// fpF (FFT) / fpC (chop) metres. Also returns the surface point the refracted sun ray leaves from (xzS),
// where a flat sea would have it leave (xz0), and the FFT's share of H alone (Hf).
vec3 causLiveHess(vec3 bedP, vec3 sunDir, float fpF, float fpC, out vec2 xzS, out vec2 xz0, out vec3 Hf) {
  float d = max(-bedP.y, 0.0);
  vec3 Ls = normalize(sunDir);
  vec3 Rf = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) Rf = vec3(0.0, -1.0, 0.0);
  xz0 = bedP.xz + d * Rf.xz / Rf.y;
  // Refract through the live FFT normal at that point, and step to where that ray leaves the surface.
  vec2 s0 = causFftSlope(xz0, 1.0);
  vec3 Rn = refract(-Ls, normalize(vec3(-s0.x, 1.0, -s0.y)), 1.0 / 1.333);
  if (Rn.y > -0.02) Rn = Rf;
  xzS = bedP.xz + d * Rn.xz / Rn.y;
  Hf = CAUS_FFT_GAIN * causFftHess(xzS, fpF);
  vec3 H = Hf;
#if CAUS_CHOP
  // Its weight is 0 below 6 m: skip the 3 taps there (the open floor and the deep slope).
  float gC = uCausMss.x > 1e-6 ? clamp(sqrt(CAUS_CHOP_MSS_REF / uCausMss.x), 1.0, CAUS_CHOP_COMP_MAX) : 1.0;
  if (d < 6.0) H += chopOn * CAUS_CHOP_GAIN * gC * (1.0 - smoothstep(2.0, 6.0, d)) * causChopHess(xzS, fpC);
#endif
  return H;
}
#if CAUS_OLD
// ?causold=1: the pre-#24 shaping, exactly. Focus and fold ridge for one colour at focal factor a.
float causFold(vec3 H, float a) {
  float det = (1.0 + a * H.x) * (1.0 + a * H.y) - a * a * H.z * H.z;
  float g = min(1.0 / max(abs(det), 0.1), 5.0);
  float ridge = pow(max(1.0 - abs(det) * CAUS_LINE, 0.0), 6.0);
  // A net of thin bright filaments around darker cells, not lit blobs with an outline: the broad
  // 1 / |det| fill is kept low and the narrow fold ridge carries the light.
  return 0.22 * (g - 1.0) + 1.5 * ridge;
}
// Light on the bed relative to a flat sea, per colour. fp: the pixel footprint on the bed (m).
vec3 causLive(vec3 bedP, vec3 sunDir, float fp) {
  float d = max(-bedP.y, 0.0);
  if (d < 0.02) return vec3(1.0);
  vec2 xzS, xz0;
  vec3 Hf;
  vec3 H = causLiveHess(bedP, sunDir, fp, fp, xzS, xz0, Hf);
  float a = 0.2521 * min(CAUS_FOCAL0 + CAUS_FOCAL_K * d, CAUS_FOCAL_MAX);   // (1 - 1/1.337) x focal length
  // Dispersion: half the red-blue spread of (1 - 1/n) is 1.33% of green's; x CAUS_DISP_GAIN, and held
  // at least CAUS_FRINGE in the ankle-to-waist shallows, where the fringe has to read.
  float shK = smoothstep(0.15, 0.4, d) * (1.0 - smoothstep(3.0, 5.0, d));
  float sp = mix(0.0133 * CAUS_DISP_GAIN, clamp(max(0.0133 * CAUS_DISP_GAIN, CAUS_FRINGE), 0.0, CAUS_FRINGE_MAX), shK);
  vec3 net = vec3(causFold(H, a * (1.0 - sp)), causFold(H, a), causFold(H, a * (1.0 + sp)));
  net = mix(vec3(dot(net, vec3(1.0 / 3.0))), net, mix(CAUS_CHROMA, CAUS_CHROMA_SH, shK));
  // C3 (Dera, via Tessendorf): a rougher sea smears the focused lines past the first few tens of cm.
  float c3 = mix(1.0, 0.45, clamp(uCausRough, 0.0, 1.0) * smoothstep(0.6, 4.0, d));
  // Light under a diverging trough. The long FFT troughs run for tens of metres along the swell, and
  // taking them down to ~0.5 (with a hard clamp at 0.45) drew long, hard-edged dark-navy streaks on the
  // water over the slope; 09bd7fd's net never went below 0.84. The spread side is compressed smoothly
  // (at most ~0.15 under the flat-sea level, no clamp edge); the bright folds keep their full gain.
  vec3 v = net * 0.8 * c3;
  vec3 dark = 0.15 * (1.0 - exp(min(v, 0.0) / 0.15));
  return vec3(0.9) + max(v, 0.0) - dark;
}
#else
// Issue #24: the light is the focusing itself, 1 / |det|, not a line drawn at the fold.
// - Sun-disk floor: the sun is half a degree wide, so a cusp lands as a soft band, never a line:
//   g = 1 / sqrt(det^2 + soft^2), which peaks at 1 / soft with a round top (no plateau, no kink),
//   scaled so a flat sea (det 1) is still exactly 1 whatever the softness.
// - Soft knee above CAUS_KNEE: the peaks keep their gradation toward white instead of one clipped level.
// - Energy: a bright band is paid for by darker gaps; the multiplier's mean over the floor is about 1
//   (causLive's norm; check with ?causdbg=1 or 3). No 0.9 floor, no cap on the chop-scale gaps.
float causShape(vec3 H, float a, float soft) {
  float det = (1.0 + a * H.x) * (1.0 + a * H.y) - a * a * H.z * H.z;
  return sqrt((1.0 + soft * soft) / (det * det + soft * soft));   // 1 under a flat sea
}
// Contrast (gamma, from ?causgap=), then the soft knee, then the energy normalisation.
// v32-realism fix 3: the knee is raised to CAUS_KNEE_SH in the first 1.5 m (eased back to CAUS_KNEE by
// 4 m), so a focused band there is HDR light, 2.5-4x the flat sea, that the sea's shoulder carries to a
// near white; the energy norm still pays for it with the gaps, so the floor's mean does not rise.
vec3 causTone(vec3 g, float gam, float norm, float knee) {
  g = pow(g, vec3(gam));
  vec3 over = max(g - knee, 0.0);
  return (min(g, knee) + over / (1.0 + over / knee)) / norm;
}
// Softness with depth: the rays have not focused yet in the first metre and a half, and past ~5 m they
// have crossed and the water scatters them, so the band is tightest at about 2-4 m and broader on both
// sides. 1 at 2-4 m; it grows smoothly above and below (the same factor widens the Hessian pre-blur).
// v32-realism fix 3: with 0.5 and 1 m on the depth control, the tightest band is at 0.5-1 m (real sand
// caustics are sharpest ankle to knee deep), easing a little softer by 2-4 m (1.06 / 1.31) and broad past
// ~10 m as before; only the first 15-50 cm (a film of water the rays have not focused in) stays soft.
// ?causfocus=old: the #24 curve (sharpest at 2-4 m, 2.35x softer at 0.5 m) and knee.
float causSoftK(float d) {
#if CAUS_FOCUS_OLD
  return 1.0 + 1.4 * (1.0 - smoothstep(0.3, 1.8, d)) + 1.1 * smoothstep(4.0, 14.0, d);
#else
  // v32-bundle3 rays follow-up: the 2-4 m easing (+0.35) goes back out over 4-6 m, so a deeper bed has the
  // #24 width again (fix 3 left it on at every depth: 1.25x softer at 8 m, which smeared the floor's net and
  // the curtains seen through a wall in 6-12 m of water). Unchanged at 4 m and above.
  return 1.0 + 0.6 * (1.0 - smoothstep(0.15, 0.5, d)) + 0.35 * smoothstep(1.0, 4.0, d)${SHAFT_LOOK_FIX1 ? "" : " * (1.0 - smoothstep(4.0, 6.0, d))"} + 1.1 * smoothstep(4.0, 14.0, d);
#endif
}
// v32-realism3 #36: the floor's caustic, calmed. causLive applies it to the focusing field, before the fine ripple
// shimmer goes on top, when its caller sets gCausCalm (the floor from above, the floor through a wall, the rock and
// coral pass); the wall streaks' taps leave it off and read the field as it was. Real sand under clear shallow water is
// lit sand with thin soft brighter lines: the gaps are about the plain sunlit sand, the lines a modest lift. So:
//  - the contrast about the flat-sea level is cut to CAUS_CALM_CON (linear in the light, so the mean light on
//    the floor, ~1 by causLive's energy norm, is unchanged: a band 3x becomes ~1.7x, a gap 0.5 becomes ~0.83);
//  - a focused band then rolls off softly to at most 1 + CAUS_CALM_PEAK (no white-hot veins);
//  - the colour split (the dispersion fringes and the warm band tint) keeps CAUS_CALM_CHROMA of its strength, so
//    the first metre has no rainbow or grey-blue edges; the sand's own colour does the rest.
// In the first ~0.3 m (where the rays have barely started to focus) it is calmer still, and it eases back toward
// the full contrast past ~6 m, where the floor is far, dim and fogged (the walls' deep floors keep their net).
vec3 causCalm(vec3 g, float d) {
#if CAUS_CALM
  float f = dot(g, vec3(0.2126, 0.7152, 0.0722));
  vec3 tint = mix(vec3(1.0), g / max(f, 1e-3), CAUS_CALM_CHROMA);
  // Tone curve on the light over a flat sea (e = f - 1). Gaps keep CAUS_CALM_GAP of their dip (plain sand, a
  // touch darker); the broad half-focused patches (e up to ~1) keep CAUS_CALM_CON of their lift, so the metre-scale
  // blotches go; only the sharp folds, which are thin (e past ~1), add CAUS_CALM_LINE more, rolled off softly
  // to at most 1 + CAUS_CALM_PEAK: lit sand with thin, soft, brighter lines. In the first ~0.3 m it is calmer
  // still; over 3.5-6.5 m it eases back to the field as it was (the deep floors seen through the walls keep their net).
  float deepK = smoothstep(3.5, 6.5, d);
  float shallowK = mix(0.6, 1.0, smoothstep(0.1, 0.45, d));
  float e = f - 1.0;
  float c = e < 0.0 ? CAUS_CALM_GAP * shallowK * e
                    : shallowK * (CAUS_CALM_CON * e + CAUS_CALM_LINE * smoothstep(0.6, 2.2, e));
  c = c > 0.0 ? c / (1.0 + c / CAUS_CALM_PEAK) : c;
  // Energy: the light the cut peaks no longer carry lands between them (the floor's mean light is about the
  // field's own, ~1), so the whole bed takes CAUS_CALM_LIFT back.
  c += CAUS_CALM_LIFT;
  return max(1.0 + mix(c, e, deepK), 0.0) * mix(tint, g / max(f, 1e-3), deepK);
#else
  return g;
#endif
}
#if CAUS_RIPPLE
// Shallow ripples: the centimetre-to-decimetre ripples the 256^2 FFT and the chop patch do not carry
// make the fine shimmer on real sand in the first few metres. Two scales of cellular (Worley F1) light,
// from an integer hash (no texture), in world metres on the surface, so nothing tiles; combined with
// min() as in the scrolled-texture trick. Soft: each layer is a smooth rise toward its cell edges.
uvec2 causPcg(uvec2 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  v.x += v.y * 1664525u; v.y += v.x * 1664525u;
  v ^= v >> 16u;
  return v;
}
vec2 causCell(ivec2 c) { return vec2(causPcg(uvec2(c + 32768))) * (1.0 / 4294967296.0); }
// Smooth F1 (a log-sum-exp soft minimum of the squared distances, so the cell edges are round ridges,
// never creases or lines) over the 3x3 neighbourhood, feature points anywhere in the cell.
float causWorley3(vec2 p) {
  vec2 i = floor(p), f = p - i;
  float s = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 r = o + causCell(ivec2(i + o)) - f;
    s += exp(-12.0 * dot(r, r));
  }
  return sqrt(max(-log(s) / 12.0, 0.0));
}
// The same over the 2x2 cells nearest p, feature points kept in the middle 0.4 of each cell: then the
// points left out are at least 0.8 away (a weight under exp(-7.7)), so the cheap read has no seams.
float causWorley2(vec2 p) {
  vec2 i = floor(p), f = p - i;
  vec2 b = i + step(0.5, f) - 1.0;
  float s = 0.0;
  for (int k = 0; k < 4; k++) {
    vec2 c = b + vec2(float(k & 1), float(k >> 1));
    vec2 r = c + 0.3 + 0.4 * causCell(ivec2(c) + 7919) - p;
    s += exp(-12.0 * dot(r, r));
  }
  return sqrt(max(-log(s) / 12.0, 0.0));
}
// v32-realism fix 3: the lace. Real sand under 0.3-1.5 m of water is lit by curved, merging filaments from
// the short ripples (decimetre cells), sharper than any fold the FFT or the chop band can make that shallow
// (their curvature only folds deeper, so 0.5-1 m read as soft blobs). Each of two smooth noise fields
// (two octaves of valueNoise) is drawn as a ridge along its n = 0.5 contour, pow(1 - |2n - 1|, CAUS_LACE_K):
// a curved line that is wide where the field is flat and thin where it is steep, so the width and the
// brightness vary along it, and the lines run together; where the two fields' lines cross they add a
// bright knot. The cells are warped by the live FFT slope (and drift slowly), so the net bends and slides
// with the surface. The caller weights it by the focused band (causLive), so the gaps stay plain sand.
// Gone by 2 m (smoothly), faded once the lines are under a pixel or two. ?causlace=0 is off.
float causLaceLine(vec2 q) {
  float n = 0.8 * valueNoise(q) + 0.2 * valueNoise(q * 2.13 + 7.7);
  return pow(max(1.0 - abs(2.0 * n - 1.0) * 1.55, 0.0), CAUS_LACE_K);
}
float causLace(vec2 p, vec2 slope, float t, float fp) {
  vec2 q = p / CAUS_LACE_S + CAUS_LACE_WARP * slope;
  float a = causLaceLine(mat2(0.8, 0.6, -0.6, 0.8) * q + t * vec2(0.21, 0.07));
  float b = causLaceLine(mat2(0.28, -0.96, 0.96, 0.28) * q * 1.27 + t * vec2(-0.09, 0.17) + 3.1);
  float line = a + 0.8 * b + 2.5 * a * b;
  return line * (1.0 - smoothstep(0.03, 0.08, fp));
}
// v32-realism3 (#36 review): the calm floor's fine web. Thin soft bright lines along the cell borders of two
// Voronoi layers (F2 - F1: 0 on a border), the same cells and drift as causRipple, so the web is where the
// ripples' cells meet and nowhere else: the cells themselves are plain sand. Faded out before the lines get
// under a couple of pixels.
float causWebLine(vec2 p, float w) {
  // Warped (two octaves of value noise, up to ~0.4 cell): curved borders that bend and bunch like real
  // caustic filaments, not straight polygon edges; and uneven along their length.
  vec2 wp = vec2(valueNoise(p * 0.9 + 3.7), valueNoise(p * 0.9 + 19.1)) - 0.5
          + 0.5 * (vec2(valueNoise(p * 2.1 + 7.3), valueNoise(p * 2.1 + 41.9)) - 0.5);
  float amp = 0.45 + 0.55 * smoothstep(0.25, 0.75, valueNoise(p * 0.6 + 11.3));
  p += CAUS_CALM_WARP * wp;
  vec2 i = floor(p), f = p - i;
  float F1 = 8.0, F2 = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 r = o + causCell(ivec2(i + o)) - f;
    float dd = dot(r, r);
    if (dd < F1) { F2 = F1; F1 = dd; } else if (dd < F2) { F2 = dd; }
  }
  float e = sqrt(F2) - sqrt(F1);
  float l = 1.0 - smoothstep(0.0, w * mix(0.7, 1.4, amp), e);
  return l * l * amp;
}
float causWeb(vec2 p, float t, float fp) {
  const float C1 = 0.85, C2 = 1.37;
  vec2 q1 = mat2(0.8, 0.6, -0.6, 0.8) * p / C1 + t * vec2(0.17, 0.05);
  vec2 q2 = mat2(0.28, -0.96, 0.96, 0.28) * p / C2 + t * vec2(-0.06, 0.11);
  float w1 = CAUS_CALM_WEBW + 1.5 * fp / C1, w2 = CAUS_CALM_WEBW + 1.5 * fp / C2;
  float l = max(causWebLine(q1, w1), 0.7 * causWebLine(q2, w2));
  return l * (1.0 - smoothstep(0.03, 0.12, fp));
}
// Mean-1 shimmer at surface point p (metres), t the sim time, fp the pixel footprint (fades out before the
// cells get small on screen, so it never aliases).
float causRipple(vec2 p, float t, float fp) {
  const float C1 = 0.85, C2 = 1.37;
  vec2 q1 = mat2(0.8, 0.6, -0.6, 0.8) * p / C1 + t * vec2(0.17, 0.05);
  vec2 q2 = mat2(0.28, -0.96, 0.96, 0.28) * p / C2 + t * vec2(-0.06, 0.11);
  float l1 = smoothstep(0.0, 0.75, causWorley3(q1));
  float l2 = smoothstep(0.0, 0.62, causWorley2(q2));
  float h = max(0.3 - abs(l1 - l2), 0.0) / 0.3;
  float c = min(l1, l2) - 0.075 * h * h;   // a smooth min(): no crease where the layers cross
  return 1.0 + (1.0 - smoothstep(0.05, 0.16, fp)) * CAUS_RIP_AMP * (c - CAUS_RIP_MEAN);
}
#endif
// Light on the bed relative to a flat sea, per colour. fp: the pixel footprint on the bed (m).
vec3 causLive(vec3 bedP, vec3 sunDir, float fp) {
  float d = max(-bedP.y, 0.0);
  if (d < 0.02) return vec3(1.0);
  float rough = clamp(uCausRough, 0.0, 1.0) * smoothstep(0.6, 4.0, d);
  // Softness: the sun-disk floor and the Hessian pre-blur (the normals blurred before the focusing, as
  // Real Caustics' Pre-Blur: a wider difference step at a coarser mip, no extra taps). A rough sea
  // smears the focus too (C3), up to rough CAUS_SMEAR (issue #28).
  float sk = causSoftK(d) * uCausK.y * (1.0 + 0.6 * min(rough, CAUS_SMEAR));
  vec2 xzS, xz0;
  vec3 Hf;
  vec3 H = causLiveHess(bedP, sunDir, max(fp, CAUS_PREBLUR_F * (sk - 1.0)), max(fp, CAUS_PREBLUR_C * sk), xzS, xz0, Hf);
  float a = 0.2521 * min(CAUS_FOCAL0 + CAUS_FOCAL_K * d, CAUS_FOCAL_MAX);   // (1 - 1/1.337) x focal length
  // Dispersion: half the red-blue spread of (1 - 1/n) is 1.33% of green's; x CAUS_DISP_GAIN, and held
  // at least CAUS_FRINGE in the ankle-to-waist shallows. On a wide band it is a slight edge split.
  float shK = smoothstep(0.15, 0.4, d) * (1.0 - smoothstep(3.0, 5.0, d));
  float sp = mix(0.0133 * CAUS_DISP_GAIN, clamp(max(0.0133 * CAUS_DISP_GAIN, CAUS_FRINGE), 0.0, CAUS_FRINGE_MAX), shK);
  float soft = CAUS_SOFT0 * sk;
  vec3 g = vec3(causShape(H, a * (1.0 - sp), soft), causShape(H, a, soft), causShape(H, a * (1.0 + sp), soft));
  g = mix(vec3(dot(g, vec3(1.0 / 3.0))), g, mix(CAUS_CHROMA_NEW, CAUS_CHROMA_NEW_SH, shK));
  // Energy: a backward lookup samples the surface evenly, not the bed, so 1 / |det| over-counts the
  // focused side where the folds are dense (the chop band in the shallows). Measured with ?causdbg=3:
  // the mean is ~1.45-1.7 x in 1-3 m and ~1.0 past ~7 m, less when the softness is raised.
  float norm = 1.0 + CAUS_NORM_SH * (1.0 - smoothstep(3.0, 7.0, d)) / (sk * sk);
  float gamT = 1.0 + CAUS_GAMMA * clamp(uCausK.x, 0.0, 1.5), kneeT = ${CAUS_FOCUS_OLD ? "CAUS_KNEE" : "mix(CAUS_KNEE_SH, CAUS_KNEE, smoothstep(1.5, 4.0, d))"};
  g = causTone(g, gamT, norm, kneeT);
  // The long FFT troughs run for tens of metres along the swell; at full depth they drew long navy
  // streaks over the slope (the reason for the old 0.15 cap). Only their share is compressed: the FFT's
  // own spread 1 / detF, where it darkens, is lifted to a smooth floor of CAUS_LONG_FLOOR, and the chop-
  // scale gaps inside it keep their full depth.
  float detF = (1.0 + a * Hf.x) * (1.0 + a * Hf.y) - a * a * Hf.z * Hf.z;
  float tF = 1.0 / max(detF, 1.0);
  float tC = 1.0 - (1.0 - CAUS_LONG_FLOOR) * (1.0 - exp(-(1.0 - tF) / (1.0 - CAUS_LONG_FLOOR)));
  g *= tC / tF;
#if CAUS_CALM
  if (gCausCalm) g = causCalm(g, d);
#endif
#if CAUS_RIPPLE
  // Ripples (1 to ~3 m, gone by 6 m), at the point the refracted sun ray leaves the surface, carried twice
  // as far again by the live slope there, so they slide with the waves and the sun and never on their own.
  // A rough sea breaks the ripples' focus up as it does the long waves' (C3): they fade out with it.
  float rw = uCausK.w * smoothstep(0.08, 0.35, d) * (1.0 - smoothstep(3.0, 6.0, d)) * (1.0 - 0.8 * min(clamp(uCausRough, 0.0, 1.0), CAUS_SMEAR));
#if CAUS_CALM
  // v32-realism3 #36: real sand caustics under ankle-to-knee water are small cells (a few cm to a couple of
  // decimetres: the short ripples focus that close), so the ripple cells shrink to CAUS_CALM_SMALL of their
  // size in the first half metre, back to full by 2 m.
  float rsc = mix(CAUS_CALM_SMALL, 1.0, smoothstep(0.5, 2.0, d));
  // On the calmed field the ripples are the fine lines, so they keep CAUS_CALM_RIP x their amplitude where they
  // are small (back to 1 by 2 m; they are gone by 6 m, so the walls' 7 m caustic taps are untouched).
  rw *= mix(CAUS_CALM_RIP, 1.0, smoothstep(1.0, 2.0, d));
  // Only the cells' bright web is kept (the edges, above the field's mean): the cell centres were dark dots, a
  // leopard pattern of blobs once the broad focusing under them was calmed. A small constant keeps the mean.
  if (d < 6.0 && rw > 0.001) {
    if (gCausCalm) {
      // The calm floor: only a thin bright web along the ripple cells' borders (causWeb); the cells between are
      // plain sand (no dark centres: the Worley shimmer's cell centres read as a leopard pattern once calmed).
      g *= 1.0 + rw * CAUS_CALM_WEB * (1.0 + 0.6 * (1.0 - smoothstep(0.5, 1.0, d))) * causWeb((xzS + 1.0 * (xzS - xz0)) / rsc, uCausT, fp / rsc);
    } else {
      g *= 1.0 + rw * (causRipple((xzS + 1.0 * (xzS - xz0)) / rsc, uCausT, fp / rsc) - 1.0);
    }
  }
#else
  if (d < 6.0 && rw > 0.001) g *= 1.0 + rw * (causRipple(xzS + 1.0 * (xzS - xz0), uCausT, fp) - 1.0);
#endif
  float lw = CAUS_LACE * smoothstep(0.08, 0.3, d) * (1.0 - smoothstep(1.0, 2.0, d)) * (1.0 - 0.8 * min(clamp(uCausRough, 0.0, 1.0), CAUS_SMEAR));
  if (lw > 0.001) {
    // Only where the long waves already focus: the gaps keep plain sand (a trace of lace, 0.12, survives).
    float band = 0.12 + 0.88 * smoothstep(0.85, 1.6, dot(g, vec3(0.2126, 0.7152, 0.0722)));
    g *= 1.0 + lw * band * CAUS_LACE_HI * causLace(xzS, (xzS - xz0) / max(d, 0.1), uCausT, fp);
  }
#endif
  // C3 (Dera, via Tessendorf): a rougher sea smears the focused light past the first few tens of cm.
  g = 1.0 + (g - 1.0) * mix(1.0, 0.55, min(rough, CAUS_SMEAR));
  // ?causgap=: 0 puts the light back on the old 0.9 floor, 1 lets the gaps pay for the bands.
  g = mix(vec3(0.9) + max(g - 1.0, 0.0), g, uCausK.x);
#if CAUS_TINT_OLD
  // Colour (#24 / #25, ?caustint=old): the bands warm white, the gaps tinted toward the water's blue.
  float f = dot(g, vec3(0.2126, 0.7152, 0.0722));
  float s = f < 1.0 ? -smoothstep(0.0, 0.6, 1.0 - f) : smoothstep(0.0, 1.2, f - 1.0);
  vec3 tint = s < 0.0 ? mix(vec3(1.0), CAUS_TINT_GAP, -s) : mix(vec3(1.0), CAUS_TINT_LIT, s);
  return max(g * mix(vec3(1.0), tint, uCausK.z), 0.0);
#else
  // v32-realism fix 2: the caustic is light, not paint. It multiplies the bed's albedo (the sand) before
  // the water path's Beer-Lambert (the caller's T) and in-scatter, so the blue-green comes only from the
  // water between the bed and the eye. A focused band is more of the direct sun, a slightly warm white
  // (CAUS_SUN_WARM, x ?causwarm=); a gap is less of it, the same sand colour darker, never tinted (the
  // old gap tint lifted blue over red 1.7x on top of the water's own, teal-on-teal).
  // v32-realism fix 3: only the direct sun is focused. The skylight share of the light on the bed (CAUS_SKY,
  // ~20% under a high sun in clear water) is not, so a gap keeps it and stays sand, never soot, and the
  // HDR peaks are the sun's share times the focus. ?causfocus=old leaves it out (the #24 field as it was).
  float f = dot(g, vec3(0.2126, 0.7152, 0.0722));
  vec3 warm = mix(vec3(1.0), CAUS_SUN_WARM, uCausK.z * smoothstep(0.0, 1.2, f - 1.0));
  return max(CAUS_SKY + (1.0 - CAUS_SKY) * g * warm, 0.0);
#endif
}
#endif
// The in-water light shafts (issue #14) read the same live FFT focusing from a field the sea step
// bakes into R3.y (SHAFT_FS in fftSea.js); shaftField / shaftScatter in view.js march it.
`;
}

export function shadowGlsl() {
  const { cau, sh } = LIGHT_ATLAS;
  return `
// Depth of one shadow texel. Clamped inside the shadow block, so a tap at the
// edge cannot read the caustic rows above it.
float shadowDepthAt(ivec2 ip) {
  ip = clamp(ip, ivec2(0), ivec2(${sh - 1}));
  vec3 e = texelFetch(uLight, ivec2(ip.x, ${cau} + ip.y), 0).rgb;
  return dot(e, vec3(1.0, 0.0039215686, 0.0000153787));
}
// Percentage-closer, by hand. The atlas is RGB-packed depth, so linear
// filtering cannot compare. Each of the four texels is a smooth 0..1 test (a
// thin ramp past the bias, not a hard step), then the four are blended with
// hermite weights. One unit of depth is the whole light range (about 1 km).
// The sea floor is not a caster, so the bias only covers depth precision:
// ~2 cm, ramp ~5 cm. Any occluder blocks fully, down to the low rim of a rock
// a few centimetres off the sand (a wider ramp let that rim leak light, and a
// rock's shadow read as a faint grey). The boat and the reef offset along
// their normals before the test, so they do not shadow themselves.
float shadowBilin(vec2 uv, float z) {
  vec2 g = uv * ${sh}.0 - 0.5;
  vec2 f = fract(g);
  f = f * f * (3.0 - 2.0 * f);
  ivec2 i0 = ivec2(floor(g));
  const float bias = 0.00002;
  const float soft = 0.00005;
  float a = smoothstep(bias, bias + soft, z - shadowDepthAt(i0));
  float b = smoothstep(bias, bias + soft, z - shadowDepthAt(i0 + ivec2(1, 0)));
  float c = smoothstep(bias, bias + soft, z - shadowDepthAt(i0 + ivec2(0, 1)));
  float d = smoothstep(bias, bias + soft, z - shadowDepthAt(i0 + ivec2(1, 1)));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
// Blocker search tap, smooth in position: the four texels of the bilinear
// footprint each add their depth, weighted by the bilinear weight and by how
// surely they block. A raw texel test here switched the penumbra width at
// every texel edge and drew squares in the soft edge.
void shadowBlk(vec2 t, float z, inout float sumD, inout float sumW) {
  vec2 g = t - 0.5;
  vec2 f = fract(g);
  ivec2 i0 = ivec2(floor(g));
  float d0 = shadowDepthAt(i0), d1 = shadowDepthAt(i0 + ivec2(1, 0));
  float d2 = shadowDepthAt(i0 + ivec2(0, 1)), d3 = shadowDepthAt(i0 + ivec2(1, 1));
  float w0 = (1.0 - f.x) * (1.0 - f.y) * smoothstep(0.00002, 0.00007, z - d0);
  float w1 = f.x * (1.0 - f.y) * smoothstep(0.00002, 0.00007, z - d1);
  float w2 = (1.0 - f.x) * f.y * smoothstep(0.00002, 0.00007, z - d2);
  float w3 = f.x * f.y * smoothstep(0.00002, 0.00007, z - d3);
  sumD += w0 * d0 + w1 * d1 + w2 * d2 + w3 * d3;
  sumW += w0 + w1 + w2 + w3;
}
// Light position and the in-water fill. Returns false off the map.
bool shadowSetup(vec3 w, out vec3 p, out float fill) {
  vec4 lp = uShVP * vec4(w, 1.0);
  p = lp.xyz / max(lp.w, 1e-4) * 0.5 + 0.5;
  fill = clamp(1.0 - exp(-max(0.0, -w.y) * 0.08), 0.0, 0.6);
  return !(p.x < 0.02 || p.x > 0.98 || p.y < 0.02 || p.y > 0.98);
}
// Sea floor. Under water the sun arrives as a forward-scattered cone, not a
// point, so the penumbra grows with the gap between occluder and sand
// (percentage-closer soft shadows). A rock half a metre tall gets a soft
// contact shadow round its foot even at noon, when its hard shadow is only
// 0.2 m long and mostly under it; a hull 2-3 m up keeps a dark core and a
// ~0.7 m soft edge.
float shadowFactor(vec3 w) {
  if (uCausDay < 0.01) return 1.0;
  vec3 p; float fill;
  if (!shadowSetup(w, p, fill)) return 1.0;
  // Metres per shadow texel and per unit of stored depth, read off the
  // orthographic light matrix, so they follow the sea size.
  float texM = 2.0 / (length(vec3(uShVP[0][0], uShVP[1][0], uShVP[2][0])) * ${sh}.0);
  float zM = 2.0 / length(vec3(uShVP[0][2], uShVP[1][2], uShVP[2][2]));
  vec2 tc = p.xy * ${sh}.0;
  float sr = clamp(0.5 / texM, 1.5, 6.0);
  float sumD = 0.0, sumW = 0.0;
  shadowBlk(tc, p.z, sumD, sumW);
  shadowBlk(tc + vec2(sr, 0.3 * sr), p.z, sumD, sumW);
  shadowBlk(tc + vec2(-0.76 * sr, 0.7 * sr), p.z, sumD, sumW);
  shadowBlk(tc + vec2(-0.24 * sr, -sr), p.z, sumD, sumW);
  float distM = sumW > 1e-4 ? max(p.z - sumD / sumW, 0.0) * zM : 0.0;
  distM *= smoothstep(0.0, 0.3, sumW);
  float penM = clamp(0.06 + distM * 0.8, 0.06, 0.7);
  float rad = max(penM / texM, 1.0);
  float blocked = 0.0;
  for (int i = 0; i < 8; i++) {
    float r = sqrt((float(i) + 0.5) / 8.0) * rad;
    float a = float(i) * 2.3999632 + 0.5;
    blocked += shadowBilin((tc + vec2(cos(a), sin(a)) * r) / ${sh}.0, p.z);
  }
  // The cone is about half blocked at a rock's foot, so a linear average
  // read as a pale grey. Square the lit part: full light and full shadow
  // stay put, the contact penumbra deepens.
  float lit = 1.0 - blocked * 0.125;
  return mix(lit * lit, 1.0, fill);
}
// Four filtered taps, fixed ~1.5 texel spread. For the water surface, the
// boat and the reef heads, where a wide penumbra is not needed.
float shadowFactorFast(vec3 w) {
  if (uCausDay < 0.01) return 1.0;
  vec3 p; float fill;
  if (!shadowSetup(w, p, fill)) return 1.0;
  float rad = 1.5 / ${sh}.0;
  float blocked = 0.25 * (
      shadowBilin(p.xy + vec2(-0.8, -0.3) * rad, p.z)
    + shadowBilin(p.xy + vec2(0.3, -0.8) * rad, p.z)
    + shadowBilin(p.xy + vec2(0.8, 0.3) * rad, p.z)
    + shadowBilin(p.xy + vec2(-0.3, 0.8) * rad, p.z));
  return mix(1.0 - blocked, 1.0, fill);
}
`;
}

function sub(a, b) { return [a[0] - b[0], a[1] - b[1], a[2] - b[2]]; }
function dot(a, b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; }
function cross(a, b) { return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]; }
function norm(a) { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; }
function lookAt(eye, at, up) {
  const z = norm(sub(eye, at));
  const x = norm(cross(up, z));
  const y = cross(z, x);
  // Column-major: the rows of the rotation are x, y, z. Written as columns,
  // the rotation was transposed, so the map looked along the wrong axis and
  // the boat's shadow never fell under the boat.
  return new Float32Array([
    x[0], y[0], z[0], 0,
    x[1], y[1], z[1], 0,
    x[2], y[2], z[2], 0,
    -dot(x, eye), -dot(y, eye), -dot(z, eye), 1,
  ]);
}
function ortho(l, r, b, t, n, f) {
  return new Float32Array([
    2 / (r - l), 0, 0, 0,
    0, 2 / (t - b), 0, 0,
    0, 0, -2 / (f - n), 0,
    -(r + l) / (r - l), -(t + b) / (t - b), -(f + n) / (f - n), 1,
  ]);
}
function mul(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) for (let r = 0; r < 4; r += 1) {
    o[c * 4 + r] = a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3];
  }
  return o;
}

const CAUST_VS = `#version 300 es
layout(location=0) in vec2 ij;
uniform sampler2D physA;
uniform sampler2D physB;
uniform float uN;
uniform float uL;
uniform vec3 uSun;
uniform float uDepth;
uniform float uSpan;
uniform vec2 uShift;
uniform vec2 uWinC;
uniform float uWin;
uniform float uHasIsland;
uniform float uBedS;
uniform vec2 uRipDir;
uniform float uBedRip;
out vec3 vOld;
out vec3 vNew;
// The island bed: one source in island.js (ISLAND_GLSL). Clamped under the
// surface here, as the caustic projection wants.
${ISLAND_GLSL}
float islandBed(vec2 xz) {
  return clamp(islandBedD(xz, uDepth), -max(uDepth, 0.5), -0.05);
}
${MEGA_GLSL}
float bedRelief(vec2 xz, float D) {
  if (uBedS < 1.0) return 0.0;
  float S = uBedS, amp = min(0.22 * D, 5.0);
  float r = amp * 0.45 * (0.6 * xz.x - 0.8 * xz.y) / S;
  float a = 0.0105 * (xz.x * 0.83 + xz.y * 0.56);
  float b = 0.0172 * (xz.x * -0.41 + xz.y * 0.91);
  r += amp * 0.32 * sin(6.2831853 * a + 0.7 * sin(6.2831853 * 0.004 * xz.y));
  r += amp * 0.14 * sin(6.2831853 * b + 1.3);
  r += uBedRip * min(0.1, 0.02 * D) * bedMega(xz, uRipDir);
  return min(r, D - 0.3);
}
float bedAt(vec2 xz) {
  float y = -uDepth + bedRelief(xz, uDepth);
  if (uHasIsland > 0.5) y = max(y, islandBed(xz));
  return min(y, -0.12);
}
vec3 projectBed(vec3 origin, vec3 dir) {
  float bedY = -uDepth;
  vec3 hit = origin;
  for (int i = 0; i < 2; i++) {
    float t = (bedY - origin.y) / min(dir.y, -0.05);
    hit = origin + dir * max(t, 0.0);
    bedY = bedAt(hit.xz);
  }
  float t = (bedY - origin.y) / min(dir.y, -0.05);
  return origin + dir * max(t, 0.0);
}
void main() {
  float span = uWin * uSpan;
  vec2 p = (ij / float(${GRID - 1})) * span - 0.5 * span + uWinC + uShift;
  vec2 sea = mod(p + 0.5 * uL, uL) - 0.5 * uL;
  vec2 uv = fract((sea + 0.5 * uL) / uL);
  ivec2 cell = ivec2(uv * uN);
  vec4 a = texelFetch(physA, cell, 0);
  vec3 n = texelFetch(physB, cell, 0).xyz;
  if (n.y < 0.2) n = vec3(0.0, 1.0, 0.0);
  n = normalize(n);
  vec3 sun = normalize(uSun);
  vec3 flatRay = refract(-sun, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  vec3 ray = refract(-sun, n, 1.0 / 1.333);
  if (flatRay.y > -0.02) flatRay = vec3(0.0, -1.0, 0.0);
  if (ray.y > -0.02) ray = vec3(0.0, -1.0, 0.0);
  vec3 flatPos = vec3(p.x, 0.0, p.y);
  vec3 dispPos = vec3(p.x, a.x, p.y);
  vOld = projectBed(flatPos, flatRay);
  vNew = projectBed(dispPos, ray);
  vec2 tex = vNew.xz - vNew.y * flatRay.xz / flatRay.y;
  vec2 hitUv = (tex - (uWinC - 0.5 * uWin)) / max(uWin, 1.0);
  gl_Position = vec4(hitUv * 2.0 - 1.0, 0.0, 1.0);
}`;
export const CAUST_FS = `#version 300 es
precision highp float;
in vec3 vOld;
in vec3 vNew;
uniform float uL;
out vec4 o;
void main() {
  vec3 dX = dFdx(vNew), dY = dFdy(vNew);
  // A triangle that stretches across the window is a fold, not a filament.
  if (max(length(dX), length(dY)) > 6.0) discard;
  float oldArea = length(dFdx(vOld)) * length(dFdy(vOld));
  float newArea = max(length(dX) * length(dY), 1e-4);
  float f = min(oldArea / newArea, 8.0);
  // Only a real focus is written. An ordinary triangle stays 0, so it cannot
  // paint a dark block or a tone change at the edge of the window.
  o = vec4(smoothstep(2.0, 4.8, f), 0.0, 0.0, 1.0);
}`;

const SH_VS = `#version 300 es
layout(location=0) in vec3 pos;
uniform mat4 uMVP;
void main() { gl_Position = uMVP * vec4(pos, 1.0); }`;
export const SH_FS = `#version 300 es
precision highp float;
out vec4 o;
void main() {
  vec3 enc = fract(vec3(1.0, 255.0, 65025.0) * gl_FragCoord.z);
  enc -= enc.yzz * vec3(1.0 / 255.0, 1.0 / 255.0, 0.0);
  o = vec4(enc, 1.0);
}`;

const REEF_SHADOW_VS = `#version 300 es
layout(location=0) in vec3 pos;
layout(location=1) in vec4 inst0;
layout(location=2) in vec4 inst1;
layout(location=3) in vec4 inst2;
uniform mat4 uMVP;
uniform float depth;
void main() {
  float r = inst0.z;
  float h = 1.8 * inst0.w; // the same height and seat the reef draw uses (fitted to the visual column)
  float aspect = inst1.z;
  float c = cos(inst1.w), s = sin(inst1.w);
  vec2 l = vec2(pos.x * aspect * r, pos.z * r);
  l = vec2(c * l.x - s * l.y, s * l.x + c * l.y);
  float y = min(inst2.x + pos.y * h + 0.02, -0.04);
  gl_Position = uMVP * vec4(inst0.x + l.x, y, inst0.y + l.y, 1.0);
}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "light shader");
  return sh;
}
function link(gl, vs, fs) {
  const p = gl.createProgram();
  gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs));
  gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || "light link");
  return p;
}

export function createLightMaps(gl) {
  const caustProg = link(gl, CAUST_VS, CAUST_FS);
  const shProg = link(gl, SH_VS, SH_FS);
  const reefProg = link(gl, REEF_SHADOW_VS, SH_FS);
  const ij = new Float32Array(GRID * GRID * 2);
  const idx = [];
  for (let j = 0; j < GRID; j += 1) for (let i = 0; i < GRID; i += 1) {
    ij[(j * GRID + i) * 2] = i;
    ij[(j * GRID + i) * 2 + 1] = j;
  }
  for (let j = 0; j < GRID - 1; j += 1) for (let i = 0; i < GRID - 1; i += 1) {
    const a = j * GRID + i;
    idx.push(a, a + 1, a + GRID, a + 1, a + GRID + 1, a + GRID);
  }
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const buf = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, buf);
  gl.bufferData(gl.ARRAY_BUFFER, ij, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const ib = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
  gl.bindVertexArray(null);
  const indexCount = idx.length;

  function atlasTarget() {
    const { w, h } = LIGHT_ATLAS;
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const rb = gl.createRenderbuffer();
    gl.bindRenderbuffer(gl.RENDERBUFFER, rb);
    gl.renderbufferStorage(gl.RENDERBUFFER, gl.DEPTH_COMPONENT16, w, h);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb };
  }
  const atlas = atlasTarget();
  function plate() {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, CAUST, CAUST, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return { tex, fb };
  }
  const fresh = plate();
  const history = plate();
  const compProg = link(gl, `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`, `#version 300 es
precision highp float;
uniform sampler2D uNew;
uniform sampler2D uOld;
uniform float uNewW;
out vec4 o;
void main() {
  vec2 uv = gl_FragCoord.xy / vec2(${CAUST}.0);
  float n = texture(uNew, uv).r;
  float p = texture(uOld, uv).r;
  float g = mix(p, n, uNewW);
  o = vec4(g, 0.0, 0.0, 1.0);
}`);
  const compNew = gl.getUniformLocation(compProg, "uNew");
  const compOld = gl.getUniformLocation(compProg, "uOld");
  const compW = gl.getUniformLocation(compProg, "uNewW");
  const compVao = gl.createVertexArray();
  gl.bindFramebuffer(gl.FRAMEBUFFER, history.fb);
  gl.viewport(0, 0, CAUST, CAUST);
  gl.clearColor(0, 0, 0, 1);
  gl.clear(gl.COLOR_BUFFER_BIT);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  const loc = {
    ca: { a: gl.getUniformLocation(caustProg, "physA"), b: gl.getUniformLocation(caustProg, "physB"), n: gl.getUniformLocation(caustProg, "uN"), L: gl.getUniformLocation(caustProg, "uL"), sun: gl.getUniformLocation(caustProg, "uSun"), depth: gl.getUniformLocation(caustProg, "uDepth"), span: gl.getUniformLocation(caustProg, "uSpan"), shift: gl.getUniformLocation(caustProg, "uShift"), win: gl.getUniformLocation(caustProg, "uWin"), winC: gl.getUniformLocation(caustProg, "uWinC"), island: gl.getUniformLocation(caustProg, "uHasIsland"), iC: gl.getUniformLocation(caustProg, "uIslandC"), bedS: gl.getUniformLocation(caustProg, "uBedS"), rip: gl.getUniformLocation(caustProg, "uRipDir"), bedRip: gl.getUniformLocation(caustProg, "uBedRip") },
    sh: { mvp: gl.getUniformLocation(shProg, "uMVP") },
    reef: { mvp: gl.getUniformLocation(reefProg, "uMVP"), depth: gl.getUniformLocation(reefProg, "depth") },
  };
  const info = { causMs: 0, shMs: 0, causGpu: 0, costFrames: 0, deep: 1, day: 1, sun: [0, 1, 0], vp: new Float32Array(16), seaL: 250, origin: [0, 0], tile: TILE, rough: 0, mss: [0, 0] };
  const timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  let pendingQuery = null;

  function sunLit(sun) {
    // The clock sun, not the art-directed light. The art vector sits near
    // 25° even at 11:57 and was stretching every rock into a long smear.
    const tod = globalThis.__oceanTodMin;
    let dir = sun;
    if (Number.isFinite(tod)) dir = sunVector(tod); // sky.js, the one sun path (issue #27)
    const elev = dir ? dir[1] : 0;
    const on = elev > 0.02 ? 1 : 0;
    const day = on ? Math.min(1, Math.max(0, (elev - 0.02) / 0.28)) : 0;
    return { dir: dir || [0, 1, 0], day };
  }

  function lightVP(dir, L) {
    const s = norm(dir);
    const eye = [s[0] * L, Math.max(0.2, s[1]) * L, s[2] * L];
    const view = lookAt(eye, [0, -8, 0], Math.abs(s[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0]);
    const r = L * 0.72;
    const proj = ortho(-r, r, -r, r, 1, L * 4);
    return mul(proj, view);
  }

  function update(o) {
    const { physA, physB, physN, L, depth, boatView, buoyView, boat, buoy, clusters } = o;
    const lit = sunLit(o.sun);
    info.day = lit.day;
    info.bisect = o.bisect || 0;
    info.sun = lit.dir;
    info.seaL = L;
    info.t = o.t || 0;
    { const U = o.wind || 0, r = Math.min(1, Math.max(0, (U - 6) / 14)); info.rough = r * r * (3 - 2 * r); } // C3
    info.mss = [o.chopMss || 0, o.gridMss || 0];
    info.vp = lightVP(lit.dir, L);
    // The map is the shallow bank, not the whole FFT tile. Half a bank
    // radius past the shelf still covers the water that is clear enough
    // to show a net. Open sea uses a smaller window on the view centre.
    const foot = o.foot;
    const cx = foot ? foot.cx : 0;
    const cz = foot ? foot.cz : 0;
    const half = foot ? Math.min(L * 0.5, Math.max(40, foot.half)) : L * 0.5;
    info.origin = [cx - half, cz - half];
    info.tile = half * 2;
    info.cx = cx;
    info.cz = cz;
    const fbo0 = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const vpRaw = gl.getParameter(gl.VIEWPORT);
    const vx = vpRaw[0], vy = vpRaw[1], vw = vpRaw[2], vh = vpRaw[3];
    const scRaw = gl.getParameter(gl.SCISSOR_BOX);
    const sx = scRaw[0], sy = scRaw[1], sw = scRaw[2], sh = scRaw[3];
    const prog0 = gl.getParameter(gl.CURRENT_PROGRAM);
    const vao0 = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
    const blend = gl.isEnabled(gl.BLEND);
    const scissor = gl.isEnabled(gl.SCISSOR_TEST);
    if (timer && pendingQuery) {
      const disjoint = gl.getParameter(timer.GPU_DISJOINT_EXT);
      if (gl.getQueryParameter(pendingQuery, gl.QUERY_RESULT_AVAILABLE) && !disjoint) {
        info.causGpu = gl.getQueryParameter(pendingQuery, gl.QUERY_RESULT) / 1e6;
      }
      gl.deleteQuery(pendingQuery);
      pendingQuery = null;
    }
    const gpuQuery = timer ? gl.createQuery() : null;
    if (gpuQuery) gl.beginQuery(timer.TIME_ELAPSED_EXT, gpuQuery);
    // The cost-measure flush is a synchronous readback: only with ?gldebug=1 or globalThis.__glDebug = true.
    const measuring = info.costFrames < 2 && (globalThis.__glDebug === true || (typeof location !== "undefined" && /[?&]gldebug=1/.test(location.search)));
    if (measuring) {
      const flush = new Uint8Array(4);
      const rf = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); // v33: the main target may be multisampled (reversed-Z)
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, flush);
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, rf);
    }
    const t0 = performance.now();
    // Procedural caustic: the pattern is computed in the floor shader.
    // This pass does not draw a caustic grid and does not take a sampler.
    info.causMs = 0;
    info.causGpu = 0;
    info.costFrames = Math.min(2, info.costFrames + 1);
    if (gpuQuery) { gl.endQuery(timer.TIME_ELAPSED_EXT); gl.deleteQuery(gpuQuery); }
    const t1 = performance.now();
    gl.bindFramebuffer(gl.FRAMEBUFFER, atlas.fb);
    standardDepth(gl); // v33: the shadow map keeps standard depth (it encodes gl_FragCoord.z); the main view is reversed-Z
    gl.viewport(0, CAUST, SHADOW, SHADOW);
    gl.enable(gl.SCISSOR_TEST);
    gl.scissor(0, CAUST, SHADOW, SHADOW);
    gl.disable(gl.BLEND);
    gl.colorMask(true, true, true, true);
    gl.depthMask(true);
    gl.enable(gl.DEPTH_TEST);
    gl.clearColor(1, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
    if (lit.day > 0.01 && !(info.bisect > 2.5)) {
      gl.useProgram(shProg);
      if (boatView && boat && boat.matrix) boatView.castShadow(shProg, loc.sh.mvp, mul(info.vp, boat.matrix()));
      if (buoyView && buoy && buoy.matrix) buoyView.castShadow(shProg, loc.sh.mvp, mul(info.vp, buoy.matrix()));
      if (clusters && clusters.count > 0 && clusters.parts) {
        gl.useProgram(reefProg);
        gl.uniformMatrix4fv(loc.reef.mvp, false, info.vp);
        gl.uniform1f(loc.reef.depth, depth);
        for (const part of Object.values(clusters.parts)) {
          if (!part.count) continue;
          gl.bindVertexArray(part.vao);
          gl.drawElementsInstanced(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0, part.count);
        }
        gl.bindVertexArray(null);
      }
    }
    const t2 = performance.now();
    if (!(info.causGpu > 0)) info.causMs = t1 - t0;
    info.shMs = t2 - t1;
    info.deep = 1;
    reversedDepth(gl);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo0);
    gl.viewport(vx, vy, vw, vh);
    gl.scissor(sx, sy, sw, sh);
    gl.bindVertexArray(vao0);
    gl.useProgram(prog0);
    if (blend) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    if (scissor) gl.enable(gl.SCISSOR_TEST); else gl.disable(gl.SCISSOR_TEST);
    gl.activeTexture(gl.TEXTURE0);
    globalThis.__lightCost = { causMs: info.causMs, shMs: info.shMs, causGpu: info.causGpu, deep: info.deep, day: info.day, grid: 0, span: 0, caust: 0, tris: 0, tile: 0, mode: "procedural" };
    return info;
  }

  function bindSea(program) {
    const u = (n) => gl.getUniformLocation(program, n);
    gl.activeTexture(gl.TEXTURE20);
    gl.bindTexture(gl.TEXTURE_2D, atlas.tex);
    gl.uniform1i(u("uLight"), 20);
    gl.uniformMatrix4fv(u("uShVP"), false, info.vp);
    gl.uniform1f(u("uCausDay"), info.bisect > 0.5 && info.bisect < 1.5 ? 0.0 : info.day);
    gl.uniform1f(u("uCausT"), info.t || 0);
    gl.uniform1f(u("uCausRough"), CAUS_KNOBS.rough >= 0 ? CAUS_KNOBS.rough : info.rough || 0);
    gl.uniform4f(u("uCausK"), CAUS_KNOBS.gap, CAUS_KNOBS.soft, CAUS_KNOBS.warm, CAUS_KNOBS.ripple);
    gl.uniform2f(u("uCausMss"), info.mss[0], info.mss[1]);
    gl.uniform1f(u("uBisect"), info.bisect || 0);
    gl.uniform1f(u("uCausDeep"), info.deep);
    gl.uniform1f(u("uSeaL"), info.seaL);
    gl.uniform2f(u("uCaustO"), info.origin[0], info.origin[1]);
    gl.uniform1f(u("uCaustTile"), info.tile);
    gl.activeTexture(gl.TEXTURE0);
  }

  return { update, bindSea, info, tex: atlas.tex, caust: atlas.tex, shadow: atlas.tex };
}
