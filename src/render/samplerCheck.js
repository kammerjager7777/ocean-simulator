// Dev check (?samplercheck=1 or ?gldebug=1): walk the active sampler uniforms of
// every linked program and report the texture unit each one is set to. Two
// samplers of different types on the same unit make the draw INVALID_OPERATION
// ("Two textures of different types use the same sampler location"). ANGLE on
// the Mac rejects that draw; some drivers do not. The check runs on the program
// about to be drawn, and once more over every linked program a few seconds
// after load, so a sampler that is never drawn is still reported.

const FLAG = typeof location !== "undefined" && /[?&](samplercheck|gldebug)=1/.test(location.search);

function typeName(gl, t) {
  const pairs = [
    ["SAMPLER_2D", "sampler2D"],
    ["SAMPLER_3D", "sampler3D"],
    ["SAMPLER_CUBE", "samplerCube"],
    ["SAMPLER_2D_SHADOW", "sampler2DShadow"],
    ["SAMPLER_2D_ARRAY", "sampler2DArray"],
    ["SAMPLER_2D_ARRAY_SHADOW", "sampler2DArrayShadow"],
    ["SAMPLER_CUBE_SHADOW", "samplerCubeShadow"],
    ["INT_SAMPLER_2D", "isampler2D"],
    ["INT_SAMPLER_3D", "isampler3D"],
    ["INT_SAMPLER_CUBE", "isamplerCube"],
    ["INT_SAMPLER_2D_ARRAY", "isampler2DArray"],
    ["UNSIGNED_INT_SAMPLER_2D", "usampler2D"],
    ["UNSIGNED_INT_SAMPLER_3D", "usampler3D"],
    ["UNSIGNED_INT_SAMPLER_CUBE", "usamplerCube"],
    ["UNSIGNED_INT_SAMPLER_2D_ARRAY", "usampler2DArray"],
  ];
  for (const [k, name] of pairs) if (gl[k] != null && t === gl[k]) return name;
  return null;
}

export function samplerUnitReport(gl, program) {
  const n = gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS);
  const samplers = [];
  for (let i = 0; i < n; i += 1) {
    const info = gl.getActiveUniform(program, i);
    if (!info) continue;
    const tn = typeName(gl, info.type);
    if (!tn) continue;
    const loc = gl.getUniformLocation(program, info.name);
    let unit = null;
    if (loc) {
      try { unit = gl.getUniform(program, loc); } catch (e) { unit = null; }
    }
    samplers.push({ name: info.name.replace(/\[0\]$/, ""), type: tn, unit });
  }
  const byUnit = new Map();
  for (const s of samplers) {
    const k = String(s.unit);
    if (!byUnit.has(k)) byUnit.set(k, []);
    byUnit.get(k).push(s);
  }
  const collisions = [];
  for (const [unit, arr] of byUnit) {
    const types = new Set(arr.map((s) => s.type));
    if (types.size > 1) collisions.push({ unit, samplers: arr });
  }
  return { samplers, collisions };
}

function fmt(samplers) {
  return samplers.map((s) => `${s.name}@${s.unit}:${s.type}`).join(", ");
}

function install() {
  if (!FLAG || typeof WebGL2RenderingContext === "undefined") return;
  const P = WebGL2RenderingContext.prototype;
  if (P.__samplerCheck) return;
  P.__samplerCheck = true;
  const linked = [];
  const logged = new WeakMap();
  const origLink = P.linkProgram;
  P.linkProgram = function (program) {
    origLink.call(this, program);
    linked.push({ gl: this, program });
  };
  const reportOne = (gl, program, why) => {
    if (!program || !gl.isProgram(program)) return;
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return;
    const rep = samplerUnitReport(gl, program);
    if (!rep.samplers.length) return;
    const sig = fmt(rep.samplers);
    if (logged.get(program) === sig) return;
    logged.set(program, sig);
    const idx = linked.findIndex((e) => e.program === program) + 1;
    console.info(`[samplercheck] ${why} prog ${idx}: ${sig}`);
    if (rep.collisions.length) {
      for (const c of rep.collisions) {
        console.error(`[samplercheck] collision prog ${idx} unit ${c.unit}: ` + c.samplers.map((s) => `${s.name}:${s.type}`).join(" vs "));
      }
    }
  };
  const checkCurrent = (gl) => {
    const program = gl.getParameter(gl.CURRENT_PROGRAM);
    if (program) reportOne(gl, program, "draw");
  };
  for (const name of ["drawArrays", "drawElements", "drawArraysInstanced", "drawElementsInstanced", "drawRangeElements"]) {
    const orig = P[name];
    if (typeof orig !== "function") continue;
    P[name] = function (...args) {
      checkCurrent(this);
      return orig.apply(this, args);
    };
  }
  const scanAll = () => {
    for (const e of linked) reportOne(e.gl, e.program, "linked");
  };
  setTimeout(scanAll, 6000);
  globalThis.__samplerCheckScan = scanAll;
}
install();
