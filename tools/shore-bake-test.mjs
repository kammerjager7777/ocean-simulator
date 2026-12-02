// Shore-wave bake checks (src/physics/shoreBake.js), on the production 256 grid over 400 m.
//  1. Open sea: a flat bed bakes to psi = 0, A = 1 (the plane wave is reproduced exactly).
//  2. Snell: on a straight beach the baked crest angle follows k(h) sin(theta) = k0 sin(theta0)
//     within 2 degrees, for the three band periods and two angles of arrival.
//  3. Shoaling: on that beach, head-on, A follows Ks = sqrt(cg0 / cg) within 3%.
//  4. The live island bakes, is finite everywhere, and is weaker behind the island than in front.
//  5. The swell band (off: zero tiles; on: finite, turned, lee weaker).
//  6. The beach's swell breaks in the bake (BEACH_BREAK), at the depth caps of 100, 250 and 1000 m at
//     20 m/s: Hs never past 0.78 of the depth, breaking on the sandbar crest (Hs over 0.6 of the
//     depth there), reformed in the trough behind it (under 0.45), the open sea at most 0.42 of its
//     depth. The reef's swell is the same baked with a height as without one.
//  7. (#8) The wind sea's wrap reaches further into the lee than ?wrap=old's bake; the swell is untouched.
import { bakeShoreField, bakeShore, shoreBandPeriods, SHORE_N, BEACH_BREAK } from "../src/physics/shoreBake.js";
import { islandAt, sandbarBed, maxShelfDepth } from "../src/physics/island.js";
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
// 6. the beach's swell breaks
{
  const Hs = 2.5, swell = { dir: Math.PI / 4, period: 13, height: Hs };
  for (const size of [100, 250, 1000]) {
    const D = maxShelfDepth(size, "beach"), I = islandAt(size, D, "beach");
    const r = bakeShore({ size, depth: D, type: "beach", dir: Math.PI / 2, periods: shoreBandPeriods(5.83), swell });
    const nn = r.n, cellB = I.mapSpan / nn, per = nn * nn * 4;
    let over = 0, open = 0;
    for (let j = 0; j < nn; j += 1) for (let i = 0; i < nn; i += 1) {
      const d = -sandbarBed(I.mapOriginX + (i + 0.5) * cellB, I.mapOriginZ + (j + 0.5) * cellB, D, I);
      if (d < 0.35) continue;
      for (const t of [6, 7]) { const hs = Hs * r.tiles[t * per + (j * nn + i) * 4 + 1]; over = Math.max(over, hs / d); if (d >= D - 1e-6) open = Math.max(open, hs / d); }
    }
    // Along the swell's own line into the island, from upwind: Hs / d on the inner bar's crest, and the
    // least in the trough behind it.
    const ux = -Math.cos(swell.dir), uz = -Math.sin(swell.dir);
    const at = (rr) => { const x = I.cx + rr * ux, z = I.cz + rr * uz, gx = Math.floor((x - I.mapOriginX) / cellB), gz = Math.floor((z - I.mapOriginZ) / cellB);
      const A = Math.sqrt(0.5 * (r.tiles[6 * per + (gz * nn + gx) * 4 + 1] ** 2 + r.tiles[7 * per + (gz * nn + gx) * 4 + 1] ** 2)); return { d: -sandbarBed(x, z, D, I), hs: Hs * A }; };
    let crest = null, trough = Infinity;
    for (let rr = I.RtrC; rr < I.Rc1 + 8; rr += 0.25) { const q = at(rr); if (q.d > 0.35 && (!crest || q.d < crest.d)) crest = { ...q, rr }; }
    for (let rr = I.RtrC; rr < crest.rr; rr += 0.25) { const q = at(rr); if (q.d > crest.d + 0.3) trough = Math.min(trough, q.hs / q.d); }
    check(`beach ${size} m: swell Hs never past ${BEACH_BREAK.cap} of the depth, the open sea at most ${BEACH_BREAK.stable}`, over <= BEACH_BREAK.cap + 1e-3 && open <= BEACH_BREAK.stable + 0.01, `max Hs/d ${over.toFixed(3)}, open sea ${open.toFixed(3)}`);
    check(`beach ${size} m: breaking on the bar crest, reformed in the trough`, crest.hs / crest.d > BEACH_BREAK.on && trough < 0.45, `bar crest d ${crest.d.toFixed(2)} m Hs ${crest.hs.toFixed(2)} m (Hs/d ${(crest.hs / crest.d).toFixed(2)}), trough Hs/d ${trough.toFixed(2)}`);
  }
  const base = { size: 250, depth: 2, type: "reef", dir: Math.PI / 2, periods: shoreBandPeriods(5.83) };
  const a = bakeShore({ ...base, swell: { dir: Math.PI / 4, period: 13 } }), b = bakeShore({ ...base, swell: { dir: Math.PI / 4, period: 13, height: Hs } });
  let same = a.tiles.length === b.tiles.length;
  for (let c = 0; same && c < a.tiles.length; c += 1) if (a.tiles[c] !== b.tiles[c]) same = false;
  check("reef: the swell's height does not change its bake", same);
}
// 7. #8 the wind sea's wrap: with wrap (the default) the wind sea's bands carry more into the island's shadow
//    (rms of the two arrivals, the peak and chop bands, on the downwind axis 60 to 100 m from the centre), the
//    swell's tiles are the same as wrap=old's, and wrap=old bakes no slower.
{
  for (const type of ["reef", "beach"]) {
    const D = maxShelfDepth(250, type), I = islandAt(250, D, type);
    const base = { size: 250, depth: D, type, dir: Math.PI / 2, periods: shoreBandPeriods(5.83), swell: { dir: Math.PI / 2 + 0.44, period: 13 } };
    const on = bakeShore(base), old = bakeShore({ ...base, wrap: false });
    const nn = on.n, per = nn * nn * 4, cellB = I.mapSpan / nn;
    const lee = (r, b) => { let s = 0, m = 0; for (let a = 60; a <= 100; a += 10) { const i = Math.floor((I.cx - I.mapOriginX) / cellB), j = Math.floor((I.cz + a - I.mapOriginZ) / cellB), q = j * nn + i; s += 0.5 * (r.tiles[(2 * b) * per + q * 4 + 1] ** 2 + r.tiles[(2 * b + 1) * per + q * 4 + 1] ** 2); m += 1; } return Math.sqrt(s / m); };
    let same = true; for (let c = 6 * per; c < 8 * per; c += 1) if (on.tiles[c] !== old.tiles[c]) { same = false; break; }
    const rows = [0, 1].map((b) => `b${b} ${lee(old, b).toFixed(2)} -> ${lee(on, b).toFixed(2)}`).join(", ");
    check(`${type}: the wrapped wind sea reaches further into the lee, the swell unchanged`, same && lee(on, 0) > lee(old, 0) && lee(on, 1) > lee(old, 1), `lee rms A ${rows}; ${on.ms.toFixed(0)} ms (wrap=old ${old.ms.toFixed(0)} ms)`);
  }
}
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1); }
console.log("shore bake ok");
