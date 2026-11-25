// Seabed-depth handle self-check. node tools/depth-handle.mjs
// 1. The drag is monotone from the frozen grab axis, deeper toward the bed and shallower
//    toward the surface, for several cameras and all four corners, and roughly 1:1 in metres.
// 2. The arrow at a corner is the reached water column (surface to sandbarBed there), not
//    the slider: equal to the set depth on a small sea, shallower on a 250 m sea at 40 / 80 m.
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);

const { snapDepth, depthAxis, depthFromPixel, bedFor, depthArrow, DEPTH_MIN, DEPTH_MAX } = await import("../src/ui/v23/depthDrag.js");
const { islandAt, sandbarBed } = await import("../src/physics/island.js");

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
  const grab = 30, ref = 25;
  const axis = depthAxis(proj, x, z, ref);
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
  // 1:1: five metres of world column under the cursor is about five metres of depth,
  // unless the column is so short on screen that the pixel floor takes over.
  const p5 = proj(x, -grab * 0.5 - 5, z);
  const pxPerM = Math.hypot(proj(x, -ref, z)[0] - proj(x, 0, z)[0], proj(x, -ref, z)[1] - proj(x, 0, z)[1]) / ref;
  if (p5 && pxPerM >= 3) {
    const dv = depthFromPixel(axis, grab, g[0], g[1], p5[0], p5[1]) - grab;
    if (Math.abs(dv - 5) > 0.75) fail(`${tag}: 5 m of column moves the depth ${dv.toFixed(2)} m`);
  }
  // A sideways wiggle across the column does not change the depth.
  const side = depthFromPixel(axis, grab, g[0], g[1], g[0] - 40 * axis.screen[1], g[1] + 40 * axis.screen[0]);
  if (Math.abs(side - grab) > 1e-9) fail(`${tag}: a sideways move changed the depth`);
}
if (checked < 40) fail(`only ${checked} camera/corner cases on screen`);
// Snap and clamp.
for (const [v, want] of [[1.2, DEPTH_MIN], [2.4, 2], [39.5, 40], [40.49, 40], [95, DEPTH_MAX]]) if (snapDepth(v) !== want) fail(`snapDepth(${v}) = ${snapDepth(v)}, want ${want}`);
// A degenerate camera (corner off screen) still gives a usable, downward axis.
const dead = depthAxis(() => null, 0, 0, 30);
if (!(dead.screen[1] === 1 && dead.mPerPx > 0)) fail("off-screen corner has no fallback axis");

// ---- 2. arrow = reached column ------------------------------------------------------------
// One screen pixel per world metre, so the arrow's length is the column it measures.
const flat = (x, y) => [x, -y];
const rows = [["type", "S", "set", "shown", "corner", "reached", "arrow", "slider"]];
for (const type of ["reef", "beach"]) for (const [S, D, expect] of [[100, 20, "set"], [100, 80, "set"], [250, 40, "less"], [250, 80, "less"]]) {
  if (type === "beach" && S === 100) continue; // the beach shoreface reaches past a 100 m wall (slope-fit report)
  const I = islandAt(S, D, type);
  const bed = bedFor(S, D, true, type);
  const h = S / 2;
  for (const [sx, sz] of [[1, 1], [-1, 1], [1, -1], [-1, -1]]) {
    const x = sx * h, z = sz * h;
    const b = bed(x, z);
    if (Math.abs(b - sandbarBed(x, z, D, I)) > 1e-12) fail(`${type} S=${S} D=${D}: overlay bed is not sandbarBed`);
    const A = depthArrow(flat, x, z, b);
    if (!A) { fail(`${type} S=${S} D=${D}: no arrow at ${sx},${sz}`); continue; }
    const len = Math.hypot(A.b[0] - A.a[0], A.b[1] - A.a[1]);
    if (Math.abs(len - -b) > 1e-9) fail(`${type} S=${S} D=${D}: arrow ${len} m, column ${-b} m`);
    if (expect === "set" && Math.abs(len - D) > 0.03) fail(`${type} S=${S} D=${D}: small sea arrow ${len.toFixed(3)} m, set ${D}`);
    if (expect === "less" && !(len < D - 1)) fail(`${type} S=${S} D=${D}: 250 m arrow ${len.toFixed(2)} m should be the shallower reached column`);
    if (sx === 1 && sz === 1) rows.push([type, S, D, D, "+,+", (-b).toFixed(2), len.toFixed(2), D]);
  }
}
// Live: mid-drag the overlay rebuilds at the eased shown depth, and the arrow follows it.
for (const shown of [24.3, 51.7, 78.2]) {
  const b = bedFor(100, shown, true, "reef")(50, 50);
  const A = depthArrow(flat, 50, 50, b);
  if (!A || Math.abs(A.reached - shown) > 0.03) fail(`small sea arrow does not track shown ${shown}: ${A && A.reached}`);
  rows.push(["reef", 100, "drag", shown, "+,+", (-b).toFixed(2), A ? A.reached.toFixed(2) : "--", "unchanged"]);
}
// Island off: the arrow is the open-ocean relief bed at the corner.
{
  const b = bedFor(250, 40, false, "reef")(125, 125);
  const A = depthArrow(flat, 125, 125, b);
  if (!A || Math.abs(A.reached + b) > 1e-12) fail("island off: arrow is not the relief bed");
  rows.push(["off", 250, 40, 40, "+,+", (-b).toFixed(2), A ? A.reached.toFixed(2) : "--", 40]);
}

const w = rows[0].map((_, i) => Math.max(...rows.map((r) => String(r[i]).length)));
console.log(rows.map((r) => r.map((v, i) => String(v).padEnd(w[i])).join("  ")).join("\n"));
if (fails.length) {
  console.error(`depth handle: ${fails.length} failure(s)`);
  for (const m of fails.slice(0, 40)) console.error("  " + m);
  process.exitCode = 1;
} else {
  console.log(`depth handle ok: monotone both ways on ${checked} camera/corner cases, ~1:1, arrow = reached column`);
}
