// (brief 22, #159) The near-shore height limits, behind two URL switches (read once at load):
//  - ?swellcap= the swell's largest significant height the user can ask for (?swellH=, the Swell box). Default 4 m;
//    2.5 is the old cap. The wind-derived swell (swellFromSea) keeps its own 2.5 m hold.
//  - ?swellbreak= the peak breaker index gamma. 0.78 (McCowan, the spilling / solitary limit) is the old sea exactly.
//    Higher (plunging on a steep face, Battjes / Weggel 0.9-1.2) lets a wave stand taller at its break before the
//    depth trims it: the drawn sea's clamp (swellLim, as a profile: gamma only in the break band, 0.78 again deeper in
//    the surf zone where the bores decay), the beach bake's breaking (its onset and cap), the tracker's break line
//    (BREAK_GAMMA) and the surf tests (SWELL_BREAK) all take it together.
const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const qnum = (k, d, lo, hi) => { const v = Q.get(k), x = Number(v); return v !== null && v !== "" && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d; };
export const SWELL_CAP = qnum("swellcap", 4, 2.5, 6);
export const SWELL_GAMMA = qnum("swellbreak", 1.0, 0.5, 1.4);
export const GAMMA0 = 0.78;
// the drawn sea's height share at still depth D for a significant height hs (the old min(1, 0.78 D / hs) at gamma 0.78)
export function swellLim(D, hs) {
  const x = (GAMMA0 * D) / Math.max(hs, 1e-4);
  if (SWELL_GAMMA === GAMMA0) return Math.min(1, x);
  const t = Math.min(1, Math.max(0, (x - 0.55) / 0.35)), g = GAMMA0 + (SWELL_GAMMA - GAMMA0) * t * t * (3 - 2 * t);
  return Math.min(1, (x * g) / GAMMA0);
}
// the same, GLSL
export const SWELL_LIM_GLSL = "\n#ifndef SWELL_LIM\n#define SWELL_LIM 1\n" + (SWELL_GAMMA === GAMMA0
  ? `float swellLim(float D, float hs) { return min(1.0, ${GAMMA0.toFixed(3)} * D / max(hs, 1e-4)); }\n`
  : `float swellLim(float D, float hs) { float x = ${GAMMA0.toFixed(3)} * D / max(hs, 1e-4); float g = ${GAMMA0.toFixed(3)} + ${(SWELL_GAMMA - GAMMA0).toFixed(4)} * smoothstep(0.55, 0.9, x); return min(1.0, x * g / ${GAMMA0.toFixed(3)}); }\n`) + "#endif\n";
