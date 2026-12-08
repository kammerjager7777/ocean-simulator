// v0.14 #131 FLIP: the WGSL kernels of the Narrow Band FLIP step (PLAN.md "NB-FLIP step" 1-11), as JS template
// strings. Each kernel lists its bindings ([name, wgsl type, access]); binding 0 is always the uniform block.
// Every kernel has at most 8 storage buffers; velocity is packed as vec4 (u, v, w at the low faces of a node,
// .w = valid mask) and the P2G accumulators as 8 i32 per node, so nothing needs more.
//
// Node arrays: (nx+1)(ny+1)(nz+1), index i + (nx+1)(j + (ny+1)k). Cell (i,j,k) data sits at its low node.
// u at (i, j+½, k+½), v at (i+½, j, k+½), w at (i+½, j+½, k); φ, p at the cell centre.

export const PARTICLE_BYTES = 32;
// (step 4) diffuse particles of a live box (spray, foam, bubbles; Ihmsen et al. 2012): a ring of DCAP, two vec4 each:
// (position in the track frame, life s; velocity, kind: 1 spray, 2 foam, 3 bubble). life <= 0: free.
export const DCAP = 65536;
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
  bx: vec4<f32>,     // live box (2b): 1 = open x/z walls, fade weight (0..1), ghost cells, relaxation zone cells
  tk: vec4<f32>,     // live box: track textures' origin x, z, texels per metre, grid shift along the track (cells)
  vc: vec4<f32>,     // volume control: divergence target (1/s); stats margin (cells off the x/z walls); 1 = free-slip side walls;
                     // (brief 11) the crest hold's rate (1/s, 0: none)
  nb: vec4<f32>,     // live box, its neighbours along the crest (tiles of one stretch): this cell row k is row k + nb.x of the
                     // low-z neighbour, k + nb.y of the high-z one; nb.z, nb.w: 1 when there is one
  df: vec4<f32>,     // live box (step 4): diffuse emission gain (0: none); end taper zone, cells; its rate at the wall, 1/s;
                     // the wave-crest potential's speed threshold, in wave speeds
  ex: vec4<f32>,     // live box (step 5): 1 = the ocean target is carried on at the wave speed between its reads; the time of the last
                     // read; foam only from impacts of this many g (0: step 4's flags); 1 = the bottom row of cells reaches down to the bed
  ms: vec4<f32>,     // (brief 12, #157) live box: mist from the wave crest, x its spray rate (0: none); (brief 14) radiating end zones (0, 1 seaward, 2 both); 0; 0
};
@group(0) @binding(0) var<uniform> P: Params;
struct Particle { pos: vec3<f32>, flags: u32, vel: vec3<f32>, age: f32 };  // 32 B; flags bit0 spray, bit1 foam, bit2 dead (left a live box), bit3 has fallen (step 5), bits 8-15 age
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

// 2b: the bed of a live box, sampled per column of its track (a strip of the island's bed along the wave's heading,
// one texel a grid column, fixed in space while the box's grid moves along it). Bilinear, by textureLoad.
export const BOX_BED_WGSL = /* wgsl */`
fn trackTexel(t: texture_2d<f32>, i: vec2<i32>) -> vec4<f32> { let d = vec2<i32>(textureDimensions(t)); return textureLoad(t, clamp(i, vec2<i32>(0), d - 1), 0); }
fn bedY(x: f32, z: f32) -> f32 {
  let g = (vec2<f32>(x, z) - P.tk.xy) * P.tk.z - 0.5;
  let b = floor(g); let f = g - b; let i = vec2<i32>(b);
  return mix(mix(trackTexel(bedTex, i).x, trackTexel(bedTex, i + vec2<i32>(1, 0)).x, f.x),
             mix(trackTexel(bedTex, i + vec2<i32>(0, 1)).x, trackTexel(bedTex, i + vec2<i32>(1, 1)).x, f.x), f.y);
}
fn bedN(x: f32, z: f32) -> vec3<f32> { let e = 0.5 / P.tk.z; return normalize(vec3<f32>(bedY(x - e, z) - bedY(x + e, z), 2.0 * e, bedY(x, z - e) - bedY(x, z + e))); }
`;
// 2b: the ocean's values a live box is driven to at its four vertical faces (PLAN.md "Ocean-driven boundaries").
// tgt: one texel a track column: (η at its probe time, ∂η/∂t, the probe's sim time, 1 once probed).
// zoneW: 1 in the ghost cells (bx.z of them) and outside the box, (1 − s)² over the bx.w cells inside them, at
// least the fade weight everywhere. tgtVel: the tank's seeding form, u = c η / (h_d + η) along the heading,
// v = ∂η/∂t (y − bed) / (h_d + η); nothing where the still water is under 0.1 m (the swash).
const ZONE = /* wgsl */`
const ZONE_IN: i32 = 7;   // (brief 14) the first column clear of the end zones (ghost 2 + zone 4), plus one
fn zoneD(d: f32) -> f32 {
  if (d < P.bx.z) { return 1.0; }
  let s = clamp((d - P.bx.z + 0.5) / P.bx.w, 0.0, 1.0);
  return (1.0 - s) * (1.0 - s);
}
// the ocean's weight. A side (z) wall with a neighbouring box behind it is not the ocean's: sideW.
fn zoneW(i: i32, k: i32) -> f32 {
  let n = NN();
  // vc.z = 1: the side (z) walls are not driven: closed and free-slip, the wave runs along the crest up to them
  let side = P.vc.z < 0.5;
  if (i < 0 || i >= n.x) { return 1.0; }
  var d = f32(min(i, n.x - 1 - i));
  if (side && P.nb.z < 0.5) { if (k < 0) { return 1.0; } d = min(d, f32(k)); }
  if (side && P.nb.w < 0.5) { if (k >= n.z) { return 1.0; } d = min(d, f32(n.z - 1 - k)); }
  return max(zoneD(d), P.bx.y);
}
// the neighbouring boxes' weights in cell row k: (the low-z one's, the high-z one's)
fn sideW(k: i32) -> vec2<f32> {
  var o = vec2<f32>(0.0);
  if (P.nb.z > 0.5) { o.x = zoneD(f32(k)); }
  if (P.nb.w > 0.5) { o.y = zoneD(f32(NN().z - 1 - k)); }
  return o;
}
// the neighbour's node for this box's node c (the same columns and levels: the tiles of a stretch share one frame)
fn nbNode(c: vec3<i32>, off: f32, len: u32) -> u32 {
  let n = NN();
  let k = max(c.z + i32(off), 0);
  return min(u32(c.x + (n.x + 1) * (c.y + (n.y + 1) * k)), len - 1u);
}
// (step 4) the end zones along the crest (the last df.y cells before a side wall with no neighbour): the velocity is
// drawn to the ocean's at a rate that falls from df.z at the wall to 0 at the zone's inner end, so the wave there
// loses its overturning and the lip's height ramps down toward the box's ends. → the weight for one pass.
fn taperW(k: i32) -> f32 {
  if (P.df.y <= 0.0) { return 0.0; }
  var d = 1.0e9;
  if (P.nb.z < 0.5) { d = min(d, f32(k)); }
  if (P.nb.w < 0.5) { d = min(d, f32(NN().z - 1 - k)); }
  let s = clamp(1.0 - d / P.df.y, 0.0, 1.0);
  return clamp(P.df.z * P.tm.x * s * s, 0.0, 1.0);
}
struct Tgt { eta: f32, etat: f32, ok: bool };
fn tgtAt(i: i32, k: i32) -> Tgt {
  let n = NN();
  let t = trackTexel(tgt, vec2<i32>(clamp(i, 0, n.x - 1) + i32(P.tk.w), clamp(k, 0, n.z - 1)));
  var o: Tgt;
  o.ok = t.w > 0.5; o.etat = t.y; o.eta = t.x + t.y * clamp(P.tm.y - t.z, -0.1, 0.3);
  if (P.ex.x > 0.5) {
    // (step 5) between two reads of the sea the target is the last read's wave carried on at the wave speed, not each
    // column's own straight line in time: a steep face moves 3 to 4 columns in a 0.08 s sea step. Only the columns of
    // the last read count (the same time stamp); the box has moved on by about as many columns as the wave.
    let kk = clamp(k, 0, n.z - 1);
    let x = f32(clamp(i, 0, n.x - 1)) + P.tk.w - P.ph.x * clamp(P.tm.y - P.ex.y, 0.0, 0.6) / HH();
    let a = i32(floor(x)); let f = x - f32(a);
    let A = trackTexel(tgt, vec2<i32>(a, kk)); let B = trackTexel(tgt, vec2<i32>(a + 1, kk));
    let okA = a >= 0 && A.w > 0.5 && abs(A.z - P.ex.y) < 1.0e-3; let okB = B.w > 0.5 && abs(B.z - P.ex.y) < 1.0e-3;
    if (okA && okB) { o.ok = true; o.eta = mix(A.x, B.x, f); o.etat = mix(A.y, B.y, f); }
    else if (okA) { o.ok = true; o.eta = A.x; o.etat = A.y; }
    else if (okB) { o.ok = true; o.eta = B.x; o.etat = B.y; }
  }
  return o;
}
fn tgtVel(T: Tgt, x: f32, z: f32, y: f32) -> vec3<f32> {
  var yb = bedY(x, z);
  if (P.ex.w < 0.5) { yb = max(yb, P.org.y); }   // (the box's floor where the bed is deeper: the column the box has; step 5, tall bottom cells: the bed)
  let hd = max(-yb, 0.0);
  let col = max(hd + T.eta, 0.3);
  let wet = smoothstep(0.1, 0.5, hd);
  // (c is the box's own column's: sqrt(g (h_d + η)); the stations' c is the speed at the break depth only)
  return vec3<f32>(sqrt(9.81 * col) * T.eta / col * wet, T.etat * clamp((y - yb) / col, 0.0, 1.2) * wet, 0.0);
}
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
// box: the kernels of a live box (2b). Its bed is a texture (bedTex, bound in every kernel after the buffers), its
// x/z walls are open, and it has four more kernels: relax, relaxP, shift, fracK. Without it: the tank's, as in 2a.
// (brief 26 stage 2, #161) ?foam=1: the splash-up. Trapped air (in water that has been through the jet's impact, the
// impact rows) rolls 2.6 x instead of 1.5 x, so the second plume throws spray and foam. Box only; off: the same text.
const FOAM_SPLASH = typeof location !== "undefined" && new URLSearchParams(location.search).get("foam") !== "0" && new URLSearchParams(location.search).get("foamtail") === "1";   // (brief 27: ?foamtail=1 only)
export function flipKernels(bedWgsl, { box = false } = {}) {
  const K = {};
  const BOX = !!box;
  const def = (name, kind, binds0, body) => {
    const binds = BOX ? [...binds0, ["bedTex", "texture_2d<f32>", "tex"]] : binds0;
    const decl = binds.map(([v, type, acc], i) => (acc === "tex" ? `@group(0) @binding(${i + 1}) var ${v}: ${type};`
      : `@group(0) @binding(${i + 1}) var<storage, ${acc === "rw" ? "read_write" : "read"}> ${v}: ${type};`)).join("\n");
    K[name] = { name, kind, binds, code: flipPrelude(bedWgsl) + decl + "\n" + body };
  };

  // 1. particles: RK2 through the grid velocity; airborne (φ > 0) and spray particles fly ballistic; clamp
  //    into the box; push out of the bed along +y. Spray flag: φ > 1.5h and speed > 0.5c. Re-entry → foam.
  def("advectP", "part", [["parts", PART, "rw"], ["vel", VEC4, "r"], ["phi", F32, "r"], ["cnt", U32, "r"]],
    SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + PART_MAIN + /* wgsl */`
  var p = parts[i];
  if ((p.flags & 4u) != 0u) { return; }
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
${BOX ? `    // (step 3) a fast drop: water under two cells away on every side is air. It flies free as spray from here (p2g
    // leaves spray out, so it is off the mesh) and is foam again where it lands. The old test above (1.5 h outside
    // the level set) never fired in a live box: 0 spray particles in every run of steps 2b and 3.
    if (ph > -1.2 * h && length(p.vel) > 0.25 * P.ph.x) {   // (step 4: 0.25 c, was 0.6: the small blobs the mesh leaves out are spray too)
      if (phi_phi(g + vec3<f32>(0.0, 2.0, 0.0)) > 0.0 && phi_phi(g - vec3<f32>(0.0, 2.0, 0.0)) > 0.0 && phi_phi(g + vec3<f32>(2.0, 0.0, 0.0)) > 0.0 &&
          phi_phi(g - vec3<f32>(2.0, 0.0, 0.0)) > 0.0 && phi_phi(g + vec3<f32>(0.0, 0.0, 2.0)) > 0.0 && phi_phi(g - vec3<f32>(0.0, 0.0, 2.0)) > 0.0) {
        spray = true; foam = false; p.age = 0.0;
      }
    }
` : ""}  }
  if (foam) { p.age += dt; if (p.age > 5.0) { foam = false; p.age = 0.0; } }
  // box walls
  let lo = P.org.xyz + 0.02 * h;
  let hi = P.org.xyz + (vec3<f32>(NN()) - 0.02) * h;
  var dead = false;
${BOX ? "  if (p.pos.x < lo.x || p.pos.x > hi.x || p.pos.z < lo.z || p.pos.z > hi.z) { dead = true; }   // through an open wall: gone\n" : ""}  let q = clamp(p.pos, lo, hi);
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
  p.flags = select(0u, 1u, spray) | select(0u, 2u, foam) | select(0u, 4u, dead) | (p.flags & 8u) | (ageBits << 8u);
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
  if ((p.flags & 5u) != 0u) { return; }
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
  div -= P.vc.x;                                                    // volume control (Kim et al. 2007): the divergence asked for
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
    if (c[a] == 0 || c[a] == NN()[a]) { mask |= (1u << u32(a)); continue; }   // an open wall of a live box: its velocity is given (relax)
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
  // (step 5) above the three mask bits: the cell's pressure in cells of still-water head (p / (g dt), sixteenths), for g2p's
  // impact test; extrap carries it along
  var head = 0u;
  if (isFluid(c)) { head = u32(clamp(p[n] / (P.tm.w * max(P.tm.x, 1.0e-5)) * 16.0, 0.0, 65535.0)); }
  u.w = f32(mask | (head << 3u));
  vel[n] = u;
}`);

  // 9b. extrapolate velocity into the air, one layer per pass (4 passes). The last pass zeroes what was never
  //     reached and re-applies the solid condition.
  def("extrap", "grid", [["velIn", VEC4, "r"], ["frac", VEC4, "r"], ["velOut", VEC4, "rw"]], NB6 + /* wgsl */`
override LAST: u32 = 0u;
` + GRID_MAIN + /* wgsl */`
  var u = velIn[n];
  let wb = u32(u.w);
  let mask = wb & 7u;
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
  u.w = f32(om | (wb & 0xfffffff8u));
  velOut[n] = u;
}`);

  // 10. G2P: u_p ← α(u_p + u − u_old) + (1 − α)u. Foam flag: near the surface and fast against the grid.
  def("g2p", "part", [["parts", PART, "rw"], ["vel", VEC4, "r"], ["velOld", VEC4, "r"], ["phi", F32, "r"], ["cnt", U32, "r"], ["stats", AU32, "rw"],
    ...(BOX ? [["dparts", VEC4, "rw"], ["dcnt", AU32, "rw"]] : [])],
    SAMPLE_VEL("vel") + SAMPLE_VEL("velOld") + SAMPLE_PHI("phi") + PART_MAIN + /* wgsl */`
  var p = parts[i];
  if ((p.flags & 4u) != 0u) { return; }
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
      if (P.ex.z > 0.0) {
        // (step 5) Foam only from impact: the pressure in the particle's cell over the still-water pressure at its depth
        // (project leaves the cell's pressure, in cells of still-water head, in the velocity's fourth number). That is the
        // water's acceleration against free fall, in g: 0 in a falling lip (no pressure in it), 1 at rest, 4 to 6 round a
        // barrel's wall (c^2 / R), tens where a jet lands or the bore's front folds. Off the relaxation zones.
        let nn = NN(); let mg = i32(P.vc.y);
        let cg = clamp(vec3<i32>(floor(g)), vec3<i32>(0), nn - 1);
        let inner = cg.x >= mg && cg.x < nn.x - mg && cg.z >= mg && cg.z < nn.z - mg;
        let head = f32(u32(vel[nidx(cg)].w) >> 3u) / 16.0;
        let imp = head / max(-ph / HH(), 0.5);
        // (proof review) ... and only of water that has fallen first: bit 3 marks a particle that was near the surface with next
        // to no pressure under it and going down faster than 1 m/s (the thrown lip, the bore's tumbling front). The water
        // behind the crest that the back zone's ocean target squeezes never fell: it whitened the whole crest (p5-proof 8.25).
        // (second review) ... until the lip of its part of the crest has landed: from then on (rows lo..hi, from the box's
        // read-back, packed with the threshold) the breaking crest whitens from the pressure alone, as in the first proof.
        let ez = u32(P.ex.z); let G = f32(ez & 63u);
        let landed = cg.z >= i32((ez >> 6u) & 511u) * 2 && cg.z <= i32(ez >> 15u) * 2;
        if (inner && ph > -1.5 * HH() && imp < 0.3 && un.y < -1.0) { p.flags = p.flags | 8u; }
        if (inner && ph > -1.5 * HH() && imp > G && (landed || (p.flags & 8u) != 0u) && (p.flags & 2u) == 0u) { p.flags = p.flags | 2u; p.age = 0.0; }
      } else if (abs(ph) < HH() && rel > 0.3 * P.ph.x && (p.flags & 2u) == 0u) { p.flags = 2u; p.age = 0.0; }
${BOX ? `      // (step 4) Diffuse particles after Ihmsen et al. 2012, from the water near the surface. Potentials: trapped air
      // (the particle's speed against the grid's: what FLIP keeps of the turbulence), wave crest (fast water moving
      // out along the surface normal: the lip's edge), both scaled by the kinetic energy. A crest particle is also
      // marked as foam: the mesh's aeration is counted from the foam particles (flipSurface.js pick).
      if (P.df.x > 0.0 && ph > -1.5 * HH()) {
        let c0 = max(P.ph.x, 0.5);
        let sp = length(p.vel);
        let ek = clamp((sp * sp - 0.36 * c0 * c0) / (1.2 * c0 * c0), 0.0, 1.0);
        var ita = clamp((rel - 0.12 * c0) / (0.5 * c0), 0.0, 1.0);
        var cw = 1.0;
        if (P.ex.z > 0.0) { ita *= select(0.0, 1.0, (p.flags & 2u) != 0u); cw = 0.25; }   // (step 5: trapped air only in water that has been through an impact; a quarter of the crest's spray)
        let gn = vec3<f32>(phi_phi(g + vec3<f32>(1.0, 0.0, 0.0)) - phi_phi(g - vec3<f32>(1.0, 0.0, 0.0)),
                           phi_phi(g + vec3<f32>(0.0, 1.0, 0.0)) - phi_phi(g - vec3<f32>(0.0, 1.0, 0.0)),
                           phi_phi(g + vec3<f32>(0.0, 0.0, 1.0)) - phi_phi(g - vec3<f32>(0.0, 0.0, 1.0)));
        let gl = length(gn);
        var iwc = 0.0;
        if (gl > 1.0e-6 && sp > 1.0e-3) { iwc = smoothstep(0.5, 0.9, dot(p.vel, gn) / (sp * gl)) * smoothstep(0.85 * abs(P.df.w), 1.15 * abs(P.df.w), sp / c0); }
        if (P.df.w > 0.0 && iwc > 0.5 && (p.flags & 2u) == 0u) { p.flags = 2u; p.age = 0.0; }   // (df.w < 0, ?fliplipfoam=0: the lip stays clear water until it lands)
        let rate = P.df.x * ek * (${box && FOAM_SPLASH ? "2.6" : "1.5"} * ita + cw * iwc);
        var s = pcg(i ^ pcg(P.it.x * 9781u + 77u));
        if (f32(s >> 8u) / 16777216.0 < rate * P.tm.x) {
          s = pcg(s); let r1 = f32(s >> 8u) / 16777216.0;
          s = pcg(s); let r2 = f32(s >> 8u) / 16777216.0;
          s = pcg(s); let r3 = f32(s >> 8u) / 16777216.0;
          let jit = vec3<f32>(r1, r2, r3) - 0.5;
          let j = atomicAdd(&dcnt[0], 1u) % ${DCAP}u;
          // thrown out along the surface normal (round 1: started in the water with the water's velocity, nearly all of
          // them stayed foam and bubbles: 30 to 300 spray of 4 000 to 12 000)
          var nrm = vec3<f32>(0.0, 1.0, 0.0);
          if (gl > 1.0e-6) { nrm = gn / gl; }
          dparts[j * 2u] = vec4<f32>(p.pos + jit * HH() + (0.4 + 1.2 * r3) * HH() * nrm, 1.2 + 1.6 * r1);
          dparts[j * 2u + 1u] = vec4<f32>(p.vel + 0.3 * sp * jit + (0.15 + 0.45 * r2) * sp * nrm + vec3<f32>(0.0, 0.15 * sp * r3, 0.0), 0.0);
        }
        // (brief 12, #157) ?flipmist=k: fine mist off the same wave crest, a second roll at k x the crest's spray rate. A mist
        // particle starts just off the surface with the water's velocity and a small spread along the normal; its kind
        // carries +10 (the diffuse kernel gives it strong drag and kills it where it meets water; it is drawn small)
        if (P.ms.x > 0.0 && iwc > 0.0) {
          var sm = pcg(i ^ pcg(P.it.x * 7919u + 1301u));
          if (f32(sm >> 8u) / 16777216.0 < P.df.x * ek * cw * iwc * P.ms.x * P.tm.x) {
            sm = pcg(sm); let m1 = f32(sm >> 8u) / 16777216.0;
            sm = pcg(sm); let m2 = f32(sm >> 8u) / 16777216.0;
            sm = pcg(sm); let m3 = f32(sm >> 8u) / 16777216.0;
            let mj = vec3<f32>(m1, m2, m3) - 0.5;
            let jm = atomicAdd(&dcnt[0], 1u) % ${DCAP}u;
            var nm = vec3<f32>(0.0, 1.0, 0.0);
            if (gl > 1.0e-6) { nm = gn / gl; }
            dparts[jm * 2u] = vec4<f32>(p.pos + mj * HH() + (0.3 + 0.4 * m3) * HH() * nm, 0.5 + 0.8 * m1);
            dparts[jm * 2u + 1u] = vec4<f32>(p.vel + 0.15 * sp * mj + (0.05 + 0.2 * m2) * sp * nm, 10.0);
          }
        }
      }
` : ""}      parts[i] = p;
    }
  }
  let sp = length(p.vel);
  // (a live box: spray flies free and does not set the step)
  if (sp == sp) { if (!(spray && P.bx.x > 0.5)) { atomicMax(&stats[3], u32(min(sp, 1000.0) * 65536.0)); } } else { atomicAdd(&stats[7], 1u); }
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
  if ((p.flags & 4u) != 0u) { return; }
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
  let want = u32(round(f32(P.it.z) * min(fr.w, 1.0)));   // (a tall bottom cell holds more than one cell's water: step 5)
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
  // the same volume two more ways (brief 2b): a smoothed Heaviside of φ, ε = 1.5h (stats[8]), and the plain count
  // of cells with φ < 0 (stats[9]). In a live box only the cells off the relaxation zones are counted (vc.y).
  let mg = i32(P.vc.y);
  let inner = mg <= 0 || (c.x >= mg && c.x < NN().x - mg && c.z >= mg && c.z < NN().z - mg);
  if (inner) {
    if (f > 0.0) { atomicAdd(&stats[0], u32(round(f * fr.w * 1024.0))); }
    var fs = f;
    if (x.y >= bedY(x.x, x.z)) { let xe = clamp(-ph / (1.5 * HH()), -1.0, 1.0); fs = 0.5 * (1.0 + xe + sin(3.14159265 * xe) / 3.14159265); }
    if (fs > 0.0) { atomicAdd(&stats[8], u32(round(fs * fr.w * 1024.0))); }
    if (ph < 0.0) { atomicAdd(&stats[9], u32(round(fr.w * 1024.0))); }
  }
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
  // (step 5) a tall bottom cell's row is its whole column's (open volume fr.w cells): per unit volume, as the other cells'.
  // stats[13]: the sum over the fluid cells (for the mean; a cell counts 16 / s at most)
  let res = abs(s) / (HH() * max(fr.w, 1.0));
  if (res == res) { atomicMax(&stats[2], u32(min(res, 4000.0) * 1.0e6)); atomicAdd(&stats[13], u32(min(res, 16.0) * 256.0)); } else { atomicAdd(&stats[7], 1u); }
}`);

  if (!BOX) return K;

  // ---- 2b: the live box's own kernels ----
  // The relaxation zone on the grid: q ← (1 − w) q + w q_ocean for the face velocities (twice a step: before the
  // divergence, PASS 0, and after the projection, PASS 1) and for φ (PASS 0: after the redistance, so the pressure
  // solve sees it). The wall faces themselves have w = 1: the ocean's velocity is the box's boundary condition.
  // Where a neighbouring box of the same stretch lies behind a side wall, that zone takes the neighbour's own water
  // (its velocity and φ at the same place) in place of the ocean's; PASS 2 does only that, after a frame's substeps
  // of all the stretch's boxes, so the boxes agree in their shared cells when their surfaces are made.
  const NB = [["nbVelLo", VEC4, "r"], ["nbPhiLo", F32, "r"], ["nbVelHi", VEC4, "r"], ["nbPhiHi", F32, "r"]];
  def("relax", "grid", [["vel", VEC4, "rw"], ["phi", F32, "rw"], ["frac", VEC4, "r"], ...NB, ["tgt", "texture_2d<f32>", "tex"]], ZONE + /* wgsl */`
override PASS: u32 = 0u;
` + GRID_MAIN + /* wgsl */`
  let nn = NN(); let h = HH();
  let fr = frac[n];
  var u = vel[n];
  var ph = phi[n];
  let x = P.org.xyz + vec3<f32>(c) * h;
  let sA = sideW(c.z); let sB = max(sA, sideW(c.z - 1));
  if (max(sB.x, sB.y) > 0.0) {
    var nv = vec4<f32>(0.0); var np = 0.0; var wc = sA.y; var wf = sB.y;
    if (sB.x > sB.y) { let m = nbNode(c, P.nb.x, arrayLength(&nbPhiLo)); nv = nbVelLo[m]; np = nbPhiLo[m]; wc = sA.x; wf = sB.x; }
    else { let m = nbNode(c, P.nb.y, arrayLength(&nbPhiHi)); nv = nbVelHi[m]; np = nbPhiHi[m]; }
    if (c.y < nn.y && c.z < nn.z && fr.x > 0.0) { u.x = mix(u.x, nv.x, wc); }
    if (c.x < nn.x && c.z < nn.z && fr.y > 0.0) { u.y = mix(u.y, nv.y, wc); }
    if (c.x < nn.x && c.y < nn.y && fr.z > 0.0) { u.z = mix(u.z, nv.z, wf); }
    if (PASS != 1u && inCell(c)) { ph = mix(ph, np, wc); }
  }
  let T = tgtAt(min(c.x, nn.x - 1), min(c.z, nn.z - 1));
  if (T.ok && PASS != 2u) {
    if (c.y < nn.y && c.z < nn.z && fr.x > 0.0) {
      let w = max(zoneW(c.x - 1, c.z), zoneW(c.x, c.z));
      if (w > 0.0) {
        var ut = tgtVel(T, x.x, x.z + 0.5 * h, x.y + 0.5 * h).x;
        // (brief 14, #159) ?flipradiate: the end zones let the box's own water out as a long wave (Flather 1976):
        // u = the sea's u -/+ sqrt(g / d) (η inside - the sea's η), at the seaward (1) or both (2) ends; η inside from the
        // first column past the zone. Without it the zone sets the sea's u whatever the box holds, and water the box's
        // own wave leaves behind cannot go back out: it stands as a level top behind the crest.
        let rad = P.ms.y;
        let back = c.x < nn.x / 2;
        if (rad > 0.5 && (back || rad > 1.5)) {
          let ci = select(nn.x - ZONE_IN - 1, ZONE_IN, back);
          let xi = P.org.x + (f32(ci) + 0.5) * h; let zi = x.z + 0.5 * h;
          let yb = bedY(xi, zi);
          var ei = -1.0e9; var a0 = phi[nidx(vec3<i32>(ci, 0, min(c.z, nn.z - 1)))];
          for (var j = 1; j < nn.y; j += 1) {
            let a1 = phi[nidx(vec3<i32>(ci, j, min(c.z, nn.z - 1)))];
            let yj = P.org.y + (f32(j) - 0.5) * h;
            if (yj > yb && a0 < 0.0 && a1 >= 0.0) { ei = yj + h * a0 / (a0 - a1); break; }
            a0 = a1;
          }
          let d = max(max(-bedY(x.x, zi), 0.0) + T.eta, 0.3);
          if (ei > -1.0e8) { ut += select(1.0, -1.0, back) * sqrt(9.81 / d) * clamp(ei - T.eta, -1.0, 1.0); }
        }
        u.x = mix(u.x, ut, w);
      }
    }
    if (c.x < nn.x && c.z < nn.z && fr.y > 0.0) {
      let w = zoneW(c.x, c.z);
      if (w > 0.0) { u.y = mix(u.y, tgtVel(T, x.x + 0.5 * h, x.z + 0.5 * h, x.y).y, w); }
    }
    if (P.vc.z > 0.5 && (c.z == 0 || c.z == nn.z)) { u.z = 0.0; }
    else if (c.x < nn.x && c.y < nn.y && fr.z > 0.0) {
      let w = max(zoneW(c.x, c.z - 1), zoneW(c.x, c.z));
      if (w > 0.0) { u.z = mix(u.z, 0.0, w); }
    }
    if (PASS == 0u && inCell(c)) {
      let w = zoneW(c.x, c.z);
      if (w > 0.0) { ph = mix(ph, clamp(x.y + 0.5 * h - T.eta, -PHI_MAX * h, PHI_MAX * h), w); }
    }
    // (step 4) the end zones along the crest: the velocity toward the ocean's, half the step's weight in each pass
    let tw = 0.5 * max(taperW(min(c.z, nn.z - 1)), taperW(max(c.z - 1, 0)));
    if (tw > 0.0) {
      if (c.y < nn.y && c.z < nn.z && fr.x > 0.0) { u.x = mix(u.x, tgtVel(T, x.x, x.z + 0.5 * h, x.y + 0.5 * h).x, tw); }
      if (c.x < nn.x && c.z < nn.z && fr.y > 0.0) { u.y = mix(u.y, tgtVel(T, x.x + 0.5 * h, x.z + 0.5 * h, x.y).y, tw); }
      if (c.x < nn.x && c.y < nn.y && fr.z > 0.0) { u.z = mix(u.z, 0.0, tw); }
    }
    // (brief 11, #156) ?fliphold=k: in the wave's body (more than 2.5 to 5 cells under the box's own surface, so the lip,
    // the jet and the overturn are left alone) the along-heading velocity is nudged toward the sea's at k per second, half
    // in each pass: the box's crest is held to the sea's (it outran it by 8 to 12 m by the break)
    // (packed: rate x 100 in the low 12 bits, ?flipholdamp's scale on the sea's velocity x 1000 above them)
    if (P.vc.w > 0.0 && c.y < nn.y && c.z < nn.z && fr.x > 0.0) {
      let hq = u32(P.vc.w + 0.5); let hk = f32(hq & 4095u) / 100.0; let hA = max(f32(hq >> 12u) / 1000.0, 1.0);
      let hw = 0.5 * clamp(hk * P.tm.x, 0.0, 1.0) * (1.0 - smoothstep(-5.0 * h, -2.5 * h, ph));
      if (hw > 0.0) { u.x = mix(u.x, hA * tgtVel(T, x.x, x.z + 0.5 * h, x.y + 0.5 * h).x, hw); }
    }
  }
  vel[n] = u;
  if (PASS != 1u && inCell(c)) { phi[n] = ph; }
}`);

  // The same for the particles: in the zone their velocity goes to the ocean's (or the neighbouring box's); where
  // the ocean rules (w ≥ 0.75) one whose sphere stands above the ocean's surface is taken out (the resampling
  // refills under it), and so is one in a cell the neighbour has as air.
  def("relaxP", "part", [["parts", PART, "rw"], ["cnt", U32, "r"], ...NB, ["tgt", "texture_2d<f32>", "tex"]], ZONE + PART_MAIN + /* wgsl */`
  var p = parts[i];
  if ((p.flags & 5u) != 0u) { return; }
  let ci = vec3<i32>(floor(toGrid(p.pos)));
  let s = sideW(ci.z);
  if (max(s.x, s.y) > 0.0) {
    let cc = clamp(ci, vec3<i32>(0), NN() - 1);
    var nv = vec4<f32>(0.0); var np = 0.0; var wn = s.y;
    if (s.x > s.y) { let m = nbNode(cc, P.nb.x, arrayLength(&nbPhiLo)); nv = nbVelLo[m]; np = nbPhiLo[m]; wn = s.x; }
    else { let m = nbNode(cc, P.nb.y, arrayLength(&nbPhiHi)); nv = nbVelHi[m]; np = nbPhiHi[m]; }
    if (wn >= 0.75 && np > 0.75 * HH()) { p.flags = p.flags | 4u; parts[i] = p; return; }
    p.vel = mix(p.vel, nv.xyz, wn);
  }
  let w = zoneW(ci.x, ci.z);
  let tw = taperW(clamp(ci.z, 0, NN().z - 1));
  if (w > 0.0 || tw > 0.0) {
    let T = tgtAt(ci.x, ci.z);
    if (T.ok) {
      if (w >= 0.75 && p.pos.y - T.eta > -(RP - 0.37) * HH()) { p.flags = p.flags | 4u; parts[i] = p; return; }
      p.vel = mix(p.vel, tgtVel(T, p.pos.x, p.pos.z, p.pos.y), max(w, tw));
    }
  }
  parts[i] = p;
}`);

  // The box moves one cell along the track (+x): every array one cell back. The new front column is a copy of
  // the old one; it lies in the ghost layer, where the next step's relaxation gives it the ocean's values.
  // (step 3) The water the counted region (the cells off the zones, as in stats) gains at its front and loses at its
  // back by the move goes into bud[1], in the stats' units (cells x 1024): the box's own volume budget.
  def("shift", "grid", [["vel", VEC4, "r"], ["phi", F32, "r"], ["p", F32, "r"], ["velOut", VEC4, "rw"], ["phiOut", F32, "rw"], ["pOut", F32, "rw"], ["frac", VEC4, "r"], ["bud", AI32, "rw"]], GRID_MAIN + /* wgsl */`
  let nn = NN();
  let mg = i32(P.vc.y);
  if (inCell(c) && mg > 0 && c.z >= mg && c.z < nn.z - mg && (c.x == mg || c.x == nn.x - mg)) {
    let fr = frac[n];
    if (fr.w > 0.0) {
      let x = cellPos(c) - vec3<f32>(HH(), 0.0, 0.0);      // (the origin has already moved on a cell)
      var f = select(0.0, 1.0, phi[n] < 0.0);
      if (x.y >= bedY(x.x, x.z)) { f = clamp(0.5 - phi[n] / HH(), 0.0, 1.0); }
      let q = i32(round(f * fr.w * 1024.0));
      if (q > 0) { atomicAdd(&bud[1], select(q, -q, c.x == mg)); }
    }
  }
  velOut[n] = vel[nidx(vec3<i32>(min(c.x + 1, nn.x), c.y, c.z))];
  let m = nidx(vec3<i32>(min(c.x + 1, nn.x - 1), c.y, c.z));
  phiOut[n] = phi[m];
  pOut[n] = p[m];
}`);

  // (step 3) The box's volume budget: the water that crosses the faces of the counted region (the cells off the
  // relaxation zones, as in stats) in this step, u.n x open fraction x wet fraction x dt / h, into bud[0] in the
  // stats' units (cells x 1024, in positive). What the zones put in or take out reaches the region through these
  // faces, so it is counted as inflow. Run first in a step: the velocity that carries the water in this step.
  def("flux", "grid", [["vel", VEC4, "r"], ["phi", F32, "r"], ["frac", VEC4, "r"], ["bud", AI32, "rw"]], GRID_MAIN + /* wgsl */`
  let nn = NN(); let mg = i32(P.vc.y);
  if (mg <= 0 || c.y >= nn.y) { return; }
  let h = HH(); let k = P.tm.x / h * 1024.0;
  let x = P.org.xyz + vec3<f32>(c) * h;
  var q = 0.0;
  if ((c.x == mg || c.x == nn.x - mg) && c.z >= mg && c.z < nn.z - mg) {
    let a = frac[n].x;
    if (a > 0.0) {
      let pf = 0.5 * (phi[n] + phi[nidx(c - vec3<i32>(1, 0, 0))]);
      var f = select(0.0, 1.0, pf < 0.0);
      if (x.y + 0.5 * h >= bedY(x.x, x.z + 0.5 * h)) { f = clamp(0.5 - pf / h, 0.0, 1.0); }
      q += select(-1.0, 1.0, c.x == mg) * vel[n].x * a * f;
    }
  }
  if ((c.z == mg || c.z == nn.z - mg) && c.x >= mg && c.x < nn.x - mg) {
    let a = frac[n].z;
    if (a > 0.0) {
      let pf = 0.5 * (phi[n] + phi[nidx(c - vec3<i32>(0, 0, 1))]);
      var f = select(0.0, 1.0, pf < 0.0);
      if (x.y + 0.5 * h >= bedY(x.x + 0.5 * h, x.z)) { f = clamp(0.5 - pf / h, 0.0, 1.0); }
      q += select(-1.0, 1.0, c.z == mg) * vel[n].z * a * f;
    }
  }
  let qi = i32(round(q * k));
  if (qi != 0) { atomicAdd(&bud[0], qi); }
}`);

  // (step 4) The diffuse particles, a substep (Ihmsen et al. 2012): classified by the water round them (the level set
  // stands in for the neighbour count): spray in the air (ballistic, air drag), foam at the surface (carried by the
  // grid's velocity, ageing), bubbles under it (buoyancy and drag toward the water's velocity; they do not age much).
  // Spray dies on the sand; all die at the box's walls. Alive counts by kind into stats[10..12].
  def("diffuse", "part", [["dparts", VEC4, "rw"], ["vel", VEC4, "r"], ["phi", F32, "r"], ["stats", AU32, "rw"]],
    SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + /* wgsl */`
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let i = gid.x;
  if (i >= ${DCAP}u) { return; }
  let a = dparts[i * 2u];
  if (a.w <= 0.0) { return; }
  let b = dparts[i * 2u + 1u];
  let h = HH(); let dt = P.tm.x; let grav = P.tm.w;
  var pos = a.xyz; var v = b.xyz; var life = a.w; var kind = 2.0;
  let mist = b.w > 9.5;   // (brief 12, #157) a mist particle: drag 0.4 |v| v in the air, gone where it meets water
  let g = toGrid(pos);
  let nn = vec3<f32>(NN());
  if (any(g < vec3<f32>(0.5)) || any(g > nn - 0.5) || any(pos != pos) || any(v != v)) { dparts[i * 2u] = vec4<f32>(0.0); return; }
  let ph = phi_phi(g);
  if (ph > 0.75 * h || (mist && ph > 0.0)) {   // (#157, round 12c: mist is spray anywhere out of the water; it starts in the 0.75 h band)
    kind = 1.0;
    let sp = length(v);
    v += dt * (vec3<f32>(0.0, -grav, 0.0) - select(0.05, 0.4, mist) * sp * v);
    pos += dt * v;
    life -= 0.35 * dt;
  } else if (ph < -1.0 * h) {
    kind = 3.0;
    let u = vel_vel(g);
    v += 0.5 * (u - v);
    v.y += 2.0 * grav * dt;
    pos += dt * v;
    life -= 0.25 * dt;
  } else {
    v = vel_vel(g);
    pos += dt * v;
    life -= dt;
  }
  let yb = bedY(pos.x, pos.z) + 0.02 * h;
  if (pos.y < yb) { if (kind < 1.5) { life = 0.0; } pos.y = yb; v.y = max(v.y, 0.0); }
  if (mist && kind > 1.5) { life = 0.0; }
  dparts[i * 2u] = vec4<f32>(pos, life);
  dparts[i * 2u + 1u] = vec4<f32>(v, kind + select(0.0, 10.0, mist));
  if (life > 0.0) { atomicAdd(&stats[9u + u32(kind)], 1u); }
}`);

  // Cut-cell fractions from the bed texture (flipSolver.js bedFractions, on the GPU: the grid moves, so they are
  // redone at every shift). 2 x 2 samples a face. The x/z wall faces are open (their velocity is the ocean's);
  // floor and lid are closed. Cells under 10 % open are solid, with all their faces.
  def("fracK", "grid", [["frac", VEC4, "rw"]], /* wgsl */`
// the open share of a cell's side that runs from y0 up a cell. (step 5, ex.w) The bottom row is a tall cell: it reaches
// down to the bed, so its sides and its volume are more than one cell's (Chentanez and Mueller 2011, restricted tall
// cells): one pressure and one horizontal velocity for the water under the box's floor, the long wave's own motion.
fn openH(y0: f32, bed: f32, j: i32) -> f32 {
  let v = (y0 + HH() - bed) / HH();
  if (j == 0 && P.ex.w > 0.5) { return clamp(v, 0.0, 64.0); }
  return clamp(v, 0.0, 1.0);
}
fn cellV(c: vec3<i32>) -> f32 {
  if (!inCell(c)) { return 1.0; }
  let x = P.org.xyz + vec3<f32>(c) * HH();
  var s = 0.0;
  for (var m = 0; m < 2; m++) { for (var q = 0; q < 2; q++) {
    s += openH(x.y, bedY(x.x + (0.25 + 0.5 * f32(m)) * HH(), x.z + (0.25 + 0.5 * f32(q)) * HH()), c.y);
  } }
  return 0.25 * s;
}
` + GRID_MAIN + /* wgsl */`
  let nn = NN(); let h = HH();
  let x = P.org.xyz + vec3<f32>(c) * h;
  var o = vec4<f32>(0.0);
  let vC = cellV(c);
  if (c.y < nn.y && c.z < nn.z) {
    o.x = 0.5 * (openH(x.y, bedY(x.x, x.z + 0.25 * h), c.y) + openH(x.y, bedY(x.x, x.z + 0.75 * h), c.y));
    if (min(cellV(c - vec3<i32>(1, 0, 0)), vC) < 0.1) { o.x = 0.0; }
  }
  if (c.x < nn.x && c.z < nn.z && c.y > 0 && c.y < nn.y) {
    var s = 0.0;
    for (var m = 0; m < 2; m++) { for (var q = 0; q < 2; q++) {
      if (bedY(x.x + (0.25 + 0.5 * f32(m)) * h, x.z + (0.25 + 0.5 * f32(q)) * h) < x.y) { s += 0.25; }
    } }
    o.y = s;
    if (min(cellV(c - vec3<i32>(0, 1, 0)), vC) < 0.1) { o.y = 0.0; }
  }
  if (c.x < nn.x && c.y < nn.y) {
    o.z = 0.5 * (openH(x.y, bedY(x.x + 0.25 * h, x.z), c.y) + openH(x.y, bedY(x.x + 0.75 * h, x.z), c.y));
    if (min(cellV(c - vec3<i32>(0, 0, 1)), vC) < 0.1) { o.z = 0.0; }
  }
  if (inCell(c) && vC >= 0.1) { o.w = vC; }
  frac[n] = o;
}`);

  // ---- step 5: geometric multigrid for the pressure (flipSolver.js mg) ----
  // The levels are 2 x 2 x 2 aggregates of the level above; a coarse row is the sum of its cells' rows (Galerkin with
  // piecewise-constant transfer: the cut cells, the ghost-fluid surface and the tall bottom row come through as they
  // are, a coarse cell with no liquid cell is no unknown). That operator is about twice too stiff for a smooth error, so
  // the correction is scaled on the way up (s.y, 1.6; Braess 1995). Red-black Gauss-Seidel smoother (s.x: its omega).
  // These kernels have their own small uniform block (a level's sizes): binding 0, one buffer a level.
  const MGH = /* wgsl */`
struct MGP {
  f: vec4<u32>,   // this level: cells x, y, z, and its row stride (level 0 is the solver's node array: nx + 1)
  c: vec4<u32>,   // the next coarser level: the same
  s: vec4<f32>,   // omega of the smoother, the correction's scale
  q: vec4<u32>,   // this level's plane stride, the coarser level's
};
@group(0) @binding(0) var<uniform> M: MGP;
fn fidx(c: vec3<u32>) -> u32 { return c.x + M.f.w * c.y + M.q.x * c.z; }
fn cidx(c: vec3<u32>) -> u32 { return c.x + M.c.w * c.y + M.q.y * c.z; }
fn child(n: u32) -> vec3<u32> { return vec3<u32>(n & 1u, (n >> 1u) & 1u, (n >> 2u) & 1u); }
`;
  const raw = (name, binds, body) => {
    const decl = binds.map(([v, type, acc], i) => `@group(0) @binding(${i + 1}) var<storage, ${acc === "rw" ? "read_write" : "read"}> ${v}: ${type};`).join("\n");
    K[name] = { name, kind: "mg", binds, code: MGH + decl + "\n" + body };
  };
  raw("mgSmooth", [["p", F32, "rw"], ["ca", VEC4, "r"], ["cb", VEC4, "r"]], /* wgsl */`
override PARITY: u32 = 0u;
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (any(gid >= M.f.xyz)) { return; }
  if (((gid.x + gid.y + gid.z) & 1u) != PARITY) { return; }
  let n = fidx(gid);
  let b = cb[n];
  if (b.z == 0.0) { return; }
  let a = ca[n];
  let sy = M.f.w; let sz = M.q.x;
  var s = b.w;
  if (a.x != 0.0) { s += a.x * p[n - 1u]; }
  if (a.y != 0.0) { s += a.y * p[n + 1u]; }
  if (a.z != 0.0) { s += a.z * p[n - sy]; }
  if (a.w != 0.0) { s += a.w * p[n + sy]; }
  if (b.x != 0.0) { s += b.x * p[n - sz]; }
  if (b.y != 0.0) { s += b.y * p[n + sz]; }
  let old = p[n];
  p[n] = old + M.s.x * (s * b.z - old);
}`);
  // a coarse level's rows from the level above (once a substep, after divCoef)
  raw("mgCoef", [["caF", VEC4, "r"], ["cbF", VEC4, "r"], ["caC", VEC4, "rw"], ["cbC", VEC4, "rw"]], /* wgsl */`
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (any(gid >= M.c.xyz)) { return; }
  var co = array<f32, 6>(0.0, 0.0, 0.0, 0.0, 0.0, 0.0);
  var dg = 0.0;
  for (var ch = 0u; ch < 8u; ch++) {
    let o = child(ch);
    let fc = 2u * gid + o;
    if (any(fc >= M.f.xyz)) { continue; }
    let n = fidx(fc);
    let b = cbF[n];
    if (b.z == 0.0) { continue; }
    let a = caF[n];
    var d = 1.0 / b.z;
    // a link to a cell of the same aggregate goes into the diagonal, one to the next aggregate into that link
    if (o.x == 1u) { d -= a.x; co[1] += a.y; } else { d -= a.y; co[0] += a.x; }
    if (o.y == 1u) { d -= a.z; co[3] += a.w; } else { d -= a.w; co[2] += a.z; }
    if (o.z == 1u) { d -= b.x; co[5] += b.y; } else { d -= b.y; co[4] += b.x; }
    dg += d;
  }
  let m = cidx(gid);
  if (dg <= 1.0e-6) { caC[m] = vec4<f32>(0.0); cbC[m] = vec4<f32>(0.0); return; }
  caC[m] = vec4<f32>(co[0], co[1], co[2], co[3]);
  cbC[m] = vec4<f32>(co[4], co[5], 1.0 / dg, 0.0);
}`);
  // the residual of a level, summed over each aggregate: the coarser level's right-hand side; its unknown starts at 0
  raw("mgRestrict", [["pF", F32, "r"], ["caF", VEC4, "r"], ["cbF", VEC4, "r"], ["cbC", VEC4, "rw"], ["pC", F32, "rw"]], /* wgsl */`
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (any(gid >= M.c.xyz)) { return; }
  let sy = M.f.w; let sz = M.q.x;
  var sum = 0.0;
  for (var ch = 0u; ch < 8u; ch++) {
    let fc = 2u * gid + child(ch);
    if (any(fc >= M.f.xyz)) { continue; }
    let n = fidx(fc);
    let b = cbF[n];
    if (b.z == 0.0) { continue; }
    let a = caF[n];
    var s = b.w - pF[n] / b.z;
    if (a.x != 0.0) { s += a.x * pF[n - 1u]; }
    if (a.y != 0.0) { s += a.y * pF[n + 1u]; }
    if (a.z != 0.0) { s += a.z * pF[n - sy]; }
    if (a.w != 0.0) { s += a.w * pF[n + sy]; }
    if (b.x != 0.0) { s += b.x * pF[n - sz]; }
    if (b.y != 0.0) { s += b.y * pF[n + sz]; }
    sum += s;
  }
  let m = cidx(gid);
  let old = cbC[m];
  cbC[m] = vec4<f32>(old.xyz, sum);
  pC[m] = 0.0;
}`);
  raw("mgProlong", [["pF", F32, "rw"], ["pC", F32, "r"], ["cbF", VEC4, "r"]], /* wgsl */`
@compute @workgroup_size(8, 8, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (any(gid >= M.f.xyz)) { return; }
  let n = fidx(gid);
  if (cbF[n].z == 0.0) { return; }
  pF[n] = pF[n] + M.s.y * pC[cidx(gid / vec3<u32>(2u))];
}`);

  return K;
}
