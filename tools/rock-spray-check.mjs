// 0.13 #129 stage 3: the burst's numbers (rockSpray.js: the formulas rockView.js's vertex shader is written from)
// for one impact on the rocky island (250 m, swell 2.5 m 8 s: the facing side's median station from the same bake,
// break line and rock stations the page runs), against the plan's figures. node tools/rock-spray-check.mjs
//  1. the sheet's top if it did not break up (0.6 v^2 / 2g of the jet's upward speed) for the median and the 95th
//     percentile of kappa: the plan's 3.5 m and 13 m (from u 3.6 m/s);
//  2. drops' apexes by size from an upward start of 4.6, 9.2 and 18.3 m/s: the closed form against the plan's
//     numbers.py formula and against a stepwise (RK4) integration of dv/dt = -g (1 + v |v| / vt^2);
//  3. how high points of each size actually get with the breakup the shader applies.
import { register } from "node:module";
register("./query-loader.mjs", import.meta.url);
const { bakeShore, shoreBandPeriods } = await import("../src/physics/shoreBake.js");
const { islandAt, clampShelfDepth, SHELF_DEFAULT } = await import("../src/physics/island.js");
const { peakPeriodFor } = await import("../src/physics/shoreWaves.js");
const { detectBreakers } = await import("../src/physics/breakers.js");
const { buildRock } = await import("../src/physics/breakRock.js");
const { SPRAY, terminalSpeed, dropRise, sprayPoint, sheetTop, breakupTime, sheetUp } = await import("../src/physics/rockSpray.js");
const g = 9.81, f = (v, d = 2) => v.toFixed(d);

function front(size, H, T) {
  const depth = clampShelfDepth(SHELF_DEFAULT, size, "rocky"), I = islandAt(size, depth, "rocky");
  const bake = bakeShore({ key: "k", size, depth, type: "rocky", dir: Math.PI / 2, periods: shoreBandPeriods(peakPeriodFor(12, 0.28)), swell: { dir: Math.PI / 2 + (25 * Math.PI) / 180, period: T, height: 0, spread: 0.12 }, curl: true });
  return buildRock(detectBreakers(bake, I, { swell: H, wind: 1.3 }), bake, I).summary;
}
const kMed = SPRAY.KAPPA, k95 = SPRAY.KAPPA * Math.exp(1.6449 * SPRAY.SIGMA);
console.log(`kappa: median ${f(kMed)}, p95 ${f(k95)} (sigma ${f(SPRAY.SIGMA, 4)} = impact ${SPRAY.SIGMA_IMPACT} (+) point ${SPRAY.SIGMA_POINT}: ${f(Math.hypot(SPRAY.SIGMA_IMPACT, SPRAY.SIGMA_POINT), 4)})`);
console.log("\n1. the sheet (no breakup): top above its start = 0.6 (v cos tilt)^2 / 2g; above still water with a start at Hw / 2");
for (const [size, H, T] of [[250, 2.5, 8], [250, 2, 12], [250, 1, 8], [250, 0.5, 8], [1000, 2.5, 8]]) {
  const s = front(size, H, T), m = s.front;
  const row = [kMed, k95].map((k) => { const v = k * m.v0; return `kappa ${f(k, 1)}: v ${f(v, 1)} m/s, vertical ${f(sheetTop(v, 0))} m, tilted 20 deg ${f(sheetTop(v))} m (+${f(m.Hw / 2)} = ${f(sheetTop(v) + m.Hw / 2)} m above still water), breakup at ${f(breakupTime(v))} s (rise ${f(sheetUp(v) / g)} s)`; });
  console.log(` ${size} m, ${H} m ${T} s: v0 = u f(Fr) = ${f(m.v0)} m/s (u ${f(m.u)}, Fr ${f(m.Fr)}), cliff top ${f(s.yTop)} m\n   ${row.join("\n   ")}`);
}
console.log(" plan 1.5 (u 3.6 m/s): v0 median 10.7 m/s -> 3.5 m; p95 21 m/s -> 13 m (0.6 v^2 / 2g, vertical)");

console.log("\n2. drops' apexes by size: closed form (rockSpray.js dropRise, its largest value) | numbers.py (vt^2 / 2g) ln(1 + v0^2 / vt^2) | RK4");
const rk4 = (v0, vt) => { let v = v0, z = 0, dt = 1e-4, top = 0; const a = (u) => -g * (1 + (u * Math.abs(u)) / (vt * vt)); for (let i = 0; i < 200000 && v > 0; i += 1) { const k1 = a(v), k2 = a(v + 0.5 * dt * k1), k3 = a(v + 0.5 * dt * k2), k4 = a(v + dt * k3); z += v * dt; v += (dt * (k1 + 2 * k2 + 2 * k3 + k4)) / 6; top = Math.max(top, z); } return top; };
let worst = 0;
for (const v0 of [4.6, 9.2, 18.3]) {
  const cells = [];
  for (const D of [0.1, 0.2, 0.5, 1, 2, 3, 4, 5]) {
    const vt = terminalSpeed(D);
    let top = 0; for (let t = 0; t < 4; t += 0.001) top = Math.max(top, dropRise(v0, vt, t));
    const py = ((vt * vt) / (2 * g)) * Math.log(1 + (v0 * v0) / (vt * vt)), num = rk4(v0, vt);
    worst = Math.max(worst, Math.abs(top - py), Math.abs(top - num));
    cells.push(`${D} mm ${f(top)} | ${f(py)} | ${f(num)}`);
  }
  console.log(` v0 ${v0} m/s (ballistic ${f((v0 * v0) / (2 * g), 1)} m): ${cells.join(";  ")}`);
}
console.log(` largest difference between the three: ${worst.toExponential(2)} m`);
// falling: the closed form against RK4 from rest
{ const vt = terminalSpeed(2); let v = 0, z = 0; const dt = 1e-4; for (let i = 0; i < 10000; i += 1) { const a = (u) => -g * (1 + (u * Math.abs(u)) / (vt * vt)) ; const k1 = a(v), k2 = a(v + 0.5 * dt * k1), k3 = a(v + 0.5 * dt * k2), k4 = a(v + dt * k3); z += v * dt; v += (dt * (k1 + 2 * k2 + 2 * k3 + k4)) / 6; }
  console.log(` falling from rest 1 s, 2 mm: closed form ${f(dropRise(0, vt, 1), 3)} m, RK4 ${f(z, 3)} m`); }

console.log("\n3. with the shader's breakup (250 m, 2.5 m 8 s, start at Hw / 2, tilt 20 deg, no wind): the highest a point gets above still water, and when");
{ const s = front(250, 2.5, 8), m = s.front;
  for (const k of [kMed, k95]) {
    const v = k * m.v0, cells = [];
    for (const D of [4, 2, 1, 0.5, 0.2, 0.03]) {
      let top = 0, tt = 0; for (let t = 0; t < 8; t += 0.002) { const z = sprayPoint({ v, y0: m.Hw / 2, D }, t)[2]; if (z > top) { top = z; tt = t; } }
      cells.push(`${D} mm: ${f(top)} m at ${f(tt)} s`);
    }
    console.log(` kappa ${f(k, 1)} (v ${f(v, 1)} m/s, breakup ${f(breakupTime(v))} s): ${cells.join(";  ")}`);
  }
}
