// #117 (0.12) Procedural coral meshes: one near (detailed) and one far (simplified) mesh per species, unit space as the
// v011 shapes (x, z about -1..1 scaled by the instance radius and aspect, y 0..~1.2 scaled by its height), with smooth
// vertex normals and a per-vertex exposure (0 deep in the colony / inside a tube, 1 a tip in the open water) that the
// shader uses for occlusion and the pale growing tips. Deterministic (seeded), built once at start.
//
// Species: brain (a lumpy dome, its meanders are shaded in the fragment shader), branch (staghorn: forking, tapered),
// table (acropora: stalk and a thin plate with a ragged rim), fan (gorgonian: a bent membrane, lattice in the shader,
// with raised main branches), tube (pillar / tube sponges, open tops), plate (foliose: whorled curved leaves), elkhorn
// (thick flattened palmate branches); and the non-coral rock (lumpy boulder), grass (curved blades), shell.

function rngOf(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const v = {
  add: (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a, s) => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a) => Math.hypot(a[0], a[1], a[2]),
  norm: (a) => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; },
};
// smooth 3D value noise (deterministic, for lumps)
function hash3(i, j, k, s) { let t = (Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1440662683) + Math.imul(s, 2246822519)) >>> 0; t = Math.imul(t ^ (t >>> 13), 1274126177); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; }
function noise3(x, y, z, s = 0) {
  const i = Math.floor(x), j = Math.floor(y), k = Math.floor(z);
  let u = x - i, w = y - j, q = z - k; u = u * u * (3 - 2 * u); w = w * w * (3 - 2 * w); q = q * q * (3 - 2 * q);
  const L = (a, b, t) => a + (b - a) * t;
  const c = (di, dj, dk) => hash3(i + di, j + dj, k + dk, s);
  return L(L(L(c(0, 0, 0), c(1, 0, 0), u), L(c(0, 1, 0), c(1, 1, 0), u), w), L(L(c(0, 0, 1), c(1, 0, 1), u), L(c(0, 1, 1), c(1, 1, 1), u), w), q);
}

function newMesh() { return { P: [], T: [], I: [], N: null, sheet: [] }; }
function vert(m, p, t, sheet = 0) { m.P.push(p[0], p[1], p[2]); m.T.push(t); m.sheet.push(sheet); return m.P.length / 3 - 1; }
function tri(m, a, b, c) { m.I.push(a, b, c); }
function quad(m, a, b, c, d) { m.I.push(a, b, c, a, c, d); }
function smoothNormals(m) {
  const n = new Float32Array(m.P.length);
  for (let i = 0; i < m.I.length; i += 3) {
    const a = m.I[i] * 3, b = m.I[i + 1] * 3, c = m.I[i + 2] * 3;
    const e1 = [m.P[b] - m.P[a], m.P[b + 1] - m.P[a + 1], m.P[b + 2] - m.P[a + 2]];
    const e2 = [m.P[c] - m.P[a], m.P[c + 1] - m.P[a + 1], m.P[c + 2] - m.P[a + 2]];
    const f = v.cross(e1, e2); // area weighted
    for (const k of [a, b, c]) { n[k] += f[0]; n[k + 1] += f[1]; n[k + 2] += f[2]; }
  }
  for (let k = 0; k < n.length; k += 3) { const l = Math.hypot(n[k], n[k + 1], n[k + 2]) || 1; n[k] /= l; n[k + 1] /= l; n[k + 2] /= l; }
  m.N = n;
  return m;
}
// a generalised cylinder along pts (radius rad[i], exposure t[i]), `sides` around, parallel-transported frame; the
// cross-section is an ellipse (flat: x scale along the frame's side axis), closed at the end with a rounded tip
function tube(m, pts, rad, ts, sides, { flat = 1, capEnd = true, capStart = false, side0 = null } = {}) {
  const n = pts.length;
  let tan = v.norm(v.sub(pts[1], pts[0]));
  let ref = Math.abs(tan[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  let s1 = side0 ? v.norm(side0) : v.norm(v.cross(tan, ref));
  if (side0) s1 = v.norm(v.sub(s1, v.mul(tan, v.dot(s1, tan))));
  const rings = [];
  for (let i = 0; i < n; i += 1) {
    const tNew = i === 0 ? tan : i === n - 1 ? v.norm(v.sub(pts[i], pts[i - 1])) : v.norm(v.sub(pts[i + 1], pts[i - 1]));
    // parallel transport the side axis
    s1 = v.norm(v.sub(s1, v.mul(tNew, v.dot(s1, tNew))));
    tan = tNew;
    const s2 = v.cross(tan, s1);
    const ring = [];
    for (let k = 0; k < sides; k += 1) {
      const a = (k / sides) * Math.PI * 2;
      const off = v.add(v.mul(s1, Math.cos(a) * rad[i] * flat), v.mul(s2, Math.sin(a) * rad[i]));
      ring.push(vert(m, v.add(pts[i], off), ts[i]));
    }
    rings.push(ring);
  }
  for (let i = 0; i < n - 1; i += 1) for (let k = 0; k < sides; k += 1) {
    const k1 = (k + 1) % sides;
    quad(m, rings[i][k], rings[i][k1], rings[i + 1][k1], rings[i + 1][k]);
  }
  if (capEnd) {
    const tipP = v.add(pts[n - 1], v.mul(tan, rad[n - 1] * 0.9));
    const tip = vert(m, tipP, ts[n - 1]);
    for (let k = 0; k < sides; k += 1) tri(m, rings[n - 1][k], rings[n - 1][(k + 1) % sides], tip);
  }
  if (capStart) {
    const t0 = v.norm(v.sub(pts[1], pts[0]));
    const bot = vert(m, v.sub(pts[0], v.mul(t0, rad[0] * 0.5)), ts[0]);
    for (let k = 0; k < sides; k += 1) tri(m, rings[0][(k + 1) % sides], rings[0][k], bot);
  }
  return rings;
}
// a curve from a to b bowing along `bend`, n points
function arc(a, b, bend, n) {
  const pts = [];
  for (let i = 0; i < n; i += 1) { const t = i / (n - 1), s = Math.sin(Math.PI * t); pts.push(v.add(v.add(a, v.mul(v.sub(b, a), t)), v.mul(bend, s))); }
  return pts;
}
// keep a point in the head's envelope (unit disc, height <= top)
function clampEnv(p, top = 1.2, r = 1.0) { const h = Math.hypot(p[0], p[2]); const k = h > r ? r / h : 1; return [p[0] * k, Math.min(top, Math.max(0, p[1])), p[2] * k]; }

// ---- species ----
function brain(seed, far) {
  const m = newMesh(), R = rngOf(seed), seg = far ? 14 : 56, rings = far ? 5 : 20;
  const lobe = [R() * 6.28, R() * 6.28, R() * 6.28];
  const ring0 = [];
  for (let k = 0; k <= rings; k += 1) {
    const t = k / rings; // 0 base .. 1 apex
    const el = t * Math.PI / 2;
    const ring = [];
    for (let i = 0; i < seg; i += 1) {
      const a = (i / seg) * Math.PI * 2;
      let r = Math.cos(el), y = Math.pow(Math.sin(el), 0.75) * 0.95;
      // a slight undercut at the foot (the colony overhangs its base), lumps of a few lobes
      if (k === 0) r *= 0.9;
      const lump = 1 + 0.07 * Math.sin(2 * a + lobe[0]) + 0.05 * Math.sin(3 * a + lobe[1]) * Math.sin(el * 2) + (far ? 0 : 0.035 * (noise3(Math.cos(a) * 2.2, y * 2.2, Math.sin(a) * 2.2, seed) - 0.5));
      const p = [Math.cos(a) * r * lump, y * (1 + 0.06 * Math.sin(a + lobe[2])), Math.sin(a) * r * lump];
      ring.push(k === rings ? -1 : vert(m, p, 0.55 + 0.45 * t));
    }
    ring0.push(ring);
  }
  const apex = vert(m, [0, 0.95 * 1.0, 0], 1);
  for (let k = 0; k < rings - 1; k += 1) for (let i = 0; i < seg; i += 1) { const i1 = (i + 1) % seg; quad(m, ring0[k][i], ring0[k + 1][i], ring0[k + 1][i1], ring0[k][i1]); }
  for (let i = 0; i < seg; i += 1) tri(m, ring0[rings - 1][i], apex, ring0[rings - 1][(i + 1) % seg]);
  return m;
}
// staghorn: trunks fork two ways every ~0.3 units; radius tapers to a blunt pale tip
function branch(seed, far) {
  const m = newMesh(), R = rngOf(seed), sides = far ? 3 : 7, seg = far ? 2 : 4;
  const grow = (p, dir, r, depth, len) => {
    const end = clampEnv(v.add(p, v.mul(dir, len)), 1.2, 1.02);
    const bend = v.mul(v.norm([R() - 0.5, 0.3, R() - 0.5]), len * 0.12);
    const pts = arc(p, end, bend, seg + 1);
    const tip = depth === 0 || end[1] >= 1.18;
    const r1 = tip ? r * 0.55 : r * 0.78;
    tube(m, pts, pts.map((_, i) => r + (r1 - r) * (i / seg)), pts.map((_, i) => Math.min(1, 0.25 + 0.75 * ((3 - depth) + i / seg) / 4)), sides, { capEnd: true });
    if (tip) return;
    const nb = 2 + (R() < 0.3 ? 1 : 0);
    for (let b = 0; b < nb; b += 1) {
      const sp = 0.45 + 0.35 * R(), az = (b / nb) * Math.PI * 2 + R() * 1.2;
      const ax = v.norm(v.cross(dir, [Math.cos(az), 0.2, Math.sin(az)]));
      // rotate dir about ax by sp, keep it rising
      const c = Math.cos(sp), s = Math.sin(sp);
      let d = v.add(v.add(v.mul(dir, c), v.mul(v.cross(ax, dir), s)), v.mul(ax, v.dot(ax, dir) * (1 - c)));
      d = v.norm([d[0], Math.max(0.25, d[1]), d[2]]);
      grow(end, d, r1, depth - 1, len * (0.72 + 0.2 * R()));
    }
  };
  const trunks = 3 + Math.floor(R() * 3);
  for (let t = 0; t < trunks; t += 1) {
    const az = (t / trunks) * Math.PI * 2 + R() * 0.8, out = 0.15 + 0.35 * R();
    grow([Math.cos(az) * 0.12, 0.0, Math.sin(az) * 0.12], v.norm([Math.cos(az) * out, 1, Math.sin(az) * out]), 0.075, 3, 0.34 + 0.1 * R());
  }
  return m;
}
// elkhorn: a short trunk, 3-5 broad flattened branches spreading up and out, each forking palmately once or twice
function elkhorn(seed, far) {
  const m = newMesh(), R = rngOf(seed), sides = far ? 4 : 10, seg = far ? 2 : 5;
  const grow = (p, dir, r, depth, len) => {
    const end = clampEnv(v.add(p, v.mul(dir, len)), 1.15, 1.05);
    const pts = arc(p, end, [0, len * 0.18, 0], seg + 1);
    const tip = depth === 0;
    const r1 = tip ? r * 0.75 : r * 0.85;
    // the flat side lies along the horizontal across the branch: side0 = up x dir
    const side = v.cross([0, 1, 0], dir);
    tube(m, pts, pts.map((_, i) => r + (r1 - r) * (i / seg)), pts.map((_, i) => Math.min(1, 0.35 + 0.65 * ((2 - depth) + i / seg) / 3)), sides, { flat: 2.6, capEnd: true, side0: v.len(side) > 1e-3 ? side : [1, 0, 0] });
    if (tip) return;
    const nb = 2 + (R() < 0.4 ? 1 : 0);
    for (let b = 0; b < nb; b += 1) {
      const yaw = (b - (nb - 1) / 2) * (0.5 + 0.2 * R());
      const c = Math.cos(yaw), s = Math.sin(yaw);
      const d = v.norm([dir[0] * c - dir[2] * s, dir[1] * (0.8 + 0.3 * R()), dir[0] * s + dir[2] * c]);
      grow(end, d, r1 * 0.8, depth - 1, len * (0.7 + 0.15 * R()));
    }
  };
  const nB = 3 + Math.floor(R() * 3);
  for (let t = 0; t < nB; t += 1) {
    const az = (t / nB) * Math.PI * 2 + R() * 0.6;
    grow([0, 0.0, 0], v.norm([Math.cos(az), 0.55 + 0.35 * R(), Math.sin(az)]), 0.09, 2, 0.42 + 0.08 * R());
  }
  return m;
}
// table acropora: a stalk, then a thin plate (top and underside) with a ragged, slightly upturned rim
function table(seed, far) {
  const m = newMesh(), R = rngOf(seed), seg = far ? 12 : 40, rings = far ? 2 : 9, sides = far ? 5 : 9;
  tube(m, [[0, 0, 0], [0.02, 0.18, 0.01], [0, 0.36, 0]], [0.16, 0.13, 0.15], [0.3, 0.4, 0.5], sides, { capEnd: false });
  const yTop = 0.4, th = 0.05, Rm = 1.5;
  const ph = [R() * 6.28, R() * 6.28];
  const rimR = (a) => Rm * (0.9 + 0.06 * Math.sin(3 * a + ph[0]) + 0.04 * Math.sin(7 * a + ph[1]) + (far ? 0 : 0.03 * (noise3(Math.cos(a) * 3, 0, Math.sin(a) * 3, seed) - 0.5)));
  const top = [], bot = [];
  const cT = vert(m, [0, yTop + 0.01, 0], 0.9), cB = vert(m, [0, yTop - th, 0], 0.35);
  for (let k = 1; k <= rings; k += 1) {
    const t = k / rings, rowT = [], rowB = [];
    for (let i = 0; i < seg; i += 1) {
      const a = (i / seg) * Math.PI * 2, r = rimR(a) * t;
      const lift = 0.09 * t * t;
      rowT.push(vert(m, [Math.cos(a) * r, yTop + lift, Math.sin(a) * r], 0.9 + 0.1 * t));
      rowB.push(vert(m, [Math.cos(a) * r, yTop + lift - th * (1 - 0.5 * t), Math.sin(a) * r], 0.35 + 0.35 * t));
    }
    top.push(rowT); bot.push(rowB);
  }
  for (let i = 0; i < seg; i += 1) { const i1 = (i + 1) % seg; tri(m, cT, top[0][i1], top[0][i]); tri(m, cB, bot[0][i], bot[0][i1]); }
  for (let k = 0; k < rings - 1; k += 1) for (let i = 0; i < seg; i += 1) {
    const i1 = (i + 1) % seg;
    quad(m, top[k][i], top[k][i1], top[k + 1][i1], top[k + 1][i]);
    quad(m, bot[k][i], bot[k + 1][i], bot[k + 1][i1], bot[k][i1]);
  }
  const L = rings - 1;
  for (let i = 0; i < seg; i += 1) { const i1 = (i + 1) % seg; quad(m, top[L][i], top[L][i1], bot[L][i1], bot[L][i]); }
  return m;
}
// gorgonian sea fan: a membrane in a bent plane (the lattice is cut in the shader, sheet 1), on a short stem, with raised
// main branches over both faces (near only)
function fan(seed, far) {
  const m = newMesh(), R = rngOf(seed), nu = far ? 8 : 22, nv = far ? 3 : 9;
  const bendA = 0.18 + 0.1 * R(), ph = R() * 6.28;
  const W = 0.95, H = 1.12;
  const at = (u, w) => { // u -1..1 across, w 0..1 up
    const a = u * (0.9 + 0.25 * w) * 1.1, r = w;
    const z = Math.sin(a) * r * W * 1.1, y = 0.12 + Math.cos(a) * r * (H - 0.12);
    return [bendA * Math.sin(z * 2.2 + ph) * (0.3 + w), Math.max(0.08, y), z];
  };
  const grid = [];
  for (let j = 0; j <= nv; j += 1) {
    const row = [], w = 0.12 + 0.88 * (j / nv);
    for (let i = 0; i <= nu; i += 1) { const u = -1 + 2 * (i / nu); const edge = 1 - Math.abs(u); const ww = w * (0.82 + 0.18 * Math.sqrt(edge) + (far ? 0 : 0.05 * (noise3(u * 3, w * 3, 0, seed) - 0.5))); row.push(vert(m, at(u, ww), 0.7 + 0.3 * (j / nv), 1)); }
    grid.push(row);
  }
  for (let j = 0; j < nv; j += 1) for (let i = 0; i < nu; i += 1) quad(m, grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
  // stem
  tube(m, [[0, 0, 0], [0, 0.07, 0], at(0, 0.14)], [0.045, 0.04, 0.035], [0.3, 0.45, 0.6], far ? 4 : 7, { capEnd: false });
  if (!far) {
    const nb = 5 + Math.floor(R() * 3);
    for (let b = 0; b < nb; b += 1) {
      const u0 = -0.85 + 1.7 * (b / (nb - 1)) + (R() - 0.5) * 0.1;
      const pts = []; for (let k = 0; k <= 6; k += 1) { const w = 0.14 + 0.8 * (k / 6); pts.push(at(u0 * Math.min(1, 0.3 + w), w * (0.96 - 0.06 * Math.abs(u0)))); }
      tube(m, pts, pts.map((_, i) => 0.026 * (1 - 0.6 * i / 6)), pts.map((_, i) => 0.7 + 0.3 * i / 6), 5, { capEnd: true });
    }
  }
  return m;
}
// tube / pillar sponges: 3-6 tubes of different heights, flared lips, open (inner wall dark)
function tubeSponge(seed, far) {
  const m = newMesh(), R = rngOf(seed), sides = far ? 6 : 14, seg = far ? 1 : 5;
  const nT = 3 + Math.floor(R() * 4);
  const placed = [];
  for (let t = 0; t < nT; t += 1) {
    // tubes do not grow into each other (a neighbour's dark inner wall would show through)
    let az = 0, d = 0, r = 0, x = 0, z = 0, ok = false;
    for (let tries = 0; tries < 30 && !ok; tries += 1) {
      az = R() * 6.28; d = t === 0 ? 0 : 0.25 + 0.5 * R(); r = 0.12 + 0.08 * R();
      x = Math.cos(az) * d; z = Math.sin(az) * d;
      ok = placed.every(([px, pz, pr]) => Math.hypot(px - x, pz - z) > 1.3 * (pr + r) + 0.03);
    }
    if (!ok) continue;
    placed.push([x, z, r]);
    const h = (t === 0 ? 1.1 : 0.45 + 0.6 * R()) * (1 - 0.25 * d);
    const lean = [(R() - 0.5) * 0.15 + x * 0.12, 0, (R() - 0.5) * 0.15 + z * 0.12];
    const pts = [], rad = [], ts = [];
    for (let k = 0; k <= seg; k += 1) { const s = k / seg; pts.push([x + lean[0] * s * h, s * h, z + lean[2] * s * h]); rad.push(r * (0.85 + 0.15 * Math.sin(s * 2.6) + 0.25 * Math.pow(s, 4))); ts.push(0.4 + 0.6 * s); }
    const outer = tube(m, pts, rad, ts, sides, { capEnd: false });
    // lip and the inner wall going down to a dark floor
    // the lip and the inner wall, from the outer top ring's own points (its frame), down to a dark floor
    const top = pts[seg], inn = [], o = outer[seg];
    const depthIn = far ? 0.05 : Math.min(0.5 * h, 0.35);
    // the inner wall stays inside the narrowest part of the outer one it runs down past (the lip flares)
    const sIn = Math.max(0, 1 - depthIn / h), minR = Math.min(...rad.filter((_, k) => k / seg >= sIn - 1 / seg));
    const rrIn = Math.min(0.8, 0.82 * minR / rad[seg]);
    for (const [dy, rr, tt] of [[-0.012, Math.min(0.86, rrIn + 0.06), 0.55], [-depthIn, rrIn, 0.05]]) {
      inn.push(o.map((vi) => vert(m, [top[0] + (m.P[3 * vi] - top[0]) * rr, top[1] + dy, top[2] + (m.P[3 * vi + 2] - top[2]) * rr], tt)));
    }
    for (let k = 0; k < sides; k += 1) { const k1 = (k + 1) % sides; quad(m, o[k], o[k1], inn[0][k1], inn[0][k]); quad(m, inn[0][k], inn[0][k1], inn[1][k1], inn[1][k]); }
    const c = vert(m, [top[0], top[1] - depthIn - 0.01, top[2]], 0.0);
    for (let k = 0; k < sides; k += 1) tri(m, inn[1][k], inn[1][(k + 1) % sides], c);
  }
  return m;
}
// foliose plate coral: whorled, overlapping, curved leaves (thin sheets, both faces lit: sheet 1)
function plate(seed, far) {
  const m = newMesh(), R = rngOf(seed), na = far ? 5 : 14, nr = far ? 2 : 6;
  const nL = 5 + Math.floor(R() * 4);
  for (let l = 0; l < nL; l += 1) {
    const az = (l / nL) * Math.PI * 2 + R() * 0.5, span = 0.9 + 0.5 * R();
    const y0 = 0.05 + 0.45 * (l % 3) / 2 + 0.1 * R(), tilt = 0.25 + 0.4 * R(), rOut = 0.6 + 0.4 * R(), cx = Math.cos(az) * 0.1, cz = Math.sin(az) * 0.1;
    const grid = [];
    for (let j = 0; j <= nr; j += 1) {
      const row = [], s = j / nr;
      for (let i = 0; i <= na; i += 1) {
        const a = az + (i / na - 0.5) * span;
        const wav = far ? 0 : 0.04 * Math.sin(a * 9 + l) * s;
        const r = 0.1 + s * rOut;
        row.push(vert(m, clampEnv([cx + Math.cos(a) * r, y0 + s * rOut * tilt + 0.15 * s * s + wav, cz + Math.sin(a) * r], 1.2, 1.1), 0.45 + 0.55 * s, 1));
      }
      grid.push(row);
    }
    for (let j = 0; j < nr; j += 1) for (let i = 0; i < na; i += 1) quad(m, grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]);
  }
  // a low core the leaves rise from
  tube(m, [[0, 0, 0], [0, 0.25, 0], [0, 0.42, 0]], [0.22, 0.2, 0.12], [0.3, 0.45, 0.55], far ? 5 : 9, { capEnd: true });
  return m;
}
// boulder: a lumpy, slightly flattened sphere; bottom at y 0.06 (as the v011 rock)
function rock(seed, far) {
  const m = newMesh(), seg = far ? 9 : 26, rings = far ? 5 : 14, rows = [];
  for (let k = 0; k <= rings; k += 1) {
    const t = k / rings, el = (t - 0.5) * Math.PI, row = [];
    for (let i = 0; i < seg; i += 1) {
      const a = (i / seg) * Math.PI * 2, d = [Math.cos(a) * Math.cos(el), Math.sin(el), Math.sin(a) * Math.cos(el)];
      const lump = 0.82 + 0.42 * (noise3(d[0] * 1.6, d[1] * 1.6, d[2] * 1.6, seed) - 0.5) + 0.16 * (noise3(d[0] * 3.2, d[1] * 3.2, d[2] * 3.2, seed + 3) - 0.5) + (far ? 0 : 0.08 * (noise3(d[0] * 7, d[1] * 7, d[2] * 7, seed + 7) - 0.5));
      const p = [d[0] * lump, Math.max(0.06, d[1] * 0.42 * lump + 0.48), d[2] * lump * 0.9];
      row.push(k === 0 || k === rings ? null : vert(m, p, 0.3 + 0.7 * t));
    }
    rows.push(row);
  }
  const bot = vert(m, [0, 0.06, 0], 0.2), topV = vert(m, [0, 0.48 + 0.42 * 0.85, 0], 1);
  for (let k = 1; k < rings - 1; k += 1) for (let i = 0; i < seg; i += 1) { const i1 = (i + 1) % seg; quad(m, rows[k][i], rows[k + 1][i], rows[k + 1][i1], rows[k][i1]); }
  for (let i = 0; i < seg; i += 1) { const i1 = (i + 1) % seg; tri(m, rows[1][i1], bot, rows[1][i]); tri(m, rows[rings - 1][i], topV, rows[rings - 1][i1]); }
  return m;
}
// seagrass: curved blades (sheets)
function grass(seed, far) {
  const m = newMesh(), R = rngOf(seed), nb = far ? 5 : 11, seg = far ? 1 : 5;
  for (let b = 0; b < nb; b += 1) {
    const az = R() * 6.28, d = 0.25 * Math.sqrt(R()), h = 0.6 + 0.4 * R(), lean = 0.2 + 0.4 * R(), w = 0.045 + 0.02 * R();
    const x0 = Math.cos(az) * d, z0 = Math.sin(az) * d, la = R() * 6.28, sx = -Math.sin(la), sz = Math.cos(la);
    let prev = null;
    for (let k = 0; k <= seg; k += 1) {
      const s = k / seg, ww = w * (1 - 0.7 * s * s);
      const c = [x0 + Math.cos(la) * lean * s * s, h * s * (1 - 0.15 * s), z0 + Math.sin(la) * lean * s * s];
      const a = vert(m, [c[0] - sx * ww, c[1], c[2] - sz * ww], 0.4 + 0.6 * s, 1), bb = vert(m, [c[0] + sx * ww, c[1], c[2] + sz * ww], 0.4 + 0.6 * s, 1);
      if (prev) quad(m, prev[0], prev[1], bb, a);
      prev = [a, bb];
    }
  }
  return m;
}
// shell: a low ribbed cone (the v011 outline), smoothed
function shell(seed, far) {
  const m = newMesh(), seg = far ? 8 : 20, ring = [];
  for (let i = 0; i < seg; i += 1) { const a = (i / seg) * Math.PI * 2; ring.push(vert(m, [Math.cos(a) * 0.7, Math.max(0, 0.08 + 0.12 * Math.sin(a * 2) - 0.12) + (far ? 0 : 0.015 * Math.cos(a * 9)), Math.sin(a) * 0.45], 0.6)); }
  const c = vert(m, [0, 0.22 - 0.04, 0], 1);
  for (let i = 0; i < seg; i += 1) tri(m, ring[i], c, ring[(i + 1) % seg]);
  return m;
}

export const SPECIES = { brain: 0, branch: 1, table: 2, fan: 3, tube: 4, plate: 5, elkhorn: 6, rock: 7, grass: 8, shell: 9 };
const GEN = { brain, branch, table, fan, tube: tubeSponge, plate, elkhorn, rock, grass, shell };
// variants per species (picked per head by a hash of its position, so the seeded layout is untouched)
export const VARIANTS = { brain: 2, branch: 3, table: 2, fan: 2, tube: 3, plate: 2, elkhorn: 3, rock: 3, grass: 2, shell: 1 };

// { "<name>#<variant>": { near: {P, N, T, I, sheet}, far: {...}, base, top } }
export function buildCoralMeshes() {
  const out = {};
  for (const [name, gen] of Object.entries(GEN)) {
    for (let k = 0; k < VARIANTS[name]; k += 1) {
      const seed = 0x51ed + 977 * SPECIES[name] + 131 * k;
      const near = smoothNormals(gen(seed, false)), farM = smoothNormals(gen(seed, true));
      let base = Infinity, top = -Infinity;
      for (const mm of [near, farM]) for (let i = 1; i < mm.P.length; i += 3) { base = Math.min(base, mm.P[i]); top = Math.max(top, mm.P[i]); }
      out[`${name}#${k}`] = { name, near, far: farM, base, top, species: SPECIES[name] };
    }
  }
  return out;
}
// interleaved vertex data for one mesh: pos (3), normal (3), exposure (1), sheet (1)
export function packMesh(mm) {
  const n = mm.P.length / 3, a = new Float32Array(n * 8);
  for (let i = 0; i < n; i += 1) { a.set([mm.P[3 * i], mm.P[3 * i + 1], mm.P[3 * i + 2], mm.N[3 * i], mm.N[3 * i + 1], mm.N[3 * i + 2], mm.T[i], mm.sheet[i]], 8 * i); }
  if (n > 65535) throw new Error("coral mesh over 65535 vertices");
  return { data: a, index: new Uint16Array(mm.I), tris: mm.I.length / 3, verts: n };
}
