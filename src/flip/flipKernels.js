// v0.14 #131 FLIP: the WGSL kernels of the Narrow Band FLIP step (PLAN.md "NB-FLIP step" 1-11), as JS template
// strings. Each kernel lists its bindings ([name, wgsl type, access]); binding 0 is always the uniform block.
// Every kernel has at most 8 storage buffers; velocity is packed as vec4 (u, v, w at the low faces of a node,
// .w = valid mask) and the P2G accumulators as 8 i32 per node, so nothing needs more.
//
// Node arrays: (nx+1)(ny+1)(nz+1), index i + (nx+1)(j + (ny+1)k). Cell (i,j,k) data sits at its low node.
// u at (i, j+½, k+½), v at (i+½, j, k+½), w at (i+½, j+½, k); φ, p at the cell centre.

export const PARTICLE_BYTES = 32;
export const ACC = 8; // i32 per node: Σw·u, Σw·v, Σw·w, Σw (u), Σw (v), Σw (w), φp min, particle count

// particle radius for the particle level set, in h (?fliprp=); set before any kernel source is built
let RP_H = 0.7;    // PLAN.md said 0.55h; still water only settles under 0.05 m/s from 0.7h up (NOTES-2a, run r5)
export const setFlipRadius = (r) => { RP_H = Math.min(1.2, Math.max(0.4, Number(r) || 0.7)); };
export const flipRadius = () => RP_H;

export const flipPrelude = (bedWgsl) => /* wgsl */`
struct Params {
  dims: vec4<u32>,   // nx, ny, nz, particle capacity
  org: vec4<f32>,    // box origin xyz, h
  tm: vec4<f32>,     // dt, time, FLIP alpha, gravity
  ph: vec4<f32>,     // wave speed c, SOR omega, drift gain k_d (x 1/dt), drift dead band
  it: vec4<u32>,     // step number, seed, particles per cell, φ smoothing λ (f32 bits)
};
@group(0) @binding(0) var<uniform> P: Params;
struct Particle { pos: vec3<f32>, flags: u32, vel: vec3<f32>, age: f32 };  // 32 B; flags bit0 spray, bit1 foam, bits 8-15 age
const SCALE: f32 = 65536.0;
const BIG: i32 = 2147483647;
const RP: f32 = ${RP_H.toFixed(4)};     // particle radius for the particle level set, in h
const BAND_R: f32 = 3.0;    // narrow band depth R, in h
const COMB_R: f32 = 2.0;    // combination band r = R - h, in h
const PHI_MAX: f32 = 6.0;   // |φ| clamp, in h
fn NN() -> vec3<i32> { return vec3<i32>(P.dims.xyz); }
fn HH() -> f32 { return P.org.w; }
fn nidx(c: vec3<i32>) -> u32 { let n = NN(); return u32(c.x + (n.x + 1) * (c.y + (n.y + 1) * c.z)); }
fn inCell(c: vec3<i32>) -> bool { return all(c >= vec3<i32>(0)) && all(c < NN()); }
fn inNode(c: vec3<i32>) -> bool { return all(c >= vec3<i32>(0)) && all(c <= NN()); }
fn cellPos(c: vec3<i32>) -> vec3<f32> { return P.org.xyz + (vec3<f32>(c) + 0.5) * HH(); }
fn toGrid(x: vec3<f32>) -> vec3<f32> { return (x - P.org.xyz) / HH(); }
fn corner(n: i32) -> vec3<i32> { return vec3<i32>(n & 1, (n >> 1) & 1, (n >> 2) & 1); }
fn triW(f: vec3<f32>, n: i32) -> f32 { let w = mix(1.0 - f, f, vec3<f32>(corner(n))); return w.x * w.y * w.z; }
fn axisIs(c: i32) -> vec3<bool> { return vec3<i32>(0, 1, 2) == vec3<i32>(c); }
fn axisE(c: i32) -> vec3<i32> { return select(vec3<i32>(0), vec3<i32>(1), axisIs(c)); }
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
${bedWgsl}
`;

// trilinear samplers over a named buffer
export const SAMPLE_VEL = (buf) => /* wgsl */`
fn velC_${buf}(g: vec3<f32>, c: i32) -> f32 {
  let isC = axisIs(c);
  let q = g - select(vec3<f32>(0.5), vec3<f32>(0.0), isC);
  let hi = NN() - select(vec3<i32>(1), vec3<i32>(0), isC);
  let b = floor(q); let f = q - b; let i0 = vec3<i32>(b);
  var s = 0.0;
  for (var n = 0; n < 8; n++) {
    let ii = clamp(i0 + corner(n), vec3<i32>(0), hi);
    s += triW(f, n) * ${buf}[nidx(ii)][c];
  }
  return s;
}
fn vel_${buf}(g: vec3<f32>) -> vec3<f32> { return vec3<f32>(velC_${buf}(g, 0), velC_${buf}(g, 1), velC_${buf}(g, 2)); }
`;
export const SAMPLE_PHI = (buf) => /* wgsl */`
fn phi_${buf}(g: vec3<f32>) -> f32 {
  let q = g - 0.5;
  let hi = NN() - 1;
  let b = floor(q); let f = q - b; let i0 = vec3<i32>(b);
  var s = 0.0;
  for (var n = 0; n < 8; n++) {
    let ii = clamp(i0 + corner(n), vec3<i32>(0), hi);
    s += triW(f, n) * ${buf}[nidx(ii)];
  }
  return s;
}
`;
const FLUID = /* wgsl */`
fn isFluid(c: vec3<i32>) -> bool { if (!inCell(c)) { return false; } let n = nidx(c); return frac[n].w > 0.0 && phi[n] < 0.0; }
`;
const GRID_MAIN = /* wgsl */`
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = vec3<i32>(gid);
  if (!inNode(c)) { return; }
  let n = nidx(c);
`;
const PART_MAIN = /* wgsl */`
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= cnt[0]) { return; }
`;

const VEC4 = "array<vec4<f32>>", F32 = "array<f32>", I32 = "array<i32>", U32 = "array<u32>", PART = "array<Particle>";
const AI32 = "array<atomic<i32>>", AU32 = "array<atomic<u32>>";

// name → { binds, code, kind: grid | part | one }
export function flipKernels(bedWgsl) {
  const K = {};
  const def = (name, kind, binds, body) => {
    const decl = binds.map(([v, type, acc], i) => `@group(0) @binding(${i + 1}) var<storage, ${acc === "rw" ? "read_write" : "read"}> ${v}: ${type};`).join("\n");
    K[name] = { name, kind, binds, code: flipPrelude(bedWgsl) + decl + "\n" + body };
  };

  // 1. particles: RK2 through the grid velocity; airborne (φ > 0) and spray particles fly ballistic; clamp
  //    into the box; push out of the bed along +y. Spray flag: φ > 1.5h and speed > 0.5c. Re-entry → foam.
  def("advectP", "part", [["parts", PART, "rw"], ["vel", VEC4, "r"], ["phi", F32, "r"], ["cnt", U32, "r"]],
    SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + PART_MAIN + /* wgsl */`
  var p = parts[i];
  let h = HH(); let dt = P.tm.x; let grav = P.tm.w;
  let g = toGrid(p.pos);
  let ph = phi_phi(g);
  var spray = (p.flags & 1u) != 0u;
  var foam = (p.flags & 2u) != 0u;
  if (spray) {
    let sp = length(p.vel);
    p.vel += dt * (vec3<f32>(0.0, -grav, 0.0) - 0.02 * sp * p.vel);   // quadratic air drag, C = 0.02 /m
    p.pos += dt * p.vel;
    p.age += dt;
    if (ph < 0.0) { spray = false; foam = true; p.age = 0.0; }        // re-entry: spray becomes foam
  } else if (ph > 0.0) {
    p.vel.y -= grav * dt;                                              // off the liquid: no grid under it, fly free
    p.pos += dt * p.vel;
    if (ph > 1.5 * h && length(p.vel) > 0.5 * P.ph.x) { spray = true; foam = false; p.age = 0.0; }
  } else {
    let v1 = vel_vel(g);
    let v2 = vel_vel(toGrid(p.pos + 0.5 * dt * v1));
    p.pos += dt * v2;
  }
  if (foam) { p.age += dt; if (p.age > 5.0) { foam = false; p.age = 0.0; } }
  // box walls
  let lo = P.org.xyz + 0.02 * h;
  let hi = P.org.xyz + (vec3<f32>(NN()) - 0.02) * h;
  let q = clamp(p.pos, lo, hi);
  if (q.x != p.pos.x) { p.vel.x = 0.0; }
  if (q.y != p.pos.y) { p.vel.y = 0.0; }
  if (q.z != p.pos.z) { p.vel.z = 0.0; }
  p.pos = q;
  // bed
  let yb = bedY(p.pos.x, p.pos.z) + 0.02 * h;
  if (p.pos.y < yb) {
    p.pos.y = yb;
    let nb = bedN(p.pos.x, p.pos.z);
    let vn = dot(p.vel, nb);
    if (vn < 0.0) { p.vel -= vn * nb; }
  }
  let ageBits = u32(clamp(p.age * 32.0, 0.0, 255.0));
  p.flags = select(0u, 1u, spray) | select(0u, 2u, foam) | (ageBits << 8u);
  parts[i] = p;
}`);

  // 2. semi-Lagrangian advection of φ0 and the grid velocity u0 (RK2 backtrace, trilinear)
  def("advectG", "grid", [["vel", VEC4, "r"], ["phi", F32, "r"], ["velOut", VEC4, "rw"], ["phiOut", F32, "rw"]],
    SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + /* wgsl */`
fn back(g: vec3<f32>) -> vec3<f32> {
  let k = P.tm.x / HH();
  let v1 = vel_vel(g);
  let v2 = vel_vel(g - 0.5 * k * v1);
  return clamp(g - k * v2, vec3<f32>(0.0), vec3<f32>(NN()));
}
` + GRID_MAIN + /* wgsl */`
  let ph = phi[n];
  if (ph >= (PHI_MAX - 0.05) * HH()) { velOut[n] = vel[n]; phiOut[n] = ph; return; }   // far air: nothing to carry
  let gc = vec3<f32>(c);
  var o = vec4<f32>(0.0);
  o.x = velC_vel(back(gc + vec3<f32>(0.0, 0.5, 0.5)), 0);
  o.y = velC_vel(back(gc + vec3<f32>(0.5, 0.0, 0.5)), 1);
  o.z = velC_vel(back(gc + vec3<f32>(0.5, 0.5, 0.0)), 2);
  velOut[n] = o;
  phiOut[n] = phi_phi(back(gc + 0.5));
}`);

  // 2'. optional MacCormack correction of the advected velocity (?flipadv=mc): û = SL(u); ũ = û traced forward;
  //     u0 = û + ½(u − ũ), clamped to the values the backtrace interpolated from. Plain semi-Lagrangian is
  //     first order and damps the wave under the band (the part the particles do not carry).
  def("advectMC", "grid", [["vel", VEC4, "r"], ["velHat", VEC4, "r"], ["phi", F32, "r"], ["velOut", VEC4, "rw"]],
    SAMPLE_VEL("vel") + SAMPLE_VEL("velHat") + /* wgsl */`
fn trace(g: vec3<f32>, sgn: f32) -> vec3<f32> {
  let k = sgn * P.tm.x / HH();
  let v1 = vel_vel(g);
  let v2 = vel_vel(g + 0.5 * k * v1);
  return clamp(g + k * v2, vec3<f32>(0.0), vec3<f32>(NN()));
}
fn rangeC(g: vec3<f32>, c: i32) -> vec2<f32> {
  let isC = axisIs(c);
  let q = g - select(vec3<f32>(0.5), vec3<f32>(0.0), isC);
  let hi = NN() - select(vec3<i32>(1), vec3<i32>(0), isC);
  let i0 = vec3<i32>(floor(q));
  var lo = 1e9; var up = -1e9;
  for (var n = 0; n < 8; n++) {
    let v = vel[nidx(clamp(i0 + corner(n), vec3<i32>(0), hi))][c];
    lo = min(lo, v); up = max(up, v);
  }
  return vec2<f32>(lo, up);
}
` + GRID_MAIN + /* wgsl */`
  let hat = velHat[n];
  if (phi[n] >= (PHI_MAX - 0.05) * HH()) { velOut[n] = hat; return; }
  let gc = vec3<f32>(c);
  let old = vel[n];
  var o = vec4<f32>(0.0);
  for (var a = 0; a < 3; a++) {
    let g = gc + select(vec3<f32>(0.5), vec3<f32>(0.0), axisIs(a));
    let back = velC_velHat(trace(g, 1.0), a);
    let r = rangeC(trace(g, -1.0), a);
    o[a] = clamp(hat[a] + 0.5 * (old[a] - back), r.x, r.y);
  }
  velOut[n] = o;
}`);

  // 3a. clear the accumulators
  def("clearAcc", "grid", [["acc", I32, "rw"]], GRID_MAIN + /* wgsl */`
  let b = n * 8u;
  acc[b] = 0; acc[b + 1u] = 0; acc[b + 2u] = 0; acc[b + 3u] = 0; acc[b + 4u] = 0; acc[b + 5u] = 0; acc[b + 6u] = BIG; acc[b + 7u] = 0;
}`);

  // 3b. P2G: trilinear weights per face (atomicAdd, i32 fixed point), particle level set (atomicMin), count
  def("p2g", "part", [["parts", PART, "r"], ["acc", AI32, "rw"], ["cnt", U32, "r"]], PART_MAIN + /* wgsl */`
  let p = parts[i];
  if ((p.flags & 1u) != 0u) { return; }
  let h = HH();
  let g = toGrid(p.pos);
  let pv = clamp(p.vel, vec3<f32>(-60.0), vec3<f32>(60.0));
  for (var c = 0; c < 3; c++) {
    let isC = axisIs(c);
    let q = g - select(vec3<f32>(0.5), vec3<f32>(0.0), isC);
    let hi = NN() - select(vec3<i32>(1), vec3<i32>(0), isC);
    let b = floor(q); let f = q - b; let i0 = vec3<i32>(b);
    for (var n = 0; n < 8; n++) {
      let ii = i0 + corner(n);
      if (any(ii < vec3<i32>(0)) || any(ii > hi)) { continue; }
      let w = triW(f, n);
      let k = nidx(ii) * 8u + u32(c);
      atomicAdd(&acc[k], i32(round(w * pv[c] * SCALE)));
      atomicAdd(&acc[k + 3u], i32(round(w * SCALE)));
    }
  }
  let ci = vec3<i32>(floor(g));
  for (var dz = -1; dz <= 1; dz++) { for (var dy = -1; dy <= 1; dy++) { for (var dx = -1; dx <= 1; dx++) {
    let cc = ci + vec3<i32>(dx, dy, dz);
    if (!inCell(cc)) { continue; }
    let d = length(cellPos(cc) - p.pos) - RP * h;
    atomicMin(&acc[nidx(cc) * 8u + 6u], i32(round(d * SCALE)));
  } } }
  if (inCell(ci)) { atomicAdd(&acc[nidx(ci) * 8u + 7u], 1); }
}`);

  // 4a. level set union: φ = min(φp, φ0 + h). Cells whose centre is under the bed continue φ from the first cell
  //     above it, minus the height between them (so the bed is never a free surface, and at the shoreline a cut
  //     cell whose open part is under the water line is wet, not a p = 0 neighbour beside the wedge).
  def("union", "grid", [["acc", I32, "r"], ["phiAdv", F32, "r"], ["phiOut", F32, "rw"]], /* wgsl */`
fn uni(c: vec3<i32>) -> f32 {
  let n = nidx(c);
  let a = acc[n * 8u + 6u];
  var pp = PHI_MAX * HH();
  if (a != BIG) { pp = f32(a) / SCALE; }
  return min(pp, phiAdv[n] + HH());
}
` + GRID_MAIN + /* wgsl */`
  if (!inCell(c)) { phiOut[n] = PHI_MAX * HH(); return; }
  let x = cellPos(c);
  let yb = bedY(x.x, x.z);
  var cc = c;
  var below = 0.0;
  if (x.y < yb) {
    cc.y = clamp(i32(ceil((yb - P.org.y) / HH() - 0.5)), 0, NN().y - 1);
    below = f32(cc.y - c.y) * HH();   // continue φ downward as a height: a cut cell under the water line is wet
  }
  phiOut[n] = clamp(uni(cc) - below, -PHI_MAX * HH(), PHI_MAX * HH());
}`);

  // 4b. redistance, first pass: cells next to the interface get their distance from the crossing and stay frozen
  const NB6 = /* wgsl */`
const NB = array<vec3<i32>, 6>(vec3<i32>(-1, 0, 0), vec3<i32>(1, 0, 0), vec3<i32>(0, -1, 0), vec3<i32>(0, 1, 0), vec3<i32>(0, 0, -1), vec3<i32>(0, 0, 1));
`;
  def("redInit", "grid", [["phiU", F32, "r"], ["phiOut", F32, "rw"]], NB6 + GRID_MAIN + /* wgsl */`
  let far = PHI_MAX * HH();
  if (!inCell(c)) { phiOut[n] = far; return; }
  let v = phiU[n];
  let neg = v < 0.0;
  var inv = 0.0;
  for (var a = 0; a < 3; a++) {
    var d = 1e9;
    for (var s = 0; s < 2; s++) {
      let cc = c + NB[a * 2 + s];
      if (!inCell(cc)) { continue; }
      let w = phiU[nidx(cc)];
      if ((w < 0.0) != neg) { d = min(d, HH() * abs(v) / max(abs(v) + abs(w), 1e-9)); }
    }
    if (d < 1e8) { d = max(d, 1e-3 * HH()); inv += 1.0 / (d * d); }
  }
  var o = far;
  if (inv > 0.0) { o = inverseSqrt(inv); }
  phiOut[n] = select(o, -o, neg);
}`);

  // 4c. redistance sweep (Jacobi fast-iterative Godunov eikonal update), 6 of them, ping-pong
  def("redIter", "grid", [["phiU", F32, "r"], ["phiIn", F32, "r"], ["phiOut", F32, "rw"]], NB6 + GRID_MAIN + /* wgsl */`
  let h = HH(); let far = PHI_MAX * h;
  if (!inCell(c)) { phiOut[n] = far; return; }
  let neg = phiU[n] < 0.0;
  var m = vec3<f32>(far);
  var frozen = false;
  for (var a = 0; a < 3; a++) {
    for (var s = 0; s < 2; s++) {
      let cc = c + NB[a * 2 + s];
      if (!inCell(cc)) { continue; }
      let k = nidx(cc);
      if ((phiU[k] < 0.0) != neg) { frozen = true; }
      m[a] = min(m[a], abs(phiIn[k]));
    }
  }
  let cur = abs(phiIn[n]);
  if (frozen) { phiOut[n] = phiIn[n]; return; }
  // sort a <= b <= cc
  var a0 = min(m.x, min(m.y, m.z));
  var c0 = max(m.x, max(m.y, m.z));
  var b0 = m.x + m.y + m.z - a0 - c0;
  var d = a0 + h;
  if (d > b0) {
    d = 0.5 * (a0 + b0 + sqrt(max(2.0 * h * h - (a0 - b0) * (a0 - b0), 0.0)));
    if (d > c0) {
      let s1 = a0 + b0 + c0;
      d = (s1 + sqrt(max(s1 * s1 - 3.0 * (a0 * a0 + b0 * b0 + c0 * c0 - h * h), 0.0))) / 3.0;
    }
  }
  d = min(min(d, cur), far);
  phiOut[n] = select(d, -d, neg);
}`);

  // 4a'. optional (?flipsmooth=λ, default off): one mean-filter pass on the union near the interface
  def("smooth", "grid", [["phiIn", F32, "r"], ["phiOut", F32, "rw"]], NB6 + GRID_MAIN + /* wgsl */`
  let v = phiIn[n];
  if (!inCell(c) || abs(v) > 2.0 * HH()) { phiOut[n] = v; return; }
  let x = cellPos(c);
  if (x.y < bedY(x.x, x.z)) { phiOut[n] = v; return; }
  var s = 0.0; var w = 0.0;
  for (var f = 0; f < 6; f++) {
    let cc = c + NB[f];
    if (!inCell(cc)) { continue; }
    let xx = cellPos(cc);
    if (xx.y < bedY(xx.x, xx.z)) { continue; }
    s += phiIn[nidx(cc)]; w += 1.0;
  }
  var o = v;
  if (w > 0.0) { o = mix(v, s / w, bitcast<f32>(P.it.w)); }
  phiOut[n] = o;
}`);

  // 5 + 6. velocity combination (paper Eq. 3): particle velocity where the face's φ ≥ -r and particles reach it,
  //        else the grid-advected velocity. u_old = that; then gravity on v and u·n = 0 on closed faces.
  def("combine", "grid", [["acc", I32, "r"], ["phi", F32, "r"], ["velAdv", VEC4, "r"], ["frac", VEC4, "r"], ["velOut", VEC4, "rw"], ["velOld", VEC4, "rw"]],
    GRID_MAIN + /* wgsl */`
  let h = HH();
  let u0 = velAdv[n];
  let fr = frac[n];
  var u = vec4<f32>(0.0);
  for (var a = 0; a < 3; a++) {
    let hiC = clamp(c, vec3<i32>(0), NN() - 1);
    let loC = clamp(c - axisE(a), vec3<i32>(0), NN() - 1);
    let pf = 0.5 * (phi[nidx(hiC)] + phi[nidx(loC)]);
    let ws = acc[n * 8u + 3u + u32(a)];
    var v = u0[a];
    if (pf >= -COMB_R * h && f32(ws) > 1e-4 * SCALE) { v = f32(acc[n * 8u + u32(a)]) / f32(ws); }
    if (fr[a] <= 0.0) { v = 0.0; }
    u[a] = v;
  }
  velOld[n] = u;
  if (fr.y > 0.0) { u.y -= P.tm.w * P.tm.x; }
  velOut[n] = u;
}`);

  // 7 + 8a. divergence with face fractions and the density drift term, and the pressure matrix row:
  //         ghost-fluid free surface (θ ≥ 0.02), Neumann solids through the face fractions.
  def("divCoef", "grid", [["vel", VEC4, "r"], ["phi", F32, "r"], ["frac", VEC4, "r"], ["acc", I32, "r"], ["p", F32, "rw"], ["coefA", VEC4, "rw"], ["coefB", VEC4, "rw"]],
    FLUID + NB6 + GRID_MAIN + /* wgsl */`
  if (!isFluid(c)) { coefA[n] = vec4<f32>(0.0); coefB[n] = vec4<f32>(0.0); p[n] = 0.0; return; }
  let h = HH();
  let fr = frac[n];
  let nx = nidx(c + vec3<i32>(1, 0, 0)); let ny = nidx(c + vec3<i32>(0, 1, 0)); let nz = nidx(c + vec3<i32>(0, 0, 1));
  var a = array<f32, 6>(fr.x, frac[nx].x, fr.y, frac[ny].y, fr.z, frac[nz].z);
  let u = vel[n];
  var div = (a[1] * vel[nx].x - a[0] * u.x + a[3] * vel[ny].y - a[2] * u.y + a[5] * vel[nz].z - a[4] * u.z) / h;
  let rho = f32(acc[n * 8u + 7u]) / (f32(P.it.z) * max(fr.w, 0.25));
  div -= P.ph.z / P.tm.x * clamp(rho - 1.0 - P.ph.w, 0.0, 1.0);   // only real clumps: see NOTES-2a (the plan's form pumped volume)
  let phc = phi[n];
  var co = array<f32, 6>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var diag = 0.0;
  for (var f = 0; f < 6; f++) {
    if (a[f] <= 0.0) { continue; }
    let cc = c + NB[f];
    if (!inCell(cc)) { continue; }
    let k = nidx(cc);
    if (frac[k].w <= 0.0) { continue; }
    let pn = phi[k];
    if (pn < 0.0) { co[f] = a[f]; diag += a[f]; }
    else { diag += a[f] / clamp(phc / (phc - pn), 0.02, 1.0); }
  }
  if (diag < 1e-6) { coefA[n] = vec4<f32>(0.0); coefB[n] = vec4<f32>(0.0); p[n] = 0.0; return; }
  coefA[n] = vec4<f32>(co[0], co[1], co[2], co[3]);
  coefB[n] = vec4<f32>(co[4], co[5], 1.0 / diag, -h * div);
}`);

  // 8b. red-black SOR half sweep. p here is p·dt/(ρh), in m/s.
  def("sor", "grid", [["p", F32, "rw"], ["coefA", VEC4, "r"], ["coefB", VEC4, "r"]], /* wgsl */`
override PARITY: u32 = 0u;
` + GRID_MAIN + /* wgsl */`
  if ((u32(c.x + c.y + c.z) & 1u) != PARITY) { return; }
  let cb = coefB[n];
  if (cb.z == 0.0) { return; }
  let ca = coefA[n];
  let sx = 1u; let sy = P.dims.x + 1u; let sz = sy * (P.dims.y + 1u);
  var s = cb.w;
  if (ca.x != 0.0) { s += ca.x * p[n - sx]; }
  if (ca.y != 0.0) { s += ca.y * p[n + sx]; }
  if (ca.z != 0.0) { s += ca.z * p[n - sy]; }
  if (ca.w != 0.0) { s += ca.w * p[n + sy]; }
  if (cb.x != 0.0) { s += cb.x * p[n - sz]; }
  if (cb.y != 0.0) { s += cb.y * p[n + sz]; }
  let old = p[n];
  p[n] = old + P.ph.y * (s * cb.z - old);
}`);

  // 9a. projection with the same θ on the surface faces; marks the faces it set (valid mask in .w)
  def("project", "grid", [["vel", VEC4, "rw"], ["p", F32, "r"], ["phi", F32, "r"], ["frac", VEC4, "r"]], FLUID + GRID_MAIN + /* wgsl */`
  var u = vel[n];
  let fr = frac[n];
  var mask = 0u;
  for (var a = 0; a < 3; a++) {
    if (fr[a] <= 0.0) { u[a] = 0.0; continue; }
    let R = c; let L = c - axisE(a);
    let fR = isFluid(R); let fL = isFluid(L);
    if (!fR && !fL) { continue; }
    var grad = 0.0;
    if (fR && fL) { grad = p[nidx(R)] - p[nidx(L)]; }
    else if (fL) { let pl = phi[nidx(L)]; var pr = PHI_MAX * HH(); if (inCell(R)) { pr = max(phi[nidx(R)], 0.0); } grad = -p[nidx(L)] / clamp(pl / (pl - pr), 0.02, 1.0); }
    else { let pr = phi[nidx(R)]; var pl = PHI_MAX * HH(); if (inCell(L)) { pl = max(phi[nidx(L)], 0.0); } grad = p[nidx(R)] / clamp(pr / (pr - pl), 0.02, 1.0); }
    u[a] -= grad;
    mask |= (1u << u32(a));
  }
  u.w = f32(mask);
  vel[n] = u;
}`);

  // 9b. extrapolate velocity into the air, one layer per pass (4 passes). The last pass zeroes what was never
  //     reached and re-applies the solid condition.
  def("extrap", "grid", [["velIn", VEC4, "r"], ["frac", VEC4, "r"], ["velOut", VEC4, "rw"]], NB6 + /* wgsl */`
override LAST: u32 = 0u;
` + GRID_MAIN + /* wgsl */`
  var u = velIn[n];
  let mask = u32(u.w);
  var om = mask;
  let fr = frac[n];
  for (var a = 0; a < 3; a++) {
    let bit = 1u << u32(a);
    let hi = NN() - select(vec3<i32>(1), vec3<i32>(0), axisIs(a));
    if (any(c > hi)) { u[a] = 0.0; continue; }
    if ((mask & bit) == 0u) {
      var s = 0.0; var w = 0.0;
      for (var f = 0; f < 6; f++) {
        let cc = c + NB[f];
        if (any(cc < vec3<i32>(0)) || any(cc > hi)) { continue; }
        let v = velIn[nidx(cc)];
        if ((u32(v.w) & bit) != 0u) { s += v[a]; w += 1.0; }
      }
      if (w > 0.0) { u[a] = s / w; om |= bit; }
      else if (LAST == 1u) { u[a] = 0.0; }
    }
    if (LAST == 1u && fr[a] <= 0.0) { u[a] = 0.0; }
  }
  u.w = f32(om);
  velOut[n] = u;
}`);

  // 10. G2P: u_p ← α(u_p + u − u_old) + (1 − α)u. Foam flag: near the surface and fast against the grid.
  def("g2p", "part", [["parts", PART, "rw"], ["vel", VEC4, "r"], ["velOld", VEC4, "r"], ["phi", F32, "r"], ["cnt", U32, "r"], ["stats", AU32, "rw"]],
    SAMPLE_VEL("vel") + SAMPLE_VEL("velOld") + SAMPLE_PHI("phi") + PART_MAIN + /* wgsl */`
  var p = parts[i];
  let spray = (p.flags & 1u) != 0u;
  if (!spray) {
    let g = toGrid(p.pos);
    let ph = phi_phi(g);
    if (ph <= 0.0) {
      let un = vel_vel(g);
      let uo = vel_velOld(g);
      let rel = length(p.vel - uo);
      let al = P.tm.z;
      p.vel = al * (p.vel + un - uo) + (1.0 - al) * un;
      if (abs(ph) < HH() && rel > 0.3 * P.ph.x && (p.flags & 2u) == 0u) { p.flags = 2u; p.age = 0.0; }
      parts[i] = p;
    }
  }
  let sp = length(p.vel);
  if (sp == sp) { atomicMax(&stats[3], u32(min(sp, 1000.0) * 65536.0)); } else { atomicAdd(&stats[7], 1u); }
  if (spray) { atomicAdd(&stats[4], 1u); }
  if ((p.flags & 2u) != 0u) { atomicAdd(&stats[5], 1u); }
}`);

  // 11a. delete (deeper than R + 0.5h, dead spray, NaN) and compact by atomic append
  //      Cells holding more than 1.5 × the rest count lose the excess at random (resampling only ever adds, so
  //      without this the band's density creeps up and clumps form).
  def("compact", "part", [["parts", PART, "r"], ["partsOut", PART, "rw"], ["phi", F32, "r"], ["cnt", U32, "r"], ["ncnt", AU32, "rw"], ["acc", I32, "r"]],
    SAMPLE_PHI("phi") + PART_MAIN + /* wgsl */`
  let p = parts[i];
  let spray = (p.flags & 1u) != 0u;
  if (any(p.pos != p.pos) || any(p.vel != p.vel)) { return; }
  if (spray && p.age > 3.0) { return; }
  if (!spray && phi_phi(toGrid(p.pos)) < -(BAND_R + 0.5) * HH()) { return; }
  let ci = vec3<i32>(floor(toGrid(p.pos)));
  if (!spray && inCell(ci)) {
    let have = f32(acc[nidx(ci) * 8u + 7u]);
    let cap = 1.5 * f32(P.it.z);
    if (have > cap) {
      // hashed from the particle's position, not its index: the append order is not deterministic, the position is
      let hp = pcg(bitcast<u32>(p.pos.x) ^ pcg(bitcast<u32>(p.pos.y) ^ pcg(bitcast<u32>(p.pos.z) ^ pcg(P.it.x + 17u))));
      let r = f32(hp >> 8u) / 16777216.0;
      if (r < (have - cap) / have) { return; }
    }
  }
  let j = atomicAdd(&ncnt[0], 1u);
  if (j < P.dims.w) { partsOut[j] = p; }
}`);

  // 11b. resample: cells with -R ≤ φ ≤ -h and fewer than 8 particles get the missing ones at hashed-jitter
  //      positions (one per eighth of the cell), with the grid velocity. A new particle is only placed where
  //      φ at its own position is ≤ -(r_p + 0.2h): its sphere must stay under the surface, or seeding lifts
  //      the surface, the lifted surface asks for more seeds, and the volume ratchets up.
  def("seed", "grid", [["partsOut", PART, "rw"], ["acc", I32, "r"], ["phi", F32, "r"], ["vel", VEC4, "r"], ["frac", VEC4, "r"], ["ncnt", AU32, "rw"]],
    SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + /* wgsl */`
fn seedPos(c: vec3<i32>, slot: u32, s: ptr<function, u32>) -> vec3<f32> {
  let sub = vec3<f32>(corner(i32(slot & 7u)));
  *s = pcg(*s); let r1 = f32(*s >> 8u) / 16777216.0;
  *s = pcg(*s); let r2 = f32(*s >> 8u) / 16777216.0;
  *s = pcg(*s); let r3 = f32(*s >> 8u) / 16777216.0;
  var x = P.org.xyz + (vec3<f32>(c) + 0.5 * (sub + vec3<f32>(r1, r2, r3))) * HH();
  x.y = max(x.y, bedY(x.x, x.z) + (0.05 + 0.3 * r2) * HH());
  return x;
}
` + GRID_MAIN + /* wgsl */`
  if (!inCell(c)) { return; }
  let h = HH();
  let fr = frac[n];
  if (fr.w <= 0.0) { return; }
  let ph = phi[n];
  if (ph > -h || ph < -BAND_R * h) { return; }
  let have = u32(acc[n * 8u + 7u]);
  let want = u32(round(f32(P.it.z) * fr.w));
  if (have >= want) { return; }
  let need = want - have;
  let s0 = pcg(n ^ pcg(P.it.x + P.it.y * 7919u));
  let slot0 = s0 & 7u;
  var s = s0;
  var okMask = 0u; var ok = 0u;
  for (var m = 0u; m < need; m++) {
    let x = seedPos(c, slot0 + m, &s);
    if (phi_phi(toGrid(x)) <= -(RP + 0.2) * h) { okMask |= (1u << m); ok++; }
  }
  if (ok == 0u) { return; }
  var j = atomicAdd(&ncnt[0], ok);
  s = s0;
  for (var m = 0u; m < need; m++) {
    let x = seedPos(c, slot0 + m, &s);
    if ((okMask & (1u << m)) == 0u) { continue; }
    if (j >= P.dims.w) { break; }
    var q: Particle;
    q.pos = x; q.flags = 0u; q.vel = vel_vel(toGrid(x)); q.age = 0.0;
    partsOut[j] = q;
    j++;
  }
}`);

  // 11c. the new count → the count buffer, the indirect dispatch and the particle draw arguments
  def("finalize", "one", [["ncnt", AU32, "rw"], ["cnt", U32, "rw"], ["indirect", U32, "rw"], ["stats", AU32, "rw"]], /* wgsl */`
@compute @workgroup_size(1) fn main() {
  let nc = min(atomicLoad(&ncnt[0]), P.dims.w);
  atomicStore(&ncnt[0], 0u);
  cnt[0] = nc;
  indirect[0] = (nc + 255u) / 256u; indirect[1] = 1u; indirect[2] = 1u; indirect[3] = 0u;
  indirect[4] = 6u; indirect[5] = nc; indirect[6] = 0u; indirect[7] = 0u;
  atomicStore(&stats[6], nc);
}`);

  // stats: liquid volume (smoothed Heaviside × open fraction), fluid cells, pressure residual L∞ (as divergence, 1/s)
  def("stats", "grid", [["phi", F32, "r"], ["frac", VEC4, "r"], ["p", F32, "r"], ["coefA", VEC4, "r"], ["coefB", VEC4, "r"], ["stats", AU32, "rw"]],
    GRID_MAIN + /* wgsl */`
  if (!inCell(c)) { return; }
  let fr = frac[n];
  if (fr.w <= 0.0) { return; }
  let ph = phi[n];
  let x = cellPos(c);
  var f = select(0.0, 1.0, ph < 0.0);                  // cut cell with its centre under the bed: wet or dry
  if (x.y >= bedY(x.x, x.z)) { f = clamp(0.5 - ph / HH(), 0.0, 1.0); }
  if (f > 0.0) { atomicAdd(&stats[0], u32(round(f * fr.w * 1024.0))); }
  let cb = coefB[n];
  if (cb.z == 0.0) { return; }
  atomicAdd(&stats[1], 1u);
  let ca = coefA[n];
  let sx = 1u; let sy = P.dims.x + 1u; let sz = sy * (P.dims.y + 1u);
  var s = cb.w - p[n] / cb.z;
  if (ca.x != 0.0) { s += ca.x * p[n - sx]; }
  if (ca.y != 0.0) { s += ca.y * p[n + sx]; }
  if (ca.z != 0.0) { s += ca.z * p[n - sy]; }
  if (ca.w != 0.0) { s += ca.w * p[n + sy]; }
  if (cb.x != 0.0) { s += cb.x * p[n - sz]; }
  if (cb.y != 0.0) { s += cb.y * p[n + sz]; }
  let res = abs(s) / HH();
  if (res == res) { atomicMax(&stats[2], u32(min(res, 4000.0) * 1.0e6)); } else { atomicAdd(&stats[7], 1u); }
}`);

  return K;
}
