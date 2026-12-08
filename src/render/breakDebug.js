// 0.12 #112, ?curldbg=1: the break lines (breakers.js) drawn on the island's bed, coloured by the kind of
// breaker, over the finished frame (no depth test: a debug view, read through the water and the island).
// The swell's line is solid, the wind sea's peak band's dashed and thinner. Green spilling, orange plunging,
// magenta collapsing or surging, grey where the wave reaches the waterline unbroken. The line is left open where
// it steps from one break zone to another (an outer bar, an arrival's cut line). A small table (bottom
// left) gives each train's numbers on the line straight into it and the medians of the side facing it.
// 0.13 #129, ?rockdbg=1 (or with ?curldbg=1): the cliff points of the surging stretches (breakRock.js) on the
// waterline, coloured by the height of the bore that reaches them (blue 0, through green and yellow, to red at
// 2.5 m), and a line of their front medians in the table.
import { BREAK_STRIDE, BREAK_NAMES, BREAK_GAMMA } from "../physics/breakers.js";
import { ROCK_DBG_HW } from "../physics/breakRock.js";

const COLORS = [[0.62, 0.66, 0.7], [0.2, 0.95, 0.25], [1.0, 0.5, 0.05], [1.0, 0.15, 0.9]];
const css = (c) => `rgb(${c.map((v) => Math.round(v * 255)).join(",")})`;

// the bore's height as a colour, t = Hw / ROCK_DBG_HW
const RAMP = [[0.1, 0.25, 1.0], [0.1, 0.9, 0.9], [0.3, 1.0, 0.2], [1.0, 0.95, 0.1], [1.0, 0.1, 0.05]];
const rampAt = (t) => { const u = Math.min(0.9999, Math.max(0, t)) * 4, i = Math.floor(u), f = u - i; return RAMP[i].map((v, k) => v + (RAMP[i + 1][k] - v) * f); };

export function createBreakDebug(gl, opts = {}) {
  const LINES = opts.lines !== false, ROCK = !!opts.rock;
  const vs = `#version 300 es
in vec4 aP;   // the break point (x, bed y, z), and which side of the line this vertex is (-1, 1)
in vec4 aT;   // the line's direction there (x, z), metres along the line, the kind
in float aW;  // the line's width, pixels (under 0: dashed)
uniform mat4 viewProj; uniform vec3 eye; uniform float pixAngle;
out float vArc; out float vKind; out float vSide; out float vDash;
void main() {
  vec3 p = vec3(aP.x, aP.y + 0.05, aP.z);
  float d = max(distance(p, eye), 1.0);
  float w = max(0.25, 0.5 * abs(aW) * d * pixAngle); // half the width, metres
  vec2 across = vec2(-aT.y, aT.x);
  p.xz += across * aP.w * w;
  vArc = aT.z / (2.0 * w); vKind = aT.w; vSide = aP.w; vDash = aW < 0.0 ? 1.0 : 0.0;
  gl_Position = viewProj * vec4(p, 1.0);
}`;
  const fs = `#version 300 es
precision highp float;
in float vArc; in float vKind; in float vSide; in float vDash; out vec4 o;
void main() {
  if (vDash > 0.5 && fract(vArc / 5.0) > 0.55) discard;
  vec3 c = vKind < 0.5 ? vec3(${COLORS[0].join(", ")}) : vKind < 1.5 ? vec3(${COLORS[1].join(", ")}) : vKind < 2.5 ? vec3(${COLORS[2].join(", ")}) : vec3(${COLORS[3].join(", ")});
  if (vKind >= 10.0) { // a cliff point: the bore's height there (kind 10 + Hw / full scale)
    float u = clamp(vKind - 10.0, 0.0, 0.9999) * 4.0;
    vec3 r0 = u < 1.0 ? vec3(${RAMP[0].join(", ")}) : u < 2.0 ? vec3(${RAMP[1].join(", ")}) : u < 3.0 ? vec3(${RAMP[2].join(", ")}) : vec3(${RAMP[3].join(", ")});
    vec3 r1 = u < 1.0 ? vec3(${RAMP[1].join(", ")}) : u < 2.0 ? vec3(${RAMP[2].join(", ")}) : u < 3.0 ? vec3(${RAMP[3].join(", ")}) : vec3(${RAMP[4].join(", ")});
    c = mix(r0, r1, fract(u));
  }
  float edge = smoothstep(1.0, 0.55, abs(vSide));
  // the frame is linear until it is presented: the table's colours, as the screen will show them
  o = vec4(pow(mix(vec3(0.02), c, edge), vec3(2.2)), vKind < 0.5 ? 0.45 : 0.95);
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("curldbg compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("curldbg link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const n of ["viewProj", "eye", "pixAngle"]) U[n] = gl.getUniformLocation(prog, n);
  const A = { aP: gl.getAttribLocation(prog, "aP"), aT: gl.getAttribLocation(prog, "aT"), aW: gl.getAttribLocation(prog, "aW") };
  const vao = gl.createVertexArray(), buf = gl.createBuffer();
  const rvao = gl.createVertexArray(), rbuf = gl.createBuffer();
  let version = -1, count = 0, legend = null, rockVersion = -1, rockCount = 0, lastB = null, lastRock = null;
  const V = 9;
  const attribs = () => {
    gl.enableVertexAttribArray(A.aP); gl.vertexAttribPointer(A.aP, 4, gl.FLOAT, false, V * 4, 0);
    gl.enableVertexAttribArray(A.aT); gl.vertexAttribPointer(A.aT, 4, gl.FLOAT, false, V * 4, 16);
    gl.enableVertexAttribArray(A.aW); gl.vertexAttribPointer(A.aW, 1, gl.FLOAT, false, V * 4, 32);
  };
  // the cliff points: a band along the waterline from each cliff station to the next
  function buildRockLine(R) {
    const n = R.cliff.length, data = new Float32Array(n * 6 * V);
    let o = 0, arc = 0;
    for (let q = 0; q < n; q += 1) {
      const q1 = (q + 1) % n;
      if (!R.cliff[q] || !R.cliff[q1]) continue;
      const dx = R.CX[q1] - R.CX[q], dz = R.CZ[q1] - R.CZ[q], seg = Math.hypot(dx, dz);
      if (seg < 1e-4 || seg > 4) continue;
      const tx = dx / seg, tz = dz / seg, ka = 10 + Math.min(0.9999, R.Hw[q] / ROCK_DBG_HW);
      const va = (side) => [R.CX[q], 0, R.CZ[q], side, tx, tz, arc, ka, 7];
      const vb = (side) => [R.CX[q1], 0, R.CZ[q1], side, tx, tz, arc + seg, ka, 7];
      for (const v of [va(-1), va(1), vb(-1), va(1), vb(1), vb(-1)]) { data.set(v, o); o += V; }
      arc += seg;
    }
    rockCount = o / V;
    gl.bindVertexArray(rvao); gl.bindBuffer(gl.ARRAY_BUFFER, rbuf); gl.bufferData(gl.ARRAY_BUFFER, data.subarray(0, o), gl.DYNAMIC_DRAW);
    attribs();
    gl.bindVertexArray(null);
  }

  function build(B) {
    const n = B.rays, S = BREAK_STRIDE;
    const data = new Float32Array(B.trains.length * n * 6 * V);
    let o = 0;
    for (const t of LINES ? B.trains : []) {
      const P = t.pts, wPix = t.id === "swell" ? 5 : -3;
      let arc = 0;
      const dirAt = (q) => { const a = ((q - 1 + n) % n) * S, b = ((q + 1) % n) * S; const dx = P[b] - P[a], dz = P[b + 1] - P[a + 1], l = Math.hypot(dx, dz) || 1; return [dx / l, dz / l]; };
      for (let q = 0; q < n; q += 1) {
        const q1 = (q + 1) % n, a = q * S, b = q1 * S;
        const seg = Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1]);
        // where the line steps from one break zone to another (an outer bar that only part of the shore's waves
        // break on; an arrival's cut line) the two points are not neighbours on a line: no segment
        if (seg > 1.5 + 6 * ((2 * Math.PI) / n) * Math.max(P[a + 11], P[b + 11])) { arc += seg; continue; }
        const da = dirAt(q), db = dirAt(q1);
        // one kind a segment (its first point's), so a colour never blends into the next
        const va = (side) => [P[a], P[a + 2], P[a + 1], side, da[0], da[1], arc, P[a + 9], wPix];
        const vb = (side) => [P[b], P[b + 2], P[b + 1], side, db[0], db[1], arc + seg, P[a + 9], wPix];
        for (const v of [va(-1), va(1), vb(-1), va(1), vb(1), vb(-1)]) { data.set(v, o); o += V; }
        arc += seg;
      }
    }
    count = o / V;
    gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    attribs();
    gl.bindVertexArray(null);
  }

  function table(B, rock) {
    if (typeof document === "undefined") return;
    if (!legend) {
      legend = document.createElement("pre");
      legend.id = "curldbg";
      legend.style.cssText = "position:fixed;left:12px;bottom:64px;z-index:9999;margin:0;padding:8px 10px;background:rgba(6,14,22,0.78);color:#dfe9f2;font:11px/1.45 ui-monospace,Menlo,monospace;border-radius:6px;pointer-events:none;white-space:pre";
      document.body.appendChild(legend);
    }
    const f = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "  - " : v.toFixed(d));
    const sw = (k) => `<span style="color:${css(COLORS[k])}">■ ${BREAK_NAMES[k]}</span>`;
    const lines = [`break line (H = ${BREAK_GAMMA} h) on the ${B.type}, shelf ${f(B.depth, 1)} m   ${sw(1)}  ${sw(2)}  ${sw(3)}  ${sw(0)}`,
      "train        H0    T    | into it: hb    Hb   slope  xi0  kind               | facing side: hb   slope  xi0   spill/plunge/surge"];
    if (!LINES) lines.length = 0;
    for (const t of LINES ? B.trains : []) {
      const p = t.summary.point, s = t.summary.front;
      lines.push(`${(t.id === "swell" ? "swell ──" : "wind  - -").padEnd(10)} ${f(t.H0).padStart(5)} ${f(t.T, 1).padStart(5)}  |        ${f(p.hb).padStart(5)} ${f(p.Hb).padStart(5)} ${f(p.slopeDeg, 1).padStart(5)}° ${f(Math.min(p.xi0, 99)).padStart(5)}  ${BREAK_NAMES[p.kind].padEnd(18)} |            ${f(s.hb).padStart(5)} ${f(s.slopeDeg, 1).padStart(5)}° ${f(s.xi0).padStart(5)}   ${Math.round(100 * s.spilling)}/${Math.round(100 * s.plunging)}/${Math.round(100 * s.surging)} %`);
    }
    if (ROCK) {
      // #129: the rock stations (breakRock.js): the medians over the cliff stations of the side facing the swell
      const sw2 = (v) => `<span style="color:${css(rampAt(v / ROCK_DBG_HW))}">■</span>${v}`;
      const s = rock && rock.summary, m = s && s.front;
      if (!s) lines.push("rock ━━      no swell line");
      else {
        lines.push(`rock ━━   ${s.cliff} cliff stations of ${s.breaking} breaking (surge/plunge/spill ${s.cliffKinds.join("/")}), ${m.count} facing the swell; collapse on ${s.collapse}   bore height at the cliff: ${[0, 0.6, 1.2, 1.9, 2.5].map(sw2).join(" ")} m`);
        lines.push(`  facing side, at the cliff: h1 ${f(m.h1)}  Hw ${f(m.Hw)}  c ${f(m.c)}  u ${f(m.u)}  Fr ${f(m.Fr)}  | R_green ${f(m.R_green)} (cliff top ${f(s.yTop)})  v0 ${f(m.v0)}  | path ${f(m.Lp, 1)} m, ${f(m.Tp)} s  Kr ${f(m.Kr)}`);
      }
    }
    legend.innerHTML = lines.join("\n");
  }

  return {
    draw(B, vp, eye, pixAngle, rock = null) {
      if (!B || !B.trains) return;
      const rv = ROCK && rock ? rock.version : -1;
      if (B.version !== version || rv !== rockVersion || B !== lastB || rock !== lastRock) {
        if (B.version !== version) build(B);
        if (ROCK && rock && rv !== rockVersion) buildRockLine(rock);
        if (!rock) rockCount = 0;
        version = B.version; rockVersion = rv; lastB = B; lastRock = rock;
        table(B, rock);
      }
      if (!count && !rockCount) return;
      const depthOn = gl.isEnabled(gl.DEPTH_TEST), blendOn = gl.isEnabled(gl.BLEND), cullOn = gl.isEnabled(gl.CULL_FACE);
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.eye, eye[0], eye[1], eye[2]); gl.uniform1f(U.pixAngle, pixAngle);
      gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.enable(gl.BLEND);
      gl.depthMask(false);
      if (count) gl.drawArrays(gl.TRIANGLES, 0, count);
      if (rockCount) { gl.bindVertexArray(rvao); gl.drawArrays(gl.TRIANGLES, 0, rockCount); }
      gl.depthMask(true);
      if (depthOn) gl.enable(gl.DEPTH_TEST); if (cullOn) gl.enable(gl.CULL_FACE); if (!blendOn) gl.disable(gl.BLEND);
      gl.bindVertexArray(null);
    },
  };
}
