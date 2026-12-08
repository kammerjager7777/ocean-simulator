// Island profile self-check. node tools/island-profile.mjs [--report]
// 1. Runs the GLSL text the shaders use (ISLAND_CORE_GLSL, transpiled to JS) against the JS
//    sandbarBed / islandVisMap on a grid, both types, shelves 5 to 80 m, five sea sizes:
//    they must agree to a millimetre. No NaN anywhere.
// 2. Shape: C0 and C1 at every join, no cliff, the toe landing on the shelf at Rbank with ~0
//    slope, the reef flat nearly flat, a fore-reef at a mean 30-45 degrees (steeper only where
//    the box forces it), the beach's 1:8 swash face (the same on every sea) down to its terrace,
//    then the shoreface on its Dean curve (A 0.1 from the shoreline) and nearshore zone as
//    before wherever it is deeper, monotone, and its toe no steeper than the beach cap unless
//    the box forces it. Rocky: the cliff at a mean rockyCliffDeg (70) from the crown edge to the
//    bench, rounded at both ends (no crease), the bench nearly flat at -1.2 m and
//    rockyBenchWidth (8 m at 250 m) wide, then a drop at a mean rockySlopeDeg (40) to the shelf
//    unless the box forces it; the only cliff is that face.
// 3. The box: the toe lands at or inside Rland (inside the shallowest lumped wall radius), so
//    every point of the wall and every corner is on the shelf.
// 4. Visual sister: monotone, C1 at the keep depth, the shallows at real height (the waterline
//    does not move), never under the drawn shelf; the island is drawn at its real height
//    (visSquash 0); the waterline is the same for every shelf and both types.
// --report prints the profile tables (depth at 50 / 100 / 200 / 400 m from the shoreline).
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);

const I_ = await import("../src/physics/island.js");
const { bedRelief, VISUAL_CUT, cutOf, cutT, drawnDepth, abyssOf, openBedY, bedY } = await import("../src/render/seabed.js");
const { islandAt, sandbarBed, islandVisMap, islandFloorSink, islandDrawnShelf, islandUniformVecs, islandCoreGlsl, ISLAND_DEFAULTS, SHELF_DEFAULT, maxShelfDepth, clampShelfDepth, SHELF_MIN, SHELF_FINE, SHELF_MAX } = I_;

const fails = [];
// Brief 24/25: the beach's two-part toe is on by default (?bedramp, 0.2 to 5 m); BEDRAMP=0 runs every check with the
// old toe (?bedramp=0); BEDRAMP=<slope> (and BEDRAMPD=<knee m>) another ramp.
const RAMP_V = process.env.BEDRAMP === undefined || process.env.BEDRAMP === "" ? 1 : Number(process.env.BEDRAMP);
const RAMP = RAMP_V > 0 ? { slope: RAMP_V === 1 ? 0.2 : RAMP_V, knee: Number(process.env.BEDRAMPD) || 5 } : null;
const setReefMode = (m) => I_.setReefMode({ ...m, ramp: RAMP });
setReefMode({ old: false });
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
  max: Math.max, min: Math.min, floor: Math.floor,
  clamp: (x, a, b) => Math.min(b, Math.max(a, x)),
  smoothstep: (e0, e1, x) => { const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0))); return t * t * (3 - 2 * t); },
  mix: (a, b, t) => a + (b - a) * t,
};
// The shaders carry the page's type alone (islandCoreGlsl(type)): each island runs its own type's text.
const coreJs = Object.fromEntries(["reef", "beach", "rocky"].map((t) => [t, glslToJs(islandCoreGlsl(t))]));
// (#41) The reef's irregular bed (the default) and the radial one (?reef=old): each type's text for each.
setReefMode({ old: true }); const coreJsOld = { reef: glslToJs(islandCoreGlsl("reef")) }; setReefMode({ old: false });
// None of the other types' lines are in a type's text (the reef's shader pays for no rock or beach).
{
  const only = { reef: [], beach: ["beachCos", "beachHandOver", "uIsH", "uIsK"], rocky: ["rockRelief", "rockFace"] };
  for (const t of Object.keys(only)) for (const o of Object.keys(only)) if (o !== t) for (const w of only[o])
    if (new RegExp(`\\b${w}\\b`).test(islandCoreGlsl(t))) fail(`islandCoreGlsl(${t}) carries ${o}'s ${w}`);
}
const UNIS = ["uIsA", "uIsB", "uIsC", "uIsD", "uIsE", "uIsF", "uIsG", "uIsH", "uIsI", "uIsJ", "uIsK", "uIsR", "uIsS", "uIsT"];
function glslFor(I) {
  const u = islandUniformVecs(I);
  // Uniforms go to the card as float32.
  const v4 = (a) => ({ x: f32(a[0]), y: f32(a[1]), z: f32(a[2]), w: f32(a[3]) });
  const names = Object.keys(glslMath);
  const fn = new Function(...UNIS, ...names,
    `${I.type === "reef" && !I.reef ? coreJsOld.reef : coreJs[I.type]}\nreturn { islandBedRel, islandVisMap, islandFloorSink, islandDrawnShelf };`);
  return fn(...UNIS.map((k) => v4(u[k])), ...names.map((k) => glslMath[k]));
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
const deg = (s) => (Math.atan(s) * 180) / Math.PI;
// The lump-normalised radius where the ray at th meets the box wall.
const wallR = (size, th) => (size / 2) / Math.max(Math.abs(Math.cos(th)), Math.abs(Math.sin(th))) / Math.max(1 + lumpAt(th), 0.75);
// Waterline (lump-normalised radius) on the bare angle.
const waterline = (I, D) => { const f = prof(I, D, TH0); let lo = 0, hi = I.Rt0; for (let i = 0; i < 60; i += 1) { const m = 0.5 * (lo + hi); if (f(m) >= 0) lo = m; else hi = m; } return 0.5 * (lo + hi); };

const DEPTHS = [2, 5, 10, 20, 40, 50, 60, 80];
const SIZES = [60, 100, 180, 250, 1000];
const TYPES = ["reef", "beach", "rocky"];

// (#41) The reef twice: its irregular bed (parity, no NaN, no dry flat, the shelf at Rbank, no wall), then the
// radial one (?reef=old), which every shape check below is written for.
for (const size of SIZES) for (const type of TYPES) for (const D of DEPTHS) for (const rm of (type === "reef" ? [{ old: false }, { old: true }] : [{ old: true }])) {
  setReefMode(rm);
  const I = islandAt(size, D, type);
  const tag = `${type}${I.reef ? "(irregular)" : ""} L=${size} D=${D}`;
  const G = glslFor(I);
  // 1. parity on a grid over the whole map (and a ring past it), and the visual sister.
  let maxBed = 0, maxVis = 0, nan = 0;
  const half = 0.75 * I.mapSpan;
  const n = 181;
  for (let j = 0; j < n; j += 1) for (let i = 0; i < n; i += 1) {
    const x = -half + (2 * half * i) / (n - 1) + 0.013, z = -half + (2 * half * j) / (n - 1) - 0.007;
    const a = sandbarBed(x, z, D, I);
    const b = G.islandBedRel(f32(x - I.cx), f32(z - I.cz), f32(D));
    if (!Number.isFinite(a) || !Number.isFinite(b)) { nan += 1; continue; }
    maxBed = Math.max(maxBed, Math.abs(a - b));
    const T = VISUAL_CUT * (-D + bedRelief(x, z, size, D));
    const va = islandFloorSink(islandVisMap(a, T, D, I.visKeep, I.visSquash), islandDrawnShelf(T, I.visSquash));
    const vb = G.islandFloorSink(G.islandVisMap(b, f32(T), f32(D)), G.islandDrawnShelf(f32(T)));
    if (!Number.isFinite(va) || !Number.isFinite(vb)) { nan += 1; continue; }
    maxVis = Math.max(maxVis, Math.abs(va - vb));
  }
  if (nan) fail(`${tag}: ${nan} NaN samples`);
  if (maxBed > 1e-3) fail(`${tag}: GLSL bed differs from sandbarBed by ${maxBed.toFixed(5)} m`);
  if (maxVis > 1e-3) fail(`${tag}: GLSL visual floor differs from JS by ${maxVis.toFixed(5)} m`);
  for (const k of ["Rt0", "Rbank", "toeA0", "toeM", "visSquash", "wallMin", "wallMax"]) if (!Number.isFinite(I[k])) fail(`${tag}: ${k} is ${I[k]}`);

  if (I.reef) {
    let dry = 0, wall = 0, shelf = 0;
    for (let a = 0; a < 720; a += 1) {
      const th = (a / 720) * 2 * Math.PI, f = prof(I, D, th);
      if (Math.abs(f(I.Rbank - 1e-6) + Math.max(D, 0.5)) > 1e-3) shelf += 1;
      for (let r = I.Rface + 0.5; r < I.Rbank; r += 0.1) { const y = f(r); if (y > -0.2) dry += 1; if (Math.abs(f(r + 0.1) - y) > 0.1 * 3.5) wall += 1; }
    }
    if (dry) fail(`${tag}: ${dry} samples within 0.2 m of the surface outside the beach face`);
    // (only on the shelves the slider reaches at this size: past maxShelfDepth even the radial toe is forced to a wall)
    if (wall && D <= maxShelfDepth(size, "reef")) fail(`${tag}: ${wall} samples steeper than 74 deg`);
    if (shelf) fail(`${tag}: ${shelf} angles where the toe misses the shelf at Rbank`);
    continue;
  }
  // 2. joins, C0 and C1, on several angles.
  const joins = [["Rberm", I.Rberm], ["Rt0", I.Rt0], ["Rbank", I.Rbank]];
  if (type === "beach") joins.push(["Rbeach", I.Rbeach], ["face end", I.RfaceS], ["knee end", I.RfaceS + I.kneeW]);
  if (type === "beach" && I.Rdean > 0) joins.push(["Rdean", I.Rdean], ["zone ease", I.Rdean + Math.min(6, 0.5 * (I.Rt0 - I.Rdean))]);
  else if (type === "rocky") { const W = I.Rshore - I.Rberm; joins.push(["cliff top fillet", I.Rberm + 0.2 * W], ["cliff foot fillet", I.Rshore - 0.2 * W], ["Rshore", I.Rshore]); }
  else if (type !== "beach") joins.push(["join0", I.Rface - I.ease], ["join1", I.Rface + I.ease], ["Rshelf", I.Rshelf]);
  for (const th of ANGLES) {
    const f = prof(I, D, th);
    for (const [name, R] of joins) {
      const e = 1e-5;
      const step = Math.abs(f(R + e) - f(R - e));
      if (step > 1e-3) fail(`${tag} th=${th.toFixed(2)}: step ${step.toFixed(4)} m at ${name}`);
      // One-sided slopes 0.1 mm off the join (a short fore-reef shoulder curves fast).
      const sl = slopeAt(f, R - 1e-4, 5e-5), sr = slopeAt(f, R + 1e-4, 5e-5);
      if (Math.abs(sl - sr) > 0.01) fail(`${tag} th=${th.toFixed(2)}: kink ${sl.toFixed(4)} -> ${sr.toFixed(4)} at ${name}`);
    }
    // The toe lands on the shelf at Rbank with slope ~0, wherever Rbank is.
    const yb = f(I.Rbank - 1e-6);
    if (Math.abs(yb + Math.max(D, 0.5)) > 1e-3) fail(`${tag}: bed at Rbank is ${yb.toFixed(4)}, not the shelf`);
    const sb = slopeAt(f, I.Rbank - 2e-5, 1e-5);
    if (Math.abs(sb) > 0.005) fail(`${tag}: slope ${sb.toFixed(4)} where the toe lands on the shelf`);
    // No step anywhere: a radial walk, max change per step.
    const dr = Math.max(0.05, (I.Rbank + 5) / 40000);
    let maxJump = 0, peakSlope = 0;
    for (let r = 0.5; r < I.Rbank + 5; r += dr) {
      const d = Math.abs(f(r + dr) - f(r));
      maxJump = Math.max(maxJump, d);
      if (r > I.Rt0) peakSlope = Math.max(peakSlope, d / dr);
    }
    // The rocky cliff face is the one place steeper than that (its peak, the rounded ends and all).
    let cliffOk = Math.max(0.6, 1.6 * I.toeSlope + 0.25);
    if (type === "rocky") cliffOk = Math.max(cliffOk, 1.02 * Math.tan((76 * Math.PI) / 180));
    if (maxJump > dr * cliffOk) fail(`${tag} th=${th.toFixed(2)}: ${maxJump.toFixed(4)} m change over ${dr.toFixed(2)} m (a cliff)`);
    // The toe's own peak, shoulders and spurs and all, stays near its mean.
    if (peakSlope > Math.max(1.45 * I.toeSlope + 0.25 * (type !== "beach" ? 1 : 0.02), (I.zoneSlope || 0) + 1e-3)) fail(`${tag} th=${th.toFixed(2)}: toe peak slope ${peakSlope.toFixed(3)} vs mean ${I.toeSlope.toFixed(3)}`);
  }
  // Shape of each type on the bare angle.
  const f = prof(I, D, TH0);
  if (type === "reef") {
    for (let r = I.Rface + I.ease; r <= I.Rt0; r += 0.25) {
      const s = Math.abs(slopeAt(f, r));
      if (s > 0.05) fail(`${tag}: reef flat slope ${s.toFixed(3)} at r=${r.toFixed(1)}`);
    }
    // About 1.7 m at 250 m; heights scale with the island up to PEAK_CAP (0.4 m at 60 m, 3.2 m at 1 km).
    if (!(-I.yT0 > 0.3 && -I.yT0 < 3.5)) fail(`${tag}: reef flat at ${I.yT0.toFixed(2)} m`);
    // Fore-reef: mean 30-45 degrees from the reef edge to the shelf; the steepest point under 45.
    if (D >= 10) {
      const mean = (f(I.Rt0) - f(I.Rbank)) / (I.Rbank - I.Rt0);
      let pk = 0; for (let r = I.Rt0; r < I.Rbank; r += 0.02) pk = Math.max(pk, -(f(r + 0.02) - f(r)) / 0.02);
      if (deg(mean) < 30 || (!I.toeForced && deg(mean) > 45)) fail(`${tag}: fore-reef mean ${deg(mean).toFixed(1)} deg`);
      if (!I.toeForced && deg(pk) > 45) fail(`${tag}: fore-reef peaks at ${deg(pk).toFixed(1)} deg`);
      if (I.toeForced && Math.abs(I.Rbank - I.Rland) > 1e-6) fail(`${tag}: forced fore-reef lands at ${I.Rbank.toFixed(2)}, not Rland ${I.Rland.toFixed(2)}`);
    }
  } else if (type === "rocky") {
    const sc = size / 250, hS = Math.min(sc, 4 / 2.2);
    // Crown: dome from the peak, falling all the way to the cliff top at 1.6 m (x height scale).
    if (Math.abs(f(I.Rberm) - 1.6 * hS) > 1e-6 || Math.abs(I.Rberm - ISLAND_DEFAULTS.rockyCoreR * sc) > 1e-9) fail(`${tag}: cliff top ${f(I.Rberm).toFixed(3)} m at r=${I.Rberm.toFixed(2)}`);
    for (let r = 0.25; r < I.Rberm; r += 0.25) if (slopeAt(prof(I, D, TH0), r) > 0.6) { fail(`${tag}: crown rises seaward at r=${r.toFixed(2)}`); break; }
    // Cliff: mean rockyCliffDeg from the crown edge to the foot, peak (the rounded ends' cost) under 76.
    const cMean = deg((f(I.Rberm) - f(I.Rshore)) / (I.Rshore - I.Rberm));
    let cPk = 0; for (let r = I.Rberm; r < I.Rshore; r += 0.002) cPk = Math.max(cPk, -(f(r + 0.002) - f(r)) / 0.002);
    if (Math.abs(cMean - ISLAND_DEFAULTS.rockyCliffDeg) > 0.5) fail(`${tag}: cliff mean ${cMean.toFixed(2)} deg`);
    if (deg(cPk) > 76) fail(`${tag}: cliff peaks at ${deg(cPk).toFixed(2)} deg`);
    // Bench: at the bench depth at the cliff foot, nearly flat (its dip) out to Rt0, rockyBenchWidth x scale wide.
    if (Math.abs(f(I.Rshore) + ISLAND_DEFAULTS.rockyBenchDepth) > 1e-6) fail(`${tag}: bench at ${f(I.Rshore).toFixed(3)} m at the cliff foot`);
    if (Math.abs(I.Rt0 - I.Rshore - ISLAND_DEFAULTS.rockyBenchWidth * sc) > 1e-9) fail(`${tag}: bench ${(I.Rt0 - I.Rshore).toFixed(2)} m wide`);
    for (let r = I.Rshore + 0.01; r < I.Rt0; r += 0.1) { const sl = -slopeAt(f, r); if (sl < 0 || sl > ISLAND_DEFAULTS.rockyBenchDip + 1e-3) { fail(`${tag}: bench slope ${sl.toFixed(4)} at r=${r.toFixed(2)}`); break; } }
    // The waterline is on the cliff face.
    if (!(I.Rbeach > I.Rberm && I.Rbeach < I.Rshore && Math.abs(f(I.Rbeach)) < 1e-3)) fail(`${tag}: waterline ${I.Rbeach.toFixed(3)} not on the cliff (${I.Rberm.toFixed(2)}-${I.Rshore.toFixed(2)})`);
    // The drop: mean rockySlopeDeg unless forced (then steeper, landing at Rland); peak under 50.
    if (D >= 10) {
      const mean = (f(I.Rt0) - f(I.Rbank)) / (I.Rbank - I.Rt0);
      let pk = 0; for (let r = I.Rt0; r < I.Rbank; r += 0.02) pk = Math.max(pk, -(f(r + 0.02) - f(r)) / 0.02);
      if (deg(mean) < 25 || (!I.toeForced && Math.abs(deg(mean) - ISLAND_DEFAULTS.rockySlopeDeg) > 0.5)) fail(`${tag}: rocky drop mean ${deg(mean).toFixed(1)} deg`);
      if (!I.toeForced && deg(pk) > 50) fail(`${tag}: rocky drop peaks at ${deg(pk).toFixed(1)} deg`);
      if (I.toeForced && Math.abs(I.Rbank - I.Rland) > 1e-6) fail(`${tag}: forced rocky drop lands at ${I.Rbank.toFixed(2)}, not Rland ${I.Rland.toFixed(2)}`);
    }
  } else {
    // The shoreface past the swash face, as it was (Dean A 0.1 from the shoreline, then the
    // nearshore zone): the bed is exactly on it wherever it is blendK or more under the face's
    // terrace.
    const old = (r) => {
      const x = r - I.Rbeach;
      if (!(I.Rdean > 0) || r <= I.Rdean) return -I.deanA * (Math.pow(x + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3));
      const xd = I.Rdean - I.Rbeach;
      const yD = -I.deanA * (Math.pow(xd + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3));
      const aD = (2 / 3) * I.deanA * Math.pow(xd + I.deanX0, -1 / 3);
      const sZ = I.zoneSlope, t = r - I.Rdean, e = Math.min(6, 0.5 * (I.Rt0 - I.Rdean));
      return yD - (t < e ? aD * t + ((sZ - aD) * t * t) / (2 * e) : 0.5 * (aD + sZ) * e + sZ * (t - e));
    };
    const berm = (r) => 0.16 * I.peak * Math.exp(-(((r - I.Rberm) / 4) ** 2));
    // With a bar the level the shoreface has to get under is the last crest's (held past it).
    const bv = 1 + I.barVar * (0.67 * Math.sin(2 * TH0 + 0.6) + 0.33 * Math.sin(5 * TH0 + 2.3));
    const Rlast = I.nBars > 1 ? I.Rc2 : I.nBars > 0 ? I.Rc1 : I.RfaceS + I.kneeW;
    const level = I.nBars > 1 ? I.yC2 * bv : I.nBars > 0 ? I.yC1 * bv : -I.hFace;
    let worst = 0;
    for (let r = Math.max(I.Rbeach + 0.25, Rlast); r < I.Rt0; r += Math.max(0.05, (I.Rt0 - I.Rbeach) / 2000)) {
      const yo = old(r), yb = f(r) - berm(r);
      if (yo <= level - I.blendK - 1e-9) worst = Math.max(worst, Math.abs(yb - yo));
    }
    if (worst > 1e-3) fail(`${tag}: shoreface off its Dean / zone curve by ${worst.toFixed(4)} m`);
    if (Math.abs(I.deanA - ISLAND_DEFAULTS.deanA) > 1e-12) fail(`${tag}: Dean A is ${I.deanA}, not ${ISLAND_DEFAULTS.deanA}`);
    // The swash face (#19): 1:8 (swashFace, not scaled with the sea) through the waterline down to
    // 0.85 hFace, hFace 0.45-1 m (0.4 of the shelf), then easing onto the shoreface.
    if (Math.abs(I.faceSlope - ISLAND_DEFAULTS.swashFace) > 1e-12) fail(`${tag}: face slope ${I.faceSlope}, not ${ISLAND_DEFAULTS.swashFace}`);
    if (!(I.hFace > 0 && I.hFace <= 1 + 1e-9 && I.hFace <= 0.75 * -I.yT0 + 1e-9)) fail(`${tag}: face depth ${I.hFace}`);
    for (let r = Math.max(I.Rberm + 6, I.Rbeach - 4); r < I.RfaceS - 0.05; r += 0.1) {
      const sl = -slopeAt(f, r, 0.02);
      if (Math.abs(sl - I.faceSlope) > 2e-3 + 0.32 * I.peak * Math.abs(r - I.Rberm) / 8 * Math.exp(-(((r - I.Rberm) / 4) ** 2))) { fail(`${tag}: face slope ${sl.toFixed(4)} at r=${r.toFixed(1)}, want ${I.faceSlope}`); break; }
    }
    // Monotone from the berm to the toe (with a bar: to the trough's foot, and from the last crest
    // on): the downslope never turns up there, and is never much steeper than the face (the
    // hand-over onto the 1:10 nearshore zone on a small sea runs to about 1:7). Over the bar itself
    // no slope is past 0.45 (its flanks are 0.25 at most on the mean).
    for (let r = I.Rberm + 8; r < I.Rt0 - 0.02; r += 0.02) {
      const s = -(f(r + 0.02) - f(r)) / 0.02;
      const onBar = I.nBars > 0 && r >= I.RfaceS && r < Rlast;
      if (onBar ? Math.abs(s) > 0.45 : (s < -1e-6 || s > 1.15 * I.faceSlope)) { fail(`${tag}: beach slope ${s.toFixed(4)} at r=${r.toFixed(1)} (${onBar ? "bar" : "face to toe"})`); break; }
    }
    // The bar (#18): crests under water, shallower than the toe start, inside Rt0; the trough under
    // the face's foot and above 0.85 of the shelf; the outer bar lower than the inner one.
    if (I.nBars > 0) {
      for (const th of ANGLES) {
        const g = prof(I, D, th);
        const v = 1 + I.barVar * (0.67 * Math.sin(2 * th + 0.6) + 0.33 * Math.sin(5 * th + 2.3));
        const crests = [[I.Rc1, I.yC1 * v]].concat(I.nBars > 1 ? [[I.Rc2, I.yC2 * v]] : []);
        for (const [R, yc] of crests) {
          const yb = g(R);
          if (!(yb <= -0.3 && yb > I.yT0 + 0.1 && R < I.Rt0)) fail(`${tag} th=${th.toFixed(2)}: bar crest ${yb.toFixed(3)} m at r=${R.toFixed(1)} (toe start ${I.yT0.toFixed(2)} at ${I.Rt0.toFixed(1)})`);
          if (Math.abs(g(R) - Math.min(yc, old(R) + 0)) > 0.3 && g(R) > old(R)) fail(`${tag}: crest ${g(R).toFixed(3)}, wanted ${yc.toFixed(3)}`);
        }
        const yt = g(I.RtrC);
        if (!(yt < -0.85 * I.hFace - 0.1 && yt >= -0.85 * Math.max(D, 0.5) - 1e-9)) fail(`${tag} th=${th.toFixed(2)}: trough at ${yt.toFixed(3)} m`);
        if (!(yt < g(I.Rc1) - 0.15)) fail(`${tag} th=${th.toFixed(2)}: bar ${(g(I.Rc1) - yt).toFixed(3)} m high`);
      }
      if (I.nBars > 1 && !(I.yC2 < I.yC1)) fail(`${tag}: outer crest ${I.yC2} not under the inner ${I.yC1}`);
    }
    // The toe: rises once to its peak and falls to 0 on the shelf, never past 1.3x the beach cap.
    {
      let up = true, last = -Infinity, pk = 0;
      const span = I.Rbank - I.Rt0, h = Math.min(0.05, span / 400);
      for (let r = I.Rt0 + h; r < I.Rbank - h; r += span / 400) {
        const s = -slopeAt(f, r, h);
        pk = Math.max(pk, s);
        if (up && s < last - 2e-4) up = false;
        else if (!up && s > last + 2e-4) { fail(`${tag}: beach toe slope not single-peaked at r=${r.toFixed(1)}`); break; }
        last = s;
      }
      if (pk > Math.max((I.toeForced ? 1.35 * I.toeSlope : 1.3 * ISLAND_DEFAULTS.beachMaxSlope), I.zoneSlope || 0) + 1e-4) fail(`${tag}: beach toe peaks at ${pk.toFixed(4)}, cap ${ISLAND_DEFAULTS.beachMaxSlope}`);
    }
  }
  // 3. The box: the toe lands inside the wall, and the wall and the corners are on the shelf.
  if (!(I.Rbank <= I.Rland + 1e-9 && I.Rland < I.Rwall)) fail(`${tag}: Rbank ${I.Rbank.toFixed(2)} past Rland ${I.Rland.toFixed(2)} (wall ${I.Rwall.toFixed(2)})`);
  for (const th of ANGLES) if (Math.max(...[0.995, 1].map((k) => wallR(size, th) * k)) < I.Rbank) fail(`${tag}: wall inside Rbank at th=${th.toFixed(2)}`);
  if (Math.abs(I.wallMin - Math.max(D, 0.5)) > 1e-9 || Math.abs(I.wallMax - Math.max(D, 0.5)) > 1e-9) fail(`${tag}: wall ${I.wallMin.toFixed(3)}..${I.wallMax.toFixed(3)} m, not the ${D} m shelf`);
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) { const c = -sandbarBed(sx * size / 2, sz * size / 2, D, I); if (Math.abs(c - Math.max(D, 0.5)) > 1e-9) fail(`${tag}: corner ${sx},${sz} at ${c.toFixed(3)} m`); }
  // 4. Visual sister along the bare angle: never under the drawn shelf, the real height in the
  // shallows, the real bed everywhere when the wall is not on the shelf.
  {
    for (let r = 0.5; r < Math.min(I.Rbank + 5, 1.5 * size); r += Math.max(0.1, size / 4000)) {
      const [x, z] = at(r, TH0);
      const T = VISUAL_CUT * (-D + bedRelief(x, z, size, D));
      const Tv = islandDrawnShelf(T, I.visSquash);
      const y = sandbarBed(x, z, D, I);
      const v = islandVisMap(y, T, D, I.visKeep, I.visSquash);
      if (v < Tv - 1e-6) { fail(`${tag}: visual bed under the drawn shelf at r=${r.toFixed(1)}`); break; }
      if (y > -Math.min(I.visKeep, 0.75 * -T) + 1e-9 && Math.abs(v - y) > 1e-9) { fail(`${tag}: shallows not at real height at r=${r.toFixed(1)}`); break; }
      if (I.visSquash === 0 && y > T / VISUAL_CUT + 1e-9 && Math.abs(v - y) > 1e-9) { fail(`${tag}: wall short of the shelf, but the bank is not drawn at its real height at r=${r.toFixed(1)}`); break; }
    }
    if (I.visSquash !== 0) fail(`${tag}: squash ${I.visSquash}, the island is drawn at its real height`);
    // The map alone: monotone and C1 at the keep depth, for any squash; -depth on T at full squash.
    let worstC1 = 0;
    for (const q of [0, 0.3, 0.7, 1]) for (const T of [-0.38 * D, -0.38 * D + 0.6, -0.38 * D - 0.6]) {
      if (T >= -0.05) continue;
      const K = Math.min(I.visKeep, 0.75 * -T);
      let last = Infinity;
      for (let y = 0; y >= -D; y -= Math.max(0.01, D / 4000)) {
        const v = islandVisMap(y, T, D, I.visKeep, q);
        if (v > last + 1e-9) { fail(`${tag}: visual map not monotone at y=${y.toFixed(2)} (squash ${q})`); break; }
        last = v;
      }
      if (q === 1) {
        const vd = islandVisMap(-D, T, D, I.visKeep, 1);
        if (Math.abs(vd - T) > 1e-6 && (-K - T) / (D - K) >= 0.02) fail(`${tag}: -depth maps to ${vd.toFixed(3)}, not the floor ${T.toFixed(3)}`);
      }
      // 10 um either side: a 2 m column's map curves hard just under K.
      const e = 1e-5;
      const sA = (islandVisMap(-K + 2 * e, T, D, I.visKeep, q) - islandVisMap(-K + e, T, D, I.visKeep, q)) / e;
      const sB = (islandVisMap(-K - e, T, D, I.visKeep, q) - islandVisMap(-K - 2 * e, T, D, I.visKeep, q)) / e;
      worstC1 = Math.max(worstC1, Math.abs(sA - sB));
    }
    if (worstC1 > 0.01) fail(`${tag}: visual map kinks at the keep depth (${worstC1.toFixed(4)})`);
  }
}

// ---- the waterline does not move with the shelf or the type --------------------------------
// Every shelf depth puts the waterline in the same place (to a millimetre), and the two types
// within half a metre of each other (their berm crests differ a little; that is not new).
for (const size of SIZES) {
  const ref = {};
  for (const type of TYPES) {
    ref[type] = waterline(islandAt(size, SHELF_DEFAULT, type), SHELF_DEFAULT);
    for (const D of DEPTHS) {
      const w = waterline(islandAt(size, D, type), D);
      if (Math.abs(w - ref[type]) > 1e-3) fail(`L=${size} ${type} D=${D}: waterline at ${w.toFixed(4)} m, at ${SHELF_DEFAULT} m it is ${ref[type].toFixed(4)} m`);
    }
  }
  // (The rocky coast's waterline is on its cliff, well inside the sand types'; it is only held fixed.)
  if (Math.abs(ref.reef - ref.beach) > 0.5) fail(`L=${size}: reef waterline ${ref.reef.toFixed(3)} m, beach ${ref.beach.toFixed(3)} m`);
}

// ---- Dean numbers and the stations from the shoreline -----------------------------------------
const A = ISLAND_DEFAULTS.deanA;
const dean = (x) => A * Math.pow(x, 2 / 3);
if (Math.abs(dean(300) - 4.5) > 0.6) fail(`Dean A ${A}: ${dean(300).toFixed(2)} m at 300 m`);
if (Math.abs(dean(1000) - 10) > 0.5) fail(`Dean A ${A}: ${dean(1000).toFixed(2)} m at 1 km`);
// Along the +x axis, in world metres: the shoreline, then the bed at the given distances out
// from it. Past the wall (x = L / 2) a station is off the slice; the analytic bed is still given.
function stations(size, D, type, dists = [50, 100, 200, 400]) {
  const I = islandAt(size, D, type);
  const b = (x) => sandbarBed(x, 0.0, D, I);
  let lo = 0, hi = I.Rt0 * 1.2;
  for (let i = 0; i < 60; i += 1) { const m = 0.5 * (lo + hi); if (b(m) >= 0) lo = m; else hi = m; }
  const xs = 0.5 * (lo + hi), wall = size / 2;
  return { I, shore: xs, toWall: wall - xs, wall: -b(wall), corner: -sandbarBed(wall, wall, D, I), at: dists.map((d) => ({ d, depth: -b(xs + d), off: xs + d > wall })) };
}
// Every type and size reaches the shelf at the wall, mid-side and corner.
for (const type of TYPES) for (const size of [100, 250, 1000]) for (const D of [10, 40, 80]) {
  const s = stations(size, D, type);
  if (Math.abs(s.wall - D) > 1e-6 || Math.abs(s.corner - D) > 1e-6) fail(`${type} L=${size} D=${D}: ${s.wall.toFixed(2)} m at the wall, ${s.corner.toFixed(2)} m at the corner`);
}

// ---- the depth cap (maxShelfDepth) ----------------------------------------------------------
// With the island on the slider stops at the deepest whole-metre shelf the type's own outer slope
// reaches inside the box: there the toe is not forced (unless the cap is already SHELF_FINE, 2 m), one
// metre deeper it would be (unless the cap is SHELF_MAX). Never falls as the sea grows. Island off: 0.5-4000 (whole metres to 80, then DEEP_STOPS), half metres under 2 m.
for (const type of TYPES) {
  let prev = SHELF_FINE;
  for (let L = 100; L <= 1000; L += 10) {
    const cap = maxShelfDepth(L, type);
    if (!Number.isInteger(cap) || cap < SHELF_FINE || cap > SHELF_MAX) fail(`${type} ${L} m: cap ${cap} outside ${SHELF_FINE}-${SHELF_MAX}`);
    if (cap < prev) fail(`${type}: cap falls from ${prev} to ${cap} m at ${L} m`);
    prev = cap;
    const I = islandAt(L, cap, type);
    if (cap > SHELF_FINE && I.toeForced) fail(`${type} ${L} m: toe forced at the cap ${cap} m (slope ${I.maxSlope.toFixed(3)})`);
    if (cap < SHELF_MAX && !islandAt(L, cap + 1, type).toeForced) fail(`${type} ${L} m: ${cap + 1} m is not forced, so the cap ${cap} is too low`);
    if (!I.toeForced) {
      const want = type === "reef" ? Math.tan((ISLAND_DEFAULTS.foreReefDeg * Math.PI) / 180) : type === "rocky" ? Math.tan((ISLAND_DEFAULTS.rockySlopeDeg * Math.PI) / 180) : ISLAND_DEFAULTS.beachMaxSlope;
      if (Math.abs(I.maxSlope - want) > 1e-9) fail(`${type} ${L} m: toe slope ${I.maxSlope} at the cap, want the designed ${want}`);
    }
    if (clampShelfDepth(SHELF_MAX, L, type) !== cap) fail(`${type} ${L} m: clampShelfDepth(80) = ${clampShelfDepth(SHELF_MAX, L, type)}, want ${cap}`);
  }
}
for (const L of [100, 250, 1000]) {
  // #11 deep floor: island off the floor goes on past 80 m to 4000 m on the DEEP_STOPS (snapOpenDepth, nearer stop in log).
  if (clampShelfDepth(80, L, "reef", false) !== 80 || clampShelfDepth(1, L, "reef", false) !== 1 || clampShelfDepth(0.2, L, "reef", false) !== SHELF_MIN || clampShelfDepth(0.7, L, "reef", false) !== 0.5 || clampShelfDepth(2.4, L, "reef", false) !== 2
    || clampShelfDepth(95, L, "beach", false) !== 100 || clampShelfDepth(120, L, "reef", false) !== 100 || clampShelfDepth(700, L, "reef", false) !== 500 || clampShelfDepth(4000, L, "reef", false) !== 4000 || clampShelfDepth(9000, L, "beach", false) !== 4000)
    fail(`island off ${L} m: the range is not 0.5-4000 (half metres under 2, whole metres to 80, then the deep stops)`);
}

// ---- the bar at the cap, against the approved design (design-report.json, beachProposed) --------
// Base depths (before the alongshore rise and fall of at most barVar).
const BAR_DESIGN = { 100: [-1.0, -1.7, null], 250: [-1.0, -1.7, null], 500: [-1.2, -2.4, null], 1000: [-2.4, -4.8, -3.3] };
for (const [L, [yc, yt, yc2]] of Object.entries(BAR_DESIGN)) {
  const D = maxShelfDepth(Number(L), "beach"), I = islandAt(Number(L), D, "beach");
  const near = (a, b) => b === null ? a === 0 || a === undefined : Math.abs(a - b) < 1e-6;
  if (!(I.nBars === (yc2 === null ? 1 : 2) && near(I.yC1, yc) && near(I.yTr, yt) && (yc2 === null || near(I.yC2, yc2)))) fail(`beach ${L} m cap ${D}: bars ${I.nBars}, crest ${I.yC1}, trough ${I.yTr}, outer crest ${I.yC2}; design ${yc} / ${yt} / ${yc2}`);
  if (I.barVar > 0.1 + 1e-12) fail(`beach ${L} m: alongshore variation ${I.barVar}`);
}

if (process.argv.includes("--report")) {
  const caps = (type) => [100, 250, 500, 750, 1000].map((L) => `${L}:${maxShelfDepth(L, type)}`).join(" ");
  console.log(`depth cap (m) reef  ${caps("reef")}`);
  console.log(`depth cap (m) beach ${caps("beach")}`);
  console.log(`depth cap (m) rocky ${caps("rocky")}`);
  const fmt = (v, d = 1) => (Number.isFinite(v) ? v.toFixed(d) : "--");
  const out = [];
  out.push(`Depth (m) along +x from the shoreline. "off" = past the wall (the analytic bed there, not drawn).`);
  out.push(`type   size  shelf | shore x  shore->wall | 50 m        100 m       200 m       400 m       | wall (x)  corner | Rt0    Rbank   wall min..max  squash`);
  for (const type of TYPES) for (const [size, D] of [[100, 80], [100, SHELF_DEFAULT], [250, SHELF_DEFAULT], [250, 80], [1000, SHELF_DEFAULT], [1000, 80]]) {
    const s = stations(size, D, type);
    const cells = s.at.map((t) => `${fmt(t.depth, 2)}${t.off ? " off" : ""}`.padEnd(11)).join(" ");
    out.push(`${type.padEnd(6)} ${String(size).padEnd(5)} ${String(D).padEnd(5)} | ${fmt(s.shore).padEnd(8)} ${fmt(s.toWall).padEnd(11)} | ${cells} | ${fmt(s.wall, 2).padEnd(9)} ${fmt(s.corner, 2).padEnd(6)} | ${fmt(s.I.Rt0).padEnd(6)} ${fmt(s.I.Rbank).padEnd(7)} ${fmt(s.I.wallMin, 2)}..${fmt(s.I.wallMax, 2)}`.padEnd(150).trimEnd() + `  ${s.I.visSquash.toFixed(2)}`);
  }
  out.push("");
  for (const type of TYPES) {
    const I = islandAt(250, SHELF_DEFAULT, type);
    const f = prof(I, SHELF_DEFAULT, TH0);
    let pk = 0; for (let r = I.Rt0; r < I.Rbank; r += 0.05) pk = Math.max(pk, -(f(r + 0.05) - f(r)) / 0.05);
    const mean = (f(I.Rt0) - f(I.Rbank)) / (I.Rbank - I.Rt0);
    if (type === "rocky") { out.push(`rocky 250 m, shelf ${SHELF_DEFAULT} m: crown to ${fmt(I.Rberm)} m, cliff ${fmt(I.Rberm)}-${fmt(I.Rshore, 2)} m (mean ${I.cliffDeg} deg), bench ${fmt(I.Rshore, 2)}-${fmt(I.Rt0, 2)} m at ${fmt(I.yFace, 2)}..${fmt(I.yT0, 2)} m; drop ${fmt(I.Rt0)} -> ${fmt(I.Rbank)} m, mean ${mean.toFixed(3)} (${deg(mean).toFixed(1)} deg), peak ${pk.toFixed(3)} (${deg(pk).toFixed(1)} deg)`); continue; }
    out.push(`${type} 250 m, shelf ${SHELF_DEFAULT} m: ${type === "reef" ? `reef flat ${fmt(I.Rface + I.ease)}-${fmt(I.Rt0)} m at ${fmt(I.yT0, 2)} m; fore-reef` : `Dean shoreface ${fmt(I.Rbeach)}-${fmt(I.Rdean > 0 ? I.Rdean : I.Rt0)} m (A ${I.deanA}, face ${I.faceSlope.toFixed(3)})${I.Rdean > 0 ? `, nearshore zone ${fmt(I.Rdean)}-${fmt(I.Rt0)} m at ${I.zoneSlope.toFixed(3)}` : ""} to ${fmt(-I.yT0, 1)} m; toe`} ${fmt(I.Rt0)} -> ${fmt(I.Rbank)} m, mean ${mean.toFixed(3)} (${deg(mean).toFixed(1)} deg), peak ${pk.toFixed(3)} (${deg(pk).toFixed(1)} deg)`);
  }
  // The beach at its cap, along the bare angle: the swash face, where it ends, and the toe.
  out.push("");
  out.push("beach at the cap (bare angle): face slope (fit, waterline to 0.6 hFace) | hFace | bars (base depths) | toe Rt0 -> Rbank, mean slope");
  for (const L of [100, 250, 500, 750, 1000]) {
    const D = maxShelfDepth(L, "beach"), I = islandAt(L, D, "beach"), f = prof(I, D, TH0);
    const wl = waterline(I, D);
    let n = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
    for (let r = wl; f(r) >= -0.6 * I.hFace; r += 0.05) { n += 1; sx += r; sy += f(r); sxx += r * r; sxy += r * f(r); }
    const sl = -(n * sxy - sx * sy) / (n * sxx - sx * sx);
    const mean = (f(I.Rt0) - f(I.Rbank)) / (I.Rbank - I.Rt0);
    const bars = I.nBars > 0 ? `trough ${fmt(I.yTr, 2)} at r ${fmt(I.RtrC)}, crest ${fmt(I.yC1, 2)} at r ${fmt(I.Rc1)} (${fmt(I.yC1 - I.yTr, 2)} m high)${I.nBars > 1 ? `, outer trough ${fmt(I.yTr2, 2)} at r ${fmt(I.Rtr2)}, crest ${fmt(I.yC2, 2)} at r ${fmt(I.Rc2)} (${fmt(I.yC2 - I.yTr2, 2)} m)` : ""}, alongshore +-${(100 * I.barVar).toFixed(0)}%` : "no bar";
    out.push(`  ${String(L).padEnd(5)} cap ${String(D).padEnd(2)} | 1:${(1 / sl).toFixed(2)} | ${I.hFace.toFixed(2)} m, straight to r ${fmt(I.RfaceS)} | ${bars} | ${fmt(I.Rt0)} -> ${fmt(I.Rbank)} m at ${fmt(I.yT0, 2)} -> ${-D} m, 1:${(1 / mean).toFixed(1)}${I.toeForced ? " (forced)" : ""}`);
  }
  console.log(out.join("\n") + "\n");
}

// ---- 5. #47 the island-off drawn depth -------------------------------------------------------------
// cutOf(D) x D: strictly increasing over the depth stops, the 38% cut (and uCutT 0) up to 40 m, the true
// depth (cut 1) from 100 to 250 m, the 250 m block past it with the abyss in full by 500 m; never shallower.
{
  const stops = [0.5, 1, 2, 5, 10, 20, 40, 50, 60, 70, 80, 100, 150, 200, 250];
  for (let i = 1; i < stops.length; i++) if (!(drawnDepth(stops[i]) > drawnDepth(stops[i - 1]))) fail(`#47 drawn depth not strictly increasing: ${stops[i - 1]} m ${drawnDepth(stops[i - 1])} -> ${stops[i]} m ${drawnDepth(stops[i])}`);
  for (let D = 0.5; D < 250; D += 0.5) if (!(drawnDepth(D + 0.5) > drawnDepth(D))) { fail(`#47 drawn depth not strictly increasing at ${D} m`); break; }
  for (let D = 0.5; D <= 40; D += 0.5) if (cutOf(D) !== VISUAL_CUT || cutT(D) !== 0 || abyssOf(D) !== 0) { fail(`#47 ${D} m is not the 38% cut`); break; }
  for (const D of [100, 150, 200, 250]) {
    if (drawnDepth(D) !== D || cutT(D) !== 1 || abyssOf(D) !== 0) fail(`#47 ${D} m not drawn at its true depth (${drawnDepth(D)} m, abyss ${abyssOf(D)})`);
    if (openBedY(60, -40, 250, D) !== bedY(60, -40, 250, D)) fail(`#47 ${D} m drawn floor is not the real bed`);
  }
  for (const D of [500, 1000, 2000, 4000]) if (drawnDepth(D) !== 250 || abyssOf(D) !== 1 || openBedY(60, -40, 250, D) !== bedY(60, -40, 250, 250)) fail(`#47 ${D} m is not the bottomless 250 m block (${drawnDepth(D)} m, abyss ${abyssOf(D)})`);
  for (let D = 250; D <= 4000; D += 10) if (drawnDepth(D) < drawnDepth(250)) { fail(`#47 ${D} m drawn shallower than 250 m`); break; }
}

if (fails.length) {
  console.error(`island profile: ${fails.length} failure(s)`);
  for (const m of fails.slice(0, process.env.ALLFAILS ? fails.length : 60)) console.error("  " + m);
  process.exitCode = 1;
} else {
  console.log("island profile ok: GLSL = JS within 1 mm, no NaN, joins C0/C1, toe on the shelf at Rbank, reef flat, 30-45 deg fore-reef, beach 1:8 swash face, trough and bar(s) as designed at the caps, onto the Dean A 0.1 shoreface, beach toe under its cap, rocky 70 deg cliff / -1.2 m bench / 40 deg drop (or forced to land inside the wall), the shelf at every wall point and corner, visual map monotone and drawn at real height, waterline fixed, depth cap at the designed slope (0.5-4000 on the deep stops with the island off), #47 island-off drawn depth strictly increasing, 38% to 40 m, true 100-250 m, 250 m bottomless block 500-4000 m");
}
