// Island shallow-water pass on the ocean's WebGL2 context.
// Deep cells are replaced by the live spectral surface. The blend band
// (still depth 2 m to 6 m) mixes the two, which is where the shallow-water
// speed and the dispersive speed nearly agree. Shallow cells integrate the
// shallow-water equations. The spectral elevation is not added on again.

import { GRAVITY } from "./gravity.js";
import { ISLAND, islandById, sampleIsland, bakeShadow, useIsland, islandR2, sandbarBed, ISLAND_GLSL, ISLAND_PAGE_TYPE, setIslandUniforms, SWE_EDGE_GLSL, sweEdgeW, BEACH_SHELF10 } from "./island.js";
import { WAVENUMBER_GLSL } from "./spectrum.js";
import { SWELL_LIM_GLSL } from "./swellLimits.js";
import { SHORE_ON, SHORE_SWE, SHORE_ROWS, SHORE_COMPS, SHORE_FADE_GLSL, SWELL_BREAK, SWASH_OLD, SWELLWRAP_OLD, RECEDE_OLD, shoreFadeGLSL } from "./shoreWaves.js";

const VERT = `#version 300 es
void main() {
  vec2 p = vec2((gl_VertexID << 1) & 2, gl_VertexID & 2);
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// The sea the solver is handed (its open edge, and the shelf it follows above 1 m of water) is the
// drawn sea: with the shore-wave layer on, that is the depth-faded FFT height plus the layer's
// waves, the same sum as shoreMod in fftView.js, read from the bake rows of this same atlas. So
// the crests that reach the reef flat are already turned. specFlux is not changed by this: it is
// given that height instead of the raw FFT one. Empty with ?shore=0 or ?shoreswe=0.
const SHORE_ETA_GLSL = SHORE_ON ? `
uniform float uShoreMix;
uniform vec4 uShoreAtlas; // first bake row, cells per tile, fade depth (m), FFT floor
uniform float uShoreSw;   // the swell's weight (0 off)
uniform highp float uSwMod; // the wind sea's lift per metre of swell (shoreWaves.js, swMod)
uniform vec4 sw0[${SHORE_COMPS}];
uniform vec4 sw1[${SHORE_COMPS}];
vec4 shoreTile(int b, vec2 p) {
  float nT = uShoreAtlas.y;
  vec2 g = clamp((p - uMapOrigin) / uMapSpan * nT - 0.5, vec2(0.0), vec2(nT - 1.0));
  ivec2 i0 = ivec2(floor(g));
  vec2 f = g - vec2(i0);
  int n = int(nT);
  ivec2 i1 = min(i0 + ivec2(1), ivec2(n - 1));
  ivec2 o = ivec2((b & 1) * n, int(uShoreAtlas.x) + (b >> 1) * n);
  vec4 a = texelFetch(st, o + i0, 0);
  vec4 bb = texelFetch(st, o + ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(st, o + ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(st, o + i1, 0);
  return mix(mix(a, bb, f.x), mix(c, d, f.x), f.y);
}
// (0.10 #97) what shoreEta leaves behind for the beach's swash (boreIn): the swell's own part of the height it returned as
// amplitude x (sin, cos) of its phase, the swell's variance and the whole layer's (m^2), as drawn (after the depth limit).
vec2 gShoreQ = vec2(0.0);
float gShoreVarQ = 0.0, gShoreVar = 0.0;
${SHORE_FADE_GLSL}${SWELL_LIM_GLSL}float shoreEta(vec2 p, float eta, float D) {
  gShoreQ = vec2(0.0); gShoreVarQ = 0.0; gShoreVar = 0.0;
  vec2 uv = (p - uMapOrigin) / uMapSpan;
  float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (e <= 0.0 || uShoreMix <= 0.0) return eta;
  float wE = uShoreMix * smoothstep(0.0, 0.08, e);
  float wF = mix(1.0, ${shoreFadeGLSL("D", "p")}, wE);
  float wW = uShoreSw * wE;
  bool wind = wF < 0.9999;
  if (!wind && wW <= 0.0) return eta;
  float wS = sqrt(max(0.0, 1.0 - wF * wF));
  float hS = 0.0, hQ = 0.0, hQc = 0.0, var = 0.0, varQ = 0.0;
  for (int b = 0; b < 4; b += 1) {
    if (b < 3 ? !wind : wW <= 0.0) continue;
    float wB = b < 3 ? wS : wW;
    for (int r = 0; r < 2; r += 1) {
      vec4 B = shoreTile(2 * b + r, p);
      if (B.y < 0.004) continue;
      for (int j = 0; j < 4; j += 1) {
        vec4 a = sw0[4 * b + j];
        vec2 d = r == 0 ? sw1[4 * b + j].xy : sw1[4 * b + j].zw;
        float amp = a.x * B.y * wB;
        float ph = a.y * dot(d, p) + a.w * B.x + a.z + float(r) * (1.9 + 2.4 * float(j));
        float hh = amp * sin(ph);
        if (b < 3) hS += hh; else { hQ += hh; hQc += amp * cos(ph); varQ += 0.5 * amp * amp; }
        var += 0.5 * amp * amp;
      }
    }
  }
  // the wind sea rides the swell (shoreMod, mQ)
  float mQ = 1.0 + clamp(uSwMod * hQ, -0.6, 0.6);
  float lim = swellLim(D, 4.0 * sqrt(var));
  gShoreQ = lim * vec2(hQ, hQc); gShoreVarQ = lim * lim * varQ; gShoreVar = lim * lim * var;
  return mQ * wF * eta + lim * (mQ * hS + hQ);
}
` : "";
const SHORE_SWE_GLSL = SHORE_SWE ? SHORE_ETA_GLSL : "";
// 0.10 #97 The beach's swash, driven by the surf that reaches it (the beach page only; ?swash=old: as before).
// The solver was handed, in over 1 m of still water, the baked swell as it stands: a smooth sine about 0.2 m high on
// still water. On a 1:8 face that only rocks the waterline (measured: 0.3 m up, 2.5 m along the sand, for a 2.5 m 8 s
// swell whose Stockdon run-up is 1.7 m, 14 m along the face). Two things a surf zone hands its beach were missing:
//  - the set-up. Breaking waves pile water against the shore: Stockdon's 0.35 beta sqrt(H0 L0) at the waterline
//    (0.7 m for that swell), eased in from nothing over 3 m to 1 m of depth on the face (not over the bar), less
//    where less of the sea arrives (the lee: the baked height against the depth-limited one), and breathing with
//    the swell's groups (the envelope's energy against its mean), which is the slow surf beat of a real swash;
//  - the bore. A broken swell in a metre of water is not a sine, it is a bore: a steep front and a long falling
//    back. The swell's own part of the handed height keeps its phase (so each bore is the wave the surf drew) and is
//    reshaped, from 2.4 m of depth in to the hand-over at 1 m, into that sawtooth. Its height is the shore break's:
//    SWASH_BORE of the water under it, set-up included (on a face as steep as 1:8 a swell breaks at 1.2 to 1.4 of
//    its depth, Weggel 1972), where the baked swell is itself at its depth limit, and falls with the baked swell
//    where it is not (a lull between sets, the island's lee).
// The solver does the rest: the bore collapses at the waterline, the sheet runs up the face and drains back. What it
// climbs to is close to the crest's own level at the hand-over (the wave is long against the 8 m of free water), which
// is what the height above is set against: measured, the same swell now runs 1.2 to 1.5 m up, 10 to 12 m along the
// face from the still waterline, wave by wave and set by set, and falls back to 2 to 5 m.
// uSwash: the set-up at the waterline (m), the bore's height as a share of the depth, the face's foot and the
// trough's middle (lump-normalised radii; 0: no bar). uSwashC: the island's centre.
export const SWASH10 = SHORE_SWE && ISLAND_PAGE_TYPE === "beach" && !SWASH_OLD;
// 0.11 #101 The backwash falls back to the still line (?recede=old: the 0.10 swash). Measured on 16 seas (swell 0.5 to
// 3 m at 8 s, wind 0 to 15 m/s), the 0.10 swash ran up to Stockdon's R2 but, for a 2 to 3 m swell, never fell back
// below 0.2 to 0.4 m above still water (1.4 to 3.2 m up the face), where Stockdon's run-down is 0.1 to 0.2 m below it;
// and a 5 s wind sea ran up as far as a long swell (+73 and +115% over Stockdon at 10 m/s). Three causes, three changes:
//  A. the level the solver was handed in a metre of water. The set-up (0.6 of Stockdon's, which is the mean at the
//     shoreline, not in a metre of water) stood under a sawtooth whose back fell in a straight line, so the hand-over
//     stayed 0.2 to 0.5 m above still water through the whole back-wash: the lower face never emptied, the back-wash
//     piled into a standing jump against it and that came back up the sand ahead of the next bore. Now the solver is
//     handed 0.3 of the set-up (its own bores pile up the rest on the face: the mean waterline comes out at Stockdon's
//     set-up) under a taller bore with a hollow back (it falls as (1 - u)^2.5, to half its height in a fifth of the
//     wave) that stands 0.65 above and 0.35 below that level. The crest, which sets the run-up, is where it was; the
//     trough is 0.3 to 0.5 m lower and lasts most of the wave. The bore's height is SWASH_BORE of the water under it
//     times the share of the depth's limit this shore's swell holds (to the power 1, it was 1.5: a swell the surf has
//     already broken down to 0.42 d arrives with half the limit and was getting 0.4 of the bore).
//  B. the wind sea's period. Stockdon's swash goes as sqrt(H0 L0), that is as T: a 5 s wind sea of the same height
//     runs 0.6 as far as an 8 s swell, and its short bores have spent themselves before the last metre of water. The
//     part of the handed sea that is not the swell is scaled, from 2.4 m in to the hand-over, by (Tp / 8 s)^3 of the
//     wind sea's peak period (0.24 at 5 s, 0.82 at 7.5 s, 1 from 8 s) and its crests held to 0.45 d times that.
//     (The swell itself cannot be shorter than 8 s; at 12 and 16 s the solver's run-up follows Stockdon's as it is.)
//  C. the thin film. Manning's n^2 on the sheet under 12 cm is halved (n = 0.014, smooth wet sand), and the sand takes
//     the last 5 cm of a back-wash (it was 3) at 10 cm/s (it was 5), so the sheet leaves the upper face as it thins
//     instead of standing on it for a second or two.
export const RECEDE11 = SWASH10 && !RECEDE_OLD;
export const SWASH_BORE = RECEDE11 ? 1.4 : 1.25;
// (0.10, after the deeper beach shelf) the deep approach no longer spends the swell before the shore, so the swash got
// a fuller set-up: the solver's R2 rose to 2.24 m against Stockdon's 1.71 (it was 1.58 over the old shelf, which
// sheltered the beach). Stockdon is fitted to open beaches like the new one: the set-up is taken at 0.6 of his, which
// puts the solver's R2 at 1.74 m (size 1000, 2.5 m 8 s). ?beachshelf=old: the full set-up, with the old shelf.
export const SWASH_SETUP_K = BEACH_SHELF10 ? (RECEDE11 ? 0.3 : 0.6) : 1.0;
const SWASH_GLSL = SWASH10 ? `uniform vec4 uSwash;
uniform vec2 uSwashC;${RECEDE11 ? "\nuniform float uSwashT; // (#101) the wind sea's peak period (s)" : ""}
float boreIn(vec2 p, float D, inout float eta) {
  vec2 rel = p - uSwashC;
  float th = length(rel) < 1e-3 ? 0.0 : atan(rel.y, rel.x); // (#140: atan(0, 0) at the centre is NaN)
  float kL = max(1.0 + 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4), 0.75);
  float gS = uSwash.w > 0.0 ? 1.0 - smoothstep(uSwash.z, uSwash.w, length(rel) / kL) : 1.0;
  if (gS <= 0.0) return 0.0;
  float A = length(gShoreQ);
  // (0.10 #98: against the most the depth holds, 0.78 d, as the bore below; ?swellwrap=old: against the reformed 0.42 d,
  // which gave the lee's unbroken swell over half the exposed side's set-up)
  float sat = clamp(4.0 * sqrt(gShoreVar) / (${SWELLWRAP_OLD ? "0.42" : "0.78"} * max(D, 0.3)), 0.0, 1.0);
  float grp = gShoreVarQ > 1e-8 ? mix(1.0, min(A * A / (2.0 * gShoreVarQ), 2.5), 0.4 * gShoreVarQ / max(gShoreVar, 1e-8)) : 1.0;
  float setup = uSwash.x * sat * grp * gS * (1.0 - smoothstep(1.0, 3.0, D));
  float bK = gS * (1.0 - smoothstep(1.0, 2.4, D));
${RECEDE11 ? `  if (bK > 0.0) {
    // (#101 B) what is not the swell is the wind sea: scaled by its period, its crests held to its share of 0.45 d
    float fW = pow(clamp(uSwashT / 8.0, 0.3, 1.0), 3.0);
    float wnd = min((eta - gShoreQ.x) * mix(1.0, fW, bK), 0.45 * max(D, 0.3) * mix(1.0 / 0.45, fW, bK));
    eta = gShoreQ.x + wnd;
  }
` : ""}  if (A > 1e-4 && bK > 0.0) {
    float u = fract((1.5707963 - atan(gShoreQ.x, gShoreQ.y)) / 6.2831853); // 0 at the crest, growing down its back
${RECEDE11 ? `    // (#101 A) the front takes a tenth of the wave; the back is hollow, 0.65 above and 0.35 below the set-up
    float saw = (u < 0.9 ? pow(1.0 - u / 0.9, 2.5) : (u - 0.9) / 0.1) - 0.35;` : `    float saw = (u < 0.9 ? 1.0 - u / 0.9 : (u - 0.9) / 0.1) - 0.5; // the front takes a tenth of the wave`}
${SWELLWRAP_OLD ? `    float Hb = max(2.0 * A, uSwash.y * (D + setup) * clamp(2.0 * A / (0.25 * max(D, 0.3)), 0.0, 1.0));` : `    // (0.10 #98) how much of the shore break this shore gets: the baked swell's own Hs here against the most the depth
    // holds (0.78 d), not the height of the wave passing now against a quarter of the depth, which was full at a
    // third of the exposed side's swell (so the lee, with a fifth of it, ran up nearly as far) and fell and rose
    // along the shore with the two arrivals' standing pattern.
    float Hq = 4.0 * sqrt(gShoreVarQ);
    // (to the power 1.5: a shore with a third of the depth's limit gets a bore about as high as its own swell, not twice it)
    float Hb = max(2.0 * A, uSwash.y * (D + setup) * pow(clamp(Hq / (0.78 * max(D, 0.3)), 0.0, 1.0), ${RECEDE11 ? "1.0" : "1.5"}));`}
    // Where the swell's two arrivals cancel (a null of the envelope: the phase turns a full circle round it) there is no
    // wave to make a bore of, and a sawtooth of that phase drew its fronts as closed loops round the null. The sine is
    // kept there: the bore comes in as the envelope passes a tenth to under a half of its rms.
    eta += bK * ${SWELLWRAP_OLD ? "1.0" : "smoothstep(0.1, 0.45, A / sqrt(max(2.0 * gShoreVarQ, 1e-8)))"} * (Hb * saw - gShoreQ.x);
  }
  return setup;
}
` : "";
// The rocky island (built into the rocky page's solver only; the reef and the beach are as they were).
// There the forced band (D > 1 m) runs right up to the cliff foot: a bench 1.2 m deep, 8 m wide, at the
// top of a 40 degree drop, so the open sea's full swell reaches it. In a gale (wind 20, an old sea) the
// sea's linear flux eta omega / k in a trough as deep as the water, against a depth held at 0.1 D, asked
// for 50-170 m/s; past the CFL bound the cells blew up, a column stood at the drawn bound (sweTop) and the
// NaNs spread across the solver's square, which drew the sea down onto the bed there (the brown slab).
// So on the rocky page (1) the forced crest and trough are both held to 0.45 D and the forced flux is the
// linear one of that held height (0.13.1 #141: only past the bench, over 3 to 5 m of water and deeper; see the
// step's forcing and ROCKY_WALL_GLSL), and (2) every cell the pass writes is kept to the drawn bound (the
// vertex shader's sweTop) and to a speed under 1.5 cMax less its wave speed, which keeps |u| + c inside
// the CFL bound the step was sized for (main.js, CFL 0.25 of cMax). Neither binds on healthy water.
const ROCKY_SWE = ISLAND_PAGE_TYPE === "rocky";
// 0.13.1 #141: the bench runs free and the cliff reflects. The forcing above reached onto the bench (D > 1 m, tau
// 0.22 s) and its 0.45 D cap held the 1.2-1.5 m bench to about +-0.55 m while the swell outside stood +-1.5-2.4 m: at a
// crest the drawn water sloped down to the cliff, and the bench pumped in phase all round the island. Now the sea is
// handed in on the drop only (the relaxation eased in over 3 to 5 m of water, the normal tau), the waves cross the bench
// in the solver alone, and a face whose neighbour is the cliff (a dry cell, its bed more than a cell width above this
// cell's and 0.3 m over its water) is a wall: the neighbour is this cell mirrored (the normal velocity reversed), so
// the face passes no water and the crest reflects (a standing wave, up to twice the height at the face) instead of
// draining into or piling against a dry cell. Once the water stands within 0.3 m of the cliff cell's bed it runs up
// as before. ?rockswe=old: the 0.13.0 bench (forced from 1 m, no wall).
const ROCKY_SWE_OLD = ROCKY_SWE && typeof location !== "undefined" && new URLSearchParams(location.search).get("rockswe") === "old";
const ROCKY_WALL = ROCKY_SWE && !ROCKY_SWE_OLD;
const ROCKY_WALL_GLSL = ROCKY_WALL ? `bool rockWall(Cell C, Cell N) {
  return N.h < 0.02 && N.b - C.b > uDx && N.b > C.b + C.h + 0.3;
}
Cell mirX(Cell c) { c.u = -c.u; return c; }
Cell mirY(Cell c) { c.v = -c.v; return c; }
` : "";
const ROCKY_GUARD_GLSL = ROCKY_SWE ? `vec4 sweGuard(vec4 s, float b) {
  float top = max(0.45 * uDHi, uR2) + uHs + 1.0;
  s.r = clamp(s.r, 0.0, max(0.0, top - b));
  float lim = max(0.0, 1.5 * (sqrt(uG * uDHi * 1.45) + 3.0) - sqrt(uG * s.r));
  float q = length(s.gb);
  if (q > lim * max(s.r, 0.02)) s.gb *= lim * max(s.r, 0.02) / q;
  return s;
}
` : "";

// The drawn surface at a point: what the sea's vertex shader (fftView.js: shoreMod, then
// ISLAND_VERT_MAIN) puts there, for the things that float on it. The FFT height read as the
// boat probe reads it, faded and with the shore waves added (shoreEta above), then the island
// vertex code's own steps, in its order: eased to nothing at the waterline, the solver's surface
// (bed + its depth, bounded as the drawn one is) across the reef, the film on the beach face.
// The horizontal shift of the chop is left out, as the boat probe leaves it out. Up to
// PROBE_PTS points in a row of texels: (drawn height, faded FFT + shore waves, raw FFT height,
// the solver's depth there or -1 off its grid). Keep in step with ISLAND_VERT_MAIN.
export const PROBE_PTS = 20;
// The shared part of the probe and the section (SECTION_FRAG): the uniforms, the solver and FFT
// reads, and drawnAt(p), the drawn height at p. It leaves behind, in g*, what the section's break
// flags need: the still depth, the bed, and the solver's weight in the drawn sea.
const PROBE_COMMON = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D st;
uniform sampler2D ocean;
uniform float uL;
uniform int uPhysN;
uniform float uDepth;
uniform vec2 uMapOrigin;
uniform float uMapSpan;
uniform float uHm, uAtlasH, uAtlasW;
uniform float uSweN;
uniform vec2 uSweOrigin;
uniform float uSweSpan;
uniform float uR2, uDLo, uDHi, uHs;
${ISLAND_GLSL}${SWE_EDGE_GLSL}
${SHORE_ETA_GLSL}
out vec4 o;
vec3 sweCell(ivec2 c) {
  if (c.x < 0 || c.y < 0 || float(c.x) > uSweN - 1.0 || float(c.y) > uSweN - 1.0) return vec3(0.0);
  vec2 uv = vec2((float(c.x) + 1.0) / max(uAtlasW, 1.0), (uHm + float(c.y) + 1.0) / max(uAtlasH, 1.0));
  vec4 s = textureLod(st, uv, 0.0);
  float h = s.r > 0.0 ? (s.r < 1.0e3 ? s.r : 1.0e3) : 0.0;
  return vec3(h, 0.0, 1.0);
}
vec3 sweBlur(vec2 world) {
  vec2 g = (world - uSweOrigin) / max(uSweSpan, 1.0) * uSweN - 0.5;
  vec2 f = fract(g);
  f = f * f * (3.0 - 2.0 * f);
  ivec2 i0 = ivec2(floor(g));
  return mix(mix(sweCell(i0), sweCell(i0 + ivec2(1, 0)), f.x), mix(sweCell(i0 + ivec2(0, 1)), sweCell(i0 + ivec2(1, 1)), f.x), f.y);
}
float fftAt(ivec2 c) { return texelFetch(ocean, (c % uPhysN + uPhysN) % uPhysN, 0).x; }
float gD = 0.0, gBed = 0.0, gSol = 0.0, gSweTop = 0.0;
vec4 drawnAt(vec2 p) {
  float sp = uL / float(uPhysN);
  vec2 u = (p + 0.5 * uL) / sp;
  vec2 i0 = floor(u);
  vec2 f = u - i0;
  ivec2 c = ivec2(i0);
  float hF = mix(mix(fftAt(c), fftAt(c + ivec2(1, 0)), f.x), mix(fftAt(c + ivec2(0, 1)), fftAt(c + ivec2(1, 1)), f.x), f.y);
  float yBed = islandBedD(p, uDepth);
  float D = max(0.0, -yBed);
  float eta = ${SHORE_ON ? "shoreEta(p, hF, D)" : "hF"};
  float join = smoothstep(0.02, 0.7, D);
  float yWave = eta * join;
  float cap = max(uR2, 0.15);
  vec3 sws = vec3(0.0);
  if (D < uDHi + 0.5 || (yBed > -0.7 && yBed < cap + 0.08)) sws = sweBlur(p);
  float sweTop = max(0.45 * uDHi, uR2) + uHs + 1.0;
  float sweOk = sws.z > 0.5 ? 1.0 : 0.0;
  float sweH = sweOk > 0.5 ? min(max(sws.x, 0.0), max(0.0, sweTop - yBed)) : 0.0;
  float film = 0.0;
  if (yBed > -0.7 && yBed < cap + 0.08) { film = sweOk * sweH; if (yBed > cap) film = 0.0; }
  float ySea = max(yWave, yBed + 0.02);
  float ySheet = yBed + min(film, max(0.0, cap - yBed));
  float tS = clamp((D - uDLo) / max(uDHi - uDLo, 0.01), 0.0, 1.0);
  float wDs = 1.0 - tS * tS * (3.0 - 2.0 * tS);
  float sweWgt = sweOk * sweEdgeW(p - (uSweOrigin + 0.5 * uSweSpan), 0.5 * uSweSpan, wDs) * wDs;
  float yReef = mix(ySea, yBed + sweH, sweWgt);
  float y = mix(ySheet, yReef, smoothstep(-0.06, 0.4, D));
  gD = D; gBed = yBed; gSol = sweWgt * smoothstep(-0.06, 0.4, D); gSweTop = sweTop;
  return vec4(y, eta, hF, sweOk > 0.5 ? sweH : -1.0);
}
`;
const PROBE_FRAG = PROBE_COMMON + `
uniform vec2 uPts[${PROBE_PTS}];
void main() { o = drawnAt(uPts[int(gl_FragCoord.x)]); }`;

// The wave cross-section (key 3): the drawn height (drawnAt) at 256 points along uSec (x0, z0,
// x1, z1), four to a texel in 64 texels, + 1000 where the sea is breaking there. That is the same
// packing as the FFT-only section in gpuSurface.js (texels 20..83), which main.js replaces with
// this one while the island is on. A point breaks
//  - where the FFT carries the drawn sea (its weight over a half): the FFT's own break flag (tG .w),
//    read as gpuSurface.js reads it;
//  - on the baked shore waves, where the surf (view.js, the island's surf) has a train past its
//    depth limit: (2 x envelope + what it rides on) over SWELL_BREAK (0.78) of the depth, or steeper
//    than k a = 0.3, by its surfLine test, at the crest of that train's wave (its height now at least
//    0.7 of its envelope). The drawn surf whitens only some stretches of such a crest, at random
//    from wave to wave; the strip marks the crest wherever it is past the limit;
//  - in the solver's water (under 1.7 m), on the face of a bore: its surface falling toward the shore
//    more steeply than the surf's threshold (view.js, fS: 0.12 x the depth, more on the sand).
const SECTION_TEXELS = 64;
const SECTION_FRAG = PROBE_COMMON + `
uniform vec4 uSec;
uniform sampler2D brk; // gpuSurface.js tG: the FFT's break flag in .w
${SHORE_ON ? `float shoreW(vec2 p, float D, out float wE) {
  vec2 uv = (p - uMapOrigin) / uMapSpan;
  float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  wE = (e <= 0.0 || uShoreMix <= 0.0) ? 0.0 : uShoreMix * smoothstep(0.0, 0.08, e);
  return mix(1.0, ${shoreFadeGLSL("D", "p")}, wE);
}
// the shore layer's three trains here, as shoreMod (fftView.js) works them out for the surf:
// per train the sum of amplitude x (sin, cos) of its phase, and its mean wavenumber
void shoreTrains(vec2 p, float D, out vec3 bQ, out vec3 bW, out vec3 bC) {
  bQ = vec3(0.0); bW = vec3(0.0); bC = vec3(0.0);
  float aQ = 0.0, aW = 0.0, aC = 0.0, wE;
  float wF = shoreW(p, D, wE);
  float wW = uShoreSw * wE;
  bool wind = wF < 0.9999;
  if (!wind && wW <= 0.0) return;
  float wS = sqrt(max(0.0, 1.0 - wF * wF));
  for (int b = 0; b < 4; b += 1) {
    if (b < 3 ? !wind : wW <= 0.0) continue;
    float wB = b < 3 ? wS : wW;
    for (int r = 0; r < 2; r += 1) {
      vec4 B = shoreTile(2 * b + r, p);
      if (B.y < 0.004) continue;
      for (int j = 0; j < 4; j += 1) {
        vec4 a = sw0[4 * b + j];
        vec2 d = r == 0 ? sw1[4 * b + j].xy : sw1[4 * b + j].zw;
        float amp = a.x * B.y * wB;
        float ph = a.y * dot(d, p) + a.w * B.x + a.z + float(r) * (1.9 + 2.4 * float(j));
        float kl = max(length(a.y * d + a.w * B.zw), 1e-5);
        vec3 t = amp * vec3(sin(ph), cos(ph), kl);
        if (b == 3) { bQ += t; aQ += amp; } else if (b == 0) { bC += t; aC += amp; } else { bW += t; aW += amp; }
      }
    }
  }
  bQ.z /= max(aQ, 1e-5); bW.z /= max(aW, 1e-5); bC.z /= max(aC, 1e-5);
}
// one train's own wave past its depth limit (surfLine's test, fh 1), at its crest
bool trainBreaks(vec3 B, float eh, float lh, float d) {
  if (eh < 0.09) return false; // the surf's smoothstep(0.04, 0.14, eh), at its middle
  float over = max((2.0 * eh + lh) / (${SWELL_BREAK.toFixed(3)} * d), eh * B.z / 0.3);
  return over >= 1.1 && B.x >= 0.7 * eh;
}
` : ""}float sweSurf(vec2 p) {
  vec3 s = sweBlur(p);
  float b = islandBedD(p, uDepth);
  return b + (s.z > 0.5 ? min(max(s.x, 0.0), max(0.0, gSweTop - b)) : 0.0);
}
float breakAt(vec2 p, float D, float yBed, float sol) {
  float sp = uL / float(uPhysN);
  ivec2 q = ivec2(floor((p + 0.5 * uL) / sp + 0.5));
  bool fft = texelFetch(brk, (q % uPhysN + uPhysN) % uPhysN, 0).w > 0.0;
  float wF = 1.0;
${SHORE_ON ? `  float wE; wF = shoreW(p, D, wE);
  float wBk = 1.0 - (1.0 - uIsC.x) * sol * (1.0 - smoothstep(0.75, 1.05, D));
  if (D > 0.32 && wBk > 0.5) {
    vec3 bQ, bW, bC;
    shoreTrains(p, D, bQ, bW, bC);
    bW.xy *= 1.3; bC.xy *= 1.3; // the wind sea goes at 0.6 of the depth (view.js)
    float lQ = 0.39 * D;
    float lS = clamp(0.5 * (bW.x / 1.3 + bC.x / 1.3), -0.5 * lQ, lQ), lW = clamp(bQ.x + 0.5 * bC.x / 1.3, -0.5 * lQ, lQ), lC = clamp(bQ.x + bW.x / 1.3, -0.5 * lQ, lQ);
    if (trainBreaks(bQ, length(bQ.xy), lS, D) || trainBreaks(bW, length(bW.xy), lW, D) || trainBreaks(bC, length(bC.xy), lC, D)) return 1.0;
  }
` : ""}  float wSol = sol * (1.0 - smoothstep(1.2, 1.7, D));
  if (wSol > 0.5) {
    float eS = 1.5;
    vec2 bg = vec2(islandBedD(p + vec2(eS, 0.0), uDepth) - islandBedD(p - vec2(eS, 0.0), uDepth), islandBedD(p + vec2(0.0, eS), uDepth) - islandBedD(p - vec2(0.0, eS), uDepth));
    vec2 dS = bg / max(length(bg), 1e-4); // up the bed: toward the shore
    float fN = (sweSurf(p - eS * dS) - sweSurf(p + eS * dS)) / (2.0 * eS);
    float sand = 1.0 - smoothstep(0.1, 0.6, D);
    if (fN > 1.25 * max(D, 0.25) * 0.12 * (1.0 + 4.0 * sand)) return 1.0;
  }
  return fft && wF * (1.0 - wSol) > 0.5 ? 1.0 : 0.0;
}
void main() {
  int k = int(gl_FragCoord.x);
  vec4 r = vec4(0.0);
  for (int j = 0; j < 4; j += 1) {
    vec2 p = mix(uSec.xy, uSec.zw, float(k * 4 + j) / 255.0);
    float y = drawnAt(p).x;
    r[j] = y + 1000.0 * breakAt(p, gD, gBed, gSol);
  }
  o = r;
}`;
const FRAG = `#version 300 es
precision highp float;
precision highp int;
${WAVENUMBER_GLSL}
uniform sampler2D st;
uniform sampler2D st0; // SSP-RK2: U^n, read by the second stage (st is then U^1)
uniform sampler2D ocean;
uniform int uStage;
uniform float uDt, uDx, uDy, uG, uEps;
uniform vec2 uOrigin;
uniform vec2 uWind;
uniform float uL;
uniform float uDepth;
uniform vec2 uMapOrigin;
uniform float uMapSpan;
uniform float uHm;
uniform float uAtlasH;
uniform float uAtlasW;
uniform float uSweY;
uniform float uR2;
uniform float uDLo, uDHi;
${ROCKY_SWE ? "uniform float uHs;\n" : ""}uniform float uOmega;
uniform int uN;
uniform float uK;
out vec4 o;

float bedAt(vec2 p) {
  vec2 uv = (p - uMapOrigin) / uMapSpan;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return -uDepth;
  float x = (clamp(uv.x, 0.0, 1.0) * (uHm - 1.0) + 0.5) / uAtlasW;
  float y = (clamp(uv.y, 0.0, 1.0) * (uHm - 1.0) + 0.5) / uAtlasH;
  float h = texture(st, vec2(x, y)).r;
  return h < -190.0 ? -uDepth : h;
}

float sweW(float D) {
  float t = clamp((D - uDLo) / (uDHi - uDLo), 0.0, 1.0);
  float s = t * t * (3.0 - 2.0 * t);
  return 1.0 - s;
}

struct Cell { float h; float b; float u; float v; };

Cell loadAt(int i, int j) {
  Cell c;
  i = clamp(i, 0, uN - 1);
  j = clamp(j, 0, uN - 1);
  vec4 s = texelFetch(st, ivec2(i, j + int(uSweY)), 0);
  vec2 world = uOrigin + (vec2(i, j) + 0.5) * vec2(uDx, uDy);
  c.b = bedAt(world);
  c.h = max(s.r, 0.0);
  // Desingularize. A raw hu/h on a wet-dry cell is huge and blows the front apart.
  float denom = c.h * c.h + max(c.h, 0.04) * max(c.h, 0.04);
  c.u = 2.0 * c.h * s.g / denom;
  c.v = 2.0 * c.h * s.b / denom;
  return c;
}

float minmod(float a, float b) {
  if (a * b <= 0.0) return 0.0;
  return abs(a) < abs(b) ? a : b;
}

// Second order in a wet cell, first order on a wet-dry face so the front stays stable.
float recEdge(float vm, float v, float vp, float h, float side) {
  if (h < 0.05) return v;
  return v + side * 0.5 * minmod(v - vm, vp - v);
}

// Kurganov–Petrova central-upwind flux on the hydrostatically reconstructed states.
// At rest (u = 0 and equal reconstructed depths) the mass flux is 0 and the
// pressure flux is 1/2 g h*^2, which the bed source cancels.
void kp(float hL, float uL, float vL, float hR, float uR, float vR,
        out float fh, out float fn, out float ft) {
  float cL = sqrt(uG * hL);
  float cR = sqrt(uG * hR);
  float ap = max(max(uL + cL, uR + cR), 0.0);
  float am = min(min(uL - cL, uR - cR), 0.0);
  float span = ap - am;
  float qL = hL * uL;
  float qR = hR * uR;
  if (span < 1e-5) {
    fh = 0.0;
    fn = 0.5 * uG * hL * hL;
    ft = 0.0;
    return;
  }
  float pL = qL * uL + 0.5 * uG * hL * hL;
  float pR = qR * uR + 0.5 * uG * hR * hR;
  fh = (ap * qL - am * qR + ap * am * (hR - hL)) / span;
  fn = (ap * pL - am * pR + ap * am * (qR - qL)) / span;
  ft = (ap * qL * vL - am * qR * vR + ap * am * (hR * vR - hL * vL)) / span;
}

void face(Cell L, Cell R, float etaL, float etaR, float uL, float vL, float uR, float vR,
          out float fh, out float fn, out float ft, out float hKeep, bool keepLeft) {
  float bs = max(L.b, R.b);
  float hl = max(0.0, etaL - bs);
  float hr = max(0.0, etaR - bs);
  float unL = hl > 0.01 ? uL : 0.0;
  float unR = hr > 0.01 ? uR : 0.0;
  float utL = hl > 0.01 ? vL : 0.0;
  float utR = hr > 0.01 ? vR : 0.0;
  kp(hl, unL, utL, hr, unR, utR, fh, fn, ft);
  hKeep = keepLeft ? hl : hr;
}

// The live FFT elevation already carries the groups. The period sets the
// orbital flux, so one crest is one uprush and the trough is the backwash.
// Onshore is toward the island. The lee face only gets a fraction of it.
// Linear theory: the depth-integrated flux is hu = eta omega / k, k from the
// finite-depth dispersion (the same Newton solve as spectrum.js).
vec2 specFlux(vec2 world, float etaS, float D) {
  vec2 inland = length(world) > 2.0 ? -normalize(world) : uWind;
  float windward = dot(length(world) > 2.0 ? normalize(world) : uWind, -uWind);
  float faceW = mix(0.18, 1.0, smoothstep(-0.25, 0.55, windward));
  float k = max(waveNumber(uOmega, max(D, 0.0), uG), 1e-4);
  return inland * (etaS * uOmega / k) * faceW;
}

${SHORE_SWE_GLSL}${SWASH_GLSL}${ROCKY_GUARD_GLSL}${ROCKY_WALL_GLSL}
Cell specAt(vec2 world) {
  Cell c;
  c.b = bedAt(world);
  vec2 uv = fract(world / uL + 0.5);
  vec4 oc = texture(ocean, uv);
  float etaS = oc.r;
${SHORE_SWE ? "  etaS = shoreEta(world, etaS, max(0.0, -c.b));\n" : ""}  float hS = max(0.0, etaS - c.b);
  vec2 q = specFlux(world, etaS, max(0.0, -c.b));
  // Same desingularized velocity as loadAt.
  float denom = hS * hS + max(hS, 0.04) * max(hS, 0.04);
  c.h = hS;
  c.u = 2.0 * hS * q.x / denom;
  c.v = 2.0 * hS * q.y / denom;
  return c;
}

void main() {
  ivec2 p = ivec2(gl_FragCoord.x, gl_FragCoord.y - uSweY);
  vec2 world = uOrigin + vec2(p) * vec2(uDx, uDy);
  float b = bedAt(world);
  float D = max(0.0, -b);
  float w = sweW(D);
  vec2 uv = fract(world / uL + 0.5);
  vec4 oc = texture(ocean, uv);
  float etaS = oc.r;
  float setup = 0.0;
${SHORE_SWE ? `  if (D > 1.0 || w < 0.02) { etaS = shoreEta(world, etaS, D);${SWASH10 ? " setup = boreIn(world, D, etaS);" : ""} }\n` : ""}  float hS = max(0.0, etaS + setup - b);
  vec2 flux = specFlux(world, etaS, D + setup);
  vec4 spec = vec4(hS, flux.x, flux.y, 0.0);
  if (w < 0.02) { o = ${ROCKY_SWE ? "sweGuard(spec, b)" : "spec"}; return; }
  Cell C = loadAt(p.x, p.y);
  Cell L = loadAt(p.x - 1, p.y);
  Cell R = loadAt(p.x + 1, p.y);
  Cell LL = loadAt(p.x - 2, p.y);
  Cell RR = loadAt(p.x + 2, p.y);
  Cell B = loadAt(p.x, p.y - 1);
  Cell T = loadAt(p.x, p.y + 1);
  Cell BB = loadAt(p.x, p.y - 2);
  Cell TT = loadAt(p.x, p.y + 2);
  // Open edge. A mirrored velocity sent the wave back onto the shelf.
  // The outside cell is the spectral sea, so what leaves does not return.
  if (p.x == 0) { LL = L; L = specAt(world - vec2(uDx, 0.0)); }
  if (p.x == uN - 1) { RR = R; R = specAt(world + vec2(uDx, 0.0)); }
  if (p.y == 0) { BB = B; B = specAt(world - vec2(0.0, uDy)); }
  if (p.y == uN - 1) { TT = T; T = specAt(world + vec2(0.0, uDy)); }
${ROCKY_WALL ? `  // (#141) the cliff is a wall: a ghost of this cell, mirrored, in place of each cliff neighbour
  {
    bool wR = rockWall(C, R), wL = rockWall(C, L), wT = rockWall(C, T), wB = rockWall(C, B);
    Cell nR = R, nL = L, nT = T, nB = B;
    if (wR) { R = mirX(C); RR = mirX(nL); if (wL) RR = C; }
    if (wL) { L = mirX(C); LL = mirX(nR); if (wR) LL = C; }
    if (wT) { T = mirY(C); TT = mirY(nB); if (wB) TT = C; }
    if (wB) { B = mirY(C); BB = mirY(nT); if (wT) BB = C; }
  }
` : ""}  float eLL = LL.h + LL.b, eL = L.h + L.b, eC = C.h + C.b, eR = R.h + R.b, eRR = RR.h + RR.b;
  float eBB = BB.h + BB.b, eB = B.h + B.b, eT = T.h + T.b, eTT = TT.h + TT.b;
  float fhR, fnR, ftR, hRkeep, fhL, fnL, ftL, hLkeep;
  float ghT, gnT, gtT, hTkeep, ghB, gnB, gtB, hBkeep;
  face(C, R,
    recEdge(eL, eC, eR, C.h, 1.0), recEdge(eC, eR, eRR, R.h, -1.0),
    recEdge(L.u, C.u, R.u, C.h, 1.0), recEdge(L.v, C.v, R.v, C.h, 1.0),
    recEdge(C.u, R.u, RR.u, R.h, -1.0), recEdge(C.v, R.v, RR.v, R.h, -1.0),
    fhR, fnR, ftR, hRkeep, true);
  face(L, C,
    recEdge(eLL, eL, eC, L.h, 1.0), recEdge(eL, eC, eR, C.h, -1.0),
    recEdge(LL.u, L.u, C.u, L.h, 1.0), recEdge(LL.v, L.v, C.v, L.h, 1.0),
    recEdge(L.u, C.u, R.u, C.h, -1.0), recEdge(L.v, C.v, R.v, C.h, -1.0),
    fhL, fnL, ftL, hLkeep, false);
  face(C, T,
    recEdge(eB, eC, eT, C.h, 1.0), recEdge(eC, eT, eTT, T.h, -1.0),
    recEdge(B.v, C.v, T.v, C.h, 1.0), recEdge(B.u, C.u, T.u, C.h, 1.0),
    recEdge(C.v, T.v, TT.v, T.h, -1.0), recEdge(C.u, T.u, TT.u, T.h, -1.0),
    ghT, gnT, gtT, hTkeep, true);
  face(B, C,
    recEdge(eBB, eB, eC, B.h, 1.0), recEdge(eB, eC, eT, C.h, -1.0),
    recEdge(BB.v, B.v, C.v, B.h, 1.0), recEdge(BB.u, B.u, C.u, B.h, 1.0),
    recEdge(B.v, C.v, T.v, C.h, -1.0), recEdge(B.u, C.u, T.u, C.h, -1.0),
    ghB, gnB, gtB, hBkeep, false);
  // Audusse et al. (2004) bed source. h* (hRkeep, ...) is the cell's side of each face's
  // hydrostatic reconstruction; hCR/hCL are the cell's own edge depths on its own bed,
  // bCR/bCL the reconstructed bed there. Each face flux is corrected by
  // 1/2 g (h_edge^2 - h*^2), plus the centred term -g h (b_R - b_L) / dx. At rest this
  // equals the pressure flux divergence; on a flat bed it is 0, so moving water feels -g h h_x.
  float eCR = recEdge(eL, eC, eR, C.h, 1.0), eCL = recEdge(eL, eC, eR, C.h, -1.0);
  float eCT = recEdge(eB, eC, eT, C.h, 1.0), eCB = recEdge(eB, eC, eT, C.h, -1.0);
  float hCR = max(0.0, eCR - C.b), hCL = max(0.0, eCL - C.b);
  float hCT = max(0.0, eCT - C.b), hCB = max(0.0, eCB - C.b);
  float sx = -0.5 * uG * ((hCR * hCR - hRkeep * hRkeep) - (hCL * hCL - hLkeep * hLkeep)) / uDx
    - uG * 0.5 * (hCL + hCR) * ((eCR - hCR) - (eCL - hCL)) / uDx;
  float sy = -0.5 * uG * ((hCT * hCT - hTkeep * hTkeep) - (hCB * hCB - hBkeep * hBkeep)) / uDy
    - uG * 0.5 * (hCB + hCT) * ((eCT - hCT) - (eCB - hCB)) / uDy;
  vec4 cur = texelFetch(st, ivec2(p.x, p.y + int(uSweY)), 0);
  float hn = cur.r - uDt * ((fhR - fhL) / uDx + (ghT - ghB) / uDy);
  float hun = cur.g - uDt * ((fnR - fnL) / uDx + (gtT - gtB) / uDy - sx);
  float hvn = cur.b - uDt * ((ftR - ftL) / uDx + (gnT - gnB) / uDy - sy);
  hn = max(hn, 0.0);
  if (hn < uEps) { hun = 0.0; hvn = 0.0; }
  // Manning friction on the thin film, so the edge stops and drains
  // instead of sloshing. Deeper water keeps the flux as integrated.
  // Only the very thin sheet. A 0.3 m bore must not be rubbed out on the face.
  if (hn > uEps && hn < 0.12) {
    float spd = length(vec2(hun, hvn)) / max(hn, 0.02);
    float drag = uG * ${RECEDE11 ? "0.0002" : "0.0004"} * spd / pow(max(hn, 0.03), 1.333);
    float damp = 1.0 / (1.0 + uDt * drag);
    hun *= damp;
    hvn *= damp;
  }
  // SSP-RK2 (Heun): stage 0 writes U^1 = U^n + dt L(U^n); stage 1 takes
  // U^{n+1} = 1/2 U^n + 1/2 (U^1 + dt L(U^1)). Percolation, wetness and the
  // spectral blends below run once, on the completed step.
  if (uStage == 0) { o = vec4(hn, hun, hvn, cur.a); return; }
  vec4 un = texelFetch(st0, ivec2(p.x, p.y + int(uSweY)), 0);
  hn = max(0.5 * (un.r + hn), 0.0);
  hun = 0.5 * (un.g + hun);
  hvn = 0.5 * (un.b + hvn);
  if (hn < uEps) { hun = 0.0; hvn = 0.0; }
  // Wet sand keeps percolating, including once the cell reads saturated.
  if (b > 0.0 && hn > 0.0) {
    float perc = uK * (0.4 + 0.6 * (1.0 - un.a));
${SWASH10 ? `    // (#97) the sheet now stands and runs well above 0.25 m, so the sand no longer drinks 6 cm a second of whatever
    // is up there: only the last film of a back-wash (under 3 cm) sinks in fast, so the face is bare between waves.
    perc += ${RECEDE11 ? "0.1 * (1.0 - smoothstep(0.0, 0.05, hn))" : "0.05 * (1.0 - smoothstep(0.0, 0.03, hn))"};` : `    if (b > 0.25) perc += 0.06;`}
    hn = max(0.0, hn - perc * uDt);
  }
  if (hn < uEps) { hun = 0.0; hvn = 0.0; }
  // Rusanov damps a wave over the long shelf. Keep the water deeper than
  // about a metre on the spectral sea (capped by the breaking depth), and
  // leave the last metre plus the dry beach to the solver so it can run up
  // and drain. Deeper than the blend the snap above already is the FFT.
  // Hand the spectral wave in above 1 m. Cap the crest, not the whole column:
  // min(h, 0.78 D) sat below still water and drained the shelf.
  if (D > 1.0) {
    // Just outside the swash the shelf has to follow each crest and trough,
    // or the beach never sees a group arrive and leave. Farther out the
    // slower blend stays.
    float tau = D < 2.4 ? 0.22 : (D > uDHi ? 0.35 : 1.2);
    float a = 1.0 - exp(-uDt / tau);
${ROCKY_WALL ? `    // (#141) not on the bench: the sea is handed in on the drop, past 3-5 m of water, at the normal tau
    a = (1.0 - exp(-uDt / (D > uDHi ? 0.35 : 1.2))) * smoothstep(3.0, 5.0, D);
` : ""}${ROCKY_SWE ? `    float crest = min(max(etaS, -0.45 * D), 0.45 * max(D, 0.3));
    vec2 fC = specFlux(world, crest, D);` : SWASH10 ? `    // (#97) the bore's crest may stand to 0.8 of the water under it, on the set-up
    float crest = min(max(etaS, -0.9 * D), max(0.45 * max(D, 0.3), 0.8 * uSwash.y * (D + setup))) + setup;
    vec2 fC = flux;` : `    float crest = min(max(etaS, -0.9 * D), 0.45 * max(D, 0.3));
    vec2 fC = flux;`}
    float hCap = max(0.0, crest - b);
    hn = mix(hn, hCap, a);
    hun = mix(hun, fC.x, a);
    hvn = mix(hvn, fC.y, a);
  }
  float wet = un.a;
  if (hn > 0.012) wet = min(1.0, wet + uDt * 1.4);
  else wet *= exp(-uDt / ${SWASH10 ? "4.5" : "3.0"}); // (#97: the sheet leaves more sand wet, and it stays dark a little longer)
  if (b > uR2) wet *= exp(-uDt / 1.5);
  vec4 swe = vec4(hn, hun, hvn, wet);
  o = mix(spec, swe, w);
  o.a = wet;
${ROCKY_SWE ? "  o = sweGuard(o, b);\n" : ""}}`;

function compile(gl, type, src) {
  const sh = gl.createShader(type);
  gl.shaderSource(sh, src);
  gl.compileShader(sh);
  if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) || "island shader");
  return sh;
}

const HM = ISLAND.mapN;

export function createIslandGpu(gl, depthIn, sizeIn) {
  let profile = useIsland(sizeIn || 250, depthIn);
  let nx = profile.nx;
  let ny = profile.ny;
  let atlasW = Math.max(HM, nx);
  // Under the heightmap and the solver rows: the shore-wave bake (shoreBake.js), eight tiles
  // (the wind sea's six, then the swell's two), two to a row. No rows when the layer is off (?shore=0).
  let atlasH = HM + ny + SHORE_ROWS;
  let shoreBlock = null; // the last bake as one block of rows, kept so a rebuilt atlas gets it back
  let dx = profile.span / nx;
  let dy = profile.span / ny;
  let originX = profile.cx - profile.span / 2;
  let originZ = profile.cz - profile.span / 2;
  let lastR2 = 0.6;
  let bedDepth = depthIn;
  let doc = islandById(profile.id, bedDepth, profile);
  let shadow = bakeShadow(doc.heights, doc.nx, doc.ny, doc.meters, [0.4, 0.8, 0.2], bedDepth);
  let init = new Float32Array(atlasW * atlasH * 4);
  let stillShallow = 0;
  let stillRegion = 0;
  let stillEnergy = 0;
  function fillInit() {
    init.fill(0);
    stillShallow = 0;
    stillRegion = 0;
    stillEnergy = 0;
    for (let j = 0; j < HM; j += 1) {
      for (let i = 0; i < HM; i += 1) {
        const o = (j * atlasW + i) * 4;
        init[o] = doc.heights[j * HM + i];
        init[o + 1] = shadow[j * HM + i];
      }
    }
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const x = originX + (i + 0.5) * dx;
        const z = originZ + (j + 0.5) * dy;
        const b = sampleIsland(doc, x, z, bedDepth, profile);
        const h = Math.max(0, -b);
        init[((HM + j) * atlasW + i) * 4] = h;
        const D = Math.max(0, -b);
        if (D > 0 && D < profile.dLo) stillShallow += h;
        if (D < profile.dHi) {
          stillRegion += h;
          stillEnergy += 0.5 * GRAVITY * h * h + GRAVITY * h * b;
        }
      }
    }
    stillShallow *= dx * dy;
    stillRegion *= dx * dy;
    stillEnergy *= dx * dy;
    if (shoreBlock) {
      const w = shoreBlock.w * 4;
      for (let j = 0; j < shoreBlock.h; j += 1) init.set(shoreBlock.data.subarray(j * w, (j + 1) * w), (HM + ny + j) * atlasW * 4);
    }
  }
  fillInit();
  const tex = (data) => {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, atlasW, atlasH, 0, gl.RGBA, gl.FLOAT, data);
    // The solver reads this with texelFetch, which ignores the filter.
    // The sea mesh samples it with texture(), and nearest made the beach
    // a ring of 1.25 m terraces.
    // Linear float filtering is optional. Without the extension the atlas is
    // incomplete and a vertex fetch of it is undefined (the torn sheet).
    const filter = gl.getExtension("OES_texture_float_linear") ? gl.LINEAR : gl.NEAREST;
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return t;
  };
  // U^n, U^1 and U^{n+1} of the SSP-RK2 step rotate through three atlases (each keeps the bed rows).
  const state = [tex(init), tex(init), tex(init)];
  const fbo = state.map((t) => {
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    return fb;
  });
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, VERT));
  gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, FRAG));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "island link");
  const loc = {};
  for (const name of ["st", "st0", "uStage", "ocean", "uDt", "uDx", "uDy", "uG", "uEps", "uOrigin", "uWind", "uL", "uDepth", "uMapOrigin", "uMapSpan", "uHm", "uAtlasH", "uAtlasW", "uSweY", "uDLo", "uDHi", "uOmega", "uR2", "uHs", "uN", "uK", "uShoreMix", "uShoreAtlas", "uShoreSw", "uSwMod", "sw0", "sw1", "uShoreWrapZ", "uSwash", "uSwashC", "uSwashT"]) {
    loc[name] = gl.getUniformLocation(prog, name);
  }
  let cur = 0;
  let shoreNow = null; // this frame's shore-wave components (shoreWaves.js), or null before the first bake
  // The surface probe (PROBE_FRAG): its own small program and a row of texels, read back without
  // waiting (one read in flight, a fence, two buffers in turn as gpuSurface.js does).
  // The section (SECTION_FRAG) is the same read along a line: its own program and 64 texels.
  const PROBE_UNIFORMS = ["st", "ocean", "uL", "uPhysN", "uDepth", "uMapOrigin", "uMapSpan", "uHm", "uAtlasH", "uAtlasW", "uSweN", "uSweOrigin", "uSweSpan", "uR2", "uDLo", "uDHi", "uHs", "uShoreMix", "uShoreAtlas", "uShoreSw", "uSwMod", "sw0", "sw1", "uShoreWrapZ"];
  function probeProgram(frag, extra, what) {
    const pr = gl.createProgram();
    gl.attachShader(pr, compile(gl, gl.VERTEX_SHADER, VERT));
    gl.attachShader(pr, compile(gl, gl.FRAGMENT_SHADER, frag));
    gl.linkProgram(pr);
    if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) || what);
    const l = {};
    for (const name of [...PROBE_UNIFORMS, ...extra]) l[name] = gl.getUniformLocation(pr, name);
    return [pr, l];
  }
  function rowTarget(w) {
    const t = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, w, 1);
    for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST);
    const fb = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    return fb;
  }
  const [probeProg, ploc] = probeProgram(PROBE_FRAG, ["uPts"], "island probe link");
  const probeFb = rowTarget(PROBE_PTS);
  const [secProg, sloc] = probeProgram(SECTION_FRAG, ["uSec", "brk"], "island section link");
  const secFb = rowTarget(SECTION_TEXELS);
  const secPbo = [gl.createBuffer(), gl.createBuffer()];
  let secPi = 0, secCur = null, secFence = null;
  const secAsk = new Float32Array(4); // the line of the read in flight
  const secOut = { data: new Float32Array(SECTION_TEXELS * 4), sec: new Float32Array(4), ready: false };
  const probePbo = [gl.createBuffer(), gl.createBuffer()];
  let probePi = 0, probeCur = null, probeFence = null;
  const probeAsk = new Float32Array(PROBE_PTS * 2); // the points of the read in flight
  const probeOut = { data: new Float32Array(PROBE_PTS * 4), pts: new Float32Array(PROBE_PTS * 2), ready: false, time: -1 };
  const scratch = gl.createFramebuffer();

  function guard(fn) {
    const fbo0 = gl.getParameter(gl.FRAMEBUFFER_BINDING);
    const vp = gl.getParameter(gl.VIEWPORT);
    const prog0 = gl.getParameter(gl.CURRENT_PROGRAM);
    try { return fn(); }
    finally {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo0);
      gl.viewport(vp[0], vp[1], vp[2], vp[3]);
      gl.useProgram(prog0);
      gl.activeTexture(gl.TEXTURE0);
    }
  }

  function step(dt, oceanTex, L, windX, windZ, windSpeed, hs, tp, tw) {
    // Forward in time only. The scheme is unstable for dt < 0 (anti-diffusion): one -0.37 s
    // step on a slow first frame left columns of 1e24 m that took over 10 s to drain.
    if (!(dt > 0)) return;
    const period = Math.max(2, Number(tp) || 5);
    lastR2 = islandR2(profile, hs || 0.8, period);
    const mid = (cur + 1) % 3, nxt = (cur + 2) % 3;
    guard(() => {
      gl.viewport(0, HM, nx, ny);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, state[cur]);
      gl.uniform1i(loc.st0, 2);
      gl.activeTexture(gl.TEXTURE1);
      gl.bindTexture(gl.TEXTURE_2D, oceanTex);
      gl.uniform1i(loc.ocean, 1);
      gl.uniform1f(loc.uDt, dt);
      gl.uniform1f(loc.uDx, dx);
      gl.uniform1f(loc.uDy, dy);
      gl.uniform1f(loc.uG, GRAVITY);
      gl.uniform1f(loc.uEps, 1e-4);
      gl.uniform2f(loc.uOrigin, originX, originZ);
      gl.uniform2f(loc.uWind, windX, windZ);
      gl.uniform1f(loc.uL, L);
      gl.uniform1f(loc.uDepth, bedDepth);
      gl.uniform2f(loc.uMapOrigin, profile.mapOriginX, profile.mapOriginZ);
      gl.uniform1f(loc.uMapSpan, profile.mapSpan);
      gl.uniform1f(loc.uHm, HM);
      gl.uniform1f(loc.uAtlasH, atlasH);
      gl.uniform1f(loc.uAtlasW, atlasW);
      gl.uniform1f(loc.uSweY, HM);
      gl.uniform1f(loc.uDLo, profile.dLo);
      gl.uniform1f(loc.uDHi, profile.dHi);
      gl.uniform1f(loc.uOmega, 6.2831853 / period);
      gl.uniform1f(loc.uR2, lastR2);
      if (loc.uHs) gl.uniform1f(loc.uHs, hs || 0.8);
      gl.uniform1i(loc.uN, nx);
      gl.uniform1f(loc.uK, 0.012);
      if (loc.uSwash) {
        // (#97) Stockdon's set-up at the waterline for this sea, 0.35 beta sqrt(H0 L0)
        const beta = Math.max(0.02, Math.min(0.2, profile.faceSlope || 0.08));
        const setup = 0.35 * beta * Math.sqrt(Math.max(0.05, hs || 0.8) * GRAVITY * period * period / (2 * Math.PI));
        gl.uniform4f(loc.uSwash, setup * SWASH_SETUP_K, SWASH_BORE, profile.nBars > 0 ? profile.RfaceS : 0, profile.nBars > 0 ? profile.RtrC : 0);
        gl.uniform2f(loc.uSwashC, profile.cx, profile.cz);
        if (loc.uSwashT) gl.uniform1f(loc.uSwashT, Number(tw) > 0 ? Number(tw) : period);
      }
      if (loc.uShoreMix) {
        gl.uniform1f(loc.uShoreMix, shoreNow ? shoreNow.mix : 0);
        gl.uniform4f(loc.uShoreAtlas, HM + ny, shoreNow ? shoreNow.n : 256, shoreNow ? shoreNow.fadeDepth : 1, shoreNow ? shoreNow.floor : 1);
        gl.uniform1f(loc.uShoreSw, shoreNow ? shoreNow.swell : 0);
        gl.uniform1f(loc.uSwMod, shoreNow ? shoreNow.swMod : 0);
        if (shoreNow) { gl.uniform4fv(loc.sw0, shoreNow.sw0); gl.uniform4fv(loc.sw1, shoreNow.sw1); }
      if (loc.uShoreWrapZ) { const z = shoreNow && shoreNow.wrapZ; gl.uniform4f(loc.uShoreWrapZ, z ? z[0] : 1, z ? z[1] : 0, z ? z[2] : 0, z ? z[3] : 1); }
      }
      for (const [stage, from, to] of [[0, cur, mid], [1, mid, nxt]]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[to]);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, state[from]);
        gl.uniform1i(loc.st, 0);
        gl.uniform1i(loc.uStage, stage);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      gl.activeTexture(gl.TEXTURE2);
      gl.bindTexture(gl.TEXTURE_2D, null);
      cur = nxt;
    });
  }

  function drawProbe(pts, oceanTex, L, physN, r2, hs) {
    gl.viewport(0, 0, PROBE_PTS, 1);
    gl.useProgram(probeProg);
    gl.bindFramebuffer(gl.FRAMEBUFFER, probeFb);
    gl.uniform2fv(ploc.uPts, pts);
    probeUniforms(probeProg, ploc, oceanTex, L, physN, r2, hs);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }

  function drawSection(line, oceanTex, brkTex, L, physN, r2, hs) {
    gl.viewport(0, 0, SECTION_TEXELS, 1);
    gl.useProgram(secProg);
    gl.bindFramebuffer(gl.FRAMEBUFFER, secFb);
    gl.uniform4f(sloc.uSec, line[0], line[1], line[2], line[3]);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, brkTex);
    gl.uniform1i(sloc.brk, 2);
    probeUniforms(secProg, sloc, oceanTex, L, physN, r2, hs);
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, null);
  }

  function probeUniforms(probeProg, ploc, oceanTex, L, physN, r2, hs) {
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, oceanTex);
    gl.uniform1i(ploc.ocean, 1);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state[cur]);
    gl.uniform1i(ploc.st, 0);
    gl.uniform1f(ploc.uL, L);
    gl.uniform1i(ploc.uPhysN, physN);
    gl.uniform1f(ploc.uDepth, bedDepth);
    gl.uniform2f(ploc.uMapOrigin, profile.mapOriginX, profile.mapOriginZ);
    gl.uniform1f(ploc.uMapSpan, profile.mapSpan);
    gl.uniform1f(ploc.uHm, HM);
    gl.uniform1f(ploc.uAtlasH, atlasH);
    gl.uniform1f(ploc.uAtlasW, atlasW);
    gl.uniform1f(ploc.uSweN, nx);
    gl.uniform2f(ploc.uSweOrigin, originX, originZ);
    gl.uniform1f(ploc.uSweSpan, profile.span);
    gl.uniform1f(ploc.uR2, r2 > 0 ? r2 : 0.6);
    gl.uniform1f(ploc.uDLo, profile.dLo);
    gl.uniform1f(ploc.uDHi, profile.dHi);
    gl.uniform1f(ploc.uHs, hs > 0 ? hs : 0.2);
    setIslandUniforms(gl, probeProg, profile);
    if (ploc.uShoreMix) {
      gl.uniform1f(ploc.uShoreMix, shoreNow ? shoreNow.mix : 0);
      gl.uniform4f(ploc.uShoreAtlas, HM + ny, shoreNow ? shoreNow.n : 256, shoreNow ? shoreNow.fadeDepth : 1, shoreNow ? shoreNow.floor : 1);
      gl.uniform1f(ploc.uShoreSw, shoreNow ? shoreNow.swell : 0);
      gl.uniform1f(ploc.uSwMod, shoreNow ? shoreNow.swMod : 0);
      if (shoreNow) { gl.uniform4fv(ploc.sw0, shoreNow.sw0); gl.uniform4fv(ploc.sw1, shoreNow.sw1); }
      if (ploc.uShoreWrapZ) { const z = shoreNow && shoreNow.wrapZ; gl.uniform4f(ploc.uShoreWrapZ, z ? z[0] : 1, z ? z[1] : 0, z ? z[2] : 0, z ? z[3] : 1); }
    }
  }

  // Once a frame, with the points to float things on (x, z pairs, up to PROBE_PTS), the sea's
  // height texture and tile, and the run-up and wave height the sea shader is given. Returns
  // { data, pts, ready }: the last finished read (a frame or two old) and the points it was for.
  // #77 (34.34): t is the sim time of the sea texture the read is drawn from; probeOut.time is the read's.
  let probeAskT = -1;
  function probe(pts, oceanTex, L, physN, r2, hs, t) {
    guard(() => {
      if (probeFence && gl.clientWaitSync(probeFence, 0, 0) !== gl.TIMEOUT_EXPIRED) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probeCur);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, probeOut.data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(probeFence); probeFence = null;
        probeOut.pts.set(probeAsk); probeOut.ready = true; probeOut.time = probeAskT;
      }
      if (!probeFence && pts && oceanTex) {
        probeAsk.fill(0); probeAsk.set(pts.subarray(0, Math.min(pts.length, PROBE_PTS * 2)));
        drawProbe(probeAsk, oceanTex, L, physN, r2, hs); probeAskT = Number.isFinite(t) ? t : -1;
        probeCur = probePbo[probePi]; probePi ^= 1;
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, probeCur);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, PROBE_PTS * 16, gl.STREAM_READ);
        gl.readPixels(0, 0, PROBE_PTS, 1, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        probeFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      }
    });
    return probeOut;
  }

  // The same read, now, waiting for it (checks only: the page never calls this in a frame).
  function probeNow(pts, oceanTex, L, physN, r2, hs) {
    const ask = new Float32Array(PROBE_PTS * 2);
    ask.set(pts.subarray(0, Math.min(pts.length, PROBE_PTS * 2)));
    const data = new Float32Array(PROBE_PTS * 4);
    guard(() => { drawProbe(ask, oceanTex, L, physN, r2, hs); gl.readPixels(0, 0, PROBE_PTS, 1, gl.RGBA, gl.FLOAT, data); });
    return data;
  }

  // Once a frame while the cross-section is open, its line (x0, z0, x1, z1), the sea's height
  // texture, its break-flag texture (gpuSurface.js tG) and tile: the drawn height at 256 points
  // along the line, packed as gpuSurface.js packs its section (4 to a texel, + 1000 where
  // breaking). Returns { data, sec, ready }: the last finished read and the line it was for.
  function section(line, oceanTex, brkTex, L, physN, r2, hs) {
    guard(() => {
      if (secFence && gl.clientWaitSync(secFence, 0, 0) !== gl.TIMEOUT_EXPIRED) {
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, secCur);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, secOut.data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(secFence); secFence = null;
        secOut.sec.set(secAsk); secOut.ready = true;
      }
      if (!secFence && line && oceanTex && brkTex) {
        for (let i = 0; i < 4; i += 1) secAsk[i] = line[i];
        drawSection(secAsk, oceanTex, brkTex, L, physN, r2, hs);
        secCur = secPbo[secPi]; secPi ^= 1;
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, secCur);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, SECTION_TEXELS * 16, gl.STREAM_READ);
        gl.readPixels(0, 0, SECTION_TEXELS, 1, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        secFence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      }
    });
    return secOut;
  }

  // The same section, now, waiting for it (checks only).
  function sectionNow(line, oceanTex, brkTex, L, physN, r2, hs) {
    const data = new Float32Array(SECTION_TEXELS * 4);
    guard(() => { drawSection(line, oceanTex, brkTex, L, physN, r2, hs); gl.readPixels(0, 0, SECTION_TEXELS, 1, gl.RGBA, gl.FLOAT, data); });
    return data;
  }

  // v0.14 #131 (?flip=1, flipBoxes.js): the drawn height (drawnAt, as the probe) on grids of points, each into its
  // own rectangle of one float target W x H, read back without waiting (sync: now). regions: [{ x, y, w, h, o: [x, z],
  // ax: [dx, dz], az: [dx, dz] }]: the point of texel (x + a, y + b) is o + a ax + b az. Returns the texels (sync), or
  // { poll() }: the texels once the read has landed, null before. Built on first use: without flip nothing here runs.
  let grid = null;
  function gridProbe(W, H, regions, oceanTex, L, physN, r2, hs, sync = false) {
    let out = null, pbo = null, fence = null;
    guard(() => {
      if (!grid) {
        const [pr, l] = probeProgram(PROBE_COMMON + `uniform vec4 uGA; uniform vec4 uGB;
void main() { vec2 q = floor(gl_FragCoord.xy) - uGB.zw; o = drawnAt(uGA.xy + uGA.zw * q.x + uGB.xy * q.y); }`, ["uGA", "uGB"], "island grid probe link");
        grid = { pr, l, fbs: new Map() };
      }
      const key = W + "x" + H;
      let fb = grid.fbs.get(key);
      if (!fb) {
        const t = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, W, H);
        for (const q of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, q, gl.NEAREST);
        fb = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
        if (grid.fbs.size > 12) grid.fbs.clear(); // (their textures go with the page; a dozen sizes is already odd)
        grid.fbs.set(key, fb);
      }
      const blend = gl.isEnabled(gl.BLEND), depth = gl.isEnabled(gl.DEPTH_TEST), scissor = gl.isEnabled(gl.SCISSOR_TEST);
      gl.disable(gl.BLEND); gl.disable(gl.DEPTH_TEST); gl.disable(gl.SCISSOR_TEST);
      gl.useProgram(grid.pr);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      probeUniforms(grid.pr, grid.l, oceanTex, L, physN, r2, hs);
      for (const r of regions) {
        gl.viewport(r.x, r.y, r.w, r.h);
        gl.uniform4f(grid.l.uGA, r.o[0], r.o[1], r.ax[0], r.ax[1]);
        gl.uniform4f(grid.l.uGB, r.az[0], r.az[1], r.x, r.y);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      }
      if (sync) { out = new Float32Array(W * H * 4); gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, out); }
      else {
        pbo = gl.createBuffer();
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.bufferData(gl.PIXEL_PACK_BUFFER, W * H * 16, gl.STREAM_READ);
        gl.readPixels(0, 0, W, H, gl.RGBA, gl.FLOAT, 0);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
        gl.flush();
      }
      if (blend) gl.enable(gl.BLEND); if (depth) gl.enable(gl.DEPTH_TEST); if (scissor) gl.enable(gl.SCISSOR_TEST);
    });
    if (sync) return out;
    return {
      poll() {
        if (!fence || gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED) return null;
        const data = new Float32Array(W * H * 4);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, pbo);
        gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, data);
        gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
        gl.deleteSync(fence); gl.deleteBuffer(pbo); fence = null; pbo = null;
        return data;
      },
    };
  }

  // The island vertex code's steps on the CPU: the drawn height at (x, z) from the sea height
  // there (faded FFT + shore waves) and the solver's depth (sweH, or under 0 off its grid).
  function drawnHeight(x, z, eta, sweH, r2, hs) {
    const sm = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
    const yBed = sandbarBed(x, z, bedDepth, profile);
    const D = Math.max(0, -yBed);
    const yWave = eta * sm(0.02, 0.7, D);
    const cap = Math.max(r2 > 0 ? r2 : 0.6, 0.15);
    const near = D < profile.dHi + 0.5 || (yBed > -0.7 && yBed < cap + 0.08);
    const ok = near && sweH >= 0 ? 1 : 0;
    const sweTop = Math.max(0.45 * profile.dHi, r2 > 0 ? r2 : 0.6) + (hs > 0 ? hs : 0.2) + 1;
    const hS = ok ? Math.min(Math.max(sweH, 0), Math.max(0, sweTop - yBed)) : 0;
    let film = 0;
    if (yBed > -0.7 && yBed < cap + 0.08) { film = ok * hS; if (yBed > cap) film = 0; }
    const ySea = Math.max(yWave, yBed + 0.02);
    const ySheet = yBed + Math.min(film, Math.max(0, cap - yBed));
    const tS = Math.min(1, Math.max(0, (D - profile.dLo) / Math.max(profile.dHi - profile.dLo, 0.01)));
    const wDs = 1 - tS * tS * (3 - 2 * tS);
    const w = ok * sweEdgeW(x - profile.cx, z - profile.cz, 0.5 * profile.span, wDs) * wDs;
    const yReef = ySea + (yBed + hS - ySea) * w;
    return ySheet + (yReef - ySheet) * sm(-0.06, 0.4, D);
  }

  function read() {
    const data = new Float32Array(nx * ny * 4);
    guard(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[cur]);
      gl.readPixels(0, HM, nx, ny, gl.RGBA, gl.FLOAT, data);
    });
    return data;
  }

  function updateShadow(sun) {
    shadow = bakeShadow(doc.heights, doc.nx, doc.ny, doc.meters, sun, bedDepth);
    const row = new Float32Array(HM * HM * 4);
    for (let i = 0; i < HM * HM; i += 1) {
      row[i * 4] = doc.heights[i];
      row[i * 4 + 1] = shadow[i];
    }
    guard(() => {
      for (const t of state) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, HM, HM, gl.RGBA, gl.FLOAT, row);
      }
    });
  }

  function measures(oceanTex, L, oceanN, windX, windZ) {
    const data = read();
    let shallow = 0;
    let region = 0;
    let energy = 0;
    let minH = 0;
    let expE = -1e9;
    let shE = -1e9;
    let seam = 0;
    let seamN = 0;
    let wetMax = 0;
    let runup = 0;
    const front = [];
    let runX = 0;
    let runZ = 0;
    // Bin 0 is downwind (lee). Bin 4 is the shore the waves run into.
    const azInland = Array(8).fill(-1e9);
    const azBed = Array(8).fill(-1e9);
    const wlen = Math.hypot(windX || 0, windZ || 1) || 1;
    const wx = (windX || 0) / wlen;
    const wz = (windZ || 1) / wlen;
    const expX = profile.cx - wx * 16;
    const expZ = profile.cz - wz * 16;
    const shX = profile.cx + wx * 16;
    const shZ = profile.cz + wz * 16;
    guard(() => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, scratch);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, oceanTex, 0);
    });
    const one = new Float32Array(4);
    for (let j = 0; j < ny; j += 1) {
      for (let i = 0; i < nx; i += 1) {
        const x = originX + (i + 0.5) * dx;
        const z = originZ + (j + 0.5) * dy;
        const b = sampleIsland(doc, x, z, bedDepth, profile);
        const h = data[(j * nx + i) * 4];
        const hu = data[(j * nx + i) * 4 + 1];
        const hv = data[(j * nx + i) * 4 + 2];
        if (h < minH) minH = h;
        const D = Math.max(0, -b);
        if (D < profile.dLo && D > 0) shallow += h;
        if (D < profile.dHi && h > 1e-6) {
          region += h;
          const u = hu / h;
          const v = hv / h;
          energy += 0.5 * h * (u * u + v * v) + 0.5 * GRAVITY * h * h + GRAVITY * h * b;
        }
        const wet = data[(j * nx + i) * 4 + 3];
        if (wet > wetMax) wetMax = wet;
        if (h > 0.008 && b >= 0) front.push(b + h);
        if (h > 0.008 && b > runup) {
          runup = b;
          runX = x;
          runZ = z;
        }
        if (h > 0.02) {
          const ox = x - profile.cx;
          const oz = z - profile.cz;
          const rad = Math.hypot(ox, oz) || 1;
          const rel = Math.atan2(oz, ox) - Math.atan2(wz, wx);
          const norm = Math.atan2(Math.sin(rel), Math.cos(rel));
          const idx = ((Math.round(norm / (Math.PI / 4)) % 8) + 8) % 8;
          const inland = profile.Rbeach - rad;
          if (inland > azInland[idx]) { azInland[idx] = inland; azBed[idx] = b; }
        }
        const eta = h + b;
        if (Math.abs(x - expX) < dx && Math.abs(z - expZ) < dy) expE = Math.max(expE, eta);
        if (Math.abs(x - shX) < dx && Math.abs(z - shZ) < dy) shE = Math.max(shE, eta);
        if (D > 3 && D < 5 && seamN < 12) {
          const u = Math.min(oceanN - 1, Math.max(0, Math.floor(((x / L + 0.5) % 1) * oceanN)));
          const v = Math.min(oceanN - 1, Math.max(0, Math.floor(((z / L + 0.5) % 1) * oceanN)));
          guard(() => { gl.readPixels(u, v, 1, 1, gl.RGBA, gl.FLOAT, one); });
          seam = Math.max(seam, Math.abs(eta - one[0]));
          seamN += 1;
        }
      }
    }
    return {
      shallow: shallow * dx * dy,
      region: region * dx * dy,
      energy: energy * dx * dy,
      stillShallow,
      stillRegion,
      stillEnergy,
      minH,
      exposed: expE,
      sheltered: shE,
      wetMax,
      runup,
      runX,
      runZ,
      inland: profile.Rbeach - Math.hypot(runX - profile.cx, runZ - profile.cz),
      az: azInland.map((inlandM, i) => ({ bin: i, inlandM: inlandM < -1e8 ? null : Math.round(inlandM * 100) / 100, bed: azBed[i] < -1e8 ? null : Math.round(azBed[i] * 100) / 100 })),
      leeInlandM: azInland[0] < -1e8 ? null : Math.round(azInland[0] * 100) / 100,
      windwardInlandM: azInland[4] < -1e8 ? null : Math.round(azInland[4] * 100) / 100,
      seam,
      r2: lastR2,
      // Simulated run-up: 98th percentile of the wet-front water level (bed + h) over wet
      // cells on the beach face (bed at or above still water), this snapshot. Beside Stockdon r2.
      r2Sim: front.length ? front.sort((a, c) => a - c)[Math.min(front.length - 1, Math.floor(0.98 * front.length))] : null,
      tex: state[cur],
    };
  }

  function uploadAll() {
    guard(() => {
      for (const t of state) {
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, atlasW, atlasH, gl.RGBA, gl.FLOAT, init);
      }
    });
    cur = 0;
  }

  // Depth and type rebuild the bed (the profile's Rbank follows the depth, and
  // reef and beach are different beds). Size also moves the solver domain, so
  // the film is put back to still water; a 100 m state must not be read as a
  // 1000 m one, nor a reef state as a beach.
  function sync(depth, size, type) {
    const d = Math.max(0.5, Number(depth) || bedDepth);
    const next = useIsland(size || profile.size, d, type);
    const depthMoved = Math.abs(d - bedDepth) >= 0.05;
    const sizeMoved = next.size !== profile.size;
    const typeMoved = next.type !== profile.type;
    // #42: a new tide is a new bed under the same still water; the film is put back to still
    // water over it (as for a size or type), or the old columns would stand on the moved bed.
    const tideMoved = (next.tide || 0) !== (profile.tide || 0);
    if (!depthMoved && !sizeMoved && !typeMoved && !tideMoved) return;
    bedDepth = d;
    const reset = sizeMoved || typeMoved || tideMoved;
    profile = next;
    if (sizeMoved) {
      const grew = next.nx !== nx || next.ny !== ny;
      nx = next.nx;
      ny = next.ny;
      dx = profile.span / nx;
      dy = profile.span / ny;
      originX = profile.cx - profile.span / 2;
      originZ = profile.cz - profile.span / 2;
      if (grew) {
        atlasW = Math.max(HM, nx);
        atlasH = HM + ny + SHORE_ROWS;
        guard(() => {
          for (const t of state) gl.deleteTexture(t);
          for (const fb of fbo) gl.deleteFramebuffer(fb);
        });
        // Recreate below, after the bed is rebuilt.
      }
    }
    doc = islandById(profile.id, bedDepth, profile);
    if (reset) {
      shadow = bakeShadow(doc.heights, doc.nx, doc.ny, doc.meters, globalThis.__oceanShadeSun || [0.4, 0.8, 0.2], bedDepth);
      init = new Float32Array(atlasW * atlasH * 4);
      fillInit();
      if (state[0] && gl.getTexParameter) {
        // Textures were deleted when the grid count changed.
      }
      guard(() => {
        const alive = gl.isTexture(state[0]);
        if (!alive) {
          for (let i = 0; i < state.length; i += 1) {
            state[i] = tex(init);
            fbo[i] = gl.createFramebuffer();
            gl.bindFramebuffer(gl.FRAMEBUFFER, fbo[i]);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, state[i], 0);
          }
        }
      });
      uploadAll();
    } else {
      updateShadow(globalThis.__oceanShadeSun || [0.4, 0.8, 0.2]);
    }
  }

  // A finished shore-wave bake: n x n RGBA tiles one after another. Tile t goes to column t % 2,
  // row t / 2 of the block under the solver rows, in all three atlases (the solver only ever
  // draws its own rows, so these stay put as the atlases rotate).
  function setShore(tiles, n) {
    if (!SHORE_ROWS) return;
    const w = 2 * n, h = SHORE_ROWS;
    const data = new Float32Array(w * h * 4);
    const count = Math.floor(tiles.length / (n * n * 4));
    for (let b = 0; b < count; b += 1) {
      const ox = (b % 2) * n, oy = Math.floor(b / 2) * n;
      for (let j = 0; j < n; j += 1) data.set(tiles.subarray((b * n * n + j * n) * 4, (b * n * n + (j + 1) * n) * 4), ((oy + j) * w + ox) * 4);
    }
    shoreBlock = { data, w, h };
    for (let j = 0; j < h; j += 1) init.set(data.subarray(j * w * 4, (j + 1) * w * 4), (HM + ny + j) * atlasW * 4);
    guard(() => {
      for (const t of state) {
        if (!gl.isTexture(t)) continue;
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, HM + ny, w, h, gl.RGBA, gl.FLOAT, data);
      }
    });
  }

  function setDepth(next) {
    sync(next, profile.size);
  }

  return {
    step, read, measures, updateShadow, setDepth, sync, setShore, probe, probeNow, gridProbe, section, sectionNow, drawnHeight,
    setShoreWaves(u) { shoreNow = u || null; },
    get shoreRow() { return HM + ny; },
    get depth() { return bedDepth; },
    get dx() { return dx; },
    // Fastest signal the hyperbolic step sees: it runs only where still depth < dHi (sweW is 0
    // deeper), plus the shelf crest cap (0.45 D) and 3 m/s of flow.
    get cMax() { return Math.sqrt(GRAVITY * profile.dHi * 1.45) + 3; },
    get dy() { return dy; },
    get profile() { return profile; },
    texture: () => state[cur],
    get island() { return doc; },
    get stillShallow() { return stillShallow; },
    get stillRegion() { return stillRegion; },
    get stillEnergy() { return stillEnergy; },
    get nx() { return nx; },
    get ny() { return ny; },
    get r2() { return lastR2; },
    get atlasW() { return atlasW; },
    get atlasH() { return atlasH; },
  };
}
