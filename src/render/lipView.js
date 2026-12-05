// 0.12 #113: the plunging breaker's own geometry and light (breakLip.js has the tracking and the cross-section).
// One mesh, swept along the swell's break line: LIP_NS points of the cross-section at each of its 720 stations
// and at three slices between each and the next,
// placed in the vertex shader from the stations' texture (uploaded once a frame) and nothing else, so the same
// texture drives the sea's sheet under it (fftView.js). Drawn after the sea, depth-tested and depth-written.
//
// The light. The skin is water: it reflects the sky by Fresnel and the rest of what is seen is light that has been
// through it. Where the water is thick (the foot of the face, the back) that is the dark green-blue of deep water;
// where it is thin (the top of the face, the lip, most of all the lip's edge) the light of the sky and the sun
// comes through from behind and the water is a lit teal, strongest looking toward the sun through the lip. The
// roof of the barrel is seen from inside: no sky to reflect, only that light through the sheet. The face is glassy
// but not smooth: the water drawn up it is combed into fine lines up and over (a normal that leans from side to
// side along the crest, stretched along the flow, sliding up the face).
// The lip's edge frays to white, and once it lands the whole piece goes to whitewater as it folds away.
import { LIP_SHAPE_GLSL, LIP_ROWS, ROCK_ON } from "../physics/breakLip.js";
import { GRAVITY } from "../physics/gravity.js";
import { BREAK_RAYS } from "../physics/breakers.js";

// points of the cross-section by part: the back, the lip's outer side, its inner side, the face, the trough
const PARTS = [10, 34, 34, 28, 2];
export const LIP_NS = PARTS.reduce((a, b) => a + b, 0);
export const LIP_TEX_UNIT = 26;
// slices of the mesh to a station of the break line (lipView's slice())
const LIP_SUB = 4;

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const LIP_DBG = Q.get("lipdbg") === "1";

// The stations' texture read in a vertex shader: one station, and a slice between two of them.
const STATION_GLSL = `const int SUB = ${LIP_SUB};
struct St { vec2 x; vec2 n; float d; float H; float tau; float str; float k; float c; float hb; float aL; float arc; float Tb; float sp; };
St station(int q) {
  q = (q % ${BREAK_RAYS} + ${BREAK_RAYS}) % ${BREAK_RAYS};
  vec4 a = texelFetch(uLip, ivec2(q, 0), 0), b = texelFetch(uLip, ivec2(q, 1), 0), c = texelFetch(uLip, ivec2(q, 2), 0), d = texelFetch(uLip, ivec2(q, 3), 0);
  return St(a.xy, a.zw, b.x, b.y, b.z, b.w, c.x, c.y, c.z, c.w, d.x, d.z, d.w);
}
float cr(float a, float b, float c, float d, float t) { return 0.5 * (2.0 * b + (c - a) * t + (2.0 * a - 5.0 * b + 4.0 * c - d) * t * t + (3.0 * b - a - 3.0 * c + d) * t * t * t); }
// The slice col of the mesh: SUB to a station, between it and the next on a smooth curve through the four round it
// (the lip's whole life passes in half a dozen stations of a peeling wave: straight pieces between them show).
// Where one of the four is another wave's crest, the straight piece; where the next one is, the station itself.
St slice(int col) {
  int q = int(floor(float(col) / float(SUB)));
  float t = float(col - q * SUB) / float(SUB);
  St b = station(q);
  if (t == 0.0) return b;
  St c = station(q + 1);
  if (abs(c.d - b.d) > 2.5) { b.str = 0.0; b.sp = 0.0; return b; }
  St a = station(q - 1), d = station(q + 2);
  if (abs(a.d - b.d) > 2.5) a = b;
  if (abs(d.d - c.d) > 2.5) d = c;
  St o;
  o.x = vec2(cr(a.x.x, b.x.x, c.x.x, d.x.x, t), cr(a.x.y, b.x.y, c.x.y, d.x.y, t));
  o.n = normalize(mix(b.n, c.n, t));
  o.d = cr(a.d, b.d, c.d, d.d, t); o.tau = cr(a.tau, b.tau, c.tau, d.tau, t);
  o.H = max(cr(a.H, b.H, c.H, d.H, t), 0.0); o.str = clamp(cr(a.str, b.str, c.str, d.str, t), 0.0, 1.0);
  o.k = mix(b.k, c.k, t); o.c = mix(b.c, c.c, t); o.hb = mix(b.hb, c.hb, t);
  o.sp = clamp(cr(a.sp, b.sp, c.sp, d.sp, t), 0.0, 1.0);
  o.aL = mix(b.aL, c.aL, t); o.Tb = mix(b.Tb, c.Tb, t); o.arc = mix(b.arc, c.arc, t);
  return o;
}
`;
// (the sky a wet skin reflects: the lip's, and the rock sheet's)
export const SKY_GLSL = `vec3 skyAt(vec3 d) {
  float up = clamp(d.y, 0.0, 1.0);
  return mix(vec3(0.72, 0.81, 0.85), vec3(0.30, 0.50, 0.78), pow(up, 0.55));
}
`;
export const NOISE_GLSL = `float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 x) { vec2 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 x) { return 0.55 * vn(x) + 0.3 * vn(2.1 * x + 3.7) + 0.15 * vn(4.3 * x + 1.3); }
`;
// #114 the whitewater: points of the roller's section, and the spray's points
const ROLL_NS = 26, SPRAY_N = 600000;
const WW_ON = Q.get("ww") !== "0";
// 0.13 #129 stage 2: the collapse and the bore's roller of the surging stretches (breakRock.js): points of its
// section, slices to a station. ?rockbore=0: not drawn.
const BORE_NS = 14, BORE_SUB = 2;
const BORE_ON = ROCK_ON && WW_ON && Q.get("rockbore") !== "0";

export function createLipView(gl) {
  const n = BREAK_RAYS;
  const starts = []; { let s = 0; for (const p of PARTS) { starts.push(s); s += p; } }
  const vs = `#version 300 es
precision highp float;
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform float uCell; uniform float uT; uniform vec3 uSun;
out vec3 vW; out vec3 vN; out vec4 vA; out vec4 vB; out vec3 vC; out float vE; out float vTh; out float vSh;
${LIP_SHAPE_GLSL}
${NOISE_GLSL}
const int NS = ${LIP_NS};
void partOf(int si, out int part, out float f) {
  ${PARTS.map((p, i) => `if (si < ${starts[i] + p}) { part = ${i}; f = float(si - ${starts[i]}) / ${(p - 1).toFixed(1)}; return; }`).join("\n  ")}
  part = 4; f = 1.0;
}
${STATION_GLSL}
// (#120) the lip's thickness varies along the crest and in time: slow swells of it a couple of metres long, finer ones on them
vec2 sec(St s, int si) {
  int part; float f; partOf(si, part, f);
  gLipVar = vec2(mix(0.5, 1.6, smoothstep(0.2, 0.8, 0.7 * vn(vec2(s.arc * 0.45, 1.3 * s.tau)) + 0.3 * vn(vec2(s.arc * 1.9 + 7.0, 2.1 * s.tau)))), 6.2832 * vn(vec2(s.arc * 0.8 + 3.0, 0.9 * s.tau)));
  return lipSection(part, f, max(s.H, 0.05), s.tau, s.k, s.c, s.aL, s.Tb, s.str);
}
vec3 place(St s, int si) {
  vec2 p = sec(s, si);
  vec2 xz = s.x + s.n * (s.d + p.x);
  return vec3(xz.x, p.y + 0.02, xz.y);
}
void main() {
  int col = gl_VertexID / NS, si = gl_VertexID - col * NS;
  St s = slice(col);
  int part; float f; partOf(si, part, f);
  vec3 P = place(s, si);
  // the skin's normal from its neighbours: along the section inside its own part, and the slices either side
  int lo = int[5](${starts.join(", ")})[part], hi = lo + int[5](${PARTS.join(", ")})[part] - 1;
  vec3 dS = place(s, min(si + 1, hi)) - place(s, max(si - 1, lo));
  St s0 = slice(col - 1), s1 = slice(col + 1);
  // a neighbour on another wave (its crest half a wavelength away) is no neighbour
  vec3 Pa = abs(s0.d - s.d) < 2.5 ? place(s0, si) : P, Pb = abs(s1.d - s.d) < 2.5 ? place(s1, si) : P;
  vec3 dU = Pb - Pa;
  if (dot(dU, dU) < 1e-8) dU = vec3(-s.n.y, 0.0, s.n.x);
  vec3 N = cross(dU, dS);
  vN = dot(N, N) > 1e-12 ? normalize(N) : vec3(0.0, 1.0, 0.0);
  vW = P;
  float b = lipB(max(s.H, 0.05), s.tau, s.Tb, s.aL) * s.str;
  // (#122) how much water the light comes through to this point, metres. The body of the wave: level through it to
  // its back, at this height (nothing at the crest's top, metres at the foot of the face). The lip once it is a
  // free sheet: the sheet's own thickness, from its outer side to its underside.
  { vec2 p = sec(s, si); float Hh = max(s.H, 0.05), lo = -3.14159 / s.k, hi = 0.0;
    for (int i = 0; i < 10; i += 1) { float m = 0.5 * (lo + hi); if (lipBack(m, Hh, s.k, b) < p.y) lo = m; else hi = m; }
    vTh = max(p.x - hi, 0.0);
    if (part == 1 || part == 2) {
      int o1 = ${starts[1]}, o2 = ${starts[2]}, last = ${PARTS[1] - 1};
      float sheet = distance(P, place(s, part == 1 ? o2 + last - (si - o1) : o1 + last - (si - o2)));
      vTh = mix(vTh, sheet, smoothstep(0.15, 0.55, s.tau / s.aL));
    }
    // (#119) the lip's shadow on the roof's underside, the face and the trough
    vSh = 0.0;
    if (part >= 2) { vec3 Ls = normalize(uSun); vSh = lipShadow(p, Hh, s.tau, s.k, s.c, s.aL, s.Tb, s.str, vec2(dot(Ls.xz, s.n), Ls.y)); } }
  // a: the skin is there (it comes in as the wave starts to steepen); edge: its back and front ends fade into the sea
  float alpha = smoothstep(0.08, 0.25, b);
  float edge = part == 0 ? smoothstep(0.0, 0.5, f) : part == 4 ? 0.0 : part == 3 ? 1.0 - smoothstep(0.82, 0.985, f) : 1.0;
  vA = vec4(float(part), f, alpha * edge, b); vE = min(edge, smoothstep(0.2, 0.25, b));
  vB = vec4(s.arc, s.tau, s.aL, max(s.H, 0.05));
  vC = vec3(s.n, s.hb);
  gl_Position = viewProj * vec4(P, 1.0);
}`;
  const fs = `#version 300 es
precision highp float;
uniform vec3 eye; uniform vec3 uSun; uniform vec3 dayTint; uniform float uT; uniform float uPass;
in vec3 vW; in vec3 vN; in vec4 vA; in vec4 vB; in vec3 vC; in float vE; in float vTh; in float vSh; out vec4 o;
${NOISE_GLSL}${SKY_GLSL}void main() {
  float part = vA.x, f = vA.y, b = vA.w;
  float arc = vB.x, tau = vB.y, aL = vB.z, H = vB.w;
  if (vA.z <= 0.003) discard;
  // two passes: where the skin is all there it writes depth; where it is fading into the sea (its foot, its ends)
  // it does not, so what the sea draws later (its foam) is not cut off along the skin's edge
  if ((vE >= 0.999) != (uPass < 0.5)) discard;
  vec3 V = normalize(eye - vW), L = normalize(uSun), N = normalize(vN);
  if (dot(N, V) < 0.0) N = -N;
  bool lipOut = part > 0.5 && part < 1.5, roof = part > 1.5 && part < 2.5, face = part > 2.5 && part < 3.5;
  // how much of the breaker's own surface this is (the face above its foot, the lip), against the sea's (the cap
  // behind the crest, the trough, the face's foot running out into it)
  float own = face ? 1.0 - smoothstep(0.7, 1.0, f) : (lipOut || roof) ? 1.0 : 0.0;
  // along the flow, metres: 0 at the foot of the face, up it, on over the lip to its edge
  float flow = face ? 1.0 - f : lipOut ? 1.0 + 1.6 * f : roof ? 2.6 - 1.6 * f : part < 0.5 ? 1.0 : 0.0;
  float sl = flow * 1.4 * H - 2.2 * max(tau, -1.5);
  // the combing: water drawn up the face in fine lines, each a few wave heights long and no two alike. They lean
  // the normal along the crest. Lines finer than a pixel are left out (they would only glitter).
  vec3 Tc = normalize(vec3(-vC.y, 0.0, vC.x));
  float px = fwidth(arc);
  // (no one frequency along the crest: each octave's lines are bent by a slow drift, and they come in patches)
  float w1 = fbm(vec2(arc * 0.61, sl * 0.21 + 2.0)), w2 = fbm(vec2(arc * 1.37 + 5.0, sl * 0.33));
  // (0.12 #127: the lines came at one even spacing, corduroy. Each octave is now bent twice as far by its drift, and
  // by a second, slower one: the spacing opens and closes along the crest)
  float w3 = fbm(vec2(arc * 0.23 + 13.0, sl * 0.07));
  float c1 = (fbm(vec2((arc + 3.2 * w1 + 2.5 * w3) * 3.7, sl * 0.27)) - 0.5) * (1.0 - smoothstep(0.05, 0.15, px));
  float c2 = (fbm(vec2((arc + 1.7 * w2 + 1.2 * w3) * 9.3 + 2.0 * w1, sl * 0.41 + 4.0)) - 0.5) * (1.0 - smoothstep(0.012, 0.04, px));
  float c3 = (fbm(vec2((arc + 0.3 * w1) * 23.1 + 3.0 * w2, sl * 0.62 + 9.0)) - 0.5) * (1.0 - smoothstep(0.004, 0.012, px));
  // (flow lines, not stripes: each line starts and ends along the flow, and whole patches of the sheet have none)
  c1 *= smoothstep(0.3, 0.6, fbm(vec2(arc * 1.9 + 3.0, sl * 0.55)));
  c2 *= smoothstep(0.35, 0.6, fbm(vec2(arc * 4.3 + 11.0, sl * 0.8 + 2.0)));
  c3 *= smoothstep(0.4, 0.6, fbm(vec2(arc * 9.7 + 5.0, sl * 1.1)));
  // (and their strength: whole stretches of the face are nearly smooth)
  float clump = (0.1 + 0.9 * smoothstep(0.35, 0.65, fbm(vec2(arc * 0.83 + 7.0, sl * 0.17)))) * (0.25 + 0.75 * smoothstep(0.3, 0.7, fbm(vec2(arc * 0.19 + 41.0, sl * 0.05))));
  float comb = (0.6 * c1 + 0.45 * c2 + 0.3 * c3) * clump * own;
  float glass = smoothstep(0.5, 0.9, b);
  // (strongest on the face: the water drawn up it shows as fine upright lines in what it reflects, ref A)
  // (the lip's underside takes the face's strength where it leaves the face, and all of it while the lip is young: a
  // jump in strength along the line where they meet drew that line as a crease down the shoulder)
  float asFace = face ? 1.0 : roof ? max(1.0 - smoothstep(0.15, 0.55, tau / aL), smoothstep(0.55, 1.0, f)) : 0.0;
  N = normalize(N + Tc * comb * mix(0.22, 0.9, asFace) * glass);
  // the sea's own surface: its ripples
  { vec2 rp = vW.xz * 1.7 + vec2(0.31, -0.23) * uT;
    N = normalize(N + (1.0 - own) * 0.22 * vec3(vn(rp) + 0.5 * vn(2.3 * rp + 5.0) - 0.75, 0.0, vn(rp + 17.0) + 0.5 * vn(2.3 * rp + 11.0) - 0.75)); }
  float nv = max(dot(N, V), 0.0);
  float F = 0.02 + 0.98 * pow(1.0 - nv, 5.0);
  vec3 R = reflect(-V, N);
  // how thin the water is here: 0 the foot of the face and the back, 1 the lip's edge
  float thin = face ? 0.65 * pow(1.0 - f, 2.2) : lipOut ? mix(0.3, mix(0.3, 1.0, pow(f, 0.6)), smoothstep(0.0, 0.45, tau / aL)) : roof ? mix(0.65, mix(1.0, 0.5, pow(f, 1.25)), smoothstep(0.15, 0.55, tau / aL)) : part < 0.5 ? 0.3 * smoothstep(0.5, 1.0, f) : 0.0;
  // (#122) on the wave's own skin (lip, roof, face) it is the real thickness of water behind the point (vTh)
  bool sheetPart = part > 0.5 && part < 3.5;
  if (sheetPart) thin = exp(-0.35 * vTh);
  thin *= glass;
  // (a thin sheet lets the light through more than it mirrors the sky)
  if (lipOut) F *= mix(1.0, 0.4, thin);
  // (0.12 #126: seen along the crest the face and the shoulder mirrored the pale sky at the horizon almost wholly: a
  // flat grey-cyan wall. A wave's face is not a mirror at a glancing look: it is rough with the water drawn up it.
  // ASSUMPTION: no more than 0.3 of the sky, so the body's deep blue-green shows.)
  if (face) F = mix(F, min(F, 0.3), own);
  // the water's own colour: what comes back from the bed through the water in the way, and what the water scatters
  // instead. Looking down into shallow water over the reef that is the bed's pale turquoise; looking level into the
  // body of the wave, or down into deep water, the scatter alone.
  float dv = max(vW.y + vC.z, 0.05);
  vec3 Tr = refract(-V, N, 0.75);
  float path = Tr.y < -0.08 ? min(dv / -Tr.y, 14.0) : 14.0;
  vec3 sig = vec3(0.38, 0.11, 0.10);
  vec3 scat = vec3(0.012, 0.15, 0.185);
  vec3 seen = vec3(0.80, 0.84, 0.74) * exp(-sig * (path + 0.7 * dv)) + scat * (1.0 - exp(-sig * path));
  // the body of the wave, from its dark foot to its lit top: light through the water. The sky's comes from behind and
  // above always; the sun's most where it is looked toward through the lip.
  float toward = pow(max(dot(V, -normalize(vec3(L.x, 0.25 * L.y, L.z))), 0.0), 3.0);
  float through = 0.6 + 0.5 * clamp(L.y * 1.6, 0.0, 1.0) + 1.2 * toward;
  vec3 dark = mix(scat, seen, 0.15) * 0.62, glow = vec3(0.25, 0.60, 0.56);
  vec3 wave = mix(dark, mix(seen, vec3(0.09, 0.42, 0.43), 0.55), smoothstep(0.0, 0.5, thin));
  // the lit sheet: brighter where it is thinner (the streaks are its thickness varying), most looked at against the light
  wave = mix(wave, glow * min(through, 1.4) * (1.0 + 0.3 * comb), smoothstep(0.4, 1.0, thin) * 0.92);
  // (#122) the light that comes through the water, by how much water it comes through (Beer's law, the sea's own
  // absorption): bright yellow-green turquoise through the thin lip and the crest, turquoise through a metre or two,
  // deep blue-green through the thick foot of the face. Opaque: lit from behind, not seen through.
  // (ASSUMPTION: the light is lost twice as fast as the clear-water absorption alone would take it, for what the
  // water scatters out of its way; with the absorption alone the foot of a 2 m face was still half lit)
  if (sheetPart) { vec3 tr = exp(-2.0 * sig * vTh);
    wave = mix(dark, dark * (1.0 - tr.g) + vec3(0.28, 0.70, 0.63) * min(through, 1.4) * (1.0 + 0.3 * comb) * tr, glass); }
  // looked down into from above, the wave is still shallow water over the bed: the bed shows through it
  float down = smoothstep(0.45, 0.85, -Tr.y) * (lipOut || roof ? 0.35 : 0.8);
  vec3 body = mix(seen, wave, max(own, glass * 0.3 * (part < 0.5 ? 1.0 : 0.0)) * (1.0 - down));
  body *= roof ? mix(1.0, 0.72 + 0.4 * max(dot(N, L), 0.0), 1.0 - smoothstep(0.15, 0.55, tau / aL)) : 0.72 + 0.4 * max(dot(N, L), 0.0);
  body *= 1.0 + mix(0.5, 2.2, asFace) * comb * glass;
  // (#119) under the lip: no direct sun, and less of the sky; the thin sheet still glows with what comes through it
  float shade = part > 1.5 ? vSh : 0.0;
  body *= 1.0 - shade * mix(0.42, 0.15, thin);
  // what the skin reflects: the sky; under the lip, the water of the face and the trough instead
  vec3 refl = mix(mix(scat, seen, 0.5), skyAt(vec3(R.x, max(R.y, 0.0), R.z)), smoothstep(-0.06, 0.12, R.y));
  float inTube = smoothstep(0.0, 0.7 * aL, tau) * (1.0 - smoothstep(2.0 * aL, 2.0 * aL + 0.5, tau));
  // the roof of the barrel, from inside: no sky to reflect (the dark water under it instead); its own light is what
  // comes through the sheet, most near its thin edge
  // (the young lip's underside is still the top of the face: it is shaded as the face is until the lip is well over)
  float young = 1.0 - smoothstep(0.15, 0.55, tau / aL);
  if (roof) { refl = mix(mix(scat, seen, 0.45), refl, young); F *= mix(0.5, 1.0, young); body = mix(body, glow * through, 0.3 * (1.0 - f) * smoothstep(0.15, 0.55, tau / aL)) * (1.0 + 0.2 * (1.0 - f)); }
  float tubeShade = face ? mix(1.0, 0.5, inTube * smoothstep(0.3, 0.95, 1.0 - f)) : 1.0;
  // (under the lip the face has the roof over it, not the sky: it reflects the roof's lit water)
  if (face) refl = mix(refl, glow * 0.45 * min(through, 1.25), inTube * smoothstep(0.25, 0.8, 1.0 - f));
  refl *= tubeShade * (1.0 - 0.3 * shade);
  vec3 col = mix(body, refl, F);
  col += vec3(1.0, 0.96, 0.88) * 2.2 * pow(max(dot(R, L), 0.0), 380.0) * (roof ? 0.0 : 1.0) * tubeShade * (1.0 - shade);
  // (0.12 #121) the sun's broader gloss on the wet skin where it turns toward the sky: the outer curve of the lip, the
  // crest line (the top of the face, the end of the cap). Restrained: a sheen, not a second sun. ASSUMPTION: its
  // width (exponent 32) and strength (0.4).
  { float gl = lipOut ? 1.0 - 0.6 * smoothstep(0.5, 1.0, f) : face ? 1.0 - smoothstep(0.0, 0.3, f) : part < 0.5 ? smoothstep(0.7, 1.0, f) : 0.0;
    col += vec3(1.0, 0.97, 0.9) * 0.4 * gl * pow(max(dot(reflect(-V, normalize(vN)), L), 0.0), 32.0) * tubeShade * (1.0 - shade); }
  // whitewater. The lip's edge frays; after the landing the lip goes to spray.
  float nz = fbm(vec2(arc * 2.3, flow * 3.1 * H + 1.7 * tau));
  float along = lipOut ? f : roof ? 1.0 - f : 0.0;
  // (bent and of no one size along the crest: an edge torn by the fall, not a row of teeth)
  float nzw = fbm(vec2(arc * 0.9, 3.0 + tau));
  float nzf = fbm(vec2((arc + 1.3 * nzw) * 3.3, flow * 2.4 * H + 1.5 * tau)) * 0.65 + 0.35 * fbm(vec2((arc + 0.6 * nzw) * 11.7 + 5.0, flow * 6.0 * H + 3.0 * tau));
  float fray = (lipOut || roof) ? smoothstep(roof ? 0.97 : 0.93, roof ? 1.05 : 1.03, along + 0.09 * (fbm(vec2(arc * 6.3 + 2.0 * nzw, flow * 13.0 * H + 2.0 * tau)) - 0.5)) * smoothstep(0.6 * aL, aL, tau) : 0.0;
  float landed = smoothstep(aL - 0.03, aL + 0.13, tau);
  // (the face is not painted white: the roller's foam is what covers it once the lip is down)
  // The barrel outlives the landing: the lip goes on pouring over the open tube for about one more fall time while
  // the splash-up rises in front of it (ASSUMPTION, not from a source checked here: one fall time, on the picture that the
  // cavity closes as the splash-up develops); only then
  // does it break up, edge to root. Until then just its lowest part is churned white where it enters the water.
  float gone = smoothstep(2.0 * aL, 2.0 * aL + 0.3, tau);
  float crash = (lipOut || roof) ? max(0.5 * gone, landed * smoothstep(0.55, 0.97, along)) : 0.0;
  // (the lip's back is marbled with foam drawn out along the fall, more toward its edge)
  // foam on the lip's back: drifting patches with veins through them, only a little drawn out along the flow
  // foam on the lip's back: a web of veins (the ridges of a slowly warped noise), drawn out along the fall, with a
  // finer web between; thicker toward the lip's edge
  float mw = fbm(vec2(arc * 1.1 + 3.0, sl * 0.5));
  float m1 = 1.0 - abs(2.0 * fbm(vec2(arc * 2.3 + 2.2 * mw, sl * 0.9 + 1.5 * mw)) - 1.0);
  float m2 = 1.0 - abs(2.0 * fbm(vec2(arc * 5.9 + 7.0 + 1.6 * mw, sl * 2.1)) - 1.0);
  float web = max(smoothstep(0.80, 0.96, m1), 0.6 * smoothstep(0.84, 0.97, m2));
  float marble = lipOut ? 0.5 * smoothstep(0.1, 0.8, f) * web * (0.3 + 0.7 * smoothstep(0.4, 0.65, mw)) * smoothstep(0.2 * aL, 0.6 * aL, tau) : 0.0;
  float ww = clamp(max(max(fray, marble), crash * smoothstep(0.2, 0.6, nz + 0.6 * landed)), 0.0, 1.0);
  vec3 white = vec3(0.93, 0.96, 0.97) * (0.84 + 0.16 * max(dot(normalize(vN + vec3(0.0, 0.6, 0.0)), L), 0.0));
  col = mix(col, white, ww);
  float a = vA.z;
  // the lip's very edge is drops, not a sheet; and once it has landed the sheet breaks up
  if (lipOut || roof) {
    // once it has landed it goes to whitewater from its edge back to its root, as one piece (no scraps left hanging)
    a *= 1.0 - smoothstep(0.0, 0.22, along - (1.0 - 1.75 * gone) + 0.3 * (nzf - 0.5) * gone);
    a *= 1.0 - landed * smoothstep(0.86, 1.0, along + 0.2 * (nzf - 0.5));
  }
  // (what has dissolved must not write depth either: the roller and the spray are drawn after, behind where it was)
  if (a < 0.03) discard;
  o = vec4(col * dayTint, a);
  ${LIP_DBG ? "o = vec4(part < 0.5 ? vec3(0.2, 0.2, 1.0) : part < 1.5 ? vec3(1.0, 0.2, 0.2) : part < 2.5 ? vec3(1.0, 1.0, 0.2) : part < 3.5 ? (tau > 0.3 * aL && tau < 2.0 * aL ? vec3(0.0, 1.0, 1.0) : vec3(0.2, 1.0, 0.2)) : vec3(1.0, 0.2, 1.0), a); // (cyan: the face where the lip is over all of it, the inside of the tube)" : ""}
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("lip compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("lip link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const k of ["uLip", "viewProj", "uCell", "uT", "eye", "uSun", "dayTint", "uPass"]) U[k] = gl.getUniformLocation(prog, k);
  // ---- #114 the whitewater. Where the lip has landed the wave goes on as a bore: a roller of foam from the crest
  // down what was the face to a toe in front, piled highest just after the landing and sinking as the bore spends
  // itself, gone before the next crest is half a period behind. On a spilling stretch (a gentle bed: no lip) the
  // same roller starts as a little foam at the crest when it breaks and grows down the face. ROLL_GLSL has where
  // it is and how much; the spray uses it too.
  const ROLL_GLSL = `
struct Roll { float amt; float xb; float xt; float amp; float wP; };
Roll rollOf(St s) {
  float H = max(s.H, 0.05), tEnd = 0.4 * 6.28318 / (s.k * s.c), tl = s.tau - s.aL;
  float pl = s.str * smoothstep(-0.02, 0.3, tl), sl = s.sp * smoothstep(0.0, 0.5, s.tau);
  Roll R; R.wP = pl / (pl + sl + 1e-5);
  R.amt = max(pl, sl) * (1.0 - smoothstep(tEnd - 1.0, tEnd, s.tau));
  float sink = 1.0 - 0.5 * smoothstep(0.0, tEnd, s.tau);
  // (while the tube stands the foam is the splash-up in front of where the lip lands; it comes back over the
  // hollow as the tube closes, a fall time later)
  R.xb = mix(-0.15 * H, mix(0.6 * H, -0.3 * H, smoothstep(s.aL, s.aL + 0.4, tl)), R.wP);
  R.xt = mix(mix(0.15 * H, 1.8 * H, smoothstep(0.0, 2.5, s.tau)), mix(1.55 * H, 2.2 * H, smoothstep(0.0, 0.9, tl)), R.wP);
  R.amp = sink * H * mix(0.04 + 0.09 * smoothstep(0.0, 1.2, s.tau), mix(0.42, 0.22, smoothstep(0.05, 0.9, tl)), R.wP);
  return R;
}
// the water the roller lies on at xi: the back of the crest, the straight run from the crest to the foot of what
// was the face (the hollow under it has filled), the trough
float rollBase(St s, float xi) {
  float H = max(s.H, 0.05), b = lipB(H, s.tau, s.Tb, s.aL) * s.str;
  if (xi <= 0.0) return lipBack(xi, H, s.k, b);
  // (out to 1.5 H in front where a lip has landed: the barrel's back stood forward of the face's foot, and the foam
  // fills the hollow over it)
  float foot = max(lipFootXi(H, s.k, b), 1.5 * H * s.str);
  return xi < foot ? mix(lipBack(0.0, H, s.k, b), lipFront(foot, H, s.k, b), xi / foot) : lipFront(xi, H, s.k, b);
}
`;
  const rvs = `#version 300 es
precision highp float;
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform float uT;
out vec3 vW; out vec3 vN; out vec4 vA; out vec2 vB;
${LIP_SHAPE_GLSL}
${STATION_GLSL}
${NOISE_GLSL}
${ROLL_GLSL}
const int NR = ${ROLL_NS};
vec3 rplace(St s, float f) {
  Roll R = rollOf(s);
  float xi = mix(R.xb, R.xt, f);
  // lumps of foam, tumbling forward down the roller
  // (broad ones only: the mesh is too coarse to carry small ones, the foam's texture has those)
  float lump = fbm(vec2(s.arc * 1.1, f * 2.2 - uT * 0.6));
  float h = R.amp * pow(max(sin(3.14159 * f), 0.0), 0.55) * (0.65 + 0.7 * lump) * R.amt;
  vec2 xz = s.x + s.n * (s.d + xi);
  float H = max(s.H, 0.05), fill = mix(1.0, smoothstep(s.aL, s.aL + 0.4, s.tau - s.aL), R.wP);
  float base = mix(lipFront(xi, H, s.k, lipB(H, s.tau, s.Tb, s.aL) * s.str), rollBase(s, xi), fill);
  return vec3(xz.x, base + h + 0.04, xz.y);
}
void main() {
  int col = gl_VertexID / NR, si = gl_VertexID - col * NR;
  float f = float(si) / float(NR - 1), df = 1.0 / float(NR - 1);
  St s = slice(col);
  vec3 P = rplace(s, f);
  vec3 dS = rplace(s, min(f + df, 1.0)) - rplace(s, max(f - df, 0.0));
  St s0 = slice(col - 1), s1 = slice(col + 1);
  vec3 Pa = abs(s0.d - s.d) < 2.5 ? rplace(s0, f) : P, Pb = abs(s1.d - s.d) < 2.5 ? rplace(s1, f) : P;
  vec3 dU = Pb - Pa;
  if (dot(dU, dU) < 1e-8) dU = vec3(-s.n.y, 0.0, s.n.x);
  vec3 N = cross(dS, dU);
  vN = dot(N, N) > 1e-12 ? normalize(N) : vec3(0.0, 1.0, 0.0);
  if (vN.y < 0.0) vN = -vN;
  Roll R = rollOf(s);
  vW = P; vA = vec4(f, R.amt, s.arc, s.tau); vB = vec2(R.wP, max(s.H, 0.05));
  gl_Position = viewProj * vec4(P, 1.0);
}`;
  const rfs = `#version 300 es
precision highp float;
uniform vec3 uSun; uniform vec3 dayTint; uniform float uT;
in vec3 vW; in vec3 vN; in vec4 vA; in vec2 vB; out vec4 o;
${NOISE_GLSL}
void main() {
  float f = vA.x, amt = vA.y, arc = vA.z;
  if (amt <= 0.004) discard;
  ${LIP_DBG ? "o = vec4(1.0, 0.0, 1.0, 0.6); return;" : ""}
  // the foam: churned, in lumps that tumble down the roller; thick and white in its body, torn to lace at its toe
  // and behind the crest, where it is left on the water in streaks
  vec2 uv = vec2(arc * 1.7, f * 4.5 - uT * 0.8);
  float n1 = fbm(uv), n2 = fbm(uv * 3.1 + vec2(7.0, -uT * 0.7)), n3 = vn(uv * 9.0 + vec2(1.0, -uT * 1.5));
  float toe = smoothstep(0.0, 0.2, 1.0 - f + 0.25 * (n1 - 0.5) + 0.1 * (n2 - 0.5));
  float back = smoothstep(0.0, 0.3, f + 0.3 * (n2 - 0.5));
  float lace = mix(smoothstep(0.24, 0.5, n2 + 0.35 * (n3 - 0.5)), 1.0, 0.85 * smoothstep(0.1, 0.4, f) * smoothstep(0.0, 0.3, 1.0 - f));
  float a = toe * back * lace * smoothstep(0.0, 0.5, amt + 0.5 * (n1 - 0.5) * (1.0 - amt));
  if (a < 0.01) discard;
  vec3 L = normalize(uSun), N = normalize(vN + 0.7 * vec3(n2 - 0.5, 0.0, n3 - 0.5));
  float lit = clamp(0.3 + 0.7 * max(dot(N, L), 0.0) + 0.7 * (n2 - 0.5) + 0.35 * (n3 - 0.5), 0.0, 1.0);
  vec3 col = mix(vec3(0.60, 0.71, 0.77), vec3(0.97, 0.98, 0.98), lit);
  // (thinner between its lumps: the water shows through the churn)
  o = vec4(col * dayTint, a * mix(0.86, 0.98, smoothstep(0.3, 0.7, n1 + 0.4 * (n3 - 0.5))));
}`;
  // The spray: drops and mist thrown where the water is, stateless (each point lives one life after another, each
  // from a place along the line picked by a hash; a station's clock runs a second a second, so where it was when
  // the point was born is known). Three sources: the lip's edge while it falls (drops torn off it, falling with
  // it); the landing (the splash-up, thrown up and on by as much as a wave height); the roller's top after.
  const svs = `#version 300 es
precision highp float;
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform float uT; uniform float uPx;
out float vAl; out float vSeed;
${LIP_SHAPE_GLSL}
${STATION_GLSL}
${ROLL_GLSL}
float hsh(float n) { return fract(sin(n * 12.9898 + 78.233) * 43758.5453); }
void main() {
  float id = float(gl_VertexID);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vAl = 0.0; vSeed = 0.0;
  float kind = hsh(id * 0.377 + 3.0);
  // (the plume torn off the crest hangs in the air behind the wave longer than drops do)
  bool plume = kind >= 0.12 && kind < 0.5;
  float life = (plume ? 1.1 : 0.55) + (plume ? 1.5 : 0.7) * hsh(id * 1.913 + 2.0);
  float ph = uT / life + hsh(id * 0.731 + 1.0), cyc = floor(ph), age = fract(ph) * life;
  float r1 = hsh(cyc * 13.17 + id * 0.71), r2 = hsh(cyc * 7.31 + id * 1.37 + 5.0), r3 = hsh(cyc * 3.7 + id * 2.1);
  float r4 = hsh(cyc * 5.3 + id * 0.9), r5 = hsh(cyc * 9.1 + id * 0.3), r6 = hsh(cyc * 2.3 + id * 3.1);
  // A drop belongs to a station drawn at random; most of the ring is not breaking at any moment, so it draws up to
  // six times until it has one that is (or is about to stop): the spray is where the breakers are.
  St s; bool got = false;
  for (int i = 0; i < 6; i += 1) {
    s = slice(int(fract(r1 + float(i) * 0.61803) * float(${BREAK_RAYS} * SUB)));
    if (s.str + s.sp > 0.0 && s.tau - age > -0.1 && s.tau - age < 2.3 * s.aL + 1.5) { got = true; break; }
  }
  if (!got) return;
  float H = max(s.H, 0.05), tb = s.tau - age, tl = tb - s.aL;
  float w, xi0, y0, vx, vy, mistK = 0.86, big = 1.0;
  if (kind < 0.12) {
    // off the lip's edge as it falls
    float u = tb / s.aL;
    if (u < 0.25 || u > 1.0) return;
    float th = 0.06 * H, b = s.str, yc = lipBack(0.0, H, s.k, b);
    float us = u * s.str; vec2 nrm; vec2 e = lipTubeAt(lipTubeOf(H, s.k, b, us, th, yc), lipSweep(us), nrm);
    w = s.str * 0.6; xi0 = e.x; y0 = e.y;
    vx = s.c * (0.25 + 0.3 * r4); vy = 0.6 * r5 - 9.81 * tb * 0.7;
  } else if (kind < 0.5) {
    // blown back off the crest while the lip is thrown: the air the wave pushes through tears the top of the lip off
    // and leaves it behind the crest as a plume
    float u = tb / s.aL;
    if (u < 0.05 || u > 2.3) return;
    // (as long as the lip is thrown and the tube stands)
    // it comes off in gusts along the crest (a slow noise along the line, drifting): a ragged top, not a level band;
    // a bigger wave throws bigger puffs, higher
    float gx = r1 * ${(BREAK_RAYS / 5).toFixed(1)} + 0.35 * uT, gi = floor(gx), gf = fract(gx);
    float gust = mix(hsh(gi * 1.31 + 7.0), hsh(gi * 1.31 + 8.31), gf * gf * (3.0 - 2.0 * gf));
    w = s.str * smoothstep(0.05, 0.3, u) * (1.0 - smoothstep(1.7, 2.3, u)) * mix(0.15, 1.0, gust * gust); mistK = 0.1;
    big = 2.3 * mix(0.7, 1.5, smoothstep(0.8, 2.0, H)) * mix(0.7, 1.2, gust);
    xi0 = (-0.1 + 0.3 * r3) * H; y0 = lipBack(0.0, H, s.k, s.str) + 0.02 * H;
    vx = -s.c * (0.25 + 0.6 * r4); vy = (0.6 + 2.6 * r5 * r5 + 1.3 * sqrt(H)) * mix(0.55, 1.15, gust);
  } else if (kind < 0.84) {
    // the splash-up where the lip lands
    if (tl < -0.03 || tl > 0.6) return;
    w = s.str * (1.0 - smoothstep(0.25, 0.6, tl));
    xi0 = (0.95 + 0.4 * (r3 - 0.5) + 0.6 * tl) * H; y0 = -0.1 * H;
    vx = s.c * (0.1 + 0.55 * r4); vy = sqrt(2.0 * 9.81 * H * (0.1 + 1.3 * r5 * r5));
  } else {
    // off the roller's top
    St sb = s; sb.tau = tb; Roll R = rollOf(sb);
    if (R.amt <= 0.02) return;
    w = R.amt * mix(0.35, 0.8, R.wP);
    xi0 = mix(R.xb, R.xt, 0.2 + 0.6 * r3); y0 = rollBase(sb, xi0) + R.amp;
    vx = s.c * (0.05 + 0.25 * r4); vy = (0.6 + 2.0 * r5 * r5) * mix(0.6, 1.0, R.wP);
  }
  if (r2 > w) return;
  // born in the crest's frame of then (the crest was c * age further back), carried on with the wave and its own throw
  float along = s.d - s.c * age + xi0 + (s.c + vx) * age * (1.0 - 0.25 * age);
  vec2 side = vec2(-s.n.y, s.n.x);
  vec2 xz = s.x + s.n * along + side * (r6 - 0.5) * (0.5 + 1.2 * age);
  float y = y0 + vy * age - 4.905 * age * age;
  if (y < -0.3 * H) return;
  // drops a few centimetres across; one in seven a puff of mist instead, three times the size and faint
  float mist = step(mistK, r3);
  float sizeM = mix(0.025, 0.11, r6 * r6) * (1.0 + 1.5 * age) * (1.0 + 3.5 * mist) * mix(1.0, big, mist); // (the puffs are big, not the drops)
  vec4 q = viewProj * vec4(xz.x, y, xz.y, 1.0);
  float px = sizeM * uPx / max(q.w, 0.05);
  gl_PointSize = clamp(px, 1.5, 128.0);
  vAl = mix(0.8, 0.12 + 0.04 * big, mist) * clamp(px * px / 2.25, 0.0, 1.0) * mix(0.15, 1.0, smoothstep(1.5, 5.0, q.w)) /* spray right in front of the lens is faint, not big white discs */ * smoothstep(0.0, 0.06, age) * (1.0 - smoothstep(0.55 * life, life, age));
  vSeed = r5;
  gl_Position = q;
}`;
  const sfs = `#version 300 es
precision mediump float;
uniform vec3 dayTint;
in float vAl; in float vSeed; out vec4 o;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
  if (r2 > 1.0 || vAl <= 0.003) discard;
  vec3 col = mix(vec3(0.70, 0.78, 0.84), vec3(0.97, 0.98, 0.98), 0.5 + 0.5 * clamp(0.5 - 0.5 * c.y, 0.0, 1.0));
  o = vec4(col * dayTint, vAl * exp(-2.5 * r2) * (1.0 - r2));
}`;
  // ---- 0.13 #129 stage 2: the collapsing breaker and its bore. A surging stretch throws no lip: the foot of the
  // wave's face collapses where it breaks, whitewater rises there to about half the break height over the collapse
  // time sqrt(Hb / g), and it goes on as a bore: a roller of foam whose front runs along the station's path over the
  // bench at the bore's own speed, half as high as the bore is there (Dally, Dean & Dalrymple's decay, breakRock.js),
  // to the cliff, where it arrives at tauW = 0 (stage 3's impact), or up a gentle shore until it has spent itself.
  // Everything from the stations' rows 5 and 7 to 10; the roller's own foam (rfs). ASSUMPTIONS, not from a source:
  // the roller's length (1.5 bore heights + 1 m behind the front), its skew, and the water it is laid on (the
  // swell's own sine about its crest: the sea's real sheet, with the wind sea and the bake's losses, is not known here).
  const bvs = `#version 300 es
precision highp float;
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform float uT;
out vec3 vW; out vec3 vN; out vec4 vA; out vec2 vB;
${NOISE_GLSL}
const int NR = ${BORE_NS}; const int SUBB = ${BORE_SUB};
struct Bo { vec2 x0; vec2 n; float tauW; float Tp; float arc; float amt; float H0; vec4 S; vec4 Hs; float k; float c; };
Bo boreSt(int q) {
  q = (q % ${BREAK_RAYS} + ${BREAK_RAYS}) % ${BREAK_RAYS};
  vec4 r5 = texelFetch(uLip, ivec2(q, 5), 0), a = texelFetch(uLip, ivec2(q, 7), 0), b = texelFetch(uLip, ivec2(q, 8), 0);
  vec4 r2 = texelFetch(uLip, ivec2(q, 2), 0);
  return Bo(a.xy, a.zw, r5.x, b.x, b.y, b.z, b.w, texelFetch(uLip, ivec2(q, 9), 0), texelFetch(uLip, ivec2(q, 10), 0), max(r2.x, 1e-3), r2.y);
}
// where the front is along the path (m) and the bore's height there, tb seconds after the wave broke: straight
// between the path's samples (breakRock.js, rockFrontAt: the same)
vec2 boreFront(Bo B, float tb) {
  float u = clamp(tb / max(B.Tp, 1e-3), 0.0, 1.0) * 4.0, i = min(floor(u), 3.0), f = u - i;
  float s0 = i < 0.5 ? 0.0 : i < 1.5 ? B.S.x : i < 2.5 ? B.S.y : B.S.z, s1 = i < 0.5 ? B.S.x : i < 1.5 ? B.S.y : i < 2.5 ? B.S.z : B.S.w;
  float h0 = i < 0.5 ? B.H0 : i < 1.5 ? B.Hs.x : i < 2.5 ? B.Hs.y : B.Hs.z, h1 = i < 0.5 ? B.Hs.x : i < 1.5 ? B.Hs.y : i < 2.5 ? B.Hs.z : B.Hs.w;
  return vec2(mix(s0, s1, f), mix(h0, h1, f));
}
// a point of the roller's section, f 0 its back .. 1 its front; w: how much of it there is
vec4 bplace(Bo B, float f) {
  float tb = B.tauW + B.Tp;
  vec2 fr = boreFront(B, tb);
  float H = max(fr.y, 0.02), Tc = sqrt(max(B.H0, 0.05) / ${GRAVITY.toFixed(3)});
  // rising as the foot collapses; gone as the front meets the cliff (or the shore)
  float amt = B.amt * smoothstep(-Tc, 0.0, tb) * (1.0 - smoothstep(0.0, 0.35, B.tauW));
  // (as it collapses the whitewater is at the foot of the face, 0.9 break heights in front of the crest; the bore's
  // front takes over from there within the first half of its run)
  float sp = fr.x + 0.9 * B.H0 * (1.0 - smoothstep(0.0, 0.5 * B.Tp, tb)) * step(0.5, B.Tp) - (1.5 * H + 1.0) * (1.0 - f);
  float lump = fbm(vec2(B.arc * 1.1, f * 2.2 - uT * 0.6));
  float h = 0.5 * H * pow(max(sin(3.14159 * pow(f, 1.4)), 0.0), 0.55) * (0.65 + 0.7 * lump) * amt;
  // the sea's sheet under it, as well as it is known here: the swell's own wave about its crest (C tb along the
  // path from the break point), as high as the bore is there
  float base = 0.5 * H * cos(clamp(B.k * (sp - B.c * tb), -3.14159, 3.14159));
  vec2 xz = B.x0 + B.n * sp;
  return vec4(xz.x, base + h + 0.04, xz.y, amt);
}
void main() {
  int col = gl_VertexID / NR, si = gl_VertexID - col * NR;
  float f = float(si) / float(NR - 1), df = 1.0 / float(NR - 1);
  int q = int(floor(float(col) / float(SUBB)));
  float t = float(col - q * SUBB) / float(SUBB);
  Bo B = boreSt(q);
  vec4 P = bplace(B, f);
  vec3 dS = bplace(B, min(f + df, 1.0)).xyz - bplace(B, max(f - df, 0.0)).xyz;
  float arc = B.arc;
  // between two stations: straight from the one's roller to the next's. Where the next is another wave's, or its
  // path ends somewhere else (one runs on past a point of the shore, across a lagoon), nothing: on either side
  if (t > 0.0) {
    Bo C = boreSt(q + 1); vec4 Pc = bplace(C, f);
    if (abs(C.tauW - B.tauW) > 1.5 || distance(Pc.xz, P.xz) > 5.0) P.w = 0.0; else { P = mix(P, Pc, t); arc = mix(B.arc, C.arc, t); }
  } else {
    Bo A = boreSt(q - 1);
    if (abs(A.tauW - B.tauW) > 1.5 || distance(bplace(A, f).xz, P.xz) > 5.0) P.w = 0.0;
  }
  vec3 N = cross(dS, vec3(-B.n.y, 0.0, B.n.x));
  vN = dot(N, N) > 1e-12 ? normalize(N) : vec3(0.0, 1.0, 0.0);
  if (vN.y < 0.0) vN = -vN;
  vW = P.xyz; vA = vec4(f, P.w, arc, B.tauW + B.Tp); vB = vec2(0.0, boreFront(B, B.tauW + B.Tp).y);
  gl_Position = viewProj * vec4(P.xyz, 1.0);
}`;
  const link = (v, f, name) => { const pg = gl.createProgram(); gl.attachShader(pg, sh(gl.VERTEX_SHADER, v)); gl.attachShader(pg, sh(gl.FRAGMENT_SHADER, f)); gl.linkProgram(pg); if (!gl.getProgramParameter(pg, gl.LINK_STATUS)) { console.error(name + " link fail", gl.getProgramInfoLog(pg)); return null; } return pg; };
  const rprog = WW_ON ? link(rvs, rfs, "roller") : null, sprog = WW_ON ? link(svs, sfs, "lip spray") : null;
  const bprog = BORE_ON ? link(bvs, rfs, "bore roller") : null;
  const RU = {}, SU = {}, BU = {};
  if (bprog) for (const k of ["uLip", "viewProj", "uT", "uSun", "dayTint"]) BU[k] = gl.getUniformLocation(bprog, k);
  if (rprog) for (const k of ["uLip", "viewProj", "uT", "uSun", "dayTint"]) RU[k] = gl.getUniformLocation(rprog, k);
  if (sprog) for (const k of ["uLip", "viewProj", "uT", "uPx", "dayTint"]) SU[k] = gl.getUniformLocation(sprog, k);
  // Assign the station sampler now, not only when the lip is drawn. A sampler left at
  // its default unit 0 can share that unit with a sampler of another type.
  {
    const was = gl.getParameter(gl.CURRENT_PROGRAM);
    for (const [pg, loc] of [[prog, U.uLip], [rprog, RU.uLip], [sprog, SU.uLip], [bprog, BU.uLip]]) {
      if (!pg || !loc) continue;
      gl.useProgram(pg);
      gl.uniform1i(loc, LIP_TEX_UNIT);
    }
    gl.useProgram(was);
  }
  // the stations' texture
  const tex = gl.createTexture();
  gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, n, LIP_ROWS, 0, gl.RGBA, gl.FLOAT, new Float32Array(n * LIP_ROWS * 4));
  for (const p of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, p, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.activeTexture(gl.TEXTURE0);
  // the mesh: no vertex data, the ids alone. Quads between each slice and the next, all the way round.
  const cols = n * LIP_SUB;
  const idx = new Uint32Array(cols * (LIP_NS - 1) * 6);
  { let o = 0; for (let q = 0; q < cols; q += 1) { const q1 = (q + 1) % cols; for (let s = 0; s < LIP_NS - 1; s += 1) { const a = q * LIP_NS + s, b = q1 * LIP_NS + s; idx[o++] = a; idx[o++] = b; idx[o++] = a + 1; idx[o++] = b; idx[o++] = b + 1; idx[o++] = a + 1; } } }
  const vao = gl.createVertexArray(), ibo = gl.createBuffer();
  gl.bindVertexArray(vao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.STATIC_DRAW); gl.bindVertexArray(null);
  const ridx = new Uint32Array(cols * (ROLL_NS - 1) * 6);
  { let o = 0; for (let q = 0; q < cols; q += 1) { const q1 = (q + 1) % cols; for (let s = 0; s < ROLL_NS - 1; s += 1) { const a = q * ROLL_NS + s, b = q1 * ROLL_NS + s; ridx[o++] = a; ridx[o++] = b; ridx[o++] = a + 1; ridx[o++] = b; ridx[o++] = b + 1; ridx[o++] = a + 1; } } }
  const rvao = gl.createVertexArray(), ribo = gl.createBuffer(), svao = gl.createVertexArray();
  gl.bindVertexArray(rvao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ribo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ridx, gl.STATIC_DRAW); gl.bindVertexArray(null);
  const bcols = n * BORE_SUB, bidx = new Uint32Array(bprog ? bcols * (BORE_NS - 1) * 6 : 0);
  if (bprog) { let o = 0; for (let q = 0; q < bcols; q += 1) { const q1 = (q + 1) % bcols; for (let s = 0; s < BORE_NS - 1; s += 1) { const a = q * BORE_NS + s, b = q1 * BORE_NS + s; bidx[o++] = a; bidx[o++] = b; bidx[o++] = a + 1; bidx[o++] = b; bidx[o++] = b + 1; bidx[o++] = a + 1; } } }
  const bvao = gl.createVertexArray(), bibo = gl.createBuffer();
  if (bprog) { gl.bindVertexArray(bvao); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, bibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, bidx, gl.STATIC_DRAW); gl.bindVertexArray(null); }
  let have = false, rowsData = null;

  return {
    texture: tex,
    get ready() { return have; },
    // the stations of this frame (breakLip.js, update()) into the texture; null: nothing to draw
    set(lip) {
      have = !!lip;
      if (!lip) { if (rowsData) { rowsData = null; gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex); gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, LIP_ROWS, gl.RGBA, gl.FLOAT, new Float32Array(n * LIP_ROWS * 4)); gl.activeTexture(gl.TEXTURE0); } return; }
      // the tracker's array is station-major (4 texels a station); the texture is row-major
      if (!rowsData) rowsData = new Float32Array(n * LIP_ROWS * 4);
      const d = lip.data;
      for (let q = 0; q < n; q += 1) for (let r = 0; r < LIP_ROWS; r += 1) { const s = (q * LIP_ROWS + r) * 4, t = (r * n + q) * 4; rowsData[t] = d[s]; rowsData[t + 1] = d[s + 1]; rowsData[t + 2] = d[s + 2]; rowsData[t + 3] = d[s + 3]; }
      gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, n, LIP_ROWS, gl.RGBA, gl.FLOAT, rowsData);
      gl.activeTexture(gl.TEXTURE0);
    },
    draw(vp, eye, sun, cell, time) {
      if (!have) return;
      const cullOn = gl.isEnabled(gl.CULL_FACE), blendOn = gl.isEnabled(gl.BLEND), depthOn = gl.isEnabled(gl.DEPTH_TEST);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.uLip, LIP_TEX_UNIT); gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.eye, eye[0], eye[1], eye[2]); gl.uniform3f(U.uSun, sun[0], sun[1], sun[2]);
      gl.uniform1f(U.uCell, cell); gl.uniform1f(U.uT, time);
      { const d = globalThis.__oceanDay; gl.uniform3f(U.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.uniform1f(U.uPass, 0); gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0);
      gl.depthMask(false); gl.uniform1f(U.uPass, 1); gl.drawElements(gl.TRIANGLES, idx.length, gl.UNSIGNED_INT, 0); gl.depthMask(true);
      // #114 the whitewater over it, then the spray (neither writes depth: foam over foam does not cut itself)
      const day = globalThis.__oceanDay, d0 = day ? day[0] : 1, d1 = day ? day[1] : 1, d2 = day ? day[2] : 1;
      gl.depthMask(false);
      if (rprog) {
        gl.useProgram(rprog); gl.bindVertexArray(rvao); gl.uniform1i(RU.uLip, LIP_TEX_UNIT);
        gl.uniformMatrix4fv(RU.viewProj, false, vp); gl.uniform1f(RU.uT, time); gl.uniform3f(RU.uSun, sun[0], sun[1], sun[2]); gl.uniform3f(RU.dayTint, d0, d1, d2);
        if (LIP_DBG) gl.disable(gl.DEPTH_TEST);
        gl.drawElements(gl.TRIANGLES, ridx.length, gl.UNSIGNED_INT, 0);
        if (LIP_DBG) gl.enable(gl.DEPTH_TEST);
      }
      if (bprog) { // #129: the surging stretches' collapse and bore
        gl.useProgram(bprog); gl.bindVertexArray(bvao); gl.uniform1i(BU.uLip, LIP_TEX_UNIT);
        gl.uniformMatrix4fv(BU.viewProj, false, vp); gl.uniform1f(BU.uT, time); gl.uniform3f(BU.uSun, sun[0], sun[1], sun[2]); gl.uniform3f(BU.dayTint, d0, d1, d2);
        gl.drawElements(gl.TRIANGLES, bidx.length, gl.UNSIGNED_INT, 0);
      }
      if (sprog) {
        gl.useProgram(sprog); gl.bindVertexArray(svao); gl.uniform1i(SU.uLip, LIP_TEX_UNIT);
        gl.uniformMatrix4fv(SU.viewProj, false, vp); gl.uniform1f(SU.uT, time); gl.uniform3f(SU.dayTint, d0, d1, d2);
        // metres to pixels at distance 1: the projection's vertical scale (the length of viewProj's second row) x half the viewport
        gl.uniform1f(SU.uPx, Math.hypot(vp[1], vp[5], vp[9]) * 0.5 * gl.getParameter(gl.VIEWPORT)[3]);
        gl.drawArrays(gl.POINTS, 0, SPRAY_N);
      }
      gl.depthMask(true);
      if (cullOn) gl.enable(gl.CULL_FACE); if (!blendOn) gl.disable(gl.BLEND); if (!depthOn) gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(null);
    },
  };
}
