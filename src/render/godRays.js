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
// The result (sqrt-encoded scalar in R, the face it entered by in B, the extinction 1 - exp(-c L) of the
// path it assumed in A) is written into the unused right half of the light atlas' caustic block
// (light.js LIGHT_ATLAS: 2048 x 1024, of which lightCau reads the left 1024), so the sea program reads it
// through the uLight sampler it already has: no new sampler (fft + island stays at 15).
// The sea's wall and surface shaders add it in linear light before their exposure, scaled by the true
// path of their own pixel (raysTap: a shallower bed, the island's slope or a reef head cut the march
// short), times the sun colour, 1 - Fresnel, the surface's sun shadow and its foam mask.
//
// Switches: ?rays=old is the 5e7e54f look whole (painted wall rays, streaks, veil, shaftVol), ?rays=0
// no rays. ?shaftvol=0 keeps its meaning: no rays seen down through the top surface (the walls keep
// theirs). Knobs: ?raysk= gain (1), ?raysg= HG g (0.8), ?raysteps= samples (16), ?raysres= buffer scale
// of the canvas (0.5, at most 640 texels wide), ?rayswall= (3.5) / ?raystop= (2.5) the two faces' gains,
// ?raysfocus= focal-length scale, ?rayssoft= softness, ?rayschop= the chop band's share, ?raysfft= the
// FFT Hessian gain (4), ?raysthr= how far over the flat-sea level a beam starts (0.3), ?rayskeep= how
// much of a beam carries on below its focus (0.75), ?raysc= view extinction per Kd (3),
// ?raystint=r,g,b, ?raysdbg=1 shows the buffer.
import { LIGHT_ATLAS } from "./light.js";

const Q = () => (typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams());
const num = (name, def, lo, hi) => { const q = Q().get(name); const v = Number(q); return q !== null && q !== "" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
const mode = Q().get("rays");
export const RAYS_OLD = mode === "old";
export const RAYS_ON = !RAYS_OLD && mode !== "0" && mode !== "off";
export const RAYS_TOP_ON = RAYS_ON && Q().get("shaftvol") !== "0";
export const RAYS_KNOBS = Object.freeze({
  k: num("raysk", 1.0, 0, 50),
  g: num("raysg", 0.8, 0, 0.95),
  steps: Math.round(num("raysteps", 16, 4, 48)),
  res: num("raysres", 0.5, 0.1, 1),
  wall: num("rayswall", 3.5, 0, 20),
  top: num("raystop", 2.5, 0, 20),
  focus: num("raysfocus", 1.0, 0.1, 10),
  soft: num("rayssoft", 1.0, 0.2, 5),
  chop: num("rayschop", 1.0, 0, 5),
  c: num("raysc", 3.0, 0.5, 10),
  thr: num("raysthr", 0.3, 0, 2),
  keep: num("rayskeep", 0.75, 0, 1),
  murk: num("raysmurk", 1.2, 0, 10),     // v32-realism3: coherent-beam loss per unit of extra (Kd - Kd40) sun path
  murkW: num("raysmurkw", 3.0, 0, 20),   // and the widening of what is left
  fft: num("raysfft", 4.0, 0, 20),
  tint: (() => { const v = (Q().get("raystint") || "").split(",").map(Number); return v.length === 3 && v.every(Number.isFinite) ? v : [0.08, 0.78, 1.0]; })(),
  dbg: Q().get("raysdbg") === "1",
});
// Where the buffer sits in the light atlas: right of the 1024 texels lightCau reads, with a gap.
const X0 = LIGHT_ATLAS.cau + 8;
const MAX_W = Math.min(640, LIGHT_ATLAS.w - X0 - 8);
const MAX_H = LIGHT_ATLAS.cau - 16;
// Encoded range of the stored glow (reflectance units): R = sqrt(glow / RAYS_MAX).
const RAYS_MAX = 0.5;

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
// The beam's colour: sunlit water, blue-green-white (never warmer than the water it lights).
#define RAYS_TINT vec3(${RAYS_KNOBS.tint.map((v) => v.toFixed(3)).join(", ")})
float raysTap(float lenTrue, float wall);
`;
}
export function godRaysGlsl() {
  if (!RAYS_ON) return "float raysTap(float lenTrue, float wall) { return 0.0; }\n";
  return `uniform vec4 uRays;     // xy: atlas texels per screen pixel, z: view extinction (1/m), w: 1 when the buffer is drawn
uniform vec4 uRaysBox;  // x0, y0, x1, y1: the buffer's texel-centre bounds in the atlas
float raysTap(float lenTrue, float wall) {
  if (uRays.w < 0.5) return 0.0;
  vec2 st = clamp(uRaysBox.xy + gl_FragCoord.xy * uRays.xy - 0.5, uRaysBox.xy, uRaysBox.zw);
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
out vec4 o;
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
  if (tN > 0.0 && pN.y <= seaH(pN.xz, 0.0) + 0.15) {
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
  vec3 dw = refract(rd, nIn, 1.0 / 1.333);
  // Out of the water: the bed, or the far side of the block.
  vec2 invW = 1.0 / vec2(abs(dw.x) > 1e-6 ? dw.x : 1e-6, abs(dw.z) > 1e-6 ? dw.z : 1e-6);
  vec2 e1 = max((-h - p0.xz) * invW, (h - p0.xz) * invW);
  float len = min(e1.x, e1.y);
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
    ex = ex / (1.0 + ex / 4.0);
    acc += ex * smoothstep(0.0, 0.6, d) * exp(-Kd * s) * exp(-RAYS_MURK * murk);
  }
  // Each sample stands for eT / N of the view path's extinction: sum x eT / (kv N) is the integral of
  // ex * exp(-kv t) dt.
  float b = uWater.y / BBF;
  float ph = hg(dot(Rf, -dw));
  float glow = RAYS_K * 3.14159265 * b * ph * acc * eT / (kv * float(N_STEPS)) * clamp(uDay, 0.0, 1.0);
  o = vec4(sqrt(clamp(glow / ${RAYS_MAX.toFixed(3)}, 0.0, 1.0)), 0.0, wall, max(eT, 0.012));
}`;
}

// Separable 5-tap blur among valid texels of the same face; an invalid centre takes its valid neighbours
// (the skirt outside the water's outline).
const BLUR_FS = `#version 300 es
precision highp float;
uniform highp sampler2D uSrc;
uniform ivec2 uDir;
uniform ivec2 uOff;     // destination origin
uniform ivec2 uMax;     // source size - 1
out vec4 o;
void main() {
  ivec2 ip = ivec2(gl_FragCoord.xy) - uOff;
  vec4 c = texelFetch(uSrc, ip, 0);
  bool ok = c.a > 0.002;
  float ws = 0.0; vec3 acc = vec3(0.0);
  for (int k = -2; k <= 2; k++) {
    ivec2 q = ip + uDir * k;
    if (q.x < 0 || q.y < 0 || q.x > uMax.x || q.y > uMax.y) continue;
    vec4 t = k == 0 ? c : texelFetch(uSrc, q, 0);
    float w = (k == 0 ? 6.0 : abs(k) == 1 ? 4.0 : 1.0) * step(0.002, t.a);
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
function invert4(m) {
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
  const U = {}; for (const n of ["fftR0", "fftR1", "fftR2", "chopTex", "uInvVP", "uEye", "uRes", "uL", "uN", "uDepth", "uCutK", "uSun", "uDay", "uWater", "uChop", "uGainC"]) U[n] = gl.getUniformLocation(prog, n);
  const B = {}; for (const n of ["uSrc", "uDir", "uOff", "uMax"]) B[n] = gl.getUniformLocation(blur, n);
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
  // chopTex, chop [size, scale, n, on], chopMss. Leaves the framebuffer, viewport, program and vertex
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
    gl.uniformMatrix4fv(U.uInvVP, false, inv);
    gl.uniform3f(U.uEye, o.eye[0], o.eye[1], o.eye[2]);
    gl.uniform2f(U.uRes, w, h);
    gl.uniform1f(U.uL, o.L); gl.uniform1f(U.uN, o.N);
    gl.uniform1f(U.uDepth, Math.max(o.depth, 0.05)); gl.uniform1f(U.uCutK, o.cutK);
    gl.uniform3f(U.uSun, o.sun[0], o.sun[1], o.sun[2]); gl.uniform1f(U.uDay, o.day);
    gl.uniform4f(U.uWater, o.kd, o.bb, kv, (Math.PI / 4) / h);
    gl.uniform4f(U.uChop, o.chop[0], o.chop[1], o.chop[2], o.chop[3]);
    // As the floor caustic (issue #28): the chop band keeps the slope it has at 6-12 m/s.
    gl.uniform1f(U.uGainC, o.chopMss > 1e-6 ? Math.min(4, Math.max(1, Math.sqrt(0.0025 / o.chopMss))) : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    // 2, 3: blur across, then down into the atlas.
    gl.useProgram(blur);
    gl.activeTexture(gl.TEXTURE22);
    gl.uniform1i(B.uSrc, 22); gl.uniform2i(B.uMax, w - 1, h - 1);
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
