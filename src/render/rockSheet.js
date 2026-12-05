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
import { LIP_TEX_UNIT } from "./lipView.js";

const f = (v) => Number(v).toFixed(4);
export const SHEET = Object.freeze({ BW_L: 4, TAU_WHITE: 2.5, TAU_FOAM: 7, CROWN_IN: 2, CROWN_MAX: 4, CROWN_TAU: 0.9, K_LO: 0.6, K_HI: 1.6 });

export function createRockSheet(gl) {
  const vs = `#version 300 es
precision highp float;
in vec3 aP; in vec4 aC;   // aC: station (q + slice), part, measure, metres along the line
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform vec3 uEye; uniform float uPer;
out vec4 vE1;  // the last impact: its age (s), R, Hw, strength
out vec4 vE2;  // the one before: age, R, strength; how far out the next bore's front is (m)
out vec4 vG;   // part, measure, metres along the line, the cliff's top
out vec3 vW;
struct Ev { vec4 a; vec4 b; float top; float w; };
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
  if (c5.x >= 0.0) { E.a = cur; E.b = vec4(was.x, was.y, was.w, dB); }
  else { E.a = was; E.b = vec4(was.x + uPer, was.y, was.w, dB); }
  if (c6.x <= 0.0) { E.a.w = 0.0; E.b.z = 0.0; }
  return E;
}
void main() {
  int q = int(floor(aC.x)); float t = aC.x - float(q);
  Ev A = evOf(q);
  if (t > 0.0) { Ev B = evOf(q + 1); if (abs(B.w - A.w) < 1.5) { A.a = mix(A.a, B.a, t); A.b = mix(A.b, B.b, t); } }
  vE1 = A.a; vE2 = A.b; vG = vec4(aC.y, aC.z, aC.w, A.top); vW = aP;
  if (A.a.w + A.b.z <= 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec4 p = viewProj * vec4(aP, 1.0);
  // (its depth as if it were nearer the eye: see the head of this file)
  vec4 pb = viewProj * vec4(aP + normalize(uEye - aP) * (aC.y < 0.5 ? 2.0 : 0.6), 1.0);
  gl_Position = vec4(p.xy, pb.z / pb.w * p.w, p.w);
}`;
  const fs = `#version 300 es
precision highp float;
uniform vec3 uSun; uniform vec3 dayTint; uniform vec3 uEye; uniform float uT;
in vec4 vE1; in vec4 vE2; in vec4 vG; in vec3 vW; out vec4 o;
const float G = ${f(GRAVITY)};
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 x) { vec2 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
float fbm(vec2 x) { return 0.55 * vn(x) + 0.3 * vn(2.1 * x + 3.7) + 0.15 * vn(4.3 * x + 1.3); }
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
// the sheet's top on the face t seconds after the impact: up to R as a thing thrown, then falling
float topAt(float t, float R, float Hw, out float tr) {
  tr = sqrt(2.0 * max(R - Hw, 0.02) / G);
  if (t < 0.0) return 0.0;
  return t < tr ? Hw + (R - Hw) * (1.0 - (1.0 - t / tr) * (1.0 - t / tr)) : R - 0.5 * G * (t - tr) * (t - tr);
}
void main() {
  float part = vG.x, m = vG.y, arc = vG.z, yTop = vG.w;
  float t = vE1.x, R = vE1.y, Hw = vE1.z, sA = vE1.w, tB = vE2.x, RB = vE2.y, sB = vE2.z, dBore = vE2.w;
  vec3 white = vec3(0.95, 0.97, 0.98) * dayTint;
  // the sheet's edge is ragged along the cliff: fingers some decimetres wide, and broader lobes
  float rag = 0.75 + 0.3 * fbm(vec2(arc * 1.3, 3.0)) + 0.2 * vn(vec2(arc * 5.0, 7.0));
  float tr; float z = topAt(t, R * rag, min(Hw, R * rag), tr);
  float fall = max(t - tr, 0.0), td = sqrt(2.0 * max(R, 0.05) / G);
  if (part > 0.5 && part < 1.5) {
    // ---- the face. Green water under the sheet's top; white where it is thin, at its top, and as it falls
    float y = m;
    float body = sA * (1.0 - smoothstep(z - 0.08, z + 0.04, y)) * step(0.0, t) * step(0.0, z);
    float topW = smoothstep(z - 0.35 * max(R - Hw, 0.3) - 0.1, z, y);
    float drain = clamp(fall / td, 0.0, 1.0);
    // falling, it tears into rivulets down the face (narrow, broken along their length, running down)
    float riv = smoothstep(0.5, 0.8, vn(vec2(arc * 9.0, y * 0.5 + 1.5 * fall))) * smoothstep(0.25, 0.6, vn(vec2(arc * 23.0, y * 2.5 + 5.0 * fall)));
    float lacing = fbm(vec2(arc * 2.0, y * 0.9 - 2.5 * t));                    // (drawn out up the face, rising)
    float aer = clamp(0.8 * smoothstep(0.25, 1.0, y / max(z, 0.3)) + topW + 0.7 * smoothstep(0.35, 0.7, lacing) + drain, 0.0, 1.0);
    float aBody = body * mix(mix(0.6, 0.92, aer), 0.8 * riv, smoothstep(0.2, 1.0, drain));
    // what it leaves: wet white rivulets where it has been, fading
    float wet = sA * step(tr, t) * (1.0 - smoothstep(R * rag - 0.1, R * rag + 0.05, y)) * (1.0 - body) * riv * 0.45 * exp(-fall / 1.1);
    vec3 L = normalize(uSun), V = normalize(uEye - vW);
    float sky = 0.5 + 0.5 * clamp(1.0 - abs(V.y), 0.0, 1.0);
    // glassy: darker and greener low in the sheet, lighter where it is thin; a moving sheen
    vec3 teal = mix(vec3(0.05, 0.27, 0.31), vec3(0.16, 0.50, 0.50), clamp(y / max(z, 0.3), 0.0, 1.0) * 0.8 + 0.3 * (lacing - 0.5)) * dayTint * (0.7 + 0.5 * sky);
    teal += vec3(0.5) * dayTint * smoothstep(0.62, 0.8, vn(vec2(arc * 1.7, y * 5.0 - 6.0 * t))) * 0.25 * max(L.y, 0.0);
    vec3 col = mix(teal, white, aer);
    float a = max(aBody, wet);
    if (a < 0.01) discard;
    o = vec4(mix(col, white, step(aBody, wet)), a);
    return;
  }
  if (part > 1.5) {
    // ---- the crown: where the sheet tops the cliff, a thin broken sheet runs in, and is gone in a couple of seconds
    float Rr = R * rag, X = Rr - yTop;
    if (X <= 0.0 || sA <= 0.0 || t < 0.0) discard;
    float t1 = yTop > Hw ? tr * (1.0 - sqrt(clamp(1.0 - (yTop - Hw) / max(Rr - Hw, 0.02), 0.0, 1.0))) : 0.0;
    float ta = t - t1;
    if (ta < 0.0) discard;
    float Le = min(${f(SHEET.CROWN_IN)} * X, ${f(SHEET.CROWN_MAX)}) * (0.7 + 0.6 * vn(vec2(arc * 2.3, 11.0)));
    float front = Le * smoothstep(0.0, 0.5, ta);
    float cover = (1.0 - smoothstep(front - 0.35, front, m)) * (1.0 - 0.7 * m / max(Le, 0.1));
    // broken: holes that open as it thins (the rock shows through from the first moment)
    float holes = smoothstep(0.25 + 0.35 * smoothstep(0.3, 1.8, ta), 0.75 + 0.2 * smoothstep(0.3, 1.8, ta), fbm(vec2(arc * 3.1, m * 2.2 - 1.5 * ta)) + 0.25 * vn(vec2(arc * 11.0, m * 7.0)));
    float a = sA * 0.8 * cover * holes * exp(-max(ta - 0.4, 0.0) / ${f(SHEET.CROWN_TAU)});
    if (a < 0.01) discard;
    o = vec4(white, a);
    return;
  }
  // ---- the bench: the backwash's white, the foam it leaves, the band at the cliff's foot
  float d = m, L = ${f(SHEET.BW_L)};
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
  // patches and streaks carried out with the backwash (drawn out along it) and squeezed back in by the bore; within
  // a patch a lace of small cells (bubbles' rafts), filled in only where the white is fresh and thick
  float stretch = (1.0 + 0.3 * min(xb, 8.0)) / gather;
  vec2 uv = vec2(arc, d / stretch + 0.3 * min(max(tau, 0.0), 3.0));
  float patches = 0.55 * fbm(uv * vec2(0.33, 0.55) + 5.0) + 0.45 * vn(vec2(arc * 1.4, 0.3 * uv.y + 2.0));
  float cover = smoothstep(0.78 - 0.62 * amt, 0.98 - 0.62 * amt, patches + 0.12 * vn(uv * 3.1));
  vec2 c = cells(uv * vec2(1.7, 1.25) + 0.6 * vec2(vn(uv * 0.9 + 3.0), vn(uv * 0.9 + 9.0)));
  float lace = 1.0 - smoothstep(0.03, 0.2 + 0.25 * amt, c.y - c.x);
  float dense = smoothstep(0.45, 0.95, amt) * (0.35 + 0.65 * smoothstep(0.3, 0.7, fbm(uv * 1.3 + 1.0)));
  float a = cover * mix(0.75 * lace, 0.9, dense) * (0.5 + 0.5 * amt);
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
  const aP = gl.getAttribLocation(prog, "aP"), aC = gl.getAttribLocation(prog, "aC");
  gl.enableVertexAttribArray(aP); gl.vertexAttribPointer(aP, 3, gl.FLOAT, false, SHEET_V * 4, 0);
  gl.enableVertexAttribArray(aC); gl.vertexAttribPointer(aC, 4, gl.FLOAT, false, SHEET_V * 4, 12);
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
