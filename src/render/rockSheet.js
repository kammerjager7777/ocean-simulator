// 0.13 #129, stage 4: what the water does on the rock after a bore has hit the cliff. One mesh (breakRock.js,
// buildRockSheet: lines through every cliff station's waterline and three between each and the next: out over the
// bench, up the face on the island's own bed, over the crown), shaded from the stations' texture alone (the clock
// tauW, the bore's height Hw, the run-up R_green, the jet's speed: rows 5, 6, 8 and 11), no fragment samplers.
//  - Up the face: green water climbs from the bore's level Hw to R, slowing as a thing thrown up does (rise time
//    sqrt(2 (R - Hw) / g)), aerated white at its top and where it is thin, glassy teal in its body; then it falls
//    back (its top in free fall: from R in sqrt(2 R / g)), tearing into white streaks that fade in a second or so.
//    R is R_green times the root of the impact's own jet factor (kappa / 3: the cells of cliff that throw the tall
//    plumes, breakRock.js) so tall run-up goes with tall spray; 0.6 to 1.6 of it. ASSUMPTION: that root.
//  - Over the crown where R is higher than the cliff: a thin, broken, see-through white sheet running in twice the
//    excess (at most 4 m), gone within about 2 s (it drains back and into the rock's own roughness).
//  - Over the bench: the backwash, a white aerated layer leaving the cliff's foot as the sheet falls, at
//    sqrt(2 g R) and slowing with distance (e-folding 4 m, ASSUMPTION): x = L ln(1 + u0 t / L). Its bubble-white
//    fades with tau 2.5 s; the surface foam it leaves with tau 7 s (Callaghan et al. 2012, 2013: PLAN 1.6). The next
//    bore sweeps what is left back in to the cliff's foot (the pattern is squeezed in front of the bore's front and
//    thickened), where a band of foam stays from wave to wave. Foam is cells and streaks (a cellular noise drawn out
//    along the flow), not a white layer.
// The bench part lies on still water, not on the sea's own sheet (unknown here): it is drawn with its depth pulled
// 2 m toward the eye so the sea's swell does not cut it. The face and crown parts sit on the bed (0.6 m pulled: the
// island's drawn mesh is coarser than the bed's formula). Drawn after the sea and before the lip's whitewater and
// the spray; depth-tested, no depth write. ?rocksheet=0: not drawn.
import { BREAK_RAYS } from "../physics/breakers.js";
import { GRAVITY } from "../physics/gravity.js";
import { SHEET_SUB, SHEET_NB, SHEET_NF, SHEET_NC, SHEET_NS, SHEET_V } from "../physics/breakRock.js";
import { SPRAY } from "../physics/rockSpray.js";
import { LIP_TEX_UNIT, NOISE_GLSL, SKY_GLSL } from "./lipView.js";

const f = (v) => Number(v).toFixed(4);
// the sheet's top on the face t seconds after the impact: the bore's own level coming up as it arrives, then up to
// R as a thing thrown, then falling (tr: the rise time)
const TOP_GLSL = `float topAt(float t, float R, float Hw, out float tr) {
  tr = sqrt(2.0 * max(R - Hw, 0.02) / ${f(GRAVITY)});
  if (t < 0.0) return Hw * smoothstep(-0.35, 0.0, t);
  return t < tr ? Hw + (R - Hw) * (1.0 - (1.0 - t / tr) * (1.0 - t / tr)) : R - 0.5 * ${f(GRAVITY)} * (t - tr) * (t - tr);
}
`;
export const SHEET = Object.freeze({ BW_L: 4, TAU_WHITE: 2.5, TAU_FOAM: 7, CROWN_IN: 2, CROWN_MAX: 4, CROWN_TAU: 0.9, K_LO: 0.6, K_HI: 1.6 });

export function createRockSheet(gl) {
  const vs = `#version 300 es
precision highp float;
in vec3 aP; in vec4 aC; in float aE;   // aC: station (q + slice), part, measure, metres along the line; aE: metres to the stretch's end
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform vec3 uEye; uniform float uPer;
out vec4 vE1;  // the last impact: its age (s), R, Hw, strength
out vec4 vE2;  // the one before: age, R, strength; how far out the next bore's front is (m)
out vec4 vG;   // part, measure, metres along the line, the cliff's top
out vec3 vW;
out vec3 vN;  // the face's outward normal (level), and metres to the stretch's end
${TOP_GLSL}struct Ev { vec4 a; vec4 b; float top; float w; };
Ev evOf(int q) {
  q = (q % ${BREAK_RAYS} + ${BREAK_RAYS}) % ${BREAK_RAYS};
  vec4 c5 = texelFetch(uLip, ivec2(q, 5), 0), c6 = texelFetch(uLip, ivec2(q, 6), 0), c8 = texelFetch(uLip, ivec2(q, 8), 0), c11 = texelFetch(uLip, ivec2(q, 11), 0);
  Ev E; E.top = c6.z; E.w = c5.x;
  float Hw = max(c5.y, 1e-3), rH = c6.x / Hw;        // R / Hw is the station's own, the same for every wave
  float v0 = c5.z, v1 = c5.z * c11.w / Hw;           // u f(Fr) of this wave and of the one before
  float k0 = v0 > 0.05 ? clamp(sqrt(c11.x / (${f(SPRAY.KAPPA)} * v0)), ${f(SHEET.K_LO)}, ${f(SHEET.K_HI)}) : 1.0;
  float k1 = v1 > 0.05 ? clamp(sqrt(c11.y / (${f(SPRAY.KAPPA)} * v1)), ${f(SHEET.K_LO)}, ${f(SHEET.K_HI)}) : 1.0;
  vec4 cur = vec4(c5.x, c6.x * k0, c5.y, c5.w), was = vec4(c5.x + uPer, rH * c11.w * k1, c11.w, c11.z);
  // before this wave's impact the last one is the wave before's (and the one before that is taken as like it)
  float tn = c5.x < 0.0 ? -c5.x : uPer - c5.x;
  float dB = (c6.y / max(c8.x, 0.05)) * tn;
  // (this wave's from 0.35 s before its impact: the bore's own level comes up the face as it arrives)
  if (c5.x >= -0.35) { E.a = cur; E.b = vec4(was.x, was.y, was.w, dB); }
  else { E.a = was; E.b = vec4(was.x + uPer, was.y, was.w, dB); }
  if (c6.x <= 0.0) { E.a.w = 0.0; E.b.z = 0.0; }
  return E;
}
void main() {
  int q = int(floor(aC.x)); float t = aC.x - float(q);
  Ev A = evOf(q);
  if (t > 0.0) { Ev B = evOf(q + 1); if (abs(B.w - A.w) < 1.5) { A.a = mix(A.a, B.a, t); A.b = mix(A.b, B.b, t); } }
  vec2 n = texelFetch(uLip, ivec2(q, 4), 0).zw;
  vE1 = A.a; vE2 = A.b; vG = vec4(aC.y, aC.z, aC.w, A.top); vN = vec3(n, aE);
  if (A.a.w + A.b.z <= 0.0) { vW = aP; gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  // the water on the face has a thickness: 0.3 m at its foot thinning to 0.03 m at its top, out along the normal
  vec3 P = aP;
  if (aC.y > 0.5 && aC.y < 1.5) { float tr; float z = topAt(A.a.x, A.a.y, min(A.a.z, A.a.y), tr);
    float th = mix(0.3, 0.03, clamp(aC.z / max(z, 0.3), 0.0, 1.0)) * step(0.0, z) * (1.0 - smoothstep(z, z + 0.3, aC.z)) * (1.0 - smoothstep(0.0, 0.8, A.a.x - tr));
    P.xz += n * th * A.a.w; }
  vW = P;
  vec4 p = viewProj * vec4(P, 1.0);
  // (its depth as if it were nearer the eye: see the head of this file)
  vec4 pb = viewProj * vec4(P + normalize(uEye - P) * (aC.y < 0.5 ? 2.0 : 0.6), 1.0);
  gl_Position = vec4(p.xy, pb.z / pb.w * p.w, p.w);
}`;
  const fs = `#version 300 es
precision highp float;
uniform vec3 uSun; uniform vec3 dayTint; uniform vec3 uEye; uniform float uT;
in vec4 vE1; in vec4 vE2; in vec4 vG; in vec3 vW; in vec3 vN; out vec4 o;
const float G = ${f(GRAVITY)};
${NOISE_GLSL}${SKY_GLSL}${TOP_GLSL}
// cells: the distance to the nearest of a jittered grid's points, and to the next (their difference is small on the
// walls between cells: where foam gathers)
vec2 cells(vec2 x) {
  vec2 i = floor(x), f = x - i; float d1 = 9.0, d2 = 9.0;
  for (int a = -1; a <= 1; a += 1) for (int b = -1; b <= 1; b += 1) {
    vec2 g = vec2(float(a), float(b)), c = g + vec2(h21(i + g), h21(i + g + 17.3)) - f; float d = dot(c, c);
    if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
  }
  return sqrt(vec2(d1, d2));
}
const float AMAX = 0.85;   // nothing in the sheet is opaque
void main() {
  float part = vG.x, m = vG.y, arc = vG.z, yTop = vG.w;
  float t = vE1.x, R = vE1.y, Hw = vE1.z, sA = vE1.w, tB = vE2.x, RB = vE2.y, sB = vE2.z, dBore = vE2.w;
  vec3 white = vec3(0.93, 0.96, 0.97) * dayTint;
  // the ends of a stretch of cliff taper out over 2.5 m along it
  float taper = smoothstep(0.0, 2.5, vN.z);
  if (part > 0.5) {
    // ---- the face, and the crown where the sheet tops it: one sheet, its top at R(s, t) (1 + 0.25 fbm along the
    // cliff, lobes 1 to 3 m long, slowly changing) with fingers on it, soft over 0.2 m. Over the crown the sheet's
    // height is spent running in: 2 m in for each metre over the top.
    float rag = 1.0 + 0.25 * (2.0 * fbm(vec2(arc * 0.45, 0.35 * t + 3.0)) - 1.0);
    float tr; float z = topAt(t, R * rag, min(Hw, R * rag), tr) + 0.25 * (vn(vec2(arc * 3.5, 1.6 * t)) - 0.5) + 0.12 * (vn(vec2(arc * 11.0, 2.3 * t + 5.0)) - 0.5);
    float fall = max(t - tr, 0.0), td = sqrt(2.0 * max(R, 0.05) / G), drain = clamp(fall / td, 0.0, 1.0);
    bool crown = part > 1.5;
    float y = crown ? yTop + m / (${f(SHEET.CROWN_IN)} * (0.7 + 0.6 * vn(vec2(arc * 2.3, 11.0)))) : m;
    float cover = (1.0 - smoothstep(z - 0.2, z, y)) * step(-0.35, t);
    // its foot fades out into the sea over 0.4 m (the sea at the wall: taken as half the bore's height while the
    // bore is there, going down within a second; not a level line either)
    float ysea = 0.5 * Hw * smoothstep(-0.35, 0.1, t) * (1.0 - 0.8 * smoothstep(0.2, 0.9, t)) + 0.3 * (fbm(vec2(arc * 0.8, 0.7 * t + 9.0)) - 0.5);
    float foot = crown ? 1.0 : smoothstep(ysea, ysea + 0.4, y);
    float rel = clamp(y / max(z, 0.3), 0.0, 1.0), th = mix(0.3, 0.03, rel) * (1.0 - 0.8 * drain);
    // falling, it breaks into short rivulets down the face (broken along their length, running down)
    float riv = smoothstep(0.5, 0.8, vn(vec2(arc * 9.0, y * 0.5 + 1.5 * fall))) * smoothstep(0.4, 0.65, vn(vec2(arc * 4.0 + 7.0, y * 1.6 + 3.5 * fall)));
    float lacing = fbm(vec2(arc * 1.5, y * 1.7 - 2.5 * t));                    // (blotches rising with the water: no stripes)
    float aer = clamp(smoothstep(0.45, 1.0, rel) + 0.7 * smoothstep(0.4, 0.7, lacing) + drain + (crown ? 1.0 : 0.0), 0.0, 1.0);
    // lit as the lip's skin is: the sky by Fresnel, the sun's gloss, teal where the water is thick enough to colour
    vec3 V = normalize(uEye - vW), L = normalize(uSun);
    vec3 N = normalize(vec3(vN.x, 0.25, vN.y) + 0.35 * vec3(vn(vec2(arc * 3.0, y * 4.0 - 5.0 * t)) - 0.5, vn(vec2(arc * 2.0 + 4.0, y * 5.0 - 6.0 * t)) - 0.5, 0.0));
    if (crown) N = normalize(vec3(0.0, 1.0, 0.0) + 0.3 * vec3(vn(vec2(arc * 3.0, m * 4.0)) - 0.5, 0.0, vn(vec2(arc * 3.0 + 9.0, m * 4.0)) - 0.5));
    if (dot(N, V) < 0.0) N = -N;
    vec3 Rf = reflect(-V, N);
    float F = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
    vec3 body = mix(vec3(0.20, 0.55, 0.52), vec3(0.03, 0.17, 0.19), 1.0 - exp(-5.0 * th)) * dayTint * (0.72 + 0.4 * max(dot(N, L), 0.0));
    vec3 col = mix(body, skyAt(vec3(Rf.x, max(Rf.y, 0.0), Rf.z)) * dayTint, F) + vec3(1.0, 0.97, 0.9) * dayTint * 0.4 * pow(max(dot(Rf, L), 0.0), 32.0);
    col = mix(col, white * (0.8 + 0.2 * max(dot(N, L), 0.0)), aer);
    float aSheet = cover * mix(1.0 - exp(-9.0 * th), 0.8, aer) * mix(1.0, riv, smoothstep(0.15, 0.8, drain));
    // over the crown it is thin and broken from the first moment (holes that open as it thins), gone in about 2 s
    if (crown) { float ta = max(t - tr * 0.5, 0.0);
      float holes = smoothstep(0.3 + 0.3 * smoothstep(0.3, 1.8, ta), 0.75 + 0.2 * smoothstep(0.3, 1.8, ta), fbm(vec2(arc * 3.1, m * 2.2 - 1.5 * ta)) + 0.25 * vn(vec2(arc * 11.0, m * 7.0)));
      aSheet = cover * 0.75 * holes * exp(-max(ta - 0.4, 0.0) / ${f(SHEET.CROWN_TAU)}) * (1.0 - smoothstep(3.0, 4.0, m)); }
    // what it leaves on the face: wet white rivulets where it has been, fading
    float zmax = R * rag;
    float wet = crown ? 0.0 : step(tr, t) * (1.0 - smoothstep(zmax - 0.3, zmax, y)) * riv * 0.4 * exp(-fall / 1.1);
    float a = sA * taper * foot * min(max(aSheet, wet), AMAX);
    if (a < 0.01) discard;
    o = vec4(aSheet >= wet ? col : white, a);
    return;
  }
  // ---- the bench: the backwash's white, the foam it leaves, the band at the cliff's foot
  float d = m, L = ${f(SHEET.BW_L)};
  float tr = sqrt(2.0 * max(R - Hw, 0.02) / G);
  float u0 = sqrt(2.0 * G * max(R, 0.05)), tau = t - tr;                      // since the sheet began to fall
  float xb = L * log(1.0 + u0 * max(tau, 0.0) / L);                             // how far the backwash has run
  float jag = 0.6 * (fbm(vec2(arc * 0.9, 4.0)) - 0.5);                          // (its front is not a clean line)
  float since = tau + jag - (L / u0) * (exp(min(d / L, 6.0)) - 1.0);            // since it passed here
  float far = exp(-d / 7.0);
  float whiteA = sA * smoothstep(0.0, 0.5, since) * exp(-max(since, 0.0) / ${f(SHEET.TAU_WHITE)}) * exp(-d / (1.5 * L));
  float foamA = 0.45 * sA * smoothstep(0.0, 0.5, since) * exp(-max(since, 0.0) / ${f(SHEET.TAU_FOAM)}) * far;
  float trB = sqrt(2.0 * max(RB * 0.5, 0.02) / G), u0B = sqrt(2.0 * G * max(RB, 0.05));
  float sinceB = tB - trB + jag - (L / u0B) * (exp(min(d / L, 6.0)) - 1.0);
  float foamB = 0.45 * sB * smoothstep(0.0, 0.5, sinceB) * exp(-max(sinceB, 0.0) / ${f(SHEET.TAU_FOAM)}) * far;
  // the next bore sweeps the foam in before it: none behind its front, what there was gathered in front of it
  float reach = max(xb, L * log(1.0 + u0B * max(tB - trB, 0.0) / L));
  float gather = clamp(min(reach, 12.0) / max(dBore, 0.7), 1.0, 2.5);
  float inFront = 1.0 - smoothstep(dBore - 0.6, dBore + 0.2, d);
  float foam = (foamA + foamB) * gather * inFront;
  // the band that stays at the cliff's foot from wave to wave
  float foot = 0.4 * max(sA, sB) * exp(-d / 1.3);
  float amt = clamp(whiteA * inFront + foam + foot, 0.0, 1.0);
  if (amt < 0.02) discard;
  // patches and streaks carried out with the backwash and squeezed back in by the bore. The streaks do not all run
  // straight out from the cliff: their direction wanders +-20 degrees, each is 1 to 4 m long, and cells break them;
  // within a patch a lace of small cells (bubbles' rafts), filled in only where the white is fresh and thick
  float stretch = (1.0 + 0.12 * min(xb, 8.0)) / gather;
  float ang = 0.35 * (2.0 * fbm(vec2(arc * 0.22, d * 0.18 + 2.0)) - 1.0) * 1.6;
  float arcw = arc + tan(clamp(ang, -0.35, 0.35)) * d;
  vec2 uv = vec2(arcw, d / stretch + 0.3 * min(max(tau, 0.0), 3.0));
  float lx = arcw * 1.4, li = floor(lx), lf = lx - li;
  float Ls = 1.0 + 3.0 * h21(vec2(li, 3.0)), sd = uv.y / Ls + h21(vec2(li, 9.0)), si = floor(sd), sf = sd - si;
  float streak = step(0.4, h21(vec2(li, si))) * smoothstep(0.0, 0.25, sf) * (1.0 - smoothstep(0.65, 1.0, sf)) * smoothstep(0.0, 0.35, lf) * (1.0 - smoothstep(0.55, 1.0, lf));
  vec2 cb = cells(uv * vec2(0.45, 0.55) + 0.5 * vec2(vn(uv * 0.4 + 1.0), vn(uv * 0.4 + 6.0)));
  float patches = (0.62 * fbm(uv * vec2(0.33, 0.5) + 5.0) + 0.38 * streak) * mix(0.6, 1.0, smoothstep(0.04, 0.3, cb.y - cb.x));
  float cover = smoothstep(0.72 - 0.62 * amt, 0.92 - 0.62 * amt, patches + 0.12 * vn(uv * 3.1));
  vec2 c = cells(uv * vec2(1.7, 1.25) + 0.6 * vec2(vn(uv * 0.9 + 3.0), vn(uv * 0.9 + 9.0)));
  float lace = 1.0 - smoothstep(0.03, 0.2 + 0.25 * amt, c.y - c.x);
  float dense = smoothstep(0.45, 0.95, amt) * (0.35 + 0.65 * smoothstep(0.3, 0.7, fbm(uv * 1.3 + 1.0)));
  float a = taper * min(cover * mix(0.75 * lace, 0.9, dense) * (0.5 + 0.5 * amt), AMAX);
  if (a < 0.01) discard;
  o = vec4(mix(vec3(0.82, 0.90, 0.92) * dayTint, white, clamp(0.3 + whiteA + 0.4 * amt, 0.0, 1.0)), a);
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("rock sheet compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("rock sheet link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const k of ["uLip", "viewProj", "uEye", "uSun", "dayTint", "uPer", "uT"]) U[k] = gl.getUniformLocation(prog, k);
  // the station sampler's unit at link (an unset sampler sits on unit 0 and can share it with another type)
  { const was = gl.getParameter(gl.CURRENT_PROGRAM); gl.useProgram(prog); gl.uniform1i(U.uLip, LIP_TEX_UNIT); gl.useProgram(was); }
  const vao = gl.createVertexArray(), vbo = gl.createBuffer(), ibo = gl.createBuffer();
  // quads between each line and the next, within a part (the parts do not join: their measures differ), and only
  // between two lines that are both there and close (rebuilt with the mesh)
  const cols = BREAK_RAYS * SHEET_SUB, parts = [[0, SHEET_NB], [SHEET_NB, SHEET_NF], [SHEET_NB + SHEET_NF, SHEET_NC]];
  const idx = new Uint32Array(cols * (SHEET_NS - 3) * 6); let count = 0;
  const index = (m) => {
    let o = 0; const S = SHEET_NS * SHEET_V;
    for (let c = 0; c < cols; c += 1) {
      const c1 = (c + 1) % cols;
      if (m[c * S + 4] < 0 || m[c1 * S + 4] < 0 || Math.hypot(m[c1 * S] - m[c * S], m[c1 * S + 2] - m[c * S + 2]) > 2) continue;
      for (const [s0, len] of parts) for (let j = 0; j < len - 1; j += 1) { const a = c * SHEET_NS + s0 + j, b = c1 * SHEET_NS + s0 + j; idx[o++] = a; idx[o++] = b; idx[o++] = a + 1; idx[o++] = b; idx[o++] = b + 1; idx[o++] = a + 1; }
    }
    return o;
  };
  gl.bindVertexArray(vao);
  gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferData(gl.ARRAY_BUFFER, cols * SHEET_NS * SHEET_V * 4, gl.DYNAMIC_DRAW);
  const aP = gl.getAttribLocation(prog, "aP"), aC = gl.getAttribLocation(prog, "aC"), aE = gl.getAttribLocation(prog, "aE");
  gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, SHEET_V * 4, 0);
  gl.enableVertexAttribArray(aC); gl.vertexAttribPointer(aC, 4, gl.FLOAT, false, SHEET_V * 4, 12);
  gl.enableVertexAttribArray(aE); gl.vertexAttribPointer(aE, 1, gl.FLOAT, false, SHEET_V * 4, 28);
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
  gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, null);
  let version = -1, have = false;
  return {
    // rock: the tracker's stations (breakRock.js: rock.sheet is the mesh, rock.version its line's); tex: the stations' texture
    draw(rock, tex, vp, eye, sun, time) {
      if (!rock || !rock.sheet || !tex) return;
      if (rock.version !== version) { gl.bindBuffer(gl.ARRAY_BUFFER, vbo); gl.bufferSubData(gl.ARRAY_BUFFER, 0, rock.sheet); gl.bindBuffer(gl.ARRAY_BUFFER, null); count = index(rock.sheet); gl.bindVertexArray(vao); gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, idx, 0, count); gl.bindVertexArray(null); version = rock.version; have = count > 0; }
      if (!have) return;
      const cullOn = gl.isEnabled(gl.CULL_FACE), blendOn = gl.isEnabled(gl.BLEND), depthOn = gl.isEnabled(gl.DEPTH_TEST);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.uLip, LIP_TEX_UNIT); gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.uEye, eye[0], eye[1], eye[2]); gl.uniform3f(U.uSun, sun[0], sun[1], sun[2]);
      { const d = globalThis.__oceanDay; gl.uniform3f(U.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      gl.uniform1f(U.uPer, rock.t.T); gl.uniform1f(U.uT, time);
      gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0);
      gl.depthMask(true);
      if (cullOn) gl.enable(gl.CULL_FACE); if (!blendOn) gl.disable(gl.BLEND); if (!depthOn) gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(null);
    },
  };
}
