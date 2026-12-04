// 0.12 #112: the break line's numbers for a set of islands and swells, from the same bake and detection the
// page runs (shoreBake.js, breakers.js). node tools/breakers-table.mjs [out.csv]
// One row per island, sea size, swell and side of the island (the one line straight into the swell, then the
// medians of the front, the flanks and the lee), and one for the wind sea's peak band (12 m/s, Hs 1.3 m).
import { register } from "node:module";
import fs from "node:fs";
register("./query-loader.mjs", import.meta.url);
const { bakeShore, shoreBandPeriods } = await import("../src/physics/shoreBake.js");
const { islandAt, clampShelfDepth, SHELF_DEFAULT } = await import("../src/physics/island.js");
const { peakPeriodFor } = await import("../src/physics/shoreWaves.js");
const { detectBreakers, BREAK_NAMES, BREAK_GAMMA, shoalKs } = await import("../src/physics/breakers.js");

const WIND = 12, AGE = 0.28, WIND_HS = 1.3, WIND_DIR = Math.PI / 2;
const SWELLS = [[1, 8], [2, 8], [2.5, 8], [2, 12], [2.5, 16]];
const CASES = [];
for (const type of ["reef", "beach", "rocky"]) for (const size of [250, 1000]) for (const [H, T] of SWELLS) CASES.push({ type, size, H, T });
const f = (v, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "" : v.toFixed(d));
const head = "island,size_m,shelf_m,train,H_open_m,T_s,H0_deep_m,L0_m,where,breaking_share,hb_m,Hb_m,Hb_over_hb,slope_along_wave_deg,bed_slope_deg,xi0,type,spilling_share,plunging_share,surging_share,hb_1d_m";
const rows = [head];
// The check column hb_1d_m: the break depth of the same wave on a straight shore with no refraction (Kr = 1),
// H0 Ks(T, h) = gamma h, by bisection. The detected hb on the line straight into the train should be close to it.
const hb1d = (H0, T) => { let lo = 0.05, hi = 60; for (let i = 0; i < 60; i += 1) { const m = 0.5 * (lo + hi); if (H0 * shoalKs(T, m) >= BREAK_GAMMA * m) lo = m; else hi = m; } return lo; };
const bakes = new Map();
for (const c of CASES) {
  const depth = clampShelfDepth(SHELF_DEFAULT, c.size, c.type);
  const I = islandAt(c.size, depth, c.type);
  const periods = shoreBandPeriods(peakPeriodFor(WIND, AGE));
  // the reef and the rocky island's bake does not depend on the swell's height (shoreWaves.js): one a period
  const swH = c.type === "beach" ? c.H : 0;
  const key = `${c.type}|${c.size}|${c.T}|${swH}`;
  if (!bakes.has(key)) bakes.set(key, bakeShore({ key, size: c.size, depth, type: c.type, dir: WIND_DIR, periods, swell: { dir: WIND_DIR + (25 * Math.PI) / 180, period: c.T, height: swH, spread: 0.12 }, curl: true }));
  const bake = bakes.get(key);
  const hsOpen = bake.hsOpen > 0 ? bake.hsOpen : c.H;
  const B = detectBreakers(bake, I, { swell: hsOpen, wind: WIND_HS });
  for (const t of B.trains) {
    if (t.id === "wind" && !(c.H === SWELLS[0][0] && c.T === SWELLS[0][1])) continue; // the wind sea's line is the same for every swell
    const s = t.summary, p = s.point;
    const base = [c.type, c.size, f(depth, 1), t.id, f(t.H), f(t.T, 1), f(t.H0), f(t.L0, 1)];
    rows.push([...base, "point", p.kind > 0 ? 1 : 0, f(p.hb), f(p.Hb), f(p.gamma, 3), f(p.slopeDeg, 1), f(p.bedSlopeDeg, 1), f(p.xi0), BREAK_NAMES[p.kind], "", "", "", f(hb1d(t.H0, t.T))].join(","));
    for (const side of ["front", "side", "lee"]) {
      const r = s[side];
      rows.push([...base, side, f(r.breaking), f(r.hb), f(r.Hb), f(r.gamma, 3), f(r.slopeDeg, 1), f(r.bedSlopeDeg, 1), f(r.xi0), BREAK_NAMES[r.kind], f(r.spilling), f(r.plunging), f(r.surging), f(hb1d(t.H0, t.T))].join(","));
    }
  }
}
const out = process.argv[2];
if (out) fs.writeFileSync(out, rows.join("\n") + "\n");
console.log(rows.filter((r, i) => i === 0 || /,(point|front),/.test(r)).join("\n"));
console.log(`gamma target ${BREAK_GAMMA}; ${rows.length - 1} rows${out ? " -> " + out : ""}`);
