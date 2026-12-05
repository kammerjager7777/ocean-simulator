// v0.14 #131 FLIP: debug views of a box. Particles (camera-facing quads coloured by speed, spray white, foam
// yellow), the z mid-plane slice (φ and |u|), and the HUD text.
import { flipModule } from "./flipGpu.js";
import { flipPrelude, SAMPLE_VEL, SAMPLE_PHI, PARTICLE_BYTES } from "./flipKernels.js";

export const CAM_WGSL = /* wgsl */`
struct Cam {
  vp: mat4x4<f32>,
  eye: vec4<f32>,
  right: vec4<f32>,
  up: vec4<f32>,
  sun: vec4<f32>,
  box0: vec4<f32>,   // box origin, h
  box1: vec4<f32>,   // box size, wave speed c
  misc: vec4<f32>,   // viewport w, h, still water y, time
};
`;
export const CAM_BYTES = 176;

export function flipDebugCode(bedWgsl) {
  // ---- particles ----
  const pCode = CAM_WGSL + /* wgsl */`
@group(0) @binding(0) var<uniform> cam: Cam;
struct VO { @builtin(position) pos: vec4<f32>, @location(0) uv: vec2<f32>, @location(1) col: vec3<f32> };
@vertex fn vs(@builtin(vertex_index) vi: u32, @location(0) pos: vec3<f32>, @location(1) flags: u32, @location(2) vel: vec3<f32>) -> VO {
  let q = array<vec2<f32>, 6>(vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, -1.0), vec2<f32>(1.0, 1.0), vec2<f32>(-1.0, 1.0));
  let uv = q[vi];
  var o: VO;
  var r = 0.22 * cam.box0.w;
  let s = clamp(length(vel) / (1.45 * cam.box1.w), 0.0, 1.0);
  var col = mix(vec3<f32>(0.02, 0.07, 0.38), vec3<f32>(1.0), s);     // dark blue at rest → white at 1.45 c
  if ((flags & 2u) != 0u) { col = vec3<f32>(1.0, 0.86, 0.1); }       // foam
  if ((flags & 1u) != 0u) { col = vec3<f32>(1.0); r *= 1.3; }        // spray
  let w = pos + (cam.right.xyz * uv.x + cam.up.xyz * uv.y) * r;
  o.pos = cam.vp * vec4<f32>(w, 1.0);
  o.uv = uv; o.col = col;
  return o;
}
@fragment fn fs(i: VO) -> @location(0) vec4<f32> {
  let d = dot(i.uv, i.uv);
  if (d > 1.0) { discard; }
  return vec4<f32>(i.col * (1.0 - 0.35 * d), 1.0);
}`;
  // ---- slice: φ (top) and |u| (bottom) on the z mid-plane ----
  const sCode = flipPrelude(bedWgsl) + CAM_WGSL + /* wgsl */`
@group(0) @binding(1) var<storage, read> phi: array<f32>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
@group(1) @binding(0) var<uniform> cam: Cam;
` + SAMPLE_VEL("vel") + SAMPLE_PHI("phi") + /* wgsl */`
@vertex fn vs(@builtin(vertex_index) vi: u32) -> @builtin(position) vec4<f32> {
  let q = array<vec2<f32>, 3>(vec2<f32>(-1.0, -1.0), vec2<f32>(3.0, -1.0), vec2<f32>(-1.0, 3.0));
  return vec4<f32>(q[vi], 0.0, 1.0);
}
fn ramp(s: f32) -> vec3<f32> {
  let t = clamp(s, 0.0, 1.0) * 4.0;
  let c0 = vec3<f32>(0.02, 0.03, 0.2); let c1 = vec3<f32>(0.1, 0.4, 0.9); let c2 = vec3<f32>(0.2, 0.9, 0.7); let c3 = vec3<f32>(1.0, 0.9, 0.2); let c4 = vec3<f32>(1.0);
  if (t < 1.0) { return mix(c0, c1, t); } else if (t < 2.0) { return mix(c1, c2, t - 1.0); } else if (t < 3.0) { return mix(c2, c3, t - 2.0); }
  return mix(c3, c4, t - 3.0);
}
@fragment fn fs(@builtin(position) fc: vec4<f32>) -> @location(0) vec4<f32> {
  let W = cam.misc.x; let H = cam.misc.y;
  let n = vec3<f32>(NN());
  let m = 10.0;
  let pw = W - 2.0 * m;
  let ph = pw * n.y / n.x;
  let top0 = 0.5 * H - ph - 6.0; let top1 = 0.5 * H + 6.0;
  var panel = -1; var y0 = 0.0;
  if (fc.y >= top0 && fc.y < top0 + ph) { panel = 0; y0 = top0; }
  if (fc.y >= top1 && fc.y < top1 + ph) { panel = 1; y0 = top1; }
  if (panel < 0 || fc.x < m || fc.x >= m + pw) { return vec4<f32>(0.06, 0.07, 0.09, 1.0); }
  let g = vec3<f32>((fc.x - m) / pw * n.x, (1.0 - (fc.y - y0) / ph) * n.y, 0.5 * n.z);
  let x = P.org.xyz + g * HH();
  let v = phi_phi(g);
  let px = n.x * HH() / pw;   // metres per pixel
  if (x.y < bedY(x.x, x.z)) { return vec4<f32>(0.30, 0.25, 0.18, 1.0); }
  var col = vec3<f32>(0.0);
  if (panel == 0) {
    if (v < 0.0) { col = mix(vec3<f32>(0.10, 0.30, 0.85), vec3<f32>(0.02, 0.08, 0.40), clamp(-v / (PHI_MAX * HH()), 0.0, 1.0)); }
    col = mix(vec3<f32>(1.0), col, smoothstep(0.8 * px, 1.6 * px, abs(v)));
  } else {
    if (v < 0.0) { col = ramp(length(vel_vel(g)) / (1.45 * cam.box1.w)); }
  }
  return vec4<f32>(col, 1.0);
}`;
  return { pCode, sCode };
}
export const flipDebugSources = (bedWgsl) => { const c = flipDebugCode(bedWgsl); return [["flip.dbg.particles", c.pCode], ["flip.dbg.slice", c.sCode]]; };

export async function createFlipDebug(gpu, solver, camBuf, bedWgsl, { depthFormat = "depth32float" } = {}) {
  const { device, format } = gpu;
  const { B } = solver;

  const { pCode, sCode } = flipDebugCode(bedWgsl);
  const pMod = await flipModule(device, pCode, "flip.dbg.particles");
  const camLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } }] });
  const camGroup = device.createBindGroup({ layout: camLayout, entries: [{ binding: 0, resource: { buffer: camBuf } }] });
  const pPipe = await device.createRenderPipelineAsync({
    label: "flip.dbg.particles", layout: device.createPipelineLayout({ bindGroupLayouts: [camLayout] }),
    vertex: {
      module: pMod, entryPoint: "vs",
      buffers: [{ arrayStride: PARTICLE_BYTES, stepMode: "instance", attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x3" }, { shaderLocation: 1, offset: 12, format: "uint32" }, { shaderLocation: 2, offset: 16, format: "float32x3" }] }],
    },
    fragment: { module: pMod, entryPoint: "fs", targets: [{ format }] },
    primitive: { topology: "triangle-list", cullMode: "none" },
    depthStencil: { format: depthFormat, depthWriteEnabled: true, depthCompare: "less" },
  });

  const sMod = await flipModule(device, sCode, "flip.dbg.slice");
  const sLayout = device.createBindGroupLayout({ entries: [
    { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "uniform" } },
    { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } },
    { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: { type: "read-only-storage" } }] });
  const sGroup = device.createBindGroup({ layout: sLayout, entries: [B.uni, B.phi, B.velA].map((buffer, binding) => ({ binding, resource: { buffer } })) });
  const sPipe = await device.createRenderPipelineAsync({
    label: "flip.dbg.slice", layout: device.createPipelineLayout({ bindGroupLayouts: [sLayout, camLayout] }),
    vertex: { module: sMod, entryPoint: "vs" },
    fragment: { module: sMod, entryPoint: "fs", targets: [{ format }] },
    primitive: { topology: "triangle-list" },
    depthStencil: { format: depthFormat, depthWriteEnabled: false, depthCompare: "always" },
  });

  // ---- HUD ----
  const hud = document.createElement("pre");
  hud.id = "flip-hud";
  hud.style.cssText = "position:absolute;left:10px;top:8px;margin:0;font:12px/1.35 ui-monospace,Menlo,monospace;color:#fff;background:rgba(8,16,28,.55);padding:6px 9px;border-radius:6px;pointer-events:none;white-space:pre";

  return {
    camLayout, camGroup, hud,
    drawParticles(pass) { pass.setPipeline(pPipe); pass.setBindGroup(0, camGroup); pass.setVertexBuffer(0, B.partA); pass.drawIndirect(B.indirect, 16); },
    drawSlice(pass) { pass.setPipeline(sPipe); pass.setBindGroup(0, sGroup); pass.setBindGroup(1, camGroup); pass.draw(3); },
    setHud(s, extra = "") {
      const drift = s.volume0 > 0 ? (100 * (s.fluidVolume - s.volume0) / s.volume0) : 0;
      hud.textContent =
        `FLIP tank  t ${s.t.toFixed(3)} s  step ${s.step}  dt ${(s.dt * 1000).toFixed(2)} ms  substeps ${s.substeps}\n` +
        `particles ${s.particles} / ${s.capacity}  fluid cells ${s.cells}\n` +
        `volume ${s.fluidVolume.toFixed(1)} m³ (start ${s.volume0.toFixed(1)}, ${drift >= 0 ? "+" : ""}${drift.toFixed(2)} %)\n` +
        `max speed ${s.maxSpeed.toFixed(2)} m/s  residual ${s.residual.toExponential(2)} 1/s\n` +
        `spray ${s.spray}  foam ${s.foam}${s.gpuMs != null ? `  gpu ${s.gpuMs.toFixed(1)} ms/step` : ""}${s.nan ? `  NaN ${s.nan}` : ""}${extra}`;
    },
  };
}
