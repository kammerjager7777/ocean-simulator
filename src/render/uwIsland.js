// #108 pass 2 (0.11.1): the island above the water, for Snell's window. The sea shader draws the dry land itself (the
// sea mesh raised onto the bed, with its sand and rock), and nothing of that is in the cube the window reads
// (underwater.js createUwEnv). So the land above still water is drawn into the cube here: a mesh of the physics bed
// (sandbarBed, the same curve the sea's islandBed is), cut at the still water (the sea hides the rest), lit by the
// sun and the sky with the sea shader's own sand (dry 0.86 / 0.82 / 0.74, darker where damp) and the rocky type's
// basalt, at the brightness the land has on screen from the air (flat dry sand at 11:00: sRGB 166 / 159 / 143,
// measured). Display-encoded and times dayTint, as the dome and the boat are in that cube.
// One program, no sampler (the sea's 16 units are not touched: the window still reads the one cube).
import { sandbarBed } from "../physics/island.js";

const VS = `#version 300 es
layout(location=0) in vec3 pos; layout(location=1) in vec3 nrm; layout(location=2) in float kind;
uniform mat4 uVP;
out vec3 vW; out vec3 vN; out float vK;
void main() { vW = pos; vN = nrm; vK = kind; gl_Position = uVP * vec4(pos, 1.0); }`;

const FS = `#version 300 es
precision highp float;
in vec3 vW; in vec3 vN; in float vK;
uniform vec3 uSun;    // the sun, unit
uniform vec3 uSunE;   // the sun's light on a surface facing it, against flat ground at 11:00 (colour x day / sin elev at 11:00)
uniform vec3 uAmb;    // the sky's light (its colour against noon)
uniform vec3 uTint;   // dayTint
uniform float uClip;  // the still water: below it the sea covers the land
out vec4 o;
void main() {
  if (vW.y < uClip) discard;
  vec3 n = normalize(vN);
  // dry sand, damp toward the waterline (the sea shader's dry colour; damp sand about 0.6 of it); the rocky type's basalt
  vec3 sand = vec3(0.86, 0.82, 0.74) * mix(0.62, 1.0, smoothstep(0.05, 0.45, vW.y - uClip));
  vec3 rock = vec3(0.235, 0.215, 0.2);
  vec3 alb = pow(mix(sand, rock, vK), vec3(2.2));
  // 0.54: flat dry sand at 11:00 on screen (166, 159, 143) is 0.54 of its albedo, linear; 30% of it the sky's
  vec3 E = 0.54 * (0.3 * uAmb + 0.7 * uSunE * max(dot(n, uSun), 0.0));
  o = vec4(pow(alb * E, vec3(1.0 / 2.2)) * uTint, 1.0);
}`;

export function createUwIsland(gl) {
  const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error("uwIsland: " + gl.getShaderInfoLog(s)); return s; };
  const prog = gl.createProgram();
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VS)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FS)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error("uwIsland link: " + gl.getProgramInfoLog(prog));
  const U = {}; for (const n of ["uVP", "uSun", "uSunE", "uAmb", "uTint", "uClip"]) U[n] = gl.getUniformLocation(prog, n);
  const vao = gl.createVertexArray(), vb = gl.createBuffer(), ib = gl.createBuffer();
  let built = null, count = 0;

  // The land and a strip of the shallows round it (whatever is above still water at any tide the mesh is cut at).
  function build(I, depth) {
    const bed = (x, z) => sandbarBed(x, z, depth, I);
    let rL = 0;
    for (let a = 0; a < 72; a++) {
      const c = Math.cos(a * Math.PI / 36), s = Math.sin(a * Math.PI / 36);
      for (let r = 0; r < I.Rbank; r += 0.5) if (bed(I.cx + c * r, I.cz + s * r) > -0.4) rL = Math.max(rL, r);
    }
    const R = rL + 3, n = Math.max(8, Math.min(240, Math.ceil(2 * R / 0.55))), d = 2 * R / n, W = n + 1;
    const Y = new Float32Array(W * W);
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) Y[j * W + i] = bed(I.cx - R + i * d, I.cz - R + j * d);
    const v = new Float32Array(W * W * 7);
    const at = (i, j) => Y[Math.min(W - 1, Math.max(0, j)) * W + Math.min(W - 1, Math.max(0, i))];
    for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
      const k = (j * W + i) * 7, y = at(i, j);
      const gx = (at(i + 1, j) - at(i - 1, j)) / (2 * d), gz = (at(i, j + 1) - at(i, j - 1)) / (2 * d), l = Math.hypot(gx, 1, gz);
      v[k] = I.cx - R + i * d; v[k + 1] = y; v[k + 2] = I.cz - R + j * d;
      v[k + 3] = -gx / l; v[k + 4] = 1 / l; v[k + 5] = -gz / l;
      v[k + 6] = I.type === "rocky" ? 1 : 0; // the rocky island is rock above the water (view.js sfRock: rock from the crown down)
    }
    const idx = [];
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const a = j * W + i, b = a + 1, c = a + W, e = c + 1;
      if (Math.max(Y[a], Y[b], Y[c], Y[e]) > -0.05) idx.push(a, c, b, b, c, e);
    }
    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, v, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
    gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
    gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    gl.bindVertexArray(null);
    count = idx.length;
  }

  return {
    // o: { I (the live island), depth, sun (air, any length), sunC, day, amb (rgb), tint, storm, sun11 (the 11:00 sun) }
    draw(vp, o) {
      if (!o.I) return;
      const key = o.I;
      if (built !== key) { build(o.I, o.depth); built = key; }
      if (!count) return;
      const L = Math.hypot(o.sun[0], o.sun[1], o.sun[2]) || 1, s = o.sun.map((v) => v / L);
      const s11 = o.sun11 ? o.sun11[1] / (Math.hypot(o.sun11[0], o.sun11[1], o.sun11[2]) || 1) : 0.425;
      const k = Math.max(0, o.day) * (1 - Math.min(1, Math.max(0, o.storm || 0))) / Math.max(s11, 0.05);
      const sc = o.sunC || [1, 1, 1], am = o.amb || [1, 1, 1], t = o.tint || [1, 1, 1];
      gl.useProgram(prog);
      gl.uniformMatrix4fv(U.uVP, false, vp);
      gl.uniform3f(U.uSun, s[0], s[1], s[2]);
      gl.uniform3f(U.uSunE, sc[0] * k, sc[1] * k, sc[2] * k);
      gl.uniform3f(U.uAmb, am[0], am[1], am[2]);
      gl.uniform3f(U.uTint, t[0], t[1], t[2]);
      gl.uniform1f(U.uClip, 0.0);
      const dt = gl.isEnabled(gl.DEPTH_TEST), cf = gl.isEnabled(gl.CULL_FACE), bl = gl.isEnabled(gl.BLEND);
      gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.BLEND); gl.depthMask(true);
      gl.bindVertexArray(vao); gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, 0); gl.bindVertexArray(null);
      if (!dt) gl.disable(gl.DEPTH_TEST); if (cf) gl.enable(gl.CULL_FACE); if (bl) gl.enable(gl.BLEND);
    },
  };
}
