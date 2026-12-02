// Reef bed parity (#41): the JS bed (island.js sandbarBed) against the GLSL one (ISLAND_GLSL islandBedD) on
// the GPU, read back from a headless page, at 6000 points a sea size: 2000 over the whole map and 4000 over
// the reef (face to Rbank), a third of them in the passes. Prints max |dy| (m); fails over 1e-3 m.
// usage (from a folder with playwright): node reef-parity.mjs <page url, e.g. http://127.0.0.1:4233/new/index.html> [extra query]
import { chromium } from "playwright";
// The extra query is appended with its own "&" (a bare "reef=old" was glued onto notext=1 and never applied).
const base = process.argv[2], extra = ((a) => (a && !a.startsWith("&") ? "&" + a : a))(process.argv[3] || "");
const b = await chromium.launch({ args: ["--use-angle=metal", "--enable-gpu", "--ignore-gpu-blocklist"] });
let worst = 0;
for (const L of [100, 250, 1000]) {
  const p = await b.newPage();
  await p.goto(`${base}?island=1&islandtype=reef&size=${L}&notext=1${extra}`, { waitUntil: "load", timeout: 30000 });
  const r = await p.evaluate(async (L) => {
    const m = await import(new URL("src/physics/island.js", location.href).href);
    const I = m.islandAt(L, m.clampShelfDepth(60, L, "reef"), "reef"), D = I.depth;
    let seed = 7; const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const N = 6000, pts = new Float32Array(N * 4);
    const ch = I.reef ? I.reef.ch.slice(0, I.reef.nCh) : [0];
    for (let i = 0; i < N; i += 1) {
      let x, z;
      if (i < 2000) { x = I.cx + (rnd() - 0.5) * I.mapSpan; z = I.cz + (rnd() - 0.5) * I.mapSpan; }
      else {
        const a = i < 3300 ? ch[i % ch.length] + (rnd() - 0.5) * 0.3 : rnd() * 2 * Math.PI;
        const rr = (I.Rface - 10) + rnd() * (I.Rbank * 1.12 - I.Rface + 10);
        x = I.cx + rr * Math.cos(a); z = I.cz + rr * Math.sin(a);
      }
      pts[i * 4] = x; pts[i * 4 + 1] = z;
    }
    const c = document.createElement("canvas"); const gl = c.getContext("webgl2"); gl.getExtension("EXT_color_buffer_float");
    const W = 100, H = N / W;
    const sh = (t, src) => { const s = gl.createShader(t); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    const pr = gl.createProgram();
    gl.attachShader(pr, sh(gl.VERTEX_SHADER, "#version 300 es\nvoid main(){ vec2 v = vec2(float((gl_VertexID & 1) * 4 - 1), float((gl_VertexID >> 1) * 4 - 1)); gl_Position = vec4(v, 0.0, 1.0); }"));
    gl.attachShader(pr, sh(gl.FRAGMENT_SHADER, "#version 300 es\nprecision highp float;\nprecision highp int;\n" + m.ISLAND_GLSL + "\nuniform highp sampler2D uPts; uniform float uD; out vec4 o;\nvoid main(){ vec2 p = texelFetch(uPts, ivec2(gl_FragCoord.xy), 0).xy; o = vec4(islandBedD(p, uD), 0.0, 0.0, 1.0); }"));
    gl.linkProgram(pr); if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr));
    gl.useProgram(pr);
    const tx = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, tx); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, pts);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    const ot = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, ot); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, W, H, 0, gl.RGBA, gl.FLOAT, null);
    const fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, ot, 0);
    gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tx); gl.uniform1i(gl.getUniformLocation(pr, "uPts"), 0); gl.uniform1f(gl.getUniformLocation(pr, "uD"), D);
    m.setIslandUniforms(gl, pr, I);
    gl.viewport(0, 0, W, H); gl.drawArrays(gl.TRIANGLES, 0, 3);
    const out = new Float32Array(N * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, out);
    let mx = 0, at = null, inCh = 0, rng = [1e9, -1e9];
    for (let i = 0; i < N; i += 1) {
      const y = m.sandbarBed(pts[i * 4], pts[i * 4 + 1], D, I), d = Math.abs(y - out[i * 4]);
      rng[0] = Math.min(rng[0], y); rng[1] = Math.max(rng[1], y);
      if (d > mx) { mx = d; at = [+pts[i * 4].toFixed(2), +pts[i * 4 + 1].toFixed(2), +y.toFixed(4), +out[i * 4].toFixed(4)]; }
    }
    return { L, D, reef: !!I.reef, reefOld: m.REEF_MODE.old, n: N, maxAbs: mx, at, yRange: rng.map((v) => +v.toFixed(2)), err: gl.getError() };
  }, L);
  console.log(`size ${r.L} shelf ${r.D} m  irregular=${r.reef} reefOld=${r.reefOld}  points ${r.n}  max|dy| ${r.maxAbs.toExponential(2)} m  worst at x,z,js,gpu ${JSON.stringify(r.at)}  bed range ${JSON.stringify(r.yRange)}  glErr ${r.err}`);
  worst = Math.max(worst, r.maxAbs); await p.close();
}
await b.close();
console.log(worst <= 1e-3 ? `PARITY OK (max ${worst.toExponential(2)} m <= 1e-3)` : `PARITY FAILED (max ${worst.toExponential(2)} m)`); process.exit(worst <= 1e-3 ? 0 : 1);
