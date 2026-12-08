// v28: drawing the FFT sea (gpuSurface.js + fftSea.js) out to the horizon.
//
// One mesh, built once per (N, L): the physics tile, (N+1)^2 vertices at the physics grid
// spacing L/N, then square rings, each twice as wide with twice the spacing, out past 2 km
// (4 rings). Where a ring meets the finer region inside it, the finer side's odd edge
// vertices take the average of their two neighbours (no T-junction cracks).
//
// Per vertex (VERT_FFT):
//  - in the tile, x and z in [-L/2, L/2): the physics fields (height, shift, normal, and the
//    break/foam values), exactly as v27 drew them;
//  - elsewhere (the +L/2 edges included): the FFT sea from its mipmapped half-float copies,
//    sampled three times (offsets and phase turns, the one-sided fields turned by e^(i a)),
//    blended with unit-energy weights from a slow world mask; the weight is all on the plain
//    copy at the tile edge and ramps to the mix over 0.6 L, so the repeat does not line up.
//    The explicit long waves (too long for the tile) are added analytically everywhere
//    outside the tile.
//  - Distance fade: the copies are sampled at a mip level from the pixel footprint (and
//    never finer than the ring's own spacing); in the tile, the slope detail finer than
//    that level is taken off the physics normal. The slope variance so removed (from the
//    per-level stats) goes to the fragment shader as vLodLost and into the glint lobe, so
//    the roughness is conserved and the detail turns into sheen, not sparkle.
export const FFT_RINGS_TO = 2000; // metres, at least

export const FRAG_FFT_NORMAL = `
in vec4 vSea;
in vec4 vXs; // explicit waves at the vertex: slope xz, squeeze xx zz
in float vXq; // squeeze xz
uniform highp sampler2D fftR1;
uniform highp sampler2D fftR2;
uniform highp sampler2D fftR3;
uniform highp float fftL;
uniform highp int physN;
uniform highp float choppiness;
uniform highp float antiTile;
uniform float oneCopyFar; // v28-lod: 1 = one FFT copy per pixel past 600 m (faded in over 550-650 m)
uniform highp sampler2D physF;
uniform highp sampler2D physG;
uniform vec2 foamDrift; // v30b: metres a foam patch drifts over its whole life (wind drift + Stokes drift)
in float vFoamKeep;
// GAD per-pixel foam: grade, fade, age, ahead, run, recent and flag read bilinearly from the
// physics textures at this pixel's undisplaced position (vSea.xy), not interpolated from the
// mesh vertices, so single-cell foam shows on the thinned rings too. The values are the same
// physics fields (CPU parity untouched); only where they are sampled changes.
#define FOAM_ADVECT ${Number(new URLSearchParams(globalThis.location?.search ?? "").get("advect") ?? 1).toFixed(3)}
#define FOAM_SWIRL 0.35
#define FOAM_CREST_LEN 2.4
#define FOAM_STREAK_LEN 12.0
vec4 fpF(ivec2 c) { return texelFetch(physF, (c % physN + physN) % physN, 0); }
vec4 fpG(ivec2 c) { return texelFetch(physG, (c % physN + physN) % physN, 0); }
// v29.1 foam: the foam fields are cell-sized; read bilinearly at the cell's own lattice they show
// the cell rectangles (QM/Michael: "square foam"). The read position is warped by a smooth,
// world-fixed noise of about 0.7 cell, so no edge of a foam patch lies along a grid line.
vec2 foamWarp(vec2 p, float sp) {
  vec2 q = p / (3.1 * sp);
  return 0.7 * sp * vec2(sin(q.y * 2.3 + 1.7 * sin(q.x * 1.3)) + 0.5 * sin(q.x * 5.1 + q.y * 3.7),
                        sin(q.x * 2.1 + 1.9 * sin(q.y * 1.1)) + 0.5 * sin(q.y * 4.7 - q.x * 3.3)) / 1.5;
}
// crest-wide breaking activity: the largest 'recent' within ~3 cells (a 9-tap cross + diagonals)
float foamNear(vec2 p) {
  float sp = fftL / float(physN);
  ivec2 c = ivec2(floor((p + 0.5 * fftL) / sp + 0.5));
  float m = 0.0;
  // (.z: the break flag field's 'recent', or the v32 coverage's birth channel when physK is bound
  // here; .w is not read, it is the fold gate in the coverage texture)
  for (int j = -1; j <= 1; j += 1) for (int i = -1; i <= 1; i += 1) m = max(m, fpG(c + 3 * ivec2(i, j)).z);
  return m;
}
void foamPix(vec2 p, out vec4 F, out vec4 G) {
  float sp = fftL / float(physN);
  p += foamWarp(p, sp);
  // v30b.3 edge bar: a second, finer warp (~1.4 cells, 0.45 cell deep) so no foam edge follows a
  // pixel row or a grid line for more than a few pixels.
  { vec2 r = p / (1.4 * sp);
    p += 0.45 * sp * vec2(sin(r.y * 2.9 + 1.3 * sin(r.x * 3.7)) * sin(r.x * 1.9 + 0.4), sin(r.x * 3.1 + 1.1 * sin(r.y * 3.3)) * sin(r.y * 2.3 + 1.7)); }
  // v30b.4 grid-axis edge bar: a third, cell-scale warp on axes rotated ~31 deg from the grid
  // (~1 cell deep, ~0.9 cell wavelength) so a cell border never survives as a straight run.
  { vec2 r = mat2(0.857, 0.515, -0.515, 0.857) * p / (0.9 * sp);
    p += 0.62 * sp * vec2(sin(r.x * 2.7 + 1.9 * sin(r.y * 2.3 + 0.6)), sin(r.y * 2.5 + 1.7 * sin(r.x * 2.9 + 1.1)));
    // v30b.5: second rotated octave (~0.45 cell, 0.22 cell deep, axes 58 deg off the grid)
    vec2 r2 = mat2(0.530, 0.848, -0.848, 0.530) * p / (0.45 * sp);
    p += 0.22 * sp * vec2(sin(r2.x * 2.9 + 1.5 * sin(r2.y * 2.1 + 0.3)), sin(r2.y * 2.7 + 1.3 * sin(r2.x * 3.1 + 2.2))); }
  // v30b advection: foam is read upstream by how far it has drifted since it was laid down
  // (age 0..1 of its window x foamDrift), plus a slow world-fixed swirl that grows with age, so
  // ageing foam drifts off the crest, curls and stretches into streaks (each cell's age differs,
  // so a patch smears along the drift). Fresh foam (age 0) stays on its break.
  if (FOAM_ADVECT > 0.0) {
    float a0 = fpF(ivec2(floor((p + 0.5 * fftL) / sp + 0.5))).z;
    vec2 sq = p / 9.0;
    vec2 swirl = vec2(sin(sq.y * 1.7 + 2.0 * sin(sq.x * 0.9)), -sin(sq.x * 1.5 + 2.0 * sin(sq.y * 1.1)));
    p -= FOAM_ADVECT * a0 * (foamDrift + FOAM_SWIRL * length(foamDrift) * swirl);
  }
  // v30b.2 (GAD 3, blocky outlines): the root cause was the read itself: flag/recent/foam are
  // per-cell (0/1 for the flags) and were read with one bilinear tap, whose iso-lines on a
  // 0/1 field run along the cell grid (rectangular, grid-aligned patches). They are now read
  // with an oriented 5-tap kernel (Gaussian along one axis, each tap bilinear): along the
  // crest (across the wind) for fresh foam, so a breaking crest's foam is a band longer along
  // the crest than deep, and along the wind for ageing foam, growing with age into streaks.
  vec2 wd = length(foamDrift) > 1e-4 ? normalize(foamDrift) : vec2(1.0, 0.0);
  float ageK = FOAM_ADVECT > 0.0 ? clamp(fpF(ivec2(floor((p + 0.5 * fftL) / sp + 0.5))).z, 0.0, 1.0) : 0.0;
  // v30b.3: the streak length keeps growing with age (GAD: >= 3:1 on foam older than 2 s)
  vec2 ax = mix(vec2(-wd.y, wd.x) * FOAM_CREST_LEN, wd * FOAM_STREAK_LEN * (0.35 + ageK), smoothstep(0.05, 0.45, ageK)) * sp;
  F = vec4(0.0); G = vec4(0.0);
  float ws = 0.0;
  for (int k = -2; k <= 2; k += 1) {
    float w = exp(-0.5 * float(k * k));
    vec2 u = (p + float(k) * 0.5 * ax + 0.5 * fftL) / sp;
    vec2 i0 = floor(u); vec2 fr = u - i0;
    ivec2 c00 = (ivec2(i0) % physN + physN) % physN;
    ivec2 c10 = ((c00 + ivec2(1, 0)) % physN), c01 = ((c00 + ivec2(0, 1)) % physN), c11 = ((c00 + ivec2(1, 1)) % physN);
    F += w * mix(mix(texelFetch(physF, c00, 0), texelFetch(physF, c10, 0), fr.x), mix(texelFetch(physF, c01, 0), texelFetch(physF, c11, 0), fr.x), fr.y);
    G += w * mix(mix(texelFetch(physG, c00, 0), texelFetch(physG, c10, 0), fr.x), mix(texelFetch(physG, c01, 0), texelFetch(physG, c11, 0), fr.x), fr.y);
    ws += w;
  }
  F /= ws; G /= ws;
  // the kernel spreads a lone flagged cell's 1 over ~3 cells; restore its peak so a single
  // breaking cell still crosses the flag threshold (0.55-0.9), only its shape changes.
  G.zw = min(G.zw * 1.6, vec2(1.0));
  // v30b.4 (GAD 10 m/s solid foam +28%): thin foam slightly at low wind only (foamDrift 1.5 m at
  // 10 m/s, 4 m at 17.5 m/s, so the nudge is gone by ~14 m/s).
  F.x *= mix(1.0, 0.88, 1.0 - smoothstep(1.6, 3.0, length(foamDrift)));
}
const float TAUF = 6.283185307179586;
// GAD ring edge: the sea's normal per pixel from the FFT slope texture (analytic slopes),
// not interpolated between vertices: ring 2 (8.8 m) has ~1.2 vertices per resolved texel
// at 420 m and its interpolated normals came out flatter than ring 1's (a contrast step).
vec3 seaNormalPix(vec2 p, float lod) {
  float half_ = 0.5 * fftL;
  float ramp = antiTile * smoothstep(half_, half_ + 0.6 * fftL, max(abs(p.x), abs(p.y)));
  vec2 q = p / fftL;
  float ang = TAUF * (0.45 * q.x + 0.31 * q.y) + 2.0 * sin(TAUF * (0.19 * q.x - 0.37 * q.y) + 0.7);
  vec3 w = max(vec3(cos(ang), cos(ang - TAUF / 3.0), cos(ang + TAUF / 3.0)), 0.0) + 1e-3;
  w = mix(vec3(1.0, 0.0, 0.0), w, ramp); w /= length(w);
  float one = oneCopyFar * smoothstep(550.0 * lodScale, 650.0 * lodScale, length(eye - vWorld)); // #34: Detail distance scales both
  if (one > 0.0) { w = mix(w, vec3(1.0, 0.0, 0.0), one); w /= length(w); if (one >= 1.0) w = vec3(1.0, 0.0, 0.0); }
  vec3 drift = TAUF * vec3(ramp * dot(q, vec2(0.26, -0.24)), dot(q, vec2(0.23, 0.27)), dot(q, vec2(-0.27, 0.21)));
  vec2 offs[3] = vec2[3](vec2(0.0), vec2(0.37, 0.71), vec2(0.83, 0.19));
  float turns[3] = float[3](0.0, 2.1, 4.2);
  vec2 sl = vec2(0.0); vec3 sq = vec3(0.0);
  for (int j = 0; j < 3; j += 1) {
    if (w[j] < 1e-4) continue;
    vec2 uv = (p + half_) / fftL + offs[j] + 0.5 / float(physN);
    vec4 r1 = textureLod(fftR1, uv, lod);
    vec4 r2 = textureLod(fftR2, uv, lod);
    float cs = cos(turns[j] + drift[j]), sn = sin(turns[j] + drift[j]);
    sl += w[j] * vec2(cs * r1.z - sn * r1.w, cs * r2.x - sn * r2.y);
    if (j == 0) sq += w[j] * vec3(r2.z, r2.w, textureLod(fftR3, uv, lod).x);
  }
  sl += vXs.xy; sq += vec3(vXs.zw, vXq);
  float jxx = 1.0 - choppiness * sq.x, jzz = 1.0 - choppiness * sq.y, jxz = -choppiness * sq.z;
  return normalize(vec3(sl.y * jxz - sl.x * jzz, jxx * jzz - jxz * jxz, jxz * sl.x - sl.y * jxx));
}
`;

import { BED_GLSL } from "./seabed.js";
import { currentIsland, ISLAND_VIS_GLSL, ISLAND_PAGE_TYPE, islandBedOnce, SWE_EDGE_GLSL, sandbarBed } from "../physics/island.js";
import { RIPPLE_GLSL } from "../physics/ripples.js";
import { SHIP_WAKE_GLSL } from "../physics/shipFx.js";
import { LIP_ON, LIP_SHAPE_GLSL } from "../physics/breakLip.js";
import { FLIP_FULLMESH_MODE } from "../flip/flipFlags.js";
import { SWELL_LIM_GLSL } from "../physics/swellLimits.js";
import { SHORE_ON, SHORE_DBG, SHORE_COMPS, SHORE_ROT, SHORE_WRAP_L, SHORE_WRAP_GLSL, SHORE_FADE_GLSL, SWELL_SHADE, shorePhase0, shoreFadeGLSL, WRAP_DBG, WRAP_ON } from "../physics/shoreWaves.js";
// The sea fragment shader is already at the 16 texture-unit minimum. The island
// state is sampled here, in the vertex shader, and only when ?island=1, then
// passed down as vCoast. The default ocean declares no extra sampler.
const FFT_ISLAND = typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1";
// 0.13.1 #139: the land is its own static mesh (buildLandMesh, meta.w 7, drawn by view.js with this program) and the sea
// is water only. Before, the sea sheet was also the land: land vertices sat on the bed (plus the swash film) and water
// vertices on the moving sea, so triangles across the waterline stretched with the water corners and the sand painted
// on them moved; on the rocky island the cliff was one band of sea triangles whose foot rode the water. Now:
//  - LAND: rings round the island from the centre down to below the lowest trough (the bed at -2 m), on the analytic bed
//    (islandBed in the shader), never moving; on the rocky island rings on the crown edge, across the face and on its
//    foot, so the cliff is a fixed wall. It runs the sea's own island vertex code with no chop (join 0) and its height
//    put back on the bed, and the sea fragment's own land paint with the cover forced to 1 (view.js): the same sand,
//    rock, wet and damp sand (still from the live solver), shadows, sun and fog. vBedG.y is 1 on it.
//  - SEA: in the land's footprint the sea vertex stands at least 3 cm over the bed, and its fragment is discarded where
//    the solver's water at the pixel (shoreRead in view.js: the one read the wet sand also takes) is under 1 cm. Water
//    meets land in the depth buffer; the land is drawn pushed back a little (polygon offset).
//  - The floor grid, in the main view, sits 0.3 m under the bed wherever the land mesh covers it.
// From under the water (uLandOn 0) the land mesh is not drawn and the sea is as it was (#135). ?land=old: 0.13.0.
export const LAND_NEW = FFT_ISLAND && new URLSearchParams(globalThis.location?.search ?? "").get("land") !== "old";
export const LAND_BOTTOM = -2.0; // the land mesh reaches down to this bed height (m), past the lowest trough
export const LAND_SQ = 0.68; // ... and out to this cube-norm of the solver's half span (the solver is the drawn sea inside it)
// A0: draw the existing SWE η on the reef (D < 2 m, blend 2–6 m). ?refract=0 restores the
// film-only path. ?crestdir=1 colours the water by surface slope direction (bending debug).
// ?circdbg=2 (v32-circle diagnosis): the vertex stage hands view.js the drawn solver's weights in vSwS.
const CIRC_DBG = Math.round(Number(new URLSearchParams(globalThis.location?.search ?? "").get("circdbg")) || 0);
// ?surfgate=old (#41): the wind bands switched on and off per vertex (wF < 0.9999, B.y < 0.004) and each
// train's k its amplitude-weighted mean however little of it there was: the surf gate's stair-steps.
export const SURFGATE_OLD = new URLSearchParams(globalThis.location?.search ?? "").get("surfgate") === "old";
const REFRACT_A0 = FFT_ISLAND && (typeof location === "undefined" || new URLSearchParams(location.search).get("refract") !== "0");
export const CREST_DIR = typeof location !== "undefined" && new URLSearchParams(location.search).get("crestdir") === "1";
// ?hazedbg=surf,aer,wet,rip,sheen,film,fog (or all): shoreline grey-band bisect. Each named layer is
// turned off; unknown names are ignored. With no hazedbg every hazeOff() is false and no shader text changes.
const HAZE_OFF = new Set(typeof location !== "undefined" ? (new URLSearchParams(location.search).get("hazedbg") ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean) : []);
export const hazeOff = (name) => HAZE_OFF.has("all") || HAZE_OFF.has(name);
// The painted shore ring around the sand (the dark damp band, the blobby surf foam and its milky
// aeration skirt) is off for now: it read as a smudge around the island. ?smudge=1 draws it again.
// The sand, the water and the solver's moving swash sheet are not part of it.
export const SHORE_SMUDGE = typeof location !== "undefined" && new URLSearchParams(location.search).get("smudge") === "1";
// 0.12 #113 the plunging breaker (breakLip.js, lipView.js). The breaking crest is drawn by its own mesh; here the
// sea's sheet is only reshaped round it, the vertex's height and nothing else (no physics, no probe, no foam reads it):
// up to the point where a heightfield can no longer follow, the sheet itself is the steepening wave (the crest peaks,
// the face steepens, the trough in front flattens); from there its face is squeezed back to a wall under the breaker's
// skin, which takes over (breakLip.js, lipSea). uLip: the stations of the
// swell's break line, one a half degree round the island (breakLip.js, update()); uLipC: the island's centre (z unused),
// and the radius inside which any of this is looked at (0: off).
const LIP_VERT_DECL = FFT_ISLAND && LIP_ON ? `
uniform highp sampler2D uLip;
uniform vec4 uLipC;
uniform vec3 uLipSun; // (#119) the way to the sun
out float vLipSh;      // (#119) how far in the lip's shadow this vertex is
float gLipSh = 0.0, gLipShade = 0.0;
${LIP_SHAPE_GLSL}
// how far under a standing barrel this vertex is (0..1): the old shore foam is not drawn on the tube's floor
float gLipCover = 0.0;
vec3 lipMoveAt(int q, vec2 p, out float lat, out vec2 nrm, out float rst) {
  q = (q % 720 + 720) % 720;
  vec4 a = texelFetch(uLip, ivec2(q, 0), 0), b = texelFetch(uLip, ivec2(q, 1), 0), c = texelFetch(uLip, ivec2(q, 2), 0), e = texelFetch(uLip, ivec2(q, 3), 0);
  rst = e.y; gLipSh = 0.0;
  vec2 rel = p - (a.xy + a.zw * b.x);
  nrm = a.zw; lat = dot(rel, vec2(-a.w, a.z));
  if (b.w <= 0.0) return vec3(0.0);
  { float xi = dot(rel, a.zw), H = max(b.y, 0.05);
    gLipCover = max(gLipCover, b.w * smoothstep(0.0, 0.15, b.z) * (1.0 - smoothstep(c.w, c.w + 0.4, b.z)) * smoothstep(-0.9 * H, -0.6 * H, xi) * (1.0 - smoothstep(1.2 * H, 1.8 * H, xi))); }
  vec2 mv = lipSea(dot(rel, a.zw), b.y, c.x, lipB(b.y, b.z, e.z, c.w) * b.w);
  { float H = max(b.y, 0.05), xi = dot(rel, a.zw); vec3 Ls = normalize(uLipSun);
    // (only near the lip: nothing further behind the crest or in front of it can be in its shadow)
    if (xi > -0.8 * H && xi < 2.6 * H) { vec2 tip; float ytop, w; lipShadowOf(H, b.z, c.x, c.y, c.w, e.z, b.w, tip, ytop, w);
      if (w > 0.0) gLipSh = w * lipShadeSea(vec2(xi, lipFront(xi, H, c.x, lipB(H, b.z, e.z, c.w) * b.w)), tip, ytop, vec2(dot(Ls.xz, a.zw), Ls.y), H); } }
  return vec3(mv.x * a.z, mv.y, mv.x * a.w);
}
vec3 breakerMove(vec2 p) {
  vec2 d = p - uLipC.xy;
  float r = length(d);
  // (r < 1 mm: the vertex at the exact centre; atan(0, 0) is NaN on ANGLE/Metal and cut a hexagon hole, #140)
  if (uLipC.w <= 0.0 || r > uLipC.w || r < 1e-3) return vec3(0.0);
  float th = atan(d.y, d.x);
  float qf = th / 6.28318531 * 720.0;
  float lat, rst; vec2 nrm;
  lipMoveAt(int(floor(qf + 0.5)), p, lat, nrm, rst);
  // the station whose own section plane (along its heading) holds this vertex: one step along the crest
  float along = dot(vec2(-sin(th), cos(th)), vec2(-nrm.y, nrm.x));
  if (abs(along) > 0.3) qf = floor(qf + 0.5) + clamp(lat / (max(rst, 1.0) * 6.28318531 / 720.0 * along), -60.0, 60.0);
  float q0 = floor(qf);
  vec3 m0 = lipMoveAt(int(q0), p, lat, nrm, rst); float s0 = gLipSh; vec3 m1 = lipMoveAt(int(q0) + 1, p, lat, nrm, rst);
  gLipShade = mix(s0, gLipSh, qf - q0);
  return mix(m0, m1, qf - q0);
}
` : "";
const LIP_VERT_MAIN = FFT_ISLAND && LIP_ON && !(typeof location !== "undefined" && new URLSearchParams(location.search).get("lipsea") === "0") ? `  vLipSh = 0.0;
  if (meta.w < 2.5 && uIsland > 0.5) { vWorld += breakerMove(vWorld.xz); vLipSh = gLipShade; float keep = 1.0 - gLipCover; vFoam *= keep; vBroken *= keep; vRecent *= keep; }
` : (FFT_ISLAND && LIP_ON ? "  vLipSh = 0.0;\n" : "");
// v0.14 #131 step 3 (?flip=1 only: without it this is no source at all). Inside a live FLIP stretch the sea's sheet
// takes the box's own water surface, blended with the ocean's over a margin (flipBoxes.js composes the field and the
// weight): uFlipH is one atlas of up to four stretches' fields, a texel a column of the box: (height of the water
// standing on the bed: the first surface going up, blend weight 0..1, overhang near here 0..1, foam laid here lately).
// uFlipA = world x, z of column (0, 0)'s centre and the heading; uFlipB = 1 / the field's span along the heading and
// along the crest (m), on, cell size; uFlipC = the stretch's rectangle in the atlas (texel centres: u0, v0, du, dv).
// The same program draws the boxes' marching-cubes meshes (uFlipM.x = 1; flipBoxes.js drawSea): xz = world x, z,
// meta = (y, normal x + 4 x how clear of the sheet it stands (0..15), normal z (+4 where the normal points down), 1 in
// the tile). Only what stands clear of the sheet is kept (lip, roof, detached sheets): vFlip.x is its opacity, vFlip.y
// marks the mesh for the fragment stage, vFlip.z is the foam mask.
const FLIP_SEA = FFT_ISLAND && typeof location !== "undefined" && new URLSearchParams(location.search).get("flip") === "1";
export const FLIP_TEX_UNIT = 29;
// (step 7) the thickness step the box packs (flipBoxes.js ?flipthstep=, the same URL flag)
const FLIP_THSTEP = (() => { const v = typeof location !== "undefined" ? Number(new URLSearchParams(location.search).get("flipthstep") ?? 0.15) : 0.15; return Number.isFinite(v) ? Math.max(0.03, Math.min(0.5, v)) : 0.15; })();
// (step 8) the three switches (flipBoxes.js reads the same flags) and the sun for the lip's shadow
const FLIP_Q8 = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams("");
const FLIP_S8 = { shadow: FLIP_Q8.get("flipshadow") !== "0", mouth: FLIP_Q8.get("flipmouth") !== "0", edge: FLIP_Q8.get("flipedge") !== "0", thick: FLIP_Q8.get("flipthick") !== "0" };
// (step 9, Part B) ?flipsmooth: the sheet at the box's height step between a cavity column (the sheet is the face inside
// the tube) and its neighbour with none (a landed curtain's top), which the sheet's own grid, oblique to the box's, draws
// as a sawtooth: 1 (default) a sheet vertex within 2 cells of such a step slides along the field's slope onto the step's
// mid-height line (just on its own side), so the step is one straight wall, and each side keeps its own normal; 2 the
// normals only (the geometry as step 8); 0 = step 8. (Round B1 tore the steep triangles out instead: no mesh draws
// there, the holes showed: dropped.) ?flipsheetcav (default 1): a sheet pixel over a cavity
// column (the tube's back wall, seen through the mouth) takes the cavity colour, as a mesh pixel over it does (step 7/8).
const FLIP_SMOOTH = (() => { const v = Number(FLIP_Q8.get("flipsmooth") ?? 1); return Number.isFinite(v) ? Math.round(Math.max(0, Math.min(2, v))) : 1; })();
const FLIP_SHEETCAV = FLIP_Q8.has("flipsheetcav") ? FLIP_Q8.get("flipsheetcav") !== "0" : FLIP_FULLMESH_MODE === 0;   // (brief 19) off by default with the mesh drawing (flipFlags.js)
// (brief 15, #160) ?flipfullmesh=1 (flipBoxes.js FULLMESH): the box's mesh draws the face under its lip too. The cavity
// colour (vFlipL, the column's lip over its cavity, step 7, and the cavity ray, step 8) is the jet's: on a vertex at or
// below the column's first surface (the face) it drew the face as seen through a lip it is not under (round 15z: the dark
// patch under the lip, its edge the lip's footprint in whole columns), so there it is kept to the vertices that stand
// clear of the first surface, on the same ramp the mesh's own weight uses (0.35 h to 1.1 h)
const FLIP_FULLMESH_V = FLIP_FULLMESH_MODE > 0, FLIP_LIGHTMESH_V = FLIP_FULLMESH_MODE === 2;   // (flipFlags.js)
// (brief 10, #155) ?flipfoamout= m: past a field's ends along the crest (up to m metres), the field's edge row of its foam
// mask (flipBoxes.js compose: there the strongest foam across that row of the box) is carried on, fading out over m, so
// the sea's foam cover (with the box's foam laid past its ends, layFoam) shows over the shallows there too
const FLIP_FOAMOUT = (() => { const v = Number(FLIP_Q8.get("flipfoamout") ?? 0); return Number.isFinite(v) ? Math.max(0, Math.min(30, v)) : 0; })();
const FLIP_SHTOP = (() => { const v = typeof location !== "undefined" ? Number(new URLSearchParams(location.search).get("flipshtop") ?? 0.6) : 0.6; return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0.6; })();
const FLIP_VERT_DECL = FLIP_SEA ? `
uniform highp sampler2D uFlipH;
uniform vec4 uFlipA[4];
uniform vec4 uFlipB[4];
uniform vec4 uFlipC[4];
uniform vec4 uFlipM;
out vec3 vNormalF;
out vec4 vFlip;
out vec3 vFlipL;   // (step 7) a mesh pixel over the barrel's cavity: (cavity 0..1, cavity x the jet's thickness m, the column's shade)
out vec3 vFlipS;   // (step 8) (the sun past the box's lip 0..1, the reflection caught by the lip 0..1, the stretch's weight)
uniform vec3 uFlipSun;   // (step 8) the way to the sun
int gFlipSlot = -1;
float gFlipFirstAt = -1e4;
bool gFlipAux = false;
float gFlipCell = 0.0;
vec2 gFlipUV = vec2(-1.0);   // (step 6) the atlas place of the last flipAt's chosen stretch (flipZ reads it)
float gFlipFoam = 0.0;
float gFlipFoamOut = 0.0;   // (#155) the box's foam carried past a field's ends (fading), for the sheet's whitewater there   // where a box's foam has been laid lately (the sea's foam cover is shown there in the shallows too)
vec4 flipAt(vec2 q) {
  vec4 best = vec4(0.0);
  for (int i = 0; i < 4; i += 1) {
    vec4 A = uFlipA[i], B = uFlipB[i], C = uFlipC[i];
    if (B.z <= 0.0) continue;
    vec2 r = q - A.xy;
    vec2 s = vec2(dot(r, A.zw), dot(r, vec2(-A.w, A.z))) * B.xy;
${FLIP_FOAMOUT > 0 ? `    if (s.x >= 0.0 && s.x <= 1.0 && (s.y < 0.0 || s.y > 1.0)) {   // (#155) past the ends: the edge row's foam mask, fading
      float dz = (s.y < 0.0 ? -s.y : s.y - 1.0) / B.y;
      if (dz < ${FLIP_FOAMOUT.toFixed(2)}) { float fo = textureLod(uFlipH, C.xy + vec2(s.x, clamp(s.y, 0.0, 1.0)) * C.zw, 0.0).w * (1.0 - dz / ${FLIP_FOAMOUT.toFixed(2)}); gFlipFoam = max(gFlipFoam, fo); gFlipFoamOut = max(gFlipFoamOut, fo); }
      continue;
    }
` : ""}    if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) continue;
    vec4 T = textureLod(uFlipH, C.xy + s * C.zw, 0.0);
    gFlipFoam = max(gFlipFoam, T.w);
    if (T.y > best.y) { best = T; gFlipCell = B.w; gFlipUV = C.xy + s * C.zw; gFlipSlot = i; gFlipAux = B.z > 1.5; }
  }
  return best;
}
// (step 6) the field's third channel packs the column's aeration and the barrel's shade (flipBoxes.js compose: a + 16 s,
// 4 bits each), so it is read unfiltered: four texels by hand, decoded, then mixed. -> (aeration, shade), 0..1
// (step 7) and + 256 x the jet's thickness over a cavity (0..7 steps of ${FLIP_THSTEP} m): zw = (cavity 0..1, cavity x thickness m)
vec4 flipDec(ivec2 t) {
  float k = texelFetch(uFlipH, t, 0).z; k = floor((k < 0.0 ? -1.0 - k : k) + 0.5); float L = floor(k / 256.0); k -= 256.0 * L; float sh = floor(k / 16.0);
  return vec4(vec2(k - 16.0 * sh, sh) / 15.0, step(0.5, L), L * ${FLIP_THSTEP.toFixed(4)});
}
// (step 8) the second field (flipBoxes.js AUX: texels 128 on of the slot): filtered at the chosen place -> (soft cavity,
// underside y, top y, soft cavity x thickness); and nearest at any point of the chosen stretch (0 outside it)
vec4 flipAux() { return gFlipAux && gFlipUV.x >= 0.0 ? textureLod(uFlipH, gFlipUV + vec2(0.5, 0.0), 0.0) : vec4(0.0, -1e4, -1e4, 0.0); }
vec4 flipAuxAt(vec2 q) {
  if (gFlipSlot < 0 || !gFlipAux) return vec4(0.0, -1e4, -1e4, 0.0);
  vec4 A = uFlipA[gFlipSlot], B = uFlipB[gFlipSlot], C = uFlipC[gFlipSlot];
  vec2 r = q - A.xy;
  vec2 s = vec2(dot(r, A.zw), dot(r, vec2(-A.w, A.z))) * B.xy;
  if (s.x < 0.0 || s.y < 0.0 || s.x > 1.0 || s.y > 1.0) return vec4(0.0, -1e4, -1e4, 0.0);
  ivec2 sz = textureSize(uFlipH, 0);
  ivec2 t = ivec2(floor((C.xy + s * C.zw) * vec2(sz)));
  gFlipFirstAt = texelFetch(uFlipH, t, 0).x;   // (the first field's first surface there)
  return texelFetch(uFlipH, t + ivec2(sz.x / 2, 0), 0);
}
// (step 8, the box edge) the cavity along the view, not straight down: from a mesh point, along the refracted view ray in
// 0.1 m steps (2 m at most), the path to where the ray first stands in a column's cavity air (over its first surface,
// under the lip's underside). -1: the ray goes down into the water under it first, or meets no cavity.
float flipCavRay(vec3 o, vec3 d) {
  for (int j = 0; j < 20; j += 1) {
    float t = 0.05 + 0.1 * float(j);
    vec3 q = o + d * t;
    vec4 X = flipAuxAt(q.xz);
    if (X.x > 0.3 && q.y > gFlipFirstAt && q.y < X.y) return t;
    if (q.y < gFlipFirstAt) break;
  }
  return -1.0;
}
// (step 8) how much of the box's own lip a ray from o along d (unit) crosses: 10 steps of 0.3 m from 0.15 m on; the lip
// is where a column's underside < y < its top (its cavity weight). -> 0..1
float flipLipHit(vec3 o, vec3 d) {
  float hit = 0.0;
  for (int j = 0; j < 10; j += 1) {
    vec3 q = o + d * (0.15 + 0.3 * float(j));
    vec4 X = flipAuxAt(q.xz);
    if (q.y > X.y && q.y < X.z) hit = max(hit, clamp(X.x * 2.0, 0.0, 1.0));
  }
  return hit;
}
vec4 flipZ() {
  if (gFlipUV.x < 0.0) return vec4(0.0);
  ivec2 sz = textureSize(uFlipH, 0);
  vec2 q = gFlipUV * vec2(sz) - 0.5, q0 = floor(q), f = q - q0;
  ivec2 a = clamp(ivec2(q0), ivec2(0), sz - 1), b = clamp(ivec2(q0) + 1, ivec2(0), sz - 1);
  return mix(mix(flipDec(a), flipDec(ivec2(b.x, a.y)), f.x), mix(flipDec(ivec2(a.x, b.y)), flipDec(b), f.x), f.y);
}
// (brief 19, ?flipfullmesh=2) how much of the chosen place lies in the box's mesh region (flipBoxes.js meshMask: the third
// channel's sign), filtered over the four texels as flipZ
float flipMeshAt() {
  if (gFlipUV.x < 0.0) return 0.0;
  ivec2 sz = textureSize(uFlipH, 0);
  vec2 q = gFlipUV * vec2(sz) - 0.5, q0 = floor(q), f = q - q0;
  ivec2 a = clamp(ivec2(q0), ivec2(0), sz - 1), b = clamp(ivec2(q0) + 1, ivec2(0), sz - 1);
  float m00 = step(texelFetch(uFlipH, a, 0).z, -0.5), m10 = step(texelFetch(uFlipH, ivec2(b.x, a.y), 0).z, -0.5);
  float m01 = step(texelFetch(uFlipH, ivec2(a.x, b.y), 0).z, -0.5), m11 = step(texelFetch(uFlipH, b, 0).z, -0.5);
  return mix(mix(m00, m10, f.x), mix(m01, m11, f.x), f.y);
}
` : "";
const FLIP_VERT_MAIN = FLIP_SEA ? `  vFlip = vec4(0.0); vFlipL = vec3(0.0); vFlipS = vec3(1.0, 0.0, 0.0);
  if (uFlipM.x > 0.5) {
    // a box's mesh: the sea's fields at its x, z, its own place and normal
    // (step 4) Closed ends: no opacity fade. In the blend margin the vertex is drawn toward the blended sheet by
    // (1 - weight), so the curl shrinks into the sheet (the sea's own height and normal at p are in vWorld, vNormal here).
    // vFlip.x: 0 only on the rim that lies on the sheet; vFlip.y: 1 + the vertex's aeration (0..1).
    float seaY = vWorld.y; vec3 seaN = vNormal;
    gFlipUV = vec2(-1.0);
    vec4 T = flipAt(p);
    vec4 zF = flipZ();
    vFlipL = vec3(zF.z, zF.w, zF.y) * T.y;

    float qR = floor((meta.z + 2.0) / 8.0);          // aeration, 0..15
    float mz = meta.z - 8.0 * qR;
    float sN = mz > 2.0 ? -1.0 : 1.0;
    float qA = floor((meta.y + 2.0) / 4.0);          // how clear of the sheet the vertex stands, 0..15 (flipBoxes.js useSnap)
    vec2 nH = vec2(meta.y - 4.0 * qA, mz - (sN < 0.0 ? 4.0 : 0.0));
    float yM = mix(mix(seaY, T.x, T.y), meta.x, T.y);
    vWorld = vec3(p.x, yM, p.y);
    vNormal = normalize(mix(seaN, vec3(nH.x, sN * sqrt(max(1.0 - dot(nH, nH), 0.0)), nH.y), T.y) + vec3(0.0, 1e-4, 0.0));
    vSea.w = 0.0;
    vSurfY = yM;
    vFlipS.z = T.y;
${FLIP_S8.shadow && FLIP_S8.thick ? "    if (gFlipAux && uFlipSun.y > 0.02) vFlipS.x = 1.0 - T.y * flipLipHit(vWorld, normalize(uFlipSun));   // (step 8) the lip's shadow\n" : ""}${FLIP_S8.edge && FLIP_S8.thick ? `    if (gFlipAux${FLIP_FULLMESH_V ? " && meta.x - T.x > 0.35 * gFlipCell" : ""}) {   // (brief 15: under flipfullmesh not on the face, where its result is not used) (step 8) the cavity along the refracted view ray (flipCavRay), not the column straight down
      vec3 Vv = normalize(eye - vWorld), nn = dot(vNormal, Vv) < 0.0 ? -vNormal : vNormal;
      float cL = flipCavRay(vWorld, refract(-Vv, nn, 1.0 / 1.33));
      // (round 5) where the ray finds none (a thin gap under the lip that a 0.1 m step jumps over), the column's own
      // cavity straight down (step 7) stands
      if (cL >= 0.0) vFlipL.xy = vec2(1.0, cL) * T.y;
    }
` : ""}${FLIP_FULLMESH_V ? "    vFlipL *= smoothstep(0.35 * gFlipCell, 1.1 * gFlipCell, meta.x - T.x);   // (brief 15) the cavity colour on the jet only, not the face\n" : ""}
    // (step 6, brief item 2) the barrel's shade on the jet: full on its down-facing underside; its other faces over the
    // cavity take ?flipshtop= of it (0.6, round 3): the sea's colour for a mesh pixel is a column of water from its height
    // down to the sand, but a thin lip over the barrel shows the dark cavity behind it, not the bed
    float nYm = sN * sqrt(max(1.0 - dot(nH, nH), 0.0));
    vFlip = vec4(clamp(qA / 4.0, 0.0, 1.0) * step(0.004, T.y), 1.0 + qR / 15.0, gFlipFoam, T.y * zF.y * mix(${FLIP_SHTOP.toFixed(3)}, 1.0, 1.0 - smoothstep(-0.6, -0.05, nYm)));
  } else if (meta.w < 2.5 && uIsland > 0.5) {
    gFlipUV = vec2(-1.0);
    vec4 T = flipAt(vWorld.xz);
    vec4 zF = flipZ();
    vFlip.z = gFlipFoam;
${FLIP_FOAMOUT > 0 ? "    vFlip.x = 0.12 * gFlipFoamOut;   // (#155) past the box's ends: its whitewater carried on, fading (the sea's own sheet there)\n" : ""}    if (T.y > 0.0) {
      float e = max(gFlipCell, 0.5 * spacing);
      vec2 uv0 = gFlipUV; int sl0 = gFlipSlot; bool ax0 = gFlipAux;
      vec4 a = flipAt(vWorld.xz - vec2(e, 0.0)), b = flipAt(vWorld.xz + vec2(e, 0.0));
      vec4 c2 = flipAt(vWorld.xz - vec2(0.0, e)), d2 = flipAt(vWorld.xz + vec2(0.0, e));
      gFlipUV = uv0; gFlipSlot = sl0; gFlipAux = ax0;   // (step 9) the vertex's own column again for flipAux
      float hL = a.y > 0.0 ? a.x : T.x, hR = b.y > 0.0 ? b.x : T.x, hB = c2.y > 0.0 ? c2.x : T.x, hF = d2.y > 0.0 ? d2.x : T.x;
${FLIP_SMOOTH === 1 ? `      {   // (step 9) onto the step's mid-height line along the slope (uphill = +), in e / 2 steps, at most 2 e
        float hMn = min(min(min(hL, hR), min(hB, hF)), T.x), hMx = max(max(max(hL, hR), max(hB, hF)), T.x);
        vec2 gD = vec2(hR - hL, hF - hB);
        if (hMx - hMn > 0.5 + 1.5 * e && dot(gD, gD) > 1e-8) {
          gD = normalize(gD); float hM = 0.5 * (hMn + hMx); bool hi = T.x > hM;
          float sP = 0.0, hP = T.x, sH = 1e4;
          for (int k = 1; k <= 4; k += 1) {
            float sq = (hi ? -0.5 : 0.5) * e * float(k);
            vec4 Q = flipAt(vWorld.xz + gD * sq);
            float hq = Q.y > 0.0 ? Q.x : T.x;
            if ((hq - hM) * (hP - hM) <= 0.0) { sH = mix(sP, sq, clamp((hM - hP) / (hq - hP + (hq >= hP ? 1e-6 : -1e-6)), 0.0, 1.0)); break; }
            sP = sq; hP = hq;
          }
          gFlipUV = uv0; gFlipSlot = sl0; gFlipAux = ax0;
          if (sH < 1e3) {
            float s2 = sH + (hi ? 0.02 : -0.02);
            vec4 Q = flipAt(vWorld.xz + gD * s2);
            if (Q.y > 0.0) { vWorld.xz += gD * s2; T = Q; } else { gFlipUV = uv0; gFlipSlot = sl0; gFlipAux = ax0; }
          }
        }
      }
` : ""}${FLIP_SMOOTH >= 1 ? "      { float J = 0.5 + 1.5 * e; hL = clamp(hL, T.x - J, T.x + J); hR = clamp(hR, T.x - J, T.x + J); hB = clamp(hB, T.x - J, T.x + J); hF = clamp(hF, T.x - J, T.x + J); }   // (step 9) each side of a step keeps its own normal\n" : ""}${FLIP_SHEETCAV ? "      float cavW = gFlipAux ? smoothstep(0.3, 0.6, flipAux().x) : 0.0;\n" : ""}
      vec3 nB = normalize(vec3(hL - hR, 2.0 * e, hB - hF));
      vWorld.y = mix(vWorld.y, T.x, T.y);
      vNormal = normalize(mix(vNormal, nB, T.y));
      vSea.w *= 1.0 - T.y;
      vFlip.x = zF.x * T.y;   // (step 4) the column's aeration: whitewater on the sheet
      vFlip.w = zF.y * T.y;   // (step 6) the barrel's shade on the face under the box's own lip
      vFlipS.z = T.y;${FLIP_LIGHTMESH_V ? " vFlipS.z *= flipMeshAt();   // (brief 19) the sheet gives way to the mesh in its region only" : ""}
${FLIP_SHEETCAV && FLIP_S8.thick ? "      vFlipL = vec3(cavW, cavW * 3.0, zF.y) * T.y;   // (step 9) the tube's back wall: the cavity colour (the wave body's own water, in the lip's shade)\n" : ""}${FLIP_S8.shadow && FLIP_S8.thick ? "      if (gFlipAux && uFlipSun.y > 0.02) vFlipS.x = 1.0 - T.y * flipLipHit(vWorld, normalize(uFlipSun));   // (step 8) the lip's shadow on the cavity's floor and back wall\n" : ""}${FLIP_S8.mouth && FLIP_S8.thick ? `      // (step 8) the mouth: the face under the lip mirrors the lip's underside (water), not the sky
      if (gFlipAux) { vec3 Rr = reflect(-normalize(eye - vWorld), vNormal); if (Rr.y > 0.02) vFlipS.y = T.y * flipLipHit(vWorld, Rr); }
` : ""}
    }
  }
  vNormalF = vNormal;
` : "";
const ISLAND_VERT_DECL = FFT_ISLAND ? `
uniform float uIsland;
uniform vec2 uFloorMain; // (#130) x: 1 for the main view's floor-grid draw, 0 for the scene pass; y: ?floorlift= metres (main view only)
uniform vec2 uMapOrigin;
uniform float uMapSpan;
uniform float uHm;
uniform float uAtlasH;
uniform float uAtlasW;
uniform float uR2;
uniform float uDLo;
uniform float uDHi;
uniform float uSweN;
uniform vec2 uSweOrigin;
uniform float uSweSpan;
uniform float uHs;
uniform highp sampler2D coastState; // highp: the fragment stage reads it too (view.js, sweSmooth), and the two must agree
${LAND_NEW ? "uniform float uLandOn; // (#139) 1 in the main view with the eye above the water: the land mesh is drawn, the sea is water only\nconst float LAND_BOTTOM_F = " + LAND_BOTTOM.toFixed(2) + ";\n" : ""}out vec4 vCoast;
out vec2 vBedG;
out float vFloorGrid;
out float vEta;
out float vWet;
// islandBed (the physics bed) and islandFloorV (the drawn bank) come from
// ISLAND_VIS_GLSL in island.js, included after BED_GLSL below. The heightmap is
// only the shadow; a texel step there was a stair in the waterline and a flat
// decal wherever the sample missed the mound.
// Shallow-water state sits under the heightmap in the same atlas.
// h, wetness, and 1 when this point is inside the solver grid.
// textureLod: a vertex-shader texture() has no derivatives. On a Mac that
// fetch is undefined and came back huge, which is what shot the sheet up.
// Manual bilinear. The atlas is nearest on a Mac without float-linear,
// and a nearest film cell was a square of foam and a stair in the damp band.
vec3 sweCell(ivec2 c) {
  if (c.x < 0 || c.y < 0 || float(c.x) > uSweN - 1.0 || float(c.y) > uSweN - 1.0) return vec3(0.0);
  vec2 uv = vec2((float(c.x) + 1.0) / max(uAtlasW, 1.0), (uHm + float(c.y) + 1.0) / max(uAtlasH, 1.0));
  vec4 s = textureLod(coastState, uv, 0.0);
  // Finite, whatever the solver holds: a NaN fails both tests and reads as dry, an
  // infinity as the 1 km limit, so the bilinear mix below can never make a NaN of them.
  float h = s.r > 0.0 ? (s.r < 1.0e3 ? s.r : 1.0e3) : 0.0;
  float wt = s.a > 0.0 ? (s.a < 1.0 ? s.a : 1.0) : 0.0;
  return vec3(h, wt, 1.0);
}
vec3 sweBlur(vec2 world) {
  vec2 g = (world - uSweOrigin) / max(uSweSpan, 1.0) * uSweN - 0.5;
  vec2 f = fract(g);
  f = f * f * (3.0 - 2.0 * f);
  ivec2 i0 = ivec2(floor(g));
  vec3 a = sweCell(i0);
  vec3 b = sweCell(i0 + ivec2(1, 0));
  vec3 c = sweCell(i0 + ivec2(0, 1));
  vec3 d = sweCell(i0 + ivec2(1, 1));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
${SHORE_ON ? `// The solver's depth in the cell nearest a point (the surf's taps, below).
float sweNear(vec2 world) { return sweCell(ivec2(floor((world - uSweOrigin) / max(uSweSpan, 1.0) * uSweN))).x; }
` : ""}// Shadow lives in the heightmap (.g), the top rows of the atlas. The rows
// under that are the shallow-water state. A tap one texel past the heightmap
// reads a water column (tens of metres, or a NaN once a wet cell blew up)
// and that value was written out as a varying. On the Mac a NaN varying
// tears the triangle off the surface.
float coastShadow(vec2 p) {
  vec2 uv = (p - uMapOrigin) / uMapSpan;
  if (uv.x <= 0.0 || uv.y <= 0.0 || uv.x >= 1.0 || uv.y >= 1.0) return 1.0;
  float inset = 0.5 / max(uAtlasW, 1.0);
  float yMax = (uHm - 0.5) / max(uAtlasH, 1.0);
  float xMax = (uHm - 0.5) / max(uAtlasW, 1.0);
  vec2 a = vec2(clamp((uv.x * (uHm - 1.0) + 0.5) / uAtlasW, inset, xMax), clamp((uv.y * (uHm - 1.0) + 0.5) / uAtlasH, inset, yMax));
  return clamp(textureLod(coastState, a, 0.0).g, 0.0, 1.0);
}` : "";
// The rocky island's cliff (island.js) drops 2.8-4 m over 0.7-1.6 m of run, inside one mesh cell. On
// the plain grid each vertex landed on the crown or the bench by chance, so the face was a staircase of
// slanted triangles (curtain drips and teeth along its foot). Here a vertex within about a cell of the
// cliff is slid along its ray onto the nearer of the two rings, the crown edge (Rberm, uIsA.x) or the
// cliff foot (Rshore, uIsA.y): every triangle across the cliff then runs from the top ring to the foot
// ring, a clean wall. rockXZ fades the chop's sideways shift to 0 over the bench next to the foot, so a
// foot vertex is not pushed back up the face. Built into the rocky page's shader only: on the other types
// rockXZ is the constant 1 and nothing of this is in the program.
const ROCKY_PAGE = ISLAND_PAGE_TYPE === "rocky";
// Issue #10: ?crowngrey=old keeps the beach and reef floor grid at the bed on dry land (grey polygons on the crown).
const CROWNGREY_OLD = new URLSearchParams(globalThis.location?.search ?? "").get("crowngrey") === "old";
// The beach page's surf reads the swell's depth-limited height (view.js, surfLine): its own varying.
const BEACH_SURF = SHORE_ON && ISLAND_PAGE_TYPE === "beach";
// 0.10 #95: the swell's wave count is blended between its two arrivals (by their amplitudes), not switched where one passes a quarter of the other: the switch was a straight seam across the surf's
// per-wave pattern. ?surffoam=old: the switch.
const SURF10_V = BEACH_SURF && new URLSearchParams(globalThis.location?.search ?? "").get("surffoam") !== "old";
// ?seamdbg=1..11 (beach page only; compiled out otherwise): see SEAM_DBG_V below and view.js.
const SEAM_DBG = BEACH_SURF ? Math.max(0, Math.min(11, Math.round(Number(new URLSearchParams(globalThis.location?.search ?? "").get("seamdbg")) || 0))) : 0;
const ROCKY_SNAP_GLSL = !ROCKY_PAGE ? "  const float rockXZ = 1.0;\n" : `  float rockXZ = 1.0;
  {
    vec2 rel = p - uIslandC;
    float rw = length(rel);
    float th = rw < 1e-3 ? 0.0 : atan(rel.y, rel.x); // (#140: atan(0, 0) at the centre)
    float kL = max(1.0 + 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4), 0.75);
    float r = rw / kL;
    float hS = 1.06 * spacing / kL;
    if (${LAND_NEW ? "meta.w < 6.5 && " : ""}rw > 1e-3 && r > uIsA.x - hS && r < uIsA.y + hS) {
      r = r < 0.5 * (uIsA.x + uIsA.y) ? uIsA.x : uIsA.y;
      p = uIslandC + rel * (r * kL / rw);
    }
    rockXZ = smoothstep(uIsA.y, uIsA.y + 2.0 + 2.0 * spacing / kL, r);
  }
`;
const ISLAND_VERT_MAIN = FFT_ISLAND ? `
  vCoast = vec4(-depth, 0.0, 1.0, 0.0);
  vBedG = vec2(0.0);
  vFloorGrid = meta.w > 5.5${LAND_NEW ? " && meta.w < 6.5" : ""} ? 1.0 : 0.0;
  vEta = 0.0;
  vWet = 0.0;
${SHORE_ON ? "  vSwS = vec3(0.0);\n" : ""}  // Wave height first, before any coast fetch. The fetch is what was
  // corrupting this value on the Mac.
  float yWave0 = vWorld.y;
  vec2 xzWave = vWorld.xz;
  float shad = 1.0;
  // Analytic bed, not the heightmap. The map sample was a flat 0 wherever
  // the float texture missed, so the fragment painted a disc on the live
  // waves and the outer contour stepped with the mesh.
  float yBed = islandBed(p);
  float D = max(0.0, -yBed);
  float tw = clamp((D - uDLo) / 10.0, 0.0, 1.0);
  float sw = tw * tw * (3.0 - 2.0 * tw);
  vec2 uvH = (p - uMapOrigin) / uMapSpan;
  float edge = smoothstep(0.0, 0.08, min(min(uvH.x, 1.0 - uvH.x), min(uvH.y, 1.0 - uvH.y)));
  float wI = (uvH.x > 0.0 && uvH.x < 1.0 && uvH.y > 0.0 && uvH.y < 1.0) ? (1.0 - sw) * edge : 0.0;
  // meta.w 2 is the wall top. It stays the wave at the cut, the same height
  // the surface edge already has. Sampling the atlas there is what pulled
  // the side faces up into wedges.
  if (meta.w < 1.5${LAND_NEW ? " || meta.w > 6.5" : ""}) {
${LAND_NEW ? "    // (#139) the land mesh (meta.w 7): no chop, so it stays on its own x, z\n    float notLand = meta.w > 6.5 ? 0.0 : 1.0;\n" : "    const float notLand = 1.0;\n"}    // Ease the chop to zero across the waterline. A hard hold tore a gap
    // between the FFT surface and the sheet.
    float join = notLand * smoothstep(0.02, 0.7, D);
    vec2 xz = mix(p, xzWave, join * rockXZ);
    yBed = islandBed(xz);
    D = max(0.0, -yBed);
    join = notLand * smoothstep(0.02, 0.7, D);
    xz = mix(p, xzWave, join * rockXZ);
    yBed = islandBed(xz);
    float yWave = yWave0 * join;
    float cap = max(uR2, 0.15);
    float film = 0.0;
    vec3 sws = vec3(0.0);
    // A0: sample the solver across its domain (full weight D < uDLo, blend to uDHi),
    // not only the 0.7 m film strip. ?refract=0 keeps the old film-only path.
    bool wantSwe = ${REFRACT_A0 ? "true" : "false"} || (yBed > -0.7 && yBed < cap + 0.08);
    if (wantSwe && (D < uDHi + 0.5 || (yBed > -0.7 && yBed < cap + 0.08))) {
      sws = sweBlur(xz);
    }
    // The drawn solver surface never stands higher above still water than the solver's own
    // physics allows: its crest cap on the shelf (0.45 D, D <= uDHi) or the run-up limit,
    // plus the sea state and a metre of margin (4.8 m at 12 m/s). It does not bind on a
    // healthy solver. It is what keeps a blown-up cell (1e24 m after a backwards first step,
    // before the frame clock was fixed) on the sea instead of a column into the sky.
    float sweTop = max(0.45 * uDHi, uR2) + uHs + 1.0;
    float sweH = (sws.z > 0.5) ? min(max(sws.x, 0.0), max(0.0, sweTop - yBed)) : 0.0;
    float sweOk = (sws.z > 0.5) ? 1.0 : 0.0;
    if (yBed > -0.7 && yBed < cap + 0.08) {
      film = sweOk * sweH;
      if (yBed > cap) film = 0.0;
      vWet = yBed > cap ? 0.0 : sws.y;
${hazeOff("film") ? "      film = 0.0; vWet = 0.0; // ?hazedbg=film\n" : ""}      shad = coastShadow(xz);
    }
    float ySea = max(yWave, yBed + 0.02);
    float ySheet = yBed + min(film, max(0.0, cap - yBed));
    float tS = clamp((D - uDLo) / max(uDHi - uDLo, 0.01), 0.0, 1.0);
    // A0b: the solver grid is a square that ends in ~1.6 m of water on the reef flat, where
    // the depth weight is still 1, so the square printed through as straight seams. Fade the
    // drawn SWE to 0 on a circle well inside the square (0.80 -> 0.96 of the half span): the
    // swash and the inner flat keep the solver, the rim of the grid is the FFT sea again.
    // (#41: not a circle any more; island.js, sweEdgeW.)
    float wDs = 1.0 - tS * tS * (3.0 - 2.0 * tS);
    float sweEdge = sweEdgeW(xz - (uSweOrigin + 0.5 * uSweSpan), 0.5 * uSweSpan, wDs);
    float sweWgt = ${REFRACT_A0 ? "sweOk * sweEdge * wDs" : "0.0"};
${CIRC_DBG === 2 ? "    vSwS = vec3(sweEdge, sweWgt, 1.0 - tS * tS * (3.0 - 2.0 * tS)); // (?circdbg=2)\n" : ""}    float yReef = mix(ySea, yBed + sweH, sweWgt);
    // Through the waterline the capped sheet becomes the reef (SWE) / FFT blend. No step.
    float y = mix(ySheet, ${REFRACT_A0 ? "yReef" : "ySea"}, smoothstep(-0.06, 0.4, D));
    // (x, height, z). vec3(xz, y) is (x, z, height) and stood the sheet on end.
    vWorld = vec3(xz.x, y, xz.y);
    // Waterline level for the painted shore (sand cover, damp, surf band): the live free
    // surface measured from still water, with the dry bed taken out. In the water it is η.
    // On the beach face the sheet lies on the bed (y = yBed + film), which is not a water
    // level, so there it is the film thickness alone: 0 on dry sand, a bore's depth under a
    // bore. Still sea: 0 on both sides of the waterline, so the shore is the still-water
    // contour. Done per vertex: across a triangle that straddles the waterline both ends
    // are 0, where an interpolated y minus an interpolated bed would not be.
    vEta = y - max(yBed, 0.0);
    vCoast = vec4(yBed, wI, shad, film);
    // Rocky: 1 where this vertex is the rock itself (out of the water, on the bed), so the land paint
    // covers the whole cliff face between the top ring and the water at its foot (view.js).
${ROCKY_PAGE ? "    vBedG.x = (yBed > 0.0 && yBed + 0.02 >= yWave) ? 1.0 : 0.0;\n" : ""}    // A0: on the reef, tilt the vertex normal to the SWE surface so bent crests shade.
    // A0b: central differences over 3 m of the solver's own surface (bed + h). The one-sided
    // 1 m step against the blended y picked up cell-scale steps and drew the reef in blotches.
    float nS = notLand * sweWgt * smoothstep(-0.06, 0.4, D);
    if (nS > 0.02) {
      float eS = 1.5;
      vec3 sxp = sweBlur(xz + vec2(eS, 0.0));
      vec3 sxm = sweBlur(xz - vec2(eS, 0.0));
      vec3 szp = sweBlur(xz + vec2(0.0, eS));
      vec3 szm = sweBlur(xz - vec2(0.0, eS));
      float okN = step(3.5, sxp.z + sxm.z + szp.z + szm.z);
      // The same bound as the drawn height, on each tap.
      float bxp = islandBed(xz + vec2(eS, 0.0)), bxm = islandBed(xz - vec2(eS, 0.0));
      float bzp = islandBed(xz + vec2(0.0, eS)), bzm = islandBed(xz - vec2(0.0, eS));
      float gx = (bxp + min(sxp.x, max(0.0, sweTop - bxp))) - (bxm + min(sxm.x, max(0.0, sweTop - bxm)));
      float gz = (bzp + min(szp.x, max(0.0, sweTop - bzp))) - (bzm + min(szm.x, max(0.0, sweTop - bzm)));
      vec3 nSwe = normalize(vec3(-gx, 2.0 * eS, -gz));
      vNormal = normalize(mix(vNormal, nSwe, clamp(nS * okN, 0.0, 1.0)));
${ISLAND_PAGE_TYPE === "reef" ? `      // Issue #6: soften a reef-flat bore's face. The solver carries the bore as a shock, a ~0.5 m
      // step over one or two 0.35 m cells, and the mesh drew that as a vertical ledge; seen from
      // seaward it hid the thin water behind it and read as a sandy step. Where the solver's surface
      // is steep (over 4 cm a metre), the drawn height eases halfway to the mean of the four taps
      // above (1.5 m either side): the jump keeps its height and the foam, but its face spreads over
      // ~3 m instead of ~0.7. It never goes under the bed, and the fragment's waterline (vEta) and
      // cover follow the softened surface. Reef page only: the beach's surf reads the raw solver.
      {
        float eC = yBed + sweH;
        float eM = 0.25 * ((bxp + min(sxp.x, max(0.0, sweTop - bxp))) + (bxm + min(sxm.x, max(0.0, sweTop - bxm)))
                         + (bzp + min(szp.x, max(0.0, sweTop - bzp))) + (bzm + min(szm.x, max(0.0, sweTop - bzm))));
        float kF = 0.5 * clamp(nS * okN, 0.0, 1.0) * smoothstep(0.04, 0.16, length(vec2(gx, gz)) / (2.0 * eS));
        y = max(y + kF * (eM - eC), min(y, yBed + 0.02));
        vWorld.y = y;
        vEta = y - max(yBed, 0.0);
      }
` : ""}${SHORE_ON ? `      // The surf's read of the solver's water (view.js, surf). x: how steeply its surface falls
      // toward the shore here, the face of a bore running in. y: the same face found up to
      // 11 m further in, counted for less the further it is: a bore that is there now passed here
      // one to four seconds ago, and this is the foam it left. z: the weight of the solver's water.
      // The surf only reads it in under 1.7 m of water.
      if (D < 1.8) { vec2 bg = vec2(bxp - bxm, bzp - bzm);
        float bl = max(length(bg), 1e-4);
        vec2 dS = bg / bl;
        float bs = bl / (2.0 * eS);
        // (the solver's nearest cell, 0.35 m: one fetch a tap, and the 4 m stretches smooth it)
        float t0 = sweNear(xz + dS) + bs, t1 = sweNear(xz + 3.0 * dS) + 3.0 * bs, t2 = sweNear(xz + 5.0 * dS) + 5.0 * bs;
        float t3 = sweNear(xz + 7.0 * dS) + 7.0 * bs, t4 = sweNear(xz + 9.0 * dS) + 9.0 * bs, t5 = sweNear(xz + 11.0 * dS) + 11.0 * bs;
        // A face counts by its steepness against the depth: a 10 cm bore is surf in ankle-deep
        // water, and the smooth face of an unbroken wave in a metre of it is not. Each is looked
        // for over 4 m, and the stretches overlap, so the foam has no gaps.
        float f0 = 0.08 * max(D, 0.25), f1 = 2.0 * f0;
        float tr = max(max(0.9 * smoothstep(f0, f1, 0.25 * (t0 - t2)), 0.7 * smoothstep(f0, f1, 0.25 * (t1 - t3))),
                       max(0.5 * smoothstep(f0, f1, 0.25 * (t2 - t4)), 0.32 * smoothstep(f0, f1, 0.25 * (t3 - t5))));
        // Past TILE_THIN_D1 from the camera the mesh is drawn at half density (2 m), and a face
        // read over 3 m comes out in saw-teeth on it: there it is read over 6 m, as the drop it
        // would show over 3.
        float fN = -dot(vec2(gx, gz), dS) / (2.0 * eS);
        float fW = ((sweNear(xz - 3.0 * dS) - 3.0 * bs) - t1) / 3.0;
        float fF = mix(fN, fW, tileThin * smoothstep(TILE_THIN_D0 * lodScale, TILE_THIN_D1 * lodScale, length(eye.xz - p)));
${CIRC_DBG === 2 ? "        }" : "        vSwS = clamp(nS * okN, 0.0, 1.0) * vec3(fF, tr, 1.0); }"}
` : ""}    }
    // Smooth onto the bed normal through the waterline. A hard yBed test
    // switched the normal per vertex and drew the mesh along the join.
    float nK = ${LAND_NEW ? "notLand < 0.5 ? 1.0 : " : ""}smoothstep(-0.4, -0.02, yBed) * (1.0 - join);
    if (nK > 0.001) {
      float eN = 1.6;
      float bx = islandBed(xz + vec2(eN, 0.0)) - islandBed(xz - vec2(eN, 0.0));
      float bz = islandBed(xz + vec2(0.0, eN)) - islandBed(xz - vec2(0.0, eN));
      vec3 nBed = normalize(vec3(-bx, 2.0 * eN, -bz));
      vNormal = normalize(mix(vNormal, nBed, clamp(nK, 0.0, 1.0)));
      vSea.w *= 1.0 - clamp(nK, 0.0, 1.0);
    }
${LAND_NEW ? `    // (#139) the land mesh lies on the bed, whatever the water does (vEta above keeps the live water level for the paint);
    // the sea, in the land's footprint, stands at least 3 cm over it (where it is drier than 1 cm the fragment drops it)
    if (notLand < 0.5) { vWorld.y = yBed; vBedG.y = 1.0; }
    else if (uLandOn > 0.5 && yBed > LAND_BOTTOM_F) vWorld.y = max(vWorld.y, yBed + 0.03);
` : ""}  } else if (meta.w > 5.5) {
    // Floor grid. The drawn bank is the physics bed through the visual map
    // (islandFloorV): real height in the shallows; squeezed onto the drawn 38%
    // floor only when the whole wall is on the shelf, the real bed otherwise.
    // A slope that has not reached the shelf inside the box stays a slope.
    // Under the free surface at the waterline.
    // (#41) The spur-and-groove fades out of the drawn floor as its 7.5 m spacing nears a pixel (about
    // 0.36 m to 0.73 m a pixel, 350 m to 700 m away): a comb at the 1000 m sea's distance otherwise.
    gSpurK = 1.0 - smoothstep(350.0, 700.0, length(eye - vec3(p.x, 0.0, p.y)));
    vWorld.y = islandFloorV(p);
    // Rocky: above the water the land is the surface mesh. The floor's cliff runs only 7-10 cm behind
    // that face, and at 150 m+ the two fought in the depth buffer (pale floor triangles on the rock).
    // Its dry part is kept under the sea instead, out of sight under the crown.
${ROCKY_PAGE ? (LAND_NEW ? `    // (#139) and in the main view 0.3 m under the bed wherever the land mesh covers it
    vWorld.y = min(vWorld.y, -0.35) - uFloorMain.x * 0.3 * smoothstep(LAND_BOTTOM_F - 0.3, LAND_BOTTOM_F, vWorld.y);
` : "    vWorld.y = min(vWorld.y, -0.35);\n") : ""}${!ROCKY_PAGE ? `    const float FLOOR_MAIN_DROP = 0.3;
    // Issue #10: on the beach and reef pages the floor grid's dry part lay on the bed too, the same
    // height as the land sheet (the surface mesh, drawn on the bed above the water) but on its own,
    // coarser triangles: across the crown's relief one mesh's chords stood a few centimetres above the
    // other's, and where the floor's won the depth test it showed through as flat grey polygons (1-3 m,
    // straight edges; seafloorShade of a floor above the water). From 0.1 m above still water up the dry
    // floor eases down to 0.15 m under the bed: it never meets the sheet on the crown, and the waterline,
    // the swash band below 0.1 m and the floor seen through the shallows are the floor they were. It
    // follows the crown rather than being flattened to -0.35 m (97a0102): flattened, it most likely stopped hiding
    // the floor and coral heads behind the island in the opaque layer the blended sea is drawn over, and
    // the ship's boat-cam view lost ~1.1 ms a frame shading them.
    // (#130) In the main view (uFloorMain.x, never the scene pass, whose height the sea's refraction reads) the
    // floor also drops 0.3 m under the bed from 0.1 m under still water up: the swash band between still
    // water and +0.1 m was kept off the land sheet by polygonOffset alone, and where a GPU's depth test let
    // the floor win it drew flat grey. Under -0.3 m the main view's floor is below 0.3 m of opaque sea, so
    // nothing seen moves. The larger of the two drops, not their sum.
    // (#139: with the land mesh, the main view's floor is under the bed wherever that mesh covers it, down to LAND_BOTTOM)
    vWorld.y -= max(${CROWNGREY_OLD ? "0.0" : "0.15 * smoothstep(0.1, 0.45, vWorld.y)"}, uFloorMain.x * FLOOR_MAIN_DROP * ${LAND_NEW ? "smoothstep(LAND_BOTTOM_F - 0.3, LAND_BOTTOM_F, vWorld.y)" : "smoothstep(-0.3, -0.1, vWorld.y)"});
    // ?floorlift= (dev, #130): lifts the main view's floor grid, to stand in for a GPU whose depth test
    // loses the floor-vs-sheet fight (0 in the scene pass and by default).
    vWorld.y += uFloorMain.y;
` : ""}    vCoast = vec4(yBed, wI, shad, 0.0);
  } else if (meta.w > 2.5 && meta.w < 3.5) {
    // Wall bottom: the same drawn bank at its own (shifted) x, z, the point the
    // floor's edge also lies on, so the cut shows the profile with no step.
    gSpurK = 1.0 - smoothstep(350.0, 700.0, length(eye - vec3(vWorld.x, 0.0, vWorld.z)));
    vWorld.y = islandFloorV(vWorld.xz);
    vCoast = vec4(-depth, wI, 1.0, 0.0);
  } else {
    vCoast = vec4(-depth, wI, 1.0, 0.0);
  }
${SHORE_DBG >= 0 ? `  { vec4 Bd = shoreTile(int(uShoreDbg.w), p); vShoreDbg = vec2(uShoreDbg.x * dot(uShoreDbg.yz, p) + Bd.x, Bd.y); }
` : ""}${WRAP_DBG ? `  // ?wrapdebug=1 (#8): the wind sea's peak band (b1) as the bake turns it. x: its heading's turn off the wind
  // (0 .. 1 for 0 .. 180 degrees, by amplitude over the two arrivals), y: their crests, z: the bake's share of the
  // wind sea here (0 the FFT's straight sea, 1 all handed over), w: their rms amplitude (the open sea's 1).
  { float hD; float wFd = shoreFade(p, hD); float tn = 0.0, aw = 0.0, cr = 0.0, a2 = 0.0;
    for (int r = 0; r < 2; r += 1) {
      vec4 B = shoreTile(2 + r, p); vec4 a = sw0[4]; vec2 d = r == 0 ? sw1[4].xy : sw1[4].zw;
      vec2 kv = a.y * d + a.w * B.zw;
      tn += B.y * acos(clamp(dot(kv / max(length(kv), 1e-5), uShoreWrapZ.xy), -1.0, 1.0)); aw += B.y; a2 += 0.5 * B.y * B.y;
      cr += B.y * cos(a.y * dot(d, p) + a.w * B.x + float(r) * 1.9);
    }
    vWrapDbg = vec4(tn / max(aw, 1e-4) / 3.14159265, cr / max(aw, 1e-4), clamp((1.0 - wFd) / max(1.0 - uShoreAtlas.w, 1e-3), 0.0, 1.0), sqrt(a2)); }
` : ""}` : "";
// The shore-wave layer (shoreBake.js, shoreWaves.js): ?island=1 only, off with ?shore=0. With it
// off every string below is empty and VERT_FFT is the text it was.
//  - The FFT sea is faded with depth from where the wind sea's longest waves start to feel the
//    bed (half their wavelength), with the square of the depth, measured against the open floor
//    (weight exactly 1 at the floor's own depth and outside the island map), down to
//    uShoreAtlas.w of its height in the shallowest water.
//  - What it loses comes back, energy for energy (wShore = sqrt(1 - wF^2)), as a dozen analytic
//    waves whose phase is the open-sea plane wave plus the baked psi: their crests turn with the
//    depth contours, bunch on the lumps and wrap into the lee, and their height follows the baked
//    amplitude (shoaling x refraction), capped at a significant height of 0.78 h.
//  - The swell (shoreWaves.js), when it is on, is a fourth band of the same kind with its own
//    direction and period, added at full weight over the whole map: it is not in the FFT sea.
//  - What is left of the FFT sea in the shallows (its fine chop, the sparkle, the foam) is turned
//    to face the shore, continuously: the FFT slope field is read through one smooth conformal
//    map of the sea round the island (shoreWrap, shoreWaves.js), which turns the read by the
//    point's own bearing from the upwind side, and the read is turned back by the same angle. One
//    read, any angle, no steps; the map only turns and scales, so nothing is sheared. It is
//    cross-faded with the unturned sea by how far the FFT has faded (all wind in deep water, all
//    shore in the shallows), and with its own second sheet across the cut straight downwind. The
//    same weight goes to the fragment stage (vRot) for the foam. Only the shading slope and the
//    foam turn; the faded FFT's own height and shift (a quarter to a third of the open sea's,
//    under the shore waves) keep their heading. ?shorerot=0 turns it off.
// The bake is read from extra rows of the coastState atlas (the unit the vertex stage already
// samples): no new sampler in either stage.
const SHORE_ROT_GLSL = SHORE_ROT ? `
uniform vec2 uShoreWind; // the wind's heading, cos and sin
out float vRot;
float gShoreRot = 0.0; // the turned read's weight shoreMod last worked out (this vertex's, or on a thinned vertex its neighbour's a cell away)
${SHORE_WRAP_GLSL}
// The weight of the shore-facing read of the chop and foam at p: 0 in the open sea, 1 once the
// FFT sea is most of the way to its floor.
float shoreTurn(vec2 p, float wF) {
  float wR = clamp((1.0 - wF) / max(1.0 - uShoreAtlas.w, 1e-3), 0.0, 1.0);
  // Seen at a grazing angle (the side view) the heading of the chop and the foam does not show,
  // only their roughness: the turn is eased out there (gone under about 5 degrees above the
  // water) and its reads, in both stages, are saved.
  float graze = smoothstep(0.08, 0.2, eye.y / max(length(eye - vec3(p.x, 0.0, p.y)), 1e-3));
  return smoothstep(0.3, 0.85, wR) * graze;
}
// The FFT sea's shading slope at p read through the map (one of its two sheets), turned back.
vec2 shoreSlopeAt(vec2 p, float sheet, float lod, out float seam) {
  vec2 rc; float sc;
  vec2 q = shoreWrap(p, uMapOrigin + 0.5 * uMapSpan, uShoreWind, ${SHORE_WRAP_L.toFixed(4)} * fftL, sheet, rc, sc, seam);
  vec2 uv = (q + 0.5 * fftL) / fftL + 0.5 / float(physN);
  vec2 sl = clamp(sc, 0.75, 1.5) * vec2(textureLod(fftR1, uv, lod).z, textureLod(fftR2, uv, lod).x);
  return vec2(rc.x * sl.x - rc.y * sl.y, rc.y * sl.x + rc.x * sl.y);
}
vec2 shoreTurnSlope(vec2 p, vec2 slope, float w) {
  if (w < 0.004) return slope;
  float dE = length(eye - vec3(p.x, 0.0, p.y));
  float gz = max(eye.y / max(dE, 1e-3), 0.05);
  float lod = clamp(max(log2(max(lodBias * dE * pixAngle / (fftL / float(physN) * sqrt(gz)), 1.0)), minLod), 0.0, fftLevels - 1.0);
  float seam, s2;
  vec2 sT = shoreSlopeAt(p, 0.0, lod, seam);
  // two different fields cross-faded lose height half-way; give half of that back
  if (seam > 0.0) sT = mix(sT, shoreSlopeAt(p, 1.0, lod, s2), seam) / pow(seam * seam + (1.0 - seam) * (1.0 - seam), 0.25);
  return mix(slope, sT, w) / pow(w * w + (1.0 - w) * (1.0 - w), 0.25);
}
` : "";
// #7 (34.35) the island's wind shadow (view.js has the story): 1 in the open, down to 1 - 0.7 LEE_K behind the
// island, the land taken as its waterline circle; soft, wandering sides; turns with the wind (uLeeW, its heading).
export const LEE_K = SHORE_ON ? Math.min(1, Math.max(0, Number(new URLSearchParams(globalThis.location?.search ?? "").get("lee") ?? 1))) : 0;
export const LEE_FN_GLSL = LEE_K > 0 ? `uniform vec2 uLeeW;
float leeCalm(vec2 p) {
  vec2 r = p - uIslandC;
  float a = dot(r, uLeeW), c = dot(r, vec2(-uLeeW.y, uLeeW.x)), R = max(uIsC.w, 1.0);
  float x = max(a - sqrt(max(R * R - c * c, 0.0)), 0.0); // fetch from the lee shore, m
  float wob = 0.85 + 0.15 * (sin(0.031 * a + 0.017 * c) + sin(0.043 * c - 0.011 * a + 1.7)) * 0.5 + 0.15;
  float hw = R * (1.05 - 0.25 * smoothstep(0.0, 6.0 * R, x)); // the shelter narrows downwind as the wind fills in
  float inW = 1.0 - smoothstep(0.45 * hw, 1.25 * hw, abs(c) * wob);
  float on = smoothstep(-0.3 * R, 0.4 * R, a);
  float rec = exp(-x / (5.0 * R * wob));
  return 1.0 - ${(0.85 * LEE_K).toFixed(3)} * inW * on * rec;
}
` : "";
const SHORE_VERT_GLSL = SHORE_ON ? `
uniform float uShoreMix;  // 0 until a bake is in the atlas, then eased to 1
uniform vec4 uShoreAtlas; // first bake row, cells per tile, fade depth (m), FFT floor
uniform float uShoreSw;   // the swell's weight: 0 off, 1 on (its four components are the last four)
float gShoreEdge = 0.0;   // uShoreMix eased to 0 at the island map's edge, as shoreFade last worked it out${WRAP_ON ? "\nfloat gShoreWD = 1.0;     // (#8) the FFT's weight by depth alone, as shoreFade last worked it out (the chop's turn follows it, not the wrap zone)" : ""}
// The swell alone at this vertex, in metres, before the depth cap: its height, and the same sum a
// quarter of a cycle on. Their length is the swell's envelope here (half the height of the wave
// passing now) and their angle its phase. z: its wavenumber here, rad/m (the mean of its
// components', by amplitude). What the fragment stage needs to draw the surf where a
// swell crest is higher than the water under it can carry (view.js, the island's surf).
out vec3 vSwB;
// The same three numbers for the wind sea's own two longer bands (its peak and the band below
// it), whose waves break in the shallows too.
out vec3 vWsB;
// And for its shortest band (b0, the chop that shows in the shallows): the small surf.
out vec3 vWcB;
// The solver's water, for the same surf: the face of a bore here, the foam left by one further
// in, and the solver's weight in the drawn sea (set in the island block of main).
out vec3 vSwS;
vec3 gSwB = vec3(0.0);    // as shoreMod last worked it out (z: the sum of amplitude x wavenumber, then their mean)
float gSwA = 0.0;
vec3 gWsB = vec3(0.0);
float gWsA = 0.0;
vec3 gWcB = vec3(0.0);
float gWcA = 0.0;
// Where each of those three trains is on its way in, in whole waves: its phase here with the time
// taken out (the bake's phase runs on without a break, so this does too: it is not wrapped). x: the
// swell, y: the wind sea's longer bands, z: its chop. Taken from the band's first arrival (the
// second, where the first is in shadow), by amplitude. With the time put back it counts the waves
// that have passed, so the surf can tell one wave from the next and break each in its own places.
out vec3 vSwU;
vec3 gSwU = vec3(0.0);${BEACH_SURF ? `
// (Beach.) The count takes in each component's own starting phase and the second arrival's lead
// (shoreWaves.js, shorePhase0 and shoreArrivalPhase), so it follows the phase the surf reads off the
// summed sea: without them the two parted by more than a third of a wave on a fifth of a sandbar
// crest (a third of the 1000 m sea's), and no surf is drawn where they part (view.js, surfCount).
const float SHORE_PH0[${SHORE_COMPS}] = float[${SHORE_COMPS}](${Array.from({ length: SHORE_COMPS }, (_, i) => shorePhase0(i >> 2, i & 3).toFixed(6)).join(", ")});
// The swell's rms envelope here, m (the root of its components' summed squared amplitudes, before the
// depth cap): the significant height over 2 sqrt 2. The beach's surf reads how far into breaking the
// swell is from it (view.js, surfLine), the bake having broken it down to what the depth holds.
out float vSwR;
float gSwR = 0.0;
// The FFT sea's weight here (shoreFade): over the shallows its slopes are drawn at this share, and the
// glint's lobe takes the rest of their variance back (view.js, mss).
out float vShW;` : ""}${SEAM_DBG ? "\nout vec4 vSeamDbg; // (?seamdbg: fftView.js, SEAM_DBG_V)\nfloat gSwPick = 0.0; // (?seamdbg) which arrival the swell's wave count took: 1 the first" : ""}
// How much the swell's height here lifts or lowers the wind sea riding on it, per metre of swell
// (shoreWaves.js, swMod; 0 with no swell).
uniform highp float uSwMod;
uniform vec4 sw0[${SHORE_COMPS}]; // amplitude (m), open-sea k (rad/m), phase now (rad), k / its band's k
uniform vec4 sw1[${SHORE_COMPS}]; // heading cos, sin of the first arrival, then of the second
// One baked tile at p, bilinear by hand (the atlas is nearest on a Mac without float-linear):
// psi, amplitude, d psi / dx, d psi / dz.
vec4 shoreTile(int b, vec2 p) { // b: tile, 2 x band + arrival
  float nT = uShoreAtlas.y;
  vec2 g = clamp((p - uMapOrigin) / uMapSpan * nT - 0.5, vec2(0.0), vec2(nT - 1.0));
  ivec2 i0 = ivec2(floor(g));
  vec2 f = g - vec2(i0);
  int n = int(nT);
  ivec2 i1 = min(i0 + ivec2(1), ivec2(n - 1));
  ivec2 o = ivec2((b & 1) * n, int(uShoreAtlas.x) + (b >> 1) * n);
  vec4 a = texelFetch(coastState, o + i0, 0);
  vec4 bb = texelFetch(coastState, o + ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(coastState, o + ivec2(i0.x, i1.y), 0);
  vec4 d = texelFetch(coastState, o + i1, 0);
  return mix(mix(a, bb, f.x), mix(c, d, f.x), f.y);
}
${SHORE_FADE_GLSL}${SWELL_LIM_GLSL}// The FFT sea's weight at p (1 in the open sea), and the still depth there.
float shoreFade(vec2 p, out float hh) {
  hh = 0.0; gShoreEdge = 0.0;${WRAP_ON ? " gShoreWD = 1.0;" : ""}
  vec2 uv = (p - uMapOrigin) / uMapSpan;
  float e = min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y));
  if (e <= 0.0 || uShoreMix <= 0.0) return 1.0;
  hh = max(-islandBed(p), 0.0);
  float wD = ${shoreFadeGLSL("hh", "p")};
  gShoreEdge = uShoreMix * smoothstep(0.0, 0.08, e);${WRAP_ON ? "\n  gShoreWD = mix(1.0, shoreFadeW(hh), gShoreEdge);" : ""}
  return mix(1.0, wD, gShoreEdge);
}
${SHORE_ROT_GLSL}${LEE_FN_GLSL}void shoreMod(vec2 p, inout float h, inout vec2 sh, inout vec3 n, inout vec2 sx) {
  float hh;
  gSwB = vec3(0.0); gSwA = 0.0; gWsB = vec3(0.0); gWsA = 0.0; gWcB = vec3(0.0); gWcA = 0.0; gSwU = vec3(0.0);${BEACH_SURF ? " gSwR = 0.0;" : ""}
  vec3 uA = vec3(0.0), uB = vec3(0.0), aA = vec3(0.0), aB = vec3(0.0);
  float wF = shoreFade(p, hh);
  // The swell is not in the FFT sea: all of it is drawn here, at full weight wherever the map is,
  // whatever the FFT's fade. The wind sea's three bands are only what the FFT has lost.
  float wW = uShoreSw * gShoreEdge;
  bool wind = wF < 0.9999;
  if (!wind && wW <= 0.0) return;
  float wS = sqrt(max(0.0, 1.0 - wF * wF))${SURFGATE_OLD ? "" : " * (1.0 - smoothstep(0.995, 0.9999, wF))"};
  // (S: the wind sea's three bands. Q: the swell.)
  float hS = 0.0, hQ = 0.0, var = 0.0;
  vec2 shS = vec2(0.0), slS = vec2(0.0), shQ = vec2(0.0), slQ = vec2(0.0);
  for (int b = 0; b < 4; b += 1) {
    if (b < 3 ? !wind : wW <= 0.0) continue;
    float wB = b < 3 ? wS : wW;
    // the band's two arrivals (tiles 2 b and 2 b + 1): the two sides of the sea's spread of
    // directions, each bent by the bed on its own; behind the island they cross
    for (int r = 0; r < 2; r += 1) {
      vec4 B = shoreTile(2 * b + r, p);
      if (B.y < ${SURFGATE_OLD ? "0.004" : "0.002"}) continue; // this arrival's shadow
${SURFGATE_OLD ? "" : `      // (#41) faded out over 0.006 -> 0.002 of the open sea's amplitude, not switched off at 0.004: the
      // bands come and go smoothly between two vertices, so the surf gate drawn from them has no steps.
      float bS = smoothstep(0.002, 0.006, B.y);
`}      for (int j = 0; j < 4; j += 1) {
        vec4 a = sw0[4 * b + j];
        vec2 d = r == 0 ? sw1[4 * b + j].xy : sw1[4 * b + j].zw;
        float amp = a.x * B.y * wB${SURFGATE_OLD ? "" : " * bS"};
        float phX = a.y * dot(d, p) + a.w * B.x;
        float ph = phX + a.z + float(r) * (1.9 + 2.4 * float(j));
        { vec3 tr = amp * (b == 3 ? vec3(1.0, 0.0, 0.0) : b == 0 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0));
${BEACH_SURF ? `          float phU = phX + SHORE_PH0[4 * b + j] + float(r) * (1.9 + 2.4 * float(j));
          if (r == 0) { uA += phU * tr; aA += tr; } else { uB += phU * tr; aB += tr; } }` : "          if (r == 0) { uA += phX * tr; aA += tr; } else { uB += phX * tr; aB += tr; } }"}
        vec2 kv = a.y * d + a.w * B.zw; // the local wavevector: the plane wave's, bent by the bed
        float s = sin(ph), c = cos(ph);
        float kl = max(length(kv), 1e-5);
        var += 0.5 * amp * amp;
        if (b < 3) {
          hS += amp * s; shS += amp * c * kv / kl; slS += amp * c * kv;
          if (b > 0) { gWsB += amp * vec3(s, c, kl); gWsA += amp; } else { gWcB += amp * vec3(s, c, kl); gWcA += amp; }
        } else {
          // the swell's slope is lit SWELL_SHADE times over (shoreWaves.js): shading only
          hQ += amp * s; shQ += amp * c * kv / kl; slQ += ${SWELL_SHADE.toFixed(3)} * amp * c * kv;
          gSwB += amp * vec3(s, c, kl); gSwA += amp;${BEACH_SURF ? " gSwR += amp * amp;" : ""}
        }
      }
    }
  }
  // Depth-limited: the layer's significant height (4 sigma) is at most 0.78 h, so its
  // significant amplitude is at most 0.39 h and it dies to nothing at the waterline.
  // Each train's k is its amplitude-weighted mean. (#41) Over at least 1 cm of amplitude: where a train
  // fades out its k goes to 0 with it, so k (and e k, the gate's steepness) does not jump from 0 to the
  // train's full k between two vertices.
  { float aR = ${SURFGATE_OLD ? "1e-5" : "0.01"}; gSwB.z /= max(gSwA, aR); gWsB.z /= max(gWsA, aR); gWcB.z /= max(gWcA, aR); }${BEACH_SURF ? " gSwR = sqrt(gSwR);" : ""}
${SURF10_V ? `  // (the two counts are kept in step by SHORE_PH0 and the second arrival's lead, so they part by a part of a wave:
  // a plain blend has no wrap to cross)
  gSwU = mix(uB / max(aB, vec3(1e-5)), uA / max(aA, vec3(1e-5)), smoothstep(0.08, 0.6, aA / max(aB, vec3(1e-5)))) / 6.2831853;` : "  gSwU = mix(uB / max(aB, vec3(1e-5)), uA / max(aA, vec3(1e-5)), step(0.25 * aB, aA)) / 6.2831853;"}
${SEAM_DBG ? "  gSwPick = step(0.25 * aB.x, aA.x);\n" : ""}  float cap = swellLim(hh, 4.0 * sqrt(var));
  // One sea, not two passing through each other: the wind sea rides the swell. Short waves on
  // the back of a long one are squeezed and stand higher on its crest, and are drawn out and
  // lie lower in its trough (Longuet-Higgins and Stewart), so the wind sea's height, shift and
  // slope, the FFT's and the layer's alike, are scaled by the swell's own height here: up to
  // half as much again on a crest, half in a trough. The swell's shift moves them with it.
  float mQ = 1.0 + clamp(uSwMod * hQ, -0.6, 0.6);${LEE_K > 0 ? `
  // #7 the lee: the wind sea, the FFT's and the bake's, lies lower there (the swell does not)
  { float lW = leeCalm(p); mQ *= lW; }` : ""}
  h = mQ * wF * h + cap * (mQ * hS + hQ);
  sh = mQ * wF * sh + cap * (mQ * shS + shQ);
  vec2 slF = -n.xz / max(n.y, 1e-3);
${SHORE_ROT ? `  gShoreRot = shoreTurn(p, ${WRAP_ON ? "gShoreWD" : "wF"});\n  slF = shoreTurnSlope(p, slF, gShoreRot);\n` : ""}  vec2 sl = mQ * wF * slF + cap * (mQ * slS + slQ);
  n = normalize(vec3(-sl.x, 1.0, -sl.y));
  sx += cap * (mQ * slS + slQ);
}
${SHORE_DBG >= 0 ? `uniform vec4 uShoreDbg; // band's open-sea k, the arrival's heading cos, sin, its tile
out vec2 vShoreDbg;` : ""}${WRAP_DBG ? "\nout vec4 vWrapDbg; // (?wrapdebug: the peak band's turn, crests, the bake's share, amplitude)" : ""}
` : "";
const SHORE_TILEVERT = SHORE_ON ? "  shoreMod(p, h, sh, n, sx);\n" : "";
const SHORE_TILE = SHORE_ON ? "    shoreMod(p, h, sh, n, slx);\n" : "";
const SHORE_PIXW = SHORE_ON ? "  { float hSh; float wSh = shoreFade(p, hSh); vSea.w *= wSh * wSh;" + (SHORE_ROT ? " vRot = gShoreRot;" : "") + " vSwB = gSwB; vWsB = gWsB; vWcB = gWcB; vSwU = gSwU;" + (BEACH_SURF ? " vSwR = gSwR; vShW = wSh;" : "") + " }\n" : "";
// ?seamdbg=1..11 (beach page, compiled out otherwise): the mesh, tile and bake boundaries under the surf,
// for view.js's tints. x: 1 on a vertex off the 2-cell lattice (a half-density tile chunk has none),
// y: the tile thinning's morph (mt), z: the shore bake's bilinear cell, checkered (0.5 off the map),
// w: which arrival the swell's wave count took (shoreMod, gSwPick: 1 the first, 0 the second).
const SEAM_DBG_V = SEAM_DBG ? `  { vec2 qO = (xz + half_) / spacing; vec2 eO = abs(mod(qO + 1.0, 2.0) - 1.0);
    vec2 gB = floor((xz - uMapOrigin) / uMapSpan * uShoreAtlas.y - 0.5);
    vec2 uvB = (xz - uMapOrigin) / uMapSpan;
    float inB = step(0.0, min(min(uvB.x, 1.0 - uvB.x), min(uvB.y, 1.0 - uvB.y)));
    vSeamDbg = vec4(max(eO.x, eO.y) > 0.25 ? 1.0 : 0.0, mt, mix(0.5, mod(gB.x + gB.y, 2.0), inB), gSwPick); }
` : "";
const VERT_FFT_SRC = `#version 300 es
#define FOAM_LIFT ${Number(new URLSearchParams(globalThis.location?.search ?? "").get("foamlift") ?? 0).toFixed(3)}
#define MAXX 64
in vec2 xz;
in vec4 meta; // ring index (unused by the shader), morph dx, morph dz, 1 on tile vertices
uniform mat4 viewProj;
uniform highp sampler2D physA;
uniform highp sampler2D physB;
uniform highp sampler2D physL;
uniform highp sampler2D physF;
uniform highp sampler2D physG;
uniform highp int physN;
uniform highp sampler2D fftR0; // Zh, Zdx      (one-sided: Re/Im)
uniform highp sampler2D fftR1; // Zdz, ZsxN
uniform highp sampler2D fftR2; // ZszN, squeeze xx, zz (real)
uniform highp sampler2D fftR3; // squeeze xz (real)
uniform highp sampler2D fftStats; // per-level shading-slope variance (texel L)
uniform float fftLevels;
uniform highp float fftL;
uniform highp sampler2DArray physS;
uniform float crestLift;
uniform vec2 foamDrift; // v30.19 lean direction (downwind)
out vec3 vCurl;          // kept at 0: the plunging lip sheet and mesh hollow are gone
uniform highp float choppiness;
uniform vec3 eye;
uniform float pixAngle;  // radians per pixel
uniform float lodBias;
uniform float farHalve; // v28-lod: 1 = rings past 840 m at a quarter of the v28 density
uniform float ringLodAdd; // v28-lod: 1 = the half-density rings sample a level coarser (?ringlodadd=0 for tests)
uniform float tileThin; // v28-lod (GAD 01:08): 1 = tile mesh at half density past TILE_THIN_D1 from the camera
const float TILE_THIN_D0 = 60.0;  // odd tile vertices start to morph (horizontal metres from the camera)
const float TILE_THIN_D1 = 75.0; // fully morphed; chunks wholly past this draw at half density
uniform float lodScale; // #34 Detail distance: every camera-distance detail threshold is multiplied by it (1 = as before)
uniform float minLod;    // shading detail never finer than this level (near-Nyquist waves blink on the mesh)   // footprint multiplier (> 1 fades sooner)
uniform float antiTile;  // 1: mixed copies away from the tile; 0: plain repeat (review only)
uniform float block;     // v29: 1 = the cut-away block (tile only, physics fields to the very edge, walls and floor)
uniform float depth;     // v29: floor depth (the depth slider; the same value the physics uses)
uniform float uCutT;     // #47 island off: 0 = floor and wall bottoms at 38% of the column, 1 = at the true depth (seabed.js cutT)
${ISLAND_VERT_DECL}${LIP_VERT_DECL}${FLIP_VERT_DECL}
${BED_GLSL}${RIPPLE_GLSL}${SHIP_WAKE_GLSL}
${FFT_ISLAND ? ISLAND_VIS_GLSL + SWE_EDGE_GLSL : ""}${SHORE_VERT_GLSL}
uniform highp int xCount;
uniform vec4 x0[MAXX];   // amplitude, k, cos dir, sin dir
uniform vec4 x1[MAXX];   // phase at the origin in turns, 1 for the chop band, extra shading-slope gain (the open swell, #65; else 0)
out float vBroken;
out float vLip;
out float vFoam;
out float vFlag;
out float vRecent;
out float vFade;
out float vAge;
out float vAhead;
out float vRun;
out float vThin;
out float vLodLost;
out float vFoamKeep; // GAD per-pixel foam: tile weight (0 off the tile, 1-edgeW on it)
out vec3 vNormal;
out vec4 vSea;
out vec4 vXs;
out float vXq; // undisplaced x, z, lod, per-pixel normal weight
out vec3 vWorld;
out float vKind;  // v29: 0 surface, 1 wall, 2 floor
out float vSurfY; // v29: the physics surface height at this x, z (the wall's top)
const float TAU = 6.283185307179586;
const bool PIXN = true;
float levelVar(float lod) {
  float l0 = floor(lod);
  float a = texelFetch(fftStats, ivec2(int(min(l0, fftLevels - 1.0)), 0), 0).x;
  float b = texelFetch(fftStats, ivec2(int(min(l0 + 1.0, fftLevels - 1.0)), 0), 0).x;
  return mix(a, b, lod - l0);
}
// #74 perf: XZ_KEEP is exactly 0 (k is never 1e30), so the slope sums stay #72's true slopes. It keeps the
// loops reading x1[i].z, as 34.29's (wrong) "+ b.z" did: without that read ANGLE's Metal build of this vertex
// shader ran ~13% slower on ?island=1&lod=1 (56.5 -> 48.5 mean FPS at 1280x800, A/B interleaved, #74
// REPORT). A literal 0.0 * b.z is folded away and does not help.
#define XZ_KEEP (b.z * step(1e30, a.y))
// Explicit waves at p: height, shift (before choppiness), shading slope, squeeze xx zz xz.
// GAD ring edge: each explicit wave is filtered like the FFT mips at this lod (box of one
// texel, spacing 2^lod: Gaussian equivalent exp(-(k texel)^2 / 24)); unfiltered, its
// slope was sampled exactly by ring 1 and smoothed by ring 2's coarser mesh (a contrast step).
void explicitAt(vec2 p, float lod, inout float h, inout vec2 sh, inout vec2 sl, inout vec3 sq) {
  float texel = fftL / float(physN) * exp2(lod);
  for (int i = 0; i < MAXX; i += 1) {
    if (i >= xCount) break;
    vec4 a = x0[i];
    vec4 b = x1[i];
    float kt = a.y * texel;
    a.x *= exp(-kt * kt / 24.0);
    float t = fract(a.y * (a.z * p.x + a.w * p.y) / TAU + b.x);
    float s = sin(TAU * t), c = cos(TAU * t);
    h += a.x * s;
    sh += a.x * c * a.zw;
    vec2 g = a.x * a.y * c * a.zw;
    sl += g * (b.y > 0.5 ? 2.0 : 1.0) + XZ_KEEP;
    sq += a.x * a.y * s * vec3(a.z * a.z, a.w * a.w, a.z * a.w);
  }
}
// #65 the open swell's extra shading slope (x1.z, OPEN_SWELL_SHADE - 1) on a normal read from the physics
// tile, which holds the swell at its true slope only. The swell's waves come first in the list, so with no
// swell (or the island on) the loop stops at once.
// It is the only place x1.z is read: the explicit sums (explicitAt, explicitAt2) keep every wave at its
// true slope (#72: 34.28 also added x1.z, a gain, to those slope sums as if it were a slope).
vec3 swellShade(vec2 p, float lod, vec3 n) {
  if (xCount < 1 || x1[0].z <= 0.0) return n;
  float texel = fftL / float(physN) * exp2(lod);
  vec2 g = vec2(0.0);
  for (int i = 0; i < MAXX; i += 1) {
    if (i >= xCount || x1[i].z <= 0.0) break;
    vec4 a = x0[i];
    float kt = a.y * texel;
    float t = fract(a.y * (a.z * p.x + a.w * p.y) / TAU + x1[i].x);
    g += x1[i].z * a.x * exp(-kt * kt / 24.0) * a.y * cos(TAU * t) * a.zw;
  }
  vec2 slope = -n.xz / max(n.y, 1e-3) + g;
  return normalize(vec3(-slope.x, 1.0, -slope.y));
}
// v28 perf: the same waves at a second lod (lodB, the per-pixel lod) in the same loop: one
// sin/cos per wave instead of two. The lod-A sums are the same operations as explicitAt.
void explicitAt2(vec2 p, float lod, float lodB, inout float h, inout vec2 sh, inout vec2 sl, inout vec3 sq, inout vec2 slB, inout vec3 sqB) {
  float texel = fftL / float(physN) * exp2(lod);
  float texelB = fftL / float(physN) * exp2(lodB);
  for (int i = 0; i < MAXX; i += 1) {
    if (i >= xCount) break;
    vec4 a = x0[i];
    vec4 b = x1[i];
    float amp = a.x;
    float kt = a.y * texel;
    a.x *= exp(-kt * kt / 24.0);
    float t = fract(a.y * (a.z * p.x + a.w * p.y) / TAU + b.x);
    float s = sin(TAU * t), c = cos(TAU * t);
    h += a.x * s;
    sh += a.x * c * a.zw;
    vec2 g = a.x * a.y * c * a.zw;
    sl += g * (b.y > 0.5 ? 2.0 : 1.0) + XZ_KEEP;
    sq += a.x * a.y * s * vec3(a.z * a.z, a.w * a.w, a.z * a.w);
    float ktB = a.y * texelB;
    float aB = amp * exp(-ktB * ktB / 24.0);
    vec2 gB = aB * a.y * c * a.zw;
    slB += gB * (b.y > 0.5 ? 2.0 : 1.0) + XZ_KEEP;
    sqB += aB * a.y * s * vec3(a.z * a.z, a.w * a.w, a.z * a.w);
  }
}
// The FFT sea outside the tile: three turned, offset samplings, unit-energy weights.
float rampAt(vec2 p) {
  float half_ = 0.5 * fftL;
  return antiTile * smoothstep(half_, half_ + 0.6 * fftL, max(abs(p.x), abs(p.y)));
}
vec3 weightsAt(vec2 p) {
  float a = rampAt(p);
  vec2 q = p / fftL;
  // A one-tile shift turns the mask by 0.45 turn in x, 0.31 in z (0.76 diagonally) plus a
  // slow wobble, so a point and its repeats get different copy mixes.
  float ang = TAU * (0.45 * q.x + 0.31 * q.y) + 2.0 * sin(TAU * (0.19 * q.x - 0.37 * q.y) + 0.7);
  vec3 c = max(vec3(cos(ang), cos(ang - TAU / 3.0), cos(ang + TAU / 3.0)), 0.0) + 1e-3;
  c = mix(vec3(1.0, 0.0, 0.0), c, a);
  return c / length(c);
}
void seaCore(vec2 p, float lod, out float h, out vec2 sh, out vec2 sl, out vec3 sq) {
  vec3 w = weightsAt(p);
  // Each copy's phase turn also drifts across the sea (about a quarter turn per tile), so
  // a point and its repeat one tile away see different turns of the same waves. The
  // drift is a wavevector shift of under 0.3 dk: no visible change to the waves.
  vec2 q = p / fftL;
  float ramp = rampAt(p);
  vec3 drift = TAU * vec3(ramp * dot(q, vec2(0.26, -0.24)), dot(q, vec2(0.23, 0.27)), dot(q, vec2(-0.27, 0.21)));
  vec2 offs[3] = vec2[3](vec2(0.0), vec2(0.37, 0.71), vec2(0.83, 0.19));
  float turns[3] = float[3](0.0, 2.1, 4.2);
  h = 0.0; sh = vec2(0.0); sl = vec2(0.0); sq = vec3(0.0);
  for (int j = 0; j < 3; j += 1) {
    if (w[j] < 1e-4) continue;
    // texel centres: field sample n sits at x = -L/2 + n L/N
    vec2 uv = (p + 0.5 * fftL) / fftL + offs[j] + 0.5 / float(physN);
    vec4 r0 = textureLod(fftR0, uv, lod);
    vec4 r1 = textureLod(fftR1, uv, lod);
    vec4 r2 = textureLod(fftR2, uv, lod);
    float cs = cos(turns[j] + drift[j]), sn = sin(turns[j] + drift[j]);
    // Re(e^(ia) z) = cs re - sn im; Im(e^(ia) z) = sn re + cs im
    h += w[j] * (sn * r0.x + cs * r0.y);
    sh += w[j] * vec2(cs * r0.z - sn * r0.w, cs * r1.x - sn * r1.y);
    sl += w[j] * vec2(cs * r1.z - sn * r1.w, cs * r2.x - sn * r2.y);
    if (j == 0) sq += w[j] * vec3(r2.z, r2.w, textureLod(fftR3, uv, lod).x);
  }
}
void seaAt(vec2 p, float lod, out float h, out vec2 sh, out vec2 sl, out vec3 sq) {
  seaCore(p, lod, h, sh, sl, sq);
  explicitAt(p, lod, h, sh, sl, sq);
}
// seaAt plus the explicit waves' slope and squeeze at the per-pixel lod (into slB, sqB).
void seaAtPix(vec2 p, float lod, float lodB, out float h, out vec2 sh, out vec2 sl, out vec3 sq, inout vec2 slB, inout vec3 sqB) {
  seaCore(p, lod, h, sh, sl, sq);
  explicitAt2(p, lod, lodB, h, sh, sl, sq, slB, sqB);
}
vec3 normalFrom(vec2 sl, vec3 sq) {
  float jxx = 1.0 - choppiness * sq.x;
  float jzz = 1.0 - choppiness * sq.y;
  float jxz = -choppiness * sq.z;
  vec3 n = vec3(sl.y * jxz - sl.x * jzz, jxx * jzz - jxz * jxz, jxz * sl.x - sl.y * jxx);
  return normalize(n);
}
// v28-lod tile thinning: the tile vertex at p exactly as main() computes it (lod, edge
// crossfade, physics cell, foam fields, explicit-wave varyings), so an odd vertex can morph to
// the average of its two coarse-grid neighbours (CDLOD) with no crack where a half-density
// chunk starts.
void tileVert(vec2 p, out float h, out vec2 sh, out vec3 n, out vec4 L, out vec4 F, out vec4 G, out vec2 sx, out vec3 qx, out float edgeW) {
  float spacing = fftL / float(physN);
  float half_ = 0.5 * fftL;
  float d = length(eye - vec3(p.x, 0.0, p.y));
  float graze = max(eye.y / max(d, 1e-3), 0.05);
  float foot = lodBias * d * pixAngle / (spacing * sqrt(graze));
  float c = max(abs(p.x), abs(p.y)) / half_;
  float ringLod = log2(max(c, 1.0)) + 2.0 * clamp((c - 0.1) / 2.9, 0.0, 1.0);
  ringLod += ringLodAdd * (clamp((c - 1.0) / 0.5, 0.0, 1.0) + farHalve * clamp((c - 4.0 * lodScale) / (2.0 * lodScale), 0.0, 1.0));
  float lod = clamp(max(max(ringLod, log2(max(foot, 1.0))), minLod), 0.0, fftLevels - 1.0);
  float lodPix = clamp(max(log2(max(foot, 1.0)), minLod), 0.0, fftLevels - 1.0);
  edgeW = block > 0.5 ? 0.0 : clamp((max(abs(p.x), abs(p.y)) - 10.0) / (half_ - 10.0 - spacing), 0.0, 1.0);
  ivec2 cell = ivec2(floor((p + half_) / spacing + 0.5));
  cell = block > 0.5 ? clamp(cell, ivec2(0), ivec2(physN - 1)) : (cell % physN + physN) % physN;  // fix6: the block edge row does not wrap to the opposite side
  vec4 a = texelFetch(physA, cell, 0);
  vec4 b = texelFetch(physB, cell, 0);
  h = a.x;
  sh = a.yz / max(choppiness, 1e-6);
  n = b.xyz;
  if (lod > 0.0) {
    vec2 uv = (p + half_) / fftL + 0.5 / float(physN);
    vec2 s0 = vec2(textureLod(fftR1, uv, 0.0).z, textureLod(fftR2, uv, 0.0).x);
    vec2 sL = vec2(textureLod(fftR1, uv, lod).z, textureLod(fftR2, uv, lod).x);
    vec2 slope = -n.xz / max(n.y, 1e-3) - (s0 - sL);
    n = normalize(vec3(-slope.x, 1.0, -slope.y));
  }
  sx = vec2(0.0); qx = vec3(0.0);
  if (edgeW > 0.0) {
    float h2; vec2 sh2, sl2; vec3 sq2;
    seaAtPix(p, lod, lodPix, h2, sh2, sl2, sq2, sx, qx);
    h = mix(h, h2, edgeW);
    sh = mix(sh, sh2, edgeW);
    if (!PIXN) n = normalize(mix(n, normalFrom(sl2, sq2), edgeW));
  } else {
    float hx = 0.0; vec2 shx = vec2(0.0);
    explicitAt(p, lodPix, hx, shx, sx, qx);
  }
  L = texelFetch(physL, cell, 0);
  F = texelFetch(physF, cell, 0);
  G = texelFetch(physG, cell, 0);
${SHORE_TILEVERT}}
void main() {
  float spacing = fftL / float(physN);
  float half_ = 0.5 * fftL;
  vec2 p = xz;
${FFT_ISLAND ? ROCKY_SNAP_GLSL : ""}  // footprint lod (the same function of position on both sides of every seam)
  float d = length(eye - vec3(p.x, 0.0, p.y));
  float graze = max(eye.y / max(d, 1e-3), 0.05);
  float foot = lodBias * d * pixAngle / (spacing * sqrt(graze));
  // Never finer than the mesh, and a continuous function of position (no seam steps).
  float c = max(abs(p.x), abs(p.y)) / half_;
    // Ring r (spacing 2^r cells, from c = 2^(r-1)) reaches level r + 1 by its inner edge:
  // the sampled detail stays a level coarser than the mesh, so no ring shows as a square.
  // GAD edge: starts inside the tile and rises gently, so no ring shows (>=100 m both sides).
  float ringLod = log2(max(c, 1.0)) + 2.0 * clamp((c - 0.1) / 2.9, 0.0, 1.0);
  // v28-lod: rings at half density (a quarter past 840 m with farHalve): the vertex samples a
  // level coarser again, ramped over the first part of the ring so the lod stays continuous.
  ringLod += ringLodAdd * (clamp((c - 1.0) / 0.5, 0.0, 1.0) + farHalve * clamp((c - 4.0 * lodScale) / (2.0 * lodScale), 0.0, 1.0));
  float lod = clamp(max(max(ringLod, log2(max(foot, 1.0))), minLod), 0.0, fftLevels - 1.0);
  // v29 block: no rings to hand over to, so the physics fields run to the very edge (the far edge
  // row wraps to cell 0: the physics is periodic) and the walls read exactly the same vertices.
  float edgeW = block > 0.5 ? 0.0 : clamp((max(abs(p.x), abs(p.y)) - 10.0) / (half_ - 10.0 - spacing), 0.0, 1.0);
  // v29 GAD foam fix: the block keeps the geometry exact to the edge (edgeW 0), but foam, lips
  // and glow keep v28's own tile fade (keep = 1 - v28 edgeW). Setting keep = 1 had put tile
  // foam out where the ~1 m edge noise (edit 5) is unresolved, so it showed the cell rectangles.
  // v29.1 foam: in the block the foam/lip/glow fade no longer starts 10 m from the centre (that
  // ramp, kept from v28's tile-to-ring handover, thinned foam to half by mid-block and left only
  // the biggest peaks breaking near the edges); it is a 3 m feather at the walls only.
  float edgeLook = block > 0.5 ? smoothstep(half_ - 3.0, half_, max(abs(p.x), abs(p.y))) : clamp((max(abs(p.x), abs(p.y)) - 10.0) / (half_ - 10.0 - spacing), 0.0, 1.0);
  // v29 QM corner fix: in the block there is no coarser ring, so the tile's outer-edge vertices
  // must not morph to open-sea neighbour averages (meta.yz) nor hang skirts: every edge vertex
  // reads its own physics texel, exactly like the wall-top vertex at the same x, z.
  vec2 mYZ = block > 0.5 ? vec2(0.0) : meta.yz;
${FLIP_SEA ? "  if (uFlipM.x > 0.5) mYZ = vec2(0.0); // (#131) a FLIP box's mesh: meta carries its height and normal\n" : ""}  bool tile = block > 0.5 || (p.x >= -half_ - 1e-3 && p.y >= -half_ - 1e-3 && p.x < half_ - 0.5 * spacing && p.y < half_ - 0.5 * spacing);
  float h; vec2 sh; vec2 sl; vec3 sq; vec3 n;
  vec2 slx = vec2(0.0); vec3 sqx = vec3(0.0); bool pixDone = false;
  // per-pixel normals: their detail is limited by the pixel footprint only (the mesh no
  // longer carries them), so no ring lod ramp and no contrast falloff tied to the rings
  float lodPix = clamp(max(log2(max(foot, 1.0)), minLod), 0.0, fftLevels - 1.0);
  float lost = max(levelVar(0.0) - levelVar(PIXN ? lodPix : lod), 0.0);
  bool thinDone = false;
  vec4 tL = vec4(0.0), tF = vec4(0.0), tG = vec4(0.0);
  float mt = tileThin * smoothstep(TILE_THIN_D0 * lodScale, TILE_THIN_D1 * lodScale, length(eye.xz - p));
  // The far reef was halved into flat facets. Those read as stair-stepped
  // streaks once the view grazes the shallows. Keep the full mesh there.
  ${FFT_ISLAND ? `{ float ySh = islandBed(p); if (ySh > -6.0) mt *= smoothstep(-2.0, -6.0, ySh); }` : ""}
  vec2 oddT = mod(floor((p + half_) / spacing + 0.5), 2.0);
  if (tile && mYZ.x == 0.0 && mYZ.y == 0.0 && mt > 0.0 && oddT.x + oddT.y > 0.5) {
    // both odd: the half-density quad's diagonal is b-c, (+1,-1) (a,b,c / b,d,c split)
    vec2 dv = (oddT.x > 0.5 && oddT.y > 0.5) ? vec2(spacing, -spacing) : oddT * spacing;
    float h0, h1, h2, e0, e1, e2; vec2 a0, a1, a2, x0, x1, x2; vec3 n0, n1, n2, q0, q1, q2;
    vec4 L0, L1, L2, F0, F1, F2, G0, G1, G2;
    tileVert(p, h0, a0, n0, L0, F0, G0, x0, q0, e0);${SHORE_ON ? " vec3 sb0 = gSwB, wb0 = gWsB, cb0 = gWcB, ub0 = gSwU;" : ""}${BEACH_SURF ? " float rb0 = gSwR;" : ""}
    tileVert(p - dv, h1, a1, n1, L1, F1, G1, x1, q1, e1);${SHORE_ON ? " vec3 sb1 = gSwB, wb1 = gWsB, cb1 = gWcB, ub1 = gSwU;" : ""}${BEACH_SURF ? " float rb1 = gSwR;" : ""}
    tileVert(p + dv, h2, a2, n2, L2, F2, G2, x2, q2, e2);${SHORE_ON ? " gSwB = mix(sb0, 0.5 * (sb1 + gSwB), mt); gWsB = mix(wb0, 0.5 * (wb1 + gWsB), mt); gWcB = mix(cb0, 0.5 * (cb1 + gWcB), mt); gSwU = mix(ub0, 0.5 * (ub1 + gSwU), mt);" : ""}${BEACH_SURF ? " gSwR = mix(rb0, 0.5 * (rb1 + gSwR), mt);" : ""}
    h = mix(h0, 0.5 * (h1 + h2), mt); sh = mix(a0, 0.5 * (a1 + a2), mt);
    n = normalize(mix(n0, normalize(n1 + n2), mt));
    slx = mix(x0, 0.5 * (x1 + x2), mt); sqx = mix(q0, 0.5 * (q1 + q2), mt);
    // foam fields keep this vertex's (with the edge fade), only geometry and smooth fields morph
    float k0 = 1.0 - e0, k1 = 1.0 - e1, k2 = 1.0 - e2;
    tL = mix(L0 * k0, 0.5 * (L1 * k1 + L2 * k2), mt); tF = F0; tG = G0;
    pixDone = true; thinDone = true;
  } else if (tile && mYZ.x == 0.0 && mYZ.y == 0.0) {
    ivec2 cell = ivec2(floor((p + half_) / spacing + 0.5));
    cell = block > 0.5 ? clamp(cell, ivec2(0), ivec2(physN - 1)) : (cell % physN + physN) % physN;  // fix6: the block edge row does not wrap to the opposite side
    vec4 a = texelFetch(physA, cell, 0);
    vec4 b = texelFetch(physB, cell, 0);
    h = a.x;
    sh = a.yz / max(choppiness, 1e-6);
    n = b.xyz;
    if (lod > 0.0) {
      // take off the slope detail finer than lod (plain copy: the tile is copy 0)
      vec2 uv = (p + half_) / fftL + 0.5 / float(physN);
      vec2 s0 = vec2(textureLod(fftR1, uv, 0.0).z, textureLod(fftR2, uv, 0.0).x);
      vec2 sL = vec2(textureLod(fftR1, uv, lod).z, textureLod(fftR2, uv, lod).x);
      vec2 slope = -n.xz / max(n.y, 1e-3) - (s0 - sL);
      n = normalize(vec3(-slope.x, 1.0, -slope.y));
    }
    // GAD edge: over the last XFADE_M inside the tile edge the physics fields hand over to the
    // open-sea sampling the rings use, so there is no line where the tile meets the rings.
    if (edgeW > 0.0) {
      float h2; vec2 sh2, sl2; vec3 sq2;
      seaAtPix(p, lod, lodPix, h2, sh2, sl2, sq2, slx, sqx); pixDone = true;
      h = mix(h, h2, edgeW);
      sh = mix(sh, sh2, edgeW);
      if (!PIXN) n = normalize(mix(n, normalFrom(sl2, sq2), edgeW));
    }
${SHORE_TILE}  } else if (mYZ.x != 0.0 || mYZ.y != 0.0) {
    // odd vertex on a finer region's outer edge: the average of its two neighbours
    vec2 m = mYZ;
    float h1, h2; vec2 a1, a2, s1, s2; vec3 q1, q2;
    seaAt(p - m, lod, h1, a1, s1, q1);
    seaAt(p + m, lod, h2, a2, s2, q2);
    h = 0.5 * (h1 + h2); sh = 0.5 * (a1 + a2); sl = 0.5 * (s1 + s2); sq = 0.5 * (q1 + q2);
    n = normalFrom(sl, sq);
  } else {
    seaAtPix(p, lod, lodPix, h, sh, sl, sq, slx, sqx); pixDone = true;
    // GAD ring edge: geomorph (CDLOD). Over the outer 40% of ring r, odd vertices blend to the
    // average of their coarse-grid neighbours, so by the edge where the spacing doubles the
    // ring already carries only the next ring's detail: no square line.
    float r = max(ceil(log2(max(c, 1.0) - 1e-4)), 1.0);
    float inner = exp2(r - 1.0);
    float mk = smoothstep(0.2, 1.0, (c - inner) / inner);
    if (mk > 0.0) {
      float sp = spacing * exp2(meta.x); // v28-lod: the region's own spacing (in meta.x)
      vec2 idx = floor((p + half_) / sp + 0.5);
      vec2 odd = mod(idx, 2.0);
      if (odd.x + odd.y > 0.5) {
        // both odd: the coarse cell's diagonal is b-c, (+1,-1) (buildFftMesh splits a,b,c / b,d,c)
        vec2 dv = (odd.x > 0.5 && odd.y > 0.5) ? vec2(sp, -sp) : vec2(odd.x, odd.y) * sp;
        float h1, h2; vec2 a1, a2, s1, s2; vec3 q1, q2;
        seaAt(p - dv, lod, h1, a1, s1, q1);
        seaAt(p + dv, lod, h2, a2, s2, q2);
        h = mix(h, 0.5 * (h1 + h2), mk); sh = mix(sh, 0.5 * (a1 + a2), mk);
        sl = mix(sl, 0.5 * (s1 + s2), mk); sq = mix(sq, 0.5 * (q1 + q2), mk);
      }
    }
    n = normalFrom(sl, sq);
  }
  vLodLost = lost;
  vBroken = 0.0; vLip = 0.0; vFoam = 0.0; vFlag = 0.0; vRecent = 0.0; vFade = 0.0;
  vAge = 0.0; vAhead = 0.0; vRun = 0.0; vThin = 0.0; vFoamKeep = 0.0;
  if (meta.w > 0.5 && thinDone) {
    // v28-lod morphed tile vertex: lips/thin morphed with the geometry (tL already faded),
    // foam fields of the vertex itself (the fragment reads foam per pixel anyway)
    float keep = 1.0 - edgeLook;
    vThin = tL.z; vBroken = tL.x; vLip = tL.y;
    vAge = tF.z; vFade = tF.y * keep; vFoam = tF.x * keep; vAhead = tG.x; vRun = tG.y;
    vFlag = tG.w * keep; vRecent = tG.z * keep;
    vFoamKeep = keep;
  } else if (meta.w > 0.5) {
    ivec2 cell = ivec2(floor((p + half_) / spacing + 0.5));
    cell = block > 0.5 ? clamp(cell, ivec2(0), ivec2(physN - 1)) : (cell % physN + physN) % physN;  // fix6: the block edge row does not wrap to the opposite side
    vec4 l = texelFetch(physL, cell, 0);
    vec4 f = texelFetch(physF, cell, 0);
    vec4 g = texelFetch(physG, cell, 0);
    vThin = l.z; vAge = f.z; vFlag = g.w; vRecent = g.z; vFade = f.y;
    vAhead = g.x; vRun = g.y; vBroken = l.x; vLip = l.y; vFoam = f.x;
    // foam, lips and glow fade out over the same band, so where they stop shows no line
    float keep = 1.0 - edgeLook;
    vFoamKeep = keep;
    vThin *= keep; vBroken *= keep; vLip *= keep; vFoam *= keep; vFade *= keep; vFlag *= keep; vRecent *= keep;
  }
  if (tile && mYZ.x == 0.0 && mYZ.y == 0.0) n = swellShade(p, lodPix, n);
  vNormal = n;
  { float hx = 0.0; vec2 shx = vec2(0.0);
    if (PIXN && !pixDone) explicitAt(p, lodPix, hx, shx, slx, sqx);
    vXs = vec4(slx, sqx.xy); vXq = sqx.z; }
  vSea = vec4(p, PIXN ? lodPix : lod, tile && mYZ.x == 0.0 && mYZ.y == 0.0 ? edgeW : 1.0);
${SHORE_PIXW}${SEAM_DBG_V}  // v29.1 fix2: edge vertices move with the full chop shift again, so the outline stretches with
  // the waves. (fix1 zeroed the shift across the wall and clamped xz to the block: every vertex
  // whose shift reached past a wall was pinned onto the wall plane, stacking vertices of different
  // heights at one x, z -> the tall thin fins and the "stuck" edge at high choppiness.) The wall-top
  // vertex runs this same code (shared corner vertex), and the wall bottom stays at the undisplaced
  // perimeter on the floor's edge, so surface, walls and floor stay one closed shell.
  // v29.1 fix5: in the block the shift ACROSS each wall is tapered to exactly 0 at that wall (smooth,
  // over 30% of the size), so the surface can never be pushed past a wall; the shift ALONG a wall
  // is scaled down to <= 1.5% of the size there. Heights untouched (full waves at the wall). The
  // surface edge, wall top and wall bottom are this same vertex code at the same x, z (one shared
  // function of p), so the wall top IS the surface edge.
  if (block > 0.5) {
    float band = 0.6 * half_, lim = 0.03 * half_;
    vec2 dE = half_ - abs(p);                                   // distance to the x- and z-walls
    vec2 wN = smoothstep(vec2(0.0), vec2(band), dE);            // cross-wall factor per axis
    vec2 s2 = choppiness * sh;
    float kx = min(1.0, lim / max(abs(s2.x), 1e-4)), kz = min(1.0, lim / max(abs(s2.y), 1e-4));
    sh.x *= wN.x * mix(kx, 1.0, wN.y);                          // across x-walls -> 0; along z-walls <= lim
    sh.y *= wN.y * mix(kz, 1.0, wN.x);
  }
  // v30b foam volume: foam stands a little above the water (up to FOAM_LIFT m on fresh, dense foam).
  h += FOAM_LIFT * clamp(vFoam, 0.0, 1.0) * (1.0 - 0.6 * clamp(vAge, 0.0, 1.0));
  vWorld = vec3(p.x + choppiness * sh.x, h, p.y + choppiness * sh.y);
  // Spectral heightfield only. The leaning crest, the lip hollow, and the crest bump
  // were scripted crash geometry. Foam still marks real breaking.
  vCurl = vec3(0.0);
  // v29: wall-top vertices (meta.w 2) are computed exactly like the surface vertex at the same
  // x, z (same code path), so the wall top IS the surface edge; wall-bottom (3) and floor (4)
  // vertices sit at the floor depth. Nothing here is written back to the physics.
  vKind = ${LAND_NEW ? "meta.w > 6.5 ? 0.0 : " : ""}meta.w > 3.5 ? 2.0 : meta.w > 1.5 ? 1.0 : 0.0;
  if (meta.w < 2.5) vWorld.y += ripple(vWorld.xz).x + shipWake(vWorld.xz).x; // v30.23 ripple touch / buoy wake; #67 the ship's Kelvin wake (drawn only; not physics)
  // v29.1: the surface never dips through the floor (a 5 cm skin of water is always left); the
  // wall top follows the same clamp. A no-op at depth (troughs never reach -depth there).
  if (block > 0.5) { float bedH = -depth + bedRelief(vWorld.xz, depth); h = max(h, bedH + 0.05); vWorld.y = max(vWorld.y, bedH + 0.05); } // v30.23 seabed relief
  vSurfY = h;
  // v29.1 fix2: the wall bottom (3) keeps the same horizontal shift as its wall-top vertex, so the
  // walls stay vertical under the stretched outline and the floor (a fan to those bottom vertices,
  // see buildBlockMesh) follows it: no gap, no sky under the water. The floor centre (4) stays put.
  if (meta.w > 2.5${LAND_NEW ? " && meta.w < 6.5" : ""}) {
    // Visual cut only. Physics depth and the buoy HUD stay on the real depth.
    // The drawn floor and the wall bottom sit at 38% of the real column so
    // the side is not a 40 m slab. The island lift below puts the shallows back.
    vec2 bxz = (meta.w > 5.5 || (meta.w > 3.5 && meta.w < 4.5)) ? p : vWorld.xz;
    float yBedV = mix(0.0, -depth + bedRelief(bxz, depth), mix(0.38, 1.0, uCutT));
    vWorld = (meta.w > 5.5 || (meta.w > 3.5 && meta.w < 4.5)) ? vec3(p.x, yBedV, p.y) : vec3(vWorld.x, yBedV, vWorld.z);
  }
  if (meta.w < -0.5 && block < 0.5) {
    // skirt (see buildFftMesh): reaches outward under the coarser ring and a little down, so
    // the T-junction slivers are covered seen from above too (a vertical skirt has no area
    // there); elsewhere the coarser surface hides it.
    vec2 out_ = abs(p.x) >= abs(p.y) ? vec2(sign(p.x), 0.0) : vec2(0.0, sign(p.y));
    float rr = max(ceil(log2(max(c, 1.0) - 1e-4)), 0.0);
    vWorld.xz += out_ * 2.0 * spacing * exp2(rr + 1.0);
    vWorld.y -= 0.3 + 0.0005 * d;
  }
  ${ISLAND_VERT_MAIN}
${LIP_VERT_MAIN}${FLIP_VERT_MAIN}  gl_Position = viewProj * vec4(vWorld, 1.0);
}
`;
// Beach page: the vertex's own bed at p, asked for by shoreFade (twice: shoreMod and the pixel weight),
// the far-tile thinning and the island block, is one (island.js, islandBedOnce).
export const VERT_FFT = SHORE_ON && ISLAND_PAGE_TYPE === "beach" && VERT_FFT_SRC.includes("float islandBed(vec2 xz)")
  ? islandBedOnce(VERT_FFT_SRC, ["hh = max(-islandBed(p), 0.0);", "{ float ySh = islandBed(p);", "float yBed = islandBed(p);"]) : VERT_FFT_SRC;

// The mesh: positions (x, z) and meta (ring lod, morph dx, morph dz, tile flag).
export function buildFftMesh(N, L, reach = FFT_RINGS_TO, farHalve = false) {
  const pos = [];
  const meta = [];
  const index = [];
  const s0 = L / N;
  // v28 perf: triangles are bucketed into square chunks (CHUNKS x CHUNKS per region) with
  // their xz bounds, so the view can skip chunks outside the frustum (no change to any
  // drawn pixel: a culled chunk has no triangle on screen).
  const CHUNKS = 16;
  const buckets = new Map();
  const put = (key, bx, bz, tri) => {
    let b = buckets.get(key);
    if (!b) { b = { idx: [], x0: Infinity, x1: -Infinity, z0: Infinity, z1: -Infinity, lod: 0 }; buckets.set(key, b); }
    for (const v of tri) { b.idx.push(v); const x = pos[v * 2], z = pos[v * 2 + 1]; if (x < b.x0) b.x0 = x; if (x > b.x1) b.x1 = x; if (z < b.z0) b.z0 = z; if (z > b.z1) b.z1 = z; }
    b.lod = Math.max(b.lod, bx);
  };
  // A square grid of (cells+1)^2 vertices at spacing s centred on 0, skipping the cells
  // inside |x|,|z| < inner; odd vertices on the outer edge morph to their neighbours when
  // a coarser ring follows.
  // v28-lod: meta.x = log2(own spacing / tile spacing); outerRatio = next region's spacing / s.
  function region(cells, s, inner, lod, outerMorph, tile, outerRatio = 2) {
    const h = (cells * s) / 2;
    const id = new Int32Array((cells + 1) * (cells + 1)).fill(-1);
    const inside = (i, j) => {
      const x0 = -h + i * s, z0 = -h + j * s;
      return x0 >= -inner - 1e-6 && x0 + s <= inner + 1e-6 && z0 >= -inner - 1e-6 && z0 + s <= inner + 1e-6;
    };
    const vert = (i, j) => {
      const k = j * (cells + 1) + i;
      if (id[k] >= 0) return id[k];
      const x = -h + i * s, z = -h + j * s;
      let mx = 0, mz = 0;
      const onOuter = i === 0 || j === 0 || i === cells || j === cells;
      const l = Math.log2(s / s0);
      if (outerMorph && onOuter) {
        const alongX = j === 0 || j === cells;
        const idx = alongX ? i : j;
        const rem = idx % outerRatio;
        if (rem !== 0) { const m = Math.min(rem, outerRatio - rem) * s; if (alongX) mx = m; else mz = m; }
      }
      id[k] = pos.length / 2;
      pos.push(x, z);
      meta.push(l, mx, mz, tile ? 1 : 0);
      return id[k];
    };
    const islandMesh = tile && typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1";
    const shoreI = currentIsland();
    const shoreR = shoreI.shoreRefine;
    const shore = (x, z) => { const dx = x - shoreI.cx, dz = z - shoreI.cz; return dx * dx + dz * dz < shoreR * shoreR; };
    const mids = new Map();
    const edgeKey = (i0, j0, i1, j1) => (i0 < i1 || (i0 === i1 && j0 <= j1) ? `${i0},${j0},${i1},${j1}` : `${i1},${j1},${i0},${j0}`);
    const at = (i, j) => [-h + i * s, -h + j * s];
    const extra = (i, j) => {
      const [x, z] = at(i, j);
      const idv = pos.length / 2;
      pos.push(x, z);
      meta.push(Math.log2(s / s0), 0, 0, tile ? 1 : 0);
      return idv;
    };
    const mid = (i0, j0, i1, j1) => {
      const key = edgeKey(i0, j0, i1, j1);
      if (mids.has(key)) return mids.get(key);
      const idv = extra((i0 + i1) / 2, (j0 + j1) / 2);
      mids.set(key, idv);
      return idv;
    };
    const refined = islandMesh ? new Uint8Array(cells * cells) : null;
    if (refined) for (let j = 0; j < cells; j += 1) for (let i = 0; i < cells; i += 1) {
      if (inner > 0 && inside(i, j)) continue;
      const [x, z] = at(i + 0.5, j + 0.5);
      if (shore(x, z)) refined[j * cells + i] = 1;
    }
    if (refined) for (let j = 0; j < cells; j += 1) for (let i = 0; i < cells; i += 1) {
      if (!refined[j * cells + i]) continue;
      mid(i, j, i + 1, j); mid(i, j + 1, i + 1, j + 1); mid(i, j, i, j + 1); mid(i + 1, j, i + 1, j + 1);
    }
    for (let j = 0; j < cells; j += 1) for (let i = 0; i < cells; i += 1) {
      if (inner > 0 && inside(i, j)) continue;
      const a = vert(i, j), b = vert(i + 1, j), c = vert(i, j + 1), d = vert(i + 1, j + 1);
      const key = lod + ":" + Math.floor(i * CHUNKS / cells) + ":" + Math.floor(j * CHUNKS / cells);
      const putTri = (tri) => put(key, lod, 0, tri);
      if (!refined || !refined[j * cells + i]) {
        const mb = mids.get(edgeKey(i, j, i + 1, j));
        const mt = mids.get(edgeKey(i, j + 1, i + 1, j + 1));
        const ml = mids.get(edgeKey(i, j, i, j + 1));
        const mr = mids.get(edgeKey(i + 1, j, i + 1, j + 1));
        if (!mb && !mt && !ml && !mr) { putTri([a, b, c, b, d, c]); continue; }
        const cen = extra(i + 0.5, j + 0.5);
        const edge = (p, q, m) => { if (m === undefined) putTri([cen, p, q]); else { putTri([cen, p, m]); putTri([cen, m, q]); } };
        edge(a, b, mb); edge(b, d, mr); edge(d, c, mt); edge(c, a, ml);
        continue;
      }
      const mb = mid(i, j, i + 1, j), mt = mid(i, j + 1, i + 1, j + 1);
      const ml = mid(i, j, i, j + 1), mr = mid(i + 1, j, i + 1, j + 1);
      const cen = extra(i + 0.5, j + 0.5);
      putTri([a, mb, ml, mb, cen, ml]);
      putTri([mb, b, cen, b, mr, cen]);
      putTri([ml, cen, c, cen, mt, c]);
      putTri([cen, mr, mt, mr, d, mt]);
    }
    // v28-lod tile thinning: each tile chunk also gets a half-density triangle list over its
    // even vertices (same vertex ids), drawn when the chunk lies wholly past TILE_THIN_D1.
    if (tile) for (let j = 0; j < cells; j += 2) for (let i = 0; i < cells; i += 2) {
      const a = vert(i, j), b = vert(i + 2, j), c = vert(i, j + 2), d = vert(i + 2, j + 2);
      const key = "T" + lod + ":" + Math.floor(i * CHUNKS / cells) + ":" + Math.floor(j * CHUNKS / cells);
      put(key, lod, 0, [a, b, c, b, d, c]);
    }
    // GAD ring edge: a skirt hangs below this region's outer edge so the T-junction where a
    // coarser ring starts can never open a one-pixel crack (sky dots along the square).
    if (outerMorph) {
      const skirt = (i, j) => { const k = vert(i, j) * 4; pos.push(pos[vert(i, j) * 2], pos[vert(i, j) * 2 + 1]); meta.push(meta[k], meta[k + 1], meta[k + 2], -1); return pos.length / 2 - 1; };
      const edge = (i0, j0, i1, j1) => { const a = vert(i0, j0), b = vert(i1, j1), a2 = skirt(i0, j0), b2 = skirt(i1, j1);
        const key = lod + ":" + Math.min(Math.floor(i0 * CHUNKS / cells), CHUNKS - 1) + ":" + Math.min(Math.floor(j0 * CHUNKS / cells), CHUNKS - 1);
        put(key, lod, 0, [a, a2, b, b, a2, b2]);
        if (tile) put("T" + key, lod, 0, [a, a2, b, b, a2, b2]); };
      for (let t = 0; t < cells; t += 1) { edge(t, 0, t + 1, 0); edge(t + 1, cells, t, cells); edge(0, t + 1, 0, t); edge(cells, t, cells, t + 1); }
    }
  }
  let half = L / 2;
  let rings = 0;
  while (half < reach) { half *= 2; rings += 1; }
  // v28-lod: every ring at half the v28 density (spacing 2^(r+1) s0, N/2 cells); with farHalve
  // the rings past 840 m (r >= 3) at a quarter (2^(r+2) s0, N/4 cells). The tile is unchanged.
  const dens = (r) => (r === 0 ? 1 : farHalve && r >= 3 ? 4 : 2);
  const sp = (r) => s0 * 2 ** r * dens(r);
  region(N, s0, 0, 0, rings > 0, true, sp(1) / sp(0));
  half = L / 2;
  for (let r = 1; r <= rings; r += 1) {
    region(N / dens(r), sp(r), half, r, r < rings, false, r < rings ? sp(r + 1) / sp(r) : 2);
    half *= 2;
  }
  const chunks = [];
  const byKey = new Map();
  let fullCount = 0;
  for (const [key, b] of buckets) {
    if (key[0] === "T") continue;
    const ch = { first: index.length, count: b.idx.length, x0: b.x0, x1: b.x1, z0: b.z0, z1: b.z1, spacing: s0 * 2 ** b.lod };
    chunks.push(ch); byKey.set(key, ch); for (const v of b.idx) index.push(v);
  }
  fullCount = index.length;
  // half-density lists of the tile chunks, after all full lists, in the same chunk order so
  // neighbouring thin chunks still merge into one draw range
  for (const [key, ch] of byKey) {
    const b = buckets.get("T" + key);
    if (b) { ch.thin = { first: index.length, count: b.idx.length }; for (const v of b.idx) index.push(v); }
  }
  return { xz: new Float32Array(pos), meta: new Float32Array(meta), index: new Uint32Array(index), rings, extent: half, chunks, fullCount };
}

// v28 perf: index ranges of the chunks that can reach the screen. A chunk is dropped only when
// its box (grown by margin m for the displacement, the skirt and the waves' height) lies wholly
// outside one clip plane. Adjacent visible chunks merge into one draw range.
export function visibleRanges(chunks, vp, m, eye = null, thinD = Infinity, f2b = false) {
  const out = [];
  const vis = [];
  for (const c of chunks) {
    const g = m + 4 * c.spacing;
    const xs = [c.x0 - g, c.x1 + g], zs = [c.z0 - g, c.z1 + g], ys = [-m, m];
    let outMask = 63;
    for (const x of xs) for (const y of ys) for (const z of zs) {
      const cx = vp[0] * x + vp[4] * y + vp[8] * z + vp[12];
      const cy = vp[1] * x + vp[5] * y + vp[9] * z + vp[13];
      const cz = vp[2] * x + vp[6] * y + vp[10] * z + vp[14];
      const cw = vp[3] * x + vp[7] * y + vp[11] * z + vp[15];
      outMask &= (cx < -cw ? 1 : 0) | (cx > cw ? 2 : 0) | (cy < -cw ? 4 : 0) | (cy > cw ? 8 : 0) | (cz < -cw ? 16 : 0) | (cz > cw ? 32 : 0);
    }
    if (outMask) continue;
    // v28-lod: a tile chunk wholly past thinD (horizontal, from the camera) draws its half-density list
    let first = c.first, count = c.count;
    if (c.thin && eye) {
      const dx = Math.max(c.x0 - eye[0], 0, eye[0] - c.x1), dz = Math.max(c.z0 - eye[2], 0, eye[2] - c.z1);
      if (Math.hypot(dx, dz) >= thinD) { first = c.thin.first; count = c.thin.count; }
    }
    if (f2b) {
      const dx = Math.max(c.x0 - eye[0], 0, eye[0] - c.x1), dz = Math.max(c.z0 - eye[2], 0, eye[2] - c.z1);
      vis.push([Math.hypot(dx, dz), first, count]);
      continue;
    }
    const last = out[out.length - 1];
    if (last && last[0] + last[1] === first) last[1] += count; else out.push([first, count]);
  }
  if (f2b) {
    // v28-lod: nearest chunks first, so the depth test rejects hidden water before it is shaded
    vis.sort((a, b) => a[0] - b[0]);
    for (const [, first, count] of vis) {
      const last = out[out.length - 1];
      if (last && last[0] + last[1] === first) last[1] += count; else out.push([first, count]);
    }
  }
  return out;
}

// 0.13.1 #139: the land mesh (see LAND_NEW). Rings round the island centre at lump-normalised radii rho (the bed's own
// radius: r = rho k(theta), k the 3-5-8 lobed lump of island.js), from a centre vertex out to where the bed is under
// LAND_BOTTOM at every bearing. The rings are closer where the bed is steep (at most 8 cm of bed between two rings,
// 0.3-1.0 m apart) and each ring has a vertex every ~0.5 m along it; neighbouring rings are stitched whatever their
// counts. On the rocky island the crown edge (Rberm) and the cliff foot (Rshore) are rings, with five more across the
// face, so the cliff is a clean wall that never moves. Only x, z here: the shader puts each vertex on the analytic bed.
// meta (0, 0, 0, 7). I: the island profile (useIsland); bed(x, z): its bed (sandbarBed).
export function buildLandMesh(I, depth, bed = (x, z) => sandbarBed(x, z, depth, I)) {
  const kOf = (th) => Math.max(1 + 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4), 0.75);
  const NB = 48, cx = I.cx || 0, cz = I.cz || 0;
  const bedAt = (rho, th) => { const r = rho * kOf(th); return bed(cx + r * Math.cos(th), cz + r * Math.sin(th)); };
  // out to the last radius where any bearing's bed is over LAND_BOTTOM (sandbars included), within half the box
  // (#139) only where the solver is the drawn sea: inside LAND_SQ of its square (rho k <= LAND_SQ half; the cube-norm is at
  // most the Euclidean). Sandbars past it stay under the FFT sea, which never drops under the bed.
  const half = I.sweSpan > 0 ? 0.5 * I.sweSpan : 0.5 * (I.size || 250);
  const sc = I.sweSpan > 0 ? [(I.sweOx ?? -half) + half, (I.sweOz ?? -half) + half] : [cx, cz];
  const inSq = (x, z) => Math.cbrt(Math.abs(x - sc[0]) ** 3 + Math.abs(z - sc[1]) ** 3) < (LAND_SQ - 0.02) * half;
  const rLim = Math.max(20, 0.5 * (I.size || 250));
  let rhoMax = 0;
  for (let b = 0; b < NB; b += 1) {
    const th = (2 * Math.PI * b) / NB;
    for (let rho = 0; rho < rLim; rho += 0.25) { const r = rho * kOf(th); if (!inSq(cx + r * Math.cos(th), cz + r * Math.sin(th))) break; if (bedAt(rho, th) > LAND_BOTTOM) rhoMax = Math.max(rhoMax, rho); }
  }
  rhoMax += 1.0;
  const forced = [];
  if (I.type === "rocky" && I.Rshore > I.Rberm) {
    for (let i = 0; i <= 6; i += 1) forced.push(I.Rberm + ((I.Rshore - I.Rberm) * i) / 6);
  }
  const rings = [0];
  let rho = 0;
  while (rho < rhoMax) {
    let sl = 0;
    for (let b = 0; b < 16; b += 1) { const th = (2 * Math.PI * b) / 16; sl = Math.max(sl, Math.abs(bedAt(rho + 0.2, th) - bedAt(rho, th)) / 0.2); }
    let next = rho + Math.min(1.0, Math.max(0.3, 0.08 / Math.max(sl, 1e-3)));
    const f = forced.find((x) => x > rho + 1e-3 && x < next + 0.15);
    if (f !== undefined) next = f;
    rho = Math.min(next, rhoMax);
    rings.push(rho);
  }
  const pos = [cx, cz], ring0 = [[0]];
  for (let k = 1; k < rings.length; k += 1) {
    const n = Math.min(4096, Math.max(8, 8 * Math.ceil((2 * Math.PI * rings[k] * 1.12) / 0.5 / 8)));
    const ids = [];
    for (let i = 0; i < n; i += 1) {
      const th = (2 * Math.PI * i) / n, r = rings[k] * kOf(th);
      ids.push(pos.length / 2); pos.push(cx + r * Math.cos(th), cz + r * Math.sin(th));
    }
    ring0.push(ids);
  }
  const index = [];
  for (let k = 1; k < ring0.length; k += 1) {
    const A = ring0[k - 1], B = ring0[k], nA = A.length, nB = B.length;
    if (nA === 1) { for (let j = 0; j < nB; j += 1) index.push(A[0], B[j], B[(j + 1) % nB]); continue; }
    let i = 0, j = 0;
    while (i < nA || j < nB) {
      if (i < nA && (j >= nB || (i + 1) / nA <= (j + 1) / nB)) { index.push(A[i], A[(i + 1) % nA], B[j % nB]); i += 1; }
      else { index.push(A[i % nA], B[(j + 1) % nB], B[j]); j += 1; }
    }
  }
  const nV = pos.length / 2, meta = new Float32Array(nV * 4);
  for (let v = 0; v < nV; v += 1) meta[v * 4 + 3] = 7;
  return { xz: new Float32Array(pos), meta, index: new Uint32Array(index), rings: rings.length, rhoMax, verts: nV };
}
