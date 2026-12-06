// v30.23 render hooks (kept out of view.js so the v30.22g rebase stays small): the sky dome backdrop,
// and the per-frame uniforms for the sky-keyed reflection/glitter, the ripples and the seabed relief.
import { rippleUniforms, setRippleScale } from "../physics/ripples.js";
import { revzOf, reversedDepth } from "./depth.js";
const SKY_VS = `#version 300 es
out vec2 vNdc;
uniform vec3 uZ; // v33: (quad depth, near ndc z, far ndc z): standard (0.9999, -1, 1), reversed-Z (0.0001, 1, 0)
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0; vNdc = p; gl_Position = vec4(p, uZ.x, 1.0); }`;
// #145 the night cloud: lit toward half the old sky tint (?night=old: the 0.13.1 tint)
const NIGHT_CLOUD = typeof location !== "undefined" && new URLSearchParams(location.search).get("night") === "old" ? "1.0" : "0.5";
// #147 the night sky (NASA SVS Deep Star Maps 2020 Milky Way, the Yale Bright Star Catalogue, the SVS CGI Moon Kit; assets/sky,
// assets/CREDITS.md): the Milky Way in the dome and a textured moon with its phase, turning with the sidereal clock (sky.js
// celMatrix); the stars are their own pass (drawStars). ?sky=old (or ?night=old): the 0.13.1 dome, its hashed stars and
// flat full moon; ?stars=old: only the hashed stars back, in place of the catalogue.
const SQ = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const SKY_OLD = SQ.get("sky") === "old" || SQ.get("night") === "old";
const STARS_OLD = SKY_OLD || SQ.get("stars") === "old";
const MW_SCALE = 0.4827848970890045; // mw-2048.webp is sqrt-encoded: linear = texel^2 x this (the EXR's units)
const MW_K = 0.03; // the band's brightest (texel^2 x scale ~0.2-0.38) to ~0.006-0.011 linear over the sky, its median ~0.0004
const MOON_R = 0.017452; // sin(1 degree): the disc's angular radius (it was 1.47 degrees)
const MW_UNIT = 30, MOON_UNIT = 31;
const SKY_FS = `#version 300 es
precision highp float;
in vec2 vNdc; out vec4 o;
uniform vec3 uZ;${SKY_OLD ? "" : `
uniform sampler2D uMW, uMoonT; uniform mat3 uCel; uniform vec3 uMoonL; uniform float uPhase, uMoonK; uniform vec2 uTexOn;`}
uniform mat4 uInv; uniform vec3 uZen, uHor, uDisc, uMoon, uSunD, uMoonD; uniform float uStars, uSunOn, uMoonOn, uT, uAsp, uLens, uCov, uStk; uniform vec2 uDrift;
vec3 toS(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
void main() {
  vec4 a = uInv * vec4(vNdc, uZ.y, 1.0), b = uInv * vec4(vNdc, uZ.z, 1.0);
  vec3 d = normalize(b.xyz / b.w - a.xyz / a.w);
  float y = d.y;
  float sunCov = 0.0;
  vec3 c = y >= 0.0 ? mix(uHor, uZen, pow(clamp(y, 0.0, 1.0), 0.55)) : mix(uHor, uHor * 0.55 + uZen * 0.15, smoothstep(0.0, 0.35, -y));
  float cs = dot(d, normalize(uSunD)), cm = dot(d, normalize(uMoonD));
  // v30.24: stars everywhere in the backdrop (the camera mostly looks below the true horizon), faint, slowly twinkling
  float night = uStars;
  if (night > 0.0) {
${STARS_OLD ? `    vec2 g = vec2(atan(d.z, d.x) * 180.0, asin(clamp(y, -1.0, 1.0)) * 180.0); vec2 id = floor(g); float s = h21(id);
    float tw = 0.65 + 0.35 * sin(uT * (1.5 + 3.0 * h21(id + 7.0)) + 6.2831 * s);
    float st = step(0.987, s) * smoothstep(0.42, 0.0, length(fract(g) - 0.5)) * night * tw * (0.5 + 0.5 * h21(id + 3.0));
    c += vec3(0.9, 0.93, 1.0) * st * 0.55;
` : ""}${SKY_OLD ? "" : `    // #147 the Milky Way: the dome direction turned into RA / Dec (uCel is orthonormal), the map read at a level of detail
    // from the pixel's angular size (no seam at RA 0h, none at the poles), dimmed by the air mass near the horizon and
    // washed out by a bright moon that is up
    if (uTexOn.x > 0.5) {
      vec3 ce = transpose(uCel) * d;
      vec2 muv = vec2(fract(0.5 - atan(ce.y, ce.x) / 6.2831853), 0.5 - asin(clamp(ce.z, -1.0, 1.0)) / 3.14159265);
      float pa = max(length(dFdx(d)), length(dFdy(d)));
      vec3 mw = textureLod(uMW, muv, log2(max(pa * 1024.0 / 3.14159265, 1.0))).rgb;
      float X = 1.0 / max(y, 0.05);
      c += mw * mw * ${(MW_SCALE * MW_K).toFixed(6)} * night * (1.0 - 0.85 * uMoonK) * exp(-0.2 * (X - 1.0)) * smoothstep(-0.02, 0.01, y);
    }
`}    // shooting stars: one slot every 7 s, about half of them used; a 0.7 s streak with a fading tail (screen space)
    float slot = floor(uT / 7.0), ft = (uT - slot * 7.0) / 0.7;
    if (ft < 1.0 && h21(vec2(slot, 1.7)) > 0.45) {
      vec2 p0 = vec2(mix(-0.8, 0.8, h21(vec2(slot, 2.3))), mix(0.2, 0.85, h21(vec2(slot, 4.1))));
      float an = mix(3.6, 4.2, h21(vec2(slot, 5.9))) + (h21(vec2(slot, 8.8)) > 0.5 ? 0.0 : -1.2); vec2 dv = vec2(cos(an), sin(an));
      vec2 q = vec2(vNdc.x * uAsp, vNdc.y), hd = vec2(p0.x * uAsp, p0.y) + dv * 0.5 * ft;
      float along = dot(hd - q, dv), across = abs(dot(hd - q, vec2(-dv.y, dv.x)));
      float tail = 0.22 * (1.0 - 0.5 * ft);
      float m = step(0.0, along) * (1.0 - smoothstep(0.0, tail, along)) * (1.0 - smoothstep(0.0012, 0.0035, across)) * sin(3.14159 * ft);
      c += vec3(0.95, 0.97, 1.0) * m * 0.8 * night;
    }
  }
  // v30.24: soft drifting clouds (cheap 4-octave value noise on the view direction), tinted by the time of day:
  // lit by the sky colour, warm near the sun, dark grey-blue at night (they hide the stars behind them)
  // #48: the pattern is read at the drift subtracted, so a cloud moves +uDrift: the way the wind blows (uDrift is
  // the wind's travel heading, core.js). Adding it made the clouds sail upwind, against the arrows and the waves.
  if (uCov >= 0.0) {
    // #105 C1: clouds on a layer seen in perspective (smaller and thinner toward the horizon, which they fade into),
    // as much of the sky as the okta cover asks, thicker bodies with grey bases, and the edges toward the sun lit
    // (the density a step toward the sun is thinner there).
    float ay = abs(y);
    vec2 cp = d.xz / (ay + 0.12) * 0.9 - uDrift;
    vec2 wq = vec2(fbm(cp * 0.7 + 5.0), fbm(cp * 0.7 + 9.0));
    float n = fbm(cp + 0.3 * wq);
    vec3 sd3 = normalize(uSunD); vec2 sxz = sd3.xz / max(length(sd3.xz), 1e-3);
    float n2 = fbm(cp + 0.3 * wq + sxz * 0.14);
    float th = mix(0.8, 0.16, uCov);
    float cov = smoothstep(th, th + 0.14 + 0.12 * uCov, n);
    float thick = smoothstep(th + 0.05, th + 0.45, n);
    float litE = clamp(0.5 + (n - n2) * 5.0, 0.0, 1.0);
    // (the storm weight uStk: the cloud is the storm sky's own grey, not lit toward white, and its bases darker)
    vec3 base = mix(uHor * 1.08 + 0.05 * (1.0 - uStk), vec3(0.92, 0.94, 0.97), 0.35 * (1.0 - night) * (1.0 - uStk));
    vec3 cc = mix(base * mix(0.8, 0.5, uCov * thick) * (1.0 - 0.3 * uStk), base * mix(1.12, 1.0, uStk), litE * (1.0 - 0.6 * thick));
    cc += uDisc * uSunOn * (0.25 + 0.75 * litE) * (1.0 - thick) * 0.7 * pow(max(cs, 0.0), 8.0);
    cc = mix(cc, (uHor * 0.6 + uZen * 0.3) * ${NIGHT_CLOUD}, night * 0.7);
    float hz = smoothstep(0.0, 0.12, ay);
    float al = cov * mix(0.5, 0.95, uCov) * mix(0.55, 1.0, hz) * (0.55 + 0.45 * smoothstep(-0.9, -0.2, y));
    c = mix(c, cc, al);
    sunCov = cov * smoothstep(0.9990, 0.9997, cs);
  } else {
    vec2 cp = d.xz / (0.35 + abs(y)) * 1.6 - uDrift;
    float n = fbm(cp + 0.25 * vec2(fbm(cp * 0.7 + 5.0), fbm(cp * 0.7 + 9.0)));
    float cov = smoothstep(0.52, 0.8, n) * (0.55 + 0.45 * smoothstep(-0.9, -0.2, y));
    vec3 lit = mix(uHor * 1.08 + 0.05, vec3(0.92, 0.94, 0.97), 0.35 * (1.0 - night));
    lit = mix(lit, uDisc * 1.1, uSunOn * 0.55 * pow(max(cs, 0.0), 6.0));
    vec3 cc = mix(lit, (uHor * 0.6 + uZen * 0.3) * ${NIGHT_CLOUD}, night * 0.7);
    c = mix(c, cc, cov * mix(0.32, 0.5, night));
    sunCov = cov * smoothstep(0.9990, 0.9997, cs);
  }
  if (uSunOn > 0.5 && uLens > 0.5) { // #90 the lens sun: no dark rim, no darkening; a blown white core with a thin warm
    // fringe (the bloom, spikes and ghosts are the lens pass, drawSunLens); cloud over the sun veils it
    c *= 0.87; // the sky's level as the old disc left it everywhere outside its 3.6 degree patch (the bloom is that light now)
    vec3 fr = mix(vec3(1.0, 0.78, 0.5), uDisc * 1.2, 0.4);
    // #93 soft rays (uLens 2): a smaller core (~0.9 degree, 0.55 of the #90 disc) so it does not swallow the rays
    bool sm = uLens > 1.5;
    float disc = sm ? smoothstep(0.99984, 0.99990, cs) : smoothstep(0.99955, 0.99965, cs);
    vec3 sc = mix(fr, vec3(1.25), sm ? smoothstep(0.99987, 0.99993, cs) : smoothstep(0.99962, 0.99972, cs));
    c = mix(c, sc, disc * (1.0 - 0.75 * sunCov));
  } else if (uSunOn > 0.5) { // v30.25: ONE crisp disc, a dark rim and a tight local sky falloff (not a glow).
    float halo = (1.0 - smoothstep(0.9980, 0.99945, cs));
    c *= 1.0 - 0.13 * halo;
    float sd = smoothstep(0.99955, 0.99964, cs);
    vec3 sunc = mix(vec3(1.0, 0.70, 0.28), uDisc * 1.18, 0.36); // readable warm rim even on a pale noon sky
    c = mix(c, vec3(0.39, 0.26, 0.13), sd * (1.0 - smoothstep(0.99962, 0.99965, cs)));
    c = mix(c, sunc, smoothstep(0.99962, 0.99965, cs));
  }
  if (uMoonOn > 0.5) {${SKY_OLD ? `
    c += vec3(0.0);
    float md = smoothstep(0.99962, 0.99972, cm);
    c = mix(c, uMoon * (0.92 + 0.08 * h21(floor(d.xz * 4000.0))), md);` : `
    // #147 the moon: a sphere seen from the earth, lunar north toward the celestial pole, its near side (longitude 0 at the
    // map's centre) toward us, lit from the phase's sun (uMoonL), a faint earthshine on the dark part, a soft halo
    vec3 mD = normalize(uMoonD), off = d - mD * cm;
    float pa = max(length(dFdx(d)), length(dFdy(d))), rr = ${MOON_R.toFixed(6)};
    c += uMoon * uPhase * (0.03 * pow(max(cm, 0.0), 4000.0) + 0.006 * pow(max(cm, 0.0), 300.0)) * (1.0 - 0.7 * sunCov);
    float qr = length(off) / rr;
    if (cm > 0.0 && qr < 1.0 + 2.0 * pa / rr) {
      vec3 ncp = uCel[2], Up = normalize(ncp - dot(ncp, mD) * mD), Rt = cross(mD, Up);
      vec2 q = vec2(dot(off, Rt), dot(off, Up)) / rr; float q2 = min(dot(q, q), 1.0), zz = sqrt(1.0 - q2);
      vec3 N = q.x * Rt + q.y * Up - zz * mD;
      vec2 tuv = vec2(0.5 + atan(q.x, zz) / 6.2831853, 0.5 - asin(clamp(q.y, -1.0, 1.0)) / 3.14159265);
      vec3 alb = uTexOn.y > 0.5 ? textureLod(uMoonT, tuv, log2(max(256.0 * pa / rr, 1.0))).rgb * 1.98 : vec3(1.0); // 1.98: the map's mean to 1
      float lit = smoothstep(-0.03, 0.08, dot(N, normalize(uMoonL)));
      vec3 mc = uMoon * alb * (0.92 * lit + 0.012 * (1.0 - uPhase) * (1.0 - lit));
      float aa = 1.0 - smoothstep(1.0 - pa / rr, 1.0 + pa / rr, qr);
      c = mix(c, c * 0.8 * (1.0 - lit) + mc, aa * (1.0 - 0.75 * sunCov));
    }`}
  }
  o = vec4(toS(c), 1.0);
}`;
function inv4(m) {
  const a = m, o = new Float32Array(16);
  const b00 = a[0] * a[5] - a[1] * a[4], b01 = a[0] * a[6] - a[2] * a[4], b02 = a[0] * a[7] - a[3] * a[4], b03 = a[1] * a[6] - a[2] * a[5], b04 = a[1] * a[7] - a[3] * a[5], b05 = a[2] * a[7] - a[3] * a[6];
  const b06 = a[8] * a[13] - a[9] * a[12], b07 = a[8] * a[14] - a[10] * a[12], b08 = a[8] * a[15] - a[11] * a[12], b09 = a[9] * a[14] - a[10] * a[13], b10 = a[9] * a[15] - a[11] * a[13], b11 = a[10] * a[15] - a[11] * a[14];
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06; if (!det) return o; det = 1 / det;
  o[0] = (a[5] * b11 - a[6] * b10 + a[7] * b09) * det; o[1] = (a[2] * b10 - a[1] * b11 - a[3] * b09) * det; o[2] = (a[13] * b05 - a[14] * b04 + a[15] * b03) * det; o[3] = (a[10] * b04 - a[9] * b05 - a[11] * b03) * det;
  o[4] = (a[6] * b08 - a[4] * b11 - a[7] * b07) * det; o[5] = (a[0] * b11 - a[2] * b08 + a[3] * b07) * det; o[6] = (a[14] * b02 - a[12] * b05 - a[15] * b01) * det; o[7] = (a[8] * b05 - a[10] * b02 + a[11] * b01) * det;
  o[8] = (a[4] * b10 - a[5] * b08 + a[7] * b06) * det; o[9] = (a[1] * b08 - a[0] * b10 - a[3] * b06) * det; o[10] = (a[12] * b04 - a[13] * b02 + a[15] * b00) * det; o[11] = (a[9] * b02 - a[8] * b04 - a[11] * b00) * det;
  o[12] = (a[5] * b07 - a[4] * b09 - a[6] * b06) * det; o[13] = (a[0] * b09 - a[1] * b07 + a[2] * b06) * det; o[14] = (a[13] * b01 - a[12] * b03 - a[14] * b00) * det; o[15] = (a[8] * b03 - a[9] * b01 + a[10] * b00) * det;
  return o;
}
// #147 the stars: the Yale Bright Star Catalogue to V 6.0 (5080 stars, assets/sky/stars.bin: RA, Dec in radians, V, B-V),
// one draw of soft points after the dome and before the scene (so everything in front hides them), additive. Turned by
// uCel; brightness by magnitude (peak 0.5 linear at V 0, 0.1 at 3, 0.01 at 6, bigger for brighter); colour from B-V;
// the air mass X = 1 / sin(alt) (from 0.05) dims (exp(-0.2 (X - 1))) and reddens them toward the horizon and drives the
// scintillation (amplitude ~ X^1.5, each star its own phase and rate: steady overhead); the dome's clouds (the same
// noise, worked out per star) hide them, and a bright moon that is up washes out the faint ones.
const STAR_VS = `#version 300 es
layout(location=0) in vec4 aS;
uniform mat4 uVP; uniform mat3 uCel; uniform vec3 uZ; uniform float uNight, uT, uPxK, uMoonK, uCov, uStk; uniform vec2 uDrift;
out vec3 vC; out float vSig, vSize;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
void main() {
  vec3 d = uCel * vec3(cos(aS.y) * cos(aS.x), cos(aS.y) * sin(aS.x), sin(aS.y));
  vec4 cp = uVP * vec4(d, 0.0);
  vSize = 0.0; vSig = 1.0; vC = vec3(0.0);
  if (d.y < 0.0 || cp.w <= 0.0 || uNight <= 0.0) { gl_Position = vec4(2.0, 2.0, 0.0, 1.0); gl_PointSize = 1.0; return; }
  gl_Position = vec4(cp.xy, uZ.x * cp.w, cp.w);
  float m = aS.z, bv = aS.w, X = 1.0 / max(d.y, 0.05), id = float(gl_VertexID);
  float peak = min(pow(10.0, m < 3.0 ? -0.30103 - 0.233 * m : -1.0 - (m - 3.0) / 3.0), 1.0);
  float sig = mix(1.3, 0.45, clamp((m + 1.5) / 7.5, 0.0, 1.0)) * uPxK;
  float amp = min(0.05 * pow(X, 1.5), 0.6);
  float tw = 1.0 + amp * (0.6 * sin(uT * (4.0 + 5.0 * h21(vec2(id, 1.3))) + 6.2831853 * h21(vec2(id, 2.7)))
    + 0.4 * sin(uT * (9.0 + 9.0 * h21(vec2(id, 4.1))) + 6.2831853 * h21(vec2(id, 5.9))));
  vec3 col = bv < 0.0 ? mix(vec3(0.66, 0.76, 1.0), vec3(0.82, 0.87, 1.0), clamp(bv / 0.3 + 1.0, 0.0, 1.0))
    : bv < 0.6 ? mix(vec3(0.82, 0.87, 1.0), vec3(1.0, 0.96, 0.88), bv / 0.6)
    : bv < 1.4 ? mix(vec3(1.0, 0.96, 0.88), vec3(1.0, 0.78, 0.55), (bv - 0.6) / 0.8) : vec3(1.0, 0.7, 0.45);
  col = mix(vec3(1.0), col, 0.75) * mix(vec3(1.0), vec3(1.0, 0.82, 0.62), 1.0 - exp(-0.12 * (X - 1.0)));
  // the dome's clouds at this direction (SKY_FS), as an opacity
  float y = d.y, al;
  if (uCov >= 0.0) {
    vec2 cq = d.xz / (y + 0.12) * 0.9 - uDrift;
    float n = fbm(cq + 0.3 * vec2(fbm(cq * 0.7 + 5.0), fbm(cq * 0.7 + 9.0)));
    float th = mix(0.8, 0.16, uCov);
    al = smoothstep(th, th + 0.14 + 0.12 * uCov, n) * mix(0.5, 0.95, uCov) * mix(0.55, 1.0, smoothstep(0.0, 0.12, y));
  } else {
    vec2 cq = d.xz / (0.35 + y) * 1.6 - uDrift;
    float n = fbm(cq + 0.25 * vec2(fbm(cq * 0.7 + 5.0), fbm(cq * 0.7 + 9.0)));
    al = smoothstep(0.52, 0.8, n) * 0.5;
  }
  vC = col * peak * tw * exp(-0.2 * (X - 1.0)) * uNight * (1.0 - al) * (1.0 - uStk) * (1.0 - 0.75 * uMoonK * smoothstep(3.0, 6.0, m));
  vSig = sig; vSize = ceil(sig * 3.0) * 2.0 + 1.0; gl_PointSize = vSize;
}`;
const STAR_FS = `#version 300 es
precision highp float;
in vec3 vC; in float vSig, vSize; out vec4 o;
vec3 toS(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, 0.0), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  vec2 p = (gl_PointCoord - 0.5) * vSize;
  o = vec4(toS(vC * exp(-dot(p, p) / (2.0 * vSig * vSig))), 1.0);
}`;
function mkStars(gl) {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error("stars: " + gl.getShaderInfoLog(o)); return o; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, STAR_VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, STAR_FS)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("stars link: " + gl.getProgramInfoLog(p));
  const U = {}; for (const n of ["uVP", "uCel", "uZ", "uNight", "uT", "uPxK", "uMoonK", "uCov", "uStk", "uDrift"]) U[n] = gl.getUniformLocation(p, n);
  const st = { p, U, vao: gl.createVertexArray(), n: 0 };
  fetch("assets/sky/stars.bin?v=0.13.1").then((r) => { if (!r.ok) throw new Error("stars.bin " + r.status); return r.arrayBuffer(); }).then((ab) => {
    const f = new Float32Array(ab); gl.bindVertexArray(st.vao);
    const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, f, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null);
    st.n = f.length / 4; (globalThis.__oceanNightSky ||= {}).stars = st.n;
  }).catch((e) => console.warn("stars not loaded:", e && e.message));
  return st;
}
function drawStars(gl, vp, s, ns, T, w) {
  const st = sky.stars; if (!st.n) return;
  gl.useProgram(st.p); gl.bindVertexArray(st.vao); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
  gl.uniformMatrix4fv(st.U.uVP, false, vp); gl.uniformMatrix3fv(st.U.uCel, false, ns.cel);
  if (revzOf(gl)) gl.uniform3f(st.U.uZ, 0.0001, 1, 0); else gl.uniform3f(st.U.uZ, 0.9999, -1, 1);
  gl.uniform1f(st.U.uNight, s.stars); gl.uniform1f(st.U.uT, T % 10000); gl.uniform1f(st.U.uMoonK, ns.moonK);
  gl.uniform1f(st.U.uPxK, Math.min(2.5, Math.max(1, gl.drawingBufferHeight / 800)));
  gl.uniform1f(st.U.uCov, Number.isFinite(s.cloudCover) ? s.cloudCover : -1); gl.uniform1f(st.U.uStk, Math.min(1, Math.max(0, +s.storm || 0)));
  gl.uniform2f(st.U.uDrift, w[0] * T, w[1] * T);
  gl.drawArrays(gl.POINTS, 0, st.n);
  gl.disable(gl.BLEND); gl.useProgram(sky.p); gl.bindVertexArray(sky.vao);
}
let sky = null;
function mk(gl) {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error("sky: " + gl.getShaderInfoLog(o)); return o; };
  const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, SKY_VS)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, SKY_FS)); gl.linkProgram(p);
  const U = {}; for (const n of ["uZ", "uInv", "uZen", "uHor", "uDisc", "uMoon", "uSunD", "uMoonD", "uStars", "uSunOn", "uMoonOn", "uT", "uAsp", "uDrift", "uLens", "uCov", "uStk",
    "uMW", "uMoonT", "uCel", "uMoonL", "uPhase", "uMoonK", "uTexOn"]) U[n] = gl.getUniformLocation(p, n);
  const o = { p, U, vao: gl.createVertexArray(), mw: null, moon: null, stars: null };
  if (!SKY_OLD) {
    gl.useProgram(p); gl.uniform1i(U.uMW, MW_UNIT); gl.uniform1i(U.uMoonT, MOON_UNIT);
    // #147 the Milky Way (linear data, sqrt-encoded) and the moon (sRGB colour): mipmapped, loaded in the background
    const tex = (url, fmt, unit, wrapS, key) => fetch(url).then((r) => { if (!r.ok) throw new Error(url + " " + r.status); return r.blob(); })
      .then((b) => createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" })).then((img) => {
        const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, t);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texImage2D(gl.TEXTURE_2D, 0, fmt, gl.RGBA, gl.UNSIGNED_BYTE, img); if (img.close) img.close();
        gl.generateMipmap(gl.TEXTURE_2D);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrapS); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); o[key] = t; (globalThis.__oceanNightSky ||= {})[key] = true;
      }).catch((e) => console.warn("night sky texture not loaded:", e && e.message));
    tex("assets/sky/mw-2048.webp?v=0.13.1", gl.RGBA8, MW_UNIT, gl.REPEAT, "mw");
    tex("assets/sky/moon-1024.webp?v=0.13.1", gl.SRGB8_ALPHA8, MOON_UNIT, gl.REPEAT, "moon");
    if (!STARS_OLD) o.stars = mkStars(gl);
  }
  return o;
}
const SKY_OFF = typeof location !== "undefined" && new URLSearchParams(location.search).get("dome") === "0";
// #90 ?sunlens=0: the v30.25 crisp disc with its dark rim, and no lens pass
const LENS_ON = !(typeof location !== "undefined" && new URLSearchParams(location.search).get("sunlens") === "0");
// #93 ?sunrays=old: #90's ten thin spikes and its larger core; by default six soft tapering rays (and six faint short ones)
const RAYS_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("sunrays") === "old";
const CORE = RAYS_OLD ? 1 : 0.55; // the white core's radius against the #90 disc (DISC_R): the occlusion taps follow it
const NODISC = typeof location !== "undefined" && new URLSearchParams(location.search).has("nodisc");
// Draw the dome over the cleared frame (before the sea). Returns false when it did not draw.
export function drawSkyDome(gl, vp) {
  const s = globalThis.__oceanSky; if (!s || SKY_OFF || !(gl instanceof WebGL2RenderingContext)) return false;
  if (!sky) sky = mk(gl);
  const dt = gl.isEnabled(gl.DEPTH_TEST), bl = gl.isEnabled(gl.BLEND);
  gl.disable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(false);
  gl.useProgram(sky.p); gl.bindVertexArray(sky.vao);
  gl.uniformMatrix4fv(sky.U.uInv, false, inv4(vp));
  if (revzOf(gl)) gl.uniform3f(sky.U.uZ, 0.0001, 1, 0); else gl.uniform3f(sky.U.uZ, 0.9999, -1, 1);
  gl.uniform3fv(sky.U.uZen, s.zen); gl.uniform3fv(sky.U.uHor, s.hor); gl.uniform3fv(sky.U.uDisc, s.disc); gl.uniform3fv(sky.U.uMoon, s.moonDisc);
  const d = s.dirs || { sun: [0.4, 0.9, 0.2], moon: [-0.4, -0.9, -0.2] };
  gl.uniform3fv(sky.U.uSunD, d.sun); gl.uniform3fv(sky.U.uMoonD, d.moon); gl.uniform1f(sky.U.uStars, s.stars);
  gl.uniform1f(sky.U.uSunOn, (d.sunOn ?? (d.sun[1] > -0.05 ? 1 : 0)) * (NODISC ? 0 : 1)); gl.uniform1f(sky.U.uMoonOn, d.moonOn ?? (d.moon[1] > -0.05 ? 1 : 0));
   
  const T = (typeof performance !== "undefined" ? performance.now() : 0) / 1000; gl.uniform1f(sky.U.uT, T);
  const vw = gl.drawingBufferWidth, vh = gl.drawingBufferHeight; gl.uniform1f(sky.U.uAsp, vh ? vw / vh : 1.6);
  const w = s.wind || [0.004, 0.0015]; gl.uniform2f(sky.U.uDrift, w[0] * T, w[1] * T);
  gl.uniform1f(sky.U.uLens, LENS_ON ? (RAYS_OLD ? 1 : 2) : 0);
  gl.uniform1f(sky.U.uCov, Number.isFinite(s.cloudCover) ? s.cloudCover : -1); // #105 (-1: the 0.10 clouds)
  gl.uniform1f(sky.U.uStk, Math.min(1, Math.max(0, +s.storm || 0)));
  const ns = s.nightSky;
  if (!SKY_OLD) { // #147
    gl.activeTexture(gl.TEXTURE0 + MW_UNIT); gl.bindTexture(gl.TEXTURE_2D, sky.mw);
    gl.activeTexture(gl.TEXTURE0 + MOON_UNIT); gl.bindTexture(gl.TEXTURE_2D, sky.moon); gl.activeTexture(gl.TEXTURE0);
    gl.uniform2f(sky.U.uTexOn, sky.mw ? 1 : 0, sky.moon ? 1 : 0);
    gl.uniformMatrix3fv(sky.U.uCel, false, ns ? ns.cel : [1, 0, 0, 0, 1, 0, 0, 0, 1]);
    gl.uniform3fv(sky.U.uMoonL, ns ? ns.moonL : d.sun); gl.uniform1f(sky.U.uPhase, ns ? ns.phase : 1); gl.uniform1f(sky.U.uMoonK, ns ? ns.moonK : 0);
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (sky.stars && ns && s.stars > 0) drawStars(gl, vp, s, ns, T, w);
  gl.depthMask(true); if (dt) gl.enable(gl.DEPTH_TEST); if (bl) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
  return true;
}
// Per-frame uniforms on a sea/block program (looked up once per program).
const cache = new WeakMap();
export function setV23Uniforms(gl, program, state) {
  let L = cache.get(program);
  if (!L) { L = {}; for (const n of ["uSkyHorM", "uSkyZenM", "uGlitM", "uBedS", "uRip", "uRipP", "uSunC", "uWarm", "uClarK", "uStorm", "uWk", "uWkA", "uWkN", "uGlintD"]) L[n] = gl.getUniformLocation(program, n); cache.set(program, L); }
  const s = globalThis.__oceanSky;
  if (L.uSkyHorM) gl.uniform3fv(L.uSkyHorM, s ? s.reflHor : [1, 1, 1]);
  if (L.uSkyZenM) gl.uniform3fv(L.uSkyZenM, s ? s.reflZen : [1, 1, 1]);
  if (L.uGlitM) gl.uniform3fv(L.uGlitM, s ? s.glit : [1, 1, 1]);
  if (L.uBedS) gl.uniform1f(L.uBedS, state.size || 250);
  if (L.uStorm) gl.uniform1f(L.uStorm, s ? Math.min(1, Math.max(0, +s.storm || 0)) : 0); // #11 the storm sky (sky.js); #105 continuous 0-1
  // #89 the glitter's light: the body the dome draws (the geometric sun by day, the moon by night), not the shading light
  if (L.uGlintD) { const d = s && s.dirs; if (d && d.distant !== false) gl.uniform3fv(L.uGlintD, s.night ? d.moon : d.sun); else gl.uniform3f(L.uGlintD, 0, 0, 0); } // 0: the shading light (?sunarc=screen pins the disc to the screen)
  if (L.uSunC) gl.uniform3fv(L.uSunC, s && s.sunC ? s.sunC : [1, 1, 1]);
  if (L.uWarm) gl.uniform4fv(L.uWarm, s && s.warm ? s.warm : [1, 1, 1, 0]);
  clarK = 22.3024 / Math.min(40, Math.max(3, state.clarity ?? 22.3024)); if (L.uClarK) gl.uniform1f(L.uClarK, clarK);
  // #67 (34.34) the ship's Kelvin wake (shipFx.js): the bow's track, its amplitudes, and how many points (0: none)
  if (L.uWkN) { const w = globalThis.__oceanShipWake; gl.uniform1f(L.uWkN, w ? w.n : 0); if (w) { gl.uniform4fv(L.uWk, w.pack); gl.uniform1fv(L.uWkA, w.amp); } }
  if (L.uRip) { setRippleScale(state.size || 250); const r = rippleUniforms(state.fx ? state.fx.t : 0); gl.uniform4fv(L.uRip, r.pack); gl.uniform4f(L.uRipP, r.p[0], r.p[1], r.p[2], r.p[3]); }
}
let clarK = 1;
export function setBedOnly(gl, program, size) { let L = cache.get(program); if (!L) { L = { uBedS: gl.getUniformLocation(program, "uBedS"), uClarK: gl.getUniformLocation(program, "uClarK"), uStorm: gl.getUniformLocation(program, "uStorm") }; cache.set(program, L); } if (L.uBedS) gl.uniform1f(L.uBedS, size || 250); if (L.uClarK) gl.uniform1f(L.uClarK, clarK); if (L.uStorm) { const s = globalThis.__oceanSky; gl.uniform1f(L.uStorm, s ? Math.min(1, Math.max(0, +s.storm || 0)) : 0); } }

// #90 the lens sun: a screen-space pass after the scene (additive, no depth write, a quad round the sun and one per ghost): bloom, thin diffraction spikes, faint
// coloured ghosts reflected through the screen centre and a halo ring, over the dome's white core. It shows only what of
// the sun is seen: the horizon (fades as it dips), anything in front of it (occlusion queries on a 3 x 3 patch of the
// disc against the scene depth, read a frame or two late and eased) and cloud (the dome's own cloud cover at the sun,
// worked out once in the vertex shader). ?sunlens=0: none of it (and the dome keeps the old disc).
const GHOSTS = `float gT(int i) { return i == 0 ? -0.35 : i == 1 ? -0.7 : i == 2 ? -1.15 : i == 3 ? 0.42 : -1.6; }
float gR(int i) { return i == 0 ? 1.6 : i == 1 ? 3.2 : i == 2 ? 1.1 : i == 3 ? 2.2 : 4.5; }
vec3 gC(int i) { return i == 0 ? vec3(0.5, 0.75, 0.4) : i == 1 ? vec3(0.65, 0.45, 0.9) : i == 2 ? vec3(0.95, 0.6, 0.3) : i == 3 ? vec3(0.35, 0.6, 0.95) : vec3(0.6, 0.85, 0.75); }`;
const LENS_VS = `#version 300 es
uniform vec3 uSunD; uniform vec2 uDrift, uS; uniform float uAsp, uR, uRays;
out vec2 vQ; flat out float vCov; flat out int vI;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * vn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
${GHOSTS}
void main() {
  // instance 0: a quad round the sun (bloom, spikes, halo); 1..5: one round each ghost. Aspect-corrected ndc (x * asp).
  int v = gl_VertexID; vec2 c = vec2(v == 1 || v == 2 || v == 4 ? 1.0 : -1.0, v == 2 || v == 4 || v == 5 ? 1.0 : -1.0);
  vec2 s = vec2(uS.x * uAsp, uS.y), ctr = s; float h = (uRays > 0.5 ? 13.0 : 10.0) * uR; // #93 room for the long soft rays and their wings
  if (gl_InstanceID > 0) { int g = gl_InstanceID - 1; ctr = s * gT(g); h = 1.05 * uR * gR(g); }
  vQ = ctr + c * h; vI = gl_InstanceID;
  vec3 d = normalize(uSunD); vec2 cp = d.xz / (0.35 + abs(d.y)) * 1.6 - uDrift; // the dome's clouds (SKY_FS)
  float n = fbm(cp + 0.25 * vec2(fbm(cp * 0.7 + 5.0), fbm(cp * 0.7 + 9.0)));
  vCov = smoothstep(0.52, 0.8, n) * (0.55 + 0.45 * smoothstep(-0.9, -0.2, d.y));
  gl_Position = vec4(vQ.x / uAsp, vQ.y, 0.5, 1.0);
}`;
const LENS_FS = `#version 300 es
precision highp float;
in vec2 vQ; flat in float vCov; flat in int vI; out vec4 o;
uniform vec2 uS; uniform float uAsp, uR, uK, uPx, uRays, uT, uClar; uniform vec3 uCol;
float h1(float x) { return fract(sin(x * 91.7) * 43758.5453); }
${GHOSTS}
void main() {
  float k = uK * (1.0 - 0.85 * vCov);
  vec2 s = vec2(uS.x * uAsp, uS.y);
  vec3 col = vec3(0.0);
  if (vI == 0) {
    vec2 dv = vQ - s; float r = length(dv), x = r / uR;
    // bloom: inverse-power falloff, white near the core, the sun's colour further out (eased to 0 at the quad's edge)
    float bl = 0.38 * pow(1.0 + 0.9 * max(x - 0.8, 0.0), -2.4) * (1.0 - smoothstep(7.0, 10.0, x));
    col += mix(uCol, vec3(1.0), 0.6 * exp(-0.4 * max(x - 1.0, 0.0))) * bl;
    if (uRays < 0.5) { // #90 (?sunrays=old) diffraction spikes: 10 thin rays, ~1 px wide, of slightly different lengths
      float th = atan(dv.y, dv.x) / 6.2831853 * 10.0 + 0.13, id = floor(th + 0.5);
      float px = abs(th - id) * 6.2831853 / 10.0 * r;
      float len = uR * mix(1.8, 3.6, h1(mod(id, 10.0) + 1.0));
      col += mix(vec3(1.0), uCol, 0.35) * 0.22 * exp(-pow(px / (1.0 * uPx), 2.0)) * exp(-pow(max(r - uR, 0.0) / len, 2.0)) * smoothstep(0.8, 1.3, x);
    } else { // #93 soft rays: six broad main rays at two alternating lengths and six faint short ones between, fixed
      // angles (no rotation), over a six-lobed starburst glow. Each ray is a gaussian across (a narrow body and a much
      // wider, fainter wing), wide at the root so the six merge into one glow round the core, tapering and fading
      // gently (no ends); the main ones carry a faint lens fringe (magenta to one side, violet-cyan to the other).
      // Length and strength follow uClar (elevation, haze, occlusion) and the cloud at the sun; a slight shimmer.
      float cl = uClar * (1.0 - vCov) * (1.0 - vCov), Ls = mix(0.3, 1.0, cl), Is = mix(0.35, 1.0, cl);
      vec3 rc = mix(vec3(1.0), uCol, 0.3);
      float a0 = -0.37 * 6.2831853 / 12.0, th = atan(dv.y, dv.x) - a0;
      float lobe = 0.5 + 0.5 * cos(6.0 * th); lobe *= lobe;
      col += mix(uCol, vec3(1.0), 0.5 * exp(-0.5 * max(x - 0.55, 0.0))) * 0.12 * Is * (0.75 + 0.25 * lobe)
        * exp(-max(x - 0.55, 0.0) / (1.6 + 1.2 * Ls)) * (1.0 - smoothstep(7.0, 11.0, x));
      for (int i = 0; i < 12; i++) {
        float j = float(i), an = a0 + j * 6.2831853 / 12.0; vec2 dir = vec2(cos(an), sin(an));
        float al = dot(dv, dir); if (al <= 0.0) continue;
        float pd = (dv.x * dir.y - dv.y * dir.x) / uPx; // signed pixels across the ray
        bool mainR = mod(j, 2.0) < 0.5, longR = mod(j, 4.0) < 0.5;
        float sh = 1.0 + 0.07 * sin(uT * 1.9 + j * 2.7) + 0.04 * sin(uT * 3.3 + j * 1.3);
        float L = uR * (mainR ? (longR ? 11.0 : 6.5) : 3.2) * Ls * (1.0 + 0.04 * sin(uT * 1.1 + j * 4.1));
        float t = clamp((al - 0.35 * uR) / L, 0.0, 1.0), fall = pow(1.0 - t, 0.9) * smoothstep(0.2 * uR, 2.2 * uR, al);
        float w = (mainR ? 14.0 : 5.0) * (0.6 + 0.4 * Ls) * (1.0 - 0.8 * t) + 1.0; // tapers (px)
        float a = (mainR ? 0.31 : 0.06) * Is * sh * fall, q = pd / w;
        col += rc * a * (exp(-q * q) + 0.35 * exp(-q * q / 16.0));
        if (mainR) { float qm = (q - 1.1) / 1.3, qc = (q + 1.1) / 1.3; col += a * 0.3 * (vec3(1.0, 0.35, 0.8) * exp(-qm * qm) + vec3(0.4, 0.6, 1.0) * exp(-qc * qc)); }
      }
    }
    // halo ring
    col += vec3(0.55, 0.6, 0.75) * 0.025 * exp(-pow((r - 7.0 * uR) / (1.0 * uR), 2.0));
  } else { // a ghost on the axis through the screen centre (a reflection of the sun in the lens elements)
    int g = vI - 1; float dg = length(vQ - s * gT(g)) / (uR * gR(g));
    col = gC(g) * (0.03 * (1.0 - smoothstep(0.75, 1.0, dg)) + 0.03 * exp(-pow((dg - 0.93) / 0.07, 2.0)));
  }
  o = vec4(col * k, 1.0);
}`;
const OCC_VS = `#version 300 es
uniform vec3 uC; uniform vec2 uH; // centre ndc (x, y, depth), half size ndc
void main() { vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) - 1.0; gl_Position = vec4(uC.xy + p * uH, uC.z, 1.0); }`;
const OCC_FS = `#version 300 es
precision mediump float; out vec4 o; void main() { o = vec4(0.0); }`;
let lens = null;
function mkLens(gl) {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error("lens: " + gl.getShaderInfoLog(o)); return o; };
  const prog = (v, f, names) => { const p = gl.createProgram(); gl.attachShader(p, sh(gl.VERTEX_SHADER, v)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, f)); gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error("lens link: " + gl.getProgramInfoLog(p)); const U = {}; for (const n of names) U[n] = gl.getUniformLocation(p, n); return { p, U }; };
  return { L: prog(LENS_VS, LENS_FS, ["uSunD", "uDrift", "uS", "uAsp", "uR", "uK", "uPx", "uCol", "uRays", "uT", "uClar"]), O: prog(OCC_VS, OCC_FS, ["uC", "uH"]), vao: gl.createVertexArray(), q: [], vis: 0, t: 0 };
}
const TAPS = [-0.6, 0, 0.6]; // a 3 x 3 patch of points on the disc, each a ~3 px triangle
const DISC_R = Math.acos(0.9996); // the dome disc's angular radius (SKY_FS: smoothstep(0.99955, 0.99965, cs))
export function drawSunLens(gl) {
  const s = globalThis.__oceanSky, V = globalThis.__oceanView;
  if (!LENS_ON || NODISC || !s || (+s.storm || 0) >= 0.6 || !V || !V.vp || !(gl instanceof WebGL2RenderingContext) || (globalThis.__oceanUW && globalThis.__oceanUW.under)) { globalThis.__oceanLens = null; return; }
  const d = s.dirs; if (!d || !d.sunOn) { if (lens) lens.vis = 0; globalThis.__oceanLens = { on: false }; return; }
  if (!lens) { try { lens = mkLens(gl); } catch (e) { globalThis.__oceanLensErr = String(e.message || e); globalThis.__oceanLens = null; return; } }
  const m = V.vp, sd = d.sun, cw = m[3] * sd[0] + m[7] * sd[1] + m[11] * sd[2];
  const now = performance.now(), dt = lens.t ? Math.min(0.2, (now - lens.t) / 1000) : 0; lens.t = now;
  const rz = !!revzOf(gl);
  // collect last frames' queries (in order), then the target visibility is the share of taps that drew
  let seen = null;
  while (lens.q.length && gl.getQueryParameter(lens.q[0].qs[lens.q[0].qs.length - 1], gl.QUERY_RESULT_AVAILABLE)) {
    const f = lens.q.shift(); let n = 0; for (const qq of f.qs) { if (gl.getQueryParameter(qq, gl.QUERY_RESULT)) n++; gl.deleteQuery(qq); } seen = f.n ? n / f.n : 0;
  }
  if (lens.q.length > 4) { for (const f of lens.q.splice(0, lens.q.length - 4)) for (const qq of f.qs) gl.deleteQuery(qq); }
  // ?sunarc=screen pins the disc to a screen arc (its direction can point under the horizon): fade by the clock's sun there
  const el = d.distant === false ? (s.e || 0) * Math.PI / 180 : Math.asin(Math.max(-1, Math.min(1, sd[1] / (Math.hypot(...sd) || 1))));
  const horizon = Math.min(1, Math.max(0, (el + 0.006) / 0.03)); // gone as the disc's centre dips 0.3 deg under
  let ndc = null;
  if (cw > 1e-6) ndc = [(m[0] * sd[0] + m[4] * sd[1] + m[8] * sd[2]) / cw, (m[1] * sd[0] + m[5] * sd[1] + m[9] * sd[2]) / cw];
  const W = gl.drawingBufferWidth, H = gl.drawingBufferHeight, asp = H ? W / H : 1.6;
  // the disc's radius in ndc-y units: the projected offset of a direction DISC_R off the sun
  let R = 0.02;
  if (ndc) { const up = [sd[0] * Math.cos(DISC_R), sd[1] * Math.cos(DISC_R) + Math.sin(DISC_R), sd[2] * Math.cos(DISC_R)]; const w2 = m[3] * up[0] + m[7] * up[1] + m[11] * up[2];
    if (w2 > 1e-6) { const x2 = (m[0] * up[0] + m[4] * up[1] + m[8] * up[2]) / w2, y2 = (m[1] * up[0] + m[5] * up[1] + m[9] * up[2]) / w2; R = Math.max(0.003, Math.hypot((x2 - ndc[0]) * asp, y2 - ndc[1])); } }
  const onScreen = ndc && Math.abs(ndc[0]) < 1 + R && Math.abs(ndc[1]) < 1 + R;
  const tgt = onScreen && horizon > 0 ? (seen === null ? lens.vis : seen) : 0;
  if (seen !== null || !onScreen) lens.vis += (tgt - lens.vis) * (dt ? 1 - Math.exp(-dt / 0.08) : 1);
  const prevP = gl.getParameter(gl.CURRENT_PROGRAM), prevV = gl.getParameter(gl.VERTEX_ARRAY_BINDING);
  const dtOn = gl.isEnabled(gl.DEPTH_TEST), blOn = gl.isEnabled(gl.BLEND), cfOn = gl.isEnabled(gl.CULL_FACE), dfn = gl.getParameter(gl.DEPTH_FUNC);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null); // the scene's target (the reversed-Z offscreen one when it is on)
  gl.viewport(0, 0, W, H); gl.disable(gl.CULL_FACE); gl.bindVertexArray(lens.vao); gl.depthMask(false);
  if (onScreen && horizon > 0) { // this frame's queries: a 3 x 3 patch of the disc at the far plane, depth tested
    if (rz) reversedDepth(gl); // the scene's own clip depth (a pass may have left the light's standard one)
    gl.useProgram(lens.O.p); gl.enable(gl.DEPTH_TEST); gl.depthFunc(rz ? gl.GREATER : gl.LESS); gl.colorMask(false, false, false, false);
    const z = rz ? 1e-7 : 1 - 1e-6, hx = 6 / W, hy = 6 / H, qs = [];
    gl.uniform2f(lens.O.U.uH, hx, hy);
    for (const a of TAPS) for (const b of TAPS) { const qq = gl.createQuery(); gl.beginQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE, qq); gl.uniform3f(lens.O.U.uC, ndc[0] + a * CORE * R / asp, ndc[1] + b * CORE * R, z); gl.drawArrays(gl.TRIANGLES, 0, 3); gl.endQuery(gl.ANY_SAMPLES_PASSED_CONSERVATIVE); qs.push(qq); }
    lens.q.push({ qs, n: qs.length });
    gl.colorMask(true, true, true, true);
  }
  const k = lens.vis * horizon * (0.65 + 0.35 * Math.min(1, Math.max(0, el / 0.17)));
  if (k > 0.002 && ndc) {
    gl.useProgram(lens.L.p); gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE);
    const T = now / 1000, w = s.wind || [0.004, 0.0015], disc = s.disc || [1, 1, 1];
    gl.uniform3fv(lens.L.U.uSunD, sd); gl.uniform2f(lens.L.U.uDrift, w[0] * T, w[1] * T);
    gl.uniform2f(lens.L.U.uS, ndc[0], ndc[1]); gl.uniform1f(lens.L.U.uAsp, asp); gl.uniform1f(lens.L.U.uR, R); gl.uniform1f(lens.L.U.uK, k); gl.uniform1f(lens.L.U.uPx, 2 / H);
    const mx = Math.max(...disc, 1e-4); gl.uniform3f(lens.L.U.uCol, ...disc.map((v) => Math.pow(v / mx, 1 / 2.2)));
    // #93 the rays' clarity: the visible share of the disc, the air mass (a low sun is short-rayed) and the haze its
    // reddening shows (a warm, saturated disc colour); cloud is added in the shader
    const sat = Math.min(...disc) / mx, clar = lens.vis * (0.2 + 0.8 * Math.min(1, Math.max(0, el / 0.45)) ** 0.7) * (0.55 + 0.45 * sat);
    gl.uniform1f(lens.L.U.uRays, RAYS_OLD ? 0 : 1); gl.uniform1f(lens.L.U.uT, T % 1000); gl.uniform1f(lens.L.U.uClar, clar); lens.clar = +clar.toFixed(3);
    gl.drawArraysInstanced(gl.TRIANGLES, 0, 6, 6); // the sun's quad and five ghost quads: only the pixels they touch
  }
  gl.depthMask(true); gl.depthFunc(dfn); if (dtOn) gl.enable(gl.DEPTH_TEST); else gl.disable(gl.DEPTH_TEST); if (blOn) gl.enable(gl.BLEND); else gl.disable(gl.BLEND); if (cfOn) gl.enable(gl.CULL_FACE);
  gl.useProgram(prevP); gl.bindVertexArray(prevV);
  globalThis.__oceanLens = { on: true, vis: +lens.vis.toFixed(3), seen, horizon: +horizon.toFixed(3), k: +k.toFixed(3), ndc: ndc && ndc.map((v) => +v.toFixed(4)), R: +R.toFixed(4), onScreen: !!onScreen, rays: RAYS_OLD ? "old" : "soft", clar: lens.clar };
}
