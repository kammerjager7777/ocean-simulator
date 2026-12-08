// v0.14 #131 stage 2a: the Narrow Band FLIP test tank (?flip=tank). A standalone page on its own WebGPU canvas:
// a solitary wave (H 2.0 m on 4.5 m) runs up a 1:10 slope and plunges. PLAN.md "2a tank, exact scene".
// ?fliptank=reef (default: the slope ends in a shelf 1.2 m deep) | beach (the slope runs up to a dry beach).
// URL: ?flipdx= cell size (0.16)   ?flipalpha= FLIP ratio (0.95)   ?flipview=surface|particles|both|slice
//      ?flipcam=side|three|front   ?flippause=1 start paused (the test tool steps with __flip.stepTo)
//      ?flipkv= volume control gain, 1/s (0.5; 0: off)
import { GRAVITY } from "../physics/gravity.js";
import { initFlipGpu, flipFallback, flipModule, flipCompileAll } from "./flipGpu.js";
import { createFlipSolver, flipSolverSources, FLIP_ALPHA } from "./flipSolver.js";
import { flipPrelude, setFlipRadius, flipRadius } from "./flipKernels.js";
import { createFlipSurface, flipSurfaceSources } from "./flipSurface.js";
import { createFlipDebug, flipDebugSources, CAM_WGSL, CAM_BYTES } from "./flipDebug.js";

// ---- the scene (exact) ----
export const TANK = { x0: 0, x1: 68, y0: -5, y1: 4, z0: 0, z1: 4, h0: 4.5, H: 2.0, crestX: 16, toeX: 18, shoreX: 63 };
// ?fliptank=reef (default) | beach. Same wave, grid and walls; only the bed differs.
// reef: y = -4.5 for x < 18, 1:10 up to y = -1.2 at x = 51, then a flat shelf at -1.2 to the end wall (a reef-edge
//       break like the island's: the lip lands in 1.2 m of water).
// beach: the first 2a scene: 1:10 all the way, y = 0 at x = 63, +0.5 at 68 (the wave breaks at the shoreline).
export const TANK_SCENE = new URLSearchParams(globalThis.location?.search ?? "").get("fliptank") === "beach" ? "beach" : "reef";
const REEF = TANK_SCENE === "reef";
const SHELF_Y = -1.2, SHELF_X = TANK.toeX + (SHELF_Y + TANK.h0) * 10;   // 51
const bedY = (x) => { const y = Math.max(-TANK.h0, (x - TANK.shoreX) * 0.1); return REEF ? Math.min(y, SHELF_Y) : y; };
const BED_WGSL = REEF ? /* wgsl */`
fn bedY(x: f32, z: f32) -> f32 { return min(max(-4.5, (x - 63.0) * 0.1), -1.2); }
fn bedN(x: f32, z: f32) -> vec3<f32> { if (x < 18.0 || x > 51.0) { return vec3<f32>(0.0, 1.0, 0.0); } return normalize(vec3<f32>(-0.1, 1.0, 0.0)); }
` : /* wgsl */`
fn bedY(x: f32, z: f32) -> f32 { return max(-4.5, (x - 63.0) * 0.1); }
fn bedN(x: f32, z: f32) -> vec3<f32> { if (x < 18.0) { return vec3<f32>(0.0, 1.0, 0.0); } return normalize(vec3<f32>(-0.1, 1.0, 0.0)); }
`;
const WAVE_K = Math.sqrt(3 * TANK.H / (4 * TANK.h0 ** 3));
const WAVE_C = Math.sqrt(GRAVITY * (TANK.h0 + TANK.H));
const sech2 = (a) => { const c = Math.cosh(a); return 1 / (c * c); };
let WAVE_ON = 1;   // ?flipwave=0: still water at y = 0, nothing moving (the solver must keep it still)
const eta = (x) => WAVE_ON * TANK.H * sech2(WAVE_K * (x - TANK.crestX));
const etaX = (x) => -2 * WAVE_ON * TANK.H * WAVE_K * sech2(WAVE_K * (x - TANK.crestX)) * Math.tanh(WAVE_K * (x - TANK.crestX));
const waveU = (x) => { const e = eta(x); return WAVE_C * e / (TANK.h0 + e); };
const waveV = (x, y) => { const e = eta(x); return -(y + TANK.h0) * WAVE_C * TANK.h0 * etaX(x) / ((TANK.h0 + e) * (TANK.h0 + e)); };

function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

export function buildScene(h, capacity, seed, top = -0.18) {
  const nx = Math.ceil((TANK.x1 - TANK.x0) / h - 1e-6), ny = Math.ceil((TANK.y1 - TANK.y0) / h - 1e-6), nz = Math.ceil((TANK.z1 - TANK.z0) / h - 1e-6);
  const origin = [TANK.x0, TANK.y0, TANK.z0];
  const sx = nx + 1, sy = ny + 1, nodes = sx * sy * (nz + 1);
  const phi0 = new Float32Array(nodes), vel0 = new Float32Array(nodes * 4);
  const etaC = new Float32Array(nx + 1), uF = new Float32Array(nx + 1);
  for (let i = 0; i <= nx; i++) { etaC[i] = eta(origin[0] + (i + 0.5) * h); uF[i] = waveU(origin[0] + i * h); }
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const n = i + sx * (j + sy * k);
    const yc = origin[1] + (j + 0.5) * h;
    phi0[n] = Math.max(-6 * h, Math.min(6 * h, yc - etaC[i]));
    vel0[n * 4] = uF[i];
    vel0[n * 4 + 1] = waveV(origin[0] + (i + 0.5) * h, origin[1] + j * h);
  }
  // band particles: 8 per cell (one per eighth, jittered) where -3h ≤ φ ≤ top·h, above the bed. `top` is set so the
  // union of the jittered spheres starts on the φ0 surface (measured: it lies r_p − 0.37h above the cut for r_p = 0.55h).
  const rnd = mulberry32(seed);
  const parts = new Float32Array(capacity * 8), flags = new Uint32Array(parts.buffer);
  let count = 0;
  for (let i = 0; i < nx; i++) {
    const xc = origin[0] + (i + 0.5) * h, e = eta(xc), b = bedY(xc);
    const jLo = Math.max(0, Math.floor((Math.max(e - 3.6 * h, b - h) - origin[1]) / h)), jHi = Math.min(ny - 1, Math.ceil((e + h - origin[1]) / h));
    for (let j = jLo; j <= jHi; j++) for (let k = 0; k < nz; k++) for (let s = 0; s < 8; s++) {
      const x = origin[0] + (i + 0.5 * ((s & 1) + rnd())) * h, y = origin[1] + (j + 0.5 * (((s >> 1) & 1) + rnd())) * h, z = origin[2] + (k + 0.5 * (((s >> 2) & 1) + rnd())) * h;
      const ph = y - eta(x);
      if (ph > top * h || ph < -3 * h || y < bedY(x) + 0.02 * h) continue;
      if (count >= capacity) continue;
      const o = count * 8;
      parts[o] = x; parts[o + 1] = y; parts[o + 2] = z; flags[o + 3] = 0;
      parts[o + 4] = waveU(x); parts[o + 5] = waveV(x, y); parts[o + 6] = 0; parts[o + 7] = 0;
      count++;
    }
  }
  return { nx, ny, nz, h, origin, phi0, vel0, particles: parts, count };
}

// ---- small matrix helpers (column-major, WebGPU clip z 0..1) ----
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
function viewProj(eye, target, fovDeg, aspect, near, far) {
  const z = norm(sub(eye, target)), x = norm(cross([0, 1, 0], z)), y = cross(z, x);
  const V = [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
  const f = 1 / Math.tan(fovDeg * Math.PI / 360);
  const Pm = [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, far / (near - far), -1, 0, 0, near * far / (near - far), 0];
  const M = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) { let s = 0; for (let k = 0; k < 4; k++) s += Pm[k * 4 + r] * V[c * 4 + k]; M[c * 4 + r] = s; }
  return { M, right: x, up: y };
}

// ---- the tank's own shaders: sky, far wall grid, sand, and the water with the sea's look ----
// Constants from the sea fragment shader (src/render/view.js): Schlick Fresnel 0.02 + 0.98(1 − cos)^5 on the
// reflection sky #A9CBE0 → #4F8FC4 (REFL_HORIZON / REFL_ZENITH, gain 2.4), Beer-Lambert body with
// absorption (0.35, 0.06, 0.02) /m and backscatter, Kd = 1.15 a + bb, Rinf = 0.33 bb / (1.15 a + bb),
// body = 0.54 Rw, carbonate sand (0.481, 0.382, 0.291), wall face (0.0264, 0.0640, 0.1222), exposure 0.86, gamma 2.2.
const SCENE_WGSL = CAM_WGSL + BED_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Cam;
const SKY_H = vec3<f32>(0.6627, 0.7961, 0.8784);
const SKY_Z = vec3<f32>(0.3098, 0.5608, 0.7686);
const SAND = vec3<f32>(0.48145, 0.38216, 0.29125);
const FACE = vec3<f32>(0.02641, 0.06404, 0.1222);
const A_W = vec3<f32>(0.35, 0.06, 0.02);
const B_B = vec3<f32>(0.0005, 0.0011, 0.0024) + 0.0035 * vec3<f32>(0.75, 1.75, 0.9);
const EXPO: f32 = 0.86;
fn enc(lin: vec3<f32>) -> vec4<f32> { return vec4<f32>(pow(max(lin, vec3<f32>(0.0)), vec3<f32>(1.0 / 2.2)), 1.0); }

// sky
struct SkyO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32> };
@vertex fn vsSky(@builtin(vertex_index) vi: u32) -> SkyO {
  let q = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  var o: SkyO; o.pos = vec4<f32>(q[vi], 1.0, 1.0); o.uv = q[vi]; return o;
}
@fragment fn fsSky(i: SkyO) -> @location(0) vec4<f32> {
  return enc(mix(SKY_H, SKY_Z, sqrt(clamp(0.5 + 0.5 * i.uv.y, 0.0, 1.0))));
}

// world geometry with position + normal
struct GO { @builtin(position) pos: vec4<f32>, @location(0) w: vec3<f32>, @location(1) n: vec3<f32> };
@vertex fn vsGeo(@location(0) pos: vec3<f32>, @location(1) n: vec3<f32>) -> GO {
  var o: GO; o.pos = cam.vp * vec4<f32>(pos, 1.0); o.w = pos; o.n = n; return o;
}
fn gridLine(v: f32, period: f32, wPix: f32) -> f32 {
  let s = v / period;
  let d = abs(fract(s - 0.5) - 0.5) * period;
  return 1.0 - smoothstep(0.0, wPix * fwidth(v), d);
}
// far wall (z = max): a 1 m grid, heavier every 5 m, the still water line
@fragment fn fsWall(i: GO) -> @location(0) vec4<f32> {
  var col = vec3<f32>(0.80, 0.86, 0.90);
  let g1 = max(gridLine(i.w.x, 1.0, 1.0), gridLine(i.w.y, 1.0, 1.0));
  let g5 = max(gridLine(i.w.x, 5.0, 1.8), gridLine(i.w.y, 5.0, 1.8));
  col = mix(col, vec3<f32>(0.52, 0.60, 0.66), 0.55 * g1);
  col = mix(col, vec3<f32>(0.30, 0.38, 0.45), 0.8 * g5);
  let w0 = 1.0 - smoothstep(0.0, 2.0 * fwidth(i.w.y), abs(i.w.y - cam.misc.z));
  col = mix(col, vec3<f32>(0.85, 0.25, 0.15), 0.8 * w0);
  return enc(col * col);
}
@fragment fn fsSand(i: GO) -> @location(0) vec4<f32> {
  let n = normalize(i.n);
  let l = 0.55 + 0.45 * max(dot(n, cam.sun.xyz), 0.0);
  var col = SAND * l * 1.2;
  if (n.z < -0.5) { col = SAND * 0.55; }   // the cut face toward the glass
  return enc(col * EXPO);
}

// water
struct WO { @builtin(position) pos: vec4<f32>, @location(0) w: vec3<f32>, @location(1) n: vec3<f32> };
@vertex fn vsWater(@location(0) pos: vec3<f32>, @location(1) oct: vec2<f32>) -> WO {
  var n = vec3<f32>(oct, 1.0 - abs(oct.x) - abs(oct.y));
  let t = max(-n.z, 0.0);
  n.x += select(t, -t, n.x >= 0.0); n.y += select(t, -t, n.y >= 0.0);
  var o: WO; o.pos = cam.vp * vec4<f32>(pos, 1.0); o.w = pos; o.n = normalize(n); return o;
}
@fragment fn fsWater(i: WO) -> @location(0) vec4<f32> {
  let h = cam.box0.w;
  let lo = cam.box0.xyz; let hi = cam.box0.xyz + cam.box1.xyz;
  let Kd = 1.15 * A_W + B_B;
  let Rinf = 0.33 * B_B / Kd;
  let V = normalize(cam.eye.xyz - i.w);
  if (i.w.y < bedY(i.w.x, i.w.z) - 0.005) { discard; }   // the mesh closes a little under the bed; the sand shows there
  // the cut through the water at a wall: the sea's wall model, face colour fading to the deep fog with depth
  if (i.w.z < lo.z + 0.55 * h || i.w.z > hi.z - 0.55 * h || i.w.x < lo.x + 0.55 * h || i.w.x > hi.x - 0.55 * h) {   // the closing skirt spans half a cell
    let z = max(cam.misc.z + 2.0 - i.w.y, 0.0);
    let fog = 1.2 * Rinf;
    let wall = fog + (FACE * 2.2 - fog) * exp(-Kd * z * 0.6);
    return enc(wall * EXPO * 1.6);
  }
  var n = normalize(i.n);
  if (dot(n, V) < 0.0) { n = -n; }
  let cosV = clamp(dot(n, V), 0.0, 1.0);
  let F = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  let R = reflect(-V, n);
  let sky = mix(SKY_H, SKY_Z, sqrt(clamp(R.y, 0.0, 1.0)));
  let seen = smoothstep(-0.04, 0.14, R.y);
  let Hw = max(i.w.y - bedY(i.w.x, i.w.z), 0.0);                      // water under this point
  let Rw = Rinf + (SAND - Rinf) * exp(-2.0 * Kd * Hw);
  let L = cam.sun.xyz;
  var body = 0.54 * Rw * (0.7 + 0.5 * max(dot(n, L), 0.0));
  let Hv = normalize(L + V);
  let spec = pow(max(dot(n, Hv), 0.0), 220.0) * 2.5;
  let wr = min(F * 2.4, 1.0) * seen;
  let lin = body * (1.0 - wr) + sky * wr + vec3<f32>(1.0, 0.96, 0.88) * spec;
  return enc(lin * EXPO * 1.25);
}`;

// ---- the page ----
export async function runFlipTank() {
  const q = new URLSearchParams(location.search);
  // the ocean page's DOM stays in the document but is not shown
  const style = document.createElement("style");
  style.textContent = "body > *:not(#flip-root){display:none !important} html,body{margin:0;height:100%;overflow:hidden;background:#0c1724}";
  document.head.appendChild(style);
  const root = document.createElement("div");
  root.id = "flip-root";
  root.style.cssText = "position:fixed;inset:0";
  const canvas = document.createElement("canvas");
  canvas.id = "flip-canvas";
  canvas.style.cssText = "width:100%;height:100%;display:block";
  root.appendChild(canvas);
  document.body.appendChild(root);

  let dead = false;
  const fail = (reason) => {
    dead = true;
    const f = flipFallback(reason);
    let m = root.querySelector("#flip-msg");
    if (!m) { m = document.createElement("div"); m.id = "flip-msg"; root.appendChild(m); }
    m.style.cssText = "position:absolute;left:10px;bottom:10px;font:13px ui-monospace,Menlo,monospace;color:#fff;background:rgba(150,30,20,.85);padding:6px 10px;border-radius:6px";
    m.textContent = "FLIP tank is off: " + f.reason;
    return f;
  };

  const gpu = await initFlipGpu();
  if (!gpu.ok) return fail(gpu.reason);
  const { device, format } = gpu;
  gpu.onLost((r) => { if (!dead) fail(r); });
  device.addEventListener("uncapturederror", (e) => { console.error("[flip] GPU error: " + e.error.message); if (!dead) fail("GPU error: " + e.error.message); });

  const num = (k, d) => { const v = Number(q.get(k)); return q.has(k) && Number.isFinite(v) ? v : d; };
  const h = Math.min(0.5, Math.max(0.06, num("flipdx", 0.16)));
  const capacity = Math.round(num("flipcap", 600000));
  const SEED = 131;
  let view = ["surface", "particles", "both", "slice"].includes(q.get("flipview")) ? q.get("flipview") : "surface";

  let solver, surface, debug, pipes, sandBuf, sandCount, sandTopCount, wallBuf, camBuf, ctx, depthTex = null;
  const DEPTH = "depth32float";
  try {
    setFlipRadius(num("fliprp", 0.7));
    // every WGSL module of the page compiles first, so one load reports every compile error
    await flipCompileAll(device, [...flipSolverSources(BED_WGSL), ...flipSurfaceSources(flipPrelude(BED_WGSL)), ...flipDebugSources(BED_WGSL), ["flip.scene", SCENE_WGSL]]);
    WAVE_ON = q.get("flipwave") === "0" ? 0 : 1;
    const rpH = flipRadius();
    const seedTop = num("fliptop", -(rpH - 0.37 + 0.35 * (rpH - 0.55)));
    const scene = buildScene(h, capacity, SEED, seedTop);
    solver = await createFlipSolver(gpu, {
      ...scene, capacity, waveSpeed: WAVE_C, bedWgsl: BED_WGSL, bedY: (x) => bedY(x), seed: SEED,
      alpha: num("flipalpha", FLIP_ALPHA), kd: num("flipkd", undefined), kdBand: num("flipkdband", undefined), kv: num("flipkv", 0.5), sorIters: Math.round(num("flipsor", 120)), smooth: num("flipsmooth", 0), smoothN: num("flipsmoothn", 1), diag: num("flipdiag", 0), advect: q.get("flipadv") === "mc" ? "mc" : "sl", diagShoreX: 55,
      maxSpeed0: WAVE_C * TANK.H / (TANK.h0 + TANK.H),
    });
    surface = await createFlipSurface(gpu, solver, flipPrelude(BED_WGSL));
    camBuf = solver.pool.buffer("flip.cam", CAM_BYTES, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST);
    debug = await createFlipDebug(gpu, solver, camBuf, BED_WGSL, { depthFormat: DEPTH });
    root.appendChild(debug.hud);

    ctx = canvas.getContext("webgpu");
    if (!ctx) throw new Error("no webgpu canvas context");
    ctx.configure({ device, format, alphaMode: "opaque" });

    // sand: the bed's top and its cut face toward the glass; far wall quad
    const X1 = scene.origin[0] + scene.nx * h, Z1 = scene.origin[2] + scene.nz * h, Y0 = scene.origin[1], Y1 = scene.origin[1] + scene.ny * h;
    const xs = REEF ? [TANK.x0, TANK.toeX, SHELF_X, X1] : [TANK.x0, TANK.toeX, X1], sv = [];
    const quad = (a, b, c, d, n) => { for (const p of [a, b, c, a, c, d]) sv.push(...p, ...n); };
    for (let s = 0; s + 1 < xs.length; s++) {
      const xa = xs[s], xb = xs[s + 1], ya = bedY(xa), yb = bedY(xb);
      quad([xa, ya, TANK.z0], [xb, yb, TANK.z0], [xb, yb, Z1], [xa, ya, Z1], norm([-(yb - ya), xb - xa, 0]));
    }
    sandTopCount = sv.length / 6;
    // the cut face toward the glass, drawn last and over everything when the camera is on the glass side
    for (let s = 0; s + 1 < xs.length; s++) {
      const xa = xs[s], xb = xs[s + 1], ya = bedY(xa), yb = bedY(xb);
      quad([xa, Y0, TANK.z0], [xb, Y0, TANK.z0], [xb, yb, TANK.z0], [xa, ya, TANK.z0], [0, 0, -1]);
    }
    sandCount = sv.length / 6;
    sandBuf = solver.pool.buffer("flip.sand", sv.length * 4, GPUBufferUsage.VERTEX, new Float32Array(sv));
    const wv = [];
    for (const p of [[TANK.x0, Y0, Z1], [X1, Y0, Z1], [X1, Y1, Z1], [TANK.x0, Y0, Z1], [X1, Y1, Z1], [TANK.x0, Y1, Z1]]) wv.push(...p, 0, 0, -1);
    wallBuf = solver.pool.buffer("flip.wall", wv.length * 4, GPUBufferUsage.VERTEX, new Float32Array(wv));

    const mod = await flipModule(device, SCENE_WGSL, "flip.scene");
    const layout = device.createPipelineLayout({ bindGroupLayouts: [debug.camLayout] });
    const geoBuf = [{ arrayStride: 24, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "float32x3" }] }];
    const rp = (label, vs, fs, buffers, depthWrite = true, compare = "less") => device.createRenderPipelineAsync({
      label, layout, vertex: { module: mod, entryPoint: vs, buffers }, fragment: { module: mod, entryPoint: fs, targets: [{ format }] },
      primitive: { topology: "triangle-list", cullMode: "none" },
      depthStencil: { format: DEPTH, depthWriteEnabled: depthWrite, depthCompare: compare },
    });
    device.pushErrorScope("validation");
    pipes = {
      sky: await rp("flip.sky", "vsSky", "fsSky", [], false, "always"),
      wall: await rp("flip.wall", "vsGeo", "fsWall", geoBuf),
      sand: await rp("flip.sand", "vsGeo", "fsSand", geoBuf),
      sandFace: await rp("flip.sandFace", "vsGeo", "fsSand", geoBuf, true, "always"),
      water: await rp("flip.water", "vsWater", "fsWater", [surface.vertexLayout]),
    };
    const err = await device.popErrorScope();
    if (err) throw new Error("render pipeline: " + err.message);
  } catch (e) {
    return fail(e.message || String(e));
  }

  // ---- camera ----
  const mid = [(TANK.x0 + TANK.x1) / 2, -0.5, (TANK.z0 + TANK.z1) / 2];
  const CAMS = {
    side: (aspect) => {            // looking along +z at the whole tank
      const fov = 20, t = Math.tan(fov * Math.PI / 360);
      const d = Math.max(36.5 / (t * aspect), 5.2 / t);
      return { eye: [mid[0], -0.4, -d], target: [mid[0], -0.4, 2], fov };
    },
    // 3/4 view of the break zone: x 58-67 on the shelf (reef) or the shoreline (beach)
    three: () => (REEF ? { eye: [74, 5, -10], target: [62, 0.2, 2], fov: 40 } : { eye: [71, 5, -10], target: [58, 0.3, 2], fov: 40 }),
    front: () => ({ eye: [73, 3.2, 2], target: [45, -0.5, 2], fov: 40 }),     // from the beach, into the wave
  };
  let camName = CAMS[q.get("flipcam")] ? q.get("flipcam") : "side";
  let camUser = null;
  const camData = new Float32Array(CAM_BYTES / 4);
  const sun = norm([-0.35, 0.8, -0.5]);

  function resize() {
    const dpr = Math.min(globalThis.devicePixelRatio || 1, 2);
    const w = Math.max(2, Math.round(canvas.clientWidth * dpr)), hh = Math.max(2, Math.round(canvas.clientHeight * dpr));
    if (canvas.width !== w || canvas.height !== hh || !depthTex) {
      canvas.width = w; canvas.height = hh;
      if (depthTex) depthTex.destroy();
      depthTex = device.createTexture({ size: [w, hh], format: DEPTH, usage: GPUTextureUsage.RENDER_ATTACHMENT });
    }
  }

  const st = solver.stats;
  function render() {
    if (dead) return;
    resize();
    const aspect = canvas.width / canvas.height;
    const cam = camUser || CAMS[camName](aspect);
    const { M, right, up } = viewProj(cam.eye, cam.target, cam.fov, aspect, 0.3, 600);
    camData.set(M, 0);
    camData.set([...cam.eye, 1], 16); camData.set([...right, 0], 20); camData.set([...up, 0], 24); camData.set([...sun, 0], 28);
    camData.set([...solver.origin, h], 32);
    camData.set([solver.dims[0] * h, solver.dims[1] * h, solver.dims[2] * h, WAVE_C], 36);
    camData.set([canvas.width, canvas.height, 0, st.t], 40);
    device.queue.writeBuffer(camBuf, 0, camData);
    const enc = device.createCommandEncoder({ label: "flip.frame" });
    const wantSurface = view === "surface" || view === "both";
    if (wantSurface) surface.encode(enc);
    const pass = enc.beginRenderPass({
      colorAttachments: [{ view: ctx.getCurrentTexture().createView(), loadOp: "clear", storeOp: "store", clearValue: { r: 0.05, g: 0.07, b: 0.1, a: 1 } }],
      depthStencilAttachment: { view: depthTex.createView(), depthClearValue: 1, depthLoadOp: "clear", depthStoreOp: "store" },
    });
    if (view === "slice") debug.drawSlice(pass);
    else {
      pass.setBindGroup(0, debug.camGroup);
      pass.setPipeline(pipes.sky); pass.draw(3);
      pass.setPipeline(pipes.wall); pass.setVertexBuffer(0, wallBuf); pass.draw(6);
      const glassSide = cam.eye[2] < TANK.z0;
      pass.setPipeline(pipes.sand); pass.setVertexBuffer(0, sandBuf); pass.draw(glassSide ? sandTopCount : sandCount);
      if (wantSurface) { pass.setPipeline(pipes.water); surface.draw(pass); }
      if (view === "particles" || view === "both") debug.drawParticles(pass);
      if (glassSide) { pass.setBindGroup(0, debug.camGroup); pass.setPipeline(pipes.sandFace); pass.setVertexBuffer(0, sandBuf); pass.draw(sandCount - sandTopCount, 1, sandTopCount); }
    }
    pass.end();
    device.queue.submit([enc.finish()]);
    debug.setHud(st, `\n${TANK_SCENE}  h ${h} m  grid ${solver.dims.join(" × ")}  view ${view}  cam ${camUser ? "user" : camName}`);
  }

  // ---- stepping: every solver step goes through one queue, so the live loop and stepTo never interleave ----
  let paused = q.get("flippause") === "1";
  let chain = Promise.resolve();
  const serial = (fn) => { const p = chain.then(fn); chain = p.catch((e) => { if (!dead) fail(e.message || String(e)); }); return p; };
  const FRAME = 1 / 30, MAX_SUB = 4;
  async function frameSteps() {
    const target = st.t + FRAME;
    let n = 0;
    while (!dead && n < MAX_SUB && st.t < target - 1e-9) { await solver.step(); n++; }
    st.substeps = n;
  }
  async function loop() {
    while (!dead) {
      if (!paused) await serial(frameSteps);
      await serial(async () => render());
      await new Promise((r) => requestAnimationFrame(r));
    }
  }

  const stats = () => ({
    t: st.t, particles: st.particles, cells: st.cells, fluidVolume: st.fluidVolume, volume0: st.volume0, maxSpeed: st.maxSpeed,
    substeps: st.substeps, residual: st.residual, spray: st.spray, foam: st.foam, gpuMs: st.gpuMs,
    step: st.step, dt: st.dt, nan: st.nan, capacity, h, dims: solver.dims, c: WAVE_C,
    // the same volume by a smoothed Heaviside (ε = 1.5h) and by the count of cells with φ < 0; the volume control's target
    volSmooth: st.volSmooth, volSmooth0: st.volSmooth0, volCount: st.volCount, volCount0: st.volCount0, divTarget: st.divTarget,
  });
  globalThis.__flip = {
    on: true, reason: "",
    // run the fixed-dt sim to sim time t (the step that reaches it), render one frame, resolve with the stats
    stepTo(t) {
      paused = true;
      return serial(async () => {
        let n = 0;
        while (!dead && st.t < t - 1e-6) { await solver.step(); n++; }
        st.substeps = n;
        render();
        await device.queue.onSubmittedWorkDone();
        return stats();
      });
    },
    pause(b) { paused = !!b; },
    stats,
    cam(c) {
      if (typeof c === "string") { if (CAMS[c]) { camName = c; camUser = null; } }
      else if (c && c.eye && c.target) camUser = { eye: c.eye.map(Number), target: c.target.map(Number), fov: Number(c.fov) || 30 };
      else camUser = null;
      return serial(async () => { render(); await device.queue.onSubmittedWorkDone(); });
    },
    view(v) { if (["surface", "particles", "both", "slice"].includes(v)) view = v; return serial(async () => { render(); await device.queue.onSubmittedWorkDone(); }); },
    solver,
  };
  addEventListener("resize", () => serial(async () => render()));
  loop();
  return globalThis.__flip;
}
