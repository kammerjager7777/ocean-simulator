// #146 Builds assets/sloop.glb and assets/sloop/*.webp from the Grab3D "Pirate Sloop" (CC0; assets/CREDITS.md).
// node tools/build-sloop.mjs [path to pirate-sloop-light.glb]
//
// The source is glTF Y-up, real size (hull 12.0 m, 15.8 m over the bowsprit, mast 12.6 m over the keel), bow +z, beam
// along x, keel at y = 0. The painted waterline (the red bottom's top, the cream boot stripe's foot) is at y 1.00
// (measured from the base colour on the hull's sides midships).
// Body frame written here: bow +x, y up, starboard +z, ORIGIN AT THE PAINTED WATERLINE'S MIDPOINT (y 0 = the boot
// stripe's foot, x 0 = the middle of the hull's length at that height). boatView.js scales it (?sloopscale) and sets
// it on the physics' still waterline (SLOOP_WL): the build is scale 1, the model's own 12 m.
//  - body x = model z - ZC, y = model y - 1.00, z = -model x (a rotation: the model's starboard is -x).
// Pieces (connected parts of the one body mesh, positions merged):
//  - the gaff mainsail and the jib (the two big cream sheets): cloth class 1, cloth kind 4 (the shader's fore-and-aft
//    rig: modelled swung out to port; mirrored to starboard when the apparent wind blows that way; a belly pinned on
//    all four edges, u luff 0 .. leech 1 and v = 1 - |2t - 1| from the foot (t 0) to the head (t 1), and kind 1's flutter).
//  - the boom, the gaff and the lines that swing with them (above the deck, on the port side of the centreline only):
//    kind 4 with u = v = 0 (mirrored, no belly).
//  - the rest: wood/paint (class 0); the texture's metalness map makes the guns and fittings metal in the shader.
//  - the stern lantern: its flame (two materials) and its glass: an emissive class (4), their glow strength in the
//    AO slot (the shader lights it at night).
//  - a red pennant at the masthead (kind 2), as the old sloop's and the galleon's.
// AO: baked per vertex against the hull and rig (the galleon's bake, 0.2 m cells), and the texture's own occlusion
// (the metallic-roughness map's red) in the albedo layer's alpha.
// WebP at q 80 (albedo) and 55 with its alpha at 40 (surface: flat normals, roughness, a near-binary metalness): the
// whole addition (glb + both layers) stays under 1.5 MB.
// Texture layers (the galleon's two sampler2DArrays, one layer here, 1024^2): albedo (sRGB base colour + AO) and
// surface (RG the flat normal 0.5, 0.5: the light model has no normal map; B roughness; A metalness), WebP.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

const SRC = process.argv[2] || "/tmp/fb1205b-build/sloop-in/pirate-sloop-light.glb";
const ROOT = new URL("../", import.meta.url).pathname;
const OUT_GLB = path.join(ROOT, "assets/sloop.glb"), OUT_TEX = path.join(ROOT, "assets/sloop");
const WL = 1.0; // the painted waterline, model y

// ---- read the source glb ----
const buf = fs.readFileSync(SRC);
const jl = buf.readUInt32LE(12), gltf = JSON.parse(buf.subarray(20, 20 + jl).toString("utf8")), BIN = 20 + jl + 8;
const acc = (i) => {
  const a = gltf.accessors[i], v = gltf.bufferViews[a.bufferView], w = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[a.type];
  const T = { 5126: Float32Array, 5125: Uint32Array, 5123: Uint16Array }[a.componentType];
  const o = BIN + (v.byteOffset || 0) + (a.byteOffset || 0);
  return Array.from(new T(buf.buffer.slice(buf.byteOffset + o, buf.byteOffset + o + a.count * w * T.BYTES_PER_ELEMENT)));
};
const nodeOf = (mi) => gltf.nodes.find((n) => n.mesh === mi);
function loadPrim(mi, pi) {
  const pr = gltf.meshes[mi].primitives[pi], t = nodeOf(mi).translation || [0, 0, 0];
  const P0 = acc(pr.attributes.POSITION), N0 = acc(pr.attributes.NORMAL), UV = acc(pr.attributes.TEXCOORD_0), I = acc(pr.indices);
  const M = []; for (let i = 0; i < P0.length; i += 3) M.push(P0[i] + t[0], P0[i + 1] + t[1], P0[i + 2] + t[2]); // model coords
  return { M, N0, UV, I, mat: gltf.materials[pr.material] };
}
const body = loadPrim(0, 0), flameA = loadPrim(1, 0), flameB = loadPrim(1, 1), glass = loadPrim(2, 0);

let ZC = 0;
const xf = (m) => [m[2] - ZC, m[1] - WL, -m[0]];
const xn = (n) => [n[2], n[1], -n[0]];
function toBody(p) {
  const n = p.M.length / 3, P = new Array(n * 3), N = new Array(n * 3);
  for (let i = 0; i < n; i++) {
    const q = xf([p.M[3 * i], p.M[3 * i + 1], p.M[3 * i + 2]]), m = xn([p.N0[3 * i], p.N0[3 * i + 1], p.N0[3 * i + 2]]);
    for (let k = 0; k < 3; k++) { P[3 * i + k] = q[k]; N[3 * i + k] = m[k]; }
  }
  return { P, N };
}

// ---- the body's connected pieces (shared indices and coincident positions) ----
const nB = body.M.length / 3, par = Int32Array.from({ length: nB }, (_, i) => i);
const f = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
for (let t = 0; t < body.I.length; t += 3) { const a = f(body.I[t]); par[f(body.I[t + 1])] = a; par[f(body.I[t + 2])] = a; }
{ const K = new Map(); for (let i = 0; i < nB; i++) { const k = [0, 1, 2].map((c) => Math.round(body.M[3 * i + c] * 1e4)).join(","); const j = K.get(k); if (j === undefined) K.set(k, i); else par[f(i)] = f(j); } }
const PC = new Map();
for (let i = 0; i < nB; i++) { const r = f(i); let c = PC.get(r); if (!c) PC.set(r, c = { mn: [1e9, 1e9, 1e9], mx: [-1e9, -1e9, -1e9], v: [], sx: 0, tris: 0 }); c.v.push(i); c.sx += body.M[3 * i]; for (let k = 0; k < 3; k++) { c.mn[k] = Math.min(c.mn[k], body.M[3 * i + k]); c.mx[k] = Math.max(c.mx[k], body.M[3 * i + k]); } }
for (let t = 0; t < body.I.length; t += 3) PC.get(f(body.I[t])).tris++;
const pcs = [...PC.values()];
// the hull's length at the painted waterline: the hull shell's triangles crossing model y = WL (not the rudder or the stem)
let z0 = 1e9, z1 = -1e9;
const shell = new Set(pcs.reduce((a, c) => (c.tris > a.tris ? c : a)).v);
for (let t = 0; t < body.I.length; t += 3) {
  const v = [0, 1, 2].map((k) => body.I[t + k] * 3), y = v.map((o) => body.M[o + 1]);
  if (Math.min(...y) > WL || Math.max(...y) < WL || !shell.has(body.I[t])) continue;
  for (let e = 0; e < 3; e++) { const a = v[e], b = v[(e + 1) % 3], ya = body.M[a + 1], yb = body.M[b + 1]; if ((ya - WL) * (yb - WL) > 0 || ya === yb) continue; const s = (WL - ya) / (yb - ya), z = body.M[a + 2] + s * (body.M[b + 2] - body.M[a + 2]); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
}
ZC = (z0 + z1) / 2;
// the two sails: the cream sheets over the deck, the biggest pieces whose model x stays within 0 .. 0.65 (port side)
const rigSide = (c) => c.mn[1] > 3.0 && c.mn[0] > -0.05 && c.mx[0] < 0.65 && c.sx / c.v.length > 0.03;
const swung = pcs.filter(rigSide).sort((a, b) => b.tris - a.tris);
const main = swung.find((c) => c.mx[2] < 0 && c.mx[1] - c.mn[1] > 6), jib = swung.find((c) => c.mn[2] > 0 && c.mx[1] - c.mn[1] > 6);
if (!main || !jib) throw new Error("sails not found");

// ---- cloth u, t per sail vertex: the inverse of the bilinear patch on the corners (model z, y) ----
function corners(c, jibSail) {
  const V = c.v.map((i) => [body.M[3 * i + 2], body.M[3 * i + 1]]), zmx = Math.max(...V.map((p) => p[0])), zmn = Math.min(...V.map((p) => p[0])), ymn = Math.min(...V.map((p) => p[1]));
  const arg = (sel, key) => V.filter(sel).reduce((a, b) => (key(b) < key(a) ? b : a));
  if (jibSail) { // a triangle: tack (fore), clew (aft foot), head (top): the head is both top corners
    const tack = arg(() => true, (p) => -p[0]), head = arg(() => true, (p) => -p[1]), clew = arg((p) => p[1] < ymn + 0.8, (p) => p[0]);
    return [tack, clew, head, head];
  }
  const fore = (p) => p[0] > zmx - 0.3;
  return [arg(fore, (p) => p[1]), arg(() => true, (p) => p[0] - 0.001 * p[1]), arg(() => true, (p) => -p[1]), arg(fore, (p) => -p[1])]; // tack, clew, peak, throat
}
function invBilinear(q, [A, B, C, D]) {
  let u = 0.5, t = 0.5;
  for (let it = 0; it < 30; it++) {
    const P = [0, 1].map((k) => (1 - u) * (1 - t) * A[k] + u * (1 - t) * B[k] + u * t * C[k] + (1 - u) * t * D[k]);
    const Pu = [0, 1].map((k) => (1 - t) * (B[k] - A[k]) + t * (C[k] - D[k])), Pt = [0, 1].map((k) => (1 - u) * (D[k] - A[k]) + u * (C[k] - B[k]));
    const r = [P[0] - q[0], P[1] - q[1]], det = Pu[0] * Pt[1] - Pu[1] * Pt[0];
    if (Math.abs(det) < 1e-9) break;
    u -= (r[0] * Pt[1] - r[1] * Pt[0]) / det; t -= (Pu[0] * r[1] - Pu[1] * r[0]) / det;
    u = Math.min(1, Math.max(0, u)); t = Math.min(1, Math.max(0, t));
  }
  return [u, t];
}
const cloth = new Map(); // body vertex -> [u, v, height, seed]
const sailInfo = [];
for (const [c, isJib, seed] of [[main, false, 1.1], [jib, true, 2.3]]) {
  const K = corners(c, isJib), h = Math.max(K[2][1], K[3][1]) - Math.min(K[0][1], K[1][1]);
  for (const i of c.v) { const [u, t] = invBilinear([body.M[3 * i + 2], body.M[3 * i + 1]], K); cloth.set(i, [u, 1 - Math.abs(2 * t - 1), h, seed]); }
  sailInfo.push({ name: isJib ? "jib" : "main", tris: c.tris, height: +h.toFixed(2), corners: K.map((p) => p.map((x) => +x.toFixed(2))) });
}
const sailSet = new Set([...main.v, ...jib.v]);
const swingSet = new Set(); for (const c of swung) if (c !== main && c !== jib) for (const i of c.v) swingSet.add(i);

// ---- split the body's triangles: wood (class 0), sails (class 1, kind 4), the swung spars and lines (class 0, kind 4) ----
const B = toBody(body);
function subMesh(sel) {
  const map = new Map(), P = [], N = [], UV = [], UV1 = [], I = [], H = [], SD = [];
  for (let t = 0; t < body.I.length; t += 3) {
    if (!sel(body.I[t])) continue;
    for (let k = 0; k < 3; k++) {
      const i = body.I[t + k]; let j = map.get(i);
      if (j === undefined) {
        j = P.length / 3; map.set(i, j);
        P.push(B.P[3 * i], B.P[3 * i + 1], B.P[3 * i + 2]); N.push(B.N[3 * i], B.N[3 * i + 1], B.N[3 * i + 2]); UV.push(body.UV[2 * i], body.UV[2 * i + 1]);
        const cl = cloth.get(i); UV1.push(cl ? cl[0] : 0, cl ? cl[1] : 0); // dropped below where no vertex is cloth
      }
      I.push(j);
    }
  }
  return { P, N, UV, UV1: UV1.some((x) => x !== 0) || sel === swingSel ? UV1 : null, I };
}
const swingSel = (i) => swingSet.has(i);
const hull = { name: "sloop_body", ...subMesh((i) => !sailSet.has(i) && !swingSet.has(i)) };
const sails = { name: "sloop_sails", ...subMesh((i) => sailSet.has(i)) };
const spars = { name: "sloop_swing", ...subMesh(swingSel) };
const lamp = [flameA, flameB, glass].map((p, k) => { const b = toBody(p); return { name: ["lamp_glow", "lamp_core", "lamp_glass"][k], P: b.P, N: b.N, UV: new Array((b.P.length / 3) * 2).fill(0), I: p.I.slice(), mat: p.mat }; });

// ---- the pennant at the masthead (the truck: model y 12.6 at the mast's z) ----
const mastZ = -0.59, TRUCK = xf([0, 12.45, mastZ]); // the mast's centre (its hoops: model z -0.59)
function pennant() {
  const L = 2.2, H = 0.42, NU = 14, P = [], N = [], UV = [], UV1 = [], I = [];
  for (let i = 0; i <= NU; i++) for (let j = 0; j <= 1; j++) { const u = i / NU, v = j, hh = H * (1 - 0.85 * u); P.push(TRUCK[0], TRUCK[1] + (0.5 - v) * hh, TRUCK[2] + u * L + 0.03); N.push(1, 0, 0); UV.push(u, v); UV1.push(u, v); }
  for (let i = 0; i < NU; i++) { const a = i * 2, b = a + 1, c = a + 2, d = a + 3; I.push(a, c, b, b, c, d); }
  return { name: "pennant", P, N, UV, UV1, I, extras: { kind: 2, hoist: TRUCK, length: L, depth: H, seed: 1.3 } };
}
const flag = pennant();

// ---- AO, baked per vertex against the hull and rig (tools/build-galleon.mjs's bake) ----
function bakeAO(targets, occluders, cell) {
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
bakeAO([hull, spars], [hull, spars, sails], 0.2);
sails.AO = new Array(sails.P.length / 3).fill(1); flag.AO = new Array(flag.P.length / 3).fill(1);
const GLOW = { lamp_glow: 1.8, lamp_core: 1.82, lamp_glass: 0.45 }; // the emissive strength (KHR_materials_emissive_strength; the glass a dim glow)
for (const l of lamp) l.AO = new Array(l.P.length / 3).fill(GLOW[l.name]);

// ---- textures: 1024^2 base colour + metallic-roughness (R the occlusion, G roughness, B metalness) ----
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sloop-"));
const N2 = 1024;
function readImage(k) {
  const v = gltf.bufferViews[gltf.images[k].bufferView], o = BIN + (v.byteOffset || 0);
  const jpg = path.join(TMP, `img${k}.jpg`), bmp = jpg + ".bmp"; fs.writeFileSync(jpg, buf.subarray(o, o + v.byteLength));
  execFileSync("sips", ["-s", "format", "bmp", jpg, "--out", bmp], { stdio: "ignore" });
  const b = fs.readFileSync(bmp); const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const h = Math.abs(hRaw), by = bpp / 8, stride = Math.ceil((w * by) / 4) * 4;
  if (w !== N2 || h !== N2) throw new Error(`image ${k}: ${w}x${h}`);
  const out = new Uint8Array(w * h * 3);
  for (let y = 0; y < h; y++) { const row = hRaw > 0 ? h - 1 - y : y; for (let x = 0; x < w; x++) { const p = off + row * stride + x * by, q = (y * w + x) * 3; out[q] = b[p + 2]; out[q + 1] = b[p + 1]; out[q + 2] = b[p]; } }
  return out;
}
function crc32(b) { let c, crc = 0xffffffff; for (let n = 0; n < b.length; n++) { c = (crc ^ b[n]) & 0xff; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; crc = (crc >>> 8) ^ c; } return (crc ^ 0xffffffff) >>> 0; }
function writePng(file, rgba) {
  const raw = Buffer.alloc(N2 * (N2 * 4 + 1));
  for (let y = 0; y < N2; y++) { raw[y * (N2 * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * N2 * 4, N2 * 4).copy(raw, y * (N2 * 4 + 1) + 1); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N2, 0); ihdr.writeUInt32BE(N2, 4); ihdr[8] = 8; ihdr[9] = 6;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]));
}
const bc = body.mat.pbrMetallicRoughness.baseColorTexture.index, mr = body.mat.pbrMetallicRoughness.metallicRoughnessTexture.index;
const diff = readImage(gltf.textures[bc].source), orm = readImage(gltf.textures[mr].source);
const A = new Uint8Array(N2 * N2 * 4), S = new Uint8Array(N2 * N2 * 4);
for (let i = 0; i < N2 * N2; i++) {
  A[4 * i] = diff[3 * i]; A[4 * i + 1] = diff[3 * i + 1]; A[4 * i + 2] = diff[3 * i + 2]; A[4 * i + 3] = orm[3 * i];
  S[4 * i] = 128; S[4 * i + 1] = 128; S[4 * i + 2] = orm[3 * i + 1]; S[4 * i + 3] = orm[3 * i + 2];
}
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));
const meanLin = [0, 0, 0]; for (let i = 0; i < N2 * N2; i += 7) for (let k = 0; k < 3; k++) meanLin[k] += toLin(diff[3 * i + k] / 255);
for (let k = 0; k < 3; k++) meanLin[k] = +(meanLin[k] / Math.ceil(N2 * N2 / 7)).toFixed(4);
fs.mkdirSync(OUT_TEX, { recursive: true });
const LAYERS = [], texBytes = {};
for (const [kind, data] of [["a", A], ["s", S]]) {
  const png = path.join(TMP, `body-${kind}.png`), out = path.join(OUT_TEX, `body-${kind}.webp`);
  writePng(png, data);
  execFileSync("cwebp", ["-quiet", "-q", kind === "a" ? "80" : "55", "-m", "6", "-sharp_yuv", "-exact", "-alpha_q", kind === "a" ? "90" : "40", png, "-o", out]);
  LAYERS.push(`sloop/body-${kind}.webp`); texBytes[`body-${kind}`] = fs.statSync(out).size;
}
fs.rmSync(TMP, { recursive: true, force: true });

// ---- the GLB ----
const views = [], accessors = [], binParts = []; let binLen = 0;
const addView = (arr, T, target) => {
  const b = Buffer.from(new T(arr).buffer); const pad = (4 - (binLen % 4)) % 4;
  if (pad) { binParts.push(Buffer.alloc(pad)); binLen += pad; }
  views.push({ buffer: 0, byteOffset: binLen, byteLength: b.length, target }); binParts.push(b); binLen += b.length; return views.length - 1;
};
const addAcc = (arr, type, T, comp, target, minmax) => {
  const bv = addView(arr, T, target), w = { SCALAR: 1, VEC2: 2, VEC3: 3 }[type];
  const a = { bufferView: bv, componentType: comp, count: arr.length / w, type };
  if (minmax) { a.min = [0, 1, 2].map((k) => { let m = 1e9; for (let i = k; i < arr.length; i += 3) m = Math.min(m, arr[i]); return m; }); a.max = [0, 1, 2].map((k) => { let m = -1e9; for (let i = k; i < arr.length; i += 3) m = Math.max(m, arr[i]); return m; }); }
  accessors.push(a); return accessors.length - 1;
};
const lampCol = (p) => p.mat.pbrMetallicRoughness.baseColorFactor.slice(0, 3).map((x, k) => (p.mat.emissiveFactor ? p.mat.emissiveFactor[k] : x));
const materials = [
  { name: "sloop_body", doubleSided: true, extras: { layer: 0, class: 0, color: meanLin } },
  { name: "sloop_sail", doubleSided: true, extras: { layer: 0, class: 1, color: meanLin } },
  { name: "sloop_flag", doubleSided: true, extras: { layer: -1, class: 1, color: [0.45, 0.025, 0.02] } },
  ...lamp.map((l) => ({ name: "sloop_" + l.name, doubleSided: true, extras: { layer: -1, class: 4, color: l.name === "lamp_glass" ? [1.0, 0.62, 0.25] : lampCol(l) } })),
];
const meshesOut = [], nodes = [];
const addMesh = (m, mat, extras) => {
  const attributes = { POSITION: addAcc(m.P, "VEC3", Float32Array, 5126, 34962, true), NORMAL: addAcc(m.N, "VEC3", Float32Array, 5126, 34962), TEXCOORD_0: addAcc(m.UV, "VEC2", Float32Array, 5126, 34962), _AO: addAcc(m.AO, "SCALAR", Float32Array, 5126, 34962) };
  if (m.UV1) attributes.TEXCOORD_1 = addAcc(m.UV1, "VEC2", Float32Array, 5126, 34962);
  const big = m.P.length / 3 > 65535;
  const indices = addAcc(m.I, "SCALAR", big ? Uint32Array : Uint16Array, big ? 5125 : 5123, 34963);
  meshesOut.push({ name: m.name, primitives: [{ attributes, indices, material: mat, extras }] });
  nodes.push({ name: m.name, mesh: meshesOut.length - 1 });
};
const SWING = { kind: 4, axis: [0, 0, 1], seed: 0 };
addMesh(hull, 0);
addMesh(sails, 1, { ...SWING, height: sailInfo[0].height, seed: 1.1 });
addMesh(spars, 0, { ...SWING, height: sailInfo[0].height });
addMesh(flag, 2, flag.extras);
lamp.forEach((l, k) => addMesh(l, 3 + k));
// the body frame's key heights and lengths (scale 1, y 0 = the painted waterline), for boatView's seating and the cameras
const deckAt = (xb) => { let best = -1e9; for (let t = 0; t < hull.I.length; t += 3) { const v = [0, 1, 2].map((k) => hull.I[t + k] * 3); const xs = v.map((o) => hull.P[o]), zs = v.map((o) => hull.P[o + 2]); if (Math.min(...xs) > xb + 0.15 || Math.max(...xs) < xb - 0.15 || Math.min(...zs) > 0.4 || Math.max(...zs) < -0.4) continue; const y = Math.max(...v.map((o) => hull.P[o + 1])); if (y < 1.6) best = Math.max(best, y); } return +best.toFixed(3); };
let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
for (const m of [hull, sails, spars]) for (let i = 0; i < m.P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], m.P[i + k]); hi[k] = Math.max(hi[k], m.P[i + k]); }
let hz = 0; for (let t = 0; t < hull.I.length; t += 3) for (let k = 0; k < 3; k++) { const o = hull.I[t + k] * 3; if (Math.abs(hull.P[o + 1]) < 0.06) hz = Math.max(hz, Math.abs(hull.P[o + 2])); }
const dims = { wlLength: +(z1 - z0).toFixed(3), wlHalfBeam: +hz.toFixed(3), keel: +lo[1].toFixed(3), truck: +hi[1].toFixed(3), bow: +hi[0].toFixed(3), stern: +lo[0].toFixed(3), halfBeam: +Math.max(-lo[2], hi[2]).toFixed(3), deckMid: deckAt(0), deckAft: deckAt(-4.2) };
const json = {
  asset: { version: "2.0", generator: "ocean-simulator tools/build-sloop.mjs", copyright: "CC0 1.0: Pirate Sloop by Grab3D (grab3d.com), set in the simulator's body frame" },
  extras: { layers: LAYERS, texSize: N2, frame: "body: bow +x, starboard +z, origin at the painted waterline's midpoint (scale 1)", wlModelY: WL, zCentre: +ZC.toFixed(4), dims, sails: sailInfo },
  scene: 0, scenes: [{ nodes: nodes.map((_, i) => i) }], nodes, meshes: meshesOut, materials, accessors, bufferViews: views, buffers: [{ byteLength: binLen }],
};
let js = Buffer.from(JSON.stringify(json)); js = Buffer.concat([js, Buffer.alloc((4 - (js.length % 4)) % 4, 0x20)]);
let bn = Buffer.concat(binParts); bn = Buffer.concat([bn, Buffer.alloc((4 - (bn.length % 4)) % 4)]);
const head = Buffer.alloc(12); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + js.length + 8 + bn.length, 8);
const ch = (type, data) => { const h = Buffer.alloc(8); h.writeUInt32LE(data.length, 0); h.writeUInt32LE(type, 4); return Buffer.concat([h, data]); };
fs.writeFileSync(OUT_GLB, Buffer.concat([head, ch(0x4e4f534a, js), ch(0x004e4942, bn)]));
const tris = (m) => m.I.length / 3;
console.log(JSON.stringify({ glb: fs.statSync(OUT_GLB).size, tex: texBytes, tris: { hull: tris(hull), sails: tris(sails), swing: tris(spars), flag: tris(flag), lamp: lamp.reduce((s, m) => s + tris(m), 0) }, meanLin, zCentre: ZC, dims, sails: sailInfo, swungPieces: swung.length }, null, 1));
