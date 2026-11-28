// v32-realism fix 4: light shafts as a volume, seen through the sea surface.
//
// The older term (shaftScatter in view.js, issues #14 / #23 / #29) scales the water body's own colour by
// the beams' relative focus, so from above it can only ever be a faint ripple on the upwelling: with the
// sun behind the eye it is right to be faint, but looking toward the sun it stayed just as faint, and the
// shafts read as stripes on the cut wall and little else. This is the single scatter itself, in the same
// reflectance units as the body (R = pi L / E): along the refracted view ray, each sample adds
//   b * p_HG(cos theta) * (focus excess) * exp(-Kd z) * exp(-c t) dt
// with b the particle scattering (b ~ bb / SV_BBF, Petzold's ~1.8% backscatter fraction), the Henyey-
// Greenstein phase at g = SV_G (0.8, seawater's forward peak) between the refracted sun Rf and the way to
// the eye, the sun left at that depth (exp(-Kd z)), the view path's beam attenuation (c ~ SV_C x Kd), and
// the focus excess: the baked shaft field (fftSea.js SHAFT_FS) at the sample's own bent exit point
// (shaftExit, light.js), its positive side only, so only the beams are added (the even in-scatter is
// already the body's) and nothing is ever subtracted. Each sample also carries the sun shadow map
// (shadowFactorFast), so a hull or the island's shadow is a dark shaft through the lit ones.
// Strongest looking toward the sun (forward scatter), faint looking straight down with the sun behind
// (back scatter, ~25x less at g 0.8), as real shafts are. SV_N (6) samples, placed by equal shares of the view
// path's extinction (as shaftScatter) and jittered per pixel (interleaved gradient noise) so the few
// samples do not band. ?shaftvol=0 turns it off; ?shaftvolk= scales it; ?shaftvolg= tries another g.
const q = (name) => (typeof location !== "undefined" ? new URLSearchParams(location.search).get(name) : null);
const num = (name, def, lo, hi) => { const v = Number(q(name)); return q(name) !== null && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
export const SHAFT_VOL_ON = q("shaftvol") !== "0";
export function shaftVolGlsl() {
  if (!SHAFT_VOL_ON) return "#define SHAFT_VOL 0\n";
  return `#define SHAFT_VOL 1
#define SV_N 6
#define SV_K ${num("shaftvolk", 10.0, 0, 500).toFixed(3)}
#define SV_G ${num("shaftvolg", 0.8, 0, 0.95).toFixed(3)}
#define SV_BBF 0.018
#define SV_C 3.0
// Field excess gain: the bake is soft-compressed to about -0.5..1 (fftSea.js); a beam's core is a few
// times the mean light in it.
#define SV_FOCUS 2.5
// The beam's colour. Per channel (b from bb, the sun and view paths from Kd) the added light came out
// (0.17, 0.40, 0.31)-weighted: green over blue with the near-surface red not yet absorbed, an olive /
// yellow-brown fringe on the beams over blue water. The sum is taken on green alone and given one
// blue-green-white tint (the sunlit water's own colour, never warmer than the water it lights).
#define SV_TINT vec3(0.5, 0.88, 1.0)
float svHG(float c) {
  float g = SV_G, g2 = g * g;
  return 0.0795775 * (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5);   // 1 / (4 pi) normalised
}
// p0: the surface point, dr: the refracted view ray (down), len: metres to the bed along it, Kd: diffuse
// attenuation, dBed: the bed's depth under p0. Returns reflectance (rgb, SV_TINT), before the sun colour.
vec3 shaftVol(vec3 p0, vec3 dr, float len, vec3 Kd, vec3 bb, float dBed) {
  if (uCausDay < 0.01 || (uBisect > 0.5 && uBisect < 1.5)) return vec3(0.0);
  vec3 Ls = normalize(causSunDir());
  vec3 Rf = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) return vec3(0.0);
  float b = bb.g / SV_BBF;
  float ph = svHG(dot(Rf, -dr));
  float kv = SV_C * max(Kd.g, 0.005);
  float L = max(len, 0.05);
  float eT = 1.0 - exp(-kv * min(L, 2e3));
  vec3 fMean = shaftFieldMean();
  float dFoc = max(min(dBed, 30.0), 1.0);
  float eyeD = length(eye - p0);
  vec2 lean = Rf.xz / Rf.y;
  float tM = min(L, 1.0 / kv);
  vec2 s0 = shaftSlope(p0.xz + dr.xz * tM + (-dr.y * tM) * lean, Ls);   // once a pixel (see light.js)
  float jit = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float acc = 0.0;
  for (int i = 0; i < SV_N; i++) {
    float u = (float(i) + jit) / float(SV_N);
    float qv = 1.0 - u * eT;
    float t = -log(qv) / kv;
    vec3 p = p0 + dr * t;
    float d = max(-p.y, 0.0);
    float F = 2.0 + 10.0 * clamp(d / dFoc, 0.0, 1.0);
    vec3 wF = F < 6.0 ? vec3(clamp((6.0 - F) / 3.0, 0.0, 1.0), clamp((F - 3.0) / 3.0, 0.0, 1.0), 0.0)
                      : vec3(0.0, (12.0 - F) / 6.0, (F - 6.0) / 6.0);
    float f = dot(shaftField(shaftExitS(p.xz, d, Ls, dBed, s0), vec2(0.0), uCausPix * 2.0 * (eyeD + t)) - fMean, wF);
    float ex = SV_FOCUS * max(f, 0.0) * smoothstep(0.0, 1.5, d);
    if (ex <= 0.0) continue;
    // The sample stands for eT / SV_N of the view path's extinction: its length is that over kv q.
    float dt = eT / (kv * qv * float(SV_N));
    acc += ex * shadowFactorFast(vec3(p.x, -max(d, 0.05), p.z)) * exp(-Kd.g * d - kv * t) * dt;
  }
  return SV_K * 3.14159265 * b * ph * acc * SV_TINT;
}
`;
}
