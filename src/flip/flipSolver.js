// v0.14 #131 FLIP: the Narrow Band FLIP solver of one box (PLAN.md "NB-FLIP step"). Kernels in flipKernels.js.
// Units: metres, seconds. The scene gives the grid, the bed (WGSL + JS), and the initial φ, velocity and particles.
import { GRAVITY } from "../physics/gravity.js";
import { flipModule, createFlipPool } from "./flipGpu.js";
import { flipKernels, PARTICLE_BYTES, ACC, DCAP } from "./flipKernels.js";

export const FLIP_ALPHA = 0.95;
export const SOR_OMEGA = 1.6, SOR_ITERS = 120;
export const PPC = 8;
// Density drift term: div −= (k_d/dt)·clamp(ρ/ρ0 − 1 − band, 0, 1). PLAN.md had k_d = 0.5 and no band; with resampling
// holding band cells at ≥ 8 particles that is one-sided and pumped still water +33 % in 1 s (run r3). Now it only
// acts on real clumps (more than twice the rest density) and gently.
export const DRIFT_KD = 0.1, DRIFT_BAND = 1.0;

// Per-face open fractions a_f (cut cells, Ng/Batty) and the open volume fraction, from the bed height.
// frac[n] = (a_u, a_v, a_w, volume) for the low faces of node n. Box walls are closed.
export function bedFractions(nx, ny, nz, org, h, bedY) {
  const sx = nx + 1, sy = ny + 1, sz = nz + 1;
  const frac = new Float32Array(sx * sy * sz * 4);
  const S = 8;
  const id = (i, j, k) => (i + sx * (j + sy * k)) * 4;
  const vol = new Float32Array(nx * ny * nz);
  for (let k = 0; k <= nz; k++) for (let j = 0; j <= ny; j++) for (let i = 0; i <= nx; i++) {
    const n = id(i, j, k);
    const x0 = org[0] + i * h, y0 = org[1] + j * h, z0 = org[2] + k * h;
    // u face at x0, spans y0..y0+h, z0..z0+h
    if (j < ny && k < nz && i > 0 && i < nx) {
      let s = 0; for (let m = 0; m < S; m++) s += Math.min(1, Math.max(0, (y0 + h - bedY(x0, z0 + (m + 0.5) * h / S)) / h));
      frac[n] = s / S;
    }
    // v face at y0, spans x0..x0+h, z0..z0+h: the part of it above the bed
    if (i < nx && k < nz && j > 0 && j < ny) {
      let s = 0; for (let m = 0; m < S; m++) for (let q = 0; q < S; q++) s += bedY(x0 + (m + 0.5) * h / S, z0 + (q + 0.5) * h / S) < y0 ? 1 : 0;
      frac[n + 1] = s / (S * S);
    }
    // w face at z0, spans x0..x0+h, y0..y0+h
    if (i < nx && j < ny && k > 0 && k < nz) {
      let s = 0; for (let m = 0; m < S; m++) s += Math.min(1, Math.max(0, (y0 + h - bedY(x0 + (m + 0.5) * h / S, z0)) / h));
      frac[n + 2] = s / S;
    }
    if (i < nx && j < ny && k < nz) {
      let s = 0; for (let m = 0; m < S; m++) for (let q = 0; q < S; q++) s += Math.min(1, Math.max(0, (y0 + h - bedY(x0 + (m + 0.5) * h / S, z0 + (q + 0.5) * h / S)) / h));
      vol[i + nx * (j + ny * k)] = s / (S * S);
    }
  }
  // cells that are almost all bed are solid: close their faces so the matrix stays well conditioned
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = vol[i + nx * (j + ny * k)];
    const n = id(i, j, k);
    if (v < 0.1) {
      frac[n] = 0; frac[n + 1] = 0; frac[n + 2] = 0; frac[n + 3] = 0;
      frac[id(i + 1, j, k)] = 0; frac[id(i, j + 1, k) + 1] = 0; frac[id(i, j, k + 1) + 2] = 0;
    } else frac[n + 3] = v;
  }
  return frac;
}

// [label, code] of every solver kernel, for flipCompileAll
export const flipSolverSources = (bedWgsl, opt) => Object.values(flipKernels(bedWgsl, opt)).map((k) => ["flip." + k.name, k.code]);

// The kernels of a device: bind group layouts and pipelines, compiled once and shared by its solvers (a stretch of
// tiled boxes makes several at a spawn).
const kernelCache = new WeakMap();
function kernelsFor(device, bedWgsl, BOX) {
  let m = kernelCache.get(device);
  if (!m) { m = new Map(); kernelCache.set(device, m); }
  const key = (BOX ? "box:" : "tank:") + bedWgsl;
  if (!m.has(key)) m.set(key, buildKernels(device, bedWgsl, BOX).catch((e) => { m.delete(key); throw e; }));
  return m.get(key);
}
async function buildKernels(device, bedWgsl, BOX) {
  // pipelines with explicit layouts (binding 0 uniform, then the kernel's storage buffers, then its textures)
  const K = flipKernels(bedWgsl, { box: BOX });
  const pipes = {};
  device.pushErrorScope("validation");
  for (const k of Object.values(K)) {
    if (k.kind === "mg" && !BOX) continue;
    if (k.binds.filter((b) => b[2] !== "tex").length > 8) throw new Error(`kernel ${k.name} has more than 8 storage buffers`);
    const layout = device.createBindGroupLayout({
      label: "flip." + k.name,
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        ...k.binds.map(([, , acc], i) => (acc === "tex" ? { binding: i + 1, visibility: GPUShaderStage.COMPUTE, texture: { sampleType: "unfilterable-float" } }
          : { binding: i + 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: acc === "rw" ? "storage" : "read-only-storage" } }))],
    });
    k.layout = layout;
    k.module = await flipModule(device, k.code, "flip." + k.name);
    const mk = (constants) => device.createComputePipelineAsync({
      label: "flip." + k.name, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module: k.module, entryPoint: "main", constants },
    });
    if (k.name === "sor") { pipes.sor0 = await mk({ PARITY: 0 }); pipes.sor1 = await mk({ PARITY: 1 }); }
    else if (k.name === "mgSmooth") { pipes.mgS0 = await mk({ PARITY: 0 }); pipes.mgS1 = await mk({ PARITY: 1 }); }
    else if (k.name === "extrap") { pipes.extrap = await mk({ LAST: 0 }); pipes.extrapLast = await mk({ LAST: 1 }); }
    else if (k.name === "relax") { pipes.relax0 = await mk({ PASS: 0 }); pipes.relax1 = await mk({ PASS: 1 }); pipes.relax2 = await mk({ PASS: 2 }); }
    else pipes[k.name] = await mk(undefined);
  }
  const perr = await device.popErrorScope();
  if (perr) throw new Error("pipeline: " + perr.message);
  return { K, pipes };
}

// One solver = one set of GPU buffers and pipelines. The tank makes one and keeps it; the live boxes (2b) keep
// theirs in a pool and load a new scene into one that is free (load()), so a spawn compiles and allocates nothing.
// cfg: { capacity, nodesCap (box: the most nodes a scene may have), bedWgsl, box (true: a live box), seed, alpha, kd,
//        kdBand, kv, sorIters, smooth, smoothN, advect, diag, diagShoreX } and the first scene:
// scene: { nx, ny, nz, h, origin:[x,y,z], waveSpeed, maxSpeed0, t0, phi0: Float32Array(nodes), vel0: Float32Array(nodes*4),
//          particles: Float32Array(count*8), count, bedY(x,z) (tank), track: { nxT, nz, ox, oz, bed: Float32Array } (box) }
export async function createFlipSolver(gpu, cfg) {
  const { device } = gpu;
  const BOX = !!cfg.box;
  const capacity = cfg.capacity;
  const nodesOf = (s) => (s.nx + 1) * (s.ny + 1) * (s.nz + 1);
  const nodesCap = Math.max(cfg.nodesCap || 0, nodesOf(cfg));
  let nx = 0, ny = 0, nz = 0, h = 1, origin = [0, 0, 0], nodes = 0, gx = 1, gy = 1, gz = 1, c = 1, frac = null, shiftN = 0;
  const pool = createFlipPool(device);
  const ST = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
  const UNI = 192, STATS = 64, PROF = 5, READ = STATS + 32 + PROF * 16;   // a read: the stats, the step's GPU time (16 B), the volume budget (16 B)

  const B = {
    uni: pool.buffer("flip.uni", UNI, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
    velA: pool.buffer("flip.velA", nodesCap * 16, ST),
    velB: pool.buffer("flip.velB", nodesCap * 16, ST),
    velOld: pool.buffer("flip.velOld", nodesCap * 16, ST),
    frac: pool.buffer("flip.frac", nodesCap * 16, ST),
    coefA: pool.buffer("flip.coefA", nodesCap * 16, ST),
    coefB: pool.buffer("flip.coefB", nodesCap * 16, ST),
    acc: pool.buffer("flip.acc", nodesCap * 4 * ACC, ST),
    phi: pool.buffer("flip.phi", nodesCap * 4, ST),
    phiT1: pool.buffer("flip.phiT1", nodesCap * 4, ST),
    phiT2: pool.buffer("flip.phiT2", nodesCap * 4, ST),
    p: pool.buffer("flip.p", nodesCap * 4, ST),
    partA: pool.buffer("flip.partA", capacity * PARTICLE_BYTES, ST | GPUBufferUsage.VERTEX),
    partB: pool.buffer("flip.partB", capacity * PARTICLE_BYTES, ST),
    cnt: pool.buffer("flip.cnt", 16, ST),
    ncnt: pool.buffer("flip.ncnt", 16, ST),
    indirect: pool.buffer("flip.indirect", 32, ST | GPUBufferUsage.INDIRECT),
    stats: pool.buffer("flip.stats", STATS, ST),
    read: pool.buffer("flip.read", READ, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
  };
  // (a live box, step 3) its numbers come back without anybody waiting: two read buffers, a step's numbers go into
  // one that is free (and are left out when both are still on their way); the volume budget's counters
  if (BOX) {
    B.read2 = pool.buffer("flip.read2", READ, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
    B.bud = pool.buffer("flip.bud", 16, ST);
    // (step 4) the diffuse particles (spray, foam, bubbles) and their ring's head
    B.dparts = pool.buffer("flip.dparts", DCAP * 32, ST);
    B.dcnt = pool.buffer("flip.dcnt", 16, ST);
  }
  const reads = BOX ? [{ buf: B.read, busy: false }, { buf: B.read2, busy: false }] : [{ buf: B.read, busy: false }];
  // (step 5) multigrid for the pressure (flipKernels.js mg*): the coarse levels' unknown and rows, a small uniform block a level
  const MGL = 4, MG = [];
  if (BOX) for (let l = 0; l < MGL; l += 1) {
    const cap = l ? Math.ceil(1.5 * nodesCap / 8 ** l) + 4096 : 0;
    MG.push({ uni: pool.buffer("flip.mg.uni" + l, 64, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST), cap, dims: [1, 1, 1],
      p: l ? pool.buffer("flip.mg.p" + l, cap * 4, ST) : B.p, ca: l ? pool.buffer("flip.mg.ca" + l, cap * 16, ST) : B.coefA, cb: l ? pool.buffer("flip.mg.cb" + l, cap * 16, ST) : B.coefB });
  }
  // cycles a substep (0: red-black SOR), smoothing sweeps before and after and on the coarsest level, their omegas, the correction's scale, visits of a coarser level (2: W)
  const mg = { cycles: 0, n1: 2, n2: 3, nc: 16, omega: 1.3, omegaC: 1.5, alpha: 1.6, gamma: 2, levels: 1 };
  let gen = 0;
  // ?flipdiag: whole-field readbacks for the per-step diagnostics (the tank only)
  const diagEvery = BOX ? 0 : Math.max(0, Math.round(cfg.diag || 0));
  const RD = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;
  const D = diagEvery ? {
    velPre: pool.buffer("flip.diag.velPre", nodesCap * 16, RD), velPost: pool.buffer("flip.diag.velPost", nodesCap * 16, RD),
    phi: pool.buffer("flip.diag.phi", nodesCap * 4, RD), p: pool.buffer("flip.diag.p", nodesCap * 4, RD),
    parts: pool.buffer("flip.diag.parts", capacity * PARTICLE_BYTES, RD),
  } : null;

  let querySet = null, queryBuf = null;
  if (gpu.timestamps) {
    querySet = device.createQuerySet({ type: "timestamp", count: 2 * PROF });
    queryBuf = pool.buffer("flip.query", 16 * PROF, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC);
  }

  // the kernels' layouts and pipelines: made once a device and kind, shared by every solver of it
  const { K, pipes } = await kernelsFor(device, cfg.bedWgsl, BOX);
  // (a live box) no neighbour: its bindings still need a buffer; never read
  const none = BOX ? pool.buffer("flip.none", 16, ST) : null;
  let nbLo = null, nbHi = null, nbOv = 0;

  let G = null, bedTex = null, tgtTex = null, track = null;
  function bind() {
    const views = BOX ? { bedTex: bedTex.createView(), tgt: tgtTex.createView() } : {};
    const bg = (name, map) => device.createBindGroup({
      label: "flip." + name, layout: K[name].layout,
      entries: [{ binding: 0, resource: { buffer: B.uni } },
        ...K[name].binds.map(([v, , acc], i) => {
          if (acc === "tex") return { binding: i + 1, resource: views[v] };
          if (!map[v]) throw new Error(`bind group ${name}: no buffer for ${v}`);
          return { binding: i + 1, resource: { buffer: map[v] } };
        })],
    });
    G = {
      advectP: bg("advectP", { parts: B.partA, vel: B.velA, phi: B.phi, cnt: B.cnt }),
      advectG: bg("advectG", { vel: B.velA, phi: B.phi, velOut: B.velB, phiOut: B.phiT1 }),
      clearAcc: bg("clearAcc", { acc: B.acc }),
      p2g: bg("p2g", { parts: B.partA, acc: B.acc, cnt: B.cnt }),
      union: bg("union", { acc: B.acc, phiAdv: B.phiT1, phiOut: B.phiT2 }),
      unionS: bg("union", { acc: B.acc, phiAdv: B.phiT1, phiOut: B.phi }),
      smooth: bg("smooth", { phiIn: B.phi, phiOut: B.phiT2 }),
      smoothBack: bg("smooth", { phiIn: B.phiT2, phiOut: B.phi }),
      redInit: bg("redInit", { phiU: B.phiT2, phiOut: B.phi }),
      redIterA: bg("redIter", { phiU: B.phiT2, phiIn: B.phi, phiOut: B.phiT1 }),
      redIterB: bg("redIter", { phiU: B.phiT2, phiIn: B.phiT1, phiOut: B.phi }),
      combine: bg("combine", { acc: B.acc, phi: B.phi, velAdv: B.velB, frac: B.frac, velOut: B.velA, velOld: B.velOld }),
      // MacCormack: the corrected velocity goes to coefA (free until divCoef), and combine reads it from there
      advectMC: bg("advectMC", { vel: B.velA, velHat: B.velB, phi: B.phi, velOut: B.coefA }),
      combineMC: bg("combine", { acc: B.acc, phi: B.phi, velAdv: B.coefA, frac: B.frac, velOut: B.velA, velOld: B.velOld }),
      divCoef: bg("divCoef", { vel: B.velA, phi: B.phi, frac: B.frac, acc: B.acc, p: B.p, coefA: B.coefA, coefB: B.coefB }),
      sor: bg("sor", { p: B.p, coefA: B.coefA, coefB: B.coefB }),
      project: bg("project", { vel: B.velA, p: B.p, phi: B.phi, frac: B.frac }),
      extrapAB: bg("extrap", { velIn: B.velA, frac: B.frac, velOut: B.velB }),
      extrapBA: bg("extrap", { velIn: B.velB, frac: B.frac, velOut: B.velA }),
      g2p: bg("g2p", { parts: B.partA, vel: B.velA, velOld: B.velOld, phi: B.phi, cnt: B.cnt, stats: B.stats, dparts: B.dparts, dcnt: B.dcnt }),
      compact: bg("compact", { parts: B.partA, partsOut: B.partB, phi: B.phi, cnt: B.cnt, ncnt: B.ncnt, acc: B.acc }),
      seed: bg("seed", { partsOut: B.partB, acc: B.acc, phi: B.phi, vel: B.velA, frac: B.frac, ncnt: B.ncnt }),
      finalize: bg("finalize", { ncnt: B.ncnt, cnt: B.cnt, indirect: B.indirect, stats: B.stats }),
      stats: bg("stats", { phi: B.phi, frac: B.frac, p: B.p, coefA: B.coefA, coefB: B.coefB, stats: B.stats }),
    };
    if (BOX) {
      bindNb();
      G.shift = bg("shift", { vel: B.velA, phi: B.phi, p: B.p, velOut: B.velB, phiOut: B.phiT1, pOut: B.phiT2, frac: B.frac, bud: B.bud });
      G.flux = bg("flux", { vel: B.velA, phi: B.phi, frac: B.frac, bud: B.bud });
      G.fracK = bg("fracK", { frac: B.frac });
      G.diffuse = bg("diffuse", { dparts: B.dparts, vel: B.velA, phi: B.phi, stats: B.stats });
      // (step 5) multigrid: binding 0 is the level's own block
      const mgb = (name, l, map) => device.createBindGroup({ label: "flip." + name + l, layout: K[name].layout,
        entries: [{ binding: 0, resource: { buffer: MG[l].uni } }, ...K[name].binds.map(([v], i) => ({ binding: i + 1, resource: { buffer: map[v] } }))] });
      G.mgS = []; G.mgC = []; G.mgR = []; G.mgP = [];
      for (let l = 0; l < MGL; l += 1) {
        const F = MG[l], C = MG[l + 1];
        G.mgS.push(mgb("mgSmooth", l, { p: F.p, ca: F.ca, cb: F.cb }));
        if (!C) continue;
        G.mgC.push(mgb("mgCoef", l, { caF: F.ca, cbF: F.cb, caC: C.ca, cbC: C.cb }));
        G.mgR.push(mgb("mgRestrict", l, { pF: F.p, caF: F.ca, cbF: F.cb, cbC: C.cb, pC: C.p }));
        G.mgP.push(mgb("mgProlong", l, { pF: F.p, pC: C.p, cbF: F.cb }));
      }
    }
  }

  function bindNb() {
    const lo = nbLo ? nbLo.B : null, hi = nbHi ? nbHi.B : null;
    const nb = { nbVelLo: lo ? lo.velA : none, nbPhiLo: lo ? lo.phi : none, nbVelHi: hi ? hi.velA : none, nbPhiHi: hi ? hi.phi : none };
    const bg = (name, map) => device.createBindGroup({
      label: "flip." + name, layout: K[name].layout,
      entries: [{ binding: 0, resource: { buffer: B.uni } },
        ...K[name].binds.map(([v, , acc], i) => ({ binding: i + 1, resource: acc === "tex" ? (v === "bedTex" ? bedTex : tgtTex).createView() : { buffer: map[v] } }))],
    });
    G.relax = bg("relax", { vel: B.velA, phi: B.phi, frac: B.frac, ...nb });
    G.relaxP = bg("relaxP", { parts: B.partA, cnt: B.cnt, ...nb });
  }
  // live box: the solvers of the boxes next to this one along the crest (tiles of one stretch, the same frame, cell
  // size, nx, ny and shift), overlapping it by ov cells. Their water is this box's target in that side's zone.
  function setNeighbours(lo, hi, ov) {
    nbLo = lo || null; nbHi = hi || null; nbOv = ov || 0;
    if (G) bindNb();
  }

  const alpha = cfg.alpha ?? FLIP_ALPHA, kd = cfg.kd ?? DRIFT_KD, kdBand = cfg.kdBand ?? DRIFT_BAND;
  let sorIters = cfg.sorIters ?? SOR_ITERS, omega = SOR_OMEGA, cflN = 0.6, dtCap = BOX ? 1 / 30 : 1 / 120;
  const smooth = Math.min(1, Math.max(0, cfg.smooth || 0));
  const maccormack = cfg.advect === "mc";
  const smoothN = smooth > 0 ? Math.max(1, Math.round(cfg.smoothN || 1)) : 0;
  const kv = Math.max(0, cfg.kv || 0);
  const uni = new ArrayBuffer(UNI), uf = new Float32Array(uni), uu = new Uint32Array(uni);
  const st = {
    t: 0, step: 0, dt: 0, particles: 0, cells: 0, fluidVolume: 0, volume0: 0, volSmooth: 0, volSmooth0: 0, volCount: 0, volCount0: 0,
    maxSpeed: 1, substeps: 0, residual: 0, spray: 0, foam: 0, gpuMs: null, nan: 0, capacity, divTarget: 0,
    // (a live box) the volume its own budget gives it: volume0 + what has come in through the counted region's faces
    inflow: 0, volBudget: 0, bud0: 0, statStep: 0, sorIters,
    dSpray: 0, dFoam: 0, dBubble: 0,   // (step 4) the diffuse particles alive, by kind
  };
  // live box: the relaxation's fade weight (0..1), ghost and zone cells, the stats margin; the volume the control aims at
  // (step 4) spray: the diffuse emission's gain; taper, taperK: the end zones along the crest (cells; 1/s at the wall); crest: the
  // wave-crest potential's speed threshold in wave speeds
  // (step 5) tgtAdv: the target carried on at the wave speed between reads, tgtT: the last read's time; foamG: foam from impacts
  // over this many g (0: step 4's flags); tall: the bottom row of cells reaches down to the bed
  const live = { fade: 0, ghost: 2, zone: 4, margin: 6, volRef: 0, freeSides: !!cfg.freeSides, spray: 0, taper: 0, taperK: 0, crest: 1, tgtAdv: 0, tgtT: 0, foamG: 0, tall: 0, landLo: 1022, landHi: 0, hold: 0, mist: 0, rad: 0 };
  let lost = false, seedNow = cfg.seed || 0;

  function writeUniforms(dt) {
    uu[0] = nx; uu[1] = ny; uu[2] = nz; uu[3] = capacity;
    uf[4] = origin[0]; uf[5] = origin[1]; uf[6] = origin[2]; uf[7] = h;
    uf[8] = dt; uf[9] = st.t; uf[10] = alpha; uf[11] = GRAVITY;
    uf[12] = c; uf[13] = omega; uf[14] = kd; uf[15] = kdBand;
    uu[16] = st.step; uu[17] = seedNow >>> 0; uu[18] = PPC; uf[19] = smooth;
    uf[20] = BOX ? 1 : 0; uf[21] = BOX ? live.fade : 0; uf[22] = live.ghost; uf[23] = live.zone;
    uf[24] = track ? track.ox : 0; uf[25] = track ? track.oz : 0; uf[26] = track ? 1 / h : 1; uf[27] = shiftN;
    uf[28] = st.divTarget; uf[29] = BOX ? live.margin : 0; uf[30] = BOX && live.freeSides ? 1 : 0; uf[31] = BOX ? live.hold : 0;   // (brief 11) vc.w: the crest hold's rate, 1/s
    uf[32] = nbLo ? nbLo.dims[2] - nbOv : 0; uf[33] = nbHi ? nbOv - nz : 0; uf[34] = nbLo ? 1 : 0; uf[35] = nbHi ? 1 : 0;
    uf[36] = BOX ? live.spray : 0; uf[37] = BOX ? live.taper : 0; uf[38] = BOX ? live.taperK : 0; uf[39] = live.crest;
    uf[40] = BOX ? live.tgtAdv : 0; uf[41] = live.tgtT; uf[42] = BOX && live.foamG > 0 ? Math.min(63, Math.round(live.foamG)) + 64 * (Math.min(1022, Math.max(0, live.landLo)) >> 1) + 32768 * (Math.min(510, Math.max(0, live.landHi)) >> 1) : 0; uf[43] = BOX ? live.tall : 0;
    uf[44] = BOX ? live.mist : 0; uf[45] = BOX ? live.rad : 0; uf[46] = 0; uf[47] = 0;   // (brief 12) ms
    device.queue.writeBuffer(B.uni, 0, uni);
  }

  // Put a scene into the buffers (the first one, or a new box into a pooled solver).
  function load(s) {
    if (nodesOf(s) > nodesCap) throw new Error(`scene has ${nodesOf(s)} nodes, the solver holds ${nodesCap}`);
    nx = s.nx; ny = s.ny; nz = s.nz; h = s.h; origin = s.origin.slice(); nodes = nodesOf(s); c = s.waveSpeed;
    gx = Math.ceil((nx + 1) / 8); gy = Math.ceil((ny + 1) / 8); gz = Math.ceil((nz + 1) / 4);
    shiftN = s.shift || 0; lost = false; nbLo = nbHi = null; nbOv = 0;   // (shift: a box seeded part-way along its track; origin[0] is then shift h)
    gen += 1;                                                             // (numbers of the scene before, still on their way, are dropped)
    sorIters = Math.round(s.sorIters ?? cfg.sorIters ?? SOR_ITERS); omega = Math.min(1.95, Math.max(1, s.omega ?? SOR_OMEGA)); cflN = s.cfl ?? 0.6; dtCap = s.dtMax ?? (BOX ? 1 / 30 : 1 / 120);
    if (BOX) device.queue.writeBuffer(B.bud, 0, new Int32Array(4));
    if (s.seed != null) seedNow = s.seed;
    device.queue.writeBuffer(B.velA, 0, s.vel0, 0, nodes * 4);
    device.queue.writeBuffer(B.phi, 0, s.phi0, 0, nodes);
    if (s.count > 0) device.queue.writeBuffer(B.partA, 0, s.particles, 0, s.count * 8);
    device.queue.writeBuffer(B.cnt, 0, new Uint32Array([s.count, 0, 0, 0]));
    device.queue.writeBuffer(B.ncnt, 0, new Uint32Array(4));
    device.queue.writeBuffer(B.indirect, 0, new Uint32Array([Math.ceil(s.count / 256), 1, 1, 0, 6, s.count, 0, 0]));
    Object.assign(st, { t: s.t0 || 0, step: 0, dt: 0, particles: s.count, cells: 0, fluidVolume: 0, volume0: 0, volSmooth: 0, volSmooth0: 0, volCount: 0, volCount0: 0,
      maxSpeed: s.maxSpeed0 ?? c, substeps: 0, residual: 0, spray: 0, foam: 0, gpuMs: null, nan: 0, divTarget: 0, inflow: 0, volBudget: 0, bud0: 0, statStep: 0, sorIters, dSpray: 0, dFoam: 0, dBubble: 0 });
    live.fade = 0; live.volRef = 0; live.spray = s.spray ?? 0; live.taper = s.taper ?? 0; live.taperK = s.taperK ?? 0; live.crest = s.crest ?? 1;
    live.tgtAdv = s.tgtAdv ? 1 : 0; live.tgtT = s.t0 || 0; live.foamG = s.foamG ?? 0; live.tall = s.tall ? 1 : 0; live.prof = !!s.prof; live.landLo = 1022; live.landHi = 0; live.hold = s.hold ?? 0; live.rad = s.rad ?? 0; live.mist = s.mist ?? 0;
    if (BOX) {
      // the multigrid levels of this grid: halved (rounded up) while every side stays 4 cells or more
      Object.assign(mg, { cycles: 0, n1: 2, n2: 3, nc: 16, omega: 1.3, omegaC: 1.5, alpha: 1.6, gamma: 2 }, s.mg || {});
      const lv = [{ d: [nx, ny, nz], sy: nx + 1, sz: (nx + 1) * (ny + 1) }];
      while (lv.length < MGL) {
        const d = lv[lv.length - 1].d.map((v) => (v + 1) >> 1);
        if (Math.min(...d) < 4 || d[0] * d[1] * d[2] > MG[lv.length].cap) break;
        lv.push({ d, sy: d[0], sz: d[0] * d[1] });
      }
      mg.levels = lv.length;
      if (mg.levels < 2) mg.cycles = 0;
      for (let l = 0; l < lv.length; l += 1) {
        const F = lv[l], C = lv[l + 1], u = new ArrayBuffer(64), ui = new Uint32Array(u), fl = new Float32Array(u);
        ui.set([F.d[0], F.d[1], F.d[2], F.sy], 0);
        if (C) ui.set([C.d[0], C.d[1], C.d[2], C.sy], 4);
        fl[8] = C ? mg.omega : mg.omegaC; fl[9] = mg.alpha;
        ui[12] = F.sz; ui[13] = C ? C.sz : 0;
        device.queue.writeBuffer(MG[l].uni, 0, u);
        MG[l].dims = F.d;
      }
    }
    const enc = device.createCommandEncoder({ label: "flip.load" });
    enc.clearBuffer(B.p);
    if (BOX) {
      enc.clearBuffer(B.dparts); enc.clearBuffer(B.dcnt);
      track = s.track;
      if (bedTex) bedTex.destroy();
      if (tgtTex) tgtTex.destroy();
      const usage = GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST;
      bedTex = device.createTexture({ label: "flip.bed", size: [track.nxT, track.nz], format: "r32float", usage });
      tgtTex = device.createTexture({ label: "flip.tgt", size: [track.nxT, track.nz], format: "rgba32float", usage });
      device.queue.writeTexture({ texture: bedTex }, track.bed, { bytesPerRow: track.nxT * 4 }, [track.nxT, track.nz]);
      device.queue.writeTexture({ texture: tgtTex }, track.tgt, { bytesPerRow: track.nxT * 16 }, [track.nxT, track.nz]);
      bind();
      writeUniforms(1 / 120);
      const pass = enc.beginComputePass();
      pass.setPipeline(pipes.fracK); pass.setBindGroup(0, G.fracK); pass.dispatchWorkgroups(gx, gy, gz);
      pass.end();
    } else {
      frac = bedFractions(nx, ny, nz, origin, h, s.bedY);
      device.queue.writeBuffer(B.frac, 0, frac);
      // the liquid volume of the initial φ, by the same estimators the stats kernel uses
      let v0 = 0, vs = 0, vc = 0;
      for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
        const n = i + (nx + 1) * (j + (ny + 1) * k), w = frac[n * 4 + 3];
        if (w <= 0) continue;
        const ph = s.phi0[n], x = origin[0] + (i + 0.5) * h, y = origin[1] + (j + 0.5) * h, z = origin[2] + (k + 0.5) * h;
        const above = y >= s.bedY(x, z);
        const f = above ? Math.min(1, Math.max(0, 0.5 - ph / h)) : (ph < 0 ? 1 : 0);
        v0 += Math.round(f * w * 1024) / 1024;
        const xe = Math.min(1, Math.max(-1, -ph / (1.5 * h)));
        const fs = above ? 0.5 * (1 + xe + Math.sin(Math.PI * xe) / Math.PI) : f;
        vs += Math.round(fs * w * 1024) / 1024;
        if (ph < 0) vc += Math.round(w * 1024) / 1024;
      }
      st.volume0 = st.fluidVolume = v0 * h * h * h; st.volSmooth0 = st.volSmooth = vs * h * h * h; st.volCount0 = st.volCount = vc * h * h * h;
      if (!G) bind();
      writeUniforms(1 / 120);
    }
    device.queue.submit([enc.finish()]);
  }
  load(cfg);

  // dt = min(1/120, 0.6 h / max|u|), |u|max from the previous step
  // (a live box takes up to 1/30 s in one substep while the CFL number allows it)
  const cflDt = () => Math.min(dtCap, cflN * h / Math.max(st.maxSpeed, 1e-3));

  // one substep; resolves when its stats are back
  // One substep is submit(dt), then collect() for its numbers. A live box submits a frame's substeps one after the
  // other and collects once: every wait for a readback is a wait behind the page's own queued frames.
  let diagLast = false, needV0 = false;
  async function step(dtMax = Infinity) {
    if (lost) return st;
    submit(Math.min(cflDt(), dtMax));
    return collect();
  }
  function submit(dt) {
    if (lost) return;
    // volume control (Kim et al. 2007): a divergence target that takes the volume back to its reference
    const vRef = BOX ? live.volRef : st.volume0;
    st.divTarget = kv > 0 && vRef > 0 && st.step > 0 ? Math.min(0.5, Math.max(-0.5, -kv * (st.fluidVolume - vRef) / vRef)) : 0;
    writeUniforms(dt);
    device.queue.writeBuffer(B.stats, 0, new Uint32Array(STATS / 4));
    const enc = device.createCommandEncoder({ label: "flip.step" });
    const diagNow = !!D && st.step % diagEvery === 0;
    const timed = querySet && !diagNow;
    // (step 5) ?flipprof=1: the substep in five timed passes (particles to grid; level set, walls, rows; pressure; projection;
    // grid to particles, compaction, seeding) for the log's profile; else one
    const prof = timed && live.prof;
    let seg = 0;
    const tw = () => (timed ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 2 * seg, endOfPassWriteIndex: 2 * seg + 1 } } : {});
    const cut = () => { if (!prof) return; pass.end(); seg += 1; pass = enc.beginComputePass(tw()); };
    let pass = enc.beginComputePass(tw());
    const grid = (pipe, group) => { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroups(gx, gy, gz); };
    const part = (pipe, group) => { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroupsIndirect(B.indirect, 0); };
    if (BOX) grid(pipes.flux, G.flux);                    // (the volume budget: this step's flow through the counted region's faces)
    part(pipes.advectP, G.advectP);                       // 1
    grid(pipes.advectG, G.advectG);                       // 2
    if (maccormack) grid(pipes.advectMC, G.advectMC);
    grid(pipes.clearAcc, G.clearAcc);                     // 3
    part(pipes.p2g, G.p2g);
    cut();
    if (smoothN % 2 === 1) { grid(pipes.union, G.unionS); grid(pipes.smooth, G.smooth); }   // 4
    else grid(pipes.union, G.union);
    for (let i = 0; i < (smoothN >> 1); i++) { grid(pipes.smooth, G.smoothBack); grid(pipes.smooth, G.smooth); }
    grid(pipes.redInit, G.redInit);
    for (let i = 0; i < 3; i++) { grid(pipes.redIter, G.redIterA); grid(pipes.redIter, G.redIterB); }
    grid(pipes.combine, maccormack ? G.combineMC : G.combine);   // 5, 6
    if (BOX) grid(pipes.relax0, G.relax);                 // the ocean at the walls: velocity and φ
    grid(pipes.divCoef, G.divCoef);                       // 7
    if (diagNow) { pass.end(); enc.copyBufferToBuffer(B.velA, 0, D.velPre, 0, nodes * 16); pass = enc.beginComputePass(); }
    cut();
    if (BOX && mg.cycles > 0) {                           // 8 (step 5): multigrid cycles, warm-started as the SOR is
      const at = (l) => { const d = MG[l].dims; return [Math.ceil(d[0] / 8), Math.ceil(d[1] / 8), Math.ceil(d[2] / 4)]; };
      const smoothL = (l, n) => {
        pass.setBindGroup(0, G.mgS[l]);
        for (let i = 0; i < n; i++) { pass.setPipeline(pipes.mgS0); pass.dispatchWorkgroups(...at(l)); pass.setPipeline(pipes.mgS1); pass.dispatchWorkgroups(...at(l)); }
      };
      const cycle = (l) => {
        if (l === mg.levels - 1) { smoothL(l, mg.nc); return; }
        smoothL(l, mg.n1);
        pass.setPipeline(pipes.mgRestrict); pass.setBindGroup(0, G.mgR[l]); pass.dispatchWorkgroups(...at(l + 1));
        for (let v = 0; v < (l + 1 === mg.levels - 1 ? 1 : mg.gamma); v++) cycle(l + 1);
        pass.setPipeline(pipes.mgProlong); pass.setBindGroup(0, G.mgP[l]); pass.dispatchWorkgroups(...at(l));
        smoothL(l, mg.n2);
      };
      for (let l = 0; l + 1 < mg.levels; l++) { pass.setPipeline(pipes.mgCoef); pass.setBindGroup(0, G.mgC[l]); pass.dispatchWorkgroups(...at(l + 1)); }
      for (let v = 0; v < mg.cycles; v++) cycle(0);
    } else {
      pass.setBindGroup(0, G.sor);                        // 8
      for (let i = 0; i < sorIters; i++) {
        pass.setPipeline(pipes.sor0); pass.dispatchWorkgroups(gx, gy, gz);
        pass.setPipeline(pipes.sor1); pass.dispatchWorkgroups(gx, gy, gz);
      }
    }
    cut();
    grid(pipes.stats, G.stats);
    grid(pipes.project, G.project);                       // 9
    grid(pipes.extrap, G.extrapAB); grid(pipes.extrap, G.extrapBA); grid(pipes.extrap, G.extrapAB); grid(pipes.extrapLast, G.extrapBA);
    if (BOX) grid(pipes.relax1, G.relax);
    cut();
    part(pipes.g2p, G.g2p);                               // 10
    if (BOX) part(pipes.relaxP, G.relaxP);
    if (BOX) { pass.setPipeline(pipes.diffuse); pass.setBindGroup(0, G.diffuse); pass.dispatchWorkgroups(Math.ceil(DCAP / 256)); }
    part(pipes.compact, G.compact);                       // 11
    grid(pipes.seed, G.seed);
    pass.setPipeline(pipes.finalize); pass.setBindGroup(0, G.finalize); pass.dispatchWorkgroups(1);
    pass.end();
    // (step 5) only the particles there can be: the last count read back and a quarter more (a live box; the whole 77 MB a
    // substep before). The count grows by reseeding, a few per cent a step at most.
    const nCopy = BOX && st.step > 4 && st.particles > 0 && st.statStep >= st.step - 3 ? Math.min(capacity, Math.ceil(1.25 * st.particles) + 65536) : capacity;
    enc.copyBufferToBuffer(B.partB, 0, B.partA, 0, nCopy * PARTICLE_BYTES);
    // the step's numbers: the tank waits for them (collect); a live box takes them when they come, into a free buffer
    const rd = reads.find((r) => !r.busy) || null;
    const nseg = seg + 1;
    if (timed) enc.resolveQuerySet(querySet, 0, 2 * nseg, queryBuf, 0);
    if (rd) {
      enc.copyBufferToBuffer(B.stats, 0, rd.buf, 0, STATS);
      if (timed) enc.copyBufferToBuffer(queryBuf, 0, rd.buf, STATS + 32, 16 * nseg);
      if (BOX) enc.copyBufferToBuffer(B.bud, 0, rd.buf, STATS + 16, 16);
    }
    if (diagNow) {
      enc.copyBufferToBuffer(B.velA, 0, D.velPost, 0, nodes * 16);
      enc.copyBufferToBuffer(B.phi, 0, D.phi, 0, nodes * 4);
      enc.copyBufferToBuffer(B.p, 0, D.p, 0, nodes * 4);
      enc.copyBufferToBuffer(B.partA, 0, D.parts, 0, capacity * PARTICLE_BYTES);
    }
    device.queue.submit([enc.finish()]);
    st.t += dt; st.step++; st.dt = dt;
    diagLast = diagNow; timedLast = timed;
    if (BOX && st.step === 1) needV0 = true;
    if (BOX && rd) {
      const g0 = gen, step = st.step;
      rd.busy = true;
      rd.buf.mapAsync(GPUMapMode.READ).then(() => {
        const r = rd.buf.getMappedRange().slice(0);
        rd.buf.unmap(); rd.busy = false;
        if (g0 === gen && !lost) parse(r, timed, step, nseg);
      }, () => { rd.busy = false; });
    }
  }
  function parse(r, timed, step, nseg = 1) {
    const s = new Uint32Array(r, 0, STATS / 4);
    if (timed) {
      const q = new BigUint64Array(r.slice(STATS + 32, STATS + 32 + 16 * nseg)), ms = [];
      for (let i = 0; i < nseg; i += 1) ms.push(Number(q[2 * i + 1] - q[2 * i]) / 1e6);
      st.gpuMs = ms.reduce((a, b) => a + b, 0); st.prof = nseg > 1 ? ms : null;
    }
    const h3 = h * h * h;
    st.fluidVolume = s[0] / 1024 * h3; st.volSmooth = s[8] / 1024 * h3; st.volCount = s[9] / 1024 * h3;
    const bu = BOX ? new Int32Array(r, STATS + 16, 4) : null, bsum = bu ? bu[0] + bu[1] : 0;
    if (needV0) { needV0 = false; st.volume0 = st.fluidVolume; st.volSmooth0 = st.volSmooth; st.volCount0 = st.volCount; st.bud0 = bsum; }
    if (BOX) { st.inflow = (bsum - st.bud0) / 1024 * h3; st.volBudget = st.volume0 + st.inflow; st.statStep = step; }
    st.cells = s[1];
    st.residual = s[2] / 1e6; st.resMean = s[1] > 0 ? s[13] / 256 / s[1] : 0;
    st.maxSpeed = s[3] / 65536;
    st.spray = s[4]; st.foam = s[5]; st.particles = s[6]; st.nan = s[7];
    st.dSpray = s[10]; st.dFoam = s[11]; st.dBubble = s[12];
  }
  let timedLast = false;
  async function collect() {
    if (lost) return st;
    if (BOX) return st;                                  // (a live box does not wait: submit's own reads)
    await B.read.mapAsync(GPUMapMode.READ);
    const r = B.read.getMappedRange().slice(0);
    const timed = timedLast, diagNow = diagLast;
    B.read.unmap();
    parse(r, timed, st.step);
    if (diagNow) await diagnose();
    return st;
  }

  // live box: move the grid one cell along the track (between steps: the caller's queue keeps them apart)
  function shiftOne() {
    if (!BOX || lost) return;
    origin[0] += h; shiftN += 1;
    writeUniforms(st.dt || 1 / 120);
    const enc = device.createCommandEncoder({ label: "flip.shift" });
    let pass = enc.beginComputePass();
    pass.setPipeline(pipes.shift); pass.setBindGroup(0, G.shift); pass.dispatchWorkgroups(gx, gy, gz);
    pass.end();
    enc.copyBufferToBuffer(B.velB, 0, B.velA, 0, nodes * 16);
    enc.copyBufferToBuffer(B.phiT1, 0, B.phi, 0, nodes * 4);
    enc.copyBufferToBuffer(B.phiT2, 0, B.p, 0, nodes * 4);
    pass = enc.beginComputePass();
    pass.setPipeline(pipes.fracK); pass.setBindGroup(0, G.fracK); pass.dispatchWorkgroups(gx, gy, gz);
    pass.end();
    device.queue.submit([enc.finish()]);
  }
  // live box, after a frame's substeps of every box of the stretch: the neighbours' water into the shared cells
  function sync() {
    if (!BOX || lost || (!nbLo && !nbHi)) return;
    writeUniforms(st.dt || 1 / 120);
    const enc = device.createCommandEncoder({ label: "flip.sync" });
    const pass = enc.beginComputePass();
    pass.setPipeline(pipes.relax2); pass.setBindGroup(0, G.relax); pass.dispatchWorkgroups(gx, gy, gz);
    pass.end();
    device.queue.submit([enc.finish()]);
  }
  // live box: rows y0..y0+rows of columns x0..x0+w of the target texture, from the track-sized array
  function writeTarget(data, x0, y0, w, rows, t) {
    if (!tgtTex || w <= 0 || rows <= 0) return;
    if (t != null) live.tgtT = t;   // (step 5: the read's time, for the target carried on between reads)
    device.queue.writeTexture({ texture: tgtTex, origin: [x0, y0] }, data, { offset: (y0 * track.nxT + x0) * 16, bytesPerRow: track.nxT * 16, rowsPerImage: rows }, [w, rows]);
  }

  // ?flipdiag=N: every N steps read the fields back and log, over the fluid cells (open and φ < 0):
  // max |div| before the projection (after the combination and gravity) and after it, the largest cell speed
  // and pressure with their cell (i, j, k) and position, plus the step's stats.
  async function diagnose() {
    const bufs = [D.velPre, D.velPost, D.phi, D.p, D.parts];
    await Promise.all(bufs.map((b) => b.mapAsync(GPUMapMode.READ)));
    const [uPre, uPost, ph, pp] = bufs.slice(0, 4).map((b) => new Float32Array(b.getMappedRange()));
    const sxN = nx + 1, syN = sxN * (ny + 1);
    const mx = { divPre: 0, divPost: 0, speed: 0, p: 0 }, at = { divPre: null, divPost: null, speed: null, p: null };
    let fluid = 0, sumDivPost = 0, yTop = -1e9;
    const up = (k, v, i, j, kk) => { if (v > mx[k]) { mx[k] = v; at[k] = [i, j, kk]; } };
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const n = i + sxN * j + syN * k;
      if (!(frac[n * 4 + 3] > 0) || !(ph[n] < 0)) continue;
      fluid++;
      const nxp = n + 1, nyp = n + sxN, nzp = n + syN;
      const aL = frac[n * 4], aR = frac[nxp * 4], aD = frac[n * 4 + 1], aU = frac[nyp * 4 + 1], aB = frac[n * 4 + 2], aF = frac[nzp * 4 + 2];
      const dv = (u) => (aR * u[nxp * 4] - aL * u[n * 4] + aU * u[nyp * 4 + 1] - aD * u[n * 4 + 1] + aF * u[nzp * 4 + 2] - aB * u[n * 4 + 2]) / h;
      const d1 = dv(uPost);
      up("divPre", Math.abs(dv(uPre)), i, j, k); up("divPost", Math.abs(d1), i, j, k);
      sumDivPost += d1;
      const cx = 0.5 * (uPost[n * 4] + uPost[nxp * 4]), cy = 0.5 * (uPost[n * 4 + 1] + uPost[nyp * 4 + 1]), cz = 0.5 * (uPost[n * 4 + 2] + uPost[nzp * 4 + 2]);
      up("speed", Math.hypot(cx, cy, cz), i, j, k); up("p", Math.abs(pp[n]), i, j, k);
      yTop = Math.max(yTop, origin[1] + (j + 0.5) * h);
    }
    const r3 = (v) => +v.toFixed(4);
    // the same split by zone: "open" = x < xShore (cfg.diagShoreX), "shore" = the rest. Cells, then particles.
    const xS = cfg.diagShoreX ?? Infinity;
    const zone = { open: { maxU: 0, at: null, sum2: 0, n: 0 }, shore: { maxU: 0, at: null, sum2: 0, n: 0 } };
    for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const n = i + sxN * j + syN * k;
      if (!(frac[n * 4 + 3] > 0) || !(ph[n] < 0)) continue;
      const nxp = n + 1, nyp = n + sxN, nzp = n + syN;
      const sp = Math.hypot(0.5 * (uPost[n * 4] + uPost[nxp * 4]), 0.5 * (uPost[n * 4 + 1] + uPost[nyp * 4 + 1]), 0.5 * (uPost[n * 4 + 2] + uPost[nzp * 4 + 2]));
      const zn = origin[0] + (i + 0.5) * h < xS ? zone.open : zone.shore;
      zn.sum2 += sp * sp; zn.n++;
      if (sp > zn.maxU) { zn.maxU = sp; zn.at = [i, j, k]; }
    }
    const pf = new Float32Array(bufs[4].getMappedRange()), pu = new Uint32Array(pf.buffer, pf.byteOffset, pf.length);
    const pz = { open: { max: 0, at: null, sum2: 0, n: 0, over005: 0, over02: 0, air: 0 }, shore: { max: 0, at: null, sum2: 0, n: 0, over005: 0, over02: 0, air: 0 } };
    for (let q = 0; q < st.particles; q++) {
      const o = q * 8, x = pf[o], y = pf[o + 1], z = pf[o + 2];
      const sp = Math.hypot(pf[o + 4], pf[o + 5], pf[o + 6]);
      const zn = x < xS ? pz.open : pz.shore;
      zn.n++; zn.sum2 += sp * sp;
      if (sp > 0.05) zn.over005++;
      if (sp > 0.2) zn.over02++;
      if (sp > zn.max) { zn.max = sp; zn.at = [r3(x), r3(y), r3(z), pu[o + 3] & 3]; }
      const ci = Math.min(nx - 1, Math.max(0, Math.floor((x - origin[0]) / h))), cj = Math.min(ny - 1, Math.max(0, Math.floor((y - origin[1]) / h))), ck = Math.min(nz - 1, Math.max(0, Math.floor((z - origin[2]) / h)));
      if (ph[ci + sxN * cj + syN * ck] >= 0) zn.air++;
    }
    const zOut = (g, q) => ({ cellMax: r3(g.maxU), cellAt: g.at, cellRms: r3(Math.sqrt(g.sum2 / Math.max(g.n, 1))), cells: g.n,
      pMax: r3(q.max), pAt: q.at, pRms: r3(Math.sqrt(q.sum2 / Math.max(q.n, 1))), parts: q.n, pOver005: q.over005, pOver02: q.over02, pInAirCell: q.air });
    const where = (c) => c && { ijk: c, x: r3(origin[0] + (c[0] + 0.5) * h), y: r3(origin[1] + (c[1] + 0.5) * h), phi: r3(ph[c[0] + sxN * c[1] + syN * c[2]]) };
    const out = {
      step: st.step, t: r3(st.t), dt: +st.dt.toFixed(5), vol: +st.fluidVolume.toFixed(2), drift: r3(100 * (st.fluidVolume - st.volume0) / st.volume0),
      particles: st.particles, fluid, maxUp: r3(st.maxSpeed), maxU: r3(mx.speed), atU: where(at.speed),
      divPre: r3(mx.divPre), divPost: r3(mx.divPost), atDivPost: where(at.divPost), meanDivPost: +(sumDivPost / Math.max(fluid, 1)).toExponential(2),
      open: zOut(zone.open, pz.open), shore: zOut(zone.shore, pz.shore),
      residual: +st.residual.toExponential(2), pMax: r3(mx.p * h / Math.max(st.dt, 1e-9) / GRAVITY), atP: where(at.p), yTop: r3(yTop), foam: st.foam, spray: st.spray,
    };
    for (const b of bufs) b.unmap();
    console.log("[flip] diag " + JSON.stringify(out));
  }

  return {
    cfg, B, pool, nodesCap, capacity, stats: st, step, submit, collect, cflDt, load, shiftOne, writeTarget, live, setNeighbours, sync,
    get nodes() { return nodes; }, get dims() { return [nx, ny, nz]; }, get h() { return h; }, get origin() { return origin; }, get shift() { return shiftN; }, get sorIters() { return sorIters; }, get omega() { return omega; }, get mg() { return { ...mg }; },
    get bedView() { return bedTex ? bedTex.createView() : null; },
    markLost() { lost = true; },
    destroy() { lost = true; pool.destroy(); if (bedTex) bedTex.destroy(); if (tgtTex) tgtTex.destroy(); bedTex = tgtTex = null; },
  };
}
