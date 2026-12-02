// v32-realism3 (#37): god rays as real single scattering in the water volume.
//
// Before this the rays were painted: a 16-sample march of a baked, metres-coarse shaft field scaled the
// wall's body colour, value-noise streaks were drawn on the wall face (static up close: "paint strokes"),
// a veil hid the upper 3/4 of the wall (two brightness levels down the side), and a second 6-sample
// volume term seen through the top (shaftVol.js) read the same coarse field at a coarse mip and, boosted
// 2.5x, drew blocky white / dark blotches over the whole open sea inside ~200 m of the eye.
//
// Now one low-resolution pass (this file) marches every camera ray that enters the water, through the
// top surface or through a cut wall, from its entry point to where it leaves the water (the floor or the
// far side of the block). At each sample point p it adds the sunlight scattered toward the eye:
//
//   b * p_HG(cos theta) * (focus(p) - 1)+ * exp(-Kd * sun path to p) * exp(-c * path back to the entry) dt
//
// focus(p) is the live surface's own focusing at p: p is taken back up the refracted true sun
// (causSunDir, the clock sun) to the point of the surface its light came through, nudged by the live
// slope there (so a beam sways with the long waves), and the live Hessian there (the FFT slopes, plus the
// chop patch near the surface) gives the cross-section of the ray bundle at p's distance below the surface,
// det(I + a H), a = (1 - 1/n) x that distance: the same Evan Wallace area ratio the floor caustic uses,
// but at the sample's own depth instead of the bed's. So a beam is a sheet under a crest line that
// narrows to its focal depth and broadens below it, in three dimensions: sheets nearer the eye slide
// across farther ones as the camera moves, and they all move with the waves. No noise texture, nothing
// baked, nothing in wall coordinates. Only the bright side is added (focus > 1): no negative scattering.
// The phase is Henyey-Greenstein (g 0.8): strongest looking toward the sun, faint looking down with the
// sun behind. The samples are spread by the view path's extinction and jittered per pixel (interleaved
// gradient noise); each sample's Hessian is read at the mip of the stretch of surface it stands for, so
// far sheets blur instead of sparkling; two small blur passes (validity- and face-aware) then take the
// jitter out and fill a 2-texel skirt outside the water's outline for the bilinear tap.
//
// v32-godrays (#64): by default the scattering term is no longer this FFT-only area ratio. Michael: the shafts did
// not land on the floor's caustics, and read as 6-8 fat columns. They used a different field (the FFT x 4 and the
// chop band, never the wave-2 ripple tile the floor's net is drawn from), so their folds were the long waves' few,
// metres-wide ones. Now each sample takes the floor caustic's own function (light.js causWave2's field: the FFT and
// chop Hessians at the true focal factor, the wave-2 tile through c2Jacobian, the same refraction through the live
// FFT normal, this frame's tile and the clock sun) at its own depth: the light a bed there would get. Its lines are
// sheets along the refracted sun (the tile's rungs keep their place from one depth to the next), fine just under the
// surface and coarser and softer with depth, and on the bed they are the floor's lines. Only the line's thin core is
// used (the floor adds a wide halo), the blur is 3 taps, and the footprint takes part of a sample's stretch of view ray
// so the finest rungs fade rather than sparkle. ?raysfield=fft is the 34.28 march above; ?raysdbg=2 shows the shafts'
// light on the bed for an overlay on ?causdbg=1.
//
// The result (sqrt-encoded scalar in R, the face it entered by in B, the extinction 1 - exp(-c L) of the
// path it assumed in A) is written into the unused right half of the light atlas' caustic block
// (light.js LIGHT_ATLAS: 2048 x 1024, of which lightCau reads the left 1024), so the sea program reads it
// through the uLight sampler it already has: no new sampler (fft + island stays at 15).
// The sea's wall and surface shaders add it in linear light before their exposure, scaled by the true
// path of their own pixel (raysTap: a shallower bed, the island's slope or a reef head cut the march
// short), times the sun colour, 1 - Fresnel, the surface's sun shadow and its foam mask.
//
// #78 (34.35): the shafts read as solid. From the air they showed through the surface as white streaks hanging in
// the water (a photon in a shaft must scatter almost straight back to reach an eye in the air: the weakest part of
// the phase, and the surface hides most of it), so from the air they are not added at all (?raysair=, default 0);
// the cut walls keep theirs. Under the water: g 0.87, the gains 2.5 / 3.5 -> 0.7 / 1.0, the line's halo in
// (rayscore 0.5) and softer (rayssoft 2, widening with depth, and the 5-tap blur past ~4-20 m), the contrast
// fading with depth (exp(-0.08 z)), a low 3D dust density in the beam, and in the sea shader the excess is a soft-
// clamped relative lift of the water behind it (uwShaftGlsl below), never an overlay brighter than that.
// Switches: ?rays=old is the 5e7e54f look whole (painted wall rays, streaks, veil, shaftVol), ?rays=0
// no rays. ?shaftvol=0 keeps its meaning: no rays seen down through the top surface (the walls keep
// theirs). Knobs: ?raysk= gain (1), ?raysg= HG g (0.87), ?raysteps= samples (16), ?raysres= buffer scale
// of the canvas (0.5, at most 640 texels wide), ?rayswall= (1.0) / ?raystop= (4, under the water: uwShaft's drive) / ?raysair= (0, from the air) the faces' gains,
// ?raysfocus= focal-length scale, ?rayssoft= softness, ?rayschop= the chop band's share, ?raysfft= the
// FFT Hessian gain (4), ?raysthr= how far over the flat-sea level a beam starts (0.3), ?rayskeep= how
// much of a beam carries on below its focus (0.75), ?raysc= view extinction per Kd (3),
// ?raystint=r,g,b, ?raysdbg=1 shows the buffer.
import { LIGHT_ATLAS, CAUS_W2, CAUS_KNOBS, CAUS_CHOP, c2MapGlsl } from "./light.js";
import { ISLAND_GLSL, setIslandUniforms } from "../physics/island.js";
import { RIPPLE_GLSL, rippleUniforms } from "../physics/ripples.js";

const Q = () => (typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams());
const num = (name, def, lo, hi) => { const q = Q().get(name); const v = Number(q); return q !== null && q !== "" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
const mode = Q().get("rays");
export const RAYS_OLD = mode === "old";
export const RAYS_ON = !RAYS_OLD && mode !== "0" && mode !== "off";
export const RAYS_TOP_ON = RAYS_ON && Q().get("shaftvol") !== "0";
// v32-godrays (#64): the shafts are the floor caustic's own bundles (the wave-2 field, c2Jacobian). ?raysfield=fft is
// the 34.28 march (the FFT and chop Hessians only, its own gains), kept for the A/B; so is any non-wave-2 caustic.
export const RAYS_C2 = RAYS_ON && CAUS_W2 && !CAUS_KNOBS.old && Q().get("raysfield") !== "fft";
export const RAYS_KNOBS = Object.freeze({
  k: num("raysk", 1.0, 0, 50),
  g: num("raysg", 0.87, 0, 0.95),   // #78: 0.8 -> 0.87, seawater's forward peak (Petzold, mean cosine 0.85-0.94)
  steps: Math.round(num("raysteps", 16, 4, 48)),
  res: num("raysres", 0.5, 0.1, 1),
  wall: num("rayswall", 1.0, 0, 20),  // #78: 3.5 -> 1.0
  top: num("raystop", 5.0, 0, 50),    // #78: the eye under the water (uwRays, the hull): now the drive of a relative lift (uwShaft), not an overlay; see REPORT
  air: num("raysair", 0, 0, 20),      // #78: the shafts seen down through the surface from the air: none (was raystop 2.5)
  focus: num("raysfocus", 1.0, 0.1, 10),
  soft: num("rayssoft", 2.0, 0.2, 5),  // #78: 1.0 -> 2.0
  softD: num("rayssoftd", 0.04, 0, 1),  // #78: and widening with depth, x (1 + softD x depth m)
  chop: num("rayschop", 1.0, 0, 5),
  c: num("raysc", 3.0, 0.5, 10),
  thr: num("raysthr", 0.3, 0, 2),
  keep: num("rayskeep", 0.75, 0, 1),
  murk: num("raysmurk", 1.2, 0, 10),     // v32-realism3: coherent-beam loss per unit of extra (Kd - Kd40) sun path
  murkW: num("raysmurkw", 3.0, 0, 20),   // and the widening of what is left
  fft: num("raysfft", 4.0, 0, 20),
  core: num("rayscore", 0.5, 0, 1),     // v32-godrays (#64): wave-2 shafts, core share of the line shape (#78: 1.0 -> 0.5)
  c2k: num("raysc2k", 3.0, 0, 50),      // and their gain against the 34.28 FFT shafts' scale
  fps: num("raysfps", 0.2, 0, 1),      // and the share of a sample's stretch of view ray in their footprint
  dfade: num("raysdfade", 0.04, 0, 1),  // #78: the shafts' contrast fades with depth, exp(-dfade z) (multiple scatter fills them in)
  dust: num("raysdust", 0.15, 0, 0.5),  // #78: low-contrast 3D particle density in the beam (procedural, no sampler)
  cSide: num("rayscside", 0.8, 0, 50),  // #78: under water, the most a shaft lifts the water behind it (linear, relative), side-on
  cSun: num("rayscsun", 6.0, 0, 50),   // pass 2 (was 1.0): where the beams fan out round the refracted sun
  cDisc: num("rayscdisc", 2.0, 0, 50), // pass 2: inside Snell's window (the sky and the water's own forward glow)
  tint: (() => { const v = (Q().get("raystint") || "").split(",").map(Number); return v.length === 3 && v.every(Number.isFinite) ? v : [0.08, 0.78, 1.0]; })(),
  dbg: Q().get("raysdbg") === "1" || Q().get("raysdbg") === "2",
  // #64: ?raysdbg=2 shows the buffer with only the march's samples in the last 0.25 m over the bed (the flat sea's
  // depth), unthresholded: the shafts' own light where they land, to lay over ?causdbg=1 (the floor's) from one camera.
  bed: Q().get("raysdbg") === "2",
});
// Where the buffer sits in the light atlas: right of the 1024 texels lightCau reads, with a gap.
const X0 = LIGHT_ATLAS.cau + 8;
const MAX_W = Math.min(640, LIGHT_ATLAS.w - X0 - 8);
const MAX_H = LIGHT_ATLAS.cau - 16;
// Encoded range of the stored glow (reflectance units): R = sqrt(glow / RAYS_MAX).
// Pass 2: 0.5 -> 2.0. With g 0.87 the forward glow is ~2.5x g 0.8's, and toward the sun the beams clipped flat at the
// top of the 8-bit code (the beam and the gap both read 1): no beams under the window. sqrt keeps the faint end fine.
const RAYS_MAX = 2.0;

// The sea program's side: one tap of the buffer through uLight. lenTrue: the pixel's own path through
// the water (m), wall: 1 on a cut wall, 0 through the top surface (a texel of the other face is skipped).
// The defines and the forward declaration, for the shader text that comes before uLight is declared.
export function godRaysDeclGlsl() {
  return `// v32-realism3 (#37): RAYS_NEW 1 = the in-volume rays (godRays.js), 0 = ?rays=old, the painted 5e7e54f look.
#define RAYS_NEW ${RAYS_OLD ? 0 : 1}
#define RAYS_TOP ${RAYS_TOP_ON ? 1 : 0}
#define RAYS_DBG ${RAYS_KNOBS.dbg ? "true" : "false"}
#define RAYS_WALL_K ${RAYS_KNOBS.wall.toFixed(4)}
#define RAYS_TOP_K ${RAYS_KNOBS.top.toFixed(4)}
#define RAYS_AIR_K ${RAYS_KNOBS.air.toFixed(4)}
#define RAYS_CMAX_SIDE ${RAYS_KNOBS.cSide.toFixed(4)}
#define RAYS_CMAX_SUN ${RAYS_KNOBS.cSun.toFixed(4)}
#define RAYS_CMAX_DISC ${RAYS_KNOBS.cDisc.toFixed(4)}
// The beam's colour: sunlit water, blue-green-white (never warmer than the water it lights).
#define RAYS_TINT vec3(${RAYS_KNOBS.tint.map((v) => v.toFixed(3)).join(", ")})
float raysTap(float lenTrue, float wall);
float raysTapAt(vec2 fc, float lenTrue, float wall);
`;
}
export function godRaysGlsl() {
  if (!RAYS_ON) return "float raysTap(float lenTrue, float wall) { return 0.0; }\nfloat raysTapAt(vec2 fc, float lenTrue, float wall) { return 0.0; }\n";
  return `uniform vec4 uRays;     // xy: atlas texels per screen pixel, z: view extinction (1/m), w: 1 when the buffer is drawn
uniform vec4 uRaysBox;  // x0, y0, x1, y1: the buffer's texel-centre bounds in the atlas
// fc: the screen pixel to read at (raysTap: this one; #76 underwater, also a ring of neighbours toward the sun).
float raysTapAt(vec2 fc, float lenTrue, float wall) {
  if (uRays.w < 0.5) return 0.0;
  vec2 st = clamp(uRaysBox.xy + fc * uRays.xy - 0.5, uRaysBox.xy, uRaysBox.zw);
  ivec2 i0 = ivec2(floor(st)); vec2 f = st - vec2(i0);
  ivec2 i1 = min(i0 + 1, ivec2(uRaysBox.zw));
  vec4 a = texelFetch(uLight, i0, 0), b = texelFetch(uLight, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(uLight, ivec2(i0.x, i1.y), 0), d = texelFetch(uLight, i1, 0);
  // Bilinear by hand, among the texels that entered by this pixel's face (and are water at all).
  vec4 w = vec4((1.0 - f.x) * (1.0 - f.y), f.x * (1.0 - f.y), (1.0 - f.x) * f.y, f.x * f.y)
         * step(0.002, vec4(a.a, b.a, c.a, d.a))
         * (1.0 - smoothstep(0.25, 0.75, abs(vec4(a.b, b.b, c.b, d.b) - wall)));
  float ws = w.x + w.y + w.z + w.w;
  if (ws < 1e-4) return 0.0;
  float e = dot(w, vec4(a.r, b.r, c.r, d.r)) / ws;
  float eA = max(dot(w, vec4(a.a, b.a, c.a, d.a)) / ws, 0.02);
  float eTrue = 1.0 - exp(-uRays.z * max(lenTrue, 0.0));
  return ${RAYS_MAX.toFixed(3)} * e * e * min(eTrue / eA, 1.0);
}
float raysTap(float lenTrue, float wall) { return raysTapAt(gl_FragCoord.xy, lenTrue, wall); }
`;
}

// #78: an underwater eye's shafts, as a lift of what it sees (needs UW_GLSL's uwSunDown and the decl above).
export function uwShaftGlsl() {
  return `// #78: not an overlay. base is what the eye sees (the water and whatever lies behind it); the shaft's in-scatter, in
// the same units, is a lift of the water's glow, e = shaft / Y(water's path radiance), soft-clamped to at most RAYS_CMAX_SIDE side-on and
// RAYS_CMAX_SUN looking into the refracted sun (cm e / (cm + e): linear when faint, no flat bright core when strong),
// in the shaft's blue-green tint. So a beam is the water a little brighter, never a solid column on top of it.
// Pass 2: Y is the WATER's own path radiance along dir (uwInf, what the neighbouring water glows with), not the pixel
// behind: over the dark TIR mirror under the window a beam is still in-scatter in the water, and taking it relative to
// the dark mirror sent every pixel there into the clamp (one flat glow, no beams: pass 1's sunward).
vec3 uwShaft(vec3 base, float tap, vec3 dir) {
  const vec3 LY = vec3(0.2126, 0.7152, 0.0722);
  float Y = max(dot(uwInf(dir, uUWEye.y + dir.y * 4.0), LY), 1e-5);
  float e = RAYS_TOP_K * 0.54 * tap * dot(RAYS_TINT, LY) / Y;
  // Pass 2: side-on RAYS_CMAX_SIDE, rising to RAYS_CMAX_SUN toward the refracted sun (where the beams fan out under the
  // window); inside Snell's window itself (the view ray steeper than ~the critical angle, dir.y over ~0.66) RAYS_CMAX_DISC:
  // there the sky and the water's own forward glow (uwInf's phase) are the light, and lifting them again by the sun cap
  // blew the window round the sun out. The step sits on the window's own edge (its bright ring).
  float cm = mix(RAYS_CMAX_SIDE, RAYS_CMAX_SUN, smoothstep(0.5, 0.8, dot(dir, uwSunDown())));
  cm = mix(cm, RAYS_CMAX_DISC, smoothstep(0.60, 0.70, dir.y));
  return base + RAYS_TINT / dot(RAYS_TINT, LY) * (cm * e / (cm + e + 1e-6)) * Y;
}
`;
}

const VS = `#version 300 es
void main() {
  vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
  gl_Position = vec4(p, 0.0, 1.0);
}`;

function scatterFs() {
  const K = RAYS_KNOBS;
  return `#version 300 es
precision highp float;
uniform highp sampler2D fftR0;
uniform highp sampler2D fftR1;
uniform highp sampler2D fftR2;
uniform highp sampler2D chopTex;
uniform mat4 uInvVP;
uniform vec3 uEye;
uniform vec2 uRes;       // buffer size (texels)
uniform float uL;        // sea tile = block side (m)
uniform float uN;        // FFT texels
uniform float uDepth;    // real sea depth (m)
uniform float uCutK;     // drawn / real height of the cut wall
uniform vec3 uSun;       // toward the sun (the clock sun)
uniform float uDay;
uniform vec4 uWater;     // Kd.g, bb.g, view extinction kv, pixel angle (rad per buffer texel)
uniform vec4 uChop;      // size (m), scale, n, on
uniform float uGainC;    // the chop band's Hessian gain
uniform highp sampler2D uLight;   // v32-godrays (#64): the light atlas, for the floor caustic's wave-2 tile
uniform vec4 uCaus;      // #64: murk (0..1), the C3 roughness (0..1), the caustic's softness knob, 0
uniform vec2 uUnder;     // #76: x 1 when the eye is in the water (the free camera), y the local surface height there
out vec4 o;
#define RAYS_C2 ${RAYS_C2 ? 1 : 0}
#define N_STEPS ${K.steps}
#define HG_G ${K.g.toFixed(4)}
#define RAYS_K ${(4.5 * K.k).toFixed(4)}
#define RAYS_THR ${K.thr.toFixed(4)}
#define RAYS_KEEP ${K.keep.toFixed(4)}
#define RAYS_MURK ${K.murk.toFixed(4)}
#define RAYS_MURK_W ${K.murkW.toFixed(4)}
#define FOCUS_K ${K.focus.toFixed(4)}
#define SOFT_K ${K.soft.toFixed(4)}
#define CHOP_K ${K.chop.toFixed(4)}
// #64: the wave-2 shafts' share of the floor line's thin core (1) against its halo (0), and their gain.
#define RAYS_CORE ${K.core.toFixed(4)}
#define RAYS_C2_K ${K.c2k.toFixed(4)}
#define RAYS_FPS ${K.fps.toFixed(4)}
#define RAYS_DFADE ${K.dfade.toFixed(4)}
#define RAYS_DUST ${K.dust.toFixed(4)}
#define RAYS_SOFTD ${K.softD.toFixed(4)}
#define RAYS_BED ${K.bed ? 1 : 0}
// Particle scattering from backscatter (Petzold: ~1.8% of b goes backward).
#define BBF 0.018
// The FFT's Hessian is raised as the floor caustic raises it (light.js CAUS_FFT_GAIN 4: a 256-texel tile
// carries the long waves' curvature only), a little less, so the beams fold at 4-12 m.
#define FFT_GAIN ${K.fft.toFixed(4)}
// The live surface height over xz (the FFT tile's own copy, as the slopes below).
float seaH(vec2 xz, float lod) { return textureLod(fftR0, (xz + 0.5 * uL) / uL + 0.5 / uN, lod).y; }
vec2 fftSlope(vec2 xz, float lod) {
  vec2 uv = (xz + 0.5 * uL) / uL + 0.5 / uN;
  return vec2(textureLod(fftR1, uv, lod).z, textureLod(fftR2, uv, lod).x);
}
// Hessian (hxx, hzz, hxz) of the FFT surface over a footprint fp (m): central differences one texel of
// the footprint's mip wide.
vec3 fftHess(vec2 xz, float fp) {
  float texel = uL / uN;
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.0, 6.0);
  float e = texel * exp2(lod);
  vec2 uv = (xz + 0.5 * uL) / uL + 0.5 / uN;
  vec2 du = vec2(e / uL, 0.0);
  float hxx = textureLod(fftR1, uv + du, lod).z - textureLod(fftR1, uv - du, lod).z;
  float hxz = textureLod(fftR2, uv + du, lod).x - textureLod(fftR2, uv - du, lod).x;
  float hzz = textureLod(fftR2, uv + du.yx, lod).x - textureLod(fftR2, uv - du.yx, lod).x;
  return vec3(hxx, hzz, hxz) / (2.0 * e);
}
float hash21(vec2 p) { p = fract(p * vec2(0.1031, 0.1030)); p += dot(p, p.yx + 33.33); return fract((p.x + p.y) * p.x); }
float vnoise(vec2 p) {
  vec2 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash21(i), hash21(i + vec2(1.0, 0.0)), f.x), mix(hash21(i + vec2(0.0, 1.0)), hash21(i + 1.0), f.x), f.y);
}
// #78: 3D value noise for the dust in the beams (a fixed field in the water: it does not blink with a clock).
float hash31(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yzx + 33.33); return fract((p.x + p.y) * p.z); }
float vnoise3(vec3 p) {
  vec3 i = floor(p), f = p - i; f = f * f * (3.0 - 2.0 * f);
  float a = mix(mix(hash31(i), hash31(i + vec3(1.0, 0.0, 0.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 0.0)), hash31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y);
  float b = mix(mix(hash31(i + vec3(0.0, 0.0, 1.0)), hash31(i + vec3(1.0, 0.0, 1.0)), f.x), mix(hash31(i + vec3(0.0, 1.0, 1.0)), hash31(i + 1.0), f.x), f.y);
  return mix(a, b, f.z);
}
vec2 chopSlope(vec2 q, float lod, float psi) {
  vec4 c = (textureLod(chopTex, q / uChop.x, lod) * 255.0 - 128.0) * (uChop.y / 127.0);
  float cs = cos(psi), sn = sin(psi);
  return vec2(c.x * cs + c.y * sn, c.z * cs + c.w * sn);
}
// The chop patch's Hessian (the short waves, 0.25-2.4 m), forward differences, every wave's phase turned by
// one slowly wandering angle so the patch does not repeat.
vec3 chopHess(vec2 p, float fp) {
  float texel = uChop.x / max(uChop.z, 1.0);
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.0, 7.0);
  float e = texel * exp2(lod);
  float psi = 6.2832 * (vnoise(p / 41.0 + 11.0) + 0.6 * vnoise(p / 17.0 + 23.0));
  vec2 s0 = chopSlope(p, lod, psi);
  vec2 sx = chopSlope(p + vec2(e, 0.0), lod, psi);
  vec2 sz = chopSlope(p + vec2(0.0, e), lod, psi);
  return vec3(sx.x - s0.x, sz.y - s0.y, 0.5 * ((sx.y - s0.y) + (sz.x - s0.x))) / e;
}
float hg(float c) {
  float g = HG_G, g2 = g * g;
  return 0.0795775 * (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5);
}
#if RAYS_C2
// v32-godrays (#64): what the floor caustic (light.js causWave2) reads, word for word, so a shaft is the bundle of
// rays that makes a line on the sand: the sea's valueNoise, the FFT Hessian and the chop Hessian as the floor reads
// them, the wave-2 tile and the ripples' Jacobian (c2MapGlsl, the same text the floor includes).
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float valueNoise(vec2 p) {
  p = mat2(0.8, 0.6, -0.6, 0.8) * p;
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec3 causFftHess(vec2 xz, float fp) {
  float texel = uL / uN;
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.5, 5.0);
  float e = texel * exp2(lod);
  vec2 uv = (xz + 0.5 * uL) / uL + 0.5 / uN;
  vec2 du = vec2(e / uL, 0.0);
  float hxx = textureLod(fftR1, uv + du, lod).z - textureLod(fftR1, uv - du, lod).z;
  float hxz = textureLod(fftR2, uv + du, lod).x - textureLod(fftR2, uv - du, lod).x;
  float hzz = textureLod(fftR2, uv + du.yx, lod).x - textureLod(fftR2, uv - du.yx, lod).x;
  return vec3(hxx, hzz, hxz) / (2.0 * e);
}
vec3 causChopHess(vec2 p, float fp) {
  float texel = uChop.x / max(uChop.z, 1.0);
  float lod = clamp(log2(max(fp / texel, 1.0)), 0.0, 7.0);
  float e = texel * exp2(lod);
  float psi = 6.2832 * (valueNoise(p / 41.0 + 11.0) + 0.6 * valueNoise(p / 17.0 + 23.0));
  vec2 s0 = chopSlope(p, lod, psi);
  vec2 sx = chopSlope(p + vec2(e, 0.0), lod, psi);
  vec2 sz = chopSlope(p + vec2(0.0, e), lod, psi);
  return vec3(sx.x - s0.x, sz.y - s0.y, 0.5 * ((sx.y - s0.y) + (sz.x - s0.x))) / e;
}
// The island's bed (island.js, the floor caustic's islandBed), for the depth of the bed a shaft lands on.
uniform float uHasIsl;
${RAYS_C2 ? ISLAND_GLSL : ""}
float rayBed(vec2 xz) { return -clamp(islandBedD(xz, uDepth), -max(uDepth, 0.5), -0.05); }
// #73: the touch ripples (ripples.js), as the floor caustic reads them.
${RAYS_C2 ? RIPPLE_GLSL : ""}
#define CAUS_CHOP ${CAUS_CHOP ? 1 : 0}
#define CAUS_SMEAR ${CAUS_KNOBS.smear.toFixed(3)}
${RAYS_C2 ? c2MapGlsl() : ""}
#endif
void main() {
  o = vec4(0.0);
  if (uDay < 0.01) return;
  vec3 Ls = normalize(uSun);
  vec3 Rf = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) return;
  vec2 lean = Rf.xz / Rf.y;            // the surface point over p is p.xz + depth * lean
  float slant = 1.0 / -Rf.y;           // sun path per metre of depth
  // The camera ray of this texel.
  vec2 ndc = gl_FragCoord.xy / uRes * 2.0 - 1.0;
  vec4 pw = uInvVP * vec4(ndc, 0.5, 1.0);
  vec3 rd = normalize(pw.xyz / pw.w - uEye);
  // Into the block: |x|, |z| <= L / 2, y from the bed up to the flat sea level.
  float h = 0.5 * uL;
  vec2 inv = 1.0 / vec2(abs(rd.x) > 1e-6 ? rd.x : 1e-6, abs(rd.z) > 1e-6 ? rd.z : 1e-6);
  vec2 ta = (-h - uEye.xz) * inv, tb = (h - uEye.xz) * inv;
  vec2 t0 = min(ta, tb), t1 = max(ta, tb);
  float tN = max(max(t0.x, t0.y), 0.0), tF = min(t1.x, t1.y);
  if (tF <= tN) return;
  vec3 pN = uEye + rd * tN;
  vec3 p0, nIn; float cutK, wall;
  // #76 an eye under the water (inside the block, its ray starting in the water: the waterline test of
  // underwater.js): the view ray is already in the water at the eye. No refraction, face 0 (as the top's).
  float dzU = uUnder.y - uEye.y;   // the same split as underwater.js uwSplit (lens 0.1 m, horizon 20 m)
  bool fromEye = uUnder.x > 0.5 && tN <= 0.0 && rd.y < dzU / max(20.0 * (1.0 - abs(dzU) / 0.1), 1e-4);
  if (fromEye) {
    p0 = uEye; nIn = vec3(0.0, 1.0, 0.0); cutK = 1.0; wall = 0.0;
  } else if (tN > 0.0 && pN.y <= seaH(pN.xz, 0.0) + 0.15) {
    // Through a cut wall (drawn at uCutK of the real column), under the live waterline on it.
    cutK = uCutK; wall = 1.0;
    if (pN.y < -cutK * uDepth) return;
    p0 = pN;
    nIn = t0.x > t0.y ? vec3(-sign(rd.x), 0.0, 0.0) : vec3(0.0, 0.0, -sign(rd.z));
  } else {
    // Through the top surface: the flat sea level, then one step onto the live height there.
    if (rd.y > -1e-4) return;
    float tT = -uEye.y / rd.y;
    if (tT < tF) tT = clamp((seaH((uEye + rd * tT).xz, 1.0) - uEye.y) / rd.y, tN, tF);
    if (tT >= tF || tT < tN) return;
    cutK = 1.0; wall = 0.0;
    p0 = uEye + rd * tT;
    nIn = vec3(0.0, 1.0, 0.0);
  }
  vec3 dw = fromEye ? rd : refract(rd, nIn, 1.0 / 1.333);
  // Out of the water: the bed, or the far side of the block.
  vec2 invW = 1.0 / vec2(abs(dw.x) > 1e-6 ? dw.x : 1e-6, abs(dw.z) > 1e-6 ? dw.z : 1e-6);
  vec2 e1 = max((-h - p0.xz) * invW, (h - p0.xz) * invW);
  float len = min(e1.x, e1.y);
  if (fromEye) {
    // the drawn floor (the slice's drawn share of the column) below, the live surface above
    if (dw.y < -1e-4) len = min(len, max(p0.y + uCutK * uDepth, 0.0) / -dw.y);
    if (dw.y > 1e-4) { float tS = max(uUnder.y - p0.y, 0.0) / dw.y; tS = max(seaH((p0 + dw * tS).xz, 1.0) - p0.y, 0.0) / dw.y; len = min(len, tS); }
  } else
  if (dw.y < -1e-4) len = min(len, max(p0.y + cutK * uDepth, 0.0) / -dw.y);
  len = max(len, 0.0);
  float Kd = uWater.x, kv = uWater.z;
  float eT = 1.0 - exp(-kv * min(len, 2e3));
  float eyeD = length(p0 - uEye);
  // How fast the surface point moves per metre of view ray: the stretch of surface a sample stands for.
  float rate = length(dw.xz + (-dw.y / cutK) * lean);
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float acc = 0.0;
  for (int i = 0; i < N_STEPS; i++) {
    float u = (float(i) + jit) / float(N_STEPS);
    float q = 1.0 - u * eT;
    float t = -log(q) / kv;
#if RAYS_BED
    t = max(len - 0.02 - 0.2 * u, 0.0);   // ?raysdbg=2: every sample in the last 0.2 m of the view ray, on the bed
#endif
    vec3 p = p0 + dw * t;
    float d = max(seaH(p.xz, 2.0) - p.y, 0.0) / cutK;   // real depth under the live surface
    if (d < 0.02) continue;
    float s = d * slant;                             // the sun's path to p
    float dt = eT / (kv * q * float(N_STEPS));       // the stretch of view ray this sample stands for
    float fp = max(uWater.w * (eyeD + t), 0.3 * rate * dt);
    // Seen down through the surface a shaft is looked at nearly end-on, and thin ones crowd into a hatch:
    // there the surface is read a little coarser, more so with distance.
    if (wall < 0.5) fp = max(fp, 0.3 + 0.012 * (eyeD + t));
    vec2 x0 = p.xz + d * lean;
    float a = 0.2521 * s * FOCUS_K;                  // (1 - 1/n) x the path: the bundle's lever arm
    // The long waves steer the whole beam: the ray that reaches p left the surface a little up-slope.
    vec2 xs = x0 - min(a, 4.0) * fftSlope(x0, 2.0);
    // Softness: the sun's half-degree disc and the water's own forward scatter widen a beam with its path.
    float soft = SOFT_K * (0.11 + 0.014 * s);
    // v32-realism3 (Opus, after Bridge's review of the merge): in murky water the particles scatter the focused
    // light out of a beam within a metre or two (many small forward scatters), so the beam's coherent share
    // falls off with the extra scattering along the sun's path, exp(-RAYS_MURK (Kd - Kd40) s), and what is
    // left widens with it: murky water reads as a short soft glow under the surface, not crisp full-depth
    // curtains. Kd40 is the clearest setting (Secchi 40 m), where the look was tuned: unchanged there.
    float murk = max(Kd - 0.0425, 0.0) * s;
    soft *= 1.0 + RAYS_MURK_W * murk;
#if RAYS_C2
    // v32-godrays (#64): the floor caustic's own field, at p's own depth. causWave2 draws the light on a bed ds down as
    // the area ratio of the bundle of sun rays the live surface sends there: the FFT and chop Hessians at the true focal
    // factor, and the ripple tile at the depth's two rungs (c2Jacobian). Read at p, the same function is the light in
    // the water ds down: its lines are where the bundles fold at that depth. Each rung's tile keeps its place and turn
    // from one depth to the next (rung k's second copy is rung k + 1's first), and the surface point is the same all
    // the way down a refracted sun ray (where the floor's ray left the surface, refracted by the live FFT normal at the
    // flat exit point), so a line is a sheet hanging along the refracted sun: it comes down from a fine filament under
    // the surface, and with depth the fine rungs give way to coarser ones (the net widens) and the sun's disc and the
    // water's scatter soften it. On the bed, ds is the bed's depth and this is the floor's own line: the shafts land on
    // the bright lines because they are the same light. Same time (this frame's tile and FFT), same clock sun.
    float ds = max(-p.y / cutK, 0.0);
    if (uHasIsl > 0.5 && ds >= rayBed(p.xz)) continue;   // inside the island's bank
    float dc = max(ds, 0.03);
    vec2 xf = p.xz + ds * lean;
    vec2 sf = fftSlope(xf, 1.0);
#ifdef TOUCH_RIP
    if (C2_TOUCH > 0.0) sf += ripple(xf).yz;   // #73: as the floor (causWave2)
#endif
    vec3 Rn = refract(-Ls, normalize(vec3(-sf.x, 1.0, -sf.y)), 1.0 / 1.333);
    if (Rn.y > -0.02) Rn = Rf;
    vec2 xzS = p.xz + ds * Rn.xz / Rn.y;
    // The footprint: the pixel's cone, and the stretch of surface this sample stands for along the view ray (a share
    // RAYS_FPS of it; the jitter and the blur take the rest), so the finest rungs under the surface fade instead of
    // sparkling.
    float fpB = max(uWater.w * (eyeD + t), RAYS_FPS * rate * dt) * (wall < 0.5 ? 2.0 : 1.0);
    float roughB = min(uCaus.y * smoothstep(0.6, 4.0, dc), CAUS_SMEAR);
    vec3 Hl = causFftHess(xzS, max(fpB, 0.12 * dc));
#if CAUS_CHOP
    if (dc < 6.0) Hl += uChop.w * uGainC * (1.0 - smoothstep(2.0, 6.0, dc)) * causChopHess(xzS, max(fpB, 0.08 * dc));
#endif
#ifdef TOUCH_RIP
    Hl += C2_TOUCH * rippleHess(xzS);
#endif
    Hl *= 0.2521 * dc * C2_LONG;
    float cell;
    mat2 A = c2Jacobian(xzS, dc, fpB, Hl, uCaus.x, roughB, 0.0, cell);
    float tr = A[0][0] + A[1][1], dA = A[0][0] * A[1][1] - A[0][1] * A[1][0];
    // The floor's softness at this depth (the sun's disc, the water's scatter, murk, a rough sea, the footprint) on
    // its line's thin core (the floor adds a halo 2.5-4x as wide, all halo past ~5 m: the shaft is the bundle itself,
    // centred on the same fold, so narrower than the glow it lands in). Past a fold, C2_IN as on the floor.
    float deepS = smoothstep(1.2, 5.0, dc);
    soft = SOFT_K * (C2_SOFT * uCaus.z * (1.0 + C2_SOFTD * min(dc, 4.0) + 2.5 * uCaus.x + 1.5 * roughB) + 0.12 * deepS + 0.6 * fpB / max(cell, 1e-3));
    soft *= 1.0 + RAYS_MURK_W * murk;
    float softG = 1.0 + RAYS_SOFTD * dc;   // #78: the sun's disc and the forward scatter keep widening a sheet with depth
    soft *= softG;
    float sH = mix(4.0, 2.5, deepS) * soft;
    float det = 1.0 + tr + dA;
    det *= det < 0.0 ? C2_IN : 1.0;
    float g = mix(sqrt((1.0 + sH * sH) / (det * det + sH * sH)), sqrt((1.0 + soft * soft) / (det * det + soft * soft)), RAYS_CORE);
    // #78: softness here widens a line and lowers its peak, about as 1 / soft^2 for a soft line: without a correction
    // rayssoft 2 took away nearly all the light, not just the hard edge. The excess is scaled back by SOFT_K^2 (a wider
    // line with about the same light), before the threshold. 1 at rayssoft 1 (34.33).
    // Pass 2: the depth growth too (softG), or every sheet past ~15 m fell under RAYS_THR and up-20m had no shafts at all.
    float sK = SOFT_K * softG;
    float ex = max((g - 1.0) * sK * sK - RAYS_THR, 0.0);
#if RAYS_BED
    if (ds < uDepth - 0.25) continue;
    ex = max(g - 1.0, 0.0);
#endif
#else
    float blur = max(fp, SOFT_K * 0.035 * s);
    vec3 H = FFT_GAIN * fftHess(xs, blur);
    // The short waves fold in the first few metres and are scattered out below.
    float cw = uChop.w * CHOP_K * uGainC * (1.0 - smoothstep(3.0, 9.0, d)) * (1.0 - smoothstep(0.5, 1.2, blur)) * mix(0.5, 1.0, wall);
    if (cw > 0.01) H += cw * chopHess(xs, blur);
    // The bundle's cross-section at p, and at 2/3 and 4/9 of the way down to it: past its focus a
    // real bundle does not go dark, its folded sheets carry on down and spread (the one-sheet area ratio
    // alone would end every beam at its focal depth), so p also keeps a falling share of the focus the
    // same rays had on the way: curtains run from under the surface down the column, widening.
    float ex = 0.0;
    float ak = a, wk = 1.0;
    for (int k = 0; k < 3; k++) {
      float det = (1.0 + ak * H.x) * (1.0 + ak * H.y) - ak * ak * H.z * H.z;
      float g = sqrt((1.0 + soft * soft) / (det * det + soft * soft));   // 1 under a flat sea
      ex = max(ex, wk * (g - 1.0 - RAYS_THR));
      ak *= 0.667; wk *= RAYS_KEEP;
    }
#endif
#if RAYS_C2
    ex *= RAYS_C2_K;
#endif
#if RAYS_C2
    // Pass 2: the knee scales with the softness compensation (sK^2 above), or every compensated beam sat on it (flat).
    ex = ex / (1.0 + ex / (4.0 * sK * sK));
#else
    ex = ex / (1.0 + ex / 4.0);
#endif
    // #78: dust: the in-scatter rides on a low-contrast particle density (two octaves, ~3 m and ~1.1 m), so a beam
    // reads as lit water with motes in it, not frosted glass. And the beam's contrast fades with depth, exp(-RAYS_DFADE d)
    // (multiple scattering fills the gaps in): sheets are mostly gone as sheets by 25-40 m.
    float dust = 1.0 + RAYS_DUST * (2.0 * (0.65 * vnoise3(p / 3.0) + 0.35 * vnoise3(p / 1.1 + 17.0)) - 1.0);
    acc += ex * dust * smoothstep(0.0, 0.6, d) * exp(-Kd * s - RAYS_DFADE * d) * exp(-RAYS_MURK * murk);
  }
  // Each sample stands for eT / N of the view path's extinction: sum x eT / (kv N) is the integral of
  // ex * exp(-kv t) dt.
  float b = uWater.y / BBF;
  float ph = hg(dot(Rf, -dw));
  float glow = RAYS_K * 3.14159265 * b * ph * acc * eT / (kv * float(N_STEPS)) * clamp(uDay, 0.0, 1.0);
#if RAYS_BED
  glow = 0.12 * acc / float(N_STEPS);   // ?raysdbg=2: no phase function (looking down, the sun is behind)
#endif
  o = vec4(sqrt(clamp(glow / ${RAYS_MAX.toFixed(3)}, 0.0, 1.0)), 0.0, wall, max(eT, 0.012));
}`;
}

// Separable 5-tap blur among valid texels of the same face; an invalid centre takes its valid neighbours
// (the skirt outside the water's outline).
// v32-godrays (#64): the wave-2 shafts are a pixel or two wide in the buffer; their blur is 3 taps (1 2 1) a pass, not
// 5 (1 4 6 4 1), so it takes out the jitter without widening them back into columns. ?raysblur=5 is the old kernel.
// #78: 5 taps always, the outer pair weighted by uWide (0: exactly the 1 2 1 kernel; ?raysblur=3 is the fixed 3 taps).
const BLUR_R = RAYS_C2 && Q().get("raysblur") === "3" ? 1 : 2;
const BLUR_FS = `#version 300 es
precision highp float;
uniform highp sampler2D uSrc;
uniform ivec2 uDir;
uniform ivec2 uOff;     // destination origin
uniform ivec2 uMax;     // source size - 1
uniform float uWide;    // #78: 0 the 3-tap kernel, 1 the 5-tap one (the eye deep under the water: softer shafts)
out vec4 o;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy) - uOff;
  vec4 c = texelFetch(uSrc, ip, 0);
  bool ok = c.a > 0.002;
  float ws = 0.0; vec3 acc = vec3(0.0);
  for (int k = -${BLUR_R}; k <= ${BLUR_R}; k++) {
    ivec2 q = ip + uDir * k;
    if (q.x < 0 || q.y < 0 || q.x > uMax.x || q.y > uMax.y) continue;
    vec4 t = k == 0 ? c : texelFetch(uSrc, q, 0);
    float w = (${BLUR_R === 1 ? "k == 0 ? 2.0 : 1.0" : "k == 0 ? mix(2.0, 6.0, uWide) : abs(k) == 1 ? mix(1.0, 4.0, uWide) : uWide"}) * step(0.002, t.a);
    if (ok) w *= 1.0 - smoothstep(0.25, 0.75, abs(t.b - c.b));
    else if (abs(k) > 1) w = 0.0;
    acc += w * t.rba; ws += w;
  }
  if (ws <= 0.0) { o = vec4(0.0); return; }
  acc /= ws;
  o = vec4(acc.x, 0.0, ok ? c.b : step(0.5, acc.y), ok ? c.a : acc.z);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error("godRays shader compile error: " + gl.getShaderInfoLog(s));
  return s;
}
function link(gl, vs, fs) {
  const p = gl.createProgram(); gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error("godRays program link error: " + gl.getProgramInfoLog(p));
  return p;
}
export function invert4(m) {
  const a = Array.from(m), inv = new Float32Array(16);
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10];
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10];
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9];
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9];
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10];
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10];
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9];
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9];
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6];
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6];
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5];
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5];
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6];
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6];
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5];
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5];
  const det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12];
  if (!det) return null;
  for (let i = 0; i < 16; i += 1) inv[i] /= det;
  return inv;
}

// gl: the sea's WebGL2 context. atlasTex: the light atlas texture (lightMaps.tex).
export function createGodRays(gl, atlasTex) {
  if (!RAYS_ON) return null;
  const prog = link(gl, VS, scatterFs());
  const blur = link(gl, VS, BLUR_FS);
  const U = {}; for (const n of ["fftR0", "fftR1", "fftR2", "chopTex", "uInvVP", "uEye", "uRes", "uL", "uN", "uDepth", "uCutK", "uSun", "uDay", "uWater", "uChop", "uGainC", "uLight", "uCaus", "uHasIsl", "uRip", "uRipP", "uUnder"]) U[n] = gl.getUniformLocation(prog, n);
  const B = {}; for (const n of ["uSrc", "uDir", "uOff", "uMax", "uWide"]) B[n] = gl.getUniformLocation(blur, n);
  const vao = gl.createVertexArray();
  const atlasFb = gl.createFramebuffer();
  gl.bindFramebuffer(gl.FRAMEBUFFER, atlasFb);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, atlasTex, 0);
  const tmp = [null, null];
  let tw = 0, th = 0;
  function target(w, h) {
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    return { tex, fb };
  }
  const state = { w: 0, h: 0, kv: 0, on: false };
  // o: vp (view-projection), eye, cw, ch (canvas), L, N, depth, cutK, sun, day, kd, bb, fftR1, fftR2,
  // chopTex, chop [size, scale, n, on], chopMss, clarK (the floor's uClarK), causRough (its uCausRough),
  // t (sim time, for the touch ripples), island (useIsland, or null), islandC (its centre, as the sea's uniforms take it). Leaves the framebuffer, viewport, program and vertex
  // array for the caller to put back (restore()).
  function render(o) {
    state.on = false;
    const inv = invert4(o.vp);
    if (!inv || !(o.day > 0.01)) return;
    const sc = Math.min(RAYS_KNOBS.res, MAX_W / o.cw, MAX_H / o.ch);
    const w = Math.max(16, Math.round(o.cw * sc)), h = Math.max(16, Math.round(o.ch * sc));
    gl.activeTexture(gl.TEXTURE22);
    if (w !== tw || h !== th) {
      for (const t of tmp) if (t) { gl.deleteTexture(t.tex); gl.deleteFramebuffer(t.fb); }
      tmp[0] = target(w, h); tmp[1] = target(w, h); tw = w; th = h;
    }
    const kv = RAYS_KNOBS.c * Math.max(o.kd, 0.005);
    gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST); gl.disable(gl.CULL_FACE);
    gl.bindVertexArray(vao);
    // 1: the march.
    gl.bindFramebuffer(gl.FRAMEBUFFER, tmp[0].fb);
    gl.viewport(0, 0, w, h);
    gl.useProgram(prog);
    gl.activeTexture(gl.TEXTURE9); gl.bindTexture(gl.TEXTURE_2D, o.fftR0); gl.uniform1i(U.fftR0, 9);
    gl.activeTexture(gl.TEXTURE10); gl.bindTexture(gl.TEXTURE_2D, o.fftR1); gl.uniform1i(U.fftR1, 10);
    gl.activeTexture(gl.TEXTURE11); gl.bindTexture(gl.TEXTURE_2D, o.fftR2); gl.uniform1i(U.fftR2, 11);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, o.chopTex); gl.uniform1i(U.chopTex, 0);
    // #64: the light atlas on the unit the sea reads it from (20): the wave-2 tile this frame's caustic pass wrote.
    // The march draws into its own target; only the last blur writes the atlas, and it does not sample it.
    if (U.uLight) { gl.activeTexture(gl.TEXTURE20); gl.bindTexture(gl.TEXTURE_2D, atlasTex); gl.uniform1i(U.uLight, 20); }
    if (U.uHasIsl) { gl.uniform1f(U.uHasIsl, o.island ? 1 : 0); if (o.island) setIslandUniforms(gl, prog, o.island, o.islandC && o.islandC[0], o.islandC && o.islandC[1]); }
    if (U.uRipP) { const r = rippleUniforms(o.t || 0); gl.uniform4fv(U.uRip, r.pack); gl.uniform4f(U.uRipP, r.p[0], r.p[1], r.p[2], r.p[3]); } // #73
    gl.uniform4f(U.uCaus, Math.min(1, Math.max(0, ((o.clarK || 1) - 1) / 3)), o.causRough || 0, CAUS_KNOBS.soft, 0);
    gl.uniformMatrix4fv(U.uInvVP, false, inv);
    gl.uniform3f(U.uEye, o.eye[0], o.eye[1], o.eye[2]);
    gl.uniform2f(U.uRes, w, h);
    gl.uniform1f(U.uL, o.L); gl.uniform1f(U.uN, o.N);
    gl.uniform1f(U.uDepth, Math.max(o.depth, 0.05)); gl.uniform1f(U.uCutK, o.cutK);
    gl.uniform3f(U.uSun, o.sun[0], o.sun[1], o.sun[2]); gl.uniform1f(U.uDay, o.day);
    gl.uniform4f(U.uWater, o.kd, o.bb, kv, (o.fov || Math.PI / 4) / h);
    if (U.uUnder) gl.uniform2f(U.uUnder, Number.isFinite(o.under) ? 1 : 0, Number.isFinite(o.under) ? o.under : 0); // #76
    gl.uniform4f(U.uChop, o.chop[0], o.chop[1], o.chop[2], o.chop[3]);
    // As the floor caustic (issue #28): the chop band keeps the slope it has at 6-12 m/s.
    gl.uniform1f(U.uGainC, o.chopMss > 1e-6 ? Math.min(4, Math.max(1, Math.sqrt(0.0025 / o.chopMss))) : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 2, 3: blur across, then down into the atlas.
    gl.useProgram(blur);
    gl.activeTexture(gl.TEXTURE22);
    gl.uniform1i(B.uSrc, 22); gl.uniform2i(B.uMax, w - 1, h - 1);
    // #78: more blur with depth: from the 3-tap kernel at 4 m to the 5-tap one by 20 m under (the eye in the water;
    // in the air the cut walls keep the 3 taps). The old ?raysblur=5 look is uWide 1.
    if (B.uWide) gl.uniform1f(B.uWide, Q().get("raysblur") === "5" ? 1 : Number.isFinite(o.under) ? Math.min(1, Math.max(0, (o.under - o.eye[1] - 4) / 16)) : 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, tmp[1].fb);
    gl.bindTexture(gl.TEXTURE_2D, tmp[0].tex);
    gl.uniform2i(B.uDir, 1, 0); gl.uniform2i(B.uOff, 0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, atlasFb);
    gl.viewport(X0, 0, w, h);
    gl.enable(gl.SCISSOR_TEST); gl.scissor(X0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, tmp[1].tex);
    gl.uniform2i(B.uDir, 0, 1); gl.uniform2i(B.uOff, X0, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.disable(gl.SCISSOR_TEST);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.activeTexture(gl.TEXTURE0);
    state.chop = o.chop; state.kd = o.kd; state.bb = o.bb; state.w = w; state.h = h; state.kv = kv; state.on = true; state.cw = o.cw; state.ch = o.ch;
  }
  // The sea program's uniforms for raysTap.
  const locs = new WeakMap();
  function bindSea(program) {
    let L = locs.get(program);
    if (!L) { L = { uRays: gl.getUniformLocation(program, "uRays"), uRaysBox: gl.getUniformLocation(program, "uRaysBox") }; locs.set(program, L); }
    if (!L.uRays) return;
    if (!state.on) { gl.uniform4f(L.uRays, 0, 0, 0, 0); return; }
    gl.uniform4f(L.uRays, state.w / state.cw, state.h / state.ch, state.kv, 1);
    gl.uniform4f(L.uRaysBox, X0, 0, X0 + state.w - 1, state.h - 1);
  }
  globalThis.__godRays = state;
  return { render, bindSea, state };
}
