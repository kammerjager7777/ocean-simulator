// v0.14 #131 FLIP breaker boxes in the live island sim (?flip=1, with island=1). PLAN.md "Box size", "Seeding",
// "Ocean-driven boundaries", "Budgets", "WebGPU feature detection"; brief-2b.md, brief-3.md.
//
// A plunging stretch of the swell's break line (breakLip.js: the stations with a plunging strength) gets boxes of
// Narrow Band FLIP water two seconds before its crest breaks. A box is seeded from the sea that is drawn there
// (islandGpu.gridProbe: the FFT sea, the shore swell and the solver's water, without the lip's own shaping), is
// driven by that sea at its four vertical faces (relaxation zones), travels with the crest along a fixed strip of
// the bed (the track), and is given back after the bore has run.
//
// Frames. Track frame of a box: X along the stretch's mean heading (shoreward), Y world up, Z along the crest,
// origin O (world x, z) at the back left corner at spawn. world = O + X ex + Z ez, ez = (-ex.z, ex.x).
// The solver works in track coordinates; the grid's origin is (shift h, y0, 0) and shift grows as the box travels.
//
// A stretch is tiled (2b fix): its boxes share one frame, cell size, length, floor and clock, lie side by side along the
// crest and overlap by twice a relaxation zone (OV cells), so each one's side zone lies in its neighbour's free
// water and is driven by that water, not by the ocean (flipKernels.js relax, sideW). The stretch is laid out (its
// frame and its boxes' places) when the first of its stations' tau crosses -lead; each box is then made when its own
// stations cross -lead (a crest breaks along the line, not all at once), joins its neighbours, and fades and is freed
// on its own clock.
//
// Step 3 (brief-3.md part 2):
//  - Real time. The sea's clock never waits. A stretch follows it with what a fixed GPU budget a frame (?flipms=)
//    pays for: its substeps are submitted and nothing is waited for (the numbers and the meshes come back through
//    double-buffered reads and the newest one is used). The cell size of a stretch is chosen when it is laid out, from
//    the measured cost of a cell and SOR sweep, so that its boxes keep up; a stretch that still falls a second
//    behind is faded out early.
//  - Blend. The sea's sheet is not lowered: inside a stretch it takes the box's own surface (the water standing on
//    the bed, a column each), blended with the ocean's over MARGIN metres from the walls (compose: one field a
//    stretch in an atlas the sea's vertex stage reads, fftView.js flipAt). The marching-cubes mesh only adds what
//    stands clear of that sheet (lip, barrel roof, detached sheets), drawn by the sea's own program (drawSea) and
//    faded with the same weight. The mesh lip is suppressed by that weight too.
//  - Hand-back. Spray particles are drawn as the lip's spray is (lipView.js's look) and fly on after their box is
//    gone; foam particles lay foam into the sea's own foam cover (gpuSurface.js, as the ship's white water does), all
//    the time and once more when the box is freed. A freed box's weight has gone to 0 before: no pop.
//  - Volume. A box's drift is judged against its own budget: V(t) - [V0 + the water that has crossed the faces of
//    the counted region] (flipKernels.js flux; flipSolver.js stats.volBudget).
//
// URL: ?flipmax= live boxes (8)  ?fliph= cell size over the plan's Hb/14 (1; the budget may make it coarser)  ?flipcells= cells a box (1.2e6)
//      ?flipcap= particles a box (800000)  ?flipms= GPU ms a frame for all boxes (14)  ?flipframe= s of sea time a frame the plan assumes (measured)
//      ?flipcost= ms a cell and SOR sweep (measured)  ?flipcfl= CFL number (1.3)  ?flipmargin= blend margin, m (3)
//      ?flipview=surface|particles|both  ?flipkv= volume control gain 1/s (0)  ?flipsor= SOR iterations at 60 cells of height (120)
//      ?fliplead= seconds before the break a box is made (2)  ?fliplod=0
//      ?flipfloor= the box's floor in break depths (1.5)  ?flipeta=drawn the box follows the drawn sea, the solver's water included
//      ?flipdiag=1 __flip.diag(id): the box's middle slice (numbers and a picture)  ?fliprecentre=0 the box laid on the tracker's crest, not the sea's own
//      ?flipsides=free the side walls closed and free-slip (default: all four faces driven by the ocean)
//      ?flipamp=1 the seeded wave and targets scaled to the stations' height
import { sandbarBed } from "../physics/island.js";
import { BREAK_RAYS } from "../physics/breakers.js";
import { LIP_ROWS, lipLandTime } from "../physics/breakLip.js";
import { initFlipGpu, flipFallback, flipCompileAll } from "./flipGpu.js";
import { createFlipSolver, flipSolverSources, FLIP_ALPHA } from "./flipSolver.js";
import { flipPrelude, flipRadius, BOX_BED_WGSL, PARTICLE_BYTES, DCAP } from "./flipKernels.js";
import { createFlipSurface, flipSurfaceSources, SPRAY_CAP } from "./flipSurface.js";
import { FLIP_TEX_UNIT } from "../render/fftView.js";
import { FLIP_FULLMESH_MODE, FLIP_MESH_STEEP } from "./flipFlags.js";
import { polyOffset } from "../render/depth.js";

const GHOST = 2, ZONE = 4, ZW = GHOST + ZONE;      // cells: the ocean's own values, then the blend (w = (1 - s)^2)
const LEAD_DEF = 2.0;                              // s before the break a box is made (fixed: the cleanest overturn, NOTES-2b 21-25)
const GRACE = 0.1;                                 // s after its tau has crossed -lead a crest may still get its boxes
const TAU_RUN = 3.2;                               // s: the stations of one stretch break within this of the first (the same crest: under half a period)
const PLAN_T = 7;                                  // s a stretch waits for its boxes that have not been made yet
const OV = 2 * ZW;                                 // cells two neighbouring boxes of a stretch share
const SPREAD = 5;                                  // breaker heights: the most a stretch's bent crest may lengthen its boxes
const BORE_T = 2.5, FADE_T = 1.5;                  // s after the lip has landed; then the fade back to the ocean
// (step 3, owner guidance: the budget goes to fewer, finer cells) the box is trimmed to what the plunge needs: 3 + 6
// breaker heights along the heading (was 4 + 10), lid at 1.4 (was 1.6). ?flipbehind= ?flipahead= ?fliptop=
const QS_ = new URLSearchParams(globalThis.location ? globalThis.location.search : "");
const qn_ = (k, d, lo, hi) => { const v = parseFloat(QS_.get(k)); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
const BEHIND = qn_("flipbehind", 3, 2, 6), AHEAD = qn_("flipahead", 5, 3, 12);   // (step 5: 3 + 5 now that the grid follows the box's crest; step 4: 4 + 10)   // box length, in breaker heights behind and in front of the crest
// (step 9, #151) the lid at 2 Hb: at 1.4 Hb (about 2.5 m) it sat under the crest at break (3.34 m, about 1.8 Hb) and the
// mid slice showed the crest pressed against it. ?fliptop=1.4 is step 8's lid; the clamp now reaches 3.
const TOP = qn_("fliptop", 2, 1.1, 3);             // and its lid, breaker heights above still water
// (step 9) ?flipcam=barrel: opt-in, off by default. When a stretch's first box goes live, the free camera is put once at
// the box's middle, at its predicted break, straight in front of it, 12 Hb out and 1.4 Hb up, looking at the landing (the proof tool's "barrel" camera, tools/flip-live-shots.mjs DEFCAM). The viewer can move away at once.
const FLIPCAM = QS_.get("flipcam") || "0";
const PER_COL = 42;                                // particles a column at the peak (live: 21 seeded, 27 once the band has filled, over 31 in the bore)
const FLOOR_DEF = 1.15;                                // the box's floor, break depths under still water, where the bed is deeper
const LAG_DEF = 1.0;                               // s a stretch may trail the sea before it is faded out early
const U_PLAN = 2.2;                                // the fastest water of a breaking box, in wave speeds (the plan's guess for the step)
const AW = 256, SLOT_H = 512, SLOTS = 4, AUXX = 128;           // the sea's atlas of stretch fields: a slot a stretch
const GHOST_T0 = 8;                                 // s a freed stretch's foam mask is kept for the sea
const VCAP = 1 << 19, ICAP = 3 << 19;              // mesh vertices and indices a box
const SUB_MAX = 32;                                // substeps a frame at most (step 4: as many as reach the sea's time; this only stops a runaway)
const CATCH = 0.002;                               // s: a box this close behind the sea's clock is level with it

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
function mulberry32(a) {
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// The boxes' spray: points on a free flight from where and how fast they were when last read (drawn as the lip's
// spray is: lipView.js sfs).
const SPRAY_VS = `#version 300 es
layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aVel; layout(location = 2) in float aAge;
uniform mat4 viewProj; uniform float uTau; uniform float uPx; uniform float uK;
uniform vec4 uFr; uniform vec2 uLand;   // (step 6, item 5) the box's frame (origin, heading) and the crest range (m) whose lip has landed
uniform float uLip;   // (brief 11, #157) the spray's weight over a lip still in the air (?fliplipspray; 0: none, step 6's rule)
uniform float uLipSz; // (#157) its size there (?fliplipsz: x size, / size in weight: a fainter, softer mist, not bright dots)
out float vAl;
void main() {
  float tau = uTau;
  float zB = dot(aPos.xz - uFr.xy, vec2(-uFr.w, uFr.z));
  bool fly = zB < uLand.x || zB > uLand.y;
  float sz = fly ? uLipSz : 1.0;
  vec3 p = aPos + aVel * tau - vec3(0.0, 4.905 * tau * tau, 0.0);
  gl_Position = viewProj * vec4(p, 1.0);
  // (#157, round 11f) grown only up to the landed spray's 12 px: far spray turns to mist, near spray stays drops
  // (round 11e: 4 x near the barrel camera drew out-of-focus blobs); the weight falls by the size actually gained
  float px0 = 0.16 / max(gl_Position.w * uPx, 1e-5), px = sz * px0, grow = clamp(px, 1.5, 12.0) / clamp(px0, 1.5, 12.0);
  gl_PointSize = clamp(px, 1.5, 12.0);
  float age = aAge + tau;
  vAl = uK * 0.55 * clamp(px * px / 2.25, 0.0, 1.0) * smoothstep(-0.35, -0.05, p.y) * (1.0 - smoothstep(1.6, 2.6, age));
  if (fly) vAl *= uLip / grow;   // no white over a lip that has not landed yet (but its spray in flight, #157)
  if (vAl <= 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const SPRAY_FS = `#version 300 es
precision mediump float;
uniform vec3 dayTint;
in float vAl; out vec4 o;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
  if (r2 > 1.0 || vAl <= 0.003) discard;
  vec3 col = mix(vec3(0.70, 0.78, 0.84), vec3(0.97, 0.98, 0.98), 0.5 + 0.5 * clamp(0.5 - 0.5 * c.y, 0.0, 1.0));
  o = vec4(col * dayTint, vAl * exp(-2.5 * r2) * (1.0 - r2));
}`;
// (step 4) The diffuse particles (flipKernels.js diffuse): spray on a free flight and foam riding the water, from where
// they were when last read, in the box's track frame; bubbles are not drawn. The lip spray's look (SPRAY_FS).
const DIFF_VS = `#version 300 es
layout(location = 0) in vec4 aPos; layout(location = 1) in vec4 aVel;
uniform mat4 viewProj; uniform vec4 uFrame; uniform float uTau; uniform float uPx; uniform float uK;
uniform vec2 uLand;   // (step 6, item 5) the crest range (m, box frame) whose lip has landed: spray and foam sprites only there
uniform vec2 uKinds;  // (debug) spray, foam drawn: 1, left out: 0
uniform float uLip;   // (brief 11, #157) the spray's weight over a lip still in the air (?fliplipspray); its foam stays hidden there
uniform float uLipSz; // (#157) the spray's size there (?fliplipsz)
uniform vec2 uMist;   // (brief 12, #157) the mist's weight (?flipmistw; 0: ?flipmist off) and sprite size, m (?flipmistsz) (its kind carries +10)
out float vAl;
void main() {
  bool mist = aVel.w > 9.5;
  float kind = aVel.w - (mist ? 10.0 : 0.0), tau = uTau;
  bool spray = kind < 1.5;
  vec3 q = aPos.xyz + aVel.xyz * min(tau, spray ? 3.0 : 0.25);
  if (spray) q.y -= mist ? 2.0 * tau * tau : 4.905 * tau * tau;   // (mist: its drag holds it up)
  vec2 ex = uFrame.zw, ez = vec2(-ex.y, ex.x);
  vec3 w = vec3(uFrame.x + q.x * ex.x + q.z * ez.x, q.y, uFrame.y + q.x * ex.y + q.z * ez.y);
  gl_Position = viewProj * vec4(w, 1.0);
  bool fly = aPos.z < uLand.x || aPos.z > uLand.y;
  float sz = fly && spray && !mist ? uLipSz : 1.0;
  float px0 = (mist ? uMist.y : spray ? 0.14 : 0.22) / max(gl_Position.w * uPx, 1e-5), px = sz * px0, grow = clamp(px, 1.5, 14.0) / clamp(px0, 1.5, 14.0);   // (#157: as SPRAY_VS)
  gl_PointSize = clamp(px, 1.5, 14.0);
  float life = aPos.w - (mist ? 1.0 : spray ? 0.35 : 1.0) * tau;
  vAl = uK * (spray ? 0.6 : 0.45) * clamp(px * px / 2.25, 0.0, 1.0) * smoothstep(0.0, 0.3, life);
  if (fly && !mist) vAl *= spray ? uLip / grow : 0.0;   // (mist is drawn over a lip in flight too: #157)
  if (mist) vAl = min(vAl * (kind < 1.5 ? 0.35 / 0.6 : 0.0) * uMist.x, 0.9);   // (round 9: foam too; the solver's diffuse foam rides the forming lip. #157: spray with ?fliplipspray)
  vAl *= spray ? uKinds.x : uKinds.y;
  if (aPos.w <= 0.0 || kind < 0.5 || kind > 2.5 || vAl <= 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;

// (brief 26, #161) ?foam=1: the diffuse particles as whitewater. Foam is a lit white lace sprite (0.3-0.7 m, growing as
// it ages; the lace is the particle's own noise, so it does not crawl as the foam moves), alpha only builds to opaque
// where sprites overlap; spray small and bright; bubbles (kind 3) a faint blue-white additive haze under the surface,
// drawn a little toward the eye so the haze shows through the top of the water. One pass, premultiplied alpha.
const FOAM_VS = `#version 300 es
layout(location = 0) in vec4 aPos; layout(location = 1) in vec4 aVel;
uniform mat4 viewProj; uniform vec4 uFrame; uniform float uTau; uniform float uPx; uniform float uK;
uniform vec2 uLand; uniform vec2 uKinds; uniform float uLip; uniform float uLipSz; uniform vec2 uMist; uniform vec3 uEye;
out float vAl; out float vKind; out float vSeed;
void main() {
  bool mist = aVel.w > 9.5;
  float kind = aVel.w - (mist ? 10.0 : 0.0), tau = uTau;
  bool spray = kind < 1.5, bub = kind > 2.5;
  vec3 q = aPos.xyz + aVel.xyz * min(tau, spray ? 3.0 : 0.25);
  if (spray) q.y -= mist ? 2.0 * tau * tau : 4.905 * tau * tau;
  vec2 ex = uFrame.zw, ez = vec2(-ex.y, ex.x);
  vec3 w = vec3(uFrame.x + q.x * ex.x + q.z * ez.x, q.y, uFrame.y + q.x * ex.y + q.z * ez.y);
  if (bub) w += normalize(uEye - w) * 0.6;
  gl_Position = viewProj * vec4(w, 1.0);
  bool fly = aPos.z < uLand.x || aPos.z > uLand.y;
  float life = aPos.w - (mist ? 1.0 : spray ? 0.35 : bub ? 0.25 : 1.0) * tau;
  float age = clamp(1.0 - life / 2.8, 0.0, 1.0);
  float m = mist ? uMist.y : spray ? 0.10 * (fly ? uLipSz : 1.0) : bub ? 0.5 : mix(0.3, 0.7, age);
  float cap = spray || mist ? 10.0 : 18.0;   // (round 26d: 28 px dipped the min fps under 12 in 2 reps of 3)
  float px = m / max(gl_Position.w * uPx, 1e-5), ps = clamp(px, 1.5, cap);
  gl_PointSize = ps;
  // the weight falls by the area the cap took off (thin far foam, not a bigger blob near the camera)
  float cov = clamp(px * px / 2.25, 0.0, 1.0) * min(1.0, ps * ps / max(px * px, 1e-6) * 4.0);
  vAl = uK * (spray ? 0.85 : bub ? 0.07 : 0.34) * cov * smoothstep(0.0, 0.3, life);
  if (fly && !mist) vAl *= spray ? uLip : 0.0;
  if (mist) vAl = min(vAl * (kind < 1.5 ? 0.35 / 0.85 : 0.0) * uMist.x, 0.9);
  vAl *= spray ? uKinds.x : uKinds.y;
  vKind = kind; vSeed = fract(float(gl_VertexID) * 0.6180339) * 97.0;
  if (aPos.w <= 0.0 || kind < 0.5 || kind > 3.5 || vAl <= 0.003) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const FOAM_FS = `#version 300 es
precision highp float;
uniform vec3 dayTint;
in float vAl; in float vKind; in float vSeed; out vec4 o;
float h2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h2(i), h2(i + vec2(1.0, 0.0)), f.x), mix(h2(i + vec2(0.0, 1.0)), h2(i + vec2(1.0, 1.0)), f.x), f.y); }
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0; float r2 = dot(c, c);
  if (r2 > 1.0 || vAl <= 0.003) discard;
  vec3 lit = clamp(dayTint + vec3(0.22, 0.25, 0.30), 0.0, 1.0);   // the sun's tint with a sky-ambient floor: white, never grey-blue
  if (vKind > 2.5) { float a = vAl * (1.0 - r2) * (1.0 - r2); o = vec4(vec3(0.6, 0.88, 0.92) * lit * a, 0.0); return; }
  if (vKind < 1.5) { float a = vAl * exp(-3.0 * r2); o = vec4(lit * a, a); return; }
  vec2 p = c * 2.6 + vSeed;
  float n = 0.6 * vn(p) + 0.4 * vn(p * 2.3 + 7.1);
  float lace = smoothstep(0.42, 0.62, n + 0.3 * (1.0 - r2) - 0.12);
  float a = vAl * lace * (1.0 - smoothstep(0.55, 1.0, r2));
  o = vec4(lit * a, a);
}`;
const PART_VS = `#version 300 es
layout(location = 0) in vec3 aPos; layout(location = 1) in vec3 aVel; layout(location = 2) in uint aFlags;
uniform mat4 viewProj; uniform vec4 uFrame; uniform vec2 uPx; uniform float uC; uniform vec2 uClip; uniform vec2 uSz;
out vec3 vCol;
void main() {
  vec2 ex = uFrame.zw, ez = vec2(-ex.y, ex.x);
  vec3 w = vec3(uFrame.x + aPos.x * ex.x + aPos.z * ez.x, aPos.y, uFrame.y + aPos.x * ex.y + aPos.z * ez.y);
  gl_Position = viewProj * vec4(w, 1.0);
  gl_PointSize = clamp(uPx.x * uPx.y / max(gl_Position.w, 0.05), uSz.x, uSz.y);   // (#158: 1.5 / 14 for ?flipview; ?flipshowpart its own minimum)
  vCol = mix(vec3(0.02, 0.07, 0.38), vec3(1.0), clamp(length(aVel) / (1.45 * uC), 0.0, 1.0));
  if ((aFlags & 2u) != 0u) vCol = vec3(1.0, 0.86, 0.1);
  if ((aFlags & 1u) != 0u) vCol = vec3(1.0);
  if (aPos.z < uClip.x || aPos.z > uClip.y) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const PART_FS = `#version 300 es
precision highp float;
in vec3 vCol; out vec4 o;
void main() { vec2 d = gl_PointCoord * 2.0 - 1.0; float r = dot(d, d); if (r > 1.0) discard; o = vec4(vCol * (1.0 - 0.35 * r), 1.0); }`;
// (#158 ?flipshowbox=1) the boxes' outline as screen-space quads: each edge is 6 vertices (aA: one end + kind, w 0 a live
// box (amber), 1 a planned one (cyan); aB: the other end; aS: side +-1, which end 0 / 1), widened to uW pixels (half width) in
// a viewport of 2 uVp pixels. An end behind the eye is first cut back to the near side. uMode 1: the dark halo under the line.
const LINE_VS = `#version 300 es
layout(location = 0) in vec4 aA; layout(location = 1) in vec3 aB; layout(location = 2) in vec2 aS;
uniform mat4 viewProj; uniform float uA; uniform vec2 uVp; uniform float uW; uniform float uMode;
out vec4 vC;
void main() {
  vec4 a = viewProj * vec4(aA.xyz, 1.0), b = viewProj * vec4(aB, 1.0);
  const float N = 0.02;
  vC = vec4(0.0);
  if (a.w < N && b.w < N) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  if (a.w < N) a = mix(a, b, (N - a.w) / (b.w - a.w));
  if (b.w < N) b = mix(b, a, (N - b.w) / (a.w - b.w));
  vec2 d = b.xy / b.w * uVp - a.xy / a.w * uVp;
  float l = length(d); d = l > 1e-4 ? d / l : vec2(1.0, 0.0);
  vec2 n = vec2(-d.y, d.x);
  vec4 p = aS.y < 0.5 ? a : b;
  p.xy += (n * aS.x + d * (aS.y < 0.5 ? -1.0 : 1.0)) * uW / uVp * p.w;
  gl_Position = p;
  vec3 c = aA.w < 0.5 ? vec3(1.0, 0.78, 0.0) : vec3(0.0, 0.95, 1.0);
  vC = vec4(uMode > 0.5 ? vec3(0.06, 0.03, 0.0) : c, uA);
}`;
const LINE_FS = `#version 300 es
precision mediump float;
in vec4 vC; out vec4 o;
void main() { o = vC; }`;
// (#158 ?flipshowpart=1) an even sample of a box's particles (at most cap of n, every stride-th) into a small buffer to read back
const GATHER_WGSL = `struct P { n: u32, cap: u32, stride: f32, pad: u32 }
@group(0) @binding(0) var<storage, read> src: array<vec4<u32>>;
@group(0) @binding(1) var<storage, read_write> dst: array<vec4<u32>>;
@group(0) @binding(2) var<uniform> p: P;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) id: vec3<u32>) {
  let i = id.x;
  if (i >= p.cap) { return; }
  let s = min(u32(f32(i) * p.stride), p.n - 1u);
  dst[2u * i] = src[2u * s];
  dst[2u * i + 1u] = src[2u * s + 1u];
}`;

function glProgram(gl, vs, fs, what) {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(what + ": " + gl.getShaderInfoLog(s)); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(what + ": " + gl.getProgramInfoLog(p));
  return p;
}

// → the boxes' manager, or null after a fallback (the page then keeps today's mesh curl untouched)
export async function createFlipBoxes({ gl, islandGpu }) {
  const q = new URLSearchParams(location.search);
  const num = (k, d) => { const v = Number(q.get(k)); return q.has(k) && q.get(k) !== "" && Number.isFinite(v) ? v : d; };
  const MAX_LIVE = clamp(Math.round(num("flipmax", 8)), 1, 12);
  // (step 9) ?fliph 1.08 by default: cells 0.13 m for Hb 1.75-1.81, so the 2 Hb lid at 32 m holds simRate (0.986 in one
  // quiet rep); ?fliph=1 = step 8's 0.12 m
  const HF = clamp(num("fliph", 1.08), 0.5, 2), FLOOR = clamp(num("flipfloor", FLOOR_DEF), 0.6, 4);
  const MAX_CELLS = clamp(num("flipcells", 2.8e6), 5e4, 3.4e6);   // (step 4: the 32 m box at Hb / 14 is 2.4 M cells)
  const CAPACITY = Math.round(clamp(num("flipcap", 2400000), 50000, 2600000));
  const SLOT_NODES = Math.ceil(MAX_CELLS * 1.06);    // every slot holds any box (the one made at load too)
  const VIEW = ["surface", "particles", "both"].includes(q.get("flipview")) ? q.get("flipview") : "surface";
  // (#158) debug views drawn over the normal picture, switched live from the panel (main.js) or __flip.debug:
  // ?flipshowbox=1 the boxes' outline, ?flipshowpart=1 their particles (?flipshowpartcap= at most this many a box, read every
  // ?flipshowpartevery= 2nd snap, dots at least ?flipshowpartpx= 2.5 px, over everything unless ?flipshowpartdepth=1)
  // (#158 round 3) ?flipanywhere=1: a crest gets a box wherever it breaks, not only within 250 m of the eye and in view (pickSpawn)
  const DBG = { box: q.get("flipshowbox") === "1", part: q.get("flipshowpart") === "1", anywhere: q.get("flipanywhere") === "1" };
  const SHOW_CAP = Math.round(clamp(num("flipshowpartcap", 120000), 1000, 2000000)), SHOW_EVERY = Math.round(clamp(num("flipshowpartevery", 2), 1, 30));
  const SHOW_PX = clamp(num("flipshowpartpx", 2.5), 1, 14), SHOW_DEPTH = q.get("flipshowpartdepth") === "1", BOX_PX = clamp(num("flipshowboxpx", 3), 1, 12);
  // (#158) slow-mo (main.js ?fliptime=): a stretch waits until it owes this much of a CFL step before it takes one, so a
  // slow-mo frame does not take a tiny substep (each adds the PIC part's damping); ?fliptimeacc=0: a step every frame
  const TIME_ACC = clamp(num("fliptimeacc", 0.75), 0, 1);
  const KV = Math.max(0, num("flipkv", 0)), SOR = Math.round(clamp(num("flipsor", 120), 10, 400));
  const LEAD = clamp(num("fliplead", LEAD_DEF), 0.3, 4), LOD = q.get("fliplod") === "1", RECENTRE = q.get("fliprecentre") !== "0", FREE_SIDES = q.get("flipsides") === "free", AMP = q.get("flipamp") !== "0";   // (step 4: on by default, by ?flipampk=)
  // step 3: the frame's GPU budget for all boxes, and what a substep costs (ms a cell and SOR sweep: measured)
  const BUDGET_MS = clamp(num("flipms", 14), 1, 5000), FRAME_DT = clamp(num("flipframe", 0), 0, 0.05), CFL = clamp(num("flipcfl", 1.6), 0.3, 2), MARGIN = clamp(num("flipmargin", 3), 0.5, 8), LAG_MAX = clamp(num("fliplag", 1e6), 0.2, 1e6);   // (step 4: no box is given up for lag unless ?fliplag= asks)
  // owner guidance (NOTES-3 30): one live box at a time, on the largest breaker; 20 to 30 m of the crest (?flipwide=,
  // nearest the camera; down to ?flipwidemin= when the budget asks); cells no coarser than Hb / ?fliphb= (10), and
  // Hb / ?fliphblast= (8) only when the narrowest box still does not fit; ?flipone=0 gives the stretches their boxes back
  // (step 9) 32 m kept: 28 m held simRate 0.974 but its piece of the crest breaks early and shows less tube (NOTES-9 7, 9);
  // the cost is met with cells 0.13 m instead (?fliph 1.08 below)
  const ONE = num("flipone", 1) > 0.5, WIDE = clamp(num("flipwide", 32), 8, 200), WIDE_MIN = Math.min(WIDE, clamp(num("flipwidemin", 14), 8, 200));
  const CELLS = clamp(num("fliphb", 10), 4, 20), CELLS_LAST = Math.min(CELLS, clamp(num("fliphblast", 8), 4, 20));
  // step 4: SOR iterations a substep (?flipits=) and its relaxation factor (?flipomega=); the end zones along the crest (?fliptaper= m,
  // ?fliptaperk= 1/s at the wall); the diffuse particles' emission gain (?flipspray=, 0: none) and the wave-crest potential's speed
  // threshold in wave speeds (?flipcrest=); blobs under ?flipblob= cells are not meshed; ?flipqueue= frames of box work the sea may run ahead
  const JET = clamp(num("flipjet", 0), 0, 2);   // (step 9) see vOf
  // (brief 21, Michael: drop the boost) default 0: the seeded wave, the zones' targets (and so tgtVel's velocities) and the volume
  // reference are the sea's own wave, amp 1.0. ?flipampk=1 (or =1.6) is the old boost: x (the stations' height over the box's
  // middle-line swell), at most 1.6 (on the beach scene, the cap); values in 0..1 scale toward it as before.
  const AMP_K = clamp(num("flipampk", 0), 0, 1);   // (was 1: step 6b, the owner's call for a bigger throw)   // (step 6b: 1, the owner's call for a bigger throw; 0.7 by URL for comparison (step 6 rounds 1 to 8)) how far the seeded wave is scaled toward the stations' height (round 2: 0 breaks 0.4 to 0.9 s late, 1 about 0.6 s early)
  const ITS = Math.round(clamp(num("flipits", 24), 8, 400)), OMEGA = clamp(num("flipomega", 1.6), 1, 1.95);
  const TAPER_M = clamp(num("fliptaper", 6), 0, 12), TAPER_K = clamp(num("fliptaperk", 2), 0, 20), SPRAY_GAIN = clamp(num("flipspray", 4), 0, 100), CREST = clamp(num("flipcrest", 1), 0.5, 2);
  const BLOB = Math.round(clamp(num("flipblob", 24), 0, 40))   /* (step 6b: 24, was 8: smaller detached pieces drew as grey flecks along the thrown lip; they are spray now) */, QUEUE = Math.round(clamp(num("flipqueue", 1), 1, 4));
  // step 5: ?flipshift=frame the grid moves at most two cells a frame (step 4; default: with the substeps, as far as the crest has gone)
  // ?fliptgt=lin each target column on its own straight line in time between reads (step 4; default: the read's wave carried on at the wave speed)
  // ?fliplipfoam= 2 foam only from impacts of ?flipimpg= g and no thin-sheet white (default), 1 step 4's flags, 0 step 4 without the crest flag
  // ?flipdeep= the box's floor, breaker heights under still water, with a tall bottom row of cells down to the bed (0: step 4's floor, ?flipfloor=)
  // ?flipmg= multigrid cycles a substep (0: ?flipits= SOR sweeps)  ?flipmgn=n1,n2,nc smoothing sweeps  ?flipmga= correction scale  ?flipmgw= omega  ?flipmgg= 1 V, 2 W
  // ?flipalign=0 the drawn barrel's stations keep the tracker's crest (step 4)  ?flipblend= m beyond a box's ends that follow it (12)
  // ?flipprof=1 the substep's GPU time in five parts, in the stretch's last log line
  // ?flipfollow= how much of the box's crest offset the grid's travel takes (1; 0: step 4, the tracker's speed)
  const PROBE_PAD = Math.round(clamp(num("flippad", 32), 0, 64));
  const FOLLOW = clamp(num("flipfollow", 1), 0, 1.5), FOLLOW_MAX = 12;
  // ?flipfall= when an impact needs a fall before it to make foam: 1 until that part of the lip has landed, ?flipland= s after it overturned (default 0.5); 2 always (first final proof); 0 never (first proof)
  const FALL = Math.round(clamp(num("flipfall", 1), 0, 2)), LAND_T = clamp(num("flipland", 0.9), 0, 3);   // (step 6: 0.9 s, was 0.5: the middle line overturns at 8.83 and its lip lands 9.5 to 9.75; at 0.5 the crest end that overturned at 7.7 counted as landed at 8.2 and the pressure gate whitened its curl)
  const ALIGN_FADE = q.get("flipalignfade") !== "0", ALIGN_FADE_IN = q.get("flipalignfade") !== "2";   // ?flipalignfade=0: the neighbours' lip keeps its size (rounds 2 to 5); 2 (UNRUN): it shrinks beyond the box's ends only, the drawn lip of the box's own stations stays and rides on the box's wave (the first proof's look without the slab: a double draw)
  const ALIGN = q.get("flipalign") !== "0", ALIGN_M = clamp(num("flipblend", 15), 2, 30), PROF = q.get("flipprof") === "1";
  // (step 6) the barrel's shade a column (flipShade): full where the box's own water hangs ?flipshgap= Hb (0.2) over the
  // face, spread ?flipshx= cells (5) across and along the crest. ?flipsh=0 turns the shade off (view.js reads the same flag).
  // (step 7) the jet's real thickness: in a column with a cavity under its top layer (overturned, the jet's underside over
// ?flipthgap= cells above the first surface) the top layer's thickness, in ?flipthstep= m steps (1..7, 0 = no cavity),
// packed in the field's third channel over the aeration and the shade (fftView.js flipDec); ?flipthick=0: none
const TH_ON = num("flipthick", 1) > 0, TH_GAP = clamp(num("flipthgap", 1.5), 0.5, 8), TH_STEP = clamp(num("flipthstep", 0.15), 0.03, 0.5);
// (step 8) three switches, each on by default: ?flipshadow=0 (the lip's shadow on the cavity's floor and back wall),
// ?flipmouth=0 (the sheet's reflection under the lip sees the lip, not the sky), ?flipedge=0 (the cavity's soft weight:
// off = step 7's hard per-column cavity flag). They read a second field a column (AUX), in the same atlas texture beside
// the first (texels AUXX on of each slot, no new sampler): (soft cavity weight, the lip's underside y, its top y (both
// -1e4 where there is no cavity), soft cavity x the lip's thickness)
const SW_SHADOW = num("flipshadow", 1) > 0, SW_MOUTH = num("flipmouth", 1) > 0, SW_EDGE = num("flipedge", 1) > 0;
const AUX_ON = TH_ON && (SW_SHADOW || SW_MOUTH || SW_EDGE), EDGE_R = Math.round(clamp(num("flipedger", 0), 0, 6));   // (round 2: 0; the +-2 average thinned the lip, which is ~4 columns thick)
const SH_ON = num("flipsh", FLIP_FULLMESH_MODE > 0 ? 0 : 1) > 0,   // (brief 19) off by default with the mesh drawing (flipFlags.js)
  SH_GAP = clamp(num("flipshgap", 0.2), 0.05, 2), SH_X = Math.round(clamp(num("flipshx", 5), 0, 8));   // (round 2: 0.3 Hb and 3 cells shaded a thin rim)
  // (step 6, debug round) ?flipkeep=1 every mesh triangle drawn (no "stands clear of the sheet" test); ?flipnospray=1 no spray or
  // diffuse sprites; ?flipnoaer=1 no aeration white on the mesh or the sheet; ?flipmeshdbg=2 the mesh drawn without the depth test
  // (1 and 2: flat colour, view.js)
  const SPRAY_LAND = q.get("flipsprayland") !== "0";
  // (brief 11, #157) ?fliplipspray=k: the solver's spray (drops and diffuse spray, not its foam) is drawn at k x its weight over a
  // lip still in the air as well: the breaking lip throws spray before the splash-up. 0 = step 6's rule (spray only where the
  // lip has landed). The lip's own water and its aeration are not touched.
  const LIPSPRAY = clamp(num("fliplipspray", 0), 0, 4);
  const FOAM = q.get("foam") !== "0";   // (brief 27) on by default; ?foam=0 the old look exactly
  // (brief 26 stage 2) with ?foam=1 a freed stretch's foam mask stays ~30 s (its fade 5 s -> 12 s, kept 30 s), and layFoam
  // lays more, smaller, lace-broken patches: up to 32 a frame (192 at free), each a 0.5-1.2 m splat and a smaller satellite
  // off it, brighter fresh and heavier residual; columns already dense with foam are picked less (the emission limit)
  // (brief 27) the long tail only with ?foamtail=1 (and never with ?foam=0)
  const FOAM2 = FOAM && q.get("foamtail") === "1";
  const GHOST_T = FOAM2 ? 30 : GHOST_T0, MASK_T = FOAM2 ? 12 : 5;   // (brief 26, #161) whitewater look (FOAM_VS / FOAM_FS; view.js FLIP_FOAM); off by default
  // ?fliplipsz= the in-flight spray's sprite size (x; its weight / the same): 1 = the landed spray's (round 11d: rows of bright dots along the lip from q3)
  const LIPSZ = clamp(num("fliplipsz", 1), 1, 6);
  // (brief 12, #157) ?flipmist=k: the solver sheds fine mist off the wave crest (flipKernels g2p) at k x the crest's spray rate:
  // small (0.05 m sprites), held up by air drag, short-lived (0.5-1.3 s), gone where it meets water, drawn over a lip in
  // flight as well. 0 = none (brief 11). The drops and the diffuse spray over a lip in flight stay behind ?fliplipspray.
  const MIST = clamp(num("flipmist", 0), 0, 40);
  // (brief 14, #159) ?flipradiate= 1: the seaward end zone radiates (Flather): water the box's own wave leaves behind goes back
  // out as a long wave instead of standing as a level top behind the crest; 2: both ends; 0: the sea's velocity at the ends (off)
  const RAD = Math.round(clamp(num("flipradiate", 0), 0, 2));
  // ?flipmistw= its weight (1: 0.35, the spray's 0.6 scaled; round 12c: at 1 and 0.05 m the mist was all but invisible),
  // ?flipmistsz= its sprite, m (0.05)
  const MIST_W = clamp(num("flipmistw", 1), 0, 10), MIST_SZ = clamp(num("flipmistsz", 0.05), 0.02, 0.14);
  const H_FIX = clamp(num("fliphfix", 0), 0, 0.5);   // (step 6b) ?fliphfix= m: the one box's cell size pinned (it follows the stations' mean height: p6e-fps rep 0 ran at 0.13, 246 long)
  const NOSPR = (q.get("flipnospr") || "").split(",");   // (step 6 debug) leave out sprite kinds: drops (MC spray), spray (diffuse), foam (diffuse)   // (step 6, item 5) spray sprites only where the lip has landed
  // (brief 15, #160) ?flipfullmesh=1: the box's water is drawn by its own marching-cubes mesh everywhere inside it (every triangle
  // kept), and the sea's sheet is not drawn there (view.js flipSeaFs): the sheet's vertices are the sea's grid (fftL / 256, about
  // 1 m at size 250) and cannot follow the box's 0.13 m face, whose steep part they draw as a sawtooth of long triangles
  const FULLMESH = FLIP_FULLMESH_MODE === 1, LIGHTMESH = FLIP_FULLMESH_MODE === 2;
  const MESH_CL = Math.max(1, Math.min(4, Math.round(num("flipmeshcl", 3))));   // (brief 19) the face mesh merged on k cells (mode 2; 1 = off; 3: round 19b, as fast as 2 and the same look)   // (brief 19) 2: the mesh only where the sheet cannot draw (flipFlags.js)
  const DBG_KEEP = q.get("flipkeep") === "1" || FULLMESH, DBG_NOSPRAY = q.get("flipnospray") === "1", DBG_NOAER = q.get("flipnoaer") === "1", DBG_NODEPTH = q.get("flipmeshdbg") === "2";
  const alignIn = new Uint8Array(BREAK_RAYS);
  const alignW = new Float32Array(BREAK_RAYS), alignD = new Float32Array(BREAK_RAYS), alignT = new Float32Array(BREAK_RAYS);
  const SHIFT_SUB = q.get("flipshift") !== "frame", TGT_ADV = q.get("fliptgt") !== "lin";
  // (brief 10, #155) ?flipfoamout= m: each of the box's foam emitters (layFoam) also lays a copy past the box's nearer end
  // along the crest, at the same place across it, d in [0, m] beyond the end, its strength x (1 - d / m): the box's own
  // whitewater carried into the sea's foam cover, which fades it as its own. 0 = step 9 (the foam stops at the box).
  const FOAM_OUT = clamp(num("flipfoamout", 0), 0, 30);
  // (brief 11, #156) ?fliphold=k 1/s: the wave's body (not the lip) nudged toward the sea's velocity (flipKernels relax), the
  // box's crest held to the sea's crest; 0 = brief 10 (the box's wave outruns the tracker's by 8 to 12 m by the break)
  const HOLD = clamp(num("fliphold", 0), 0, 20);
  // ?flipholdrel= 1: the hold lets go (over 0.3 s) once the box's middle line has overturned, 2: once any line has; 0: never
  // (round 11a: held all through, the box lines up but its tube is a third of off's)
  const HOLD_REL = Math.round(clamp(num("flipholdrel", 0), 0, 2));
  // ?flipholdamp=1: the sea's velocity the body is nudged toward is scaled by the box's crest height over the sea's (middle
  // line, 1 to 2, low-passed), so the hold moves the wave back without draining it to the sea's breaking-limited height
  // (round 11a/b: the tube went to a third of off's)
  const HOLD_AMP = num("flipholdamp", 0) > 0;
  const holdOf = (b, t) => {
    if (!(HOLD > 0) || !HOLD_REL || !b.tOver) return HOLD;
    let t0 = -1;
    if (HOLD_REL === 1) t0 = b.tOver[b.tOver.length >> 1];
    else for (const v of b.tOver) if (v >= 0 && (t0 < 0 || v < t0)) t0 = v;
    return t0 < 0 ? HOLD : HOLD * (1 - sstep(t0, t0 + 0.3, t));
  };
  const LIPFOAM = clamp(Math.round(num("fliplipfoam", 2)), 0, 2), IMP_G = clamp(num("flipimpg", 8), 2, 60);
  const DEEP = clamp(num("flipdeep", 0.6), 0, 4), TALL = DEEP > 0;
  const MGN = (q.get("flipmgn") || "").split(",").map((v) => (v === "" ? NaN : Number(v)));
  const MG_OPT = { cycles: Math.round(clamp(num("flipmg", 1), 0, 4)), n1: Math.round(clamp(MGN[0] >= 0 ? MGN[0] : 2, 0, 8)), n2: Math.round(clamp(MGN[1] >= 0 ? MGN[1] : 3, 1, 8)), nc: Math.round(clamp(MGN[2] > 0 ? MGN[2] : 16, 1, 64)),
    omega: clamp(num("flipmgw", 1.3), 0.8, 1.7), omegaC: 1.5, alpha: clamp(num("flipmga", 1.6), 1, 2), gamma: Math.round(clamp(num("flipmgg", 2), 1, 2)) };
  const floorOf = (bed, y0) => (TALL ? bed : Math.max(bed, y0));   // the bed a column's water stands on (step 4: the box's false floor where the bed is deeper)
  const ITS_FIX = Math.round(clamp(num("flipits", 0), 0, 400)), ITS_MIN = Math.round(clamp(num("flipitsmin", 24), 8, 400)), BIG = clamp(num("flipbig", 0.8), 0, 1);
  globalThis.__flipDtCap = clamp(num("flipdtcap", 0.2), 0.05, 0.3);   // (step 9: 0.20 with the 2 Hb lid, the brief's first backstop; ?flipdtcap=0.18 = step 8)   // (step 6b: 0.18 s for flipampk 1; step 5: 0.14 s, fewer sea frames to draw beside the box; lag stays under 0.2 s)   // (main.js: the sea's longest step, for a look at slow frames)
  let hSeen = 0;   // the largest breaker a plan was asked for lately (fades over 30 s)
  // the sea time of a frame once the boxes run too (the frames get longer by about what the boxes cost): what a plan pays for
  const planFrame = () => FRAME_DT || Math.min(0.05, 1.1 * frameDt + 1.5e-3 * BUDGET_MS);
  let msIter = clamp(num("flipcost", 1.8e-7), 1e-9, 1e-5), frameDt = FRAME_DT || 1 / 30, costFrom = q.has("flipcost") ? "url" : "guess";
  const itsFor = (ny) => (ONE ? ITS : ITS_FIX || clamp(Math.round(SOR * ny / 200), Math.min(ITS_MIN, SOR), SOR));   // (0.6 a cell of height, 24 at least: round 3)        // SOR sweeps: with the grid's height
  const subMs = (cells, its) => cells * msIter * (2 * its + 25);                            // GPU ms a substep of a box
  const dtPlan = (h, c) => Math.min(1 / 30, CFL * h / (U_PLAN * Math.max(c, 1)));           // the step a box is expected to take at its break

  let dead = false, reason = "";
  const boxes = [], groups = [], slots = [], past = [], ghosts = [], orphans = [], foamQ = [];
  const tot = { spawned: 0, freed: 0, steps: 0, skipped: 0, stretches: 0, late: 0, capped: 0, overBudget: 0, lagged: 0, snaps: 0, snapBusy: 0, foamLaid: 0, meshMs: 0, meshN: 0, meshMsMax: 0, meshKeptMax: 0, meshNvMax: 0 };
  let nextId = 1, nextGroup = 1, lastSpawnTry = -1, cutAt = null;
  const fail = (why) => {
    if (dead) return null;
    dead = true; reason = String(why && why.message ? why.message : why);
    for (const s of slots) { try { s.solver.destroy(); } catch { /* the device may be gone */ } }
    slots.length = 0; boxes.length = 0; groups.length = 0; ghosts.length = 0; orphans.length = 0; foamQ.length = 0;
    delete globalThis.__flipDraw; delete globalThis.__flipSeaDraw; delete globalThis.__oceanFlipFoamK;   // (__flipSea stays: it turns the sea's fields off)
    flipFallback(reason);
    return null;
  };

  const gpu = await initFlipGpu();
  if (!gpu.ok) return fail(gpu.reason);
  const { device } = gpu;
  gpu.onLost((r) => fail(r));
  device.addEventListener("uncapturederror", (e) => { console.error("[flip] GPU error: " + e.error.message); fail("GPU error: " + e.error.message); });
  let sprayProg, partProg, diffProg, SU = {}, PU = {}, DU = {}, atlas = null;
  try {
    // every WGSL module compiles before anything is made, so one load reports every compile error
    await flipCompileAll(device, [...flipSolverSources(BOX_BED_WGSL, { box: true }), ...flipSurfaceSources(flipPrelude(BOX_BED_WGSL), VCAP, ICAP, { box: true, blob: BLOB, thin: LIPFOAM !== 2 })]);
    sprayProg = glProgram(gl, SPRAY_VS, SPRAY_FS, "flip spray");
    for (const k of ["viewProj", "uTau", "uPx", "uK", "dayTint", "uFr", "uLand", "uLip", "uLipSz"]) SU[k] = gl.getUniformLocation(sprayProg, k);
    diffProg = FOAM ? glProgram(gl, FOAM_VS, FOAM_FS, "flip foam") : glProgram(gl, DIFF_VS, SPRAY_FS, "flip diffuse");
    for (const k of ["viewProj", "uFrame", "uTau", "uPx", "uK", "dayTint", "uLand", "uKinds", "uLip", "uLipSz", "uMist", ...(FOAM ? ["uEye"] : [])]) DU[k] = gl.getUniformLocation(diffProg, k);
    // the sea's atlas of stretch fields (RGBA16F, filtered): height, weight, overhang, foam mask
    { const t0 = gl.getParameter(gl.TEXTURE_BINDING_2D);
      atlas = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, atlas);
      gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, AW, SLOT_H * SLOTS);
      for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
      gl.bindTexture(gl.TEXTURE_2D, t0); }
    partProg = glProgram(gl, PART_VS, PART_FS, "flip particles");
    for (const k of ["viewProj", "uFrame", "uPx", "uC", "uClip", "uSz"]) PU[k] = gl.getUniformLocation(partProg, k);
  } catch (e) { return fail(e); }

  // ---- GL state kept out of the page's way ----
  function withBuffers(vao, fn) {
    const vao0 = gl.getParameter(gl.VERTEX_ARRAY_BINDING), ab0 = gl.getParameter(gl.ARRAY_BUFFER_BINDING);
    gl.bindVertexArray(vao);
    try { fn(); } finally { gl.bindVertexArray(vao0); gl.bindBuffer(gl.ARRAY_BUFFER, ab0); }
  }
  // the diffuse particles' two vec4 (position, life | velocity, kind), 32 B each
  function diffAttribs(vao, bo) {
    withBuffers(vao, () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, bo);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 32, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 4, gl.FLOAT, false, 32, 16);
    });
  }
  function makeGl() {
    // svao: the mesh for the sea's program (x, z | y, normal x, normal z, in the tile: 24 B; its attributes are placed
    // when it is first drawn: drawSea); yvao: the spray's points (position, velocity, age: 28 B); pvao: debug particles
    const g = { svao: gl.createVertexArray(), svbo: gl.createBuffer(), sibo: gl.createBuffer(), sni: 0, sKey: "", yvao: gl.createVertexArray(), ybo: gl.createBuffer(), ny: 0, yT: 0,
      pvao: gl.createVertexArray(), pbo: gl.createBuffer(), np: 0, dvao: gl.createVertexArray(), dbo: gl.createBuffer(), nd: 0, dT: 0 };
    withBuffers(g.svao, () => { gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, g.sibo); });
    withBuffers(g.yvao, () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.ybo);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
      gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
    });
    diffAttribs(g.dvao, g.dbo);
    withBuffers(g.pvao, () => {
      gl.bindBuffer(gl.ARRAY_BUFFER, g.pbo);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, PARTICLE_BYTES, 0);
      gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PARTICLE_BYTES, 16);
      gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, PARTICLE_BYTES, 12);
    });
    return g;
  }

  // ---- the pool: a slot is one solver with its buffers, pipelines and mesh; a spawn loads a scene into a free one ----
  async function acquire(scene, cap = SLOT_NODES) {
    const nodes = Math.max(cap, (scene.nx + 1) * (scene.ny + 1) * (scene.nz + 1));
    let s = slots.find((x) => !x.busy && x.solver.nodesCap >= nodes);
    if (s) { s.solver.load(scene); s.surface.rebind(); s.surface.resetRead(); }
    else {
      const small = slots.find((x) => !x.busy);
      if (small) { small.solver.destroy(); slots.splice(slots.indexOf(small), 1); }   // free but too small: replaced
      const solver = await createFlipSolver(gpu, { ...scene, capacity: CAPACITY, nodesCap: nodes, bedWgsl: BOX_BED_WGSL, box: true,
        alpha: num("flipalpha", FLIP_ALPHA), kv: KV, sorIters: SOR, freeSides: FREE_SIDES });
      const surface = await createFlipSurface(gpu, solver, flipPrelude(BOX_BED_WGSL), { vcap: VCAP, icap: ICAP, box: true, blob: BLOB, thin: LIPFOAM !== 2 });
      s = { solver, surface, gl: makeGl(), partStage: null };
      slots.push(s);
    }
    s.busy = true; s.gl.sni = 0; s.gl.np = 0; s.gl.ny = 0; s.gl.nd = 0; s.gl.nq = 0; s.partBusy = false;
    return s;
  }

  // one slot at load: its pipelines are compiled and its buffers made before the first crest needs them
  try {
    const n = 9 * 9 * 9;
    const warm = await acquire({ nx: 8, ny: 8, nz: 8, h: 0.2, origin: [0, -1, 0], waveSpeed: 1, phi0: new Float32Array(n).fill(1), vel0: new Float32Array(n * 4),
      particles: new Float32Array(8), count: 0, seed: 1, track: { nxT: 16, nz: 8, ox: 0, oz: 0, bed: new Float32Array(128).fill(-0.5), tgt: new Float32Array(512) } });
    // (step 4: no cost reading at load. A box's size is a function of the breaker height and the cell size only; the cost of
    // a cell and sweep is still measured from the live boxes' timed substeps, for the logs)
    warm.busy = false;
  } catch (e) { return fail(e); }
  if (dead) return null;

  // ---- the lip tracker's stations ----
  const R = LIP_ROWS * 4;
  const stOf = (d, qi) => { const o = qi * R; return { x: d[o], z: d[o + 1], hx: d[o + 2], hz: d[o + 3], d: d[o + 4], H: d[o + 5], tau: d[o + 6], str: d[o + 7], k: d[o + 8], c: d[o + 9], hb: d[o + 10], aL: d[o + 11], Tb: d[o + 14] }; };
  const toLocal = (b, x, z) => { const rx = x - b.O[0], rz = z - b.O[1]; return [rx * b.ex[0] + rz * b.ex[1], rx * b.ez[0] + rz * b.ez[1]]; };
  const toWorld = (b, X, Z) => [b.O[0] + X * b.ex[0] + Z * b.ez[0], b.O[1] + X * b.ex[1] + Z * b.ez[1]];
  // how far inside a stretch's footprint (all its boxes) a point is (m; under 0: outside)
  const insideG = (g, x, z) => { const rx = x - g.O[0], rz = z - g.O[1], X = rx * g.ex[0] + rz * g.ex[1], Z = rx * g.ez[0] + rz * g.ez[1], x0 = g.shift * g.h; return Math.min(X - x0, x0 + g.nx * g.h - X, Z, g.W - Z); };

  // ---- spawn timing (2b fix): a crest gets its boxes only as a station's tau crosses -lead ----
  // armed: the station's tau went from under -lead to -lead or over it between two frames, and is still within the
  // grace. A crest that is already nearer its break when the page loads (or flip turns on) never arms: it is left to
  // the mesh lip and the next crest is waited for.
  const prevTau = new Float32Array(BREAK_RAYS).fill(NaN), armed = new Uint8Array(BREAK_RAYS), wasArmed = new Uint8Array(BREAK_RAYS), said = new Uint8Array(BREAK_RAYS);
  function crossings(lip) {
    const d = lip.data;
    for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
      const tau = d[qi * R + 6], p = prevTau[qi];
      if (p === p && p < -LEAD && tau >= -LEAD && tau - p < 0.5) { armed[qi] = 1; wasArmed[qi] = 1; }
      if (tau < -LEAD) { armed[qi] = 0; wasArmed[qi] = 0; said[qi] = 0; }
      else if (tau > -LEAD + GRACE) armed[qi] = 0;
      prevTau[qi] = tau;
    }
  }
  // the plunging stations past the window with no box over them, said once a crest
  let skipAcc = null;
  function saySkips(lip, t) {
    const d = lip.data; let nLoad = 0, nLate = 0, lo = Infinity, hi = -Infinity;
    for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
      const s = stOf(d, qi);
      if (said[qi] || s.str < 0.5 || s.H < 0.5 || s.tau <= -LEAD + GRACE || s.tau > 0.5) continue;
      said[qi] = 1;
      if (groups.some((g) => insideG(g, s.x + s.hx * s.d, s.z + s.hz * s.d) > -1)) continue;
      if (wasArmed[qi]) nLate += 1; else nLoad += 1;
      lo = Math.min(lo, s.tau); hi = Math.max(hi, s.tau);
    }
    if (nLoad + nLate > 0) {
      tot.late += nLoad + nLate;
      const a = skipAcc || (skipAcc = { t0: t, load: 0, late: 0, lo: Infinity, hi: -Infinity });
      a.load += nLoad; a.late += nLate; a.lo = Math.min(a.lo, lo); a.hi = Math.max(a.hi, hi);
    }
    // (one line for half a second of the sea's time: the stations of a crest pass the window one after the other)
    if (skipAcc && t - skipAcc.t0 >= 0.5) {
      const a = skipAcc; skipAcc = null;
      console.info(`[flip] skip ${JSON.stringify({ t: [+a.t0.toFixed(2), +t.toFixed(2)], stations: a.load + a.late, tau: [+a.lo.toFixed(2), +a.hi.toFixed(2)], lead: LEAD, alreadyInside: a.load, crossedWithoutBox: a.late,
        why: "alreadyInside: the crest was nearer its break than the lead when the page loaded, flip turned on or it began to plunge (the next crest is waited for); crossedWithoutBox: out of view, over the budget, or off the stretch laid" })}`);
    }
  }

  // ---- spawn: the best plunging station whose crest has just crossed -lead, and the stretch round it ----
  function pickSpawn(lip, f) {
    const d = lip.data, V = globalThis.__oceanView, ANY = DBG.anywhere;   // (#158: ANY skips the eye's distance and view tests)
    const hasEye = !!(V && V.vp && V.eye);
    if (!hasEye && !ANY) return null;
    let best = null;
    for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
      if (!armed[qi]) continue;
      const s = stOf(d, qi);
      if (s.str < 0.5 || s.H < 0.5) continue;
      const cx = s.x + s.hx * s.d, cz = s.z + s.hz * s.d;
      if (groups.some((g) => insideG(g, cx, cz) > -1)) continue;
      const dist = hasEye ? Math.hypot(cx - V.eye[0], V.eye[1], cz - V.eye[2]) : 100;
      if (!ANY) {
        if (dist > 250) continue;
        const m = V.vp, y = 0.5 * s.H;
        const cw = m[3] * cx + m[7] * y + m[11] * cz + m[15];
        if (cw <= 0.05) continue;
        const nxp = (m[0] * cx + m[4] * y + m[8] * cz + m[12]) / cw, nyp = (m[1] * cx + m[5] * y + m[9] * cz + m[13]) / cw;
        if (Math.abs(nxp) > 1.15 || Math.abs(nyp) > 1.15) continue;
      }
      const prio = s.H * s.str / Math.max(dist, 20);
      if (!best || prio > best.prio) best = { qi, s, prio, dist, cx, cz };
    }
    if (!best) return null;
    // the stretch round it: the same crest (no jump of the crest's place), plunging, and none of it past the window
    // (those stations were never armed, or lost their grace)
    const s0 = best.s, run = [best.qi];
    for (const dir of [-1, 1]) {
      let prev = s0;
      for (let j = 1; j < 200; j += 1) {
        const qi = (best.qi + dir * j + BREAK_RAYS) % BREAK_RAYS, s = stOf(d, qi);
        if (s.str < 0.2 || Math.abs(s.d - prev.d) > 2.5 || s.tau > -LEAD + GRACE || s.tau < s0.tau - TAU_RUN) break;   // (TAU_RUN: the later part of the crest is planned now and made when it crosses)
        if (groups.some((g) => insideG(g, s.x + s.hx * s.d, s.z + s.hz * s.d) > -1)) break;
        if (dir < 0) run.unshift(qi); else run.push(qi);
        prev = s;
      }
    }
    return { ...best, run, t: f.simTime };
  }

  // The boxes of a stretch: one frame, size, grid and floor for all of them, a bed strip each (PLAN.md "Box size").
  // room: the boxes the budget still has. With too few for the whole stretch, the part nearest the camera is laid.
  // avail (step 3): the GPU ms a frame the stretch may cost. The plan's cell size (Hb / 14) is kept when the stretch
  // then keeps up with the sea; otherwise the cells are made coarser, 7 % at a time and up to Hb / 5, until it does;
  // a stretch that would still cost too much gets fewer boxes, or none (null, said by the caller).
  let layoutWhy = "";
  function layout(pick, lip, f, adv = 0, room = MAX_LIVE, avail = BUDGET_MS) {
    layoutWhy = "";
    const d = lip.data, I = f.I, all = pick.run.map((qi) => stOf(d, qi)), V = globalThis.__oceanView;
    let hx = 0, hz = 0;
    for (const s of all) { hx += s.hx * s.str; hz += s.hz * s.str; }
    const hl = Math.hypot(hx, hz) || 1; hx /= hl; hz /= hl;
    const ex = [hx, hz], ez = [-hz, hx];
    // a station's crest along the crest line (ez) and along the heading (ex), from the picked one's
    const zc = (s) => (s.x + s.hx * s.d - pick.cx) * ez[0] + (s.z + s.hz * s.d - pick.cz) * ez[1];
    const xc = (s) => (s.x + s.hx * s.d - pick.cx) * ex[0] + (s.z + s.hz * s.d - pick.cz) * ex[1];
    const mean = (g, list) => { let a = 0, w = 0; for (const s of list) { a += g(s) * s.str; w += s.str; } return a / Math.max(w, 1e-6); };
    const hOf = (H) => clamp(H / 14, 0.08, 0.20) * Math.max(HF, LOD ? clamp(pick.dist / 80, 1, 1.6) : 1);
    const bedAt = (x, z) => sandbarBed(x, z, f.depth, I);
    const camZ = V && V.eye ? (V.eye[0] - pick.cx) * ez[0] + (V.eye[2] - pick.cz) * ez[1] : 0;
    let fit = all, G = null, mul = 1, trimmed = false, wide = ONE ? WIDE : 1e9;
    let zA = Infinity, zB = -Infinity;
    for (const s of all) { const z = zc(s); zA = Math.min(zA, z); zB = Math.max(zB, z); }
    if (ONE) {
      // (step 4) The one box: WIDE metres of the crest (its end taper zones included), nearest the camera where the
      // plunging run is longer. Its dims are a function of the breaker height and the cell size only: h = Hb / 14 to
      // the centimetre, the sizes in breaker heights from that h, the floor from the break depth to a quarter metre.
      // No cost reading and no bend of the crest goes into them: the same URL gives the same box.
      const z0 = zB - zA > WIDE ? clamp(camZ, zA + 0.5 * WIDE, zB - 0.5 * WIDE) : 0.5 * (zA + zB);
      fit = all.filter((s) => Math.abs(zc(s) - z0) <= 0.5 * WIDE);
      if (fit.length < 6) return null;
      const Hb = mean((s) => s.H, fit), hb = mean((s) => s.hb, fit), c = mean((s) => s.c, fit), k = mean((s) => s.k, fit);
      const hMul = Math.max(HF, LOD ? clamp(pick.dist / 80, 1, 1.6) : 1), h = H_FIX > 0 ? H_FIX : Math.max(0.05, Math.floor(hOf(Hb) * 100 + 1e-6) / 100),   // (down to the centimetre: Hb / 14 or finer; round 1's rounding put this scene's 0.1257 to 0.127 m a hair from a step)
        HbS = 14 * h / hMul, hbS = Math.max(0.25, Math.round(hb * 4) / 4);
      const nx = Math.round((BEHIND + AHEAD) * HbS / h), y0 = TALL ? -Math.min(FLOOR * hbS, DEEP * HbS) : -FLOOR * hbS, ny = Math.max(13, Math.ceil((TOP * HbS - y0) / h - 1e-6)), nz = Math.min(SLOT_H, Math.round(WIDE / h));
      if (nx * ny * nz > MAX_CELLS || PER_COL * nx * nz > CAPACITY) { layoutWhy = `the box (${nx} x ${ny} x ${nz}) is over ?flipcells= ${MAX_CELLS} or ?flipcap= ${CAPACITY}`; return null; }
      let zmin = Infinity, zmax = -Infinity;
      for (const s of fit) { const z = zc(s); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); }
      const its = itsFor(ny);
      G = { Hb, hb, c, k, h, hPlan: hOf(Hb), nx, ny, nz, N: 1, y0, total: nz, xBack: mean(xc, fit) + adv - BEHIND * HbS, zMid: z0, zmin, zmax, spreadRaw: 0, capped: fit.length < all.length, stations: fit.length, of: all.length, its,
        cost: subMs(nx * ny * nz, its) * planFrame() / dtPlan(h, c) };
    }
    for (let it = 0; it < 120 && !G; it += 1) {
      // the stretch of crest the box takes: `wide` metres of it, nearest the camera
      if (zB - zA > wide) { const z0 = clamp(camZ, zA + 0.5 * wide, zB - 0.5 * wide); fit = all.filter((s) => Math.abs(zc(s) - z0) <= 0.5 * wide); }
      if (fit.length < 6) return null;
      const Hb = mean((s) => s.H, fit), hb = mean((s) => s.hb, fit), c = mean((s) => s.c, fit), k = mean((s) => s.k, fit), hPlan = hOf(Hb), h = hPlan * mul;
      let zmin = Infinity, zmax = -Infinity, xmin = Infinity, xmax = -Infinity;
      for (const s of fit) { const z = zc(s), x = xc(s); zmin = Math.min(zmin, z); zmax = Math.max(zmax, z); xmin = Math.min(xmin, x); xmax = Math.max(xmax, x); }
      // the crest's own spread along the heading (a bent break line, stations breaking up to TAU_RUN apart) lengthens the box
      const spreadRaw = xmax - xmin, spread = Math.min(spreadRaw, SPREAD * Hb);
      const xBack = (spreadRaw <= spread ? xmin : mean(xc, fit) - 0.5 * spread) + adv - BEHIND * Hb;
      const nx = Math.round(((BEHIND + AHEAD) * Hb + spread) / h);
      // the floor: the deepest bed under the stretch at spawn, but no deeper than FLOOR break depths (a false floor there)
      let minBed = Infinity;
      for (let i = 0; i <= 8; i += 1) for (let j = 0; j <= 16; j += 1) {
        const X = xBack + (i / 8) * nx * h, Z = zmin + (j / 16) * (zmax - zmin);
        minBed = Math.min(minBed, bedAt(pick.cx + X * ex[0] + Z * ez[0], pick.cz + X * ex[1] + Z * ez[1]));
      }
      const y0 = Math.max(minBed - h, -FLOOR * hb), ny = Math.max(13, Math.ceil((TOP * Hb - y0) / h));
      const nzMax = Math.min(Math.floor(CAPACITY / (PER_COL * nx)), Math.floor(MAX_CELLS / (nx * ny)), SLOT_H);
      if (nzMax < OV + 12) return null;
      const want = Math.max(Math.round((zmax - zmin) / h), Math.min(24, nzMax));
      const need = Math.max(1, Math.ceil((want - OV) / (nzMax - OV)));
      if (need > room && !trimmed) {
        // not the whole stretch: the window of `room` boxes nearest the camera
        const Ww = (room * (nzMax - OV) + OV) * h, z0 = clamp(camZ, zmin + 0.5 * Ww, Math.max(zmin + 0.5 * Ww, zmax - 0.5 * Ww));
        fit = all.filter((s) => Math.abs(zc(s) - z0) <= 0.5 * Ww); trimmed = true;
        continue;
      }
      const N = Math.min(need, room), nz = Math.min(nzMax, Math.ceil((want + (N - 1) * OV) / N)), total = N * nz - (N - 1) * OV;
      // what it costs a frame: its boxes' substeps at the step they take when the wave breaks
      const its = itsFor(ny), per = subMs(nx * ny * nz, its) * planFrame() / dtPlan(h, c), cost = N * per;
      if (cost > avail) {
        if (h * 1.04 <= clamp(Hb / CELLS, 0.08, 0.45) && nx / 1.04 >= 24) { mul *= 1.04; trimmed = false; fit = all; continue; }
        if (ONE && wide > WIDE_MIN + 0.01 && zB - zA > WIDE_MIN) { wide = Math.max(WIDE_MIN, 0.88 * Math.min(wide, zB - zA)); trimmed = false; fit = all; continue; }
        if (h * 1.04 <= clamp(Hb / CELLS_LAST, 0.08, 0.45) && nx / 1.04 >= 24) { mul *= 1.04; trimmed = false; fit = all; continue; }
        const can = Math.floor(1.15 * avail / per);
        if (can < 1) return null;
        if (can < N) { room = can; trimmed = false; fit = all; continue; }
      }
      G = { Hb, hb, c, k, h, hPlan, nx, ny, nz, N, y0, total, xBack, zMid: 0.5 * (zmin + zmax), zmin, zmax, spreadRaw, capped: fit.length < all.length || need > room, stations: fit.length, of: all.length, its, cost };
    }
    if (!G) return null;
    const { Hb, hb, c, k, h, nx, ny, nz, N, y0 } = G, W = G.total * h;
    const O = [pick.cx + ex[0] * G.xBack + ez[0] * (G.zMid - 0.5 * W), pick.cz + ex[1] * G.xBack + ez[1] * (G.zMid - 0.5 * W)];
    const aL = lipLandTime(Hb, c);
    let tauMax = -Infinity, tauMin = Infinity;
    for (const s of fit) { tauMax = Math.max(tauMax, s.tau); tauMin = Math.min(tauMin, s.tau); }
    const life = -tauMin + aL + BORE_T + FADE_T;
    // the boxes travel with the crest until it is at the waterline (bed at -0.3 m, the mean over the boxes' middle lines), then stay
    let travel = 0;
    for (let t = 0; t < N; t += 1) {
      const Z = (t * (nz - OV) + 0.5 * nz) * h; let tr = 0;
      for (const lim = c * life; tr < lim; tr += h) {
        const X = BEHIND * Hb + tr;
        if (bedAt(O[0] + X * ex[0] + Z * ez[0], O[1] + X * ex[1] + Z * ez[1]) > -0.3) break;
      }
      travel += tr / N;
    }
    const maxShift = Math.min(4000 - nx, Math.floor((travel + (FOLLOW > 0 ? FOLLOW_MAX : 0)) / h));
    const nxT = nx + maxShift + 4;
    let hd = 0;   // the stations' headings against the frame's, degrees (the most)
    for (const s of fit) hd = Math.max(hd, Math.abs(Math.atan2(s.hx * ez[0] + s.hz * ez[1], s.hx * ex[0] + s.hz * ex[1])) * 180 / Math.PI);
    const cx = Math.min(nx, AW), cz = Math.min(G.total, SLOT_H);
    const g = { id: 0, tiles: [], ex, ez, O, W, h, nx, ny, nz, y0, nxT, Hb, hb, c, k, aL, tauMax, tauMin, maxShift, shift: 0, pick, adv,
      tSpawn: f.simTime, spreadRaw: G.spreadRaw, headings: hd, capped: G.capped, stations: G.stations, of: G.of, dist: pick.dist, bedAt,
      // step 3: its clock (the time its live boxes are at), its share of the frame's budget, and its field for the sea
      t: f.simTime, lag: 0, lagMax: 0, lagShown: 0, clockLagMax: 0, subMax: 0, credit: 0, cost: G.cost, its: G.its, hPlan: G.hPlan, forceOut: -1, totNz: G.total, slot: -1, cx, cz, dispShift: 0, dirty: false,
      field: new Float32Array(cx * cz * 4), fieldAux: AUX_ON && cx <= AUXX ? new Float32Array(cx * cz * 4) : null, pz: new Float32Array(G.total), wz: new Float32Array(G.total), foamMask: new Float32Array(nxT * G.total), foamAny: 0 };
    for (let t = 0; t < N; t += 1) {
      const zOff = t * (nz - OV), Ot = [O[0] + ez[0] * zOff * h, O[1] + ez[1] * zOff * h];
      g.tiles.push({ id: 0, grp: g, idx: t, zOff, lo: null, hi: null, q0: pick.qi, run: [pick.run[0], pick.run[pick.run.length - 1]], stations: 0, Hb, hb, c, k, h, nx, ny, nz, nxT, y0, W: nz * h, O: Ot, ex, ez, bed: null, tgt: null,
        // the part of the stretch that is this box's own (the stations there are its stations), along the crest from the stretch's origin
        // (and no further than the stretch's own stations: the ones next to it that are already past the window are not its)
        own: [Math.max(zOff * h + (t > 0 ? ZW * h : -1), G.zmin - (G.zMid - 0.5 * W) - 0.05), Math.min(zOff * h + (t < N - 1 ? (nz - ZW) * h : nz * h + 1), G.zmax - (G.zMid - 0.5 * W) + 0.05)],
        aL, tau0: 0, pick, adv, maxShift, dist: pick.dist, prio: pick.prio, shift: 0, phase: "plan", live: false, building: false, history: [], mesh: null,
        tAsk: f.simTime, tSpawn: 0, tBreak: 0, tLand: 0, tFade: 0, tFree: 0, oceanVolume: 0, lastFull: -1, probe: null, steps: 0, substeps: 0, lastLog: -1,
        cells: nx * ny * nz, its: G.its, snap: null, tSnap0: -1, statSeen: 0, kNow: 0 });
    }
    return g;
  }
  // a box's bed strip and target (made when the box is: a planned box that never spawns costs nothing)
  function ensureBed(b) {
    if (b.bed) return;
    const { nxT, nz, h, O, ex, ez } = b, bed = new Float32Array(nxT * nz);
    for (let kz = 0; kz < nz; kz += 1) for (let i = 0; i < nxT; i += 1) {
      const X = (i + 0.5) * h, Z = (kz + 0.5) * h;
      bed[kz * nxT + i] = b.grp.bedAt(O[0] + X * ex[0] + Z * ez[0], O[1] + X * ex[1] + Z * ez[1]);
    }
    b.bed = bed; b.tgt = new Float32Array(nxT * nz * 4);
  }
  // the tau of a box's own stations now: { n, max, mean } over the plunging stations whose crest is in its part of the stretch
  function tileTau(b, lip) {
    const g = b.grp, d = lip.data, x0 = g.shift * g.h, x1 = x0 + g.nx * g.h;
    let n = 0, max = -Infinity, sum = 0, w = 0;
    for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
      const o = qi * R, str = d[o + 7];
      if (!(str >= 0.2)) continue;
      const rx = d[o] + d[o + 2] * d[o + 4] - g.O[0], rz = d[o + 1] + d[o + 3] * d[o + 4] - g.O[1];
      const X = rx * g.ex[0] + rz * g.ex[1], Z = rx * g.ez[0] + rz * g.ez[1];
      if (Z < b.own[0] || Z > b.own[1] || X < x0 - 3 || X > x1 + 3) continue;
      n += 1; max = Math.max(max, d[o + 6]); sum += d[o + 6] * str; w += str;
    }
    return { n, max, mean: w > 0 ? sum / w : 0 };
  }
  // the live boxes of a stretch, their neighbours (only live ones count) and what each draws of itself along the crest:
  // the neighbour on the high-z side has the seam, a cell inside this box's wall (where both hold the same φ)
  const liveOf = (g) => g.tiles.filter((b) => b.live);
  function relink(g) {
    for (const b of g.tiles) {
      if (!b.live) { b.lo = b.hi = null; continue; }
      const lo = g.tiles[b.idx - 1], hi = g.tiles[b.idx + 1];
      b.lo = lo && lo.live ? lo : null; b.hi = hi && hi.live ? hi : null;
      b.slot.solver.setNeighbours(b.lo ? b.lo.slot.solver : null, b.hi ? b.hi.slot.solver : null, OV);
    }
  }
  const clipOf = (b) => [b.lo ? (OV - 1) * b.h : -1, b.hi ? (b.nz - 1) * b.h : b.W + 1];
  const bedCol = (b, X, Z) => { // the track's bed, bilinear (the WGSL bedY)
    const gx = X / b.h - 0.5, gz = Z / b.h - 0.5, i0 = Math.floor(gx), k0 = Math.floor(gz), fx = gx - i0, fz = gz - k0;
    const at = (i, k) => b.bed[clamp(k, 0, b.nz - 1) * b.nxT + clamp(i, 0, b.nxT - 1)];
    return (at(i0, k0) * (1 - fx) + at(i0 + 1, k0) * fx) * (1 - fz) + (at(i0, k0 + 1) * (1 - fx) + at(i0 + 1, k0 + 1) * fx) * fz;
  };

  // ---- the sea's height at the box's columns (islandGpu.gridProbe) ----
  // The probe's texel is (the drawn height, the swell's height with the wind sea, ...). The box takes the swell
  // (PLAN.md "Seeding": the sines and shoaling the sea is drawn with, without the lip's shaping), faded out over the
  // last 0.7 m of depth as the sea's own sheet is. Not the drawn height: under about 6 m of water that is the island's
  // shallow-water solver, which has already turned the wave into a flat-topped bore ahead of the crest.
  const ETA_DRAWN = q.get("flipeta") === "drawn", DIAG = q.get("flipdiag") === "1";
  const seaEta = (data, m, bed, amp = 1) => {
    if (ETA_DRAWN) return data[m * 4];
    const e = data[m * 4 + 1] * amp;
    return Number.isFinite(e) ? Math.max(e * sstep(0.02, 0.7, Math.max(0, -bed)), bed + 0.02) : NaN;
  };
  const cellWorld = (b, i, k, s) => toWorld(b, (s + i + 0.5) * b.h, (k + 0.5) * b.h);
  // (step 5, round 4) pad: columns read in front of the box as well. Until the next read comes the box moves on, by more than
  // the wave where it follows its own crest: without them the front zone had no target for up to 8 columns at a 0.12 s sea
  // step, the new front columns came in empty and the box drained (p5c-37-12: volume -100 %).
  function probeFull(b, f, sync, pad = 0) {
    const o = cellWorld(b, 0, 0, b.shift);
    return islandGpu.gridProbe(b.nx + pad, b.nz, [{ x: 0, y: 0, w: b.nx + pad, h: b.nz, o, ax: [b.ex[0] * b.h, b.ex[1] * b.h], az: [b.ez[0] * b.h, b.ez[1] * b.h] }], f.oceanTex, f.L, f.N, f.r2, f.hs, sync);
  }
  // a probe's heights into the track-sized target (η, ∂η/∂t from the last read of the same column, its time, 1)
  function applyProbe(b, pr, data) {
    const { nx, nz, nxT, tgt } = b, s = pr.shift, W = nx + (pr.pad || 0);
    const put = (i, k, eta) => {
      const I = i + s;
      if (I < 0 || I >= nxT || !Number.isFinite(eta)) return;
      const o = (k * nxT + I) * 4;
      if (tgt[o + 3] > 0.5) { const dt = pr.t - tgt[o + 2]; if (dt > 1e-4 && dt < 0.6) tgt[o + 1] = clamp((eta - tgt[o]) / dt, -8, 8); }
      else if (I > 0 && tgt[o - 1] > 0.5) tgt[o + 1] = tgt[o - 3];   // a new column: its neighbour's rate for now
      tgt[o] = eta; tgt[o + 2] = pr.t; tgt[o + 3] = 1;
    };
    const solver = b.slot.solver, cl = (x0, w) => { const a = clamp(x0, 0, nxT), e = clamp(x0 + w, 0, nxT); return [a, e - a]; };
    {
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < W; i += 1) put(i, k, seaEta(data, k * W + i, b.bed[k * nxT + Math.min(i + s, nxT - 1)], b.amp));
      const [x0, w] = cl(s, W);
      solver.writeTarget(tgt, x0, 0, w, nz, pr.t);
      // the ocean's water over the box's inner columns: the reference its volume is held against
      let vol = 0;
      for (let k = ZW; k < nz - ZW; k += 1) for (let i = ZW; i < nx - ZW; i += 1) {
        const I = Math.min(i + s, nxT - 1);
        const e = seaEta(data, k * W + i, b.bed[k * nxT + I], b.amp);
        if (Number.isFinite(e)) vol += Math.max(0, e - floorOf(b.bed[k * nxT + I], b.y0));
      }
      b.oceanVolume = vol * b.h * b.h; b.lastFull = pr.t;
      b.ref = [b.ref ? b.ref[1] : null, { t: pr.t, v: b.oceanVolume }];
    }
  }

  // ---- seeding: φ0 = y − η, the tank's velocity form, 8 particles a band cell ----
  function buildScene(b, e0, e1, t0, t1) {
    const { nx, ny, nz, nxT, h, y0, c, tgt } = b, S = b.shift;   // S: the stretch's shift when this box is seeded (a box that joins later)
    const sx = nx + 1, sy = ny + 1, nodes = sx * sy * (nz + 1);
    const eta = new Float32Array(nx * nz), etaT = new Float32Array(nx * nz), dtp = Math.max(t1 - t0, 1e-4);
    // ?flipamp=1: the swell near its break is cut down by the page's breaking limit; the seeded wave and the walls'
    // targets are scaled back up to the stations' height (at most 1.6 times)
    b.amp = 1;
    if (AMP) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < nx; i += 1) { const e = seaEta(e1, (nz >> 1) * nx + i, b.bed[(nz >> 1) * nxT + i + S]); if (Number.isFinite(e)) { lo = Math.min(lo, e); hi = Math.max(hi, e); } }
      b.amp = 1 + AMP_K * (clamp(b.Hb / Math.max(hi - lo, 0.2), 1, 1.6) - 1);
    }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      const m = k * nx + i, a = seaEta(e1, m, b.bed[k * nxT + i + S], b.amp), a0 = seaEta(e0, m, b.bed[k * nxT + i + S], b.amp);
      eta[m] = Number.isFinite(a) ? a : 0; etaT[m] = Number.isFinite(a0) ? clamp((eta[m] - a0) / dtp, -8, 8) : 0;
      const o = (k * nxT + i + S) * 4;
      tgt[o] = eta[m]; tgt[o + 1] = etaT[m]; tgt[o + 2] = t1; tgt[o + 3] = 1;
    }
    const col = (i, k) => clamp(k, 0, nz - 1) * nx + clamp(i, 0, nx - 1);
    // a column's velocity: u = c η / (h_d + η) along the heading, v = ∂η/∂t (y − bed) / (h_d + η); none in the swash
    const uOf = (m, bed) => { const hd = Math.max(-floorOf(bed, y0), 0), col = Math.max(hd + eta[m], 0.3); return Math.sqrt(9.81 * col) * eta[m] / col * sstep(0.1, 0.5, hd); };
    // (step 9) ?flipjet=k: the rising front face's upward speed, above still water, times 1 + k (fading in over 0.5 Hb):
    // the crest still rises at break (Galvin 1969), which the linear seed under-gives. 0 = step 8's seed.
    const vOf = (m, bed0, y) => { const bed = floorOf(bed0, y0), hd = Math.max(-bed, 0); const v = etaT[m] * clamp((y - bed) / Math.max(hd + eta[m], 0.3), 0, 1.2) * sstep(0.1, 0.5, hd); return JET > 0 && v > 0 && y > 0 ? v * (1 + JET * sstep(0, 0.5 * b.Hb, y)) : v; };
    const phi0 = new Float32Array(nodes), vel0 = new Float32Array(nodes * 4);
    for (let k = 0; k <= nz; k += 1) for (let i = 0; i <= nx; i += 1) {
      const m = col(i, k), mu = col(Math.min(i, nx - 1), k);
      const bedC = b.bed[clamp(k, 0, nz - 1) * nxT + clamp(i, 0, nx - 1) + S];
      const u = uOf(mu, bedC), e = eta[m];
      for (let j = 0; j <= ny; j += 1) {
        const n = i + sx * (j + sy * k), yc = y0 + (j + 0.5) * h;
        phi0[n] = clamp(yc - e, -6 * h, 6 * h);
        vel0[n * 4] = u; vel0[n * 4 + 1] = vOf(m, bedC, y0 + j * h);
      }
    }
    const rp = flipRadius(), top = -(rp - 0.37 + 0.35 * (rp - 0.55));   // the tank's seeding cut (NOTES-2a)
    const rnd = mulberry32(131 + b.id);
    const parts = new Float32Array(CAPACITY * 8), flags = new Uint32Array(parts.buffer);
    const etaAt = (X, Z) => { // bilinear over the columns
      const gx = X / h - 0.5, gz = Z / h - 0.5, i0 = Math.floor(gx), k0 = Math.floor(gz), fx = gx - i0, fz = gz - k0;
      return (eta[col(i0, k0)] * (1 - fx) + eta[col(i0 + 1, k0)] * fx) * (1 - fz) + (eta[col(i0, k0 + 1)] * (1 - fx) + eta[col(i0 + 1, k0 + 1)] * fx) * fz;
    };
    let count = 0, lost = 0;
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      const m = k * nx + i, e = eta[m], bedC = b.bed[k * nxT + i + S];
      if (e < bedC - h) continue;
      const jLo = Math.max(0, Math.floor((Math.max(e - 3.6 * h, bedC - h) - y0) / h)), jHi = Math.min(ny - 1, Math.ceil((e + h - y0) / h));
      const u = uOf(m, bedC);
      for (let j = jLo; j <= jHi; j += 1) for (let s = 0; s < 8; s += 1) {
        const X = (i + 0.5 * ((s & 1) + rnd())) * h, y = y0 + (j + 0.5 * (((s >> 1) & 1) + rnd())) * h, Z = (k + 0.5 * (((s >> 2) & 1) + rnd())) * h;
        const ph = y - etaAt(X, Z);
        if (ph > top * h || ph < -3 * h || y < bedCol(b, X + S * h, Z) + 0.02 * h) continue;
        if (count >= CAPACITY) { lost += 1; continue; }
        const o = count * 8;
        parts[o] = X + S * h; parts[o + 1] = y; parts[o + 2] = Z; flags[o + 3] = 0;
        parts[o + 4] = u; parts[o + 5] = vOf(m, bedC, y); parts[o + 6] = 0; parts[o + 7] = 0;
        count += 1;
      }
    }
    { // the seeded wave on the middle line: where its crest is (the tracker's is 4 Hb from the back) and how high
      const k = nz >> 1; let iMax = 0, lo = Infinity, hi = -Infinity, dLo = Infinity, dHi = -Infinity;
      for (let i = 0; i < nx; i += 1) { const e = eta[k * nx + i], d = e1[(k * nx + i) * 4]; if (e > hi) { hi = e; iMax = i; } lo = Math.min(lo, e); dLo = Math.min(dLo, d); dHi = Math.max(dHi, d); }
      const bedS = b.bed[k * nxT + iMax + S];
      b.seed = { uCrest: +uOf(k * nx + iMax, bedS).toFixed(2), hdCrest: +Math.max(0, -floorOf(bedS, y0)).toFixed(2), crestX: +((iMax + 0.5) * h).toFixed(2), crestAt4Hb: +(BEHIND * b.Hb).toFixed(2), amp: +b.amp.toFixed(2), etaMax: +hi.toFixed(2), etaMin: +lo.toFixed(2), drawnMax: +dHi.toFixed(2), drawnMin: +dLo.toFixed(2) };
    }
    if (lost) console.info(`[flip] box ${b.id}: ${lost} seed particles over the capacity were left out`);
    let vol = 0;
    for (let k = ZW; k < nz - ZW; k += 1) for (let i = ZW; i < nx - ZW; i += 1) vol += Math.max(0, eta[k * nx + i] - floorOf(b.bed[k * nxT + i + S], y0));
    b.oceanVolume = vol * h * h;
    return { nx, ny, nz, h, origin: [S * h, y0, 0], shift: S, waveSpeed: c, maxSpeed0: Math.max(c, 2), t0: t1, phi0, vel0, particles: parts, count,
      seed: 131 + b.id, sorIters: b.its, cfl: CFL, dtMax: 1 / 30, omega: OMEGA, spray: SPRAY_GAIN, taper: b.grp.tiles.length === 1 ? TAPER_M / h : 0, taperK: TAPER_K, crest: LIPFOAM === 1 ? CREST : -CREST,
      tgtAdv: TGT_ADV, hold: 0, mist: MIST, rad: RAD, foamG: LIPFOAM === 2 ? IMP_G : 0, tall: TALL, mg: MG_OPT, prof: PROF, track: { nxT, nz, ox: 0, oz: 0, bed: b.bed, tgt } };
  }

  // the ocean's reference volume at the box's own time: through the last two reads (the box moves into shallower
  // water, so a reference a few frames old is some per cent too large)
  const refAt = (b, t) => {
    const r = b.ref;
    if (!r || !r[1]) return b.oceanVolume;
    if (!r[0] || r[1].t - r[0].t < 1e-4) return r[1].v;
    return Math.max(0, r[1].v + (r[1].v - r[0].v) / (r[1].t - r[0].t) * clamp(t - r[1].t, -0.1, 0.1));
  };
  // ?flipcam=barrel's pose for a box: fixed, 12.3 Hb shoreward of where its crest is due at the break and 1.4 Hb up, onto the
  // landing (brief 14: also __flip.flipcamPose(id), so the shot tool takes the very same view, on and off)
  // (brief 15) kind "m": Michael's pose in his 4174 frames (15-michael v-01..v-06): oblique, from in front of the box and off
  // its low-z end, a little above the water, the box's width across the view
  function flipcamPose(b, kind = "barrel") {
    const Hc = b.Hb, xC = BEHIND * Hc + Math.min(b.maxShift * b.h, b.c * Math.max(0, b.tBreak - b.tSpawn));
    const at = (X, Y, Z) => { const w = toWorld(b, xC + X, 0.5 * b.W + Z); return [w[0], Y, w[1]]; };
    const M = kind === "m" || kind === "mz", MZ = kind === "mz";
    const eye = M ? at(9 * Hc, 1.3 * Hc, -0.45 * b.W) : at(12.3 * Hc, 1.4 * Hc, -0.125 * b.W), tg = MZ ? at(2.5 * Hc, 0.7 * Hc, 0.15 * b.W) : M ? at(2 * Hc, 0.4 * Hc, 0.15 * b.W) : at(2.2 * Hc, 0.67 * Hc, 0);
    let d = [tg[0] - eye[0], tg[1] - eye[1], tg[2] - eye[2]]; const l = Math.hypot(...d) || 1; d = d.map((v) => v / l);
    return { eye, at: tg, yaw: Math.atan2(-d[2], d[0]), pitch: Math.asin(Math.max(-0.9999, Math.min(0.9999, d[1]))), fov: (MZ ? 22 : 50) * Math.PI / 180 };
  }
  // ---- a box's life ----
  const phaseOf = (b, t) => (t < b.tBreak ? "build" : t < b.tLand ? "break" : t < b.tFade ? "bore" : t < b.tFree ? "fade" : "done");
  const row = (b) => {
    const st = b.slot.solver.stats, V = st.fluidVolume, Vo = refAt(b, st.t);
    return { t: +st.t.toFixed(3), age: +(st.t - b.tSpawn).toFixed(3), phase: b.phase, particles: st.particles, fluidCells: st.cells, shift: b.shift,
      volume: +V.toFixed(2), oceanVolume: +Vo.toFixed(2), drift: Vo > 0 ? +(100 * (V - Vo) / Vo).toFixed(2) : null,
      // step 3: against the box's own budget (V0 + what crossed the counted region's faces), in % of V0
      volume0: +st.volume0.toFixed(2), inflow: +st.inflow.toFixed(2), volBudget: +st.volBudget.toFixed(2), driftBudget: st.volume0 > 0 ? +(100 * (V - st.volBudget) / st.volume0).toFixed(2) : null,
      lag: +b.grp.lag.toFixed(3), lagShown: +b.grp.lagShown.toFixed(3), lagMax: +b.grp.lagMax.toFixed(3), weight: +b.kNow.toFixed(2), sor: b.its, overNow: b.overNow || 0, overPeak: b.overPeak || 0, overLines: b.overLines || 0,
      // step 4: the tube measure (tubeCount), the diffuse particles alive, the residual's mean so far
      tubeNow: b.tubeNow || 0, tubePeak: b.tubePeak || 0, tubeLines: b.tubeLinesNow || 0, tubeLinesPeak: b.tubeLinesPeak || 0, dSpray: st.dSpray, dFoam: st.dFoam, dBubble: st.dBubble, dPeak: b.dPeak || 0,
      residualMean: b.resN ? +(b.resSum / b.resN).toFixed(4) : 0,
      volSmooth: +st.volSmooth.toFixed(2), volCount: +st.volCount.toFixed(2), maxSpeed: +st.maxSpeed.toFixed(2), residual: st.residual, dt: +st.dt.toFixed(5),
      substeps: b.substeps, full: st.particles >= CAPACITY, spray: st.spray, foam: st.foam, gpuMs: st.gpuMs === null ? null : +st.gpuMs.toFixed(1), nan: st.nan };
  };
  const info = (b) => {
    const st = b.slot ? b.slot.solver.stats : null, x0 = b.shift * b.h, Lx = b.nx * b.h;
    const cen = toWorld(b, x0 + 0.5 * Lx, 0.5 * b.W), xCrest = BEHIND * b.Hb + Math.min(b.maxShift * b.h, b.c * Math.max(0, (st ? st.t : b.tAsk) - b.tSpawn));
    const r = st && b.phase !== "seed" ? row(b) : {};
    return { id: b.id, land: [b.landLo ?? -1, b.landHi ?? -1], thick: [b.thickCols ?? 0, b.thickMean ?? 0], Hb: +b.Hb.toFixed(3), h: +b.h.toFixed(4), dims: [b.nx, b.ny, b.nz], cells: b.nx * b.ny * b.nz, particles: r.particles ?? 0, age: r.age ?? 0, phase: b.phase,
      pos: [cen[0], 0.5 * (b.y0 + TOP * b.Hb), cen[1]], heading: +(Math.atan2(b.ex[1], b.ex[0]) * 180 / Math.PI).toFixed(2),
      volume: r.volume ?? 0, oceanVolume: r.oceanVolume ?? 0, drift: r.drift ?? null, gpuMs: r.gpuMs ?? null,
      // more than the brief asks: what a camera or a table needs
      ...r, hb: +b.hb.toFixed(3), c: +b.c.toFixed(3), aL: +b.aL.toFixed(3), tSpawn: b.tSpawn, tBreak: b.tBreak, tLand: b.tLand, tFade: b.tFade, tFree: b.tFree,
      length: Lx, width: b.W, travelMax: b.maxShift * b.h, y0: b.y0, top: TOP * b.Hb, O: b.O, ex: b.ex, ez: b.ez, x0, xCrest, crest: toWorld(b, xCrest, 0.5 * b.W),
      stations: b.stations, run: b.run, dist: +b.dist.toFixed(1), capacity: CAPACITY,
      // its stretch: which of its boxes this is (0 at the low-z end), its neighbours, the part of its width it draws
      stretch: b.grp.id, tile: b.idx, tiles: b.grp.tiles.length, lo: b.lo ? b.lo.id : null, hi: b.hi ? b.hi.id : null, clip: clipOf(b), tau0: +b.tau0.toFixed(3),
      hPlan: +b.grp.hPlan.toFixed(4), costMs: +(b.grp.cost / b.grp.tiles.length).toFixed(2),
      mesh: b.snap ? { verts: b.snap.nv, indices: b.snap.ni, kept: b.snap.kept, spray: b.snap.ns, foamCols: b.snap.foamCols, t: +b.snap.t.toFixed(3) } : null };
  };
  // ---- hand-back: foam into the sea's own foam cover (gpuSurface.js lays the emitters as it does the ship's) ----
  const frnd = mulberry32(977);
  function pushFoam(x, z, r, f, res) {
    let bt = foamQ[foamQ.length - 1];
    if (!bt || bt.n >= 64) { if (foamQ.length >= 6) return; bt = { pts: new Float32Array(256), res: new Float32Array(64), n: 0 }; foamQ.push(bt); }
    bt.pts.set([x, z, r, f], bt.n * 4); bt.res[bt.n] = res; bt.n += 1; tot.foamLaid += 1;
  }
  // a box's foam particles (the columns that hold some, from its last read): a few emitters a frame while it lives,
  // weighted as the box is; a last, denser set that stays (residual foam) when it is freed
  function layFoam(b, last) {
    const n = b.foamN | 0;
    if (!n || !b.snap || !b.foamList) return;
    const want = last ? Math.min(96, n) : Math.min(12, n), x0 = b.snap.shift * b.h, k = last ? 1 : b.kNow;
    if (k < 0.05) return;
    if (FOAM2) { layFoamLace(b, last, n, x0, k); return; }
    for (let e = 0; e < want; e += 1) {
      const j = Math.min(n - 1, Math.floor(frnd() * n)), m = b.foamList[j * 2], cnt = b.foamList[j * 2 + 1];
      const i = m % b.nx, kz = (m - i) / b.nx;
      const w = toWorld(b, x0 + (i + frnd()) * b.h, (kz + frnd()) * b.h);
      const f = Math.min(0.9, 0.3 + 0.08 * cnt) * k;
      pushFoam(w[0], w[1], 0.7 + 0.9 * frnd() + (last ? 0.4 : 0), f, Math.min(0.9, last ? 0.85 * f + 0.2 : 0.7 * f));
      if (FOAM_OUT > 0) {
        const d = FOAM_OUT * frnd(), Zl = (kz + 0.5) * b.h, fo = f * (1 - d / FOAM_OUT);
        const wo = toWorld(b, x0 + (i + frnd()) * b.h, Zl < 0.5 * b.W ? -d : b.W + d);
        if (fo > 0.03) pushFoam(wo[0], wo[1], 0.7 + 0.9 * frnd() + (last ? 0.4 : 0), fo, Math.min(0.9, last ? 0.85 * fo + 0.2 : 0.7 * fo));
      }
    }
  }
  function layFoamLace(b, last, n, x0, k) {
    const want = last ? Math.min(192, n) : Math.min(32, n);
    for (let e = 0, tries = 0; e < want && tries < 3 * want; tries += 1) {
      const j = Math.min(n - 1, Math.floor(frnd() * n)), m = b.foamList[j * 2], cnt = b.foamList[j * 2 + 1];
      if (frnd() > 6 / (6 + cnt)) continue;   // the emission limit: dense columns already carry their foam
      e += 1;
      const i = m % b.nx, kz = (m - i) / b.nx;
      const w = toWorld(b, x0 + (i + frnd()) * b.h, (kz + frnd()) * b.h);
      const f = Math.min(0.95, 0.4 + 0.1 * cnt) * k, res = Math.min(0.95, last ? 0.95 * f + 0.25 : 0.85 * f), r = 0.5 + 0.7 * frnd();
      pushFoam(w[0], w[1], r, f, res);
      if (!last || e % 2 === 0) { const a = 6.283 * frnd(), d = r * (0.8 + 0.6 * frnd()); pushFoam(w[0] + d * Math.cos(a), w[1] + d * Math.sin(a), 0.5 * r, 0.8 * f, 0.9 * res); }
    }
  }
  globalThis.__oceanFlipFoamK = () => (dead || !foamQ.length ? [] : foamQ.splice(0, foamQ.length));

  function free(b, why) {
    lastBox = b;   // (#158: the panel's "Jump to FLIP" after the last box has gone)
    const i = boxes.indexOf(b);
    if (i >= 0) boxes.splice(i, 1);
    tot.freed += 1;
    past.push({ id: b.id, info: b.slot ? info(b) : null, history: b.history });
    if (past.length > 16) past.shift();
    console.info(`[flip] box free ${JSON.stringify({ id: b.id, stretch: b.grp.id, tile: b.idx, why, t: +(b.slot ? b.slot.solver.stats.t : 0).toFixed(2), steps: b.steps, weight: +b.kNow.toFixed(3), spray: b.sprayN | 0, foamCols: b.foamN | 0 })}`);
    if (b.slot) {
      // its spray flies on without it (its own buffer: the slot's goes to the next box), its foam is laid once more
      if (b.sprayN > 0 && b.sprayData && orphans.length < 24) {
        const o = { vao: gl.createVertexArray(), bo: gl.createBuffer(), n: b.sprayN, t: b.sprayT };
        withBuffers(o.vao, () => {
          gl.bindBuffer(gl.ARRAY_BUFFER, o.bo); gl.bufferData(gl.ARRAY_BUFFER, b.sprayData.subarray(0, b.sprayN * 7), gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 28, 0);
          gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 28, 12);
          gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 1, gl.FLOAT, false, 28, 24);
        });
        orphans.push(o);
      }
      if (b.diffData && b.slot.gl.nd > 0 && orphans.length < 24) {
        const o = { kind: "diff", vao: gl.createVertexArray(), bo: gl.createBuffer(), n: DCAP, t: b.slot.gl.dT, frame: [b.O[0], b.O[1], b.ex[0], b.ex[1]] };
        diffAttribs(o.vao, o.bo);
        withBuffers(o.vao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, o.bo); gl.bufferData(gl.ARRAY_BUFFER, b.diffData.subarray(0, DCAP * 8), gl.STATIC_DRAW); });
        orphans.push(o);
      }
      layFoam(b, true);
      b.slot.solver.setNeighbours(null, null, 0); b.slot.busy = false; b.slot.gl.sni = 0; b.slot.gl.np = 0; b.slot.gl.ny = 0; b.slot.gl.nd = 0; b.slot.gl.nq = 0;
    }
    b.slot = null; b.dead = true; b.live = false; b.phase = "done"; b.snap = null; b.bed = null; b.tgt = null; b.foamList = null; b.sprayData = null; b.diffData = null; b.kNow = 0;
    if (cutAt && cutAt.b === b) cutAt = null;
    relink(b.grp);
  }

  // ---- a box's water read back for the sea (flipSurface.js snapshot): nobody waits for it ----
  let seaL = 250, seaN = 256;
  function takeSnap(b) {
    const g = b.grp, slot = b.slot, shift = b.shift, t = slot.solver.stats.t, clip = clipOf(b);
    const cz = cutAt && cutAt.g === g ? cutAt.Z - b.zOff * b.h : -1e9;
    const ok = slot.surface.snapshot((r) => {
      if (dead || b.dead || b.slot !== slot) return;
      try { useSnap(b, r, shift, t, Math.max(clip[0], cz), clip[1]); } catch (e) { fail(e); }
    });
    if (ok) tot.snaps += 1; else tot.snapBusy += 1;
    // (step 4) the tube measure: slices of φ across the crest, every 0.05 s of the box's time
    if (t - (b.tubeT ?? -1) >= 0.05 - 1e-6) {
      if (!b.tubeKs) { const lo = ZW, hi = b.nz - ZW, st = Math.max(1, Math.ceil((hi - lo) / 48)); b.tubeKs = []; for (let k = lo; k < hi; k += st) b.tubeKs.push(k); }
      const ks = b.tubeKs;
      if (slot.surface.tube(ks, (phi, plane) => { if (dead || b.dead || b.slot !== slot) return; try { tubeCount(b, phi, plane, ks, shift, t); } catch (e) { fail(e); } })) b.tubeT = t;
    }
  }
  // (step 4) tubeCols, a line across the crest (a z slice of φ): the air enclosed by water in that slice (8-connected, not
  // reaching the lid or the open front and back walls; the bed counts as a wall), in pockets of 0.25 Hb^2 or more; the
  // line's count is the columns such a pocket crosses. The bore's bubbles are under that area. → b.tubeNow (the best
  // line now), b.tubeLinesNow (lines at 12 or more, of the b.tubeKs.length sampled), and their peaks.
  function tubeCount(b, phi, plane, ks, shift, t) {
    const { nx, ny, h, y0, nxT } = b, sx = nx + 1, n = nx * ny;
    const st = grow(b, "tSt", Uint8Array, n), stack = grow(b, "tStack", Int32Array, n), colOf = grow(b, "tCol", Int32Array, nx), lineCols = grow(b, "tLine", Uint8Array, nx);
    const minArea = Math.max(4, Math.round(0.25 * b.Hb * b.Hb / (h * h)));
    colOf.fill(0);
    let best = 0, lines = 0, stamp = 0, sp = 0;
    const flood = (mark, comp) => {
      let area = 0;
      while (sp > 0) {
        const m = stack[--sp], i = m % nx, j = (m - i) / nx;
        area += 1; if (comp) colOf[i] = comp;
        for (let dj = -1; dj <= 1; dj += 1) {
          const jj = j + dj; if (jj < 0 || jj >= ny) continue;
          for (let di = -1; di <= 1; di += 1) { const ii = i + di; if (ii < 0 || ii >= nx) continue; const q2 = ii + nx * jj; if (st[q2] === 1) { st[q2] = mark; stack[sp++] = q2; } }
        }
      }
      return area;
    };
    const push = (m) => { if (st[m] === 1) { st[m] = 2; stack[sp++] = m; } };
    for (let li = 0; li < ks.length; li += 1) {
      const k = ks[li], off = li * plane;
      for (let i = 0; i < nx; i += 1) {
        const bed = b.bed[k * nxT + Math.min(shift + i, nxT - 1)];
        for (let j = 0; j < ny; j += 1) st[i + nx * j] = y0 + (j + 0.5) * h >= bed && phi[off + i + sx * j] >= 0 ? 1 : 0;
      }
      sp = 0;
      for (let i = 0; i < nx; i += 1) push(i + nx * (ny - 1));
      for (let j = 0; j < ny; j += 1) { push(nx * j); push(nx - 1 + nx * j); }
      flood(2, 0);
      lineCols.fill(0, 0, nx);
      for (let m = 0; m < n; m += 1) {
        if (st[m] !== 1) continue;
        stamp += 1; st[m] = 3; stack[0] = m; sp = 1;
        if (flood(3, stamp) >= minArea) for (let i = 0; i < nx; i += 1) if (colOf[i] === stamp) lineCols[i] = 1;
      }
      let cols = 0;
      for (let i = 0; i < nx; i += 1) cols += lineCols[i];
      if (cols > best) best = cols;
      if (cols >= 12) lines += 1;
    }
    b.tubeNow = best; b.tubeLinesNow = lines;
    if (best > (b.tubePeak || 0)) { b.tubePeak = best; b.tubePeakT = t; }
    b.tubeLinesPeak = Math.max(b.tubeLinesPeak || 0, lines);
  }
  const grow = (o, key, Type, n) => { if (!o[key] || o[key].length < n) o[key] = new Type(Math.ceil(n * 1.25) + 64); return o[key]; };
  const st0 = (b) => (b.slot && b.slot.solver && b.slot.solver.stats) || null;
  // (step 6, brief item 2) The barrel's shade, a column each, from the box's own water: where a column is overturned (two
  // crossings or more over the face: the jet over the cavity) the water above the face (highest surface less the first)
  // shades the face and the jet's underside, full at SH_GAP Hb; then spread SH_X cells across and along the crest with a
  // linear fall-off (the cavity's walls beside the lip). 0..1.
  function flipShade(hf, nx, nz, h, Hb, slot) {
    const cols = nx * nz, S = new Float32Array(cols);
    if (!SH_ON) return S;
    const s0 = grow(slot, "shA", Float32Array, cols), s1 = grow(slot, "shB", Float32Array, cols), g0 = 0.6 * h, g1 = Math.max(SH_GAP * Hb, g0 + h);
    for (let m = 0; m < cols; m += 1) { const o = m * 4; s0[m] = hf[o + 2] >= 2 ? sstep(g0, g1, hf[o + 1] - hf[o]) : 0; }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      let v = 0;
      for (let d = -SH_X; d <= SH_X; d += 1) { const ii = i + d; if (ii >= 0 && ii < nx) v = Math.max(v, s0[ii + nx * k] * (1 - Math.abs(d) / (SH_X + 1))); }
      s1[i + nx * k] = v;
    }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      let v = 0;
      for (let d = -SH_X; d <= SH_X; d += 1) { const kk = k + d; if (kk >= 0 && kk < nz) v = Math.max(v, s1[i + nx * kk] * (1 - Math.abs(d) / (SH_X + 1))); }
      S[i + nx * k] = v;
    }
    return S;
  }
  function useSnap(b, r, shift, t, c0, c1) {
    const g = b.grp, slot = b.slot, G = slot.gl, { nx, nz, h } = b, cols = nx * nz, x0 = shift * h;
    if (r.nx !== nx || r.nz !== nz) return;
    // the columns: the water standing on the bed; overturned (or water in the air over it), spread to two columns round
    const H = new Float32Array(cols), A = new Float32Array(cols), over = new Uint8Array(cols), raw = grow(slot, "sRaw", Uint8Array, cols), tmp = grow(slot, "sTmp", Uint8Array, cols);
    for (let m = 0; m < cols; m += 1) { const o = m * 4, f0 = r.hf[o]; H[m] = f0; raw[m] = r.hf[o + 2] >= 3 || r.hf[o + 1] - f0 > 1.2 * h ? 1 : 0; }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      let v = 0;
      for (let d = -2; d <= 2 && !v; d += 1) { const ii = i + d; if (ii >= 0 && ii < nx) v = raw[ii + nx * k]; }
      tmp[i + nx * k] = v;
    }
    for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
      let v = 0;
      for (let d = -2; d <= 2 && !v; d += 1) { const kk = k + d; if (kk >= 0 && kk < nz) v = tmp[i + nx * kk]; }
      over[i + nx * k] = v;
    }
    const Sh = flipShade(r.hf, nx, nz, h, b.Hb, slot);
    const Lq = new Uint8Array(cols);
    if (TH_ON) for (let m = 0; m < cols; m += 1) {
      const o = m * 4;
      if (r.hf[o + 2] < 3) continue;
      const und = r.hf[o + 3], L = r.hf[o + 1] - und;
      if (und - r.hf[o] > TH_GAP * h && L > 0) Lq[m] = clamp(Math.round(L / TH_STEP), 1, 7);
    }
    if (HOLD_AMP) { // (#156) the box's crest over the sea's, the middle line (still water at y 0)
      const k = nz >> 1; let bm = 0, tm = 0;
      for (let i = 0; i < nx; i += 1) { bm = Math.max(bm, r.hf[(i + nx * k) * 4 + 1]); const o = (k * b.nxT + Math.min(shift + i, b.nxT - 1)) * 4; if (b.tgt[o + 3] > 0.5) tm = Math.max(tm, b.tgt[o]); }
      if (tm > 0.2) { const A = clamp(bm / tm, 1, 2); b.holdA = b.holdA ? b.holdA + 0.3 * (A - b.holdA) : A; }
    }
    { let n = 0, sL = 0; for (let m = 0; m < cols; m += 1) if (Lq[m]) { n += 1; sL += Lq[m]; } b.thickCols = n; b.thickMean = n ? +(sL / n * TH_STEP).toFixed(3) : 0; }
    // (step 8) the second field. The cavity weight eases in with the gap under the top layer (0.5 to 1.5 x flipthgap
    // cells) instead of step 7's yes / no at flipthgap (?flipedger=N averages it over +-N columns, 0 by default). With
    // ?flipedge on, a mesh pixel finds its cavity along its own refracted view ray through these columns (fftView.js
    // flipCavRay), not in its column straight down: the jet's landed front wall has the cavity behind it, not under it
    let Ux = null;
    if (AUX_ON) {
      const c0 = grow(slot, "cA", Float32Array, cols), l0 = grow(slot, "cL", Float32Array, cols), c1 = grow(slot, "cB", Float32Array, cols), l1 = grow(slot, "cLB", Float32Array, cols);
      Ux = new Float32Array(cols * 4);
      const g0 = 0.5 * TH_GAP * h, g1 = 1.5 * TH_GAP * h;
      for (let m = 0; m < cols; m += 1) {
        const o = m * 4, und = r.hf[o + 3], top = r.hf[o + 1], gap = und - r.hf[o], L = top - und;
        const c = r.hf[o + 2] >= 3 && L > 0 ? (SW_EDGE ? sstep(g0, g1, gap) : (gap > TH_GAP * h ? 1 : 0)) : 0;
        c0[m] = c; l0[m] = c * L;
        Ux[o + 1] = c > 0 ? und : -1e4; Ux[o + 2] = c > 0 ? top : -1e4;
      }
      const R = SW_EDGE ? EDGE_R : 0;
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
        let a = 0, l = 0, n = 0;
        for (let d = -R; d <= R; d += 1) { const ii = i + d; if (ii >= 0 && ii < nx) { a += c0[ii + nx * k]; l += l0[ii + nx * k]; n += 1; } }
        c1[i + nx * k] = a / n; l1[i + nx * k] = l / n;
      }
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
        let a = 0, l = 0, n = 0;
        for (let d = -R; d <= R; d += 1) { const kk = k + d; if (kk >= 0 && kk < nz) { a += c1[i + nx * kk]; l += l1[i + nx * kk]; n += 1; } }
        Ux[(i + nx * k) * 4] = a / n; Ux[(i + nx * k) * 4 + 3] = l / n;
      }
    }
    // foam: the columns that hold foam particles (at most 2048 kept), and the stretch's mask of where foam has been
    let foamCols = 0, fn = 0;
    const fl = grow(b, "foamList", Int32Array, 4096), M = g.foamMask, nxT = g.nxT, totNz = g.totNz;
    for (let m = 0; m < cols; m += 1) {
      const cnt = r.foam[m];
      if (!cnt) continue;
      A[m] = Math.min(1, cnt / 12);   // (step 4) the column's aeration for the sheet: its foam particles
      foamCols += 1;
      if (fn < 2048) { fl[fn * 2] = m; fl[fn * 2 + 1] = cnt; fn += 1; } else if (frnd() < 2048 / foamCols) { const j = Math.floor(frnd() * 2048); fl[j * 2] = m; fl[j * 2 + 1] = cnt; }
      const i = m % nx, k = (m - i) / nx, I = shift + i, kz = b.zOff + k;
      for (let dk = -2; dk <= 2; dk += 1) for (let di = -2; di <= 2; di += 1) {
        const a = I + di, c = kz + dk;
        if (a >= 0 && a < nxT && c >= 0 && c < totNz) M[a + nxT * c] = 1;
      }
    }
    b.foamN = fn;
    if (foamCols) g.foamAny = 1;
    {
      let best = 0, lines = 0;
      if (!b.rowOver || b.rowOver.length !== nz) b.rowOver = new Float32Array(nz).fill(-1);
      let lLo = 1022, lHi = 0;
      for (let k = ZW; k < nz - ZW; k += 1) {
        let n = 0; for (let i = 0; i < nx; i += 1) n += r.hf[(i + nx * k) * 4 + 2] >= 3 ? 1 : 0; if (n > best) best = n; if (n >= 12) lines += 1;
        // (second review) the rows whose lip has landed: overturned (3 columns) for LAND_T and more
        if (n >= 3 && b.rowOver[k] < 0) b.rowOver[k] = t;
        if (b.rowOver[k] >= 0 && t - b.rowOver[k] >= LAND_T) { if (k < lLo) lLo = k; if (k > lHi) lHi = k; }
      }
      b.landLo = FALL === 0 ? 0 : FALL === 2 ? 1022 : lLo; b.landHi = FALL === 0 ? 510 : FALL === 2 ? 0 : lHi;
      b.overNow = best; b.overLines = lines; b.overPeak = Math.max(b.overPeak || 0, best); b.overLinesPeak = Math.max(b.overLinesPeak || 0, lines);
      if (st0(b)) { b.gpuSum = (b.gpuSum || 0) + st0(b).gpuMs; b.gpuN = (b.gpuN || 0) + 1; b.resMax = Math.max(b.resMax || 0, st0(b).residual || 0); b.resSum = (b.resSum || 0) + (st0(b).residual || 0); b.resN = (b.resN || 0) + 1; b.resMeanSum = (b.resMeanSum || 0) + (st0(b).resMean || 0);
        if (st0(b).prof) { b.profSum = b.profSum || st0(b).prof.map(() => 0); st0(b).prof.forEach((v, i) => { b.profSum[i] += v; }); b.profN = (b.profN || 0) + 1; }
        b.dPeak = Math.max(b.dPeak || 0, st0(b).dSpray + st0(b).dFoam); b.dSprayPeak = Math.max(b.dSprayPeak || 0, st0(b).dSpray); b.sprayPeak = Math.max(b.sprayPeak || 0, r.ns); }
    }
    // (step 5, brief B) the box's crest on five lines across it (3 and 8 m inside each end, the middle): where its highest water is
    // (track frame, m), how high, and the columns that overturn there; the time a line first overturns (3 columns or more)
    {
      const ks = [3 / h, 8 / h, 0.5 * nz, nz - 8 / h, nz - 3 / h].map((v) => clamp(Math.round(v), 0, nz - 1)), rows = [];
      if (!b.tOver) b.tOver = ks.map(() => -1);
      ks.forEach((k, n) => {
        let bi = ZW, by = -Infinity, ov = 0;
        for (let i = ZW; i < nx - ZW; i += 1) {
          let a = 0;
          for (let d = -2; d <= 2; d += 1) a += r.hf[(clamp(i + d, 0, nx - 1) + nx * k) * 4 + 1];
          if (a > by) { by = a; bi = i; }
          if (r.hf[(i + nx * k) * 4 + 2] >= 3) ov += 1;
        }
        if (ov >= 3 && b.tOver[n] < 0) b.tOver[n] = t;
        rows.push({ z: (k + 0.5) * h, x: x0 + (bi + 0.5) * h, y: by / 5, over: ov });
      });
      b.crestRows = rows; b.crestT = t;
    }
    // spray: world position and velocity, age (drawn on a free flight from here until the next read)
    const ns = r.ns, sd = grow(b, "sprayData", Float32Array, SPRAY_CAP * 7);
    for (let p = 0; p < ns; p += 1) {
      const o = p * 8, q = p * 7, X = r.spray[o], Z = r.spray[o + 2], u = r.spray[o + 4], w = r.spray[o + 6];
      sd[q] = b.O[0] + X * b.ex[0] + Z * b.ez[0]; sd[q + 1] = r.spray[o + 1]; sd[q + 2] = b.O[1] + X * b.ex[1] + Z * b.ez[1];
      sd[q + 3] = u * b.ex[0] + w * b.ez[0]; sd[q + 4] = r.spray[o + 5]; sd[q + 5] = u * b.ex[1] + w * b.ez[1]; sd[q + 6] = r.spray[o + 3];
    }
    b.sprayN = ns; b.sprayT = lastT;
    withBuffers(G.yvao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, G.ybo); gl.bufferData(gl.ARRAY_BUFFER, sd.subarray(0, Math.max(ns, 1) * 7), gl.DYNAMIC_DRAW); });
    G.ny = ns; G.yT = lastT;
    // (step 4) the diffuse particles as they are in the solver (track frame): drawn from the snapshot's own time
    if (r.diff) {
      withBuffers(G.dvao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, G.dbo); gl.bufferData(gl.ARRAY_BUFFER, r.diff, gl.DYNAMIC_DRAW); });
      G.nd = DCAP; G.dT = t;
      grow(b, "diffData", Float32Array, DCAP * 8).set(r.diff);
    }
    // the mesh for the sea's program: only what stands clear of the sheet (the columns' water) where the water
    // overturns, and only this box's own part of the stretch (up to the seam with its neighbour)
    let kept = 0, nvK = 0;
    const tMesh0 = performance.now();   // (brief 15) the mesh's filter and upload, timed (stats: meshMs, meshKeptMax)
    // (brief 19, ?flipfullmesh=2) the mesh's region: blocks of MB x MB columns that are steep (their heights over the 3 x 3
    // blocks round them span more than FLIP_MESH_STEEP x that width) or hold an overturn, widened by 1.5 sheet cells (the
    // sheet's own triangles next to a face must not reach across it). One byte a column (mk), kept with the snapshot: the
    // sheet is told by the field (flipField), so the two draw exactly the same region.
    let mk = null;
    if (LIGHTMESH && r.mesh) {
      const MB = 4, nbx = Math.ceil(nx / MB), nbz = Math.ceil(nz / MB), nb = nbx * nbz;
      const bmn = grow(slot, "mbMn", Float32Array, nb).fill(1e9), bmx = grow(slot, "mbMx", Float32Array, nb).fill(-1e9), bst = grow(slot, "mbSt", Uint8Array, nb).fill(0), bd = grow(slot, "mbD", Uint8Array, nb);
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) {
        const m = i + nx * k, q2 = ((i / MB) | 0) + nbx * ((k / MB) | 0), y = H[m];
        if (y < bmn[q2]) bmn[q2] = y; if (y > bmx[q2]) bmx[q2] = y;
        if (over[m]) bst[q2] = 1;
      }
      const span = FLIP_MESH_STEEP * 3 * MB * h;
      for (let bz = 0; bz < nbz; bz += 1) for (let bx = 0; bx < nbx; bx += 1) {
        let lo = 1e9, hi = -1e9;
        for (let dz = -1; dz <= 1; dz += 1) for (let dx = -1; dx <= 1; dx += 1) {
          const X = bx + dx, Z = bz + dz;
          if (X < 0 || Z < 0 || X >= nbx || Z >= nbz) continue;
          const q2 = X + nbx * Z; if (bmn[q2] < lo) lo = bmn[q2]; if (bmx[q2] > hi) hi = bmx[q2];
        }
        if (hi - lo > span) bst[bx + nbx * bz] = 1;
      }
      const R = Math.max(1, Math.ceil(1.5 * seaL / seaN / (MB * h)));
      for (let bz = 0; bz < nbz; bz += 1) for (let bx = 0; bx < nbx; bx += 1) {   // widen along x, then z
        let v = 0; for (let d = -R; d <= R && !v; d += 1) { const X = bx + d; if (X >= 0 && X < nbx && bst[X + nbx * bz]) v = 1; }
        bd[bx + nbx * bz] = v;
      }
      for (let bz = 0; bz < nbz; bz += 1) for (let bx = 0; bx < nbx; bx += 1) {
        let v = 0; for (let d = -R; d <= R && !v; d += 1) { const Z = bz + d; if (Z >= 0 && Z < nbz && bd[bx + nbx * Z]) v = 1; }
        bst[bx + nbx * bz] = v;
      }
      mk = new Uint8Array(nx * nz);
      let nOn = 0;
      for (let k = 0; k < nz; k += 1) for (let i = 0; i < nx; i += 1) { const v = bst[((i / MB) | 0) + nbx * ((k / MB) | 0)]; mk[i + nx * k] = v; nOn += v; }
      tot.meshMaskFrac = nOn / (nx * nz);
    }   // (brief 15) the mesh's filter and upload, timed (stats: meshMs, meshKeptMax)
    if (r.mesh && VIEW !== "particles") {
      const nv = r.nv, ni = r.ni, f32 = new Float32Array(r.vb.buffer, r.vb.byteOffset, nv * 4), u32 = new Uint32Array(r.vb.buffer, r.vb.byteOffset, nv * 4);
      const aw = grow(slot, "sAw", Float32Array, nv), remap = grow(slot, "sMap", Int32Array, nv), vout = grow(slot, "sV", Float32Array, nv * 6), idx = grow(slot, "sI", Uint32Array, ni);
      const e0 = 0.35 * h, e1 = 1.1 * h, half = 0.5 * seaL, cl = grow(slot, "sCl", Int32Array, nv);
      // (brief 19, ?flipmeshcl=k, mode 2) the face's vertices (in the region, not standing clear of the first surface: not the
      // lip or its roof) merged on a grid of k cells over the box (vertex clustering): each takes the first vertex of its grid
      // cell, and a triangle two of whose corners merge is dropped. The lip keeps the solver's own 0.13 m; the face, a smooth
      // sheet of water, is drawn at k x 0.13 m with about 1 / k^2 of the vertices (each runs the sea's whole vertex stage)
      const ch = MESH_CL * h, yMn = b.y0 - 2 * h, cxN = Math.ceil(nx / MESH_CL) + 2, czN = Math.ceil(nz / MESH_CL) + 2, cyN = Math.ceil((b.ny + 4) / MESH_CL) + 2;
      const CLU = LIGHTMESH && MESH_CL > 1 && mk && cxN * czN * cyN <= 4e6, cg = CLU ? grow(slot, "sCg", Int32Array, cxN * czN * cyN) : null;
      if (CLU) cg.fill(-1, 0, cxN * czN * cyN);
      for (let v = 0; v < nv; v += 1) {
        const gx = (f32[v * 4] - x0) / h - 0.5, gz = f32[v * 4 + 2] / h - 0.5;
        const i0 = clamp(Math.floor(gx), 0, nx - 2), k0 = clamp(Math.floor(gz), 0, nz - 2), fx = clamp(gx - i0, 0, 1), fz = clamp(gz - k0, 0, 1), m = i0 + nx * k0;
        const Hc = (H[m] * (1 - fx) + H[m + 1] * fx) * (1 - fz) + (H[m + nx] * (1 - fx) + H[m + nx + 1] * fx) * fz;
        const mc = clamp(Math.round(gx), 0, nx - 1) + nx * clamp(Math.round(gz), 0, nz - 1), awOld = over[mc] ? sstep(e0, e1, f32[v * 4 + 1] - Hc) : 0;
        aw[v] = DBG_KEEP || (mk && mk[mc]) ? 1 : awOld;
        cl[v] = v;
        if (CLU && mk[mc] && awOld <= 0) {   // (brief 19) a face vertex of the mesh's region: merged on the coarser grid
          const q3 = clamp(Math.floor((f32[v * 4] - x0) / ch) + 1, 0, cxN - 1) + cxN * (clamp(Math.floor(f32[v * 4 + 2] / ch) + 1, 0, czN - 1) + czN * clamp(Math.floor((f32[v * 4 + 1] - yMn) / ch), 0, cyN - 1));
          if (cg[q3] < 0) cg[q3] = v;
          cl[v] = cg[q3];
        }
        remap[v] = -1;
      }
      const put = (v) => {
        if (remap[v] >= 0) return remap[v];
        const X = f32[v * 4], y = f32[v * 4 + 1], Z = f32[v * 4 + 2], o = nvK * 6;
        const wx = b.O[0] + X * b.ex[0] + Z * b.ez[0], wz = b.O[1] + X * b.ex[1] + Z * b.ez[1];
        // the normal: octahedral, track frame → world x, z (its y's sign rides on z: +4 where it points down)
        // (step 4: 12 + 12 bits, and the vertex's aeration in the top byte: flipSurface.js octEncodeA)
        const wd = u32[v * 4 + 3], a0 = wd & 0xfff, a1 = (wd >>> 12) & 0xfff;
        let n0 = (a0 > 2047 ? a0 - 4096 : a0) / 2047, n1 = (a1 > 2047 ? a1 - 4096 : a1) / 2047, n2 = 1 - Math.abs(n0) - Math.abs(n1);
        const tt = Math.max(-n2, 0);
        n0 += n0 >= 0 ? -tt : tt; n1 += n1 >= 0 ? -tt : tt;
        const nl = Math.hypot(n0, n1, n2) || 1; n0 /= nl; n1 /= nl; n2 /= nl;
        const nwx = clamp(n0 * b.ex[0] + n2 * b.ez[0], -1, 1), nwz = clamp(n0 * b.ex[1] + n2 * b.ez[1], -1, 1);
        vout[o] = wx; vout[o + 1] = wz; vout[o + 2] = y;
        vout[o + 3] = nwx + 4 * Math.round(aw[v] * 15); vout[o + 4] = nwz + (n1 < 0 ? 4 : 0) + 8 * (DBG_NOAER ? 0 : Math.round((wd >>> 24) / 17)); vout[o + 5] = Math.abs(wx) < half && Math.abs(wz) < half ? 1 : 0;
        remap[v] = nvK;
        return nvK++;
      };
      for (let q2 = 0; q2 + 2 < ni; q2 += 3) {
        let a = r.ib[q2], bb = r.ib[q2 + 1], c = r.ib[q2 + 2];
        if (a >= nv || bb >= nv || c >= nv || aw[a] + aw[bb] + aw[c] <= 0) continue;
        a = cl[a]; bb = cl[bb]; c = cl[c];
        if (a === bb || bb === c || a === c) continue;   // (brief 19) collapsed by the face's merge
        const zc = (f32[a * 4 + 2] + f32[bb * 4 + 2] + f32[c * 4 + 2]) / 3;
        if (zc < c0 || zc >= c1) continue;
        idx[kept] = put(a); idx[kept + 1] = put(bb); idx[kept + 2] = put(c); kept += 3;
      }
      withBuffers(G.svao, () => {
        gl.bindBuffer(gl.ARRAY_BUFFER, G.svbo); gl.bufferData(gl.ARRAY_BUFFER, vout.subarray(0, Math.max(nvK, 1) * 6), gl.DYNAMIC_DRAW);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx.subarray(0, Math.max(kept, 3)), gl.DYNAMIC_DRAW);
      });
      G.sni = kept;
      tot.meshMs += performance.now() - tMesh0; tot.meshN += 1; tot.meshMsMax = Math.max(tot.meshMsMax, performance.now() - tMesh0);
      tot.meshKeptMax = Math.max(tot.meshKeptMax, kept / 3); tot.meshNvMax = Math.max(tot.meshNvMax, nvK);
    } else if (!r.mesh) tot.skipped += 1;
    b.snap = { shift, t, H, A, Sh, Lq, Ux, over, mk, nv: r.nv, ni: r.ni, kept, ns, foamCols };
    if (b.tSnap0 < 0) b.tSnap0 = lastT;
    // (?flipview=particles|both: the particles, for a look at them; read on their own, not every frame)
    if (VIEW !== "surface" && !slot.partBusy) {
      const n = slot.solver.stats.particles;
      if (!slot.partStage) slot.partStage = slot.solver.pool.buffer("flip.part.stage", CAPACITY * PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      if (n > 0) {
        const enc = device.createCommandEncoder();
        enc.copyBufferToBuffer(slot.solver.B.partA, 0, slot.partStage, 0, n * PARTICLE_BYTES);
        device.queue.submit([enc.finish()]);
        slot.partBusy = true;
        slot.partStage.mapAsync(GPUMapMode.READ, 0, n * PARTICLE_BYTES).then(() => {
          if (!dead && b.slot === slot) {
            const view = new Uint8Array(slot.partStage.getMappedRange(0, n * PARTICLE_BYTES));
            withBuffers(G.pvao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, G.pbo); gl.bufferData(gl.ARRAY_BUFFER, view, gl.DYNAMIC_DRAW); });
            G.np = n;
          }
          slot.partStage.unmap(); slot.partBusy = false;
        }, () => { slot.partBusy = false; });
      }
    }
    if (DBG.part) showRead(b, slot, G);
  }

  // ---- (#158 ?flipshowpart) a box's particles for the debug dots: an even sample gathered on the GPU, read back now and then ----
  let gatherPipe = null;
  const showStat = { reads: 0, lastMs: 0, maxMs: 0, sumMs: 0, n: 0, drawn: 0 };
  function showRead(b, slot, G) {
    if (slot.showBusy) return;
    slot.showTick = (slot.showTick || 0) + 1;
    if (slot.showTick % SHOW_EVERY !== 0) return;
    const n = slot.solver.stats.particles;
    if (!(n > 0)) return;
    if (!gatherPipe) gatherPipe = device.createComputePipeline({ layout: "auto", compute: { module: device.createShaderModule({ code: GATHER_WGSL, label: "flip show gather" }), entryPoint: "main" } });
    if (!slot.show) {
      const P = slot.solver.pool;
      slot.show = { dst: P.buffer("flip.show.dst", SHOW_CAP * PARTICLE_BYTES, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC),
        stage: P.buffer("flip.show.stage", SHOW_CAP * PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST),
        uni: P.buffer("flip.show.uni", 16, GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST), bg: null, src: null, u: new DataView(new ArrayBuffer(16)) };
    }
    const S = slot.show, cap = Math.min(n, SHOW_CAP);
    if (S.src !== slot.solver.B.partA) {
      S.src = slot.solver.B.partA;
      S.bg = device.createBindGroup({ layout: gatherPipe.getBindGroupLayout(0), entries: [{ binding: 0, resource: { buffer: S.src } }, { binding: 1, resource: { buffer: S.dst } }, { binding: 2, resource: { buffer: S.uni } }] });
    }
    S.u.setUint32(0, n, true); S.u.setUint32(4, cap, true); S.u.setFloat32(8, n / cap, true); S.u.setUint32(12, 0, true);
    device.queue.writeBuffer(S.uni, 0, S.u.buffer);
    const enc = device.createCommandEncoder();
    const pass = enc.beginComputePass(); pass.setPipeline(gatherPipe); pass.setBindGroup(0, S.bg); pass.dispatchWorkgroups(Math.ceil(cap / 256)); pass.end();
    enc.copyBufferToBuffer(S.dst, 0, S.stage, 0, cap * PARTICLE_BYTES);
    device.queue.submit([enc.finish()]);
    slot.showBusy = true;
    const t0 = performance.now();
    S.stage.mapAsync(GPUMapMode.READ, 0, cap * PARTICLE_BYTES).then(() => {
      if (!dead && b.slot === slot && DBG.part) {
        const view = new Uint8Array(S.stage.getMappedRange(0, cap * PARTICLE_BYTES));
        if (!G.qvao) {
          G.qvao = gl.createVertexArray(); G.qbo = gl.createBuffer();
          withBuffers(G.qvao, () => {
            gl.bindBuffer(gl.ARRAY_BUFFER, G.qbo);
            gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, PARTICLE_BYTES, 0);
            gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, PARTICLE_BYTES, 16);
            gl.enableVertexAttribArray(2); gl.vertexAttribIPointer(2, 1, gl.UNSIGNED_INT, PARTICLE_BYTES, 12);
          });
        }
        withBuffers(G.qvao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, G.qbo); gl.bufferData(gl.ARRAY_BUFFER, view, gl.DYNAMIC_DRAW); });
        G.nq = cap;
      }
      S.stage.unmap(); slot.showBusy = false;
      const ms = performance.now() - t0; showStat.reads += 1; showStat.lastMs = ms; showStat.sumMs += ms; showStat.maxMs = Math.max(showStat.maxMs, ms); showStat.n = n;
    }, () => { slot.showBusy = false; });
  }

  // ---- a stretch follows the sea's clock (step 3: the sea never waits) ----
  // Once a frame: the grids' shift, then as many substeps of all its live boxes as bring it to the sea's time, as
  // far as its share of the frame's GPU budget pays for them (a substep's cost: subMs, measured), then the
  // neighbours' water into the shared cells and a read of each box's water for the sea. Nothing is waited for.
  const timeOf = (b) => b.slot.solver.stats.t;
  // (step 4) the box's GPU work that is still on its way: the sea's next frame waits for it (main.js), at most 4 s
  let pending = 0, pendT0 = 0;
  function workSubmitted() {
    if (pending === 0) pendT0 = performance.now();
    pending += 1;
    device.queue.onSubmittedWorkDone().then(() => { pending = Math.max(0, pending - 1); pendT0 = performance.now(); }, () => { pending = 0; });
  }
  const busy = () => !dead && pending >= QUEUE && performance.now() - pendT0 < 4000;
  function advance(g, f) {
    const tiles = liveOf(g);
    if (!tiles.length) return;
    // (step 5) The grid follows the crest cell by cell, between the substeps. Step 4 moved it at most two cells a frame: enough at
    // 60 frames a second (0.75 cells a frame at c / h = 44 cells a second), but at a 0.08 s sea step the crest goes 3.5 cells a
    // frame and the box fell 2.3 m a second behind its wave (?flipshift=frame: that again).
    // (step 5, round 3) ... and it follows the box's own crest: the box's wave gains 8 to 10 m on the tracker's by the break
    // (NOTES-5 entry 22), which is most of a short box's room in front. The measured offset (the tiles' middle value, low-passed
    // 0.5 s, never back) is added to the grid's travel (?flipfollow=0: the tracker's speed alone).
    // (brief 15) The offset is taken against the linear tracker: with ?breakfront / ?breakbore the tracker runs ahead of it
    // by lip.extra, which the grid (at c) does not take.
    if (FOLLOW > 0) {
      const offs = [];
      for (const b of tiles) if (b.align) { const v = b.align.off.slice(1, 4).map((o, n) => o + (b.align.ex ? b.align.ex[n + 1] : 0)).filter(Number.isFinite).sort((x, y) => x - y); if (v.length) offs.push(v[v.length >> 1]); }
      if (offs.length) { offs.sort((x, y) => x - y); const want = clamp(FOLLOW * offs[offs.length >> 1], 0, FOLLOW_MAX); g.follow = Math.max(g.follow || 0, (g.follow || 0) + (1 - Math.exp(-Math.max(0, f.simTime - (g.followT ?? f.simTime)) / 0.5)) * (want - (g.follow || 0))); }
      g.followT = f.simTime;
    }
    for (const b of tiles) { const a = g.t - (b.slot.solver.live.tgtT || g.t); if (a > (g.tgtAgeMax || 0)) g.tgtAgeMax = a; }
    const shiftTo = (t) => Math.min(g.maxShift, Math.floor((g.c * (t - g.tSpawn) + (g.follow || 0)) / g.h));
    const shiftAll = (to, max) => { for (let n = 0; n < max && g.shift < to; n += 1) { for (const b of tiles) { b.slot.solver.shiftOne(); b.shift += 1; } g.shift += 1; } };
    shiftAll(shiftTo(g.t), SHIFT_SUB ? 8 : 2);
    let dt = 1 / 30, cost = 0;
    for (const b of tiles) {
      const solver = b.slot.solver, fd = clamp((g.t - b.tFade) / FADE_T, 0, 1);
      solver.live.volRef = refAt(b, f.simTime); solver.live.landLo = b.landLo ?? (FALL === 0 ? 0 : 1022); solver.live.landHi = b.landHi ?? (FALL === 0 ? 510 : 0);
      solver.live.fade = fd > 0 ? Math.min(1, 0.05 * fd / (1.02 - fd)) : 0;
      { const k = holdOf(b, g.t), A = HOLD_AMP ? (b.holdA || 1) : 1; solver.live.hold = k > 0 ? Math.round(clamp(k, 0, 20) * 100) + 4096 * Math.round(clamp(A, 1, 2) * 1000) : 0; }   // (packed: k x 100, A x 1000 above bit 12)
      dt = Math.min(dt, solver.cflDt()); cost += subMs(b.cells, b.its);
    }
    const behind = f.simTime - g.t;
    g.lag = Math.max(0, behind); g.clockLagMax = Math.max(g.clockLagMax, g.lag);
    let n = 0;
    // (#158) under slow-mo (main.js ?fliptime < 1, not paused) a step waits until TIME_ACC of a CFL step is owed; at 1 this is CATCH
    const TS = globalThis.__oceanTimeScale, owe = !f.paused && TIME_ACC > 0 && TS > 0 && TS < 1 ? Math.max(CATCH, TIME_ACC * dt) : CATCH;
    if (behind > owe) {   // (also while the sea is paused: a box that trails comes up to the held time)
      // (step 4) as many substeps as bring the box to the sea's time. No budget: the next sea frame waits until this
      // work is done (busy, main.js), so a slow GPU lowers the frame rate and the box never trails
      n = clamp(Math.ceil(behind / dt - 1e-6), 1, SUB_MAX);
      const step = Math.min(dt, behind / n);
      for (let i = 0; i < n; i += 1) {
        for (const b of tiles) { const d = g.t + step - timeOf(b); if (d > CATCH) b.slot.solver.submit(Math.min(d, 1 / 30)); }
        g.t += step;
        if (SHIFT_SUB) shiftAll(shiftTo(g.t), 4);
      }
      for (const b of tiles) { b.slot.solver.sync(); b.steps += n; }
      tot.steps += n * tiles.length; g.subMax = Math.max(g.subMax, n);
      if (f.simTime - g.t > 0.02 && !g.capSaid) { g.capSaid = true; console.info(`[flip] substeps ${JSON.stringify({ stretch: g.id, t: +f.simTime.toFixed(2), behind: +behind.toFixed(3), dt: +dt.toFixed(4), n, why: "more than " + SUB_MAX + " substeps asked for in one frame: the rest follows in the next" })}`); }
    }
    for (const b of tiles) {
      b.substeps = n;
      if (n > 0 || !b.snap) takeSnap(b);
      const st = b.slot.solver.stats;
      if (st.statStep !== b.statSeen) {
        b.statSeen = st.statStep;
        // what a cell and sweep costs, from this box's last timed substep (the next stretch is laid out with it)
        if (st.gpuMs > 0 && costFrom !== "url") { const smp = st.gpuMs / (b.cells * (2 * b.its + 25)); msIter += 0.04 * (clamp(smp, 0.25 * msIter, 4 * msIter) - msIter); costFrom = "live"; }
        b.cellsMax = Math.max(b.cellsMax || 0, st.cells); b.cellsSum = (b.cellsSum || 0) + st.cells; b.partsMax = Math.max(b.partsMax || 0, st.particles); b.statN = (b.statN || 0) + 1;
        if (st.nan > 0 && !b.nanSaid) { b.nanSaid = true; console.info(`[flip] box ${b.id}: ${st.nan} NaN at t ${st.t.toFixed(2)}`); }
      }
      b.phase = phaseOf(b, g.t);
      if (st.statStep > 0 && g.t - b.lastLog >= 0.25 - 1e-6) { b.lastLog = g.t; b.history.push(row(b)); }
    }
    if (n > 0) workSubmitted();
    // a stretch the budget cannot keep at the sea's time is given back early (its weight goes to 0 over 0.8 s)
    if (g.lag > LAG_MAX && g.forceOut < 0 && f.simTime - g.tLive > 1.5) {
      g.forceOut = f.simTime; tot.lagged += 1;
      console.info(`[flip] lag ${JSON.stringify({ stretch: g.id, t: +f.simTime.toFixed(2), lag: +g.lag.toFixed(2), dt: +dt.toFixed(4), costMs: +cost.toFixed(2), budgetMs: +(BUDGET_MS * (g.share || 1)).toFixed(2), why: "the stretch is over a second behind the sea: faded out and freed" })}`);
    }
  }

  // ---- the stretch's field for the sea (fftView.js flipAt): height, weight, overhang, foam mask a column ----
  // Weight: each live box's own weight (in over 0.6 s after its first read, out over its fade), blended across the
  // overlaps, then worn down to 0 at the walls: over MARGIN metres from the front and back walls and from the ends
  // of the live boxes along the crest. A box whose weight goes to 0 so lets its neighbours' margin grow in its place:
  // nothing pops when it is freed.
  const tileK = (b, t) => {
    if (!b.live || !b.snap) return 0;
    const g = b.grp;
    let k = sstep(0, 0.6, t - b.tSnap0) * (1 - sstep(b.tFade + 0.15 * FADE_T, b.tFree - 0.05, g.t));
    if (g.forceOut >= 0) k *= 1 - sstep(0, 0.8, t - g.forceOut);
    return k;
  };
  let scrA = new Float32Array(1024), scrB = new Float32Array(1024);
  function compose(g, simTime, dtFrame) {
    const { nx, h, nxT, cx, cz, totNz, field: F, pz: P, wz } = g;
    let S = -1, any = false;
    for (const b of g.tiles) { b.kNow = tileK(b, simTime); if (b.live && b.snap) { S = Math.max(S, b.snap.shift); any = true; } }
    if (g.foamAny) { // the foam mask fades (5 s; 12 s with ?foam=1)
      const dk = Math.exp(-Math.max(dtFrame, 0) / MASK_T), M = g.foamMask; let mx = 0;
      for (let m = 0; m < M.length; m += 1) { const v = M[m]; if (v > 0) { const u = v * dk; M[m] = u < 0.02 ? 0 : u; if (u > mx) mx = u; } }
      g.foamAny = mx >= 0.02 ? 1 : 0;
    }
    if (!any && !g.foamAny && !g.hadField) return;
    if (S < 0) S = g.dispShift;
    g.dispShift = S;
    if (scrA.length < totNz) { scrA = new Float32Array(totNz + 64); scrB = new Float32Array(totNz + 64); }
    scrA.fill(0, 0, totNz); scrB.fill(0, 0, totNz);
    const share = (b, c) => { let wt = 1; if (b.lo && b.lo.snap) wt = Math.min(wt, (c + 0.5) / OV); if (b.hi && b.hi.snap) wt = Math.min(wt, (b.nz - c - 0.5) / OV); return wt; };
    for (const b of g.tiles) {
      if (!b.live || !b.snap) continue;
      for (let c = 0; c < b.nz; c += 1) { const wt = share(b, c); scrA[b.zOff + c] += wt * b.kNow; scrB[b.zOff + c] += wt; }
    }
    const stp = h / MARGIN, stpZ = 0.5 * stp;   // (the ends along the crest over twice the margin: there the box's wave meets the sea's own, at another moment of its break)
    let prev = 0;
    for (let kz = 0; kz < totNz; kz += 1) { P[kz] = scrB[kz] > 0 ? scrA[kz] / scrB[kz] : 0; prev = wz[kz] = Math.min(P[kz], prev + stpZ); }
    prev = 0;
    for (let kz = totNz - 1; kz >= 0; kz -= 1) prev = wz[kz] = Math.min(wz[kz], prev + stpZ);
    const cut = cutAt && cutAt.g === g ? cutAt.Z : -1e9, M = g.foamMask;
    // (#155, ?flipfoamout) for each end, the foam mask's strongest value over the last 6 m of the box at that end, at each
    // column across, blurred across over +-6 columns (round 10c: the whole box's strongest, unblurred, drew hard white slabs)
    let mRow = null;
    if (FOAM_OUT > 0 && g.foamAny) {
      mRow = [new Float32Array(cx), new Float32Array(cx)];
      const E = Math.max(1, Math.round(6 / h)), raw = new Float32Array(cx);
      for (let e2 = 0; e2 < 2; e2 += 1) {
        const k0 = e2 ? Math.max(0, totNz - E) : 0, k1 = e2 ? totNz : Math.min(totNz, E);
        for (let a = 0; a < cx; a += 1) { const I = Math.min(S + (cx === nx ? a : Math.round(a * (nx - 1) / (cx - 1))), nxT - 1); let mm = 0; for (let kz = k0; kz < k1; kz += 1) mm = Math.max(mm, M[I + nxT * kz]); raw[a] = mm; }
        for (let a = 0; a < cx; a += 1) { let sm = 0, n = 0; for (let d = -6; d <= 6; d += 1) { const j = a + d; if (j >= 0 && j < cx) { sm += raw[j]; n += 1; } } mRow[e2][a] = sm / n; }
      }
    }
    for (let cc = 0; cc < cz; cc += 1) {
      const kz = cz === totNz ? cc : Math.round(cc * (totNz - 1) / (cz - 1));
      let b0 = null, b1 = null, w0 = 0, w1 = 0;
      for (const b of g.tiles) {
        if (!b.live || !b.snap) continue;
        const c = kz - b.zOff;
        if (c < 0 || c >= b.nz) continue;
        if (!b0) { b0 = b; w0 = share(b, c); } else if (!b1) { b1 = b; w1 = share(b, c); }
      }
      const wzr = wz[kz], sunk = kz * h < cut, ez0 = clamp(Math.min(kz + 0.5, totNz - kz - 0.5) * stp, 0, 1);
      for (let a = 0; a < cx; a += 1) {
        const i = cx === nx ? a : Math.round(a * (nx - 1) / (cx - 1)), o = (cc * cx + a) * 4;
        let Hh = 0, ov = 0, sh = 0, lq = 0, w = 0;
        // the foam mask ends softly at the field's own walls (round 1: a straight foam line at the front wall)
        // (#155: with ?flipfoamout not at the ends along the crest, where it is carried on past them)
        const ef = Math.min(FOAM_OUT > 0 ? 1 : ez0, clamp(Math.min(i + 0.5, nx - i - 0.5) * stp, 0, 1)), fm = ef * ef * (3 - 2 * ef);
        if (b0) {
          const m0 = clamp(S + i - b0.snap.shift, 0, nx - 1) + nx * (kz - b0.zOff);
          Hh = b0.snap.H[m0]; ov = DBG_NOAER ? 0 : b0.snap.A[m0]; sh = b0.snap.Sh[m0]; lq = b0.snap.Lq[m0];   // (step 4: the third channel is the column's aeration; it was the overhang flag, unread)
          if (b1) {
            const m1 = clamp(S + i - b1.snap.shift, 0, nx - 1) + nx * (kz - b1.zOff);
            Hh = (w0 * Hh + w1 * b1.snap.H[m1]) / (w0 + w1); ov = DBG_NOAER ? 0 : Math.max(ov, b1.snap.A[m1]); sh = Math.max(sh, b1.snap.Sh[m1]); lq = Math.max(lq, b1.snap.Lq[m1]);
          }
          const t = clamp(Math.min(wzr, Math.min(i + 0.5, nx - i - 0.5) * stp), 0, 1);
          w = t * t * (3 - 2 * t);
          if (sunk) { Hh = g.y0 - 0.3; w = 1; }   // (__flip.cut: the sheet out of the way of a look into the stretch)
        }
        // (step 6) the third channel packs the aeration and the barrel's shade, 4 bits each (an integer 0..255, exact in
        // RGBA16F): the sea's vertex stage reads it unfiltered, four texels by hand (fftView.js flipZ). (step 7) + 256 x the
        // jet's thickness over a cavity (0..7): at most 2047, still exact
        if (g.fieldAux) {   // (step 8) the second field: the box nearer this column's own (b0), or b1 where its cavity is the stronger
          const X = g.fieldAux; X[o] = 0; X[o + 1] = -1e4; X[o + 2] = -1e4; X[o + 3] = 0;
          if (b0 && !sunk) {
            let U = b0.snap.Ux, mm = clamp(S + i - b0.snap.shift, 0, nx - 1) + nx * (kz - b0.zOff);
            if (b1 && b1.snap.Ux) { const m1 = clamp(S + i - b1.snap.shift, 0, nx - 1) + nx * (kz - b1.zOff); if (!U || b1.snap.Ux[m1 * 4] > U[mm * 4]) { U = b1.snap.Ux; mm = m1; } }
            if (U) { X[o] = U[mm * 4]; X[o + 1] = U[mm * 4 + 1]; X[o + 2] = U[mm * 4 + 2]; X[o + 3] = U[mm * 4 + 3]; }
          }
        }
        F[o] = Hh; F[o + 1] = w; F[o + 2] = Math.round(clamp(ov, 0, 1) * 15) + 16 * Math.round(clamp(sh, 0, 1) * 15) + 256 * (sunk ? 0 : lq);
        // (brief 19, ?flipfullmesh=2) the column is in the mesh's region (flipDec: the third channel's sign, -1 - k)
        if (LIGHTMESH && b0 && !sunk) { const mk0 = b0.snap.mk, mk1 = b1 && b1.snap.mk; if ((mk0 && mk0[clamp(S + i - b0.snap.shift, 0, nx - 1) + nx * (kz - b0.zOff)]) || (mk1 && mk1[clamp(S + i - b1.snap.shift, 0, nx - 1) + nx * (kz - b1.zOff)])) F[o + 2] = -1 - F[o + 2]; } F[o + 3] = fm * (mRow && (cc === 0 || cc === cz - 1) ? mRow[cc === 0 ? 0 : 1][a] : M[Math.min(S + i, nxT - 1) + nxT * kz]);
      }
    }
    g.dirty = true; g.hadField = any;
  }
  // the stretch's weight at a world point (0 outside it)
  function weightAt(g, x, z) {
    const rx = x - g.O[0], rz = z - g.O[1], X = rx * g.ex[0] + rz * g.ex[1], Z = rx * g.ez[0] + rz * g.ez[1];
    const i = Math.floor(X / g.h) - g.dispShift, kz = Math.floor(Z / g.h);
    if (i < 0 || i >= g.nx || kz < 0 || kz >= g.totNz) return 0;
    const a = g.cx === g.nx ? i : Math.round(i * (g.cx - 1) / (g.nx - 1)), cc = g.cz === g.totNz ? kz : Math.round(kz * (g.cz - 1) / (g.totNz - 1));
    return g.field[(cc * g.cx + a) * 4 + 1];
  }

  // ---- ?flipdiag=1: the box in its own frame (brief review, round 6) ----
  // the highest of g(i) over the box's inner columns, smoothed over five: { x from the box's back, y, i }
  function crestOf(b, g) {
    let best = { x: 0, y: -Infinity, i: 0 };
    for (let i = ZW; i < b.nx - ZW; i += 1) {
      let a = 0, n = 0;
      for (let d = -2; d <= 2; d += 1) { const v = g(i + d); if (Number.isFinite(v)) { a += v; n += 1; } }
      if (n && a / n > best.y) best = { x: (i + 0.5) * b.h, y: a / n, i };
    }
    return best;
  }
  // The middle z slice of φ and velocity and the particles within a cell of it, read back now: the numbers (the box's
  // crest against the tracker's and the ocean target's, columns that overturn, the mesh's top against φ's) and a
  // picture as a PNG data URL: water coloured by speed, bed, target (red), mesh top (green), tracker's crest (magenta).
  async function diag(id) {
    const b = boxes.find((x) => x.id === id);
    if (dead || !b || !b.slot) return null;
    const grp = b.grp;
    {
      const s = b.slot, solver = s.solver, st = solver.stats, { nx, ny, nz, h, y0 } = b, sx = nx + 1, sy = ny + 1, plane = sx * sy, k = nz >> 1, np = st.particles;
      if (!s.diagStage) s.diagStage = solver.pool.buffer("flip.diag.stage", Math.max(SLOT_NODES, solver.nodesCap) + CAPACITY * PARTICLE_BYTES, GPUBufferUsage.MAP_READ | GPUBufferUsage.COPY_DST);
      const enc = device.createCommandEncoder();
      enc.copyBufferToBuffer(solver.B.phi, k * plane * 4, s.diagStage, 0, plane * 4);
      enc.copyBufferToBuffer(solver.B.velA, k * plane * 16, s.diagStage, plane * 4, plane * 16);
      if (np) enc.copyBufferToBuffer(solver.B.partA, 0, s.diagStage, plane * 20, np * PARTICLE_BYTES);
      device.queue.submit([enc.finish()]);
      const bytes = plane * 20 + np * PARTICLE_BYTES;
      await s.diagStage.mapAsync(GPUMapMode.READ, 0, bytes);
      const buf = s.diagStage.getMappedRange(0, bytes).slice(0);
      s.diagStage.unmap();
      const phi = new Float32Array(buf, 0, plane), vel = new Float32Array(buf, plane * 4, plane * 4), pf = new Float32Array(buf, plane * 20, np * 8), pu = new Uint32Array(buf, plane * 20, np * 8);
      const x0 = b.shift * h, zm = (k + 0.5) * h, bedI = (i) => b.bed[k * b.nxT + Math.min(b.shift + i, b.nxT - 1)];
      // φ's surface a column: the top crossing, and how many crossings there are above the bed (3 or more: overturned)
      const top = new Float32Array(nx), cross = new Uint8Array(nx);
      for (let i = 0; i < nx; i += 1) {
        const bed = bedI(i); let t = Math.max(bed, y0), c = 0;
        for (let j = 0; j < ny - 1; j += 1) {
          const yc = y0 + (j + 0.5) * h; if (yc + h < bed) continue;
          const a = phi[i + sx * j], a1 = phi[i + sx * (j + 1)];
          if ((a < 0) !== (a1 < 0)) { c += 1; t = yc + h * a / (a - a1); }
        }
        top[i] = t; cross[i] = c;
      }
      const tg = (i) => b.tgt[(k * b.nxT + Math.min(b.shift + i, b.nxT - 1)) * 4];
      const cb = crestOf(b, (i) => top[i]), co = crestOf(b, tg);
      // the tracker's crest for the stations in the box, from the box's back along the heading
      let tx = 0, tn = 0, tau = 0;
      if (lastLip) for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
        const sq = stOf(lastLip.data, qi); if (!(sq.H > 0)) continue;
        const [X, Z] = toLocal(b, sq.x + sq.hx * sq.d, sq.z + sq.hz * sq.d);
        if (Z > 0.3 * b.W && Z < 0.7 * b.W && X > x0 - 10 && X < x0 + nx * h + 10) { tx += X - x0; tau += sq.tau; tn += 1; }
      }
      let over = 0, meshDiff = 0, meshN = 0, uc = 0;
      for (let i = ZW; i < nx - ZW; i += 1) {
        if (cross[i] >= 3) over += 1;
        if (b.meshTop && b.meshTop[i] > -1e8 && top[i] > bedI(i) + 0.1) { meshDiff = Math.max(meshDiff, Math.abs(b.meshTop[i] - top[i])); meshN += 1; }
      }
      { const j = clamp(Math.floor((cb.y - y0) / h - 1), 0, ny - 1), n = cb.i + sx * j; uc = vel[n * 4]; }
      // (brief 13, #156) why the box's water runs fast: over the crest's columns (+-4), the along-heading speed of the body (more
      // than 4 cells under the top surface), the fastest near the top (the lip / jet, within 2 cells), and of all the water; the
      // front face (where the top falls below half the crest's height, shoreward of it); the still-water depth under the crest
      // and the long-wave speed sqrt(g (d + eta)) from it; the tracker's stations near the middle line with H > 0.3 (the crest
      // log's selection; the trackerCrest above also counts weak stations) and their c, hb, H, sqrt(g (hb + H))
      let bodyU = 0, bodyN = 0, lipU = -1e9, colU = 0, colN = 0, frontX = NaN;
      for (let i = Math.max(ZW, cb.i - 4); i <= Math.min(nx - ZW - 1, cb.i + 4); i += 1) {
        const bed = bedI(i);
        for (let j = 0; j < ny; j += 1) {
          const yc = y0 + (j + 0.5) * h; if (yc + h < bed) continue;
          const n = i + sx * j; if (!(phi[n] < 0)) continue;
          const u = vel[n * 4];
          if (yc < top[i] - 4 * h) { bodyU += u; bodyN += 1; } else if (yc > top[i] - 2 * h) lipU = Math.max(lipU, u);
          colU += u; colN += 1;
        }
      }
      for (let i = cb.i + 1; i < nx - ZW; i += 1) if (top[i] < 0.5 * cb.y) { const a = top[i - 1], c2 = top[i]; frontX = x0 + (i - 0.5 + (a - 0.5 * cb.y) / Math.max(a - c2, 1e-4)) * h; break; }
      const hdC = Math.max(0, -bedI(cb.i));
      let sx2 = 0, sn = 0, sC = 0, sHb = 0, sH = 0;
      const stList = [];
      if (lastLip) for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
        const sq = stOf(lastLip.data, qi); if (!(sq.H > 0)) continue;
        const [X, Z] = toLocal(b, sq.x + sq.hx * sq.d, sq.z + sq.hz * sq.d), [Xs, Zs] = toLocal(b, sq.x, sq.z);
        if (Math.abs(Z - zm) < 3) stList.push([qi, +X.toFixed(2), +Z.toFixed(2), +Xs.toFixed(2), +sq.d.toFixed(2), +sq.H.toFixed(2), +sq.tau.toFixed(2)]);
        if (!(sq.H > 0.3)) continue;
        if (Math.abs(Z - zm) < 2 && X > x0 - 12 && X < x0 + nx * h + 12) { sx2 += X; sC += sq.c; sHb += sq.hb; sH += sq.H; sn += 1; }
      }
      const speed = { frontX: +frontX.toFixed(2), bodyU: bodyN ? +(bodyU / bodyN).toFixed(2) : null, lipU: lipU > -1e8 ? +lipU.toFixed(2) : null, colU: colN ? +(colU / colN).toFixed(2) : null,
        hdC: +hdC.toFixed(2), cTh: +Math.sqrt(9.81 * Math.max(hdC + cb.y, 0)).toFixed(2), trk03: sn ? +(sx2 / sn).toFixed(2) : null,
        stC: sn ? +(sC / sn).toFixed(2) : null, stHb: sn ? +(sHb / sn).toFixed(2) : null, stH: sn ? +(sH / sn).toFixed(2) : null,
        stTh: sn ? +Math.sqrt(9.81 * (sHb + sH) / sn).toFixed(2) : null, stList, y0: +y0.toFixed(2), amp: +b.amp.toFixed(2), seed: b.seed };
      // (brief 14, #159) the shape: the lid and the highest particle of the slice; the top behind the crest (how much of it
      // stands within 0.15 m of the crest's height: a flat top), its mean height over the sea's target there; the slice's water
      // under and over still water (m^2) and its particles in the air (spray-flagged or over the top surface)
      let pyMax = -1e9, airN = 0;
      for (let q = 0; q < np; q += 1) { const o = q * 8; if (Math.abs(pf[o + 2] - zm) > h) continue; const y = pf[o + 1]; pyMax = Math.max(pyMax, y); const ii = clamp(Math.floor(pf[o] / h - b.shift), 0, nx - 1); if ((pu[o + 3] & 1) || y > top[ii] + h) airN += 1; }
      let flatN = 0, backN = 0, backD = 0, under = 0, over2 = 0;
      for (let i = ZW; i <= cb.i; i += 1) { backN += 1; if (top[i] >= cb.y - 0.15) flatN += 1; backD += top[i] - tg(i); }
      for (let i = ZW; i < nx - ZW; i += 1) for (let j = 0; j < ny; j += 1) { const yc = y0 + (j + 0.5) * h; if (yc + h < bedI(i)) continue; if (phi[i + sx * j] < 0) { if (yc < 0) under += h * h; else over2 += h * h; } }
      // (brief 14 round 2) where the water goes: the flux through the inner faces of the back and the front zones (m^2/s, + is
      // shoreward); per column, the water joined to the bed (body: from the bed up to the first air) and the water above an
      // air gap (detached: the lip, the splash-up's arcs); the sea's target over still water across the same columns
      let qBack = 0, qFront = 0, bodyA = 0, detA = 0, tgtOver = 0, detN = 0;
      for (let j = 0; j < ny; j += 1) { const nb = ZW + sx * j, nf = nx - ZW - 1 + sx * j; if (phi[nb] < 0) qBack += vel[nb * 4] * h; if (phi[nf] < 0) qFront += vel[nf * 4] * h; }
      const bodyTop = new Float32Array(nx);
      for (let i = ZW; i < nx - ZW; i += 1) {
        const bed = bedI(i); let inBody = true; bodyTop[i] = bed;
        for (let j = 0; j < ny; j += 1) { const yc = y0 + (j + 0.5) * h; if (yc + 0.5 * h < bed) continue; const wet = phi[i + sx * j] < 0;
          if (inBody && !wet && yc > bed + h) inBody = false; if (!wet) continue; const a = h * clamp(yc + 0.5 * h - Math.max(bed, yc - 0.5 * h), 0, h);
          if (inBody) { bodyA += a; bodyTop[i] = yc + 0.5 * h; } else detA += a; }
        tgtOver += Math.max(0, tg(i)) * h;
      }
      for (let q = 0; q < np; q += 1) { const o = q * 8; if (Math.abs(pf[o + 2] - zm) > h) continue; const ii = Math.floor(pf[o] / h - b.shift); if (ii >= ZW && ii < nx - ZW && pf[o + 1] > bodyTop[ii] + h) detN += 1; }
      const shape = { qBack: +qBack.toFixed(2), qFront: +qFront.toFixed(2), bodyA: +bodyA.toFixed(2), detA: +detA.toFixed(2), detN, tgtOver: +tgtOver.toFixed(2), lid: +(y0 + ny * h).toFixed(2), pyMax: +pyMax.toFixed(2), crestY: +cb.y.toFixed(2), flat: backN ? +(flatN / backN).toFixed(2) : null, flatM: +(flatN * h).toFixed(2),
        backOverSea: backN ? +(backD / backN).toFixed(2) : null, under: +under.toFixed(2), over: +over2.toFixed(2), airN };
      const out = { id: b.id, tile: b.idx, tiles: grp.tiles.length, t: +st.t.toFixed(3), age: +(st.t - b.tSpawn).toFixed(3), phase: b.phase, shift: b.shift, backX: +x0.toFixed(2),
        boxCrest: +cb.x.toFixed(2), boxCrestY: +cb.y.toFixed(2), oceanCrest: +co.x.toFixed(2), oceanCrestY: +co.y.toFixed(2),
        trackerCrest: tn ? +(tx / tn).toFixed(2) : null, tau: tn ? +(tau / tn).toFixed(2) : null, want: +(BEHIND * b.Hb).toFixed(2),
        boxCrestTrack: +(x0 + cb.x).toFixed(2), uCrest: +uc.toFixed(2), c: +b.c.toFixed(2), speed, shape, overturned: over, meshDiff: +meshDiff.toFixed(3), meshCols: meshN, maxSpeed: +st.maxSpeed.toFixed(2) };
      // the picture
      const S = 8, cv = document.createElement("canvas"); cv.width = nx * S; cv.height = ny * S + 22;
      const g = cv.getContext("2d"), small = document.createElement("canvas"); small.width = nx; small.height = ny;
      const sg = small.getContext("2d"), im = sg.createImageData(nx, ny), vmax = 1.45 * b.c;
      for (let j = 0; j < ny; j += 1) for (let i = 0; i < nx; i += 1) {
        const n = i + sx * j, yc = y0 + (j + 0.5) * h, o = ((ny - 1 - j) * nx + i) * 4;
        let r = 205, gg = 225, bl = 240;
        if (yc < bedI(i)) { r = 196; gg = 170; bl = 120; }
        else if (phi[n] < 0) { const v = clamp(Math.hypot(vel[n * 4], vel[n * 4 + 1], vel[n * 4 + 2]) / vmax, 0, 1); r = 10 + 245 * v; gg = 40 + 215 * v; bl = 120 + 135 * v; }
        im.data[o] = r; im.data[o + 1] = gg; im.data[o + 2] = bl; im.data[o + 3] = 255;
      }
      sg.putImageData(im, 0, 0); g.imageSmoothingEnabled = false; g.drawImage(small, 0, 0, nx * S, ny * S);
      const py = (y) => (ny - (y - y0) / h) * S, px = (X) => (X / h) * S;
      g.fillStyle = "#000";
      for (let p = 0; p < np; p += 1) {
        if (Math.abs(pf[p * 8 + 2] - zm) > 0.5 * h || (pu[p * 8 + 3] & 4)) continue;
        g.fillStyle = (pu[p * 8 + 3] & 1) ? "#f00" : (pu[p * 8 + 3] & 2) ? "#fc0" : "#000";
        g.fillRect(px(pf[p * 8] - x0) - 1, py(pf[p * 8 + 1]) - 1, 2, 2);
      }
      const line = (col, f) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); let on = false; for (let i = 0; i < nx; i += 1) { const y = f(i); if (!Number.isFinite(y) || y < -1e8) { on = false; continue; } if (on) g.lineTo((i + 0.5) * S, py(y)); else g.moveTo((i + 0.5) * S, py(y)); on = true; } g.stroke(); };
      line("#e00", tg); if (b.meshTop) line("#0c0", (i) => b.meshTop[i]);
      const vline = (col, X) => { g.strokeStyle = col; g.lineWidth = 2; g.beginPath(); g.moveTo(px(X), 0); g.lineTo(px(X), ny * S); g.stroke(); };
      if (tn) vline("#d0d", tx / tn); vline("#888", BEHIND * b.Hb);
      g.fillStyle = "#fff"; g.fillRect(0, ny * S, cv.width, 22); g.fillStyle = "#000"; g.font = "13px monospace";
      g.fillText(`box ${b.id}  t ${st.t.toFixed(2)} s  age ${(st.t - b.tSpawn).toFixed(2)}  ${b.phase}  crest: box ${out.boxCrest} m  tracker ${out.trackerCrest} (magenta)  target ${out.oceanCrest} (red)  4Hb ${out.want} (grey)  overturned cols ${over}  mesh top green, max diff ${out.meshDiff} m`, 6, ny * S + 15);
      out.png = cv.toDataURL("image/png");
      return out;
    }
  }

  // ---- once a frame, from main.js: after the lip tracker, before the view draws ----
  // f: { lip, simTime, paused, oceanTex, L, N, r2, hs, I, depth }
  let lastT = -1, lastLip = null, budgetSaid = -1;
  const slotOwner = new Array(SLOTS).fill(null);
  function takeSlot(g) {
    let n = slotOwner.indexOf(null);
    if (n < 0 && ghosts.length) { const old = ghosts.shift(); n = old.slot; old.slot = -1; }   // the oldest freed stretch's foam mask goes
    if (n < 0) return false;
    slotOwner[n] = g; g.slot = n;
    return true;
  }
  function update(f) {
    if (dead) return;
    const dtFrame = lastT >= 0 ? Math.max(0, f.simTime - lastT) : 0;
    if (!FRAME_DT && dtFrame > 0.002 && dtFrame < 0.06) frameDt += 0.05 * (dtFrame - frameDt);   // the sea time a frame, for the plan's budget
    lastT = f.simTime; lastLip = f.lip || lastLip; seaL = f.L || seaL; seaN = f.N || seaN;
    const lip = f.lip;
    try {
      if (lip && !f.paused) crossings(lip);
      // the frame's budget is shared by the stretches with live boxes as their planned costs are
      let sum = 0;
      for (const g of groups) if (liveOf(g).length) sum += g.cost;
      for (const g of groups) g.share = sum > 0 ? Math.max(g.cost / sum, g.cost / BUDGET_MS) : 1;
      for (const g of groups.slice()) stepStretch(g, f, lip);
      // a new stretch: laid out when an armed station is found, with the boxes and the GPU budget still free (the
      // boxes other stretches have planned are theirs)
      if (lip && !f.paused && f.simTime !== lastSpawnTry) {
        lastSpawnTry = f.simTime;
        const room = ONE ? (groups.length ? 0 : 1) : MAX_LIVE - boxes.length - groups.reduce((a, g) => a + g.tiles.filter((b) => b.phase === "plan").length, 0);
        const avail = BUDGET_MS - groups.reduce((a, g) => a + g.cost, 0);
        let pick = room > 0 ? pickSpawn(lip, f) : null;
        hSeen *= Math.exp(-Math.max(dtFrame, 0) / 30);
        if (pick && ONE) {
          // the one box is for the largest breaker: a crest under BIG x the largest seen lately stays the sea's own
          hSeen = Math.max(hSeen, pick.s.H);
          if (pick.s.H < BIG * hSeen) { for (const qi of pick.run) armed[qi] = 0; tot.small = (tot.small || 0) + 1; pick = null; }
        }
        const fieldFree = slotOwner.includes(null) || ghosts.length > 0;
        let g = pick && fieldFree && avail > 0.1 * BUDGET_MS ? layout(pick, lip, f, 0, room, avail) : null;
        if (pick && !g && f.simTime - budgetSaid > 0.5) {
          budgetSaid = f.simTime; tot.overBudget += 1;
          console.info(`[flip] skip ${JSON.stringify({ t: +f.simTime.toFixed(2), station: pick.qi, H: +pick.s.H.toFixed(2), dist: +pick.dist.toFixed(0), availMs: +avail.toFixed(2), budgetMs: BUDGET_MS, msIter: +msIter.toExponential(2),
            why: !fieldFree ? "four stretches already have a field in the sea's atlas" : layoutWhy ? layoutWhy : "no box of this stretch fits the frame's GPU budget (or the stretch is too short)" })}`);
        }
        if (g && RECENTRE) {
          // (?fliprecentre=0 turns this off) the stretch is laid again with the sea's own crest (the highest water on the
          // middle line of the box the armed station is in) 4 Hb from the back
          const rx = pick.cx - g.O[0], rz = pick.cz - g.O[1], Z = rx * g.ez[0] + rz * g.ez[1];
          const b = g.tiles.find((x) => Z >= x.own[0] && Z <= x.own[1]) || g.tiles[0];
          ensureBed(b);
          const e0 = probeFull(b, f, true);
          const sea = crestOf(b, (i) => seaEta(e0, (b.nz >> 1) * b.nx + i, b.bed[(b.nz >> 1) * b.nxT + i])).x, trk = rx * g.ex[0] + rz * g.ex[1];
          g.seaLead = sea - trk;   // the sea's own crest ahead of the tracker's there (m)
          const g2 = Math.abs(g.seaLead) > g.h ? layout(pick, lip, f, g.seaLead, room, avail) : null;
          if (g2) { g2.seaLead = g.seaLead; g = g2; }
        }
        if (g && takeSlot(g)) {
          g.id = nextGroup++;
          for (const b of g.tiles) b.id = nextId++;
          for (const qi of pick.run) armed[qi] = 0;   // (a station starts one plan a crest)
          groups.push(g); tot.stretches += 1; if (g.capped) tot.capped += 1;
          console.info(`[flip] stretch plan ${JSON.stringify({ id: g.id, t: +f.simTime.toFixed(2), boxes: g.tiles.map((b) => b.id), stations: g.stations, of: g.of, capped: g.capped, tau: [+g.tauMin.toFixed(2), +g.tauMax.toFixed(2)], lead: LEAD,
            Hb: +g.Hb.toFixed(2), hb: +g.hb.toFixed(2), h: +g.h.toFixed(3), hPlan: +g.hPlan.toFixed(3), dims: [g.nx, g.ny, g.nz], overlap: OV, width: +g.W.toFixed(1), length: +(g.nx * g.h).toFixed(1), spread: +g.spreadRaw.toFixed(1), headings: +g.headings.toFixed(1),
            seaLead: +(g.seaLead || 0).toFixed(2), c: +g.c.toFixed(2), aL: +g.aL.toFixed(2), y0: +g.y0.toFixed(2), track: g.nxT, travel: +(g.maxShift * g.h).toFixed(1), dist: +g.dist.toFixed(0),
            // step 3: what the frame's budget made of it
            sor: g.its, costMs: +g.cost.toFixed(2), availMs: +avail.toFixed(2), budgetMs: BUDGET_MS, msIter: +msIter.toExponential(2), costFrom, frameDt: +frameDt.toFixed(4), planFrame: +planFrame().toFixed(4), dtPlan: +dtPlan(g.h, g.c).toFixed(4), slot: g.slot })}`);
          stepStretch(g, f, lip, true);
        }
        saySkips(lip, f.simTime);
      }
      // (step 5, brief B) the box's crest against the tracker's on the same five lines, at each new read of the box: offset = box
      // less tracker along the heading (m, the tracker taken back to the read's time), low-passed over 0.3 s; lead = how long
      // before the tracker's break (tau 0) the box's line overturned (s). Logged every 0.25 s.
      if (lip && !f.paused) for (const b of boxes) {
        if (!b.live || !b.crestRows || b.crestT === b.alignT) continue;
        const d = lip.data, acc = b.crestRows.map(() => [0, 0, 0, 0, 0]), dtA = Math.max(0, b.crestT - (b.alignT ?? b.crestT));
        b.alignT = b.crestT;
        b.crestDbg = DIAG ? [] : null;   // (brief 13) the middle row's stations, for the diag
        for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
          const sq = stOf(d, qi);
          if (!(sq.H > 0.3)) continue;
          const [X, Z] = toLocal(b, sq.x + sq.hx * sq.d, sq.z + sq.hz * sq.d);
          if (X < b.shift * b.h - 12 || X > (b.shift + b.nx) * b.h + 12) continue;
          b.crestRows.forEach((r, n) => { if (Math.abs(Z - r.z) < 1) { if (n === 2 && DIAG) (b.crestDbg || (b.crestDbg = [])).push([qi, +X.toFixed(2), +Z.toFixed(2), +sq.H.toFixed(2)]); acc[n][0] += X - sq.c * (f.simTime - b.crestT); acc[n][1] += sq.tau - (f.simTime - b.crestT); acc[n][2] += sq.H; acc[n][3] += 1; if (lip.extra) acc[n][4] += lip.extra[qi]; } });
        }
        const al = b.align || (b.align = { ex: b.crestRows.map(() => 0), off: b.crestRows.map(() => NaN), lead: b.crestRows.map(() => NaN), leadNow: 0, z: b.crestRows.map((r) => r.z) }), ka = 1 - Math.exp(-dtA / 0.3);
        const rows = b.crestRows.map((r, n) => {
          const a = acc[n], m = a[3] || 1, raw = a[3] ? clamp(r.x - a[0] / m, -3, 14) : NaN, tau = a[3] ? a[1] / m : NaN;
          if (Number.isFinite(raw)) al.off[n] = Number.isFinite(al.off[n]) ? al.off[n] + ka * (raw - al.off[n]) : raw;
          if (a[3]) al.ex[n] = a[4] / m;   // (brief 15) the tracker's crest past the linear one here (breakfront, breakbore)
          if (b.tOver[n] >= 0 && !Number.isFinite(al.lead[n]) && Number.isFinite(tau)) al.lead[n] = clamp(-(tau - (b.crestT - b.tOver[n])), -0.3, 0.8);
          return { z: +r.z.toFixed(1), box: +r.x.toFixed(2), y: +r.y.toFixed(2), over: r.over, tOver: +b.tOver[n].toFixed(2), trk: a[3] ? +(a[0] / m).toFixed(2) : null, off: Number.isFinite(raw) ? +raw.toFixed(2) : null,
            offLp: Number.isFinite(al.off[n]) ? +al.off[n].toFixed(2) : null, tau: a[3] ? +tau.toFixed(2) : null, H: a[3] ? +(a[2] / m).toFixed(2) : null, lead: Number.isFinite(al.lead[n]) ? +al.lead[n].toFixed(2) : null };
        });
        { const ls = al.lead.filter(Number.isFinite).sort((x, y) => x - y), want = ls.length ? ls[ls.length >> 1] : 0; al.leadNow += ka * (want - al.leadNow); }
        if (b.crestT - (b.crestLog ?? -1) >= 0.25 - 1e-6) { b.crestLog = b.crestT; console.info(`[flip] crest ${JSON.stringify({ id: b.id, t: +b.crestT.toFixed(2), sea: +f.simTime.toFixed(2), ...(DIAG ? { dbg: b.crestDbg } : {}), back: +(b.shift * b.h).toFixed(2), align: ALIGN, lead: +al.leadNow.toFixed(2), holdA: +(b.holdA || 1).toFixed(2), hold: +(b.slot.solver.live.hold || 0), rows })}`); }
      }
      // the stretches' fields for the sea, and the freed stretches' foam masks while they last
      for (const g of groups) compose(g, f.simTime, dtFrame);
      // (step 4) the lag that shows: the sea's time less the time of the box's water drawn this frame
      if (!f.paused) for (const b of boxes) if (b.live && b.snap && b.kNow > 0.05) { const l = Math.max(0, f.simTime - b.snap.t); b.grp.lagShown = l; if (l > b.grp.lagMax) b.grp.lagMax = l; }
      for (const g of ghosts.slice()) {
        compose(g, f.simTime, dtFrame);
        if (!g.foamAny || f.simTime > g.ghostUntil) { ghosts.splice(ghosts.indexOf(g), 1); if (g.slot >= 0) { slotOwner[g.slot] = null; g.slot = -1; } }
      }
      // the boxes' foam into the sea's cover; the spray of freed boxes until it has landed
      if (!f.paused) for (const b of boxes) if (b.live && b.snap && b.foamN) layFoam(b, false);
      for (let i = orphans.length - 1; i >= 0; i -= 1) if (f.simTime - orphans[i].t > 2.8) { const o = orphans[i]; gl.deleteBuffer(o.bo); gl.deleteVertexArray(o.vao); orphans.splice(i, 1); }
      // no double draw: the stations a stretch covers carry no lip (plunging and spilling strengths go down as the
      // stretch's weight comes up, over the same margin), before the view uploads them
      if (lip) {
        const d = lip.data;
        for (const g of groups) {
          if (!g.hadField) continue;
          for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
            const o = qi * R;
            if (d[o + 7] <= 0 && d[o + 15] <= 0) continue;
            const w = weightAt(g, d[o] + d[o + 2] * d[o + 4], d[o + 1] + d[o + 3] * d[o + 4]);
            if (w <= 0) continue;
            d[o + 7] *= 1 - w; d[o + 15] *= 1 - w;
          }
        }
        // (step 5, brief B) The drawn barrel takes its crest from the live box. The box's wave runs ahead of the tracker's
        // (finite-amplitude speed against the linear one: 2 m at the box's birth, 8 m by the break) and overturns a little
        // before the tracker's tau 0. The stations along a box, and ALIGN_M beyond each end on a smooth step, are moved
        // along their heading by the box's measured offset (between the five lines; the end line's beyond the end) and
        // their tau by its lead. Only the stations' numbers change (lipView's mesh and the sheet's move read them).
        if (ALIGN) {
          alignW.fill(0);
          for (const b of boxes) {
            const al = b.align;
            if (!b.live || !al || !(b.kNow > 0)) continue;
            const L = b.nz * b.h, zs = al.z, kf = clamp(b.kNow, 0, 1);
            const offAt = (Z) => {
              let lo = -1, hi = -1;
              for (let n = 0; n < zs.length; n += 1) { if (!Number.isFinite(al.off[n])) continue; if (zs[n] <= Z) lo = n; else if (hi < 0) hi = n; }
              if (lo < 0 && hi < 0) return 0;
              if (lo < 0) return al.off[hi];
              if (hi < 0) return al.off[lo];
              return al.off[lo] + (al.off[hi] - al.off[lo]) * (Z - zs[lo]) / Math.max(zs[hi] - zs[lo], 1e-3);
            };
            for (let qi = 0; qi < BREAK_RAYS; qi += 1) {
              const o = qi * R;
              if (!(d[o + 5] > 0.3)) continue;
              const [X, Z] = toLocal(b, d[o] + d[o + 2] * d[o + 4], d[o + 1] + d[o + 3] * d[o + 4]);
              if (Z < -ALIGN_M || Z > L + ALIGN_M || X < b.shift * b.h - 12 || X > (b.shift + b.nx) * b.h + 12) continue;
              const u = Z < 0 ? -Z / ALIGN_M : Z > L ? (Z - L) / ALIGN_M : 0, w = kf * (1 - u * u * (3 - 2 * u));
              if (w <= alignW[qi]) continue;
              alignW[qi] = w; alignD[qi] = w * offAt(Z); alignT[qi] = w * al.leadNow; alignIn[qi] = u === 0 ? 1 : 0;
            }
          }
          // (proof review) ... and its plunging lip shrinks to nothing toward the box over the same zone: a full drawn lip moved 8 to 12 m
          // forward of the sheet's own swell stood in the shallows as a dark detached slab (p5-proof on-q3-t09.25, t09.75)
          for (let qi = 0; qi < BREAK_RAYS; qi += 1) if (alignW[qi] > 0) { d[qi * R + 4] += alignD[qi]; d[qi * R + 6] += alignT[qi]; if (ALIGN_FADE && (ALIGN_FADE_IN || alignIn[qi] === 0)) d[qi * R + 7] *= 1 - alignW[qi]; }
        }
      }
    } catch (e) { fail(e); }
  }
  // One stretch, once a frame: its planned boxes are made as their own stations cross -lead, seeded boxes get their
  // solver and join, live ones are probed, advanced and freed.
  let acquiring = Promise.resolve();
  function stepStretch(g, f, lip, first = false) {
    if (!liveOf(g).length) { g.t = f.simTime; g.shift = Math.min(g.maxShift, Math.max(g.shift, Math.floor(g.c * (f.simTime - g.tSpawn) / g.h))); }
    for (const b of g.tiles) {
      if (b.phase === "plan") {
        if (!lip || f.paused) continue;
        const tm = tileTau(b, lip);
        if (tm.n < 2 || tm.max < -LEAD) continue;
        const late = tm.max > -LEAD + GRACE + (first ? 0.05 : 0.02), full = boxes.length >= MAX_LIVE;
        if (late || full || g.forceOut >= 0) {
          b.phase = "missed"; tot.late += tm.n;
          console.info(`[flip] skip ${JSON.stringify({ t: +f.simTime.toFixed(2), box: b.id, stretch: g.id, tile: b.idx, stations: tm.n, tau: +tm.max.toFixed(2), lead: LEAD, why: late ? "its stations were past the spawn window" : full ? "no box free (flipmax)" : "its stretch is being given back (lag)" })}`);
          continue;
        }
        // the first of two reads of the sea a frame apart (η and ∂η/∂t), at the stretch's shift now
        b.phase = "seed"; b.shift = g.shift; b.stations = tm.n;
        ensureBed(b);
        b.e0 = probeFull(b, f, true); b.t0 = f.simTime;
        boxes.push(b); tot.spawned += 1;
      } else if (b.phase === "seed") {
        if (b.building) {
          // its solver is there: it joins at the stretch's shift and clock
          if (b.ready) {
            const solver = b.slot.solver, had = liveOf(g).length > 0;
            while (b.shift < g.shift) { solver.shiftOne(); b.shift += 1; }
            if (had) { for (let n = 0; n < 16 && g.t - timeOf(b) > CATCH; n += 1) solver.submit(Math.min(solver.cflDt(), g.t - timeOf(b))); }
            else { g.t = b.tSpawn; g.tLive = f.simTime; g.credit = 2 * BUDGET_MS; }
            b.live = true; b.building = false; b.phase = "build"; b.lastFull = b.tSpawn; solver.live.volRef = b.oceanVolume;
            relink(g);
            if (FLIPCAM === "barrel" && !g.camSet && globalThis.__oceanViewCmd && globalThis.__oceanViewCmd.free) {
              g.camSet = true;
              const ps = flipcamPose(b);
              globalThis.__oceanViewCmd.free(true, ps);
              console.info(`[flip] flipcam barrel ${JSON.stringify({ box: b.id, eye: ps.eye.map((v) => +v.toFixed(1)), at: ps.at.map((v) => +v.toFixed(1)) })}`);
            }
            console.info(`[flip] box spawn ${JSON.stringify({ id: b.id, stretch: g.id, tile: b.idx, of: g.tiles.length, t: +b.tSpawn.toFixed(2), joined: +f.simTime.toFixed(2), tau: +b.tau0.toFixed(2), tauFirst: +b.tauMax.toFixed(2), stations: b.stations, lo: b.lo ? b.lo.id : null, hi: b.hi ? b.hi.id : null,
              cells: b.cells, h: +b.h.toFixed(3), sor: b.its, particles: b.seedCount, shift: b.shift, tBreak: +b.tBreak.toFixed(2), tFree: +b.tFree.toFixed(2), seed: b.seed, gpuMB: Math.round(slots.reduce((a, x) => a + x.solver.pool.bytes, 0) / 1048576) })}`);
          }
        } else if (f.simTime > b.t0 + 1e-4) {
          const t1 = f.simTime, scene = buildScene(b, b.e0, probeFull(b, f, true), b.t0, t1);
          b.e0 = null; b.seedCount = scene.count;
          const tm = lip ? tileTau(b, lip) : { n: 0 };
          b.tauMax = tm.n ? tm.max : -LEAD; b.tau0 = tm.n ? Math.min(tm.mean, b.tauMax) : -LEAD;
          b.tSpawn = t1; b.tBreak = t1 - b.tau0; b.tLand = b.tBreak + b.aL; b.tFade = b.tLand + BORE_T; b.tFree = b.tFade + FADE_T;
          b.building = true; b.ready = false;
          acquiring = acquiring.then(() => (dead || b.dead ? null : acquire(scene))).then((slot) => { if (slot) { b.slot = slot; b.ready = true; } });
          acquiring.catch(fail);
        }
      } else if (b.live) {
        // the ocean at the walls: a read in flight lands here, the next one is asked for when the clock has moved
        if (b.probe) { const data = b.probe.handle.poll(); if (data) { applyProbe(b, b.probe, data); b.probe = null; } }
        if (g.t >= b.tFree - CATCH || (g.forceOut >= 0 && f.simTime - g.forceOut > 0.85)) { free(b, g.forceOut >= 0 ? "lag" : "done"); continue; }
        if (!b.probe && !f.paused && f.simTime > (b.probeT ?? -1) + 1e-4) {
          b.probe = { kind: "full", shift: b.shift, t: f.simTime, pad: PROBE_PAD, handle: probeFull(b, f, false, PROBE_PAD) };
          b.probeT = f.simTime;
        }
      }
    }
    advance(g, f);
    // the stretch is over when none of its boxes is live or still to come (a planned box whose stations never cross is given up after PLAN_T)
    const open = g.tiles.filter((b) => b.phase === "seed" || b.live).length, planned = g.tiles.filter((b) => b.phase === "plan");
    if (!open && (!planned.length || f.simTime > g.tSpawn + PLAN_T || g.forceOut >= 0)) {
      if (planned.length) console.info(`[flip] skip ${JSON.stringify({ t: +f.simTime.toFixed(2), stretch: g.id, boxes: planned.map((b) => b.id), why: "their stations never crossed -lead as plunging: the stretch is over" })}`);
      groups.splice(groups.indexOf(g), 1); g.dead = true;
      console.info(`[flip] stretch end ${JSON.stringify({ id: g.id, t: +f.simTime.toFixed(2), made: g.tiles.filter((b) => b.phase === "done").length, of: g.tiles.length, lagMax: +g.lagMax.toFixed(3), clockLagMax: +g.clockLagMax.toFixed(3), subMax: g.subMax, tubePeak: g.tiles.map((b) => b.tubePeak || 0), tubeLinesPeak: g.tiles.map((b) => b.tubeLinesPeak || 0), tubeLinesOf: g.tiles.map((b) => (b.tubeKs ? b.tubeKs.length : 0)), tubePeakT: g.tiles.map((b) => +(b.tubePeakT || 0).toFixed(2)),
        diffusePeak: g.tiles.map((b) => b.dPeak || 0), diffuseSprayPeak: g.tiles.map((b) => b.dSprayPeak || 0), dropsPeak: g.tiles.map((b) => b.sprayPeak || 0), residualMean: g.tiles.map((b) => +((b.resSum || 0) / Math.max(1, b.resN || 0)).toFixed(4)), cfl: CFL, omega: OMEGA,
        // step 5: the fluid cells (the pressure's unknowns) and particles, the grid's travel, the solver
        fluidCellsMax: g.tiles.map((b) => b.cellsMax || 0), fluidCellsMean: g.tiles.map((b) => Math.round((b.cellsSum || 0) / Math.max(1, b.statN || 0))), particlesMax: g.tiles.map((b) => b.partsMax || 0), shift: g.shift, maxShift: g.maxShift,
        follow: +(g.follow || 0).toFixed(2), tgtAgeMax: +(g.tgtAgeMax || 0).toFixed(3), residualCellMean: g.tiles.map((b) => +((b.resMeanSum || 0) / Math.max(1, b.resN || 0)).toFixed(4)), profMs: g.tiles.map((b) => (b.profSum ? b.profSum.map((v) => +(v / b.profN).toFixed(2)) : null)), align: ALIGN,
        y0: +g.y0.toFixed(2), deep: DEEP, mg: MG_OPT.cycles ? MG_OPT : 0, shiftSub: SHIFT_SUB, tgtAdv: TGT_ADV, lipfoam: LIPFOAM, steps: g.tiles.map((b) => b.steps),
        h: +g.h.toFixed(3), hPlan: +g.hPlan.toFixed(3), dims: [g.nx, g.ny, g.nz], cells: g.nx * g.ny * g.nz, size: [+(g.nx * g.h).toFixed(1), +(g.ny * g.h).toFixed(1), +g.W.toFixed(1)], sor: g.its, costMs: +g.cost.toFixed(2), overPeak: g.tiles.map((b) => b.overPeak || 0), overLinesPeak: g.tiles.map((b) => b.overLinesPeak || 0), gpuMsMean: g.tiles.map((b) => +((b.gpuSum || 0) / Math.max(1, b.gpuN || 0)).toFixed(2)), residualMax: g.tiles.map((b) => +(b.resMax || 0).toFixed(4)), substeps: g.tiles.map((b) => b.substeps) })}`);
      // its field's weights go to 0 (one more compose); its foam mask stays for the sea while the foam does
      compose(g, f.simTime, 0);
      if (g.foamAny) { g.ghostUntil = f.simTime + GHOST_T; ghosts.push(g); }
      else if (g.slot >= 0) { g.clear = true; }
    }
  }
  // (step 3) the sea's clock never waits for a box
  const behind = () => false;

  // ---- drawing ----
  // The sea's own program draws the boxes' meshes (view.js, right after the sea's sheet: same uniforms, same state).
  const seaU = new Map();
  const seaLocs = (program) => {
    let U = seaU.get(program);
    if (!U) { U = {}; for (const k of ["uFlipA", "uFlipB", "uFlipC", "uFlipM", "uFlipH"]) U[k] = gl.getUniformLocation(program, k); seaU.set(program, U); }
    return U;
  };
  function drawSea(gl2, program, locXZ, locMeta) {
    if (dead || VIEW === "particles" || !boxes.length || globalThis.__flipHideMesh) return;   // (__flipHideMesh: the see-through measure's lip mask, step 6)
    const U = seaLocs(program);
    if (!U.uFlipM || locXZ < 0 || locMeta < 0) return;
    const ab0 = gl.getParameter(gl.ARRAY_BUFFER_BINDING), key = locXZ + ":" + locMeta;
    let any = false;
    for (const b of boxes) {
      if (!b.slot || !b.live || !b.snap || !(b.slot.gl.sni > 0) || b.kNow <= 0.003) continue;
      const G = b.slot.gl;
      gl.bindVertexArray(G.svao);
      if (G.sKey !== key) {
        gl.bindBuffer(gl.ARRAY_BUFFER, G.svbo);
        gl.enableVertexAttribArray(locXZ); gl.vertexAttribPointer(locXZ, 2, gl.FLOAT, false, 24, 0);
        gl.enableVertexAttribArray(locMeta); gl.vertexAttribPointer(locMeta, 4, gl.FLOAT, false, 24, 8);
        G.sKey = key;
      }
      if (!any) { gl.uniform4f(U.uFlipM, 1, 0, 0, 0); any = true; if (DBG_NODEPTH) gl.disable(gl.DEPTH_TEST); }
      if (LIGHTMESH) { gl.enable(gl.POLYGON_OFFSET_FILL); polyOffset(gl, 1.0, 4.0); }   // (brief 19) behind the sheet where both draw
      gl.drawElements(gl.TRIANGLES, G.sni, gl.UNSIGNED_INT, 0);
      if (LIGHTMESH) { gl.disable(gl.POLYGON_OFFSET_FILL); polyOffset(gl, 0, 0); }
    }
    if (any) { gl.uniform4f(U.uFlipM, 0, 0, 0, 0); if (DBG_NODEPTH) gl.enable(gl.DEPTH_TEST); }
    gl.bindVertexArray(null); gl.bindBuffer(gl.ARRAY_BUFFER, ab0);
  }
  // (step 6, item 5) the crest range (box frame, m) over which the box's spray is drawn: the rows whose lip has landed
  // (useSnap: overturned LAND_T s ago, the same range the impact foam uses), a row's width round them; all with ?flipsprayland=0
  const landZ = (b) => (!SPRAY_LAND || b.landLo == null ? [-1e9, 1e9] : b.landHi < b.landLo ? [1e9, -1e9] : [(b.landLo - 1) * b.h, (b.landHi + 2) * b.h]);
  // (step 9 ?flipcam=barrel; #158 factored out for the panel's "Jump to FLIP") the free camera put once in front of box b's
  // break, looking into the barrel from the shore side
  function barrelCam(b, what) {
    // (install merge) the pose comes from flipcamPose (brief 14/15), the same function ?flipcam=barrel uses
    const ps = flipcamPose(b);
    globalThis.__oceanViewCmd.free(true, ps);
    console.info(`[flip] ${what} ${JSON.stringify({ box: b.id, eye: ps.eye.map((v) => +v.toFixed(1)), at: ps.at.map((v) => +v.toFixed(1)) })}`);
  }
  // (#158) the panel's "Jump to FLIP": the barrel pose of the live box nearest its break (else a planned one, else the last
  // freed one's place); false when there has been no box yet
  let lastBox = null;
  function jumpCam() {
    if (dead || !globalThis.__oceanViewCmd || !globalThis.__oceanViewCmd.free) return false;
    const live = boxes.filter((b) => b.live);
    const b = live[0] || groups.flatMap((g) => g.tiles).find((t) => !t.dead) || lastBox;
    if (!b) return false;
    barrelCam(b, "jump");   // (a box not yet at its break: its crest's place at spawn)
    return true;
  }

  // ---- (#158 ?flipshowbox) the boxes' outline ----
  // Each live box: its cuboid (floor y0 to lid y0 + ny h, where its grid is now) and its footprint on the sea plane (y 0);
  // a planned box of a stretch: its footprint only. Drawn faint through everything, then bright where it is not hidden.
  let lineProg = null, LU = {}, lineVao = null, lineBo = null, lineBuf = new Float32Array(0);
  const tileBox = (b) => { const S = b.live ? b.shift : b.grp.shift; return { x0: S * b.h, x1: (S + b.nx) * b.h, y0: b.y0, y1: b.y0 + b.ny * b.h }; };
  function boxLines() {
    const v = [];
    // an edge: 6 vertices of 9 floats (one end x y z + kind, the other end x y z, side, which end)
    const E = (b, a, c, k) => {
      const wa = toWorld(b, a[0], a[2]), wc = toWorld(b, c[0], c[2]);
      for (const [sd, e] of [[-1, 0], [1, 0], [1, 1], [-1, 0], [1, 1], [-1, 1]]) v.push(wa[0], a[1], wa[1], k, wc[0], c[1], wc[1], sd, e);
    };
    for (const g of groups) for (const b of g.tiles) {
      if (b.dead || b.phase === "done" || b.phase === "missed") continue;
      const { x0, x1, y0, y1 } = tileBox(b), W = b.W, k = b.live ? 0 : 1;
      const rect = (y) => { E(b, [x0, y, 0], [x1, y, 0], k); E(b, [x1, y, 0], [x1, y, W], k); E(b, [x1, y, W], [x0, y, W], k); E(b, [x0, y, W], [x0, y, 0], k); };
      rect(0);
      if (!b.live) continue;
      rect(y0); rect(y1);
      for (const [X, Z] of [[x0, 0], [x1, 0], [x1, W], [x0, W]]) E(b, [X, y0, Z], [X, y1, Z], k);
    }
    return v;
  }
  function drawBoxes(vp) {
    const v = boxLines();
    if (!v.length) return;
    if (!lineProg) {
      try { lineProg = glProgram(gl, LINE_VS, LINE_FS, "flip box outline"); } catch (e) { console.error("[flip] " + (e && e.message || e)); DBG.box = false; return; }
      for (const k of ["viewProj", "uA", "uVp", "uW", "uMode"]) LU[k] = gl.getUniformLocation(lineProg, k);
      lineVao = gl.createVertexArray(); lineBo = gl.createBuffer();
      withBuffers(lineVao, () => {
        gl.bindBuffer(gl.ARRAY_BUFFER, lineBo);
        gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 36, 0);
        gl.enableVertexAttribArray(1); gl.vertexAttribPointer(1, 3, gl.FLOAT, false, 36, 16);
        gl.enableVertexAttribArray(2); gl.vertexAttribPointer(2, 2, gl.FLOAT, false, 36, 28);
      });
    }
    if (lineBuf.length < v.length) lineBuf = new Float32Array(v.length * 2);
    lineBuf.set(v);
    withBuffers(lineVao, () => { gl.bindBuffer(gl.ARRAY_BUFFER, lineBo); gl.bufferData(gl.ARRAY_BUFFER, lineBuf.subarray(0, v.length), gl.DYNAMIC_DRAW); });
    gl.useProgram(lineProg); gl.bindVertexArray(lineVao);
    gl.uniformMatrix4fv(LU.viewProj, false, vp);
    // ?flipshowboxpx= CSS px wide (3), in the drawing's own pixels (it may be drawn under the canvas's size)
    const V = gl.getParameter(gl.VIEWPORT), cw = gl.canvas && gl.canvas.clientWidth > 0 ? gl.canvas.clientWidth : V[2] / (globalThis.devicePixelRatio || 1);
    const px = BOX_PX * V[2] / cw, nv = v.length / 9;
    gl.uniform2f(LU.uVp, 0.5 * V[2], 0.5 * V[3]);
    gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false);
    // faint through everything (the edges under the water), then where nothing hides it: a dark halo 2 px wider, then the line
    gl.disable(gl.DEPTH_TEST); gl.uniform1f(LU.uMode, 0); gl.uniform1f(LU.uW, 0.5 * px); gl.uniform1f(LU.uA, 0.45); gl.drawArrays(gl.TRIANGLES, 0, nv);
    gl.enable(gl.DEPTH_TEST);
    gl.uniform1f(LU.uMode, 1); gl.uniform1f(LU.uW, 0.5 * px + px / BOX_PX); gl.uniform1f(LU.uA, 0.55); gl.drawArrays(gl.TRIANGLES, 0, nv);
    gl.uniform1f(LU.uMode, 0); gl.uniform1f(LU.uW, 0.5 * px); gl.uniform1f(LU.uA, 1); gl.drawArrays(gl.TRIANGLES, 0, nv);
    gl.depthMask(true);
  }
  // where the boxes are on screen (for the panel's "FLIP box: off-screen" note): "none" with no box, "on", or the side it is off to
  let boxWhere = "none";
  function boxOnScreen(vp) {
    let any = false, on = false, sx = 0, sy = 0, behindN = 0, n = 0;
    for (const g of groups) for (const b of g.tiles) {
      if (b.dead || b.phase === "done" || b.phase === "missed") continue;
      any = true;
      const { x0, x1, y0, y1 } = tileBox(b);
      for (const X of [x0, x1]) for (const y of [y0, y1]) for (const Z of [0, b.W]) {
        const w = toWorld(b, X, Z), cw = vp[3] * w[0] + vp[7] * y + vp[11] * w[1] + vp[15];
        const cx = vp[0] * w[0] + vp[4] * y + vp[8] * w[1] + vp[12], cy = vp[1] * w[0] + vp[5] * y + vp[9] * w[1] + vp[13];
        n += 1;
        if (cw <= 1e-4) { behindN += 1; continue; }
        const nx = cx / cw, ny = cy / cw;
        if (Math.abs(nx) <= 1 && Math.abs(ny) <= 1) on = true;
        sx += nx; sy += ny;
      }
    }
    boxWhere = !any ? "none" : on ? "on" : behindN === n ? "behind" : Math.abs(sx) >= Math.abs(sy) ? (sx < 0 ? "left" : "right") : (sy < 0 ? "below" : "above");
  }

  // After the lip (view.js): the boxes' spray, and that of freed boxes while it flies; the debug particles.
  function draw(gl2, vp, eye, sun, radPx) {
    if (dead) return;
    const anySpray = !DBG_NOSPRAY && (orphans.length > 0 || boxes.some((b) => b.live && b.slot && (b.slot.gl.ny > 0 || b.slot.gl.nd > 0)));
    const anyPart = VIEW !== "surface" && boxes.some((b) => b.live && b.slot && b.slot.gl.np > 0);
    const anyShow = DBG.part && boxes.some((b) => b.live && b.slot && b.slot.gl.nq > 0), showBox = DBG.box && groups.length > 0;   // (#158)
    if (DBG.box || DBG.part) boxOnScreen(vp);
    if (!anySpray && !anyPart && !anyShow && !showBox) return;
    const cullOn = gl.isEnabled(gl.CULL_FACE), blendOn = gl.isEnabled(gl.BLEND), depthOn = gl.isEnabled(gl.DEPTH_TEST);
    const day = globalThis.__oceanDay;
    gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST);
    if (anyPart) {
      gl.disable(gl.BLEND); gl.depthMask(true);
      gl.useProgram(partProg);
      for (const b of boxes) {
        if (!b.slot || !b.live || !(b.slot.gl.np > 0)) continue;
        const clip = clipOf(b);
        gl.bindVertexArray(b.slot.gl.pvao);
        gl.uniformMatrix4fv(PU.viewProj, false, vp); gl.uniform4f(PU.uFrame, b.O[0], b.O[1], b.ex[0], b.ex[1]);
        gl.uniform2f(PU.uPx, Math.hypot(vp[1], vp[5], vp[9]) * 0.5 * gl.getParameter(gl.VIEWPORT)[3], 0.5 * b.h); gl.uniform1f(PU.uC, b.c); gl.uniform2f(PU.uClip, clip[0], clip[1]);
        gl.uniform2f(PU.uSz, 1.5, 14);
        gl.drawArrays(gl.POINTS, 0, b.slot.gl.np);
      }
    }
    if (anySpray && VIEW !== "particles") {
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false);
      if (!NOSPR.includes("drops")) {
      gl.useProgram(sprayProg);
      gl.uniformMatrix4fv(SU.viewProj, false, vp); gl.uniform1f(SU.uPx, radPx > 0 ? radPx : 0.001);
      gl.uniform3f(SU.dayTint, day ? day[0] : 1, day ? day[1] : 1, day ? day[2] : 1); gl.uniform1f(SU.uLip, LIPSPRAY); gl.uniform1f(SU.uLipSz, LIPSZ);
      for (const b of boxes) {
        if (!b.slot || !b.live || !(b.slot.gl.ny > 0)) continue;
        gl.bindVertexArray(b.slot.gl.yvao);
        gl.uniform1f(SU.uTau, clamp(lastT - b.slot.gl.yT, 0, 0.5)); gl.uniform1f(SU.uK, Math.max(b.kNow, 0.3));
        gl.uniform4f(SU.uFr, b.O[0], b.O[1], b.ex[0], b.ex[1]); gl.uniform2fv(SU.uLand, landZ(b));
        gl.drawArrays(gl.POINTS, 0, b.slot.gl.ny);
      }
      for (const o of orphans) {
        if (o.kind === "diff") continue;
        gl.bindVertexArray(o.vao);
        gl.uniform1f(SU.uTau, Math.max(0, lastT - o.t)); gl.uniform1f(SU.uK, 1); gl.uniform4f(SU.uFr, 0, 0, 1, 0); gl.uniform2f(SU.uLand, -1e9, 1e9);
        gl.drawArrays(gl.POINTS, 0, o.n);
      }
      }
      // (step 4) the diffuse particles: spray and foam sprites
      gl.useProgram(diffProg);
      if (FOAM) { gl.blendFuncSeparate(gl.ONE, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.uniform3f(DU.uEye, eye[0], eye[1], eye[2]); }
      gl.uniform2f(DU.uKinds, NOSPR.includes("spray") ? 0 : 1, NOSPR.includes("foam") ? 0 : 1);
      gl.uniformMatrix4fv(DU.viewProj, false, vp); gl.uniform1f(DU.uPx, radPx > 0 ? radPx : 0.001);
      gl.uniform3f(DU.dayTint, day ? day[0] : 1, day ? day[1] : 1, day ? day[2] : 1); gl.uniform1f(DU.uLip, LIPSPRAY); gl.uniform1f(DU.uLipSz, LIPSZ); gl.uniform2f(DU.uMist, MIST > 0 ? MIST_W : 0, MIST_SZ);
      for (const b of boxes) {
        if (!b.slot || !b.live || !(b.slot.gl.nd > 0)) continue;
        gl.bindVertexArray(b.slot.gl.dvao);
        gl.uniform4f(DU.uFrame, b.O[0], b.O[1], b.ex[0], b.ex[1]);
        gl.uniform1f(DU.uTau, clamp(lastT - b.slot.gl.dT, 0, 0.5)); gl.uniform1f(DU.uK, Math.max(b.kNow, 0.3)); gl.uniform2fv(DU.uLand, landZ(b));
        gl.drawArrays(gl.POINTS, 0, b.slot.gl.nd);
      }
      for (const o of orphans) {
        if (o.kind !== "diff") continue;
        gl.bindVertexArray(o.vao);
        gl.uniform4f(DU.uFrame, o.frame[0], o.frame[1], o.frame[2], o.frame[3]);
        gl.uniform1f(DU.uTau, Math.max(0, lastT - o.t)); gl.uniform1f(DU.uK, 1); gl.uniform2f(DU.uLand, -1e9, 1e9);
        gl.drawArrays(gl.POINTS, 0, o.n);
      }
      gl.depthMask(true);
    }
    // (#158) the debug views, over the normal picture: the particles as dots, then the boxes' outline
    if (anyShow) {
      gl.disable(gl.BLEND); gl.depthMask(false);
      if (!SHOW_DEPTH) gl.disable(gl.DEPTH_TEST);
      gl.useProgram(partProg);
      let drawn = 0;
      for (const b of boxes) {
        if (!b.slot || !b.live || !(b.slot.gl.nq > 0)) continue;
        const clip = clipOf(b);
        gl.bindVertexArray(b.slot.gl.qvao);
        gl.uniformMatrix4fv(PU.viewProj, false, vp); gl.uniform4f(PU.uFrame, b.O[0], b.O[1], b.ex[0], b.ex[1]);
        gl.uniform2f(PU.uPx, Math.hypot(vp[1], vp[5], vp[9]) * 0.5 * gl.getParameter(gl.VIEWPORT)[3], 0.5 * b.h); gl.uniform1f(PU.uC, b.c); gl.uniform2f(PU.uClip, clip[0], clip[1]);
        gl.uniform2f(PU.uSz, SHOW_PX, Math.max(SHOW_PX, 14));
        gl.drawArrays(gl.POINTS, 0, b.slot.gl.nq); drawn += b.slot.gl.nq;
      }
      showStat.drawn = drawn;
      gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    }
    if (showBox) drawBoxes(vp);
    gl.bindVertexArray(null);
    if (cullOn) gl.enable(gl.CULL_FACE); else gl.disable(gl.CULL_FACE);
    if (blendOn) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
    if (!depthOn) gl.disable(gl.DEPTH_TEST);
  }
  // The sea's program before it draws (view.js): the stretches' fields (the atlas on its unit, the slots' frames).
  // After a fallback this still runs and turns every slot off.
  const seaA = new Float32Array(SLOTS * 4), seaB = new Float32Array(SLOTS * 4), seaC = new Float32Array(SLOTS * 4);
  function seaUniforms(gl2, program) {
    const U = seaLocs(program);
    if (!U.uFlipB) return;
    seaA.fill(0); seaB.fill(0); seaC.fill(0);
    gl.activeTexture(gl.TEXTURE0 + FLIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, atlas);
    for (let n = 0; n < SLOTS; n += 1) {
      const g = slotOwner[n];
      if (!g || dead) continue;
      if (g.dirty) {
        const flip = gl.getParameter(gl.UNPACK_FLIP_Y_WEBGL), al = gl.getParameter(gl.UNPACK_ALIGNMENT);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, n * SLOT_H, g.cx, g.cz, gl.RGBA, gl.FLOAT, g.field);
        if (g.fieldAux) gl.texSubImage2D(gl.TEXTURE_2D, 0, AUXX, n * SLOT_H, g.cx, g.cz, gl.RGBA, gl.FLOAT, g.fieldAux);   // (step 8)
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, flip); gl.pixelStorei(gl.UNPACK_ALIGNMENT, al);
        g.dirty = false;
        if (g.clear) { slotOwner[n] = null; g.slot = -1; continue; }   // (a stretch that ended without foam: its zeroed field went up once)
      }
      if (VIEW === "particles" || (!g.hadField && !g.foamAny)) continue;
      const o = toWorld(g, (g.dispShift + 0.5) * g.h, 0.5 * g.h);
      seaA.set([o[0], o[1], g.ex[0], g.ex[1]], n * 4);
      seaB.set([1 / ((g.nx - 1) * g.h), 1 / ((g.totNz - 1) * g.h), g.fieldAux ? 2 : 1, g.h], n * 4);   // (step 8: z 2 = the second field is up)
      seaC.set([0.5 / AW, (n * SLOT_H + 0.5) / (SLOT_H * SLOTS), (g.cx - 1) / AW, (g.cz - 1) / (SLOT_H * SLOTS)], n * 4);
    }
    gl.uniform4fv(U.uFlipA, seaA); gl.uniform4fv(U.uFlipB, seaB); gl.uniform4fv(U.uFlipC, seaC);
    if (U.uFlipM) gl.uniform4f(U.uFlipM, 0, 0, 0, 0);
    if (U.uFlipH) gl.uniform1i(U.uFlipH, FLIP_TEX_UNIT);
    gl.activeTexture(gl.TEXTURE0);
  }
  globalThis.__flipDraw = draw;
  globalThis.__flipSeaDraw = drawSea;
  globalThis.__flipSea = seaUniforms;

  // (#158) the debug views, live: the panel's switches (main.js) and the tools set these
  const debug = {
    get box() { return DBG.box; }, set box(v) { DBG.box = !!v; },
    get part() { return DBG.part; }, set part(v) { DBG.part = !!v; if (!DBG.part) for (const s of slots) s.gl.nq = 0; },
    get anywhere() { return DBG.anywhere; }, set anywhere(v) { DBG.anywhere = !!v; },
    get where() { return DBG.box || DBG.part ? boxWhere : "none"; },   // (with either overlay on: "none" no box, "on", or the side it is off to)
    stats: () => ({ ...showStat, meanMs: showStat.reads ? +(showStat.sumMs / showStat.reads).toFixed(2) : 0, cap: SHOW_CAP, every: SHOW_EVERY, px: SHOW_PX, depth: SHOW_DEPTH, timeAcc: TIME_ACC }),
    jump: () => jumpCam(),
  };
  const api = {
    update, behind, busy, debug,
    get on() { return !dead; }, get reason() { return reason; },
  };
  globalThis.__flip = {
    flipcamPose: (id, kind) => { const b = boxes.find((x) => x.id === id); return b && b.tBreak > 0 ? flipcamPose(b, kind) : null; },
    get on() { return !dead; }, get reason() { return reason; },
    boxes: () => boxes.map(info),
    stats: () => ({ on: !dead, reason, live: boxes.length, stretches: groups.length, max: MAX_LIVE, spawned: tot.spawned, freed: tot.freed, steps: tot.steps, meshSkipped: tot.skipped, meshMs: tot.meshN ? +(tot.meshMs / tot.meshN).toFixed(2) : 0, meshMsMax: +tot.meshMsMax.toFixed(1), meshTriMax: tot.meshKeptMax, meshVertMax: tot.meshNvMax, meshMaskFrac: +(tot.meshMaskFrac || 0).toFixed(3),
      stretchesSpawned: tot.stretches, stretchesCapped: tot.capped, stationsSkipped: tot.late, lead: LEAD,
      // step 3: the budget and what follows the sea how closely
      budgetMs: BUDGET_MS, msIter, costFrom, frameDt, plannedMs: groups.reduce((a, g) => a + g.cost, 0), overBudget: tot.overBudget, lagged: tot.lagged,
      lag: groups.map((g) => ({ id: g.id, lag: +g.lag.toFixed(3), lagMax: +g.lagMax.toFixed(3), h: g.h, hPlan: g.hPlan, sor: g.its, costMs: +g.cost.toFixed(2) })),
      snaps: tot.snaps, snapBusy: tot.snapBusy, foamLaid: tot.foamLaid, ghosts: ghosts.length, sprayFlying: orphans.reduce((a, o) => a + o.n, 0),
      slots: slots.map((s) => ({ busy: !!s.busy, nodesCap: s.solver.nodesCap, bytes: s.solver.pool.bytes })), capacity: CAPACITY, maxCells: MAX_CELLS, view: VIEW,
      timestamps: !!gpu.timestamps, sor: SOR, kv: KV }),
    // a box's rows, one each 0.25 s of its life (live or one of the last 16 freed)
    history: (id) => { const b = boxes.find((x) => x.id === id); if (b) return b.history.slice(); const p = past.find((x) => x.id === id); return p ? p.history.slice() : null; },
    diag,
    // debug: draw nothing of box id's stretch on the low-z side of the box's middle (a side camera then looks into the cut); 0 ends it
    cut: (id) => { const b = boxes.find((x) => x.id === id); cutAt = b ? { g: b.grp, b, Z: b.zOff * b.h + 0.5 * b.W } : null; return !!cutAt; },
    // the stretches and all their boxes, the planned ones too: [{ id, t0, Hb, ex, xCrest (along the track), boxes: [{ id, tile, phase, O, width }] }]
    stretches: () => groups.map((g) => ({ id: g.id, t0: g.tSpawn, Hb: g.Hb, h: g.h, c: g.c, ex: g.ex, ez: g.ez, O: g.O, width: g.W, length: g.nx * g.h, shift: g.shift, xCrest: BEHIND * g.Hb + g.shift * g.h, t: g.t, lag: g.lag,
      boxes: g.tiles.map((b) => ({ id: b.id, tile: b.idx, phase: b.phase, live: b.live, O: b.O, width: b.W, tBreak: b.tBreak, tFree: b.tFree, weight: b.kNow })) })),
    // (step 4, the levels measure) the field the sea's vertex stage blends in at a world point: { H: the box column's water, w: the weight }
    fieldAt: (x, z) => {
      let best = { H: 0, w: 0 };
      for (const g of groups) {
        const rx = x - g.O[0], rz = z - g.O[1], X = rx * g.ex[0] + rz * g.ex[1], Z = rx * g.ez[0] + rz * g.ez[1];
        const i = Math.floor(X / g.h) - g.dispShift, kz = Math.floor(Z / g.h);
        if (i < 0 || i >= g.nx || kz < 0 || kz >= g.totNz) continue;
        const a = g.cx === g.nx ? i : Math.round(i * (g.cx - 1) / (g.nx - 1)), cc = g.cz === g.totNz ? kz : Math.round(kz * (g.cz - 1) / (g.totNz - 1)), o = (cc * g.cx + a) * 4;
        if (g.field[o + 1] > best.w) best = { H: g.field[o], w: g.field[o + 1] };
      }
      return best;
    },
    past: () => past.map((p) => ({ id: p.id, info: p.info, rows: p.history.length })),
    debug,
  };
  console.info(`[flip] on ${JSON.stringify({ max: MAX_LIVE, hold: HOLD, radiate: RAD, maxCells: MAX_CELLS, capacity: CAPACITY, view: VIEW, timestamps: !!gpu.timestamps, its: ITS, omega: OMEGA, cfl: CFL, crest: WIDE, taper: TAPER_M, spray: SPRAY_GAIN, blob: BLOB, behind: BEHIND, ahead: AHEAD, top: TOP, deep: DEEP, mg: MG_OPT.cycles ? MG_OPT : 0, shiftSub: SHIFT_SUB, tgtAdv: TGT_ADV, lipfoam: LIPFOAM, impG: IMP_G, align: ALIGN, blend: ALIGN_M, alignFade: ALIGN_FADE, fall: FALL, land: LAND_T, thick: TH_ON ? [TH_GAP, TH_STEP] : 0, s8: [+SW_SHADOW, +SW_MOUTH, +SW_EDGE, AUX_ON ? EDGE_R : -1], follow: FOLLOW, msIter: +msIter.toExponential(2), costFrom })}`);
  return api;
}
