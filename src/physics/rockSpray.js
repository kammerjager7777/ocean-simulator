// 0.13 #129, stage 3: the impact burst's numbers and its path maths, in JS. rockView.js's vertex shader is written from
// the same constants and the same formulas (a point's place as a function of its age alone: stateless);
// tools/rock-spray-check.mjs runs these against the plan's figures and against a stepwise integration.
//
// A bore that meets the cliff as a turbulent front (breakRock.js: v0 = u f(Fr)) throws a jet up the face. Its speed
// is kappa v0, kappa lognormal with median 3 and 95th percentile 6 (Peregrine 2003; the GWK flume's 6-13 c for the
// strongest: PLAN 1.5): one draw for the impact (the same along some metres of cliff) times one for the point.
// It leaves 20 +- 10 degrees off the vertical to seaward, +- 15 degrees along the cliff. While it is a sheet it is
// ballistic, with 0.6 of v^2 / 2g (thinning and drag: a launch speed of sqrt(0.6) v). At its breakup time (0.08 to
// 0.4 s, sooner for the fast ones, but never before half its rise time: a fast sheet carries its water most of the
// way up, which is how the rare big impact gets its tall column) a point becomes a drop of its population:
//   A drops 0.5-4 mm, B spume 50-500 um, C mist under 50 um,
// under gravity and quadratic drag with the terminal speed of Gunn & Kinzer (1949), in closed form:
//   rising: z = (vt^2 / g) ln(cos(a - g t / vt) / cos a), a = atan(w0 / vt), to the apex at t* = (vt / g) a,
//           z* = (vt^2 / 2g) ln(1 + w0^2 / vt^2);
//   then falling from rest: z = z* - (vt^2 / g) ln cosh(g (t - t*) / vt).
// Sideways it eases to the wind's velocity with the time constant vt / g.
import { GRAVITY } from "./gravity.js";

export const SPRAY = Object.freeze({
  KAPPA: 3, SIGMA: Math.log(2) / 1.6449,      // the jet's speed in v0: median, and ln's deviation (p95 = 6)
  SIGMA_IMPACT: 0.38, SIGMA_POINT: 0.18,      // split: the impact's draw (one a cell of cliff a wave), the point's (0.38^2 + 0.18^2 = SIGMA^2)
  CELL: [3, 8],                               // the length of cliff one draw holds for, m: drawn anew each wave
  TB_RISE: 0.5,                               // a sheet does not break up before this share of its rise time (its upward speed / g)
  LOSS: 0.6,                                  // of v^2 / 2g, the sheet
  TILT: 20, TILT_J: 10, FAN: 15,              // degrees: off the vertical to seaward, its spread, along the cliff
  TB0: 0.08, TB1: 0.4, TB_V0: 4, TB_V1: 20,   // breakup: TB1 s at TB_V0 m/s and under, TB0 at TB_V1 and over
  EMIT: 0.3,                                  // the jet lasts this long from the impact, s
  SHARE_A: 0.4, SHARE_B: 0.3,                 // of the points: drops, spume (the rest mist)
  D_A: [0.5, 4], D_B: [0.05, 0.5], D_C: [0.01, 0.05], // diameters, mm (drawn log-uniform)
  LIFE_A: 5, LIFE_B: [1, 4], LIFE_C: [3, 8],  // s
  WIND: 0.7,                                  // of the 10 m wind, at spray height
  GK: [[0.1, 0.27], [0.2, 0.72], [0.5, 2.06], [1, 4.03], [2, 6.49], [3, 8.06], [4, 8.83], [5, 9.09]], // Gunn & Kinzer: mm, m/s
});
// terminal speed of a drop D mm across: Gunn & Kinzer's table, straight between its rows; under 0.1 mm as D^2 (Stokes)
export function terminalSpeed(D) {
  const T = SPRAY.GK;
  if (D <= T[0][0]) return T[0][1] * (D / T[0][0]) ** 2;
  for (let i = 1; i < T.length; i += 1) if (D <= T[i][0]) return T[i - 1][1] + ((T[i][1] - T[i - 1][1]) * (D - T[i - 1][0])) / (T[i][0] - T[i - 1][0]);
  return T[T.length - 1][1];
}
export const lnCosh = (x) => { x = Math.abs(x); return x + Math.log(1 + Math.exp(-2 * x)) - Math.LN2; };
// v: the jet's speed; up: the sheet's upward launch speed (sqrt(LOSS) v cos tilt)
export const sheetUp = (v, tilt = SPRAY.TILT) => Math.sqrt(SPRAY.LOSS) * v * Math.cos((tilt * Math.PI) / 180);
export const breakupTime = (v, up = sheetUp(v)) => { const u = Math.min(1, Math.max(0, (v - SPRAY.TB_V0) / (SPRAY.TB_V1 - SPRAY.TB_V0))), s = u * u * (3 - 2 * u); return Math.max(SPRAY.TB1 + (SPRAY.TB0 - SPRAY.TB1) * s, (SPRAY.TB_RISE * up) / GRAVITY); };
// height gained t seconds after a drop of terminal speed vt was let go with upward speed w0
export function dropRise(w0, vt, t) {
  const tau = vt / GRAVITY;
  if (w0 <= 0) return -vt * tau * lnCosh(t / tau);
  const a = Math.atan(w0 / vt), ts = tau * a;
  if (t < ts) return vt * tau * Math.log(Math.cos(a - t / tau) / Math.cos(a));
  return 0.5 * vt * tau * Math.log(1 + (w0 * w0) / (vt * vt)) - vt * tau * lnCosh((t - ts) / tau);
}
// distance gone sideways after t, let go at u0 in air moving at W
export const dropDrift = (u0, W, vt, t) => { const tau = vt / GRAVITY; return W * t + (u0 - W) * tau * (1 - Math.exp(-t / tau)); };
// A point of the burst. o: { v: jet speed (kappa v0), tilt, fan (degrees), y0: its height at the wall, D: mm,
// tb: breakup time or null for breakupTime(v), wind: [along the seaward normal, along the cliff] m/s }.
// Returns [seaward, along the cliff, up] at age t.
export function sprayPoint(o, t) {
  const th = ((o.tilt ?? SPRAY.TILT) * Math.PI) / 180, ph = ((o.fan ?? 0) * Math.PI) / 180, ve = o.v * Math.sqrt(SPRAY.LOSS);
  const V = [ve * Math.sin(th) * Math.cos(ph), ve * Math.sin(th) * Math.sin(ph), ve * Math.cos(th)];
  const tb = o.tb ?? breakupTime(o.v, V[2]), ts = Math.min(t, tb);
  const p = [V[0] * ts, V[1] * ts, (o.y0 || 0) + V[2] * ts - 0.5 * GRAVITY * ts * ts];
  if (t > tb) {
    const s = t - tb, vt = terminalSpeed(o.D), W = o.wind || [0, 0];
    p[0] += dropDrift(V[0], W[0], vt, s); p[1] += dropDrift(V[1], W[1], vt, s); p[2] += dropRise(V[2] - GRAVITY * tb, vt, s);
  }
  return p;
}
// the sheet's top if it did not break up: above its start
export const sheetTop = (v, tilt = SPRAY.TILT) => (SPRAY.LOSS * (v * Math.cos((tilt * Math.PI) / 180)) ** 2) / (2 * GRAVITY);
