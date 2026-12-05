// v0.14 #131 stage 2b: FLIP breaker boxes in the live island sim (?flip=1, with island=1). PLAN.md "Box size",
// "Seeding", "Ocean-driven boundaries", "Budgets", "WebGPU feature detection"; brief-2b.md.
//
// A plunging stretch of the swell's break line (breakLip.js: the stations with a plunging strength) gets a box of
// Narrow Band FLIP water a few seconds before its crest breaks. The box is seeded from the sea that is drawn there
// (islandGpu.gridProbe: the FFT sea, the shore swell and the solver's water, without the lip's own shaping), is
// driven by that sea at its four vertical faces (relaxation zones), travels with the crest along a fixed strip of
// the bed (the track), and is given back after the bore has run. While it lives, the stations it covers carry no
// lip (their strengths go to 0 before the view reads them), the sea's sheet is lowered under it (fftView.js,
// flipSink) and its own marching-cubes surface is read back and drawn into the WebGL scene.
//
// Frames. Track frame of a box: X along the stretch's mean heading (shoreward), Y world up, Z along the crest,
// origin O (world x, z) at the back left corner at spawn. world = O + X ex + Z ez, ez = (-ex.z, ex.x).
// The solver works in track coordinates; the grid's origin is (shift h, y0, 0) and shift grows as the box travels.
//
// URL: ?flipmax= live boxes (1)  ?fliph= cell size over the plan's Hb/14 (1.25)  ?flipcells= cells a box (1.2e6)  ?flipcap= particles a box (400000)
//      ?flipview=surface|particles|both  ?flipkv= volume control gain 1/s (0)  ?flipsor= SOR iterations (120)
//      ?fliplead= seconds before the break a box is made (2)  ?fliplod=0
//      ?flipfloor= the box's floor in break depths (1.5)  ?flipeta=drawn the box follows the drawn sea, the solver's water included
//      ?flipdiag=1 __flip.diag(id): the box's middle slice (numbers and a picture)  ?fliprecentre=0 the box laid on the tracker's crest, not the sea's own
//      ?flipsides=free the side walls closed and free-slip (default: all four faces driven by the ocean)
//      ?flipamp=1 the seeded wave and targets scaled to the stations' height
import { sandbarBed } from "../physics/island.js";
import { BREAK_RAYS } from "../physics/breakers.js";
import { LIP_ROWS, lipLandTime } from "../physics/breakLip.js";
import { initFlipGpu, flipFallback, flipCompileAll } from "./flipGpu.js";
import { createFlipSolver, flipSolverSources, FLIP_ALPHA } from "./flipSolver.js";
import { flipPrelude, flipRadius, BOX_BED_WGSL, PARTICLE_BYTES } from "./flipKernels.js";
import { createFlipSurface, flipSurfaceSources } from "./flipSurface.js";

const GHOST = 2, ZONE = 4, ZW = GHOST + ZONE;      // cells: the ocean's own values, then the blend (w = (1 - s)^2)
const LEAD_DEF = 2.0;                              // s before the break a box is made (fixed: the cleanest overturn, NOTES-2b 21-25)
const BORE_T = 2.5, FADE_T = 1.5;                  // s after the lip has landed; then the fade back to the ocean
const BEHIND = 4, AHEAD = 10;                      // box length, in breaker heights behind and in front of the crest
const TOP = 1.6;                                   // and its lid, breaker heights above still water
const PER_COL = 42;                                // particles a column at the peak (live: 21 seeded, 27 once the band has filled, over 31 in the bore)
const FLOOR_DEF = 1.5;                                 // the box's floor, break depths under still water, where the bed is deeper
const LAG = 0.036;                                 // s a box may trail the sea before the sea's clock waits for it
const WARM_NODES = 600000;                         // the slot made at load (pipelines compiled, buffers there) holds this
const VCAP = 1 << 19, ICAP = 3 << 19;              // mesh vertices and indices a box
const MAX_SUB = 4;                                 // substeps a frame (PLAN.md "Budgets")
const CATCH = 0.002;                               // s: a box this close behind the sea's clock is level with it

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

const MESH_VS = `#version 300 es
layout(location = 0) in vec3 aPos; layout(location = 1) in vec2 aOct;
uniform mat4 viewProj; uniform vec4 uFrame; uniform vec3 uBed;
out vec3 vW; out vec3 vN; out float vBed;
void main() {
  vec3 n = vec3(aOct, 1.0 - abs(aOct.x) - abs(aOct.y));
  float t = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -t : t; n.y += n.y >= 0.0 ? -t : t;
  n = normalize(n);
  vec2 ex = uFrame.zw, ez = vec2(-ex.y, ex.x);
  vW = vec3(uFrame.x + aPos.x * ex.x + aPos.z * ez.x, aPos.y, uFrame.y + aPos.x * ex.y + aPos.z * ez.y);
  vN = vec3(n.x * ex.x + n.z * ez.x, n.y, n.x * ex.y + n.z * ez.y);
  vBed = uBed.x + uBed.y * aPos.x + uBed.z * aPos.z;
  gl_Position = viewProj * vec4(vW, 1.0);
}`;
// The tank's water (flipTank.js fsWater): the sea's constants (view.js), no texture.
const MESH_FS = `#version 300 es
precision highp float;
in vec3 vW; in vec3 vN; in float vBed;
uniform vec3 eye; uniform vec3 uSun; uniform vec3 dayTint;
out vec4 o;
const vec3 SKY_H = vec3(0.6627, 0.7961, 0.8784), SKY_Z = vec3(0.3098, 0.5608, 0.7686), SAND = vec3(0.48145, 0.38216, 0.29125);
const vec3 A_W = vec3(0.35, 0.06, 0.02), B_B = vec3(0.0005, 0.0011, 0.0024) + 0.0035 * vec3(0.75, 1.75, 0.9);
void main() {
  vec3 Kd = 1.15 * A_W + B_B, Rinf = 0.33 * B_B / Kd;
  vec3 V = normalize(eye - vW), n = normalize(vN);
  if (dot(n, V) < 0.0) n = -n;
  float F = 0.02 + 0.98 * pow(1.0 - clamp(dot(n, V), 0.0, 1.0), 5.0);
  vec3 R = reflect(-V, n);
  vec3 sky = mix(SKY_H, SKY_Z, sqrt(clamp(R.y, 0.0, 1.0)));
  float seen = smoothstep(-0.04, 0.14, R.y);
  vec3 Rw = Rinf + (SAND - Rinf) * exp(-2.0 * Kd * max(vW.y - vBed, 0.0));
  vec3 L = normalize(uSun);
  vec3 body = 0.8 * Rw * (0.7 + 0.5 * max(dot(n, L), 0.0));
  float spec = pow(max(dot(n, normalize(L + V)), 0.0), 220.0) * 2.5;
  float wr = min(F * 1.3, 1.0) * seen;
  vec3 lin = body * (1.0 - wr) + sky * wr + vec3(1.0, 0.96, 0.88) * spec;
  o = vec4(pow(max(lin * 1.075, vec3(0.0)), vec3(1.0 / 2.2)) * dayTint, 1.0);
}`;
const PART_VS = `#version 300 es
layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aVel; layout(location = 2) in uint aFlags;
uniform mat4 viewProj; uniform vec4 uFrame; uniform vec2 uPx; uniform float uC;
out vec3 vCol;
void main() {
  vec2 ex = uFrame.zw, ez = vec2(-ex.y, ex.x);
  vec3 w = vec3(uFrame.x + aPos.x * ex.x + aPos.z * ez.x, aPos.y, uFrame.y + aPos.x * ex.y + aPos.z * ez.y);
  gl_Position = viewProj * vec4(w, 1.0);
  gl_PointSize = clamp(uPx.x * uPx.y / max(gl_Position.w, 0.05), 1.5, 14.0);
  vCol = mix(vec3(0.02, 0.07, 0.38), vec3(1.0), clamp(length(aVel) / (1.45 * uC), 0.0, 1.0));
  if ((aFlags & 2u) != 0u) vCol = vec3(1.0, 0.86, 0.1);
  if ((aFlags & 1u) != 0u) vCol = vec3(1.0);
}`;
const PART_FS = `#version 300 es
precision highp float;
in vec3 vCol; out vec4 o;
void main() { vec2 d = gl_PointCoord * 2.0 - 1.0; float r = dot(d, d); if (r > 1.0) discard; o = vec4(vCol * (1.0 - 0.35 * r), 1.0); }`;

function glProgram(gl, vs, fs, what) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(what + ": " + gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(what + ": " + gl.getProgramInfoLog(p));
  return p;
}

// → the boxes' manager, or null after a fallback (the page then keeps today's mesh curl untouched)
export async function createFlipBoxes({ gl, islandGpu }) {
  const q = new URLSearchParams(location.search);
  const num = (k, d) => { const v = Number(q.get(k)); return q.has(k) && q.get(k) !== "" && Number.isFinite(v) ? v : d; };
  const MAX_LIVE = clamp(Math.round(num("flipmax", 1)), 1, 4);
  const HF = clamp(num("fliph", 1.25), 0.5, 2), FLOOR = clamp(num("flipfloor", FLOOR_DEF), 0.6, 4);
  const MAX_CELLS = clamp(num("flipcells", 1.2e6), 5e4, 1.6e6);
  const CAPACITY = Math.round(clamp(num("flipcap", 400000), 50000, 800000));
  const VIEW = ["surface", "particles", "both"].includes(q.get("flipview")) ? q.get("flipview") : "surface";
  const KV = Math.max(0, num("flipkv", 0)), SOR = Math.round(clamp(num("flipsor", 120), 10, 400));
  const LEAD = clamp(num("fliplead", LEAD_DEF), 0.3, 4), LOD = q.get("fliplod") !== "0", RECENTRE = q.get("fliprecentre") !== "0", FREE_SIDES = q.get("flipsides") === "free", AMP = q.get("flipamp") === "1";

  let dead = false, reason = "";
  const boxes = [], slots = [], past = [];
  const tot = { spawned: 0, freed: 0, steps: 0, skipped: 0 };
  let nextId = 1, spawning = false, lastSpawnTry = -1;
  const fail = (why) => {
    if (dead) return null;
    dead = true; reason = String(why && why.message ? why.message : why);
    for (const s of slots) { try { s.solver.destroy(); } catch { /* the device may be gone */ } }
    slots.length = 0; boxes.length = 0;
    delete globalThis.__flipDraw; delete globalThis.__flipSea;
    flipFallback(reason);
    return null;
  };

  const gpu = await initFlipGpu();
  if (!gpu.ok) return fail(gpu.reason);
  const { device } = gpu;
  gpu.onLost((r) => fail(r));
  device.addEventListener("uncapturederror", (e) => { console.error("[flip] GPU error: " + e.error.message); fail("GPU error: " + e.error.message); });
  let meshProg, partProg, MU = {}, PU = {};
  try {
    // every WGSL module compiles before anything is made, so one load reports every compile error
    await flipCompileAll(device, [...flipSolverSources(BOX_BED_WGSL, { box: true }), ...flipSurfaceSources(flipPrelude(BOX_BED_WGSL), VCAP, ICAP, { box: true })]);
    meshProg = glProgram(gl, MESH_VS, MESH_FS, "flip mesh");
    for (const k of ["viewProj", "uFrame", "uBed", "eye", "uSun", "dayTint"]) MU[k] = gl.getUniformLocation(meshProg, k);
    partProg = glProgram(gl, PART_VS, PART_FS, "flip particles");
    for (const k of ["viewProj", "uFrame", "uPx", "uC"]) PU[k] = gl.getUniformLocation(partProg, k);
  } catch (e) { return fail(e); }

  // ---- GL state kept out of the page's way ----
  function withBuffers(vao, fn) {
    const vao0 = gl.getParameter(gl.VERTEX_ARRAY_BINDING), ab0 = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    gl.bindVertexArray(vao);
    try { fn(); } finally { gl.bindVertexArray(vao0); gl.bindBuffer(gl.ARRAY_BUFFER, ab0); }
  }
  function makeGl() {
    const g = { vao: gl.createVertexArray(), vbo: gl.createBuffer(), ibo: gl.createBuffer(), ni: 0, pvao: gl.createVertexArray(), pbo: gl.createBuffer(), np: 0 };
    withBuffers(g.vao, () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ibo);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 16, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 2, gl.SHORT, true, 16, 12);
    });
    withBuffers(g.pvao, () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.pbo);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, PARTICLE_BYTES, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PARTICLE_BYTES, 16);
      gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, PARTICLE_BYTES, 12);
    });
    return g;
  }

  // ---- the pool: a slot is one solver with its buffers, pipelines and mesh; a spawn loads a scene into a free one ----
  async function acquire(scene, cap = 0) {
    const nodes = Math.max(cap, (scene.nx + 1) * (scene.ny + 1) * (scene.nz + 1));
    let s = slots.find((x) => !x.busy && x.solver.nodesCap >= nodes);
    if (s) { s.solver.load(scene); s.surface.rebind(); s.surface.resetRead(); }
    else {
      const small = slots.find((x) => !x.busy);
      if (small) { small.solver.destroy(); slots.splice(slots.indexOf(small), 1); }   // free but too small: replaced
      const solver = await createFlipSolver(gpu, { ...scene, capacity: CAPACITY, nodesCap: cap || Math.ceil(nodes * 1.12), bedWgsl: BOX_BED_WGSL, box: true,
        alpha: num("flipalpha", FLIP_ALPHA), kv: KV, sorIters: SOR, freeSides: FREE_SIDES });
      const surface = await createFlipSurface(gpu, solver, flipPrelude(BOX_BED_WGSL), { vcap: VCAP, icap: ICAP, box: true });
      s = { solver, surface, gl: makeGl(), partStage: null };
      slots.push(s);
    }
    s.busy = true; s.gl.ni = 0; s.gl.np = 0;
    return s;
  }

  // one slot at load: its pipelines are compiled and its buffers made before the first crest needs them
  try {
    const n = 9 * 9 * 9;
    const warm = await acquire({ nx: 8, ny: 8, nz: 8, h: 0.2, origin: [0, -1, 0], waveSpeed: 1, phi0: new Float32Array(n).fill(1), vel0: new Float32Array(n * 4),
      particles: new Float32Array(8), count: 0, seed: 1, track: { nxT: 16, nz: 8, ox: 0, oz: 0, bed: new Float32Array(128).fill(-0.5), tgt: new Float32Array(512) } }, WARM_NODES);
    warm.busy = false;
  } catch (e) { return fail(e); }
  if (dead) return null;

  // ---- the lip tracker's stations ----
  const R = LIP_ROWS * 4;
  const stOf = (d, qi) => { const o = qi * R; return { x: d[o], z: d[o + 1], hx: d[o + 2], hz: d[o + 3], d: d[o + 4], H: d[o + 5], tau: d[o + 6], str: d[o + 7], k: d[o + 8], c: d[o + 9], hb: d[o + 10], aL: d[o + 11], Tb: d[o + 14] }; };
  const toLocal = (b, x, z) => { const rx = x - b.O[0], rz = z - b.O[1]; return [rx * b.ex[0] + rz * b.ex[1], rx * b.ez[0] + rz * b.ez[1]]; };
  const toWorld = (b, X, Z) => [b.O[0] + X * b.ex[0] + Z * b.ez[0], b.O[1] + X * b.ex[1] + Z * b.ez[1]];
  // how far inside a box's footprint a point is (m; under 0: outside)
  const inside = (b, x, z) => { const [X, Z] = toLocal(b, x, z); const x0 = b.shift * b.h; return Math.min(X - x0, x0 + b.nx * b.h - X, Z, b.W - Z); };

  // ---- spawn: the best plunging stretch whose crest has come within its lead of the break ----
  function pickSpawn(lip, f) {
    const d = lip.data, V = globalThis.__oceanView;
    if (!V || !V.vp || !V.eye) return null;
    let best = null;
    for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
      const s = stOf(d, qi);
      if (s.str < 0.5 || s.H < 0.5) continue;
      if (s.tau > -LEAD + 0.5 || s.tau < -LEAD - 0.05) continue;   // from the lead on (half a second of grace: a crest that came into view late)
      const cx = s.x + s.hx * s.d, cz = s.z + s.hz * s.d;
      if (boxes.some((b) => inside(b, cx, cz) > -1)) continue;
      const dist = Math.hypot(cx - V.eye[0], V.eye[1], cz - V.eye[2]);
      if (dist > 250) continue;
      const m = V.vp, y = 0.5 * s.H;
      const cw = m[3] * cx + m[7] * y + m[11] * cz + m[15];
      if (cw <= 0.05) continue;
      const nxp = (m[0] * cx + m[4] * y + m[8] * cz + m[12]) / cw, nyp = (m[1] * cx + m[5] * y + m[9] * cz + m[13]) / cw;
      if (Math.abs(nxp) > 1.15 || Math.abs(nyp) > 1.15) continue;
      const prio = s.H * s.str / Math.max(dist, 20);
      if (!best || prio > best.prio) best = { qi, s, prio, dist, cx, cz };
    }
    if (!best) return null;
    // the stretch round it: the same crest (no jump of the crest's place), plunging, breaking within 1.2 s of it
    const s0 = best.s, run = [best.qi];
    for (const dir of [-1, 1]) {
      let prev = s0;
      for (let j = 1; j < 200; j += 1) {
        const qi = (best.qi + dir * j + BREAK_RAYS) % BREAK_RAYS, s = stOf(d, qi);
        if (s.str < 0.2 || Math.abs(s.d - prev.d) > 2.5 || Math.abs(s.tau - s0.tau) > 1.2) break;
        if (dir < 0) run.unshift(qi); else run.push(qi);
        prev = s;
      }
    }
    return { ...best, run, t: f.simTime };
  }

  // The box of a stretch: its frame, size, grid and bed (PLAN.md "Box size").
  function layout(pick, lip, f, adv = 0) {
    const d = lip.data, I = f.I, sts = pick.run.map((qi) => stOf(d, qi));
    let hx = 0, hz = 0;
    for (const s of sts) { hx += s.hx * s.str; hz += s.hz * s.str; }
    const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    const ex = [hx, hz], ez = [-hz, hx];
    // the stretch's crest along ez, and the stations that fit the widest box round the picked one
    const zc = (s) => (s.x + s.hx * s.d - pick.cx) * ez[0] + (s.z + s.hz * s.d - pick.cz) * ez[1];
    const mean = (g, list) => { let a = 0, w = 0; for (const s of list) { a += g(s) * s.str; w += s.str; } return a / Math.max(w, 1e-6); };
    let Hb = mean((s) => s.H, sts);
    const hOf = (H) => clamp(H / 14, 0.08, 0.20) * Math.max(HF, LOD ? clamp(pick.dist / 80, 1, 1.6) : 1);
    let h = hOf(Hb);
    let nx = Math.round((BEHIND + AHEAD) * Hb / h);
    const nzMax = Math.floor(CAPACITY / (PER_COL * nx));
    const half = 0.5 * nzMax * h;
    const fit = sts.filter((s) => Math.abs(zc(s)) <= half);
    if (fit.length < 6) return null;
    Hb = mean((s) => s.H, fit);
    const c = mean((s) => s.c, fit), k = mean((s) => s.k, fit), hb = mean((s) => s.hb, fit), tau = mean((s) => s.tau, fit);
    h = hOf(Hb);
    nx = Math.round((BEHIND + AHEAD) * Hb / h);
    let zmin = Infinity, zmax = -Infinity;
    for (const s of fit) { const z = zc(s); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
    const aL = lipLandTime(Hb, c);
    const life = -tau + aL + BORE_T + FADE_T;
    // the crest's place along the heading: the strength-weighted mean of the stations' crests
    const xc = mean((s) => (s.x + s.hx * s.d - pick.cx) * ex[0] + (s.z + s.hz * s.d - pick.cz) * ex[1], fit);
    const bedAt = (x, z) => sandbarBed(x, z, f.depth, I);
    // the floor: the deepest bed under the box at spawn, but no deeper than 3 break depths (a false floor there)
    let nz = clamp(Math.round((zmax - zmin) / h), Math.min(24, nzMax), nzMax);
    const zMid = 0.5 * (zmin + zmax);
    const xb = xc + adv - BEHIND * Hb;   // the box's back along the heading (adv: the seeded crest's lead on the tracker's)
    const org = (W) => [pick.cx + ex[0] * xb + ez[0] * (zMid - 0.5 * W), pick.cz + ex[1] * xb + ez[1] * (zMid - 0.5 * W)];
    let O = org(nz * h), minBed = Infinity;
    for (let i = 0; i <= 8; i += 1) for (let j = 0; j <= 4; j += 1) {
      const X = (i / 8) * nx * h, Z = (j / 4) * nz * h;
      minBed = Math.min(minBed, bedAt(O[0] + X * ex[0] + Z * ez[0], O[1] + X * ex[1] + Z * ez[1]));
    }
    const y0 = Math.max(minBed - h, -FLOOR * hb), ny = Math.ceil((TOP * Hb - y0) / h);
    nz = Math.min(nz, Math.floor(MAX_CELLS / (nx * ny)));
    if (nz < 8) return null;
    const W = nz * h;
    O = org(W);
    // the box travels with the crest until the crest is at the waterline (bed at -0.3 m on the middle line), then stays
    let travel = 0;
    for (const lim = c * life; travel < lim; travel += h) {
      const X = BEHIND * Hb + travel, Z = 0.5 * W;
      if (bedAt(O[0] + X * ex[0] + Z * ez[0], O[1] + X * ex[1] + Z * ez[1]) > -0.3) break;
    }
    const maxShift = Math.min(4000 - nx, Math.floor(travel / h));
    const nxT = nx + maxShift + 4;
    const bed = new Float32Array(nxT * nz);
    for (let kz = 0; kz < nz; kz += 1) for (let i = 0; i < nxT; i += 1) {
      const X = (i + 0.5) * h, Z = (kz + 0.5) * h;
      bed[kz * nxT + i] = bedAt(O[0] + X * ex[0] + Z * ez[0], O[1] + X * ex[1] + Z * ez[1]);
    }
    return { id: nextId++, q0: pick.qi, run: [pick.run[0], pick.run[pick.run.length - 1]], stations: fit.length, Hb, hb, c, k, h, nx, ny, nz, nxT, y0, W, O, ex, ez, bed,
      aL, tau0: tau, pick, adv, maxShift, dist: pick.dist, prio: pick.prio, shift: 0, phase: "seed", tgt: new Float32Array(nxT * nz * 4), history: [], mesh: null,
      tAsk: f.simTime, tSpawn: 0, tBreak: 0, tLand: 0, tFade: 0, tFree: 0, oceanVolume: 0, lastFull: -1, probe: null, running: false, steps: 0, substeps: 0, lastLog: -1 };
  }
  const bedCol = (b, X, Z) => { // the track's bed, bilinear (the WGSL bedY)
    const gx = X / b.h - 0.5, gz = Z / b.h - 0.5, i0 = Math.floor(gx), k0 = Math.floor(gz), fx = gx - i0, fz = gz - k0;
    const at = (i, k) => b.bed[clamp(k, 0, b.nz - 1) * b.nxT + clamp(i, 0, b.nxT - 1)];
    return (at(i0, k0) * (1 - fx) + at(i0 + 1, k0) * fx) * (1 - fz) + (at(i0, k0 + 1) * (1 - fx) + at(i0 + 1, k0 + 1) * fx) * fz;
  };

  // ---- the sea's height at the box's columns (islandGpu.gridProbe) ----
  // The probe's texel is (the drawn height, the swell's height with the wind sea, ...). The box takes the swell
  // (PLAN.md "Seeding": the sines and shoaling the sea is drawn with, without the lip's shaping), faded out over the
  // last 0.7 m of depth as the sea's own sheet is. Not the drawn height: under about 6 m of water that is the island's
  // shallow-water solver, which has already turned the wave into a flat-topped bore ahead of the crest.
  const ETA_DRAWN = q.get("flipeta") === "drawn", DIAG = q.get("flipdiag") === "1";
  const seaEta = (data, m, bed, amp = 1) => {
    if (ETA_DRAWN) return data[m * 4];
    const e = data[m * 4 + 1] * amp;
    return Number.isFinite(e) ? Math.max(e * sstep(0.02, 0.7, Math.max(0, -bed)), bed + 0.02) : NaN;
  };
  const cellWorld = (b, i, k, s) => toWorld(b, (s + i + 0.5) * b.h, (k + 0.5) * b.h);
  function probeFull(b, f, sync) {
    const o = cellWorld(b, 0, 0, b.shift);
    return islandGpu.gridProbe(b.nx, b.nz, [{ x: 0, y: 0, w: b.nx, h: b.nz, o, ax: [b.ex[0] * b.h, b.ex[1] * b.h], az: [b.ez[0] * b.h, b.ez[1] * b.h] }], f.oceanTex, f.L, f.N, f.r2, f.hs, sync);
  }
  // a probe's heights into the track-sized target (η, ∂η/∂t from the last read of the same column, its time, 1)
  function applyProbe(b, pr, data) {
    const { nx, nz, nxT, tgt } = b, s = pr.shift;
    const put = (i, k, eta) => {
      const I = i + s;
      if (I < 0 || I >= nxT || !Number.isFinite(eta)) return;
      const o = (k * nxT + I) * 4;
      if (tgt[o + 3] > 0.5) { const dt = pr.t - tgt[o + 2]; if (dt > 1e-4 && dt < 0.6) tgt[o + 1] = clamp((eta - tgt[o]) / dt, -8, 8); }
      else if (I > 0 && tgt[o - 1] > 0.5) tgt[o + 1] = tgt[o - 3];   // a new column: its neighbour's rate for now
      tgt[o] = eta; tgt[o + 2] = pr.t; tgt[o + 3] = 1;
    };
    const solver = b.slot.solver, cl = (x0, w) => { const a = clamp(x0, 0, nxT), e = clamp(x0 + w, 0, nxT); return [a, e - a]; };
    {
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) put(i, k, seaEta(data, k * nx + i, b.bed[k * nxT + Math.min(i + s, nxT - 1)], b.amp));
      const [x0, w] = cl(s, nx);
      solver.writeTarget(tgt, x0, 0, w, nz);
      // the ocean's water over the box's inner columns: the reference its volume is held against
      let vol = 0;
      for (let k = ZW; k < nz - ZW; k += 1) for (let i = ZW; i < nx - ZW; i += 1) {
        const I = Math.min(i + s, nxT - 1);
        const e = seaEta(data, k * nx + i, b.bed[k * nxT + I], b.amp);
        if (Number.isFinite(e)) vol += Math.max(0, e - Math.max(b.bed[k * nxT + I], b.y0));
      }
      b.oceanVolume = vol * b.h * b.h; b.lastFull = pr.t;
      b.ref = [b.ref ? b.ref[1] : null, { t: pr.t, v: b.oceanVolume }];
    }
  }

  // ---- seeding: φ0 = y − η, the tank's velocity form, 8 particles a band cell ----
  function buildScene(b, e0, e1, t0, t1) {
    const { nx, ny, nz, nxT, h, y0, c, tgt } = b;
    const sx = nx + 1, sy = ny + 1, nodes = sx * sy * (nz + 1);
    const eta = new Float32Array(nx * nz), etaT = new Float32Array(nx * nz), dtp = Math.max(t1 - t0, 1e-4);
    // ?flipamp=1: the swell near its break is cut down by the page's breaking limit; the seeded wave and the walls'
    // targets are scaled back up to the stations' height (at most 1.6 times)
    b.amp = 1;
    if (AMP) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < nx; i += 1) { const e = seaEta(e1, (nz >> 1) * nx + i, b.bed[(nz >> 1) * nxT + i]); if (Number.isFinite(e)) { lo = Math.min(lo, e); hi = Math.max(hi, e); } }
      b.amp = clamp(b.Hb / Math.max(hi - lo, 0.2), 1, 1.6);
    }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      const m = k * nx + i, a = seaEta(e1, m, b.bed[k * nxT + i], b.amp), a0 = seaEta(e0, m, b.bed[k * nxT + i], b.amp);
      eta[m] = Number.isFinite(a) ? a : 0; etaT[m] = Number.isFinite(a0) ? clamp((eta[m] - a0) / dtp, -8, 8) : 0;
      const o = (k * nxT + i) * 4;
      tgt[o] = eta[m]; tgt[o + 1] = etaT[m]; tgt[o + 2] = t1; tgt[o + 3] = 1;
    }
    const col = (i, k) => clamp(k, 0, nz - 1) * nx + clamp(i, 0, nx - 1);
    // a column's velocity: u = c η / (h_d + η) along the heading, v = ∂η/∂t (y − bed) / (h_d + η); none in the swash
    const uOf = (m, bed) => { const hd = Math.max(-Math.max(bed, y0), 0), col = Math.max(hd + eta[m], 0.3); return Math.sqrt(9.81 * col) * eta[m] / col * sstep(0.1, 0.5, hd); };
    const vOf = (m, bed0, y) => { const bed = Math.max(bed0, y0), hd = Math.max(-bed, 0); return etaT[m] * clamp((y - bed) / Math.max(hd + eta[m], 0.3), 0, 1.2) * sstep(0.1, 0.5, hd); };
    const phi0 = new Float32Array(nodes), vel0 = new Float32Array(nodes * 4);
    for (let k = 0; k <= nz; k += 1) for (let i = 0; i <= nx; i += 1) {
      const m = col(i, k), mu = col(Math.min(i, nx - 1), k);
      const bedC = b.bed[clamp(k, 0, nz - 1) * nxT + clamp(i, 0, nx - 1)];
      const u = uOf(mu, bedC), e = eta[m];
      for (let j = 0; j <= ny; j += 1) {
        const n = i + sx * (j + sy * k), yc = y0 + (j + 0.5) * h;
        phi0[n] = clamp(yc - e, -6 * h, 6 * h);
        vel0[n * 4] = u; vel0[n * 4 + 1] = vOf(m, bedC, y0 + j * h);
      }
    }
    const rp = flipRadius(), top = -(rp - 0.37 + 0.35 * (rp - 0.55));   // the tank's seeding cut (NOTES-2a)
    const rnd = mulberry32(131 + b.id);
    const parts = new Float32Array(CAPACITY * 8), flags = new Uint32Array(parts.buffer);
    const etaAt = (X, Z) => { // bilinear over the columns
      const gx = X / h - 0.5, gz = Z / h - 0.5, i0 = Math.floor(gx), k0 = Math.floor(gz), fx = gx - i0, fz = gz - k0;
      return (eta[col(i0, k0)] * (1 - fx) + eta[col(i0 + 1, k0)] * fx) * (1 - fz) + (eta[col(i0, k0 + 1)] * (1 - fx) + eta[col(i0 + 1, k0 + 1)] * fx) * fz;
    };
    let count = 0, lost = 0;
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      const m = k * nx + i, e = eta[m], bedC = b.bed[k * nxT + i];
      if (e < bedC - h) continue;
      const jLo = Math.max(0, Math.floor((Math.max(e - 3.6 * h, bedC - h) - y0) / h)), jHi = Math.min(ny - 1, Math.ceil((e + h - y0) / h));
      const u = uOf(m, bedC);
      for (let j = jLo; j <= jHi; j += 1) for (let s = 0; s < 8; s += 1) {
        const X = (i + 0.5 * ((s & 1) + rnd())) * h, y = y0 + (j + 0.5 * (((s >> 1) & 1) + rnd())) * h, Z = (k + 0.5 * (((s >> 2) & 1) + rnd())) * h;
        const ph = y - etaAt(X, Z);
        if (ph > top * h || ph < -3 * h || y < bedCol(b, X, Z) + 0.02 * h) continue;
        if (count >= CAPACITY) { lost += 1; continue; }
        const o = count * 8;
        parts[o] = X; parts[o + 1] = y; parts[o + 2] = Z; flags[o + 3] = 0;
        parts[o + 4] = u; parts[o + 5] = vOf(m, bedC, y); parts[o + 6] = 0; parts[o + 7] = 0;
        count += 1;
      }
    }
    { // the seeded wave on the middle line: where its crest is (the tracker's is 4 Hb from the back) and how high
      const k = nz >> 1; let iMax = 0, lo = Infinity, hi = -Infinity, dLo = Infinity, dHi = -Infinity;
      for (let i = 0; i < nx; i += 1) { const e = eta[k * nx + i], d = e1[(k * nx + i) * 4]; if (e > hi) { hi = e; iMax = i; } lo = Math.min(lo, e); dLo = Math.min(dLo, d); dHi = Math.max(dHi, d); }
      b.seed = { crestX: +((iMax + 0.5) * h).toFixed(2), crestAt4Hb: +(BEHIND * b.Hb).toFixed(2), amp: +b.amp.toFixed(2), etaMax: +hi.toFixed(2), etaMin: +lo.toFixed(2), drawnMax: +dHi.toFixed(2), drawnMin: +dLo.toFixed(2) };
    }
    if (lost) console.info(`[flip] box ${b.id}: ${lost} seed particles over the capacity were left out`);
    let vol = 0;
    for (let k = ZW; k < nz - ZW; k += 1) for (let i = ZW; i < nx - ZW; i += 1) vol += Math.max(0, eta[k * nx + i] - Math.max(b.bed[k * nxT + i], y0));
    b.oceanVolume = vol * h * h;
    return { nx, ny, nz, h, origin: [0, y0, 0], waveSpeed: c, maxSpeed0: Math.max(c, 2), t0: t1, phi0, vel0, particles: parts, count,
      seed: 131 + b.id, track: { nxT, nz, ox: 0, oz: 0, bed: b.bed, tgt } };
  }

  // the ocean's reference volume at the box's own time: through the last two reads (the box moves into shallower
  // water, so a reference a few frames old is some per cent too large)
  const refAt = (b, t) => {
    const r = b.ref;
    if (!r || !r[1]) return b.oceanVolume;
    if (!r[0] || r[1].t - r[0].t < 1e-4) return r[1].v;
    return Math.max(0, r[1].v + (r[1].v - r[0].v) / (r[1].t - r[0].t) * clamp(t - r[1].t, -0.1, 0.1));
  };
  // ---- a box's life ----
  const phaseOf = (b, t) => (t < b.tBreak ? "build" : t < b.tLand ? "break" : t < b.tFade ? "bore" : t < b.tFree ? "fade" : "done");
  const row = (b) => {
    const st = b.slot.solver.stats, V = st.fluidVolume, Vo = refAt(b, st.t);
    return { t: +st.t.toFixed(3), age: +(st.t - b.tSpawn).toFixed(3), phase: b.phase, particles: st.particles, fluidCells: st.cells, shift: b.shift,
      volume: +V.toFixed(2), oceanVolume: +Vo.toFixed(2), drift: Vo > 0 ? +(100 * (V - Vo) / Vo).toFixed(2) : null,
      volSmooth: +st.volSmooth.toFixed(2), volCount: +st.volCount.toFixed(2), maxSpeed: +st.maxSpeed.toFixed(2), residual: st.residual, dt: +st.dt.toFixed(5),
      substeps: b.substeps, full: st.particles >= CAPACITY, spray: st.spray, foam: st.foam, gpuMs: st.gpuMs === null ? null : +st.gpuMs.toFixed(1), nan: st.nan };
  };
  const info = (b) => {
    const st = b.slot ? b.slot.solver.stats : null, x0 = b.shift * b.h, Lx = b.nx * b.h;
    const cen = toWorld(b, x0 + 0.5 * Lx, 0.5 * b.W), xCrest = BEHIND * b.Hb + Math.min(b.maxShift * b.h, b.c * Math.max(0, (st ? st.t : b.tAsk) - b.tSpawn));
    const r = st && b.phase !== "seed" ? row(b) : {};
    return { id: b.id, Hb: +b.Hb.toFixed(3), h: +b.h.toFixed(4), dims: [b.nx, b.ny, b.nz], cells: b.nx * b.ny * b.nz, particles: r.particles ?? 0, age: r.age ?? 0, phase: b.phase,
      pos: [cen[0], 0.5 * (b.y0 + TOP * b.Hb), cen[1]], heading: +(Math.atan2(b.ex[1], b.ex[0]) * 180 / Math.PI).toFixed(2),
      volume: r.volume ?? 0, oceanVolume: r.oceanVolume ?? 0, drift: r.drift ?? null, gpuMs: r.gpuMs ?? null,
      // more than the brief asks: what a camera or a table needs
      ...r, hb: +b.hb.toFixed(3), c: +b.c.toFixed(3), aL: +b.aL.toFixed(3), tSpawn: b.tSpawn, tBreak: b.tBreak, tLand: b.tLand, tFade: b.tFade, tFree: b.tFree,
      length: Lx, width: b.W, travelMax: b.maxShift * b.h, y0: b.y0, top: TOP * b.Hb, O: b.O, ex: b.ex, ez: b.ez, x0, xCrest, crest: toWorld(b, xCrest, 0.5 * b.W),
      stations: b.stations, run: b.run, dist: +b.dist.toFixed(1), capacity: CAPACITY, mesh: b.mesh ? { verts: b.mesh.nv, indices: b.mesh.ni } : null };
  };
  function free(b, why) {
    const i = boxes.indexOf(b);
    if (i >= 0) boxes.splice(i, 1);
    if (b.slot) { b.slot.busy = false; b.slot.gl.ni = 0; b.slot.gl.np = 0; }
    tot.freed += 1;
    past.push({ id: b.id, info: b.slot ? info(b) : null, history: b.history });
    if (past.length > 8) past.shift();
    console.info(`[flip] box free ${JSON.stringify({ id: b.id, why, t: +(b.slot ? b.slot.solver.stats.t : 0).toFixed(2), steps: b.steps })}`);
    b.slot = null; b.dead = true;
  }

  // the mesh (and the debug particles) of a box into its WebGL buffers; resolves when they are in
  async function readBack(b) {
    const s = b.slot, g = s.gl, x0 = b.shift * b.h;
    if (VIEW !== "particles") {
      const ok = await s.surface.read((nv, ni, vb, ib) => {
        withBuffers(g.vao, () => {
          gl.bindBuffer(gl.ARRAY_BUFFER, g.vbo); gl.bufferData(gl.ARRAY_BUFFER, vb, gl.DYNAMIC_DRAW);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.ibo); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, ib, gl.DYNAMIC_DRAW);
        });
        g.ni = ni;
        b.mesh = { nv, ni, x0, x1: x0 + b.nx * b.h };
        if (DIAG) { // the mesh's top on the middle line, a column each cell: is the surface drawn the one in φ?
          const top = new Float32Array(b.nx).fill(-1e9), f32 = new Float32Array(vb.buffer, vb.byteOffset, nv * 4), zm = 0.5 * b.W;
          for (let v = 0; v < nv; v += 1) {
            if (Math.abs(f32[v * 4 + 2] - zm) > b.h) continue;
            const i = Math.floor((f32[v * 4] - x0) / b.h);
            if (i >= 0 && i < b.nx && f32[v * 4 + 1] > top[i]) top[i] = f32[v * 4 + 1];
          }
          b.meshTop = top;
        }
      });
      if (!ok) tot.skipped += 1;
    }
    if (VIEW !== "surface") {
      const n = s.solver.stats.particles;
      if (!s.partStage) s.partStage = s.solver.pool.buffer("flip.part.stage", CAPACITY * PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      if (n > 0) {
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(s.solver.B.partA, 0, s.partStage, 0, n * PARTICLE_BYTES);
        device.queue.submit([enc.finish()]);
        await s.partStage.mapAsync(GPUMapMode.READ, 0, n * PARTICLE_BYTES);
        const view = new Uint8Array(s.partStage.getMappedRange(0, n * PARTICLE_BYTES));
        withBuffers(g.pvao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, g.pbo); gl.bufferData(gl.ARRAY_BUFFER, view, gl.DYNAMIC_DRAW); });
        s.partStage.unmap();
      }
      g.np = n;
      if (!b.mesh) b.mesh = { nv: 0, ni: 0, x0, x1: x0 + b.nx * b.h };
    }
    // the bed under the mesh as a plane (the water's colour by depth), from the track's corners under the box now
    const iA = clamp(b.shift, 0, b.nxT - 1), iB = clamp(b.shift + b.nx - 1, 0, b.nxT - 1), kB = b.nz - 1;
    const b00 = b.bed[iA], b10 = b.bed[iB], b01 = b.bed[kB * b.nxT + iA], b11 = b.bed[kB * b.nxT + iB];
    const bx = 0.5 * ((b10 - b00) + (b11 - b01)) / Math.max(b.nx * b.h, 1e-3), bz = 0.5 * ((b01 - b00) + (b11 - b10)) / Math.max(b.W, 1e-3);
    b.bedPlane = [0.25 * (b00 + b10 + b01 + b11) - bx * (x0 + 0.5 * b.nx * b.h) - bz * 0.5 * b.W, bx, bz];
  }

  // bring a box up to the sea's clock: the grid's shift, at most MAX_SUB substeps, then its mesh
  async function advance(b, target) {
    const s = b.slot, solver = s.solver, st = solver.stats;
    const want = Math.min(b.maxShift, Math.floor(b.c * (target - b.tSpawn) / b.h));
    for (let n = 0; n < 2 && b.shift < want; n += 1) { solver.shiftOne(); b.shift += 1; }
    solver.live.volRef = refAt(b, target);
    const f = clamp((st.t - b.tFade) / FADE_T, 0, 1);
    solver.live.fade = f > 0 ? Math.min(1, 0.05 * f / (1.02 - f)) : 0;
    // the frame's substeps (the CFL step from the last numbers read), then one wait for their numbers and the mesh
    const span = target - st.t;
    const n = span > CATCH ? clamp(Math.ceil(span / solver.cflDt() - 1e-6), 1, MAX_SUB) : 0;
    const dt = n ? Math.min(span / n, solver.cflDt()) : 0;
    for (let i = 0; i < n; i += 1) solver.submit(dt);
    b.substeps = n; b.steps += n; tot.steps += n;
    const mesh = readBack(b);
    if (n) await solver.collect();
    await mesh;
    if (dead || b.dead) return;
    if (st.nan > 0 && !b.nanSaid) { b.nanSaid = true; console.info(`[flip] box ${b.id}: ${st.nan} NaN at t ${st.t.toFixed(2)}`); }
    b.phase = phaseOf(b, st.t);
    if (st.t - b.lastLog >= 0.25 - 1e-6) { b.lastLog = st.t; b.history.push(row(b)); }
  }

  // ---- ?flipdiag=1: the box in its own frame (brief review, round 6) ----
  // the highest of g(i) over the box's inner columns, smoothed over five: { x from the box's back, y, i }
  function crestOf(b, g) {
    let best = { x: 0, y: -Infinity, i: 0 };
    for (let i = ZW; i < b.nx - ZW; i += 1) {
      let a = 0, n = 0;
      for (let d = -2; d <= 2; d += 1) { const v = g(i + d); if (Number.isFinite(v)) { a += v; n += 1; } }
      if (n && a / n > best.y) best = { x: (i + 0.5) * b.h, y: a / n, i };
    }
    return best;
  }
  // The middle z slice of φ and velocity and the particles within a cell of it, read back now: the numbers (the box's
  // crest against the tracker's and the ocean target's, columns that overturn, the mesh's top against φ's) and a
  // picture as a PNG data URL: water coloured by speed, bed, target (red), mesh top (green), tracker's crest (magenta).
  async function diag(id) {
    const b = boxes.find((x) => x.id === id);
    if (dead || !b || !b.slot) return null;
    while (b.running) await new Promise((r) => setTimeout(r, 4));
    if (b.dead || !b.slot) return null;
    b.running = true;
    try {
      const s = b.slot, solver = s.solver, st = solver.stats, { nx, ny, nz, h, y0 } = b, sx = nx + 1, sy = ny + 1, plane = sx * sy, k = nz >> 1, np = st.particles;
      if (!s.diagStage) s.diagStage = solver.pool.buffer("flip.diag.stage", WARM_NODES * 2 + CAPACITY * PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(solver.B.phi, k * plane * 4, s.diagStage, 0, plane * 4);
      enc.copyBufferToBuffer(solver.B.velA, k * plane * 16, s.diagStage, plane * 4, plane * 16);
      if (np) enc.copyBufferToBuffer(solver.B.partA, 0, s.diagStage, plane * 20, np * PARTICLE_BYTES);
      device.queue.submit([enc.finish()]);
      const bytes = plane * 20 + np * PARTICLE_BYTES;
      await s.diagStage.mapAsync(GPUMapMode.READ, 0, bytes);
      const buf = s.diagStage.getMappedRange(0, bytes).slice(0);
      s.diagStage.unmap();
      const phi = new Float32Array(buf, 0, plane), vel = new Float32Array(buf, plane * 4, plane * 4), pf = new Float32Array(buf, plane * 20, np * 8), pu = new Uint32Array(buf, plane * 20, np * 8);
      const x0 = b.shift * h, zm = (k + 0.5) * h, bedI = (i) => b.bed[k * b.nxT + Math.min(b.shift + i, b.nxT - 1)];
      // φ's surface a column: the top crossing, and how many crossings there are above the bed (3 or more: overturned)
      const top = new Float32Array(nx), cross = new Uint8Array(nx);
      for (let i = 0; i < nx; i += 1) {
        const bed = bedI(i); let t = Math.max(bed, y0), c = 0;
        for (let j = 0; j < ny - 1; j += 1) {
          const yc = y0 + (j + 0.5) * h; if (yc + h < bed) continue;
          const a = phi[i + sx * j], a1 = phi[i + sx * (j + 1)];
          if ((a < 0) !== (a1 < 0)) { c += 1; t = yc + h * a / (a - a1); }
        }
        top[i] = t; cross[i] = c;
      }
      const tg = (i) => b.tgt[(k * b.nxT + Math.min(b.shift + i, b.nxT - 1)) * 4];
      const cb = crestOf(b, (i) => top[i]), co = crestOf(b, tg);
      // the tracker's crest for the stations in the box, from the box's back along the heading
      let tx = 0, tn = 0, tau = 0;
      if (lastLip) for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
        const sq = stOf(lastLip.data, qi); if (!(sq.H > 0)) continue;
        const [X, Z] = toLocal(b, sq.x + sq.hx * sq.d, sq.z + sq.hz * sq.d);
        if (Z > 0.3 * b.W && Z < 0.7 * b.W && X > x0 - 10 && X < x0 + nx * h + 10) { tx += X - x0; tau += sq.tau; tn += 1; }
      }
      let over = 0, meshDiff = 0, meshN = 0, uc = 0;
      for (let i = ZW; i < nx - ZW; i += 1) {
        if (cross[i] >= 3) over += 1;
        if (b.meshTop && b.meshTop[i] > -1e8 && top[i] > bedI(i) + 0.1) { meshDiff = Math.max(meshDiff, Math.abs(b.meshTop[i] - top[i])); meshN += 1; }
      }
      { const j = clamp(Math.floor((cb.y - y0) / h - 1), 0, ny - 1), n = cb.i + sx * j; uc = vel[n * 4]; }
      const out = { t: +st.t.toFixed(3), age: +(st.t - b.tSpawn).toFixed(3), phase: b.phase, shift: b.shift, backX: +x0.toFixed(2),
        boxCrest: +cb.x.toFixed(2), boxCrestY: +cb.y.toFixed(2), oceanCrest: +co.x.toFixed(2), oceanCrestY: +co.y.toFixed(2),
        trackerCrest: tn ? +(tx / tn).toFixed(2) : null, tau: tn ? +(tau / tn).toFixed(2) : null, want: +(BEHIND * b.Hb).toFixed(2),
        boxCrestTrack: +(x0 + cb.x).toFixed(2), uCrest: +uc.toFixed(2), c: +b.c.toFixed(2), overturned: over, meshDiff: +meshDiff.toFixed(3), meshCols: meshN, maxSpeed: +st.maxSpeed.toFixed(2) };
      // the picture
      const S = 8, cv = document.createElement("canvas"); cv.width = nx * S; cv.height = ny * S + 22;
      const g = cv.getContext("2d"), small = document.createElement("canvas"); small.width = nx; small.height = ny;
      const sg = small.getContext("2d"), im = sg.createImageData(nx, ny), vmax = 1.45 * b.c;
      for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
        const n = i + sx * j, yc = y0 + (j + 0.5) * h, o = ((ny - 1 - j) * nx + i) * 4;
        let r = 205, gg = 225, bl = 240;
        if (yc < bedI(i)) { r = 196; gg = 170; bl = 120; }
        else if (phi[n] < 0) { const v = clamp(Math.hypot(vel[n * 4], vel[n * 4 + 1], vel[n * 4 + 2]) / vmax, 0, 1); r = 10 + 245 * v; gg = 40 + 215 * v; bl = 120 + 135 * v; }
        im.data[o] = r; im.data[o + 1] = gg; im.data[o + 2] = bl; im.data[o + 3] = 255;
      }
      sg.putImageData(im, 0, 0); g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, nx * S, ny * S);
      const py = (y) => (ny - (y - y0) / h) * S, px = (X) => (X / h) * S;
      g.fillStyle = "#000";
      for (let p = 0; p < np; p += 1) {
        if (Math.abs(pf[p * 8 + 2] - zm) > 0.5 * h || (pu[p * 8 + 3] & 4)) continue;
        g.fillStyle = (pu[p * 8 + 3] & 1) ? "#f00" : (pu[p * 8 + 3] & 2) ? "#fc0" : "#000";
        g.fillRect(px(pf[p * 8] - x0) - 1, py(pf[p * 8 + 1]) - 1, 2, 2);
      }
      const line = (col, f) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); let on = false; for (let i = 0; i < nx; i += 1) { const y = f(i); if (!Number.isFinite(y) || y < -1e8) { on = false; continue; } if (on) g.lineTo((i + 0.5) * S, py(y)); else g.moveTo((i + 0.5) * S, py(y)); on = true; } g.stroke(); };
      line("#e00", tg); if (b.meshTop) line("#0c0", (i) => b.meshTop[i]);
      const vline = (col, X) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(px(X), 0); g.lineTo(px(X), ny * S); g.stroke(); };
      if (tn) vline("#d0d", tx / tn); vline("#888", BEHIND * b.Hb);
      g.fillStyle = "#fff"; g.fillRect(0, ny * S, cv.width, 22); g.fillStyle = "#000"; g.font = "13px monospace";
      g.fillText(`box ${b.id}  t ${st.t.toFixed(2)} s  age ${(st.t - b.tSpawn).toFixed(2)}  ${b.phase}  crest: box ${out.boxCrest} m  tracker ${out.trackerCrest} (magenta)  target ${out.oceanCrest} (red)  4Hb ${out.want} (grey)  overturned cols ${over}  mesh top green, max diff ${out.meshDiff} m`, 6, ny * S + 15);
      out.png = cv.toDataURL("image/png");
      return out;
    } finally { b.running = false; }
  }

  // ---- once a frame, from main.js: after the lip tracker, before the view draws ----
  // f: { lip, simTime, paused, oceanTex, L, N, r2, hs, I, depth }
  let lagNow = LAG, lastT = -1, lastLip = null;
  function update(f) {
    if (dead) return;
    // (a box may trail by two frames of the sea's own step: its numbers and mesh come back a frame or two after they are asked for)
    if (lastT >= 0 && f.simTime > lastT) lagNow = clamp(2.2 * (f.simTime - lastT), LAG, 0.12);
    lastT = f.simTime; lastLip = f.lip || lastLip;
    const lip = f.lip;
    try {
      for (const b of boxes.slice()) {
        if (b.phase === "seed") {
          // two reads of the sea a frame apart: η and ∂η/∂t. Then the scene, into a pooled solver.
          if (!b.e0) {
            b.e0 = probeFull(b, f, true); b.t0 = f.simTime;
            // (?fliprecentre=0 turns this off) the box is laid again with the sea's own crest (the highest water on its middle line) 4 Hb from its back
            if (RECENTRE && !b.adv) {
              const cx = crestOf(b, (i) => seaEta(b.e0, (b.nz >> 1) * b.nx + i, b.bed[(b.nz >> 1) * b.nxT + i])).x, delta = cx - BEHIND * b.Hb;
              const b2 = Math.abs(delta) > b.h ? layout(b.pick, lip, f, delta) : null;
              if (b2) { b2.id = b.id; boxes[boxes.indexOf(b)] = b2; b2.e0 = probeFull(b2, f, true); b2.t0 = f.simTime; }
            }
          }
          else if (!b.building && f.simTime > b.t0 + 1e-4) {
            const e1 = probeFull(b, f, true), t1 = f.simTime;
            b.building = true;
            const scene = buildScene(b, b.e0, e1, b.t0, t1);
            b.e0 = null;
            b.tSpawn = t1; b.tBreak = t1 - b.tau0; b.tLand = b.tBreak + b.aL; b.tFade = b.tLand + BORE_T; b.tFree = b.tFade + FADE_T;
            acquire(scene).then((slot) => {
              if (dead) return;
              b.slot = slot; b.phase = "build"; b.building = false; b.lastFull = t1; slot.solver.live.volRef = b.oceanVolume;
              console.info(`[flip] box spawn ${JSON.stringify({ id: b.id, t: +t1.toFixed(2), Hb: +b.Hb.toFixed(2), hb: +b.hb.toFixed(2), h: +b.h.toFixed(3), dims: [b.nx, b.ny, b.nz], cells: b.nx * b.ny * b.nz,
                particles: scene.count, c: +b.c.toFixed(2), tau: +b.tau0.toFixed(2), aL: +b.aL.toFixed(2), width: +b.W.toFixed(1), stations: b.stations, dist: +b.dist.toFixed(0), y0: +b.y0.toFixed(2), track: b.nxT, seed: b.seed })}`);
            }, fail);
          }
          continue;
        }
        if (!b.slot) continue;
        const st = b.slot.solver.stats;
        // the ocean at the walls: a read in flight lands here, the next one is asked for when the clock has moved
        if (b.probe) { const data = b.probe.handle.poll(); if (data) { applyProbe(b, b.probe, data); b.probe = null; } }
        if (!b.running && st.t >= b.tFree - CATCH) { free(b, "done"); continue; }
        if (!b.probe && !f.paused && f.simTime > (b.probeT ?? -1) + 1e-4) {
          b.probe = { kind: "full", shift: b.shift, t: f.simTime, handle: probeFull(b, f, false) };
          b.probeT = f.simTime;
        }
        if (!b.running && st.t < f.simTime - CATCH) {
          b.running = true;
          advance(b, Math.min(f.simTime, b.tFree)).then(() => { b.running = false; }, (e) => { b.running = false; fail(e); });
        }
      }
      // a new box: one at a time, when a slot's worth of budget is free
      if (lip && !f.paused && boxes.length < MAX_LIVE && !boxes.some((b) => b.phase === "seed") && f.simTime !== lastSpawnTry) {
        lastSpawnTry = f.simTime;
        const pick = pickSpawn(lip, f);
        if (pick) {
          const b = layout(pick, lip, f);
          if (b) { boxes.push(b); tot.spawned += 1; }
        }
      }
      // no double draw: the stations a live box covers carry no lip (plunging and spilling strengths to 0,
      // eased over the box's edge cells), before the view uploads them
      if (lip) {
        const d = lip.data;
        for (const b of boxes) {
          if (!b.mesh) continue;
          const edge = Math.max(4 * b.h, 1.2);
          for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
            const o = qi * R;
            if (d[o + 7] <= 0 && d[o + 15] <= 0) continue;
            const w = inside(b, d[o] + d[o + 2] * d[o + 4], d[o + 1] + d[o + 3] * d[o + 4]);
            if (w <= 0) continue;
            const keep = 1 - sstep(0, edge, w);
            d[o + 7] *= keep; d[o + 15] *= keep;
          }
        }
      }
    } catch (e) { fail(e); }
  }
  // the sea's clock waits while a box is behind it (main.js holds the step, as it does for a slow card)
  const behind = (simTime) => !dead && boxes.some((b) => b.building || (b.slot && b.slot.solver.stats.t < Math.min(simTime, b.tFree) - lagNow));

  // ---- drawing, from view.js after the lip (depth-tested against the scene, depth written) ----
  function draw(gl2, vp, eye, sun) {
    if (dead || !boxes.length) return;
    const cullOn = gl.isEnabled(gl.CULL_FACE), blendOn = gl.isEnabled(gl.BLEND), depthOn = gl.isEnabled(gl.DEPTH_TEST);
    gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.disable(gl.BLEND); gl.depthMask(true);
    const day = globalThis.__oceanDay;
    for (const b of boxes) {
      if (!b.slot || !b.mesh) continue;
      const g = b.slot.gl;
      if (g.ni > 0 && VIEW !== "particles") {
        gl.useProgram(meshProg); gl.bindVertexArray(g.vao);
        gl.uniformMatrix4fv(MU.viewProj, false, vp); gl.uniform4f(MU.uFrame, b.O[0], b.O[1], b.ex[0], b.ex[1]);
        gl.uniform3f(MU.uBed, b.bedPlane[0], b.bedPlane[1], b.bedPlane[2]);
        gl.uniform3f(MU.eye, eye[0], eye[1], eye[2]); gl.uniform3f(MU.uSun, sun[0], sun[1], sun[2]);
        gl.uniform3f(MU.dayTint, day ? day[0] : 1, day ? day[1] : 1, day ? day[2] : 1);
        gl.drawElements(gl.TRIANGLES, g.ni, gl.UNSIGNED_INT, 0);
      }
      if (g.np > 0 && VIEW !== "surface") {
        gl.useProgram(partProg); gl.bindVertexArray(g.pvao);
        gl.uniformMatrix4fv(PU.viewProj, false, vp); gl.uniform4f(PU.uFrame, b.O[0], b.O[1], b.ex[0], b.ex[1]);
        gl.uniform2f(PU.uPx, Math.hypot(vp[1], vp[5], vp[9]) * 0.5 * gl.getParameter(gl.VIEWPORT)[3], 0.5 * b.h); gl.uniform1f(PU.uC, b.c);
        gl.drawArrays(gl.POINTS, 0, g.np);
      }
    }
    gl.bindVertexArray(null);
    if (cullOn) gl.enable(gl.CULL_FACE); if (blendOn) gl.enable(gl.BLEND); if (!depthOn) gl.disable(gl.DEPTH_TEST);
  }
  // the sea's sheet under a box (fftView.js flipSink): its frame, its footprint, how far the sheet is lowered
  const seaA = new Float32Array(8), seaB = new Float32Array(8);
  function seaUniforms(gl2, program) {
    const la = gl.getUniformLocation(program, "uFlipA"), lb = gl.getUniformLocation(program, "uFlipB");
    if (!la || !lb) return;
    seaA.fill(0); seaB.fill(0);
    let n = 0;
    for (const b of boxes) {
      if (dead || n >= 2 || !b.mesh || !b.slot || VIEW === "particles") continue;
      seaA.set([b.O[0], b.O[1], b.ex[0], b.ex[1]], n * 4);
      seaB.set([b.mesh.x0, b.mesh.x1, b.W, 1.6 * b.Hb + 0.5], n * 4);
      n += 1;
    }
    gl.uniform4fv(la, seaA); gl.uniform4fv(lb, seaB);
  }
  globalThis.__flipDraw = draw;
  globalThis.__flipSea = seaUniforms;

  const api = {
    update, behind,
    get on() { return !dead; }, get reason() { return reason; },
  };
  globalThis.__flip = {
    get on() { return !dead; }, get reason() { return reason; },
    boxes: () => boxes.map(info),
    stats: () => ({ on: !dead, reason, live: boxes.length, max: MAX_LIVE, spawned: tot.spawned, freed: tot.freed, steps: tot.steps, meshSkipped: tot.skipped,
      slots: slots.map((s) => ({ busy: !!s.busy, nodesCap: s.solver.nodesCap, bytes: s.solver.pool.bytes })), capacity: CAPACITY, maxCells: MAX_CELLS, view: VIEW,
      timestamps: !!gpu.timestamps, sor: SOR, kv: KV }),
    // a box's rows, one each 0.25 s of its life (live or one of the last 8 freed)
    history: (id) => { const b = boxes.find((x) => x.id === id); if (b) return b.history.slice(); const p = past.find((x) => x.id === id); return p ? p.history.slice() : null; },
    diag,
    past: () => past.map((p) => ({ id: p.id, info: p.info, rows: p.history.length })),
  };
  console.info(`[flip] on ${JSON.stringify({ max: MAX_LIVE, maxCells: MAX_CELLS, capacity: CAPACITY, view: VIEW, timestamps: !!gpu.timestamps })}`);
  return api;
}
