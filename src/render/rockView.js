// 0.13 #129, stage 3: the burst where a bore meets the cliff. Points, stateless: a point belongs to one cliff station
// (drawn by hash) and its whole path is a function of its age, the time since that station's last impact (the
// stations' texture, breakRock.js rows 4 to 6 and 11: the clock tauW, the jet's speed, the cliff point and the face's
// normal) less its own delay in the jet. Where the station's slot has turned to the next wave, the wave before's
// impact is at tauW + T, with its own jet speed: a burst and its mist live out their 3 to 8 s.
// The maths is rockSpray.js's (the same formulas, the same constants): a sheet thrown up the face, ballistic, until
// it breaks up; then drops (0.5-4 mm), spume (50-500 um) or mist (under 50 um) under quadratic drag in closed form,
// carried off by the wind. A point ends on the water or on the island's top (overtopping on a low cliff is real).
// The points are sprites far bigger than a drop: each stands for the many in its bit of the cloud; their alpha, not
// their number, is the cloud's thickness. Lit white by the sky, brighter looking toward the sun through the spray
// (forward scatter). ?rockspray=0: not drawn. No fragment samplers; uLip on LIP_TEX_UNIT, set at link.
import { BREAK_RAYS } from "../physics/breakers.js";
import { ROCK_ON } from "../physics/breakLip.js";
import { GRAVITY } from "../physics/gravity.js";
import { SPRAY } from "../physics/rockSpray.js";
import { LIP_TEX_UNIT } from "./lipView.js";

const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const ROCK_SPRAY_ON = ROCK_ON && Q.get("rockspray") !== "0";
export const ROCK_SPRAY_N = Math.max(1000, Math.min(2000000, Number(Q.get("rocksprayn")) || 300000));
// ?rockpop=a|b|c: one population alone (drops, spume, mist): a debug view
const POP_ONLY = { a: 0, b: 1, c: 2 }[Q.get("rockpop")] ?? -1;
const f = (v) => Number(v).toFixed(5);
const rad = (d) => f((d * Math.PI) / 180);

export function createRockView(gl) {
  const S = SPRAY, GK = S.GK;
  const vs = `#version 300 es
precision highp float;
uniform highp sampler2D uLip; uniform mat4 viewProj; uniform vec3 uEye; uniform vec3 uSun; uniform vec3 dayTint;
uniform vec2 uWind;   // the air's velocity at spray height, m/s (x, z)
uniform float uPer;   // the swell's period, s
uniform float uPx;
out vec4 vCol; out float vSoft; out float vSeed;
const float G = ${f(GRAVITY)};
float hsh(float n) { return fract(sin(n * 12.9898 + 78.233) * 43758.5453); }
// Gunn & Kinzer (1949): the terminal speed of a drop D mm across
float vtOf(float D) {
  if (D <= ${f(GK[0][0])}) return ${f(GK[0][1])} * (D / ${f(GK[0][0])}) * (D / ${f(GK[0][0])});
${GK.slice(1).map((r, i) => `  if (D <= ${f(r[0])}) return mix(${f(GK[i][1])}, ${f(r[1])}, (D - ${f(GK[i][0])}) / ${f(r[0] - GK[i][0])});`).join("\n")}
  return ${f(GK[GK.length - 1][1])};
}
float lnCosh(float x) { x = abs(x); return x + log(1.0 + exp(-2.0 * x)) - 0.693147; }
void main() {
  float id = float(gl_VertexID);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vCol = vec4(0.0); vSoft = 0.0; vSeed = 0.0;
  float rp = hsh(id * 0.377 + 3.0);
  int pop = rp < ${f(S.SHARE_A)} ? 0 : rp < ${f(S.SHARE_A + S.SHARE_B)} ? 1 : 2;
  if (${POP_ONLY} >= 0 && pop != ${POP_ONLY}) return;
  float r1 = hsh(id * 0.731 + 1.0), r2 = hsh(id * 1.913 + 2.0), r3 = hsh(id * 0.71 + 13.17), r4 = hsh(id * 1.37 + 5.0), r5 = hsh(id * 2.1 + 3.7);
  float r6 = hsh(id * 0.9 + 5.3), r7 = hsh(id * 0.3 + 9.1), r8 = hsh(id * 3.1 + 2.3), r9 = hsh(id * 0.53 + 6.1), r10 = hsh(id * 1.71 + 4.4);
  float life = pop == 0 ? ${f(S.LIFE_A)} : pop == 1 ? mix(${f(S.LIFE_B[0])}, ${f(S.LIFE_B[1])}, r2) : mix(${f(S.LIFE_C[0])}, ${f(S.LIFE_C[1])}, r2);
  // its station: the first cliff station of four drawn (which stations are cliffs does not change wave to wave, so a
  // point keeps its place)
  int q = 0; vec4 c4, c5, c6, c11; bool got = false;
  for (int i = 0; i < 4; i += 1) {
    q = int(fract(r1 + float(i) * 0.61803) * ${BREAK_RAYS}.0);
    c6 = texelFetch(uLip, ivec2(q, 6), 0);
    if (c6.x > 0.0) { got = true; break; }
  }
  if (!got) return;
  c4 = texelFetch(uLip, ivec2(q, 4), 0); c5 = texelFetch(uLip, ivec2(q, 5), 0); c11 = texelFetch(uLip, ivec2(q, 11), 0);
  // its age: since this wave's impact, or the one before's, less its own delay in the jet
  float te = ${f(S.EMIT)} * r3 * r3, age = c5.x - te, vj = c11.x, str = c5.w, Hw = c5.y;
  if (!(age >= 0.0 && age < life && str > 0.0)) { age = c5.x + uPer - te; vj = c11.y; str = c11.z; Hw = c11.w; }
  if (!(age >= 0.0 && age < life && str > 0.0)) return;
  // how many: by the stretch's strength and the jet's speed (none off an undular bore)
  if (r4 > str * smoothstep(0.4, 3.0, vj)) return;
  // the point's own share of kappa (near enough normal: three hashes' sum)
  float v = vj * exp(${f(S.SIGMA_POINT)} * 2.0 * (r5 + r6 + r7 - 1.5));
  // (the sheet goes up in fingers, half a metre of cliff each, not as a wall: rspa.2015.0397. ASSUMPTION: their
  // spread, 0.65 to 1.2 of the speed; a finger is one of the two halves of a station's width, new each impact)
  float finger = hsh(float(q * 2 + (r10 < 0.5 ? 0 : 1)) * 1.7 + fract(vj * 37.0) * 91.0);
  v *= mix(0.65, 1.2, finger * finger);
  float th = ${rad(S.TILT)} + ${rad(S.TILT_J)} * (2.0 * r8 - 1.0), ph = ${rad(S.FAN)} * (2.0 * r9 - 1.0);
  vec2 n = c4.zw, tg = vec2(-n.y, n.x), hd = n * cos(ph) + tg * sin(ph);
  float ve = v * ${f(Math.sqrt(S.LOSS))};
  vec3 V = vec3(hd.x * sin(th), cos(th), hd.y * sin(th)) * ve;
  // (not before half its rise time: a fast sheet carries its water most of the way up)
  float tb = max(mix(${f(S.TB1)}, ${f(S.TB0)}, smoothstep(${f(S.TB_V0)}, ${f(S.TB_V1)}, v)), ${f(S.TB_RISE)} * V.y / G);
  // the sheet: from the water piled on the wall (the bore's height), ballistic
  vec2 x0 = c4.xy + tg * (r10 - 0.5) * 0.9 + n * 0.15;
  float ts = min(age, tb);
  vec3 p = vec3(x0.x, Hw * r2, x0.y) + V * ts - vec3(0.0, 0.5 * G * ts * ts, 0.0);
  float D = pop == 0 ? ${f(S.D_A[0])} * pow(${f(S.D_A[1] / S.D_A[0])}, r6) : pop == 1 ? ${f(S.D_B[0])} * pow(${f(S.D_B[1] / S.D_B[0])}, r6) : ${f(S.D_C[0])} * pow(${f(S.D_C[1] / S.D_C[0])}, r6);
  float s = max(age - tb, 0.0);
  if (age > tb) {
    // a drop: quadratic drag in closed form (rockSpray.js)
    float vt = vtOf(D), tau = vt / G, w0 = V.y - G * tb, dy;
    if (w0 <= 0.0) dy = -vt * tau * lnCosh(s / tau);
    else {
      float a = atan(w0 / vt), tu = tau * a;
      dy = s < tu ? vt * tau * log(cos(a - s / tau) / cos(a)) : 0.5 * vt * tau * log(1.0 + w0 * w0 / (vt * vt)) - vt * tau * lnCosh((s - tu) / tau);
    }
    p.y += dy;
    p.xz += uWind * s + (V.xz - uWind) * tau * (1.0 - exp(-s / tau));
  }
  // spume and mist spread as they go (the air's own churn: a puff's middle wanders as the puff grows), up and down
  // as well as sideways, so they hang as a ragged haze and not as a level sheet. ASSUMPTION: 0.5 and 1.1 m sqrt(s).
  if (pop > 0) p += (vec3(hsh(id * 0.47 + 8.1), hsh(id * 0.83 + 1.9), hsh(id * 1.29 + 6.7)) - 0.5) * vec3(1.0, 0.8, 1.0) * (pop == 1 ? 0.5 : 1.1) * sqrt(s) * 2.0;
  // it ends on the water, or on the island (inside the cliff's line and under its top): a drop that lands, spume
  // that settles on the rock. Mist goes on over the top with the wind.
  if (p.y < 0.0) return;
  float over = step(dot(p.xz - c4.xy, n), 0.0);
  if (over > 0.5 && p.y < c6.z + (pop == 1 ? 0.25 : 0.05)) return;
  // what is drawn: the sheet's dense white; drops; spume thinning as it spreads; mist: many small faint puffs near
  // the wall that grow and thin out, each far too thin to hide what is behind it (the rock shows through the haze)
  float drop = smoothstep(0.0, 0.12, s);
  float sizeM, al;
  if (pop == 0) { sizeM = mix(0.05, 0.13, r10) * (1.0 + 0.4 * s); al = 0.6; }
  else if (pop == 1) { sizeM = 0.2 + 0.4 * s + 0.2 * r10; al = 0.055 / (1.0 + 1.5 * s); }
  else { sizeM = 0.3 + 0.8 * sqrt(s) * (0.7 + 0.6 * r10); al = 0.016 * 0.3 / sizeM; }
  sizeM = mix(mix(0.12, 0.24, r10), sizeM, drop); al = mix(0.38, al, drop);
  al *= smoothstep(0.0, 0.04, age) * (1.0 - smoothstep(0.7 * life, life, age));
  vec4 qp = viewProj * vec4(p, 1.0);
  float px = sizeM * uPx / max(qp.w, 0.05);
  gl_PointSize = clamp(px, 1.5, 200.0);
  al *= clamp(px * px / 2.25, 0.0, 1.0) * mix(0.15, 1.0, smoothstep(1.5, 5.0, qp.w));
  // light: the sky's white, and the sun through the spray when looking toward it
  vec3 L = normalize(uSun), vd = normalize(p - uEye);
  float fs = pow(max(dot(vd, L), 0.0), 6.0) * smoothstep(-0.05, 0.15, L.y);
  float white = mix(mix(0.9, 0.8, float(pop) * 0.5), 0.97, 1.0 - drop);
  vCol = vec4(mix(vec3(0.74, 0.81, 0.87), vec3(0.98), white) * dayTint * (1.0 + 0.8 * fs), al);
  vSoft = pop == 0 ? 0.0 : drop * (pop == 2 ? 1.0 : 0.6); vSeed = r7 * 61.0 + r9 * 17.0;
  gl_Position = qp;
}`;
  const fs = `#version 300 es
precision highp float;
in vec4 vCol; in float vSoft; in float vSeed; out vec4 o;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 x) { vec2 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
  if (r2 > 1.0 || vCol.a <= 0.0005) discard;
  // lit from above
  vec3 col = vCol.rgb * mix(0.86, 1.0, clamp(0.5 - 0.5 * c.y, 0.0, 1.0));
  float a = vCol.a * exp(-mix(2.5, 3.5, vSoft) * r2) * (1.0 - r2);
  // a puff of spume or mist is no disc: its edge is torn (a noise of the puff's own, eating in from the rim)
  if (vSoft > 0.0) {
    float nz = 0.6 * vn(c * 1.7 + vSeed) + 0.4 * vn(c * 3.9 + 1.7 * vSeed);
    a *= mix(1.0, smoothstep(0.15 + 0.5 * r2, 0.55 + 0.5 * r2, nz) * 1.8, vSoft);
  }
  o = vec4(col, a);
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("rock spray compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("rock spray link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const k of ["uLip", "viewProj", "uEye", "uSun", "dayTint", "uWind", "uPer", "uPx"]) U[k] = gl.getUniformLocation(prog, k);
  // the station sampler's unit at link (an unset sampler sits on unit 0 and can share it with another type)
  { const was = gl.getParameter(gl.CURRENT_PROGRAM); gl.useProgram(prog); gl.uniform1i(U.uLip, LIP_TEX_UNIT); gl.useProgram(was); }
  const vao = gl.createVertexArray();
  return {
    // tex: the stations' texture (lipView.js); wind: [x, z] m/s at 10 m; period: the swell's, s
    draw(tex, vp, eye, sun, wind, period) {
      if (!tex || !(period > 0)) return;
      const cullOn = gl.isEnabled(gl.CULL_FACE), blendOn = gl.isEnabled(gl.BLEND), depthOn = gl.isEnabled(gl.DEPTH_TEST);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U.uLip, LIP_TEX_UNIT); gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.uEye, eye[0], eye[1], eye[2]); gl.uniform3f(U.uSun, sun[0], sun[1], sun[2]);
      { const d = globalThis.__oceanDay; gl.uniform3f(U.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      gl.uniform2f(U.uWind, S.WIND * wind[0], S.WIND * wind[1]); gl.uniform1f(U.uPer, period);
      gl.uniform1f(U.uPx, Math.hypot(vp[1], vp[5], vp[9]) * 0.5 * gl.getParameter(gl.VIEWPORT)[3]);
      gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.enable(gl.BLEND);
      gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      gl.depthMask(false);
      gl.drawArrays(gl.POINTS, 0, ROCK_SPRAY_N);
      gl.depthMask(true);
      if (cullOn) gl.enable(gl.CULL_FACE); if (!blendOn) gl.disable(gl.BLEND); if (!depthOn) gl.disable(gl.DEPTH_TEST);
      gl.bindVertexArray(null);
    },
  };
}
