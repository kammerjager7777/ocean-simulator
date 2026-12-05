// v0.14 #131 FLIP: the Narrow Band FLIP solver of one box (PLAN.md "NB-FLIP step"). Kernels in flipKernels.js.
// Units: metres, seconds. The scene gives the grid, the bed (WGSL + JS), and the initial φ, velocity and particles.
import { GRAVITY } from "../physics/gravity.js";
import { flipModule, createFlipPool } from "./flipGpu.js";
import { flipKernels, PARTICLE_BYTES, ACC } from "./flipKernels.js";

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
export const flipSolverSources = (bedWgsl) => Object.values(flipKernels(bedWgsl)).map((k) => ["flip." + k.name, k.code]);

// cfg: { nx, ny, nz, h, origin:[x,y,z], capacity, waveSpeed, bedWgsl, bedY(x,z), alpha, kd, kdBand, seed,
//        phi0: Float32Array(nodes), vel0: Float32Array(nodes*4), particles: Float32Array(count*8), count }
export async function createFlipSolver(gpu, cfg) {
  const { device } = gpu;
  const { nx, ny, nz, h, origin, capacity } = cfg;
  const nodes = (nx + 1) * (ny + 1) * (nz + 1);
  const pool = createFlipPool(device);
  const ST = GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC;
  const frac = bedFractions(nx, ny, nz, origin, h, cfg.bedY);
  // the liquid volume of the initial φ, by the same estimator the stats kernel uses
  let volume0 = 0;
  for (let k = 0; k < nz; k++) for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const n = i + (nx + 1) * (j + (ny + 1) * k), w = frac[n * 4 + 3];
    if (w <= 0) continue;
    const ph = cfg.phi0[n], x = origin[0] + (i + 0.5) * h, y = origin[1] + (j + 0.5) * h, z = origin[2] + (k + 0.5) * h;
    const f = y >= cfg.bedY(x, z) ? Math.min(1, Math.max(0, 0.5 - ph / h)) : (ph < 0 ? 1 : 0);
    volume0 += Math.round(f * w * 1024) / 1024;
  }
  volume0 *= h * h * h;

  const B = {
    uni: pool.buffer("flip.uni", 80, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST),
    velA: pool.buffer("flip.velA", nodes * 16, ST, cfg.vel0),
    velB: pool.buffer("flip.velB", nodes * 16, ST),
    velOld: pool.buffer("flip.velOld", nodes * 16, ST),
    frac: pool.buffer("flip.frac", nodes * 16, ST, frac),
    coefA: pool.buffer("flip.coefA", nodes * 16, ST),
    coefB: pool.buffer("flip.coefB", nodes * 16, ST),
    acc: pool.buffer("flip.acc", nodes * 4 * ACC, ST),
    phi: pool.buffer("flip.phi", nodes * 4, ST, cfg.phi0),
    phiT1: pool.buffer("flip.phiT1", nodes * 4, ST),
    phiT2: pool.buffer("flip.phiT2", nodes * 4, ST),
    p: pool.buffer("flip.p", nodes * 4, ST),
    partA: pool.buffer("flip.partA", capacity * PARTICLE_BYTES, ST | GPUBufferUsage.VERTEX),
    partB: pool.buffer("flip.partB", capacity * PARTICLE_BYTES, ST),
    cnt: pool.buffer("flip.cnt", 16, ST, new Uint32Array([cfg.count, 0, 0, 0])),
    ncnt: pool.buffer("flip.ncnt", 16, ST),
    indirect: pool.buffer("flip.indirect", 32, ST | GPUBufferUsage.INDIRECT, new Uint32Array([Math.ceil(cfg.count / 256), 1, 1, 0, 6, cfg.count, 0, 0])),
    stats: pool.buffer("flip.stats", 32, ST),
    read: pool.buffer("flip.read", 64, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
  };
  // ?flipdiag: whole-field readbacks for the per-step diagnostics
  const diagEvery = Math.max(0, Math.round(cfg.diag || 0));
  const RD = GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST;
  const D = diagEvery ? {
    velPre: pool.buffer("flip.diag.velPre", nodes * 16, RD), velPost: pool.buffer("flip.diag.velPost", nodes * 16, RD),
    phi: pool.buffer("flip.diag.phi", nodes * 4, RD), p: pool.buffer("flip.diag.p", nodes * 4, RD),
    parts: pool.buffer("flip.diag.parts", capacity * PARTICLE_BYTES, RD),
  } : null;
  device.queue.writeBuffer(B.partA, 0, cfg.particles, 0, cfg.count * 8);

  let querySet = null, queryBuf = null;
  if (gpu.timestamps) {
    querySet = device.createQuerySet({ type: "timestamp", count: 2 });
    queryBuf = pool.buffer("flip.query", 16, GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC);
  }

  // pipelines with explicit layouts (binding 0 uniform, then the kernel's storage buffers)
  const K = flipKernels(cfg.bedWgsl);
  const pipes = {};
  device.pushErrorScope("validation");
  for (const k of Object.values(K)) {
    if (k.binds.length > 8) throw new Error(`kernel ${k.name} has ${k.binds.length} storage buffers (limit 8)`);
    const layout = device.createBindGroupLayout({
      label: "flip." + k.name,
      entries: [{ binding: 0, visibility: GPUShaderStage.COMPUTE, buffer: { type: "uniform" } },
        ...k.binds.map(([, , acc], i) => ({ binding: i + 1, visibility: GPUShaderStage.COMPUTE, buffer: { type: acc === "rw" ? "storage" : "read-only-storage" } }))],
    });
    k.layout = layout;
    k.module = await flipModule(device, k.code, "flip." + k.name);
    const mk = (constants) => device.createComputePipelineAsync({
      label: "flip." + k.name, layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      compute: { module: k.module, entryPoint: "main", constants },
    });
    if (k.name === "sor") { pipes.sor0 = await mk({ PARITY: 0 }); pipes.sor1 = await mk({ PARITY: 1 }); }
    else if (k.name === "extrap") { pipes.extrap = await mk({ LAST: 0 }); pipes.extrapLast = await mk({ LAST: 1 }); }
    else pipes[k.name] = await mk(undefined);
  }
  const perr = await device.popErrorScope();
  if (perr) throw new Error("pipeline: " + perr.message);

  const bg = (name, map) => device.createBindGroup({
    label: "flip." + name, layout: K[name].layout,
    entries: [{ binding: 0, resource: { buffer: B.uni } },
      ...K[name].binds.map(([v], i) => {
        if (!map[v]) throw new Error(`bind group ${name}: no buffer for ${v}`);
        return { binding: i + 1, resource: { buffer: map[v] } };
      })],
  });
  const G = {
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
    g2p: bg("g2p", { parts: B.partA, vel: B.velA, velOld: B.velOld, phi: B.phi, cnt: B.cnt, stats: B.stats }),
    compact: bg("compact", { parts: B.partA, partsOut: B.partB, phi: B.phi, cnt: B.cnt, ncnt: B.ncnt, acc: B.acc }),
    seed: bg("seed", { partsOut: B.partB, acc: B.acc, phi: B.phi, vel: B.velA, frac: B.frac, ncnt: B.ncnt }),
    finalize: bg("finalize", { ncnt: B.ncnt, cnt: B.cnt, indirect: B.indirect, stats: B.stats }),
    stats: bg("stats", { phi: B.phi, frac: B.frac, p: B.p, coefA: B.coefA, coefB: B.coefB, stats: B.stats }),
  };

  const gx = Math.ceil((nx + 1) / 8), gy = Math.ceil((ny + 1) / 8), gz = Math.ceil((nz + 1) / 4);
  const alpha = cfg.alpha ?? FLIP_ALPHA, kd = cfg.kd ?? DRIFT_KD, kdBand = cfg.kdBand ?? DRIFT_BAND;
  const sorIters = cfg.sorIters ?? SOR_ITERS;
  const smooth = Math.min(1, Math.max(0, cfg.smooth || 0));
  const maccormack = cfg.advect === "mc";
  const smoothN = smooth > 0 ? Math.max(1, Math.round(cfg.smoothN || 1)) : 0;
  const c = cfg.waveSpeed;
  const uni = new ArrayBuffer(80), uf = new Float32Array(uni), uu = new Uint32Array(uni);
  const st = {
    t: 0, step: 0, dt: 0, particles: cfg.count, cells: 0, fluidVolume: volume0, volume0, maxSpeed: cfg.maxSpeed0 ?? c,
    substeps: 0, residual: 0, spray: 0, foam: 0, gpuMs: null, nan: 0, capacity,
  };
  let lost = false;

  function writeUniforms(dt) {
    uu[0] = nx; uu[1] = ny; uu[2] = nz; uu[3] = capacity;
    uf[4] = origin[0]; uf[5] = origin[1]; uf[6] = origin[2]; uf[7] = h;
    uf[8] = dt; uf[9] = st.t; uf[10] = alpha; uf[11] = GRAVITY;
    uf[12] = c; uf[13] = SOR_OMEGA; uf[14] = kd; uf[15] = kdBand;
    uu[16] = st.step; uu[17] = cfg.seed >>> 0; uu[18] = PPC; uf[19] = smooth;
    device.queue.writeBuffer(B.uni, 0, uni);
  }
  writeUniforms(1 / 120);

  // dt = min(1/120, 0.6 h / max|u|), |u|max from the previous step
  const cflDt = () => Math.min(1 / 120, 0.6 * h / Math.max(st.maxSpeed, 1e-3));

  // one substep; resolves when its stats are back
  async function step(dtMax = Infinity) {
    if (lost) return st;
    const dt = Math.min(cflDt(), dtMax);
    writeUniforms(dt);
    device.queue.writeBuffer(B.stats, 0, new Uint32Array(8));
    const enc = device.createCommandEncoder({ label: "flip.step" });
    const diagNow = !!D && st.step % diagEvery === 0;
    const timed = querySet && !diagNow;
    let pass = enc.beginComputePass(timed ? { timestampWrites: { querySet, beginningOfPassWriteIndex: 0, endOfPassWriteIndex: 1 } } : {});
    const grid = (pipe, group) => { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroups(gx, gy, gz); };
    const part = (pipe, group) => { pass.setPipeline(pipe); pass.setBindGroup(0, group); pass.dispatchWorkgroupsIndirect(B.indirect, 0); };
    part(pipes.advectP, G.advectP);                       // 1
    grid(pipes.advectG, G.advectG);                       // 2
    if (maccormack) grid(pipes.advectMC, G.advectMC);
    grid(pipes.clearAcc, G.clearAcc);                     // 3
    part(pipes.p2g, G.p2g);
    if (smoothN % 2 === 1) { grid(pipes.union, G.unionS); grid(pipes.smooth, G.smooth); }   // 4
    else grid(pipes.union, G.union);
    for (let i = 0; i < (smoothN >> 1); i++) { grid(pipes.smooth, G.smoothBack); grid(pipes.smooth, G.smooth); }
    grid(pipes.redInit, G.redInit);
    for (let i = 0; i < 3; i++) { grid(pipes.redIter, G.redIterA); grid(pipes.redIter, G.redIterB); }
    grid(pipes.combine, maccormack ? G.combineMC : G.combine);   // 5, 6
    grid(pipes.divCoef, G.divCoef);                       // 7
    if (diagNow) { pass.end(); enc.copyBufferToBuffer(B.velA, 0, D.velPre, 0, nodes * 16); pass = enc.beginComputePass(); }
    pass.setBindGroup(0, G.sor);                          // 8
    for (let i = 0; i < sorIters; i++) {
      pass.setPipeline(pipes.sor0); pass.dispatchWorkgroups(gx, gy, gz);
      pass.setPipeline(pipes.sor1); pass.dispatchWorkgroups(gx, gy, gz);
    }
    grid(pipes.stats, G.stats);
    grid(pipes.project, G.project);                       // 9
    grid(pipes.extrap, G.extrapAB); grid(pipes.extrap, G.extrapBA); grid(pipes.extrap, G.extrapAB); grid(pipes.extrapLast, G.extrapBA);
    part(pipes.g2p, G.g2p);                               // 10
    part(pipes.compact, G.compact);                       // 11
    grid(pipes.seed, G.seed);
    pass.setPipeline(pipes.finalize); pass.setBindGroup(0, G.finalize); pass.dispatchWorkgroups(1);
    pass.end();
    enc.copyBufferToBuffer(B.partB, 0, B.partA, 0, capacity * PARTICLE_BYTES);
    enc.copyBufferToBuffer(B.stats, 0, B.read, 0, 32);
    if (timed) { enc.resolveQuerySet(querySet, 0, 2, queryBuf, 0); enc.copyBufferToBuffer(queryBuf, 0, B.read, 32, 16); }
    if (diagNow) {
      enc.copyBufferToBuffer(B.velA, 0, D.velPost, 0, nodes * 16);
      enc.copyBufferToBuffer(B.phi, 0, D.phi, 0, nodes * 4);
      enc.copyBufferToBuffer(B.p, 0, D.p, 0, nodes * 4);
      enc.copyBufferToBuffer(B.partA, 0, D.parts, 0, capacity * PARTICLE_BYTES);
    }
    device.queue.submit([enc.finish()]);
    await B.read.mapAsync(GPUMapMode.READ);
    const r = B.read.getMappedRange();
    const s = new Uint32Array(r.slice(0, 32));
    if (timed) { const q = new BigUint64Array(r.slice(32, 48)); st.gpuMs = Number(q[1] - q[0]) / 1e6; }
    B.read.unmap();
    st.t += dt; st.step++; st.dt = dt;
    st.fluidVolume = s[0] / 1024 * h * h * h;
    st.cells = s[1];
    st.residual = s[2] / 1e6;
    st.maxSpeed = s[3] / 65536;
    st.spray = s[4]; st.foam = s[5]; st.particles = s[6]; st.nan = s[7];
    if (diagNow) await diagnose();
    return st;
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
    cfg, B, pool, nodes, dims: [nx, ny, nz], h, origin, capacity, stats: st, step, cflDt,
    markLost() { lost = true; },
  };
}
