// Shore-wave bake checks (src/physics/shoreBake.js), on the production 256 grid over 400 m.
//  1. Open sea: a flat bed bakes to psi = 0, A = 1 (the plane wave is reproduced exactly).
//  2. Snell: on a straight beach the baked crest angle follows k(h) sin(theta) = k0 sin(theta0)
//     within 2 degrees, for the three band periods and two angles of arrival.
//  3. Shoaling: on that beach, head-on, A follows Ks = sqrt(cg0 / cg) within 3%.
//  4. The live island bakes, is finite everywhere, and is weaker behind the island than in front.
import { bakeShoreField, bakeShore, shoreBandPeriods, SHORE_N } from "../src/physics/shoreBake.js";
import { wavenumber } from "../src/physics/spectrum.js";

const G = 9.81;
const n = SHORE_N, span = 400, origin = -200, cell = span / n, depth = 40;
let failed = 0;
const check = (name, okv, detail) => { console.log(`${okv ? "ok  " : "FAIL"} ${name}${detail ? "  " + detail : ""}`); if (!okv) failed += 1; };
const deg = (r) => (r * 180) / Math.PI;

// 1. flat bed
{
  const f = bakeShoreField({ n, span, originX: origin, originZ: origin, bed: () => -depth, depth, period: 5.8, dirX: Math.cos(0.6), dirZ: Math.sin(0.6) });
  let p = 0, a = 0;
  for (let c = 0; c < n * n; c += 1) { p = Math.max(p, Math.abs(f.data[c * 4])); a = Math.max(a, Math.abs(f.data[c * 4 + 1] - 1)); }
  check("flat bed: psi = 0, A = 1", p < 1e-3 && a < 1e-3, `max |psi| ${p.toExponential(2)} rad, max |A - 1| ${a.toExponential(2)}`);
}

// 2, 3. Straight beach: 40 m deep for x < -110, then a plane slope up to 1 m at x = 110.
const beachH = (x) => (x < -110 ? depth : x > 110 ? 1 : depth + ((1 - depth) * (x + 110)) / 220);
const beach = (x) => -beachH(x);
const cg = (w, h) => { const k = wavenumber(w, h, G), kh = Math.min(k * h, 40); return 0.5 * (w / k) * (1 + (2 * kh) / Math.sinh(2 * kh)); };
let worst = 0;
for (const T of shoreBandPeriods(5.8)) for (const th0 of [30, 55]) {
  const t0 = (th0 * Math.PI) / 180, w = (2 * Math.PI) / T;
  const f = bakeShoreField({ n, span, originX: origin, originZ: origin, bed: beach, depth, period: T, dirX: Math.cos(t0), dirZ: Math.sin(t0) });
  const k0 = wavenumber(w, depth, G);
  const rows = [];
  for (const hT of [20, 10, 6, 3, 2]) {
    const x = -110 + ((depth - hT) * 220) / (depth - 1);
    const i = Math.round((x - origin) / cell - 0.5);
    // away from the side the wave comes in through (its sloping part is not a plane-wave border)
    let s = 0, m = 0;
    for (let j = Math.round(0.62 * n); j < Math.round(0.78 * n); j += 1) {
      const c = j * n + i;
      s += Math.atan2(k0 * Math.sin(t0) + f.data[c * 4 + 3], k0 * Math.cos(t0) + f.data[c * 4 + 2]); m += 1;
    }
    const got = deg(s / m);
    const hC = beachH(origin + (i + 0.5) * cell);
    const want = deg(Math.asin((k0 * Math.sin(t0)) / wavenumber(w, hC, G)));
    worst = Math.max(worst, Math.abs(got - want));
    rows.push(`${hC.toFixed(1)} m ${got.toFixed(1)}/${want.toFixed(1)}`);
  }
  console.log(`     T ${T.toFixed(2)} s from ${th0} deg: baked/Snell at ${rows.join(", ")}`);
}
check("Snell on a straight beach within 2 deg", worst < 2, `worst ${worst.toFixed(2)} deg`);
{
  const T = 5.8, w = (2 * Math.PI) / T;
  const f = bakeShoreField({ n, span, originX: origin, originZ: origin, bed: beach, depth, period: T, dirX: 1, dirZ: 0 });
  let worstK = 0; const rows = [];
  for (const hT of [10, 6, 3, 2]) {
    const x = -110 + ((depth - hT) * 220) / (depth - 1);
    const i = Math.round((x - origin) / cell - 0.5), c = (n >> 1) * n + i;
    const hC = beachH(origin + (i + 0.5) * cell);
    const ks = Math.sqrt(cg(w, depth) / cg(w, hC));
    worstK = Math.max(worstK, Math.abs(f.data[c * 4 + 1] / ks - 1));
    rows.push(`${hC.toFixed(1)} m ${f.data[c * 4 + 1].toFixed(3)}/${ks.toFixed(3)}`);
  }
  check("shoaling head-on: A = Ks within 3%", worstK < 0.03, `baked/Ks at ${rows.join(", ")}`);
}

// 4. the live island, every type
for (const type of ["reef", "beach", "rocky"]) {
  const r = bakeShore({ size: 250, depth: 40, type, dir: Math.PI / 2, periods: shoreBandPeriods(5.83) });
  let finite = true;
  for (let c = 0; c < r.tiles.length; c += 1) if (!Number.isFinite(r.tiles[c])) { finite = false; break; }
  const b1 = r.bands[1];
  check(`${type} island bakes finite`, finite, `${r.ms.toFixed(0)} ms for ${r.bands.length} bands x 2 arrivals, rounds ${r.bands.map((b) => b.rounds).join("/")}`);
  check(`${type} island: lee weaker than front on the shallow ring`, b1.ringA.lee < b1.ringA.front, r.bands.map((b) => `T ${b.period.toFixed(1)} s front ${b.ringA.front} side ${b.ringA.side} lee ${b.ringA.lee} psiMax ${b.psiMax}`).join("; "));
}
// 5. the swell band: off, its two tiles are zero; on, it bakes finite with its own direction and
//    period, turns further than the wind sea (a longer wave feels the bed sooner) and is weaker
//    behind the island (behind as the swell sees it) than in front.
{
  const base = { size: 250, depth: 40, type: "reef", dir: Math.PI / 2, periods: shoreBandPeriods(5.83) };
  const off = bakeShore(base), on = bakeShore({ ...base, swell: { dir: Math.PI / 4, period: 13 } });
  const per = n * n * 4;
  let zero = true, finite = true, same = true, turned = 0;
  for (let c = 6 * per; c < 8 * per; c += 1) { if (off.tiles[c] !== 0) zero = false; if (!Number.isFinite(on.tiles[c])) finite = false; }
  for (let c = 0; c < 6 * per; c += 1) if (off.tiles[c] !== on.tiles[c]) { same = false; break; }
  for (let c = 6 * n * n; c < 7 * n * n; c += 1) turned = Math.max(turned, Math.hypot(on.tiles[c * 4 + 2], on.tiles[c * 4 + 3]));
  const sw = on.bands[3];
  check("swell off: its tiles are zero, and 8 tiles are returned", zero && off.tiles.length === 8 * per && off.bands.length === 3);
  check("swell on: the wind sea's tiles are unchanged", same);
  check("swell on: bakes finite, lee weaker than front", finite && sw && sw.ringA.lee < sw.ringA.front, sw ? `T ${sw.period} s front ${sw.ringA.front} side ${sw.ringA.side} lee ${sw.ringA.lee} psiMax ${sw.psiMax}, ${on.ms.toFixed(0)} ms for 4 bands (${off.ms.toFixed(0)} ms for 3)` : "");
  check("swell on: the bed bends its wavevector", turned > 0.5 * sw.k0, `largest bend ${(turned / sw.k0).toFixed(2)} of its open-sea wavenumber`);
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("shore bake ok");
