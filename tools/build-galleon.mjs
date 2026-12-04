// #118 Builds assets/galleon.glb and assets/galleon/*.webp from Poly Haven "Dutch Ship Large 01" (CC0; assets/CREDITS.md).
// node tools/build-galleon.mjs [source dir with dutch_ship_large_01_2k.gltf + .bin + textures/]
//
// Body frame, as the v011 ship (boatView.js): bow +x, origin at the still waterline's midpoint, keel at -SHIP_DRAFT.
//  - x: as modelled (the hull at its waterline runs -11.0 .. 11.5 m, the physics outline -11.3 .. 11.4)
//  - y: sunk 0.384 m (the keel, model -1.916, to -2.3)
//  - z: the hull squeezed to the physics waterline's 2.83 m half beam (x 0.661: the model's is 4.28 m there). The rig
//    takes the same squeeze up to the channels (model y 5.5) and eases back to 1 by the lower tops (y 14), so the
//    shrouds still meet the hull, stay straight enough, and the yards (and so the sails) keep their span.
// Set sails: square sails on the fore and main course and topsail yards and a spritsail under the bowsprit, from the
// furled bundles' positions (the yards), as grids with cloth u/v (TEXCOORD_1) for the shader's sail motion (kind 1),
// textured from a canvas panel of the sails map; a pennant at the main truck (kind 2). The furled bundles stay in the
// file (mesh galleon_furled) for ?galleonsails=furled. AO is baked per vertex (_AO) against the hull and rig.
// Texture layers (two sampler2DArrays in the boat shader, layer = material: hull 0, rigging 1, sails 2): per material an
// albedo layer (RGB diffuse, A the map's AO; sRGB) and a surface layer (RG the OpenGL normal's x and y, B roughness, A metalness), 2048^2, WebP.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

const SRC = process.argv[2] || "/tmp/v012-assets/ship/dutch_ship_large_01";
const ROOT = new URL("../", import.meta.url).pathname;
const OUT_GLB = path.join(ROOT, "assets/galleon.glb"), OUT_TEX = path.join(ROOT, "assets/galleon");
const gltf = JSON.parse(fs.readFileSync(path.join(SRC, "dutch_ship_large_01_2k.gltf"), "utf8"));
const bin = fs.readFileSync(path.join(SRC, gltf.buffers[0].uri));
const acc = (i) => {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView], w = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
  const o = bin.byteOffset + (v.byteOffset || 0) + (a.byteOffset || 0);
  return Array.from(new T(bin.buffer.slice(o, o + a.count * w * T.BYTES_PER_ELEMENT)));
};

// ---- the body transform ----
const SINK = 0.384, ZS = 2.83 / 4.28;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const zsRig = (y) => ZS + (1 - ZS) * smooth(5.5, 14, y);
const xf = (p, rig) => { const s = rig ? zsRig(p[1]) : ZS; return [p[0], p[1] - SINK, p[2] * s]; };
const xn = (n, p, rig) => { const s = rig ? zsRig(p[1]) : ZS; const m = [n[0], n[1], n[2] / s], l = Math.hypot(...m) || 1; return m.map((x) => x / l); };

const meshes = []; // { name, P, N, UV, UV1?, I, layer, cloth?, extras }
const prim = (mi) => gltf.meshes[mi].primitives[0];
function loadMesh(mi, name, layer, rig) {
  const pr = prim(mi), P0 = acc(pr.attributes.POSITION), N0 = acc(pr.attributes.NORMAL), UV = acc(pr.attributes.TEXCOORD_0), I = acc(pr.indices);
  const n = P0.length / 3, P = new Array(n * 3), N = new Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = [P0[3 * i], P0[3 * i + 1], P0[3 * i + 2]];
    const q = xf(p, rig), m = xn([N0[3 * i], N0[3 * i + 1], N0[3 * i + 2]], p, rig);
    P[3 * i] = q[0]; P[3 * i + 1] = q[1]; P[3 * i + 2] = q[2]; N[3 * i] = m[0]; N[3 * i + 1] = m[1]; N[3 * i + 2] = m[2];
  }
  return { name, P, N, UV, I, layer, model: P0 };
}
const hull = loadMesh(0, "galleon_hull", 0, false);
const rigging = loadMesh(1, "galleon_rigging", 2, true);
const furled = loadMesh(2, "galleon_furled", 4, true);

// ---- the yards, from the furled bundles (connected pieces of the sails mesh, in model coords) ----
function pieces(m) {
  const n = m.model.length / 3, par = Array.from({ length: n }, (_, i) => i);
  const f = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  for (let t = 0; t < m.I.length; t += 3) { const a = f(m.I[t]); par[f(m.I[t + 1])] = a; par[f(m.I[t + 2])] = a; }
  const C = new Map();
  for (let i = 0; i < n; i++) { const r = f(i); let c = C.get(r); if (!c) C.set(r, c = { mn: [1e9, 1e9, 1e9], mx: [-1e9, -1e9, -1e9], v: [] }); c.v.push(i); for (let k = 0; k < 3; k++) { c.mn[k] = Math.min(c.mn[k], m.model[3 * i + k]); c.mx[k] = Math.max(c.mx[k], m.model[3 * i + k]); } }
  return [...C.values()];
}
// the rig's compact pieces (tops, crosstrees, caps, blocks, parrels: under 3.2 m every way; not the masts, yards or
// ropes), model coords: a set sail must clear them
const OBST = [];
for (const c of pieces(rigging)) if (Math.max(c.mx[0] - c.mn[0], c.mx[1] - c.mn[1], c.mx[2] - c.mn[2]) < 3.2) for (const i of c.v) OBST.push([rigging.model[3 * i], rigging.model[3 * i + 1], rigging.model[3 * i + 2]]);
const bundles = pieces(furled).sort((a, b) => b.mx[0] - a.mx[0] || a.mx[1] - b.mx[1]);
// masts (model x of the lower masts, from the rig) and the deck
const MAST = { fore: 10.05, main: -0.85, mizzen: -8.6 }, DECK = 4.3;
const near = (x, m) => Math.abs(x - m) < 3;
const yards = [];
for (const b of bundles) {
  const mast = near((b.mn[0] + b.mx[0]) / 2, MAST.fore) ? "fore" : near((b.mn[0] + b.mx[0]) / 2, MAST.main) ? "main" : null;
  if (!mast) continue;
  yards.push({ mast, x: MAST[mast] + 0.35, y: b.mx[1] - 0.15, half: Math.max(-b.mn[2], b.mx[2]) * 0.98 });
}
for (const m of ["fore", "main"]) { const L = yards.filter((y) => y.mast === m).sort((a, b) => a.y - b.y); L.forEach((y, k) => { y.level = k; }); }
// the spritsail yard under the bowsprit (a rigging piece: model x 19.04 .. 19.27, y 6.31 .. 6.54, z -3.47 .. 3.67)
const sprit = { mast: "sprit", x: 19.15, y: 6.4, half: 3.45, level: 0 };

// ---- set sails ----
// canvas panel of the sails map (image coordinates, v down): seams run along v
const PANEL = { u0: 0.405, u1: 0.955, v0: 0.015, v1: 0.225 };
let seedN = 0;
const seedOf = () => { const x = Math.sin(++seedN * 12.9898 + 78.233) * 43758.5453; return (x - Math.floor(x)) * 6.2831853; };
function squareSail(top, bot, NU, NV, bellyX) {
  // top: { x, y, half } (model), bot: { x, y, half }; grid in model coords then the rig transform
  const P = [], N = [], UV = [], UV1 = [], I = [];
  const h = top.y - bot.y;
  // clearance: per row, how far forward of the sail's plane the rig's compact pieces reach (+0.3 m), then a ramp of
  // 0.45 m per metre of height so the sail swells smoothly over a top instead of folding round it; not at the head
  const need = [], off = [];
  for (let j = 0; j <= NV; j++) {
    const v = j / NV, y = top.y - v * h, half = top.half + (bot.half - top.half) * v, x0 = top.x + (bot.x - top.x) * v;
    let ob = -1e9; for (const q of OBST) if (Math.abs(q[1] - y) < 0.5 && Math.abs(q[2]) < half && q[0] > x0 - 1.2 && q[0] < x0 + 2.5) ob = Math.max(ob, q[0]);
    need.push({ y, n: v < 0.08 ? 0 : Math.max(0, ob + 0.3 - x0) });
  }
  for (let j = 0; j <= NV; j++) { let o = 0; for (const k of need) o = Math.max(o, k.n - Math.abs(k.y - need[j].y) * 0.45); off.push(o * smooth(0, 0.12, j / NV)); }
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
    const u = i / NU, v = j / NV;
    const half = top.half + (bot.half - top.half) * v;
    const z = (u - 0.5) * 2 * half * (1 - 0.04 * Math.sin(Math.PI * v)); // the leeches hollow a little
    const y = top.y - v * h - 0.12 * Math.sin(Math.PI * u) * v;          // the foot roaches up
    const x = top.x + (bot.x - top.x) * v + bellyX * Math.sin(Math.PI * u) * Math.sin(Math.PI * Math.min(1, v * 1.1)) + off[j] * (0.35 + 0.65 * Math.sin(Math.PI * u)); // a set belly, forward, and the clearance
    const p = [x, y, z], q = xf(p, true);
    P.push(...q); N.push(1, 0, 0);
    UV.push(PANEL.u0 + (PANEL.u1 - PANEL.u0) * u, PANEL.v0 + (PANEL.v1 - PANEL.v0) * v);
    UV1.push(u, v);
  }
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) { const a = j * (NU + 1) + i, b = a + 1, c = a + NU + 1, d = c + 1; I.push(a, c, b, b, c, d); }
  // smooth normals across the sheet (one side; the shader lights the back face as a front face)
  const NN = new Array(P.length).fill(0);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
    const e1 = [0, 1, 2].map((k) => P[3 * b + k] - P[3 * a + k]), e2 = [0, 1, 2].map((k) => P[3 * c + k] - P[3 * a + k]);
    const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) NN[3 * v + k] += f[k];
  }
  for (let v = 0; v < NN.length; v += 3) { const l = Math.hypot(NN[v], NN[v + 1], NN[v + 2]) || 1; for (let k = 0; k < 3; k++) N[v + k] = NN[v + k] / l; }
  const hb = xf([top.x, top.y, 0], true)[1] - xf([bot.x, bot.y, 0], true)[1];
  return { P, N, UV, UV1, I, extras: { kind: 1, axis: [1, 0, 0], height: hb, seed: seedOf(), clear: +Math.max(...off).toFixed(2) } };
}
// smooth normals over a grid's triangles
function gridNormals(P, I) {
  const N = new Array(P.length).fill(0);
  for (let t = 0; t < I.length; t += 3) {
    const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
    const e1 = [0, 1, 2].map((k) => P[3 * b + k] - P[3 * a + k]), e2 = [0, 1, 2].map((k) => P[3 * c + k] - P[3 * a + k]);
    const f = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
    for (const v of [a, b, c]) for (let k = 0; k < 3; k++) N[3 * v + k] += f[k];
  }
  for (let v = 0; v < N.length; v += 3) { const l = Math.hypot(N[v], N[v + 1], N[v + 2]) || 1; N[v] /= l; N[v + 1] /= l; N[v + 2] /= l; if (!(l > 1e-12)) N[v + 2] = 1; }
  return N;
}
// the mizzen's lateen sail, from the lateen yard (a rig piece running from forward-low to aft-high) to a clew over the
// taffrail: a triangle tack A (the yard's fore end), peak B (its aft end), clew C. Fore-and-aft: its axis is z, the sheet
// hangs 0.3 m to starboard of the yard, with a light set belly to starboard (the shader's push follows the wind).
function lateenSail() {
  const yd = pieces(rigging).filter((c) => c.mx[0] - c.mn[0] > 6 && c.mx[1] - c.mn[1] > 8 && c.mx[2] - c.mn[2] < 0.6 && c.mx[0] < -3).sort((a, b) => b.v.length - a.v.length)[0];
  if (!yd) return null;
  const z0 = yd.mx[2] + 0.3;
  const A = [yd.mx[0] - 0.4, yd.mn[1] + 0.5], B = [yd.mn[0] + 0.4, yd.mx[1] - 0.5], C = [-12.7, 9.35];
  const NU = 14, NV = 12, P = [], UV = [], UV1 = [], I = [];
  for (let j = 0; j <= NV; j++) for (let i = 0; i <= NU; i++) {
    const u = i / NU, v = j / NV;
    const Y = [A[0] + (B[0] - A[0]) * u, A[1] + (B[1] - A[1]) * u], F = [A[0] + (C[0] - A[0]) * u, A[1] + (C[1] - A[1]) * u];
    const x = Y[0] + (F[0] - Y[0]) * v, y = Y[1] + (F[1] - Y[1]) * v;
    const z = z0 + 0.3 * Math.sin(Math.PI * u) * Math.sin(Math.PI * Math.min(1, v * 1.1));
    P.push(...xf([x, y, z], true));
    UV.push(PANEL.u0 + (PANEL.u1 - PANEL.u0) * u, PANEL.v0 + (PANEL.v1 - PANEL.v0) * v); UV1.push(u, v);
  }
  for (let j = 0; j < NV; j++) for (let i = 0; i < NU; i++) { const a = j * (NU + 1) + i, b = a + 1, c = a + NU + 1, d = c + 1; I.push(a, c, b, b, c, d); }
  return { name: "mizzen_lateen", P, N: gridNormals(P, I), UV, UV1, I, extras: { kind: 1, axis: [0, 0, 1], height: B[1] - C[1], seed: seedOf() } };
}
const sails = [];
for (const m of ["fore", "main"]) {
  const L = yards.filter((y) => y.mast === m).sort((a, b) => a.y - b.y);
  if (!L.length) continue;
  const course = L[0], top = L[L.length - 1];
  // the course from its yard, its foot as wide as the yard: the fore to 1.6 m over the deck, the main to model y 8 (body
  // 7.6), just over the helm camera's eye, so the sea shows under it from the quarterdeck; the topsail down to the course yard
  sails.push({ name: `${m}_course`, ...squareSail(course, { x: course.x + 0.6, y: m === "main" ? 8.0 : DECK + 1.6, half: course.half }, 14, 14, 0.55) });
  if (top !== course) sails.push({ name: `${m}_topsail`, ...squareSail(top, { x: course.x + 0.15, y: course.y + 0.15, half: course.half * 0.97 }, 12, 16, 0.5) });
}
sails.push({ name: "spritsail", ...squareSail(sprit, { x: sprit.x + 0.5, y: sprit.y - 2.6, half: sprit.half * 0.92 }, 10, 6, 0.3) });
{ const l = lateenSail(); if (l) sails.push(l); }

// ---- the pennant at the main truck (the main topmast's head: model x -0.75, y 25.45) ----
function pennant() {
  const hoist = [-0.75, 25.2, 0], q = xf(hoist, true), L = 5.5, H = 0.55, NU = 18;
  const P = [], N = [], UV = [], UV1 = [], I = [];
  for (let i = 0; i <= NU; i++) for (let j = 0; j <= 1; j++) {
    const u = i / NU, v = j;
    const hh = H * (1 - 0.85 * u);
    P.push(q[0], q[1] + (0.5 - v) * hh, q[2] + u * L + 0.03); N.push(1, 0, 0);
    UV.push(u, v); UV1.push(u, v);
  }
  for (let i = 0; i < NU; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; I.push(a, c, b, b, c, d); }
  return { name: "pennant", P, N, UV, UV1, I, extras: { kind: 2, hoist: q, length: L, depth: H, seed: 1.3 } };
}
const flag = pennant();

// ---- the anchor (the model has none): a stocked iron anchor catted at the starboard bow, its ring outside the hull's
// side, for the pendulum (kind 3). Body coordinates directly.
function hullHalfBeam(xb, yb) { // the hull's half beam at body (x, y), to starboard (+z), from its triangles
  let best = 0; const P = hull.P, I = hull.I;
  for (let t = 0; t < I.length; t += 3) {
    const v = [0, 1, 2].map((k) => [P[3 * I[t + k]], P[3 * I[t + k] + 1], P[3 * I[t + k] + 2]]);
    for (let e = 0; e < 3; e++) { const a = v[e], b = v[(e + 1) % 3]; if ((a[1] - yb) * (b[1] - yb) > 0 || a[1] === b[1]) continue; const s = (yb - a[1]) / (b[1] - a[1]); const x = a[0] + s * (b[0] - a[0]), z = a[2] + s * (b[2] - a[2]); if (Math.abs(x - xb) < 0.35 && z > best) best = z; }
  }
  return best;
}
function anchor() {
  const ax = 9.2, ay = 3.35, L = 2.6, zr = hullHalfBeam(ax, ay) + 0.3;
  const P = [], N = [], I = [];
  const ring = [ax, ay, zr];
  // a tube along a polyline of centres with radius r (8 sides), capped
  const tube = (pts, r, flatY = 1) => {
    const S = 8, base = P.length / 3;
    for (let i = 0; i < pts.length; i++) {
      const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)];
      const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], dl = Math.hypot(...d); d[0] /= dl; d[1] /= dl; d[2] /= dl;
      const up = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
      let u = [d[1] * up[2] - d[2] * up[1], d[2] * up[0] - d[0] * up[2], d[0] * up[1] - d[1] * up[0]]; const ul = Math.hypot(...u); u = u.map((x) => x / ul);
      const w = [d[1] * u[2] - d[2] * u[1], d[2] * u[0] - d[0] * u[2], d[0] * u[1] - d[1] * u[0]];
      for (let k = 0; k < S; k++) { const th = (k / S) * Math.PI * 2, c = Math.cos(th), sn = Math.sin(th) * flatY; const nn = [u[0] * c + w[0] * sn, u[1] * c + w[1] * sn, u[2] * c + w[2] * sn], nl = Math.hypot(...nn); P.push(pts[i][0] + r * nn[0], pts[i][1] + r * nn[1], pts[i][2] + r * nn[2]); N.push(nn[0] / nl, nn[1] / nl, nn[2] / nl); }
    }
    for (let i = 0; i + 1 < pts.length; i++) for (let k = 0; k < S; k++) { const a = base + i * S + k, b = base + i * S + (k + 1) % S, c = a + S, d = b + S; I.push(a, b, c, b, d, c); }
    for (const [i, sg] of [[0, -1], [pts.length - 1, 1]]) { const a = pts[Math.max(0, i - 1)], b = pts[Math.min(pts.length - 1, i + 1)]; const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], dl = Math.hypot(...d); const c0 = P.length / 3; P.push(...pts[i]); N.push(sg * d[0] / dl, sg * d[1] / dl, sg * d[2] / dl); for (let k = 0; k < S; k++) I.push(c0, base + i * S + k, base + i * S + (k + 1) % S); }
  };
  const at = (dx, dy, dz) => [ax + dx, ay + dy, zr + dz];
  tube([at(0, -0.12, 0), at(0, -L, 0)], 0.075);                                  // shank
  tube([at(0, -0.3, -0.85), at(0, -0.3, 0.85)], 0.07);                           // the stock, across (wood in life; dark)
  // arms: an arc in the x-y plane through the crown (the shank's foot), tips up and out
  const A = 1.05, arc = []; for (let k = 0; k <= 10; k++) { const s2 = -1 + (2 * k) / 10, th = s2 * 1.15; arc.push(at(A * Math.sin(th), -L + A * (1 - Math.cos(th)), 0)); }
  tube(arc, 0.07);
  for (const sg of [-1, 1]) { const th = sg * 1.15, tip = [A * Math.sin(th), -L + A * (1 - Math.cos(th))]; tube([at(tip[0] - sg * 0.14, tip[1] - 0.2, 0), at(tip[0] + sg * 0.05, tip[1] + 0.12, 0)], 0.17, 0.25); } // flukes
  // the ring
  const rp = []; for (let k = 0; k <= 12; k++) { const th = (k / 12) * Math.PI * 2; rp.push(at(0.16 * Math.sin(th), 0.04 + 0.16 * Math.cos(th), 0)); }
  tube(rp, 0.025);
  return { name: "anchor", P, N, UV: new Array((P.length / 3) * 2).fill(0), I, AO: new Array(P.length / 3).fill(1), extras: { kind: 3, ring, length: L } };
}
const anc = anchor();

// ---- AO, baked per vertex against the hull and rig (occupancy grid, 14 rays over the normal's hemisphere) ----
function bakeAO(targets, occluders, cell = 0.3) {
  const mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (const m of occluders) for (let i = 0; i < m.P.length; i += 3) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], m.P[i + k]); mx[k] = Math.max(mx[k], m.P[i + k]); }
  const G = [0, 1, 2].map((k) => Math.ceil((mx[k] - mn[k]) / cell) + 3);
  const occ = new Uint8Array(G[0] * G[1] * G[2]);
  const at = (x, y, z) => { const i = Math.floor((x - mn[0]) / cell) + 1, j = Math.floor((y - mn[1]) / cell) + 1, k = Math.floor((z - mn[2]) / cell) + 1; return i < 0 || j < 0 || k < 0 || i >= G[0] || j >= G[1] || k >= G[2] ? -1 : (k * G[1] + j) * G[0] + i; };
  for (const m of occluders) for (let t = 0; t < m.I.length; t += 3) {
    const a = m.I[t] * 3, b = m.I[t + 1] * 3, c = m.I[t + 2] * 3, P = m.P;
    const e = Math.max(Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]), Math.hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]));
    const s = Math.min(40, Math.max(1, Math.ceil(e / (cell * 0.5))));
    for (let i = 0; i <= s; i++) for (let j = 0; i + j <= s; j++) { const u = i / s, v = j / s, w = 1 - u - v, q = at(P[a] * w + P[b] * u + P[c] * v, P[a + 1] * w + P[b + 1] * u + P[c + 1] * v, P[a + 2] * w + P[b + 2] * u + P[c + 2] * v); if (q >= 0) occ[q] = 1; }
  }
  const DIRS = []; for (let k = 0; k < 14; k++) { const z = 0.15 + 0.85 * ((k + 0.5) / 14), r = Math.sqrt(1 - z * z), ph = k * 2.39996; DIRS.push([r * Math.cos(ph), r * Math.sin(ph), z]); }
  const STEPS = [1.5, 2.2, 3.2, 4.5, 6.2, 8.5, 11].map((x) => x * cell);
  for (const m of targets) {
    m.AO = new Array(m.P.length / 3);
    for (let i = 0; i < m.P.length / 3; i++) {
      const nx = m.N[3 * i], ny = m.N[3 * i + 1], nz = m.N[3 * i + 2];
      const tx = Math.abs(nx) < 0.9 ? [0, nz, -ny] : [-nz, 0, nx], tl = Math.hypot(...tx) || 1; tx[0] /= tl; tx[1] /= tl; tx[2] /= tl;
      const bx = [ny * tx[2] - nz * tx[1], nz * tx[0] - nx * tx[2], nx * tx[1] - ny * tx[0]];
      let hit = 0;
      for (const [dx, dy, dz] of DIRS) {
        const rx = tx[0] * dx + bx[0] * dy + nx * dz, ry = tx[1] * dx + bx[1] * dy + ny * dz, rz = tx[2] * dx + bx[2] * dy + nz * dz;
        for (const st of STEPS) { const q = at(m.P[3 * i] + rx * st, m.P[3 * i + 1] + ry * st, m.P[3 * i + 2] + rz * st); if (q >= 0 && occ[q]) { hit += 1; break; } }
      }
      m.AO[i] = Math.max(0.3, 1 - 0.8 * hit / DIRS.length);
    }
  }
}
bakeAO([hull, rigging, furled], [hull, rigging]);
for (const s of [...sails, flag]) s.AO = new Array(s.P.length / 3).fill(1);

// ---- textures ----
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "galleon-"));
const N2 = 2048;
function readBmp(file) {
  const bmp = path.join(TMP, path.basename(file) + ".bmp");
  execFileSync("sips", ["-s", "format", "bmp", file, "--out", bmp], { stdio: "ignore" });
  const b = fs.readFileSync(bmp); const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const h = Math.abs(hRaw), by = bpp / 8, stride = Math.ceil((w * by) / 4) * 4;
  if (w !== N2 || h !== N2) throw new Error(`${file}: ${w}x${h}`);
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) { const row = hRaw > 0 ? h - 1 - y : y; for (let x = 0; x < w; x++) { const p = off + row * stride + x * by, o = (y * w + x) * 3; out[o] = b[p + 2]; out[o + 1] = b[p + 1]; out[o + 2] = b[p]; } }
  return out;
}
function crc32(buf) { let c, crc = 0xffffffff; for (let n = 0; n < buf.length; n++) { c = (crc ^ buf[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function writePng(file, rgba) {
  const raw = Buffer.alloc(N2 * (N2 * 4 + 1));
  for (let y = 0; y < N2; y++) { raw[y * (N2 * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * N2 * 4, N2 * 4).copy(raw, y * (N2 * 4 + 1) + 1); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N2, 0); ihdr.writeUInt32BE(N2, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]));
}
fs.mkdirSync(OUT_TEX, { recursive: true });
const LAYERS = [];
const texBytes = {}, meanLin = [];
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
for (const mat of ["hull", "rigging", "sails"]) {
  const t = (k) => path.join(SRC, "textures", `dutch_ship_large_01_${mat}_${k}_2k.jpg`);
  const diff = readBmp(t("diff")), nor = readBmp(t("nor_gl")), arm = readBmp(t("arm"));
  const A = new Uint8Array(N2 * N2 * 4), S = new Uint8Array(N2 * N2 * 4);
  for (let i = 0; i < N2 * N2; i++) {
    A[4 * i] = diff[3 * i]; A[4 * i + 1] = diff[3 * i + 1]; A[4 * i + 2] = diff[3 * i + 2]; A[4 * i + 3] = arm[3 * i];
    S[4 * i] = nor[3 * i]; S[4 * i + 1] = nor[3 * i + 1]; S[4 * i + 2] = arm[3 * i + 1]; S[4 * i + 3] = arm[3 * i + 2];
  }
  const mean = [0, 0, 0]; for (let i = 0; i < N2 * N2; i += 7) for (let k = 0; k < 3; k++) mean[k] += toLin(diff[3 * i + k] / 255);
  meanLin.push(mean.map((v) => +(v / Math.ceil(N2 * N2 / 7)).toFixed(4)));
  for (const [kind, data] of [["a", A], ["s", S]]) {
    const png = path.join(TMP, `${mat}-${kind}.png`), out = path.join(OUT_TEX, `${mat}-${kind}.webp`);
    writePng(png, data);
    execFileSync("cwebp", ["-quiet", "-q", kind === "a" ? "88" : "90", "-m", "6", "-sharp_yuv", "-exact", "-alpha_q", "90", png, "-o", out]);
    LAYERS.push(`galleon/${mat}-${kind}.webp`); texBytes[`${mat}-${kind}`] = fs.statSync(out).size;
  }
}
fs.rmSync(TMP, { recursive: true, force: true });

// ---- the GLB ----
const parts = [];
const views = [], accessors = [];
let binParts = [], binLen = 0;
const addView = (arr, T, target) => {
  const buf = Buffer.from(new T(arr).buffer); const pad = (4 - (binLen % 4)) % 4;
  if (pad) { binParts.push(Buffer.alloc(pad)); binLen += pad; }
  views.push({ buffer: 0, byteOffset: binLen, byteLength: buf.length, target }); binParts.push(buf); binLen += buf.length; return views.length - 1;
};
const addAcc = (arr, type, T, comp, target, minmax) => {
  const bv = addView(arr, T, target), w = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
  const a = { bufferView: bv, componentType: comp, count: arr.length / w, type };
  if (minmax) { a.min = [0, 1, 2].map((k) => Math.min(...arr.filter((_, i) => i % 3 === k))); a.max = [0, 1, 2].map((k) => Math.max(...arr.filter((_, i) => i % 3 === k))); }
  accessors.push(a); return accessors.length - 1;
};
const materials = [
  { name: "galleon_hull", doubleSided: true, extras: { layer: 0, class: 0 } },
  { name: "galleon_rigging", doubleSided: true, extras: { layer: 1, class: 0 } },
  { name: "galleon_furled", doubleSided: true, extras: { layer: 2, class: 1 } },
  { name: "galleon_sail", doubleSided: true, extras: { layer: 2, class: 1 } },
  { name: "galleon_flag", doubleSided: true, extras: { layer: -1, class: 1, color: [0.45, 0.025, 0.02] } },
  { name: "galleon_iron", doubleSided: true, extras: { layer: -1, class: 2, color: [0.03, 0.028, 0.026] } },
];
// each textured material's mean linear albedo (the vertex colour until the textures arrive)
for (const m of materials) if (m.extras.layer >= 0) m.extras.color = meanLin[m.extras.layer];
const meshesOut = [], nodes = [];
const addMesh = (m, mat, extras) => {
  const attributes = { POSITION: addAcc(m.P, "VEC3", Float32Array, 5126, 34962, true), NORMAL: addAcc(m.N, "VEC3", Float32Array, 5126, 34962), TEXCOORD_0: addAcc(m.UV, "VEC2", Float32Array, 5126, 34962), _AO: addAcc(m.AO, "SCALAR", Float32Array, 5126, 34962) };
  if (m.UV1) attributes.TEXCOORD_1 = addAcc(m.UV1, "VEC2", Float32Array, 5126, 34962);
  const big = m.P.length / 3 > 65535;
  const indices = addAcc(m.I, "SCALAR", big ? Uint32Array : Uint16Array, big ? 5125 : 5123, 34963);
  meshesOut.push({ name: m.name, primitives: [{ attributes, indices, material: mat, extras }] });
  nodes.push({ name: m.name, mesh: meshesOut.length - 1 });
};
addMesh(hull, 0); addMesh(rigging, 1); addMesh(furled, 2);
for (const s of sails) addMesh(s, 3, s.extras);
addMesh(flag, 4, flag.extras);
addMesh(anc, 5, anc.extras);
const json = {
  asset: { version: "2.0", generator: "ocean-simulator tools/build-galleon.mjs", copyright: "CC0 1.0: Poly Haven Dutch Ship Large 01 (James Ray Cock, Rico Cilliers, Nicolò Zubbini), squeezed and rigged with set sails for the simulator" },
  extras: { layers: LAYERS, frame: "body: bow +x, waterline midpoint origin, keel -2.3 m", zScale: ZS, sink: SINK, yards: yards.concat([sprit]) },
  scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: meshesOut, materials, accessors, bufferViews: views, buffers: [{ byteLength: binLen }],
};
let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
let bn = Buffer.concat(binParts); bn = Buffer.concat([bn, Buffer.alloc((4 - (bn.length % 4)) % 4)]);
const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bn.length, 8);
const ch = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
fs.writeFileSync(OUT_GLB, Buffer.concat([head, ch(0x4e4f534a, js), ch(0x004e4942, bn)]));
const tris = (m) => m.I.length / 3;
console.log(JSON.stringify({ glb: fs.statSync(OUT_GLB).size, tex: texBytes, tris: { hull: tris(hull), rigging: tris(rigging), furled: tris(furled), sails: sails.reduce((s, m) => s + tris(m), 0), flag: tris(flag), anchor: tris(anc) }, meanLin, anchor: anc.extras, yards: yards.map((y) => ({ ...y, x: +y.x.toFixed(2), y: +y.y.toFixed(2), half: +y.half.toFixed(2) })), sails: sails.map((s) => [s.name, +s.extras.height.toFixed(2), s.extras.clear]) }, null, 1));
