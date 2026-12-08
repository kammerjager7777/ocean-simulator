// v0.14 #131 FLIP: WebGPU feature detection, the device, and the one place that owns a box's GPU buffers.
// Only loaded when `flip` is in the URL (dynamic import from main.js). Stays inside the WebGPU spec default
// limits (8 storage buffers per stage, 256 invocations per workgroup, 16 KB workgroup memory, 128 MB per
// binding) so the same kernels run in Chrome and in Safari.

export function flipFallback(reason) {
  const r = String(reason && reason.message ? reason.message : reason);
  console.info("[flip] fallback: " + r);
  globalThis.__flip = { on: false, reason: r };
  return globalThis.__flip;
}

// → { ok:true, device, adapter, format, timestamps, onLost(fn) } or { ok:false, reason }
export async function initFlipGpu({ needBytes = 0 } = {}) {
  if (typeof navigator === "undefined" || !navigator.gpu) return { ok: false, reason: "no WebGPU (navigator.gpu missing)" };
  let adapter = null;
  try { adapter = await navigator.gpu.requestAdapter({ powerPreference: "high-performance" }); }
  catch (e) { return { ok: false, reason: "requestAdapter failed: " + e.message }; }
  if (!adapter) return { ok: false, reason: "no WebGPU adapter" };
  const DEF = 134217728, DEFBUF = 268435456; // spec defaults: 128 MB per storage binding, 256 MB per buffer
  const requiredLimits = {};
  if (needBytes > DEF) {
    const want = Math.min(adapter.limits.maxStorageBufferBindingSize, 268435456);
    if (want < needBytes) return { ok: false, reason: `adapter allows ${want} B per storage binding, box needs ${needBytes} B` };
    requiredLimits.maxStorageBufferBindingSize = want;
    requiredLimits.maxBufferSize = Math.max(DEFBUF, Math.min(adapter.limits.maxBufferSize, 268435456));
  }
  const timestamps = adapter.features.has("timestamp-query");
  let device = null;
  try { device = await adapter.requestDevice({ requiredLimits, requiredFeatures: timestamps ? ["timestamp-query"] : [] }); }
  catch (e) { return { ok: false, reason: "requestDevice failed: " + e.message }; }
  if (!device) return { ok: false, reason: "no WebGPU device" };
  const lostFns = [];
  device.lost.then((info) => { for (const f of lostFns) f("device lost: " + (info && info.message || info && info.reason || "unknown")); });
  const format = navigator.gpu.getPreferredCanvasFormat();
  return { ok: true, device, adapter, format, timestamps, onLost: (f) => lostFns.push(f) };
}

// Shader modules are cached per device by their source, so the up-front compile below is the only compile.
const moduleCache = new WeakMap();
async function compileOne(device, code, label) {
  let cache = moduleCache.get(device);
  if (!cache) { cache = new Map(); moduleCache.set(device, cache); }
  if (cache.has(code)) return cache.get(code);
  const module = device.createShaderModule({ code, label });
  const info = await module.getCompilationInfo();
  const lines = code.split("\n");
  const errors = info.messages.filter((x) => x.type === "error")
    .map((e) => `WGSL error in ${label}:${e.lineNum}: ${e.message} | ${(lines[e.lineNum - 1] || "").trim()}`);
  const r = { module, errors };
  cache.set(code, r);
  return r;
}

// Compile every WGSL module of the page before any pipeline is made: sources = [[label, code], ...].
// Throws one error listing every compile error of every module, joined with " || ".
export async function flipCompileAll(device, sources) {
  const all = await Promise.all(sources.map(([label, code]) => compileOne(device, code, label)));
  const errors = all.flatMap((r) => r.errors);
  if (errors.length) throw new Error(errors.join(" || "));
}

// One module (from the cache when flipCompileAll has seen it); throws with all of its errors.
export async function flipModule(device, code, label) {
  const r = await compileOne(device, code, label);
  if (r.errors.length) throw new Error(r.errors.join(" || "));
  return r.module;
}

// Buffer pool of one box: every GPU buffer goes through here so a box can be freed in one call (2b).
export function createFlipPool(device) {
  const all = [];
  let bytes = 0;
  return {
    buffer(label, size, usage, data = null) {
      const sz = Math.max(16, Math.ceil(size / 4) * 4);
      const b = device.createBuffer({ label, size: sz, usage, mappedAtCreation: !!data });
      if (data) {
        new data.constructor(b.getMappedRange(), 0, data.length).set(data);
        b.unmap();
      }
      all.push(b); bytes += sz;
      return b;
    },
    get bytes() { return bytes; },
    destroy() { for (const b of all) b.destroy(); all.length = 0; bytes = 0; },
  };
}
