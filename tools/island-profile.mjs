// Island profile self-check. node tools/island-profile.mjs [--report]
// 1. Runs the GLSL text the shaders use (ISLAND_CORE_GLSL, transpiled to JS) against the JS
//    sandbarBed / islandVisMap on a grid, both types, 5 / 10 / 40 / 80 m, three sea sizes:
//    they must agree to a millimetre.
// 2. Shape: C0 and C1 at every join, the floor reached at Rbank with ~0 slope, no NaN,
//    the reef flat nearly flat, the beach shoreface on its Dean curve and concave.
// 3. Visual sister: monotone, C1 at the keep depth, never under the drawn floor, -depth on it.
// 4. Reach: every sea reaches the set depth at the wall; one that already did at 0.20 is
//    bit-identical to the unfitted profile. --reach prints the table.
// --report prints the reach table and the PROFILE.txt numbers for a 250 m sea.
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);

const I_ = await import("../src/physics/island.js");
const { bedRelief, VISUAL_CUT } = await import("../src/render/seabed.js");
const { islandAt, sandbarBed, islandVisMap, islandFloorSink, islandUniformVecs, ISLAND_CORE_GLSL } = I_;

const fails = [];
const fail = (msg) => { fails.push(msg); };

// ---- the GLSL core as JS -------------------------------------------------------------
function glslToJs(src) {
  let s = src.replace(/\/\/.*$/gm, "");
  s = s.replace(/\bfloat\s+(\w+)\s*\(([^)]*)\)\s*\{/g, (_, name, args) =>
    `function ${name}(${args.split(",").map((a) => a.trim().split(/\s+/).pop()).filter(Boolean).join(", ")}) {`);
  s = s.replace(/\b(?:const\s+)?(?:float|int|bool)\s+(?=\w)/g, "let ");
  if (/\b(vec[234]|mat[234]|uniform)\b/.test(s)) throw new Error("ISLAND_CORE_GLSL must stay scalar");
  return s;
}
const f32 = Math.fround;
const glslMath = {
  sin: Math.sin, cos: Math.cos, exp: Math.exp, sqrt: Math.sqrt, abs: Math.abs, pow: Math.pow,
  atan: (y, x) => (x === undefined ? Math.atan(y) : Math.atan2(y, x)),
  max: Math.max, min: Math.min,
  clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
  smoothstep: (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); },
  mix: (a, b, t) => a + (b - a) * t,
};
const coreJs = glslToJs(ISLAND_CORE_GLSL);
function glslFor(I) {
  const u = islandUniformVecs(I);
  // Uniforms go to the card as float32.
  const v4 = (a) => ({ x: f32(a[0]), y: f32(a[1]), z: f32(a[2]), w: f32(a[3]) });
  const names = Object.keys(glslMath);
  const fn = new Function("uIsA", "uIsB", "uIsC", "uIsD", "uIsE", ...names,
    `${coreJs}\nreturn { islandBedRel, islandVisMap, islandFloorSink };`);
  return fn(v4(u.uIsA), v4(u.uIsB), v4(u.uIsC), v4(u.uIsD), v4(u.uIsE), ...names.map((k) => glslMath[k]));
}

// ---- helpers --------------------------------------------------------------------------
const lumpAt = (th) => 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4);
// A point at lump-normalised radius r on angle th.
const at = (r, th) => { const r0 = r * Math.max(1 + lumpAt(th), 0.75); return [r0 * Math.cos(th), r0 * Math.sin(th)]; };
const prof = (I, D, th) => (r) => { const [x, z] = at(r, th); return sandbarBed(x, z, D, I); };
// Angles where the spur term is 0, so the radial shape is the bare profile.
const TH0 = (Math.PI - 0.8) / 7;
const ANGLES = [TH0, 0.3, 1.9, 3.4, 4.8];
const slopeAt = (f, r, h = 1e-3) => (f(r + h) - f(r - h)) / (2 * h);

const DEPTHS = [5, 10, 20, 40, 80];
const SIZES = [60, 100, 180, 250, 1000];
const TYPES = ["reef", "beach"];

for (const size of SIZES) for (const type of TYPES) for (const D of DEPTHS) {
  const I = islandAt(size, D, type);
  const tag = `${type} L=${size} D=${D}`;
  const G = glslFor(I);
  // 1. parity on a grid over the whole map, and the visual sister on the box.
  let maxBed = 0, maxVis = 0, nan = 0;
  const half = I.mapSpan / 2;
  const n = 181;
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const x = -half + (2 * half * i) / (n - 1) + 0.013, z = -half + (2 * half * j) / (n - 1) - 0.007;
    const a = sandbarBed(x, z, D, I);
    const b = G.islandBedRel(f32(x - I.cx), f32(z - I.cz), f32(D));
    if (!Number.isFinite(a) || !Number.isFinite(b)) { nan += 1; continue; }
    maxBed = Math.max(maxBed, Math.abs(a - b));
    const T = VISUAL_CUT * (-D + bedRelief(x, z, size, D));
    const va = islandFloorSink(islandVisMap(a, T, D, I.visKeep), T);
    const vb = G.islandFloorSink(G.islandVisMap(b, f32(T), f32(D)), f32(T));
    if (!Number.isFinite(va) || !Number.isFinite(vb)) { nan += 1; continue; }
    maxVis = Math.max(maxVis, Math.abs(va - vb));
  }
  if (nan) fail(`${tag}: ${nan} NaN samples`);
  if (maxBed > 1e-3) fail(`${tag}: GLSL bed differs from sandbarBed by ${maxBed.toFixed(5)} m`);
  if (maxVis > 1e-3) fail(`${tag}: GLSL visual floor differs from JS by ${maxVis.toFixed(5)} m`);

  // 2. joins, C0 and C1, on several angles.
  const joins = [["Rberm", I.Rberm], ["Rt0", I.Rt0], ["Rbank", I.Rbank]];
  if (type === "beach") joins.push(["Rbeach", I.Rbeach]);
  else joins.push(["join0", I.Rface - I.ease], ["join1", I.Rface + I.ease], ["Rshelf", I.Rshelf]);
  for (const th of ANGLES) {
    const f = prof(I, D, th);
    for (const [name, R] of joins) {
      const e = 1e-5;
      const step = Math.abs(f(R + e) - f(R - e));
      if (step > 1e-3) fail(`${tag} th=${th.toFixed(2)}: step ${step.toFixed(4)} m at ${name}`);
      // One-sided slopes 0.1 mm off the join: a small sea's steep toe curves fast, and a wider
      // window would read that curvature as a kink.
      const sl = slopeAt(f, R - 1e-4, 5e-5), sr = slopeAt(f, R + 1e-4, 5e-5);
      if (Math.abs(sl - sr) > 0.01) fail(`${tag} th=${th.toFixed(2)}: kink ${sl.toFixed(4)} -> ${sr.toFixed(4)} at ${name}`);
    }
    // Floor at Rbank, slope ~0 there.
    const yb = f(I.Rbank - 1e-6);
    if (Math.abs(yb + Math.max(D, 0.5)) > 1e-3) fail(`${tag}: bed at Rbank is ${yb.toFixed(4)}, not the floor`);
    const sb = slopeAt(f, I.Rbank - 2e-5, 1e-5);
    if (Math.abs(sb) > 0.005) fail(`${tag}: slope ${sb.toFixed(4)} where the toe lands on the floor`);
    // No step anywhere: a dense radial walk, max change per 5 cm.
    let maxJump = 0, peakSlope = 0;
    for (let r = 0.5; r < I.Rbank + 5; r += 0.05) {
      const d = Math.abs(f(r + 0.05) - f(r));
      maxJump = Math.max(maxJump, d);
      if (r > I.Rt0) peakSlope = Math.max(peakSlope, d / 0.05);
    }
    // A small sea steepens its toe to reach the floor in the box, so the cliff line follows the toe's own peak.
    if (maxJump > 0.05 * Math.max(0.6, 1.6 * I.toeSlope + 0.02)) fail(`${tag} th=${th.toFixed(2)}: ${maxJump.toFixed(4)} m change over 5 cm (a cliff)`);
    if (peakSlope > 1.6 * I.toeSlope + 0.02) fail(`${tag}: toe peak slope ${peakSlope.toFixed(3)} > 1.6 x mean ${I.toeSlope.toFixed(3)}`);
  }
  // Shape of each type on the bare angle.
  const f = prof(I, D, TH0);
  if (type === "reef") {
    for (let r = I.Rface + I.ease; r <= I.Rt0; r += 0.25) {
      const s = Math.abs(slopeAt(f, r));
      if (s > 0.05) fail(`${tag}: reef flat slope ${s.toFixed(3)} at r=${r.toFixed(1)}`);
    }
  } else {
    // Dean on the shoreface, within a millimetre.
    let worst = 0;
    for (let r = I.Rbeach + 0.5; r < I.Rt0; r += 0.5) {
      const x = r - I.Rbeach;
      // Less the berm crest (a 4 m Gaussian at Rberm), the only decoration this close in.
      const want = -I.deanA * (Math.pow(x + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3)) + 0.16 * I.peak * Math.exp(-(((r - I.Rberm) / 4) ** 2));
      worst = Math.max(worst, Math.abs(f(r) - want));
    }
    if (worst > 1e-3) fail(`${tag}: shoreface off its Dean curve by ${worst.toFixed(4)} m`);
    // Concave from the waterline to the floor: the downslope never steepens. When a small sea
    // has to steepen the toe past the shoreface slope to reach the floor in the box, only the
    // shoreface must be concave; the toe then rises once to its shoulder slope and falls to 0.
    const fitted = I.fit !== "none";
    if (fitted) {
      let up = true, last = -Infinity;
      const span = I.Rbank - I.Rt0, h = Math.min(0.05, span / 400);
      for (let r = I.Rt0 + h; r < I.Rbank - h; r += span / 200) {
        const s = -slopeAt(f, r, h);
        if (up && s < last - 2e-3) up = false;
        else if (!up && s > last + 2e-3) { fail(`${tag}: fitted toe slope not single-peaked at r=${r.toFixed(1)}`); break; }
        last = s;
      }
    }
    let prev = Infinity;
    for (let r = I.Rbeach; r < (fitted ? I.Rt0 : I.Rbank); r += 0.5) {
      const s = -slopeAt(f, r, 0.05);
      if (s > prev + 2e-3) { fail(`${tag}: beach steepens offshore at r=${r.toFixed(1)} (${prev.toFixed(4)} -> ${s.toFixed(4)})`); break; }
      prev = s;
    }
  }
  // 3. Visual sister along the bare angle: monotone in r, never under the drawn floor,
  // the real height in the shallows, and C1 (no slope jump bigger than the physics one).
  {
    let prevV = Infinity, worstC1 = 0;
    for (let r = 0.5; r < I.Rbank + 5; r += 0.1) {
      const [x, z] = at(r, TH0);
      const T = VISUAL_CUT * (-D + bedRelief(x, z, size, D));
      const y = sandbarBed(x, z, D, I);
      const v = islandVisMap(y, T, D, I.visKeep);
      if (v < T - 1e-6) { fail(`${tag}: visual bed under the drawn floor at r=${r.toFixed(1)}`); break; }
      if (y > -Math.min(I.visKeep, 0.75 * -T) + 1e-9 && Math.abs(v - y) > 1e-9) { fail(`${tag}: shallows not at real height at r=${r.toFixed(1)}`); break; }
      prevV = v;
    }
    // The map alone: monotone and C1 at the keep depth.
    for (const T of [-0.38 * D, -0.38 * D + 0.6, -0.38 * D - 0.6]) {
      if (T >= -0.05) continue;
      const K = Math.min(I.visKeep, 0.75 * -T);
      let last = Infinity;
      for (let y = 0; y >= -D; y -= 0.01) {
        const v = islandVisMap(y, T, D, I.visKeep);
        if (v > last + 1e-9) { fail(`${tag}: visual map not monotone at y=${y.toFixed(2)}`); break; }
        last = v;
      }
      const vd = islandVisMap(-D, T, D, I.visKeep);
      if (Math.abs(vd - T) > 1e-6 && (-K - T) / (D - K) >= 0.02) fail(`${tag}: -depth maps to ${vd.toFixed(3)}, not the floor ${T.toFixed(3)}`);
      const sA = (islandVisMap(-K + 0.002, T, D, I.visKeep) - islandVisMap(-K + 0.001, T, D, I.visKeep)) / 0.001;
      const sB = (islandVisMap(-K - 0.001, T, D, I.visKeep) - islandVisMap(-K - 0.002, T, D, I.visKeep)) / 0.001;
      worstC1 = Math.max(worstC1, Math.abs(sA - sB));
    }
    if (worstC1 > 0.01) fail(`${tag}: visual map kinks at the keep depth (${worstC1.toFixed(4)})`);
  }
}

// ---- reached vs set depth --------------------------------------------------------------
// Physics bed on the square inset a flat margin (0.04 L) inside the wall, over 720 angles:
// the shallowest point is what the box shows as its floor at the wall. Every sea must reach
// the set depth within a centimetre. A sea whose unfitted profile (foreslope 0.20) already
// reaches must be left bit-identical to it: every field and sandbarBed on a grid.
{
  const wallMin = (I, size, D) => {
    const inset = size / 2 - 0.04 * size;
    let lo = Infinity, hi = -Infinity;
    for (let a = 0; a < 720; a += 1) {
      const th = (a * Math.PI) / 360, c = Math.cos(th), sn = Math.sin(th);
      const t = inset / Math.max(Math.abs(c), Math.abs(sn));
      const y = sandbarBed(c * t, sn * t, D, I);
      lo = Math.min(lo, -y); hi = Math.max(hi, -y);
    }
    return [lo, hi];
  };
  const sameIsland = (A, B, size, D) => {
    for (const k of Object.keys(B)) if (!Object.is(A[k], B[k])) return `field ${k} ${A[k]} != ${B[k]}`;
    const h = size / 2;
    for (let j = 0; j <= 120; j += 1) for (let i = 0; i <= 120; i += 1) {
      const x = -h + (2 * h * i) / 120 + 0.011, z = -h + (2 * h * j) / 120 - 0.003;
      if (!Object.is(sandbarBed(x, z, D, A), sandbarBed(x, z, D, B))) return `sandbarBed differs at ${x.toFixed(2)},${z.toFixed(2)}`;
    }
    return "";
  };
  const rows = [["type", "L", "set", "fit", "toe m", "shoreface A / to", "Rt0", "Rbank", "Ravail", "reached (min..max)", "ok"]];
  for (const type of TYPES) for (const size of [60, 100, 180, 250, 1000]) for (const D of [5, 20, 40, 80]) {
    const I = islandAt(size, D, type);
    const U = islandAt(size, D, type, { fit: false });
    const [lo, hi] = wallMin(I, size, D);
    const [ulo] = wallMin(U, size, D);
    const tag = `${type} L=${size} D=${D}`;
    let ok;
    if (ulo >= D - 0.01) {
      // The 0.20 profile already reached: nothing may change.
      const diff = I.fit === "none" ? sameIsland(I, U, size, D) : `fit "${I.fit}" applied`;
      ok = diff ? `CHANGED (${diff})` : "0.20 kept";
      if (diff) fail(`${tag}: already reached at 0.20 but not bit-identical: ${diff}`);
    } else {
      ok = lo >= D - 0.01 ? "reached" : "SHORT";
      if (ok === "SHORT") fail(`${tag}: reaches only ${lo.toFixed(3)} of ${D} m at the wall`);
    }
    const sf = type === "beach" ? `${I.deanA.toFixed(3)} / ${(-I.yT0).toFixed(2)} m` : "-";
    rows.push([type, size, D, I.fit, I.toeSlope.toFixed(3), sf, I.Rt0.toFixed(1), I.Rbank.toFixed(1), I.Ravail.toFixed(1),
      `${lo.toFixed(2)}..${hi.toFixed(2)}`, ok]);
  }
  if (process.argv.includes("--report") || process.argv.includes("--reach")) {
    const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
    console.log(rows.map((r) => r.map((v, i) => String(v).padEnd(w[i])).join("  ")).join("\n") + "\n");
  }
}

// ---- the PROFILE.txt numbers -------------------------------------------------------------
if (process.argv.includes("--report")) {
  // Live-spectrum Hs (all bands, deep water) and Stockdon H0 (swell + wind sea), scenario sea age 0.28.
  const HS = { 12: 1.22, 25: 5.30 };
  const size = 250, wall = size / 2;
  const out = [];
  const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "--");
  for (const type of TYPES) for (const D of [5, 10, 40, 80]) {
    const I = islandAt(size, D, type);
    const f = prof(I, D, TH0);
    // Lump at TH0, so radii are reported along the bare angle in real metres too.
    const k = 1 + lumpAt(TH0);
    // Waterline.
    let rw = 0; for (let r = 0; r < I.Rbank; r += 0.01) if (f(r) < 0) { rw = r; break; }
    // Physics and visual slopes on the outer part (Rt0 to the wall or Rbank).
    const rEnd = Math.min(I.Rbank, wall / k);
    let pk = 0, pkV = 0;
    const visAt = (r) => { const [x, z] = at(r, TH0); return islandVisMap(f(r), VISUAL_CUT * (-D + bedRelief(x, z, size, D)), D, I.visKeep); };
    for (let r = I.Rt0; r < I.Rbank; r += 0.25) { pk = Math.max(pk, -(f(r + 0.25) - f(r)) / 0.25); }
    for (let r = I.Rt0; r < rEnd; r += 0.25) { pkV = Math.max(pkV, -(visAt(r + 0.25) - visAt(r)) / 0.25); }
    const meanP = (f(I.Rt0) - f(I.Rbank)) / (I.Rbank - I.Rt0);
    const meanV = rEnd > I.Rt0 + 1 ? (visAt(I.Rt0) - visAt(rEnd)) / (rEnd - I.Rt0) : NaN;
    // Depth at the wall: along each axis (lump varies), min and max over 360 angles at |x| or |z| = 125.
    let wMin = Infinity, wMax = -Infinity, wvMin = Infinity, wvMax = -Infinity;
    for (let a = 0; a < 360; a += 1) {
      const th = (a * Math.PI) / 180;
      const c = Math.cos(th), s = Math.sin(th);
      const t = wall / Math.max(Math.abs(c), Math.abs(s));
      const x = c * t, z = s * t;
      const y = sandbarBed(x, z, D, I);
      const yv = islandVisMap(y, VISUAL_CUT * (-D + bedRelief(x, z, size, D)), D, I.visKeep);
      wMin = Math.min(wMin, y); wMax = Math.max(wMax, y); wvMin = Math.min(wvMin, yv); wvMax = Math.max(wvMax, yv);
    }
    const brk = (H) => { for (let r = rw; r < I.Rbank + 1; r += 0.05) if (-f(r) >= 1.3 * H) return r; return NaN; };
    const where = (r) => (!Number.isFinite(r) ? "never (sea shallower than 1.3 H)" : type === "beach" ? (r <= I.Rt0 ? "on the Dean shoreface" : "on the toe") : (r <= I.Rt0 ? "on the reef flat" : r < I.Rt0 + I.toeShoulder * (I.Rbank - I.Rt0) ? "on the shelf-edge shoulder" : "on the outer ramp"));
    const b12 = brk(HS[12]), b25 = brk(HS[25]);
    out.push(`${type.toUpperCase()}  depth ${D} m  (250 m sea)
  waterline r            ${fmt(rw)} m
  ${type === "reef" ? `reef flat              ${fmt(I.Rface + I.ease)}-${fmt(I.Rt0)} m at ${fmt(I.yT0, 2)} m (shelf slope ${I.shelfSlope.toFixed(3)})` : `shoreface (Dean)       ${fmt(I.Rbeach)}-${fmt(I.Rt0)} m, to ${fmt(-I.yT0, 2)} m depth (end slope ${(I.toeA0 * I.toeSlope).toFixed(3)})`}
  toe                    ${fmt(I.Rt0)} m -> Rbank ${fmt(I.Rbank)} m (lump-normalised radius; x0.90-1.10 on the outline)
  outer slope, physics   mean ${meanP.toFixed(3)}, peak ${pk.toFixed(3)}
  outer slope, drawn     ${Number.isFinite(meanV) ? `mean ${meanV.toFixed(3)}, peak ${pkV.toFixed(3)} (toe start to the wall)` : "toe starts outside the wall"}
  depth at the wall      physics ${fmt(-wMax)} to ${fmt(-wMin)} m, drawn ${fmt(-wvMax)} to ${fmt(-wvMin)} m (open drawn floor ${fmt(VISUAL_CUT * D)} m)
  1.3 H, 12 m/s (Hs ${HS[12]}) ${fmt(1.3 * HS[12], 2)} m depth at r = ${fmt(b12)} m, ${where(b12)}
  1.3 H, 25 m/s (Hs ${HS[25]}) ${fmt(1.3 * HS[25], 2)} m depth at r = ${fmt(b25)} m, ${where(b25)}
`);
  }
  console.log(out.join("\n"));
}

if (fails.length) {
  console.error(`island profile: ${fails.length} failure(s)`);
  for (const m of fails.slice(0, 60)) console.error("  " + m);
  process.exitCode = 1;
} else {
  console.log("island profile ok: GLSL = JS within 1 mm, joins C0/C1, floor at Rbank, reef flat, Dean shoreface, visual map monotone");
}
