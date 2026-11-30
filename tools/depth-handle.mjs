// Seabed-depth handle self-check. node tools/depth-handle.mjs
// 1. The drag is monotone from the frozen grab axis, deeper toward the bed and shallower
//    toward the surface, for several cameras and all four corners. Dragging from the surface
//    to the drawn sand line changes the depth by the real column there.
// 2. The arrow at a corner runs from still water to the sand line the wall draws there
//    (islandFloorVisual, or visualBedY with the island off), and reads the real column
//    (sandbarBed / bedY). The set depth is the open shelf: a corner the profile has not
//    reached it at reads the real, shallower bed there (never deeper than the set depth),
//    and a box whose whole wall is on the shelf reads the set depth.
// 3. From the oblique, low and side cameras the arrow at 20 / 40 / 80 m is long enough
//    for both heads where the corner holds at least 8 m of water. (The top-down camera sees
//    a vertical column end-on, the far one sees the whole box as a few hundred pixels, and a
//    beach corner a metre or two deep is a short column; those legitimately draw short shafts.)
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);

const { snapDepth, depthMax, depthLabel, depthAxis, depthFromPixel, bedFor, depthArrow, DEPTH_MIN, DEPTH_MAX, ARROW_HEADS_MIN } = await import("../src/ui/v23/depthDrag.js");
const { islandAt, sandbarBed, islandFloorVisual, depthRequest, maxShelfDepth, ISLAND_TYPES } = await import("../src/physics/island.js");
const { bedY, bedRelief, visualBedY, openBedY, VISUAL_CUT } = await import("../src/render/seabed.js");

const fails = [];
const fail = (m) => fails.push(m);

// A pinhole camera looking at the origin, 1000 x 700 px.
function camera(eye, fov = 0.9) {
  const len = Math.hypot(...eye);
  const f = eye.map((v) => -v / len);
  let r = [f[2], 0, -f[0]];
  const rl = Math.hypot(...r); r = r.map((v) => v / rl);
  const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
  const k = 350 / Math.tan(fov / 2);
  return (x, y, z) => {
    const d = [x - eye[0], y - eye[1], z - eye[2]];
    const cz = d[0] * f[0] + d[1] * f[1] + d[2] * f[2];
    if (cz < 0.1) return null;
    return [500 + (k * (d[0] * r[0] + d[1] * r[1] + d[2] * r[2])) / cz, 350 - (k * (d[0] * u[0] + d[1] * u[1] + d[2] * u[2])) / cz];
  };
}
const CAMS = {
  oblique: [220, 140, 260],
  low: [300, 25, -180],
  high: [-90, 420, 120],
  side: [-320, 60, -40],
  far: [900, 500, 900],
};

// ---- 1. monotone drag ------------------------------------------------------------------
let checked = 0;
for (const [name, eye] of Object.entries(CAMS)) for (const S of [100, 250, 1000]) for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
  const proj = camera(eye);
  const x = sx * S / 2, z = sz * S / 2;
  const grab = 30, ref = 25, drawn = -VISUAL_CUT * ref;
  const axis = depthAxis(proj, x, z, ref, drawn);
  const g = proj(x, -grab * 0.5, z);
  if (!g) continue;
  checked += 1;
  const tag = `${name} S=${S} corner ${sx},${sz}`;
  // The cursor slides down the column on screen (toward the bed), then back up past the surface.
  let prev = -Infinity;
  for (let d = grab * 0.5; d <= grab * 0.5 + 60; d += 2) {
    const p = proj(x, -d, z); if (!p) break;
    const v = depthFromPixel(axis, grab, g[0], g[1], p[0], p[1]);
    if (!(v > prev)) { fail(`${tag}: not deeper toward the bed at ${d} m (${prev.toFixed(2)} -> ${v.toFixed(2)})`); break; }
    prev = v;
  }
  prev = Infinity;
  for (let d = grab * 0.5; d >= -40; d -= 2) {
    const p = proj(x, -d, z); if (!p) break;
    const v = depthFromPixel(axis, grab, g[0], g[1], p[0], p[1]);
    if (!(v < prev)) { fail(`${tag}: not shallower toward the surface at ${d} m`); break; }
    prev = v;
  }
  // Surface to the drawn sand line is the real column, unless the column is so short on
  // screen that the pixel floor takes over.
  const s0 = proj(x, 0, z), s1 = proj(x, drawn, z);
  if (s0 && s1 && Math.hypot(s1[0] - s0[0], s1[1] - s0[1]) / ref >= 3) {
    const dv = depthFromPixel(axis, grab, s0[0], s0[1], s1[0], s1[1]) - grab;
    if (Math.abs(dv - ref) > 1e-6) fail(`${tag}: surface to the drawn bed moves the depth ${dv.toFixed(3)} m, real column ${ref}`);
  }
  // A sideways wiggle across the column does not change the depth.
  const side = depthFromPixel(axis, grab, g[0], g[1], g[0] - 40 * axis.screen[1], g[1] + 40 * axis.screen[0]);
  if (Math.abs(side - grab) > 1e-9) fail(`${tag}: a sideways move changed the depth`);
}
if (checked < 40) fail(`only ${checked} camera/corner cases on screen`);
// Snap and clamp.
for (const [v, want] of [[0.2, DEPTH_MIN], [1.2, 1], [0.8, 1], [1.4, 1.5], [2.4, 2], [39.5, 40], [40.49, 40], [95, 100], [120, 100], [700, 500], [3000, DEPTH_MAX], [9000, DEPTH_MAX]]) if (snapDepth(v) !== want) fail(`snapDepth(${v}) = ${snapDepth(v)}, want ${want}`);
// The cap: island off goes to the abyss (#11: DEPTH_MAX, 4000 m) at every size; island on stops at maxShelfDepth (at most 80 m) and says why.
for (const S of [100, 250, 500, 1000]) {
  if (depthMax(S, false, "reef") !== DEPTH_MAX) fail(`island off ${S} m: depthMax ${depthMax(S, false, "reef")}, want ${DEPTH_MAX}`);
  if (snapDepth(9000, 1, depthMax(S, false, "beach")) !== DEPTH_MAX || snapDepth(0, 1, depthMax(S, false, "beach")) !== DEPTH_MIN) fail(`island off ${S} m: snap range is not ${DEPTH_MIN}-${DEPTH_MAX}`);
  if (depthLabel(80, S, false, "reef") !== "80 m") fail(`island off ${S} m: label "${depthLabel(80, S, false, "reef")}"`);
  for (const type of ["reef", "beach", "rocky"]) {
    const cap = depthMax(S, true, type);
    if (snapDepth(95, 1, cap) !== cap) fail(`${type} ${S} m: snap 95 -> ${snapDepth(95, 1, cap)}, want the cap ${cap}`);
    if (cap < 80 && !/max · \d+ m ocean$/.test(depthLabel(cap, S, true, type))) fail(`${type} ${S} m: no cap hint in "${depthLabel(cap, S, true, type)}"`);
  }
}
if (depthMax(100, true, "reef") >= 80) fail("a 100 m reef still allows 80 m");
// #20: the request is kept, the live depth is min(request, cap) in 2..80, a cap that rises
// brings it back up to the request, an edit is the new request, island off shows the request.
{
  const R = depthRequest(60);
  const live = (S, t, on = true) => R.live(S, t, on);
  const want = (tag, got, w) => { if (got !== w) fail(`request: ${tag}: live ${got}, want ${w}`); };
  const cap = (S, t) => maxShelfDepth(S, t);
  want("reef 250 asks 60", live(250, "reef"), Math.min(60, cap(250, "reef")));
  if (cap(250, "reef") >= 60) fail("request: a 250 m reef no longer caps 60 m (the sequence below tests nothing)");
  want("reef 100", live(100, "reef"), cap(100, "reef"));
  want("reef back to 250", live(250, "reef"), cap(250, "reef"));
  want("reef 1000", live(1000, "reef"), 60);
  want("beach 1000", live(1000, "beach"), cap(1000, "beach"));
  want("reef again", live(1000, "reef"), 60);
  if (R.request !== 60) fail(`request: caps changed the request to ${R.request}`);
  R.edit(20); want("edit 20 at 1000", live(1000, "reef"), 20);
  want("edit 20, 100", live(100, "reef"), Math.min(20, cap(100, "reef")));
  want("edit 20, back to 1000", live(1000, "reef"), 20);
  R.edit(60);
  for (const S of [100, 250, 1000]) want(`island off ${S}`, live(S, "reef", false), 60);
  for (const [v, w] of [[95, 100], [5000, 4000], [0, 0.5], [1.4, 1.5], [0.9, 1], [33.6, 34]]) { R.edit(v); if (R.request !== w) fail(`request: edit(${v}) -> ${R.request}, want ${w}`); }
  R.edit(NaN); if (R.request !== 34) fail("request: edit(NaN) changed the request");
  // Every type and every size: live = clamp(min(request, cap)), never above the cap, back to
  // the request once the cap allows it (so a new type such as rocky needs nothing of its own).
  const types = Array.isArray(ISLAND_TYPES) ? ISLAND_TYPES : ["reef", "beach"];
  for (const t of types) for (const r of [2, 10, 26, 45, 60, 80]) {
    R.edit(r);
    for (let S = 100; S <= 1000; S += 10) {
      const c = cap(S, t), l = live(S, t);
      if (l !== Math.max(2, Math.min(80, r, c))) fail(`request ${r} ${t} ${S} m: live ${l}, cap ${c}`);
    }
    for (let S = 1000; S >= 100; S -= 10) if (live(S, t) !== Math.max(2, Math.min(r, cap(S, t)))) fail(`request ${r} ${t} shrinking to ${S} m: live ${live(S, t)}`);
    if (R.request !== r) fail(`request ${r} ${t}: the sweep changed it to ${R.request}`);
  }
  // Rocky spring-back by name (merge of #20 and #17): 60 asked at 100 m is held at the rocky
  // cap (31), and growing the sea to 250 m brings back the 60.
  if (types.includes("rocky")) {
    R.edit(60);
    want("rocky cap 100", cap(100, "rocky"), 31);
    want("rocky request 60 at 100", live(100, "rocky"), 31);
    want("rocky request 60 grown to 250", live(250, "rocky"), 60);
    want("rocky back to 100", live(100, "rocky"), 31);
    if (R.request !== 60) fail(`rocky spring-back changed the request to ${R.request}`);
  }
}
// A degenerate camera (corner off screen) still gives a usable, downward axis.
const dead = depthAxis(() => null, 0, 0, 30, -11.4);
if (!(dead.screen[1] === 1 && dead.mPerPx > 0)) fail("off-screen corner has no fallback axis");

// ---- 2. arrow = drawn sand line, metres = reached column -----------------------------------
// One screen pixel per world metre, so the arrow's length is the drawn column it spans.
const flat = (x, y) => [x, -y];
const rows = [["type", "S", "set", "shown", "corner", "reached", "drawn", "arrow", "slider"]];
const check = (type, S, D, I, x, z, label) => {
  const on = type !== "off";
  const B = bedFor(S, D, on, on ? type : "reef")(x, z);
  const T = VISUAL_CUT * (-D + bedRelief(x, z, S, D));
  const real = on ? sandbarBed(x, z, D, I) : bedY(x, z, S, D);
  const drawn = on ? islandFloorVisual(x, z, D, I, T) : openBedY(x, z, S, D);
  const tag = `${type} S=${S} D=${D} at ${x},${z}`;
  if (!Object.is(B.real, real)) fail(`${tag}: overlay real bed is not the physics bed`);
  if (!Object.is(B.drawn, drawn)) fail(`${tag}: overlay drawn bed ${B.drawn} is not the wall vertex ${drawn}`);
  const A = depthArrow(flat, x, z, B.real, B.drawn);
  if (!A) { fail(`${tag}: no arrow`); return null; }
  const len = Math.hypot(A.b[0] - A.a[0], A.b[1] - A.a[1]);
  if (Math.abs(A.b[1] - -drawn) > 1e-9 || Math.abs(len + drawn) > 1e-9) fail(`${tag}: arrow bottom ${-A.b[1]} is not the drawn bed ${drawn}`);
  if (Math.abs(A.reached + real) > 1e-12) fail(`${tag}: arrow reads ${A.reached}, real column ${-real}`);
  rows.push([type, S, label ?? D, D, `${Math.sign(x) > 0 ? "+" : "-"},${Math.sign(z) > 0 ? "+" : "-"}`, A.reached.toFixed(2), (-drawn).toFixed(2), len.toFixed(2), label ? "unchanged" : D]);
  return A;
};
for (const type of ["reef", "beach", "rocky"]) for (const [S, D] of [[100, 20], [100, 80], [250, 20], [250, 40], [250, 60], [250, 80], [1000, 60], [1000, 80]]) {
  const I = islandAt(S, D, type);
  const h = S / 2;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const before = rows.length;
    const A = check(type, S, D, I, sx * h, sz * h);
    if (A && A.reached > D + 0.01) fail(`${type} S=${S} D=${D}: corner reads ${A.reached.toFixed(3)} m, deeper than the set ${D}`);
    if (A && I.wallMin >= D - 0.01 && Math.abs(A.reached - D) > 0.01) fail(`${type} S=${S} D=${D}: wall on the shelf but the corner reads ${A.reached.toFixed(3)} m`);
    if (!(sx === 1 && sz === 1)) rows.length = before;
  }
}
// Live: mid-drag the overlay rebuilds at the eased shown depth, and the arrow follows it.
for (const shown of [24.3, 51.7, 78.2]) {
  const A = check("reef", 100, shown, islandAt(100, shown, "reef"), 50, 50, "drag");
  // check() already holds it to the physics bed at the shown depth; it never reads deeper than that.
  if (!A || A.reached > shown + 0.01) fail(`small sea arrow reads deeper than shown ${shown}: ${A && A.reached}`);
}
// Island off: the relief bed, drawn at the 38% cut up to 40 m (the same wall vertex as before #47).
check("off", 250, 40, null, 125, 125);
{ const B = bedFor(250, 40, false, "reef")(125, 125); if (!Object.is(B.drawn, visualBedY(125, 125, 250, 40))) fail("off 40 m: drawn bed moved off the 38% cut"); }
// #47: from 100 to 250 m the drawn bed is the real bed (true depth); past 250 m it stays the 250 m bed.
for (const D of [100, 150, 200, 250]) {
  check("off", 250, D, null, 125, 125);
  const B = bedFor(250, D, false, "reef")(125, 125);
  if (!Object.is(B.drawn, B.real)) fail(`off ${D} m: drawn bed ${B.drawn} is not the real bed ${B.real}`);
}
for (const D of [500, 4000]) {
  const B = bedFor(250, D, false, "reef")(125, 125);
  if (!Object.is(B.drawn, bedY(125, 125, 250, 250))) fail(`off ${D} m: drawn bed ${B.drawn} is not the 250 m block's ${bedY(125, 125, 250, 250)}`);
}

// ---- 3. both heads at 20 / 40 / 80 m on every on-screen near camera ---------------------------
let heads = 0, headMin = Infinity;
for (const [name, eye] of Object.entries(CAMS)) {
  if (name === "far" || name === "high") continue;
  const proj = camera(eye);
  for (const type of ["reef", "beach", "rocky"]) for (const S of [100, 250]) for (const D of [20, 40, 80]) {
    const bed = bedFor(S, D, true, type);
    for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
      const x = sx * S / 2, z = sz * S / 2;
      const B = bed(x, z);
      const A = depthArrow(proj, x, z, B.real, B.drawn);
      if (!A || !A.a || !A.b || !(B.real <= -8)) continue;
      const l = Math.hypot(A.b[0] - A.a[0], A.b[1] - A.a[1]);
      heads += 1; headMin = Math.min(headMin, l);
      if (l < ARROW_HEADS_MIN) fail(`${name} ${type} S=${S} D=${D} corner ${sx},${sz}: arrow ${l.toFixed(1)} px, too short for its heads`);
    }
  }
}
if (heads < 60) fail(`only ${heads} on-screen arrows for the head check`);

const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
console.log(rows.map((r) => r.map((v, i) => String(v).padEnd(w[i])).join("  ")).join("\n"));
if (fails.length) {
  console.error(`depth handle: ${fails.length} failure(s)`);
  for (const m of fails.slice(0, 40)) console.error("  " + m);
  process.exitCode = 1;
} else {
  console.log(`depth handle ok: monotone both ways on ${checked} camera/corner cases, surface-to-sand-line = real column, arrow bottom = drawn wall vertex, metres = physics bed, heads on ${heads} arrows (shortest ${headMin.toFixed(0)} px)`);
}
