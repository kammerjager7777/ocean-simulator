// 0.13 #129: the rock stations' numbers (breakRock.js) for the islands and swells of the plan's table, from the same
// bake and break line the page runs. node tools/rock-table.mjs [all]
// One row per island, size and swell: the medians over the cliff stations of the side facing the swell.
// Default: the rocky island, 250 and 1000 m. `all`: the reef and the beach too (no cliff stations expected).
// The second line of a case (shoal 1) is the same with the bore shoaling up the drop (breakRock.js, ROCK_SHOAL).
// front cliff surge/plunge/spill: the facing side's cliff stations by the kind of breaker at their break point;
// paths: stations followed to the waterline; collapse: those of them that surge (the collapse and the bore's roller).
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);
const { bakeShore, shoreBandPeriods } = await import("../src/physics/shoreBake.js");
const { islandAt, clampShelfDepth, SHELF_DEFAULT } = await import("../src/physics/island.js");
const { peakPeriodFor } = await import("../src/physics/shoreWaves.js");
const { detectBreakers } = await import("../src/physics/breakers.js");
const { buildRock } = await import("../src/physics/breakRock.js");

const WIND = 12, AGE = 0.28, WIND_HS = 1.3, WIND_DIR = Math.PI / 2;
const SWELLS = [[2.5, 8], [2, 12], [1, 8], [0.5, 8]];
const TYPES = process.argv[2] === "all" ? ["rocky", "reef", "beach"] : ["rocky"];
const f = (v, d = 2, w = 6) => (v === null || v === undefined || !Number.isFinite(v) ? "-" : v.toFixed(d)).padStart(w);
console.log("island  size  swell      shoal | surge cliff front |    hb     Hb     h1     Lp     Tp |    Hw      c      u     Fr  R_grn     v0     Kr | face   xi0  yTop | front cliff surge/plunge/spill | paths collapse | build ms");
const bakes = new Map();
for (const type of TYPES) for (const size of [250, 1000]) for (const [H, T] of SWELLS) {
  const depth = clampShelfDepth(SHELF_DEFAULT, size, type);
  const I = islandAt(size, depth, type);
  const periods = shoreBandPeriods(peakPeriodFor(WIND, AGE));
  const swH = type === "beach" ? H : 0;
  const key = `${type}|${size}|${T}|${swH}`;
  if (!bakes.has(key)) bakes.set(key, bakeShore({ key, size, depth, type, dir: WIND_DIR, periods, swell: { dir: WIND_DIR + (25 * Math.PI) / 180, period: T, height: swH, spread: 0.12 }, curl: true }));
  const bake = bakes.get(key);
  const B = detectBreakers(bake, I, { swell: bake.hsOpen > 0 ? bake.hsOpen : H, wind: WIND_HS });
  for (const shoal of [false, true]) {
    const t0 = performance.now(); const R = buildRock(B, bake, I, { shoal }); const ms = performance.now() - t0;
    if (!R) { console.log(`${type} ${size} ${H}/${T}: no swell line`); continue; }
    const s = R.summary, m = s.front;
    console.log(`${type.padEnd(6)} ${String(size).padStart(5)}  ${(H + " m " + T + " s").padEnd(10)} ${shoal ? 1 : 0}     | ${String(s.surging).padStart(5)} ${String(s.cliff).padStart(5)} ${String(m.count).padStart(5)} | ${f(m.hb)} ${f(m.Hb)} ${f(m.h1)} ${f(m.Lp)} ${f(m.Tp)} | ${f(m.Hw)} ${f(m.c)} ${f(m.u)} ${f(m.Fr)} ${f(m.R_green)} ${f(m.v0)} ${f(m.Kr)} | ${f(m.faceDeg, 1, 4)} ${f(m.xi0, 2, 5)} ${f(s.yTop, 2, 5)} | ${s.frontKinds.join("/")} | ${s.paths} ${s.collapse} | ${ms.toFixed(0)}`);
  }
}
console.log("plan 1.3 (tools/bore.py), Hw c u Fr: 250 m: 2.5/8 1.46 6.5 3.6 1.89; 2/12 1.32 6.2 3.2 1.80; 1/8 0.76 5.0 2.0 1.47; 0.5/8 0.53 4.6 1.4 1.33. 1000 m: 0.57 4.6 1.5; 0.55 4.6 1.5; 0.50 4.5 1.3; 0.48 4.5 1.3");
