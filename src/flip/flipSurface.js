// v0.14 #131 FLIP: marching cubes on φ, on the GPU. Shared vertices per grid edge (each cube owns the three edges
// leaving its low corner; an edge table maps edge → vertex index), normals from ∇φ, an index buffer, and the
// indexed-indirect draw arguments. Vertex = pos f32×3 + octahedral normal i16×2 (16 B).
// Cubes have their corners at the cell centres, with one ghost layer outside the box (φ mirrored to air) so the
// liquid is closed where it meets a wall: the side view shows the cut through the water.
import { flipModule } from "./flipGpu.js";
import { flipPrelude, DCAP } from "./flipKernels.js";

// Case table, built by tracing the surface's polygon loops on the cube faces (same result class as the
// classic table: watertight across cubes because every face is resolved from its own four corners only).
// Corner c = x | y<<1 | z<<2. Edge id = axis*4 + (b0 | b1<<1), b0, b1 = the low corner's other two coordinates.
export function mcTable() {
  const others = (a) => [0, 1, 2].filter((x) => x !== a);
  const cpos = (c) => [c & 1, (c >> 1) & 1, (c >> 2) & 1];
  const edgeId = (c1, c2) => {
    const d = c1 ^ c2, a = d === 1 ? 0 : d === 2 ? 1 : 2, p = cpos(c1 & ~d), o = others(a);
    return a * 4 + (p[o[0]] | (p[o[1]] << 1));
  };
  const edgeEnds = (e) => {
    const a = e >> 2, o = others(a), lo = ((e & 1) << o[0]) | (((e >> 1) & 1) << o[1]);
    return [lo, lo | (1 << a)];
  };
  const mid = (e) => { const [p, q] = edgeEnds(e).map(cpos); return [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, (p[2] + q[2]) / 2]; };
  const faces = [];
  for (let a = 0; a < 3; a++) for (let s = 0; s < 2; s++) {
    const o = others(a);
    faces.push([[0, 0], [1, 0], [1, 1], [0, 1]].map(([u, v]) => (s << a) | (u << o[0]) | (v << o[1])));
  }
  const rows = [];
  let maxTris = 0;
  for (let mask = 0; mask < 256; mask++) {
    const inside = (c) => (mask >> c) & 1;
    const adj = new Map();
    const link = (e1, e2) => { for (const [x, y] of [[e1, e2], [e2, e1]]) { if (!adj.has(x)) adj.set(x, []); adj.get(x).push(y); } };
    for (const cyc of faces) {
      const cross = [];
      for (let m = 0; m < 4; m++) if (inside(cyc[m]) !== inside(cyc[(m + 1) % 4])) cross.push(m);
      if (cross.length === 2) link(edgeId(cyc[cross[0]], cyc[(cross[0] + 1) % 4]), edgeId(cyc[cross[1]], cyc[(cross[1] + 1) % 4]));
      else if (cross.length === 4) {
        for (let m = 0; m < 4; m++) if (inside(cyc[m])) link(edgeId(cyc[(m + 3) % 4], cyc[m]), edgeId(cyc[m], cyc[(m + 1) % 4]));
      }
    }
    const seen = new Set(), tris = [];
    for (const start of adj.keys()) {
      if (seen.has(start)) continue;
      const loop = [];
      let prev = -1, cur = start;
      while (!seen.has(cur)) {
        seen.add(cur); loop.push(cur);
        const nb = adj.get(cur);
        const nxt = nb[0] !== prev ? nb[0] : nb[1];
        prev = cur; cur = nxt;
      }
      // orient: normal toward the outside (φ > 0) corners
      const pts = loop.map(mid);
      const cen = [0, 1, 2].map((k) => pts.reduce((s, p) => s + p[k], 0) / pts.length);
      const N = [0, 0, 0], D = [0, 0, 0];
      for (let m = 0; m < pts.length; m++) {
        const p = pts[m].map((v, k) => v - cen[k]), q = pts[(m + 1) % pts.length].map((v, k) => v - cen[k]);
        N[0] += p[1] * q[2] - p[2] * q[1]; N[1] += p[2] * q[0] - p[0] * q[2]; N[2] += p[0] * q[1] - p[1] * q[0];
        const [e0, e1] = edgeEnds(loop[m]);
        const out = cpos(inside(e0) ? e1 : e0), inn = cpos(inside(e0) ? e0 : e1);
        for (let k = 0; k < 3; k++) D[k] += out[k] - inn[k];
      }
      if (N[0] * D[0] + N[1] * D[1] + N[2] * D[2] < 0) loop.reverse();
      for (let m = 1; m + 1 < loop.length; m++) tris.push(loop[0], loop[m], loop[m + 1]);
    }
    maxTris = Math.max(maxTris, tris.length / 3);
    rows.push(tris);
  }
  const width = maxTris * 3 + 1;
  const table = new Int32Array(256 * width).fill(-1);
  rows.forEach((r, m) => table.set(r, m * width));
  return { table, width, maxTris };
}

// open (a live box, 2b): the x/z walls are not closed; the surface runs on half a cell past them, where the sea is.
const mcWgsl = (prelude, width, open = false) => /* wgsl */`
${prelude}
fn phiMC(c: vec3<i32>) -> f32 {
  let cc = clamp(c, vec3<i32>(0), NN() - 1);
  var v = phi[nidx(cc)];
  let x = cellPos(cc);
  v = max(v, bedY(x.x, x.z) - x.y - 0.3 * HH());       // under the bed is not liquid (the sand hides the join)
  if (${open ? "c.y > cc.y" : "any(c != cc)"}) { v = max(abs(v), 1e-4 * HH()); }   // ghost layer outside the box: air, crossing on the wall (a live box: only at its lid; step 5: its floor may be water, the tall bottom cells)
  return v;
}
fn gradMC(c: vec3<i32>) -> vec3<f32> {
  return vec3<f32>(phiMC(c + vec3<i32>(1, 0, 0)) - phiMC(c - vec3<i32>(1, 0, 0)),
                   phiMC(c + vec3<i32>(0, 1, 0)) - phiMC(c - vec3<i32>(0, 1, 0)),
                   phiMC(c + vec3<i32>(0, 0, 1)) - phiMC(c - vec3<i32>(0, 0, 1)));
}
fn octEncode(nIn: vec3<f32>) -> u32 {
  let n = nIn / (abs(nIn.x) + abs(nIn.y) + abs(nIn.z));
  var o = n.xy;
  if (n.z < 0.0) { o = (1.0 - abs(n.yx)) * select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0)); }
  let q = vec2<i32>(round(clamp(o, vec2<f32>(-1.0), vec2<f32>(1.0)) * 32767.0));
  return (u32(q.x) & 0xffffu) | ((u32(q.y) & 0xffffu) << 16u);
}
// (step 4, a live box) the normal in 12 + 12 bits, the vertex's aeration (0..255) in the top byte
fn octEncodeA(nIn: vec3<f32>, aer: f32) -> u32 {
  let n = nIn / (abs(nIn.x) + abs(nIn.y) + abs(nIn.z));
  var o = n.xy;
  if (n.z < 0.0) { o = (1.0 - abs(n.yx)) * select(vec2<f32>(-1.0), vec2<f32>(1.0), n.xy >= vec2<f32>(0.0)); }
  let q = vec2<i32>(round(clamp(o, vec2<f32>(-1.0), vec2<f32>(1.0)) * 2047.0));
  return (u32(q.x) & 0xfffu) | ((u32(q.y) & 0xfffu) << 12u) | (u32(round(clamp(aer, 0.0, 1.0) * 255.0)) << 24u);
}
const TW: u32 = ${width}u;
`;

export const MC_VCAP = 1 << 20, MC_ICAP = 6 << 20;
// the three MC kernels' WGSL
// thin (a live box): a sheet under 1.6 cells thick is drawn as whitewater (step 4); false (step 5): only water that has been
// through an impact is, so a forming lip stays clear
export function flipSurfaceCode(prelude, vcap = MC_VCAP, icap = MC_ICAP, { box = false, thin = true } = {}) {
  const { width } = mcTable();
  const head = mcWgsl(prelude, width, box);
  const bedV = box ? "@group(0) @binding(5) var<storage, read> aer: array<u32>;\n@group(0) @binding(6) var bedTex: texture_2d<f32>;\n" : "", bedT = box ? "@group(0) @binding(6) var bedTex: texture_2d<f32>;\n" : "";
  const main = /* wgsl */`
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = vec3<i32>(gid);
  if (!inNode(c)) { return; }
  let n = nidx(c);
`;
  const codeV = head + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> verts: array<u32>;
@group(0) @binding(3) var<storage, read_write> edges: array<u32>;
@group(0) @binding(4) var<storage, read_write> count: array<atomic<u32>>;
${bedV}const VCAP: u32 = ${vcap}u;
${box ? `// (step 4) a vertex's aeration: the foam particles round it (flip.pick's count a cell, 64 a fresh one; full white from
// about a fifth of the water round it), or a thin sheet (air 1.6 cells behind the surface: splash, the lip's edge)
fn aerC(c: vec3<i32>) -> f32 { return f32(aer[nidx(clamp(c, vec3<i32>(0), NN() - 1))]); }
fn aerAt(c: vec3<i32>) -> f32 {
  return 2.0 * aerC(c) + aerC(c + vec3<i32>(1, 0, 0)) + aerC(c - vec3<i32>(1, 0, 0)) + aerC(c + vec3<i32>(0, 1, 0)) + aerC(c - vec3<i32>(0, 1, 0))
       + aerC(c + vec3<i32>(0, 0, 1)) + aerC(c - vec3<i32>(0, 0, 1));
}
` : ""}` + main + /* wgsl */`
  let c0 = c - vec3<i32>(1);
  let p0 = phiMC(c0);
  for (var a = 0; a < 3; a++) {
    let c1 = c0 + axisE(a);
    let p1 = phiMC(c1);
    if ((p0 < 0.0) == (p1 < 0.0)) { continue; }
    let t = clamp(p0 / (p0 - p1), 0.0, 1.0);
    let vi = atomicAdd(&count[0], 1u);
    edges[n * 3u + u32(a)] = min(vi, VCAP - 1u);
    if (vi >= VCAP) { continue; }
    let pos = P.org.xyz + (vec3<f32>(c0) + 0.5 + t * vec3<f32>(axisE(a))) * HH();
    var g = mix(gradMC(c0), gradMC(c1), t);
    if (dot(g, g) < 1e-12) { g = vec3<f32>(0.0, 1.0, 0.0); }
    verts[vi * 4u] = bitcast<u32>(pos.x); verts[vi * 4u + 1u] = bitcast<u32>(pos.y); verts[vi * 4u + 2u] = bitcast<u32>(pos.z);
${box ? `    let nrm = normalize(g);
    var av = mix(aerAt(c0), aerAt(c1), t) / (64.0 * 10.0);
${thin ? "    if (phiMC(vec3<i32>(floor(toGrid(pos - 1.6 * HH() * nrm)))) > 0.0) { av = max(av, 0.8); }" : ""}
    verts[vi * 4u + 3u] = octEncodeA(nrm, av);` : "    verts[vi * 4u + 3u] = octEncode(normalize(g));"}
  }
}`;
  const codeT = head + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read> edges: array<u32>;
@group(0) @binding(3) var<storage, read> tab: array<i32>;
@group(0) @binding(4) var<storage, read_write> index: array<u32>;
@group(0) @binding(5) var<storage, read_write> count: array<atomic<u32>>;
${bedT}const ICAP: u32 = ${icap}u;
` + main + /* wgsl */`
  let c0 = c - vec3<i32>(1);
  ${box ? "if (c.x == 0 || c.z == 0 || c.x == NN().x || c.z == NN().z) { return; }   // open walls: no cube reaches past the box (its far edges have no vertex)" : ""}
  var m = 0u;
  for (var k = 0; k < 8; k++) { if (phiMC(c0 + corner(k)) < 0.0) { m |= (1u << u32(k)); } }
  if (m == 0u || m == 255u) { return; }
  var nt = 0u;
  while (nt * 3u < TW - 1u && tab[m * TW + nt * 3u] >= 0) { nt++; }
  let base = atomicAdd(&count[1], nt * 3u);
  if (base + nt * 3u > ICAP) { return; }
  for (var q = 0u; q < nt * 3u; q++) {
    let e = u32(tab[m * TW + q]);
    let a = e >> 2u; let b0 = i32(e & 1u); let b1 = i32((e >> 1u) & 1u);
    var off = vec3<i32>(0, b0, b1);
    if (a == 1u) { off = vec3<i32>(b0, 0, b1); } else if (a == 2u) { off = vec3<i32>(b0, b1, 0); }
    index[base + q] = edges[nidx(c + off) * 3u + a];
  }
}`;
  const codeF = (box ? flipPrelude("") : prelude) + /* wgsl */`
@group(0) @binding(1) var<storage, read_write> count: array<atomic<u32>>;
@group(0) @binding(2) var<storage, read_write> draw: array<u32>;
@compute @workgroup_size(1) fn main() {
  let ni = min(atomicLoad(&count[1]), ${icap}u);
  let nv = min(atomicLoad(&count[0]), ${vcap}u);
  atomicStore(&count[0], 0u); atomicStore(&count[1], 0u);
  draw[0] = ni; draw[1] = 1u; draw[2] = 0u; draw[3] = 0u; draw[4] = 0u; draw[5] = nv; draw[6] = P.dims.x; draw[7] = 0u;
}`;
  return { codeV, codeT, codeF };
}
// (step 3, a live box) What the sea's sheet and the hand-back need of a box, a column of cells each:
// hfield: (the surface of the water standing on the bed: the first water-to-air crossing going up, or just under the
//          bed where the bed is dry; the highest crossing; the number of crossings (3 or more: overturned, or water
//          in the air over it); (step 7) the jet's underside: the highest air-to-water crossing over the first
//          surface (the top layer's lower side, over the barrel's cavity), the highest surface where there is none.
//          It takes the place of the bed, which nothing read).
// pick:   the spray particles (position, age; velocity, index), up to SPRAY_CAP, their count in pk[0]; and the
//         number of foam particles a column from pk[4] on.
export const SPRAY_CAP = 16384;
export function flipFieldCode(prelude, blob = 8) {
  const codeH = prelude + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> hf: array<f32>;
@group(0) @binding(3) var bedTex: texture_2d<f32>;
@compute @workgroup_size(8, 8, 1) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let nn = NN();
  let i = i32(gid.x); let k = i32(gid.y);
  if (i >= nn.x || k >= nn.z) { return; }
  let h = HH();
  let bed = bedY(P.org.x + (f32(i) + 0.5) * h, P.org.z + (f32(k) + 0.5) * h);
  var first = max(bed, P.org.y) - 0.05;
  var top = first; var cnt = 0.0; var got = false; var started = false; var und = -1.0e4;
  for (var j = 0; j < nn.y - 1; j++) {
    let yc = P.org.y + (f32(j) + 0.5) * h;
    if (yc < bed - 0.5 * h) { continue; }
    let a = phi[nidx(vec3<i32>(i, j, k))];
    let a1 = phi[nidx(vec3<i32>(i, j + 1, k))];
    if (!started) { started = true; if (a >= 0.0) { got = true; } }
    if ((a < 0.0) != (a1 < 0.0)) {
      let yx = yc + h * a / (a - a1);
      cnt += 1.0;
      if (a < 0.0) {
        if (!got) { first = yx; got = true; }
        top = max(top, yx);
      } else if (got) { und = yx; }
    }
  }
  if (und <= first || und >= top) { und = top; }
  let o = u32(i + nn.x * k) * 4u;
  hf[o] = first; hf[o + 1u] = top; hf[o + 2u] = cnt; hf[o + 3u] = und;
}`;
  // (step 4) blob: the level set the mesh is made from. Water in blobs of under BLOB cells (fewer wet cells than that in
  // the 5 x 5 x 5 round a cell near the surface) is taken out: those drops are spray particles, not mesh.
  const codeB = flipPrelude("") + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read_write> phiM: array<f32>;
const BLOB: i32 = ${blob};
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = vec3<i32>(gid);
  if (!inNode(c)) { return; }
  let n = nidx(c);
  var v = phi[n];
  if (BLOB > 0 && inCell(c) && v < 0.0 && v > -1.6 * HH()) {
    var wet = 0;
    for (var dz = -2; dz <= 2; dz++) { for (var dy = -2; dy <= 2; dy++) { for (var dx = -2; dx <= 2; dx++) {
      let cc = c + vec3<i32>(dx, dy, dz);
      if (inCell(cc)) { if (phi[nidx(cc)] < 0.0) { wet++; } }
    } } }
    if (wet < BLOB) { v = 0.5 * HH(); }
  }
  phiM[n] = v;
}`;
  const codeP = flipPrelude("") + /* wgsl */`
@group(0) @binding(1) var<storage, read> parts: array<Particle>;
@group(0) @binding(2) var<storage, read> cnt: array<u32>;
@group(0) @binding(3) var<storage, read_write> pk: array<atomic<u32>>;
@group(0) @binding(4) var<storage, read_write> spray: array<vec4<f32>>;
@group(0) @binding(5) var<storage, read_write> aer: array<atomic<u32>>;
const SCAP: u32 = ${SPRAY_CAP}u;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cnt[0]) { return; }
  let p = parts[i];
  if ((p.flags & 4u) != 0u) { return; }
  if ((p.flags & 1u) != 0u) {
    let s = atomicAdd(&pk[0], 1u);
    if (s < SCAP) { spray[s * 2u] = vec4<f32>(p.pos, p.age); spray[s * 2u + 1u] = vec4<f32>(p.vel, f32(i)); }
  } else if ((p.flags & 2u) != 0u) {
    let g = vec3<i32>(floor(toGrid(p.pos)));
    let nn = NN();
    if (g.x >= 0 && g.x < nn.x && g.z >= 0 && g.z < nn.z) { atomicAdd(&pk[4u + u32(g.x + nn.x * g.z)], 1u); }
    // (step 4) the cell's aeration: a foam particle counts whole for its first second, then less, nothing at 5 s
    if (inCell(g)) { atomicAdd(&aer[nidx(g)], u32(round(64.0 * clamp(1.25 - p.age / 4.0, 0.0, 1.0)))); }
  }
}`;
  return { codeH, codeP, codeB };
}
export const flipSurfaceSources = (prelude, vcap, icap, opt) => {
  const c = flipSurfaceCode(prelude, vcap, icap, opt);
  const out = [["flip.mc.verts", c.codeV], ["flip.mc.tris", c.codeT], ["flip.mc.final", c.codeF]];
  if (opt && opt.box) { const f = flipFieldCode(prelude, opt.blob); out.push(["flip.hfield", f.codeH], ["flip.pick", f.codeP], ["flip.blob", f.codeB]); }
  return out;
};

export async function createFlipSurface(gpu, solver, prelude, { vcap = MC_VCAP, icap = MC_ICAP, box = false, blob = 8, thin = true } = {}) {
  const { device } = gpu;
  const { B, pool } = solver;
  const { table } = mcTable();
  const ST = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST;
  const S = {
    verts: pool.buffer("flip.mc.verts", vcap * 16, ST | GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_SRC),
    index: pool.buffer("flip.mc.index", icap * 4, ST | GPUBufferUsage.INDEX | GPUBufferUsage.COPY_SRC),
    edges: pool.buffer("flip.mc.edges", solver.nodesCap * 12, ST),
    table: pool.buffer("flip.mc.table", table.byteLength, ST, table),
    count: pool.buffer("flip.mc.count", 16, ST),
    draw: pool.buffer("flip.mc.draw", 32, ST | GPUBufferUsage.INDIRECT | GPUBufferUsage.COPY_SRC),
  };
  const { codeV, codeT, codeF } = flipSurfaceCode(prelude, vcap, icap, { box, thin });
  const mk = async (label, code, types, tex) => {
    const entries = [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
      ...types.map((t, i) => ({ binding: i + 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: t === "rw" ? "storage" : "read-only-storage" } }))];
    if (tex) entries.push({ binding: types.length + 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } });
    const layout = device.createBindGroupLayout({ entries });
    const module = await flipModule(device, code, label);
    const pipe = await device.createComputePipelineAsync({ label, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }), compute: { module, entryPoint: "main" } });
    return { layout, pipe, tex };
  };
  const group = (k, bufs) => {
    const entries = [B.uni, ...bufs].map((buffer, binding) => ({ binding, resource: { buffer } }));
    if (k.tex) entries.push({ binding: bufs.length + 1, resource: solver.bedView });
    return device.createBindGroup({ layout: k.layout, entries });
  };
  device.pushErrorScope("validation");
  const kv = await mk("flip.mc.verts", codeV, box ? ["r", "rw", "rw", "rw", "r"] : ["r", "rw", "rw", "rw"], box);
  const kt = await mk("flip.mc.tris", codeT, ["r", "r", "r", "rw", "rw"], box);
  const kf = await mk("flip.mc.final", codeF, ["rw", "rw"], false);
  // (step 3) a live box's fields for the sea and the hand-back (flipFieldCode)
  const colsCap = box ? Math.ceil(solver.nodesCap / 12) : 0;
  let kh = null, kp = null, kb = null, gh = null, gp = null, gb = null;
  if (box) {
    S.hf = pool.buffer("flip.hf", colsCap * 16, ST | GPUBufferUsage.COPY_SRC);
    S.pk = pool.buffer("flip.pk", 16 + colsCap * 4, ST | GPUBufferUsage.COPY_SRC);
    S.spray = pool.buffer("flip.spray", SPRAY_CAP * 32, ST | GPUBufferUsage.COPY_SRC);
    // (step 4) the level set without its small blobs (what the mesh and the columns are made from); the cells' aeration
    S.phiM = pool.buffer("flip.phiM", solver.nodesCap * 4, ST);
    S.aer = pool.buffer("flip.aer", solver.nodesCap * 4, ST);
    const f = flipFieldCode(prelude, blob);
    kh = await mk("flip.hfield", f.codeH, ["r", "rw"], true);
    kp = await mk("flip.pick", f.codeP, ["r", "r", "rw", "rw", "rw"], false);
    kb = await mk("flip.blob", f.codeB, ["r", "rw"], false);
  }
  let gv, gt, gf;
  // (a live box: again after every solver.load, the bed texture is new)
  const rebind = () => {
    const ph = box ? S.phiM : B.phi;
    gv = group(kv, box ? [ph, S.verts, S.edges, S.count, S.aer] : [ph, S.verts, S.edges, S.count]);
    gt = group(kt, [ph, S.edges, S.table, S.index, S.count]);
    gf = group(kf, [S.count, S.draw]);
    if (box) { gh = group(kh, [ph, S.hf]); gp = group(kp, [B.partA, B.cnt, S.pk, S.spray, S.aer]); gb = group(kb, [B.phi, S.phiM]); }
  };
  rebind();
  const err = await device.popErrorScope();
  if (err) throw new Error("mc pipeline: " + err.message);

  // 2b: the mesh read back for the WebGL scene. One staging buffer: [draw 32 B][vertices][indices]; the sizes copied
  // are last time's counts with room to grow, and a mesh that outgrew them is skipped for a frame.
  let stage = null, lastV = 0, lastI = 0, gen = 0;
  const RD = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;
  const SNAP_V = Math.min(vcap, 1 << 19), SNAP_I = Math.min(icap, 6 << 18), snaps = [];
  const SNAP_BYTES = 48 + colsCap * 20 + SPRAY_CAP * 32 + DCAP * 32 + SNAP_V * 16 + SNAP_I * 4;
  const tb = { buf: null, size: 0, busy: false };   // (step 4) the tube measure's slices of φ

  return {
    buffers: S, vcap, icap, rebind,
    // rebuild the mesh from the solver's current φ
    encode(enc) {
      const [nx, ny, nz] = solver.dims;
      const gx = Math.ceil((nx + 1) / 8), gy = Math.ceil((ny + 1) / 8), gz = Math.ceil((nz + 1) / 4);
      const pass = enc.beginComputePass();
      pass.setPipeline(kv.pipe); pass.setBindGroup(0, gv); pass.dispatchWorkgroups(gx, gy, gz);
      pass.setPipeline(kt.pipe); pass.setBindGroup(0, gt); pass.dispatchWorkgroups(gx, gy, gz);
      pass.setPipeline(kf.pipe); pass.setBindGroup(0, gf); pass.dispatchWorkgroups(1);
      pass.end();
    },
    vertexLayout: { arrayStride: 16, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "snorm16x2" }] },
    draw(pass) {
      pass.setVertexBuffer(0, S.verts); pass.setIndexBuffer(S.index, "uint32"); pass.drawIndexedIndirect(S.draw, 0);
    },
    resetRead() { lastV = 0; lastI = 0; gen += 1; },
    colsCap,
    // (step 3, a live box) The mesh, the columns' fields and the spray of the solver's water now, read back without
    // anybody waiting: two staging buffers, the read goes into one that is free. → false when both are on their way
    // (or the box has more columns than the buffers hold). use({ nv, ni, vb, ib, mesh (false: it outgrew the copy and
    // is left out this time), nx, nz, hf (4 floats a column), foam (a count a column), ns, spray (8 floats each) })
    // is called while the buffer is mapped: what is kept must be copied.
    snapshot(use) {
      const [nx, , nz] = solver.dims, cols = nx * nz;
      if (!box || cols > colsCap) return false;
      let sg = snaps.find((x) => !x.busy);
      if (!sg && snaps.length < 2) { sg = { busy: false, buf: pool.buffer("flip.snap" + snaps.length, SNAP_BYTES, RD) }; snaps.push(sg); }
      if (!sg) return false;
      const cv = Math.min(SNAP_V, Math.ceil(lastV * 1.3) + 8192), ci = Math.min(SNAP_I, Math.ceil(lastI * 1.3) + 49152);
      const oH = 48, oF = oH + cols * 16, oS = oF + cols * 4, oD = oS + SPRAY_CAP * 32, oV = oD + DCAP * 32, oI = oV + cv * 16, total = oI + ci * 4;
      const enc = device.createCommandEncoder({ label: "flip.snap" });
      enc.clearBuffer(S.pk, 0, 16 + cols * 4);
      enc.clearBuffer(S.aer);
      {
        // first: the level set without its small blobs, and the particles' counts (spray, foam a column, aeration a cell)
        const [, ny] = solver.dims;
        const pre = enc.beginComputePass();
        pre.setPipeline(kb.pipe); pre.setBindGroup(0, gb); pre.dispatchWorkgroups(Math.ceil((nx + 1) / 8), Math.ceil((ny + 1) / 8), Math.ceil((nz + 1) / 4));
        pre.setPipeline(kp.pipe); pre.setBindGroup(0, gp); pre.dispatchWorkgroupsIndirect(B.indirect, 0);
        pre.end();
      }
      this.encode(enc);
      const pass = enc.beginComputePass();
      pass.setPipeline(kh.pipe); pass.setBindGroup(0, gh); pass.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(nz / 8), 1);
      pass.end();
      enc.copyBufferToBuffer(B.dparts, 0, sg.buf, oD, DCAP * 32);
      enc.copyBufferToBuffer(S.draw, 0, sg.buf, 0, 32);
      enc.copyBufferToBuffer(S.pk, 0, sg.buf, 32, 16);
      enc.copyBufferToBuffer(S.hf, 0, sg.buf, oH, cols * 16);
      enc.copyBufferToBuffer(S.pk, 16, sg.buf, oF, cols * 4);
      enc.copyBufferToBuffer(S.spray, 0, sg.buf, oS, SPRAY_CAP * 32);
      enc.copyBufferToBuffer(S.verts, 0, sg.buf, oV, cv * 16);
      enc.copyBufferToBuffer(S.index, 0, sg.buf, oI, ci * 4);
      device.queue.submit([enc.finish()]);
      const g0 = gen;
      sg.busy = true;
      sg.buf.mapAsync(GPUMapMode.READ, 0, total).then(() => {
        try {
          if (g0 === gen) {
            const r = sg.buf.getMappedRange(0, total);
            const d = new Uint32Array(r, 0, 12), ni = d[0], nv = d[5], ns = Math.min(d[8], SPRAY_CAP);
            lastV = nv; lastI = ni;
            const mesh = nv <= cv && ni <= ci;
            use({ nv: mesh ? nv : 0, ni: mesh ? ni : 0, mesh, vb: new Uint8Array(r, oV, (mesh ? nv : 0) * 16), ib: new Uint32Array(r, oI, mesh ? ni : 0), nx, nz,
              hf: new Float32Array(r, oH, cols * 4), foam: new Uint32Array(r, oF, cols), ns, spray: new Float32Array(r, oS, ns * 8),
              diff: new Float32Array(r, oD, DCAP * 8) });
          }
        } finally { sg.buf.unmap(); sg.busy = false; }
      }, () => { sg.busy = false; });
      return true;
    },
    // (step 4) The tube measure: the z slices ks of φ (cells' rows k; a slice is (nx + 1)(ny + 1) floats), read back
    // without anybody waiting. → false while the last one is still on its way. use(Float32Array, plane) while mapped.
    tube(ks, use) {
      if (!box || tb.busy || !ks.length) return false;
      const [nx, ny] = solver.dims, plane = (nx + 1) * (ny + 1), need = ks.length * plane * 4;
      if (!tb.buf || tb.size < need) { tb.buf = pool.buffer("flip.tube", need, RD); tb.size = need; }
      const enc = device.createCommandEncoder({ label: "flip.tube" });
      ks.forEach((k, n) => enc.copyBufferToBuffer(B.phi, k * plane * 4, tb.buf, n * plane * 4, plane * 4));
      device.queue.submit([enc.finish()]);
      const g0 = gen, buf = tb.buf;
      tb.busy = true;
      buf.mapAsync(GPUMapMode.READ, 0, need).then(() => {
        try { if (g0 === gen) use(new Float32Array(buf.getMappedRange(0, need)), plane); }
        finally { buf.unmap(); tb.busy = false; }
      }, () => { tb.busy = false; });
      return true;
    },
    // Rebuild the mesh and hand it to use(nv, ni, vertexBytes: Uint8Array, indices: Uint32Array) while it is mapped.
    // Resolves true when a whole mesh was handed over.
    async read(use) {
      if (!stage) stage = pool.buffer("flip.mc.stage", 32 + vcap * 16 + icap * 4, RD);
      const cv = Math.min(vcap, Math.ceil(lastV * 1.3) + 8192), ci = Math.min(icap, Math.ceil(lastI * 1.3) + 49152);
      const enc = device.createCommandEncoder({ label: "flip.mc.read" });
      this.encode(enc);
      enc.copyBufferToBuffer(S.draw, 0, stage, 0, 32);
      enc.copyBufferToBuffer(S.verts, 0, stage, 32, cv * 16);
      enc.copyBufferToBuffer(S.index, 0, stage, 32 + cv * 16, ci * 4);
      device.queue.submit([enc.finish()]);
      await stage.mapAsync(GPUMapMode.READ, 0, 32 + cv * 16 + ci * 4);
      const r = stage.getMappedRange(0, 32 + cv * 16 + ci * 4);
      const d = new Uint32Array(r, 0, 8), ni = d[0], nv = d[5];
      lastV = nv; lastI = ni;
      const ok = nv <= cv && ni <= ci;
      if (ok) use(nv, ni, new Uint8Array(r, 32, nv * 16), new Uint32Array(r, 32 + cv * 16, ni));
      stage.unmap();
      return ok;
    },
  };
}
