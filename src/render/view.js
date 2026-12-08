import { VERT_FFT, FRAG_FFT_NORMAL, buildFftMesh, visibleRanges, hazeOff, CREST_DIR, SHORE_SMUDGE, LEE_K, LEE_FN_GLSL, LAND_NEW, LAND_BOTTOM, LAND_SQ, buildLandMesh } from "./fftView.js";
import { SHORE_ON, SHORE_DBG, SHORE_ROT, SHORE_WRAP_L, SHORE_WRAP_GLSL, SWELL_BREAK, WRAP_DBG, SWASH_OLD, WRAPSEAM_OLD } from "../physics/shoreWaves.js";
import { currentIsland, useIsland, sandbarBed, islandFloorVisual, setIslandUniforms, ISLAND_VIS_GLSL, ISLAND_PAGE_TYPE, islandBedOnce, BEACH_SHELF10 } from "../physics/island.js";
// The rocky island's paint and shading are built into the rocky page's shaders only (the type is fixed
// for the page), so the reef and the beach pay nothing for them.
const ROCKY_PAGE = ISLAND_PAGE_TYPE === "rocky";
const REEF_PAGE = ISLAND_PAGE_TYPE === "reef";
import { LOBE_GLSL } from "../physics/roughness.js";
import { timed } from "../physics/passTimer.js";
import { createBoatView, createBuoyView, SHIP_HELM } from "./boatView.js";
import { BOAT_OLD, SHIP_RISE, SHIP_DRAFT } from "../physics/boat.js";
import { buildCoralMeshes, packMesh, VARIANTS as CORAL_VARIANTS } from "./coralMesh.js";
import { ASSETS_OLD, SAND_UNIT, SAND_TEX_GLSL, CLUSTER_DECL_GLSL, CLUSTER_READ, createSandArray } from "./sandTex.js";
// #57 the water shade under the boat: semi-axes along / across the sun (m) and the height of the body
// that casts it over the boat's origin. The 35 m pirate ship's, or the 8 m sloop's on ?boat=old.
// #58 the ship rides SHIP_RISE (1.2 m) higher than 34.26, its shading body with it.
const SHADE = BOAT_OLD ? { len: "5.2", wid: "2.3", up: 1.2 } : { len: "11.0", wid: "5.5", up: 2.6 + SHIP_RISE };
import { BED_GLSL, bedRelief, setBedRippleDir, VISUAL_CUT, visualBedY, drawDepth, abyssOf, cutT, cutOf, openBedY, drawnDepth } from "./seabed.js";
import { RIPPLE_GLSL, rippleUniforms } from "../physics/ripples.js";
import { SHIP_WAKE_GLSL } from "../physics/shipFx.js";
import { WAVENUMBER_GLSL } from "../physics/spectrum.js";
import { drawSkyDome, setV23Uniforms, setBedOnly, drawSunLens } from "./v23hooks.js";
import { createLightMaps, lightSampleGlsl, shadowGlsl, causLiveGlsl, CAUS_KNOBS, SHAFT_LOOK29, SHAFT_LOOK_FIX1, SHAFT_LOOK_FIX3 } from "./light.js";
import { shaftVolGlsl } from "./shaftVol.js";
import { godRaysGlsl, godRaysDeclGlsl, uwShaftGlsl, createGodRays, RAYS_ON, invert4 } from "./godRays.js";
import { UW_GLSL, UW_KNOBS, uwParams, createUnderwater, UW_ENV_DEF, uwEnvSampler, createUwEnv } from "./underwater.js";
import { createUwIsland } from "./uwIsland.js";
import { assertFragmentSamplers } from "./samplerBudget.js";
// v32-bundle3 rays round 3 tuning knobs: a number from ?name= (clamped), or the default.
const R3Q = (name, def, lo, hi) => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get(name) : null; const v = q === null ? NaN : Number(q); return (Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def).toFixed(4); };
const R3V = (name, def) => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get(name) : null; const v = q === null ? [] : q.split(",").map(Number); return "vec3(" + (v.length === 3 && v.every(Number.isFinite) ? v : def).map(x => x.toFixed(4)).join(", ") + ")"; };
// Beach bisect toggles: ?beach=nodamp drops the damp darkening, ?beach=nosurf the shore foam.
const BEACH_MODE = (() => {
  const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("beach") : null;
  return q === "nodamp" ? 1 : q === "nosurf" ? 2 : 0;
})();
import { SEABED_LUT } from "./seabedLut.js";
import { revzWanted, enableRevz, bindMain, presentMain, perspectiveFor, polyOffset, sceneDepthFormat } from "./depth.js";
import { CURL_SHAPE_GLSL, CURL_SLOTS, curlX } from "../physics/gpuSurface.js";
import { CURL_DBG } from "../physics/breakers.js";
import { createBreakDebug } from "./breakDebug.js";
import { ROCK_DBG } from "../physics/breakRock.js";
import { LIP_ON } from "../physics/breakLip.js";
import { FLIP_FULLMESH_MODE } from "../flip/flipFlags.js";
import { createLipView, LIP_TEX_UNIT } from "./lipView.js";
import { createRockView, ROCK_SPRAY_ON } from "./rockView.js";
import { createRockSheet } from "./rockSheet.js";
import { ROCK_SHEET_ON } from "../physics/breakRock.js";
const FAR_HALVE_DEFAULT = 0; // 05:16 horizon bar: quarter-density far rings flattened the sun25 silhouette (?farhalve=1 to test)
const CHUNK_DEFAULT = 1; // v28 chunk (Michael 09:23): only the one square tile of sea (size slider), no horizon rings (?chunk=0 for the full sea)
const ONE_COPY_DEFAULT = 0; // GAD 01:08: onecopy=0 (all three FFT copies at every distance)
const TILE_THIN_DEFAULT = 1; // GAD 01:08: tile mesh at half density past ~100 m (?tilethin=0 off)
const TILE_THIN_D1 = 75; // = fftView.js TILE_THIN_D1
// #34 Detail distance: the options-menu slider's live value (hud.js), read every frame. Every camera-distance
// detail threshold is multiplied by it (footprint lods divide by it); 1 leaves every number as it was.
// #104 (0.11) Detail distance up to 6x (was 3x), and the fine detail fades by the pixel's footprint as well as by distance
// (a top-down or zoomed view keeps it as far as a pixel can hold it). ?detail011=old: the 0.10 fades and 3x cap.
const DETAIL011 = typeof location === "undefined" || new URLSearchParams(location.search).get("detail011") !== "old";
const detailDist = () => { const v = Number(globalThis.__detailDist); return Number.isFinite(v) && v > 0 ? Math.min(DETAIL011 ? 6 : 3, Math.max(0.5, v)) : 1; };

function lookAt(eye, center, up) {
  let z0 = eye[0] - center[0];
  let z1 = eye[1] - center[1];
  let z2 = eye[2] - center[2];
  let len = Math.hypot(z0, z1, z2) || 1;
  z0 /= len; z1 /= len; z2 /= len;
  let x0 = up[1] * z2 - up[2] * z1;
  let x1 = up[2] * z0 - up[0] * z2;
  let x2 = up[0] * z1 - up[1] * z0;
  len = Math.hypot(x0, x1, x2) || 1;
  x0 /= len; x1 /= len; x2 /= len;
  const y0 = z1 * x2 - z2 * x1;
  const y1 = z2 * x0 - z0 * x2;
  const y2 = z0 * x1 - z1 * x0;
  return new Float32Array([
    x0, y0, z0, 0,
    x1, y1, z1, 0,
    x2, y2, z2, 0,
    -(x0 * eye[0] + x1 * eye[1] + x2 * eye[2]),
    -(y0 * eye[0] + y1 * eye[1] + y2 * eye[2]),
    -(z0 * eye[0] + z1 * eye[1] + z2 * eye[2]),
    1,
  ]);
}

function multiply(a, b) {
  const out = new Float32Array(16);
  for (let c = 0; c < 4; c += 1) {
    for (let r = 0; r < 4; r += 1) {
      out[c * 4 + r] =
        a[r] * b[c * 4] +
        a[4 + r] * b[c * 4 + 1] +
        a[8 + r] * b[c * 4 + 2] +
        a[12 + r] * b[c * 4 + 3];
    }
  }
  return out;
}

const VERT = `
attribute vec2 xz;
attribute float height;
attribute vec3 normal;
attribute vec2 shift;
attribute float broken;
attribute float lip;
attribute float foam;
attribute float flag;
attribute float recent;
attribute float fade;
attribute float age;
attribute float ahead;
attribute float run;
attribute float thin;
uniform mat4 viewProj;
varying float vBroken;
varying float vLip;
varying float vFoam;
varying float vFlag;
varying float vRecent;
varying float vFade;
varying float vAge;
varying float vAhead;
varying float vRun;
varying float vThin;
varying vec3 vNormal;
varying vec3 vWorld;
void main() {
  vThin = thin;
  vAge = age;
  vNormal = normal;
  vFlag = flag;
  vRecent = recent;
  vFade = fade;
  vAhead = ahead;
  vRun = run;
  vBroken = broken;
  vLip = lip;
  vFoam = foam;
  vWorld = vec3(xz.x + shift.x, height, xz.y + shift.y);
  gl_Position = viewProj * vec4(vWorld, 1.0);
}
`;

// GPU physics (gpuSurface.js): the same per-vertex values, read straight from the physics
// textures by vertex number instead of streamed from the CPU. Positions still come from xz.
const VERT_GPU = `#version 300 es
in vec2 xz;
uniform mat4 viewProj;
uniform highp sampler2D physA; // height, shift x, shift z, Jacobian
uniform highp sampler2D physB; // normal, steep
uniform highp sampler2D physL; // breaks, lips, thins, crest
uniform highp sampler2D physF; // foam grade, fade, age, strength
uniform highp sampler2D physG; // ahead, run, recent, flag
uniform int physN;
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
out vec3 vNormal;
out vec3 vWorld;
void main() {
  ivec2 cell = ivec2(gl_VertexID % physN, gl_VertexID / physN);
  vec4 a = texelFetch(physA, cell, 0);
  vec4 l = texelFetch(physL, cell, 0);
  vec4 f = texelFetch(physF, cell, 0);
  vec4 g = texelFetch(physG, cell, 0);
  vThin = l.z;
  vAge = f.z;
  vNormal = texelFetch(physB, cell, 0).xyz;
  vFlag = g.w;
  vRecent = g.z;
  vFade = f.y;
  vAhead = g.x;
  vRun = g.y;
  vBroken = l.x;
  vLip = l.y;
  vFoam = f.x;
  vWorld = vec3(xz.x + a.y, a.x, xz.y + a.z);
  gl_Position = viewProj * vec4(vWorld, 1.0);
}
`;

// WebGL2 runs the same shader text as GLSL ES 3.00 (derivatives are core there; GLSL 1.00
// under WebGL2 has none). Only the spelling changes, so the picture is the same.
// v29 seafloor, walls and depth fade (GAD look spec ocean-sim-seafloor-look-spec.md, 2026-10-19).
// Every look constant is here. Kd and GAIN can be overridden from the address for tuning:
// ?kd=R,G,B (m^-1), ?gain=G. Model: floor R(z) = Rinf + (rho - Rinf) exp(-2 Kd z) (round trip),
// wall W(z) = fog + (face - fog) exp(-Kd z) (one way), display_linear = GAIN R; all linear, encoded
// to sRGB at the end (v28's own colour constants are display values).
const SEA_PARAMS = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const SEAFLOOR = {
  kd: (SEA_PARAMS.get("kd") || "0.233,0.0653,0.0257").split(",").map(Number), // Jerlov IA (R 611, G 549, B 464 nm)
  gain: Number(SEA_PARAMS.get("gain") || 1.2),         // exposure: sand at 5 m at luma ~127
  rInf: [0.0017, 0.0094, 0.0437],                      // deep-water reflectance; GAIN*rInf = fog #071B41
  sand: [0.48145, 0.38216, 0.29125],                 // carbonate sand: linear sRGB of the fitted sand spectrum (palette 10:01)
  coral: [0.12, 0.08, 0.05],                           // brown coral
  rock: [0.18, 0.15, 0.12],                            // rock / coralline
  face: [0.02641, 0.06404, 0.1222],                  // the water body face (palette 10:01, linear): the wall top
  meniscus: [0.08231, 0.27064, 0.56329],                 // TRANSL_COLOR (linear), 50% in the 0.10 m band
  sky: [0.2961, 0.3935, 0.4480], skyStorm: [0.1620, 0.1752, 0.2122], // sky horizon (linear; clear / storm), Fresnel on the walls <= 8%
  rippleLen: 0.10, rippleAmp: 0.08,                    // 10 cm sand ripples, +-8% shading at the top
  sliceBand: 0.4,                                      // floor cross-section band at the wall bottom (m)
};
// ?sky=storm: overcast / storm sky (neutral grey ~#70747F, no direct sun); default = the approved sky.
// GAD 10:14 (b): under storm only, the reflection's horizon cut-off (SKY_SEEN) is relaxed: an
// overcast sky is bright right down to the horizon, so rays reflected near it still see grey.
// #11 sky follow-up: the storm sky is a runtime switch, one uniform uStorm (0 clear, 1 storm) in the sea, floor and
// cluster programs, set every frame from __oceanSky.storm (sky.js: ?sky=storm at load, the Storm preset at run time).
// The storm values below are the storm ends of mix(clear, storm, uStorm); nothing recompiles.
const STORM_DECL = "#ifndef U_STORM\n#define U_STORM\nuniform float uStorm;\n#endif\n";
// GAD 10:26: under sky=storm only, everything lit from above in the water (body upwelling,
// translucency lift, floor, walls, reef) is scaled by the overcast-to-clear global irradiance
// ratio. Kasten & Czeplak (1980), Solar Energy 24:177-189: G(N)/G_clear = 1 - 0.75 (N/8)^3.4,
// so at full overcast (N = 8 oktas) 0.25. Roughness, reflectance and the sky reflection are untouched.
const UPWELL_GLSL = `mix(1.0, ${(1 - 0.75 * Math.pow(8 / 8, 3.4)).toFixed(4)}, uStorm)`;
// The storm sky colours (#70747F horizon, #5C5E69 zenith) live in sky.js (STORM_SKY): the dome and the reflection keys.
const v3 = (a) => `vec3(${a.map((x) => Number(x).toFixed(6)).join(", ")})`;
// Issue #43: under the storm sky the water body was still the clear-sky tropical teal. With uStorm the water's
// own colour (the sea's graded body, the side wall's water, the floor LUT's in-scatter) is pulled to a slate
// green-grey (#4E5E5A, display) at STORM_WATER_DIM of its luma, matching the overcast light. mix(.., uStorm):
// 0 is exactly the old colour, so leaving Storm restores it. Colour only, no new samplers.
const STORM_SLATE = [0.83, 1.0, 0.957];                                   // display-encoded hue of #4E5E5A
const STORM_SLATE_LIN = STORM_SLATE.map((x) => Math.pow(x, 2.2));         // the same, linear
const STORM_WATER_DIM = 0.78;
const lumOf = (a) => (0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]).toFixed(6);
// STORM_SLATE_L(c): linear colour c rebuilt as slate at STORM_WATER_DIM of its luma, by uStorm.
const STORM_SLATE_GLSL = `#define STORM_SLATE_L(c) mix(c, ${v3(STORM_SLATE_LIN)} * (${STORM_WATER_DIM.toFixed(4)} * dot(c, vec3(0.2126, 0.7152, 0.0722)) / ${lumOf(STORM_SLATE_LIN)}), uStorm)\n`;
// #8 (34.35): the bed ripples turn the full angle round the island (sfSandTex); ?ripwrap=old is the 34.33 partial wrap.
const RIPWRAP_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("ripwrap") === "old";
// ?ripdebug=1 paints the ripple heading. The branch is compiled in only then: as a runtime branch on uRipDbg (0) with an
// early return, Metal still took it at a few waterline pixels once #8 set lee 0 there (the debug colour, ~(170,162,37) for
// a 45-degree heading, as yellow specks on the wet sand edge).
const RIPDBG_Q = typeof location !== "undefined" && new URLSearchParams(location.search).get("ripdebug") === "1";
const SEAFLOOR_FS = `
varying float vKind;
varying vec4 vSea; // (declared here so the wall shading can read it; dropped from FRAG_FFT_NORMAL below)
varying float vSurfY;
uniform float block;
uniform float uAbyss; // #11 deep floor: 0 on the shelf (and always with the island on), 1 in the abyss (#47: 250 m -> 1 by 500 m)
uniform float uCutT;  // #47 island off: 0 = the slice drawn at 38% of the column, 1 = at its true depth (seabed.js cutT); 0 island on
${ASSETS_OLD ? "uniform sampler2D clusterTex;\n" : ""}uniform vec3 clusterGrid;
${CLUSTER_DECL_GLSL}uniform sampler2D seabedLut;
const float SB_N = ${SEABED_LUT.n}.0;
const float SB_DZ = ${SEABED_LUT.dz};
const vec3 SB_FOG = ${v3(SEABED_LUT.fog)};
// v30.24 (Michael: parts of the seabed ignored the clarity): the baked LUT is the default water; z runs at the clarity's
// equivalent depth (uClarK = Kd(green) / Kd(default) = 22.30 m / Zsd), so the floor, the coral and the wall's floor band fade with it
vec3 sbRow(float z, float row) { return texture2D(seabedLut, vec2((clamp(z * uClarK / SB_DZ, 0.0, SB_N - 1.0) + 0.5) / SB_N, (row + 0.5) / 3.0)).rgb; }
const vec3 SF_KD = ${v3(SEAFLOOR.kd)};
const float SF_GAIN = ${Number(SEAFLOOR.gain).toFixed(6)};
${STORM_DECL}
const vec3 SF_RINF = ${v3(SEAFLOOR.rInf)};
const vec3 SF_SAND = ${v3(SEAFLOOR.sand)};
const vec3 SF_CORAL = ${v3(SEAFLOOR.coral)};
const vec3 SF_ROCK = ${v3(SEAFLOOR.rock)};
const vec3 SF_FACE = ${v3(SEAFLOOR.face)};
const vec3 SF_MENISCUS = ${v3(SEAFLOOR.meniscus)};
${STORM_DECL}${STORM_SLATE_GLSL}#define SF_SKY mix(${v3(SEAFLOOR.sky)}, ${v3(SEAFLOOR.skyStorm)}, uStorm)
const float SF_RIPPLE_LEN = ${SEAFLOOR.rippleLen.toFixed(4)};
const float SF_RIPPLE_AMP = ${SEAFLOOR.rippleAmp.toFixed(4)};
const float SF_SLICE = ${SEAFLOOR.sliceBand.toFixed(4)};
#define SF_UPWELL ${UPWELL_GLSL}
${WAVENUMBER_GLSL}vec3 sfEncode(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
float sfHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float sfNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sfHash(i), sfHash(i + vec2(1, 0)), f.x), mix(sfHash(i + vec2(0, 1)), sfHash(i + vec2(1, 1)), f.x), f.y); }
// Carbonate grain and the reef contact shadow. The ripple field is sfSandTex;
// this is only the sand colour, so a 10 cm stripe is not painted on twice.
#ifdef ISLAND_ON
// v32 t591u: world-anchored sand grain. Fixed octaves in cells per metre, each faded to its mean
// as its cells shrink under a pixel (fp, the pixel's footprint in metres), like a mip chain: the
// grain stays planted on the sand and keeps its size in the world at every zoom, and a far view
// gets the average instead of sub-pixel sparkle. (The island-off floor keeps its old grain.)
float sfOct(vec2 p, float f, float fp, float o) { return (sfNoise(p * f + o) - 0.5) * (1.0 - smoothstep(0.35, 0.9, fp * f)); }
float sfGrain(vec2 p, float fp) {
  return 0.5 + 0.62 * sfOct(p, 40.0, fp, 0.0) + 0.42 * sfOct(p, 13.0, fp, 5.3) + 0.3 * sfOct(p, 4.1, fp, 11.7) + 0.2 * sfOct(p, 1.3, fp, 23.1);
}
// 0.11 #100: gradient noise (quintic fade, hashed unit gradients), 0..1 about 0.5, for the shore lace
float sfGrad(vec2 p) { vec2 i = floor(p), f = fract(p), u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a0 = 6.2832 * sfHash(i), a1 = 6.2832 * sfHash(i + vec2(1, 0)), a2 = 6.2832 * sfHash(i + vec2(0, 1)), a3 = 6.2832 * sfHash(i + vec2(1, 1));
  float n = mix(mix(dot(vec2(cos(a0), sin(a0)), f), dot(vec2(cos(a1), sin(a1)), f - vec2(1, 0)), u.x),
                mix(dot(vec2(cos(a2), sin(a2)), f - vec2(0, 1)), dot(vec2(cos(a3), sin(a3)), f - vec2(1, 1)), u.x), u.y);
  return 0.5 + 0.9 * n; }
// the lace band's field: a 0.4 m and a 0.2 m octave on rotated lattices, warped by a slow 1 m field; the fine octave
// goes to its mean as its cells shrink toward a pixel (fp, the pixel's footprint in metres)
float sfLace(vec2 p, vec2 drift, float fp) {
  const mat2 R1 = mat2(0.866, 0.5, -0.5, 0.866), R2 = mat2(0.276, -0.961, 0.961, 0.276);
  vec2 w = vec2(sfGrad(p * 1.1 + drift * 0.5 + 3.1), sfGrad(p * 1.1 - drift * 0.5 + 7.7)) - 0.5;
  vec2 q = p + 0.35 * w;
  float a = sfGrad(R1 * q * 2.6 + drift), b = sfGrad(R2 * q * 5.1 - drift + 1.7);
  float fb = 1.0 - smoothstep(0.3, 0.8, fp * 5.1), fa = 1.0 - smoothstep(0.3, 0.8, fp * 2.6);
  return 0.5 + 1.0 * (a - 0.5) * fa + 0.65 * (b - 0.5) * fb; // (gradient noise has ~0.6 of value noise's spread: matched)
}
#endif
vec3 sfAlbedo(vec2 q) {
#ifdef ISLAND_ON
  float fpA = max(length(dFdx(q)), length(dFdy(q)));
  float g = sfOct(q, 18.0, fpA, 0.0);
#else
  float g = sfNoise(q * 18.0) - 0.5;
#endif
  vec3 a = vec3(0.76, 0.72, 0.64) * (1.0 + 0.08 * g);
  // clusters are instanced geometry (buildClusters); the sand keeps their soft contact shadow
  // (AO up to -20%), read from the cluster cell table (x, z inside the cell, radius, present).
  float ao = 1.0;
  if (clusterGrid.z > 0.5) {
    vec2 cell = floor((q - clusterGrid.xx) / clusterGrid.y);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 c = cell + vec2(float(i), float(j));
      if (c.x < 0.0 || c.y < 0.0 || c.x >= clusterGrid.z || c.y >= clusterGrid.z) continue;
      vec4 e = ${CLUSTER_READ};
      if (e.w < 0.5) continue;
      vec2 ctr = clusterGrid.xx + (c + e.xy) * clusterGrid.y;
      float rad = e.z * 8.0;
      // Contact under the rock only. A wide disc read as a ring around every mound.
      ao = min(ao, 1.0 - 0.32 * (1.0 - smoothstep(rad * 0.05, rad * 0.42, length(q - ctr))));
    }
  }
  return a * ao;
}
// Orbital ripples. sp is the plane the pattern is drawn in (the floor, or the
// wall face). worldXZ is the sea position the depth and the refraction use.
uniform vec2 uWindDir;
uniform vec2 uCurDir;
uniform float uCurSpd;
uniform float uTp;
uniform float uHsRip;
uniform float uRipDbg;
uniform float uHasIsland;
uniform vec2 uRipC;
uniform float uRipBank;
uniform float uRipFace;
${SAND_TEX_GLSL}${RIPWRAP_OLD ? "" : "vec2 rot2(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }\n"}vec3 sfSandTex(vec2 sp, float bedY) {
  vec2 worldXZ = vWorld.xz;
  float h = max(0.08, -bedY);
  vec2 travel = uRipDir;
  float tlen = length(travel);
  travel = tlen > 0.1 ? travel / tlen : vec2(0.0, 1.0);
  vec2 wind = uWindDir;
  float wlen = length(wind);
  wind = wlen > 0.1 ? wind / wlen : travel;
  bool dry = bedY > 0.02;
  vec2 dir = travel;
  float lee = 0.0;${RIPWRAP_OLD ? "" : "\n  float rwT = 0.0, rwB = 0.0;"}
  if (uHasIsland > 0.5) {
    vec2 rel = worldXZ - uRipC;
    float r = length(rel);
    vec2 radial = r > 1.0 ? rel / r : vec2(0.0, 1.0);
    float turn = (1.0 - smoothstep(1.5, 16.0, h)) * (1.0 - smoothstep(uRipBank, uRipBank + 6.0, r));
    lee = smoothstep(0.15, 0.75, dot(radial, travel)) * (1.0 - smoothstep(uRipFace, uRipBank, r));
    // A full bend closes every crest into a circle around the island, lee side
    // included. Keep a partial wrap; the lee stays with the open-sea direction.
    // A stronger bend closed the crests into bullseyes around the bank and the mounds.
    dir = normalize(mix(travel, -radial, clamp(turn, 0.0, 0.12) * (1.0 - lee)));
${RIPWRAP_OLD ? "" : `    // #8 (34.35) the full turn. The waves bend round both sides of the island to meet in the lee, and the
    // ripples under them turn with them: by up to the point's whole bearing from the upwind side (rwB, 0
    // upwind, +-pi straight downwind), all of it in the shallows near the shore, less with depth and out
    // over the bank. A heading that turns from pixel to pixel bends a straight phase into a fan (the
    // bullseyes the partial wrap kept clear of), so the heading is held in steps of 12 degrees (rwQ),
    // each step's crests straight, the steps cross-faded over a third of a step with a wandering edge:
    // where two steps meet the crests end and fork, as ripple defects do. In the lee the two sides'
    // headings meet; within the seam (0.45 rad either side of the downwind line) the other side's ripples
    // are laid across (rwO), a crossed field, not a kink.
    rwT = (1.0 - smoothstep(1.5, 8.0, h)) * (1.0 - smoothstep(uRipBank, uRipBank + 6.0, r));
    rwB = atan(travel.x * radial.y - travel.y * radial.x, -dot(travel, radial));
    lee = 0.0;
    dir = travel;`}
  }
${RIPDBG_Q ? `  if (uRipDbg > 0.5) {
    float ang = atan(dir.y, dir.x);${RIPWRAP_OLD ? "" : `
    if (rwT > 0.001) { vec2 dd = rot2(travel, floor((rwT * rwB + 0.25 * (sfNoise(sp * 0.035 + 51.0) - 0.5)) / 0.2094395 + 0.5) * 0.2094395); ang = atan(dd.y, dd.x); }`}
    return vec3(0.5 + 0.5 * cos(ang), 0.5 + 0.5 * sin(ang), 0.25 + 0.5 * lee);
  }
` : ""}  float omega = 6.2831853 / max(uTp, 1.0);
  float k = waveNumber(omega, h, 9.81);
  float L = 6.2831853 / max(k, 1e-3);
  float snh = max(sinh(k * h), 0.2);
  float d0 = uHsRip / snh;
  float lam = clamp(0.65 * d0, 0.07, 0.55);
  float ub = 3.14159265 * uHsRip / (max(uTp, 1.0) * snh);
  float shields = (0.5 * 1025.0 * 0.04 * ub * ub) / (1650.0 * 9.81 * 0.0002);
  float sheet = smoothstep(0.55, 0.95, shields);
  float below = smoothstep(0.85, 1.15, h / max(L * 0.5, 1.0));
  // v32 side water: neither the depth cut-off nor sheet flow leaves the bed bare any more. Sheet flow
  // only softens the ripples in the energetic shallows (h < ~4 m); deeper, and under water the waves
  // no longer reach, the last sea's ripples stay as relict ripples (~0.35 m, same heading, a share of
  // the height) wherever the sea has cut the megaripple (uBedRip: not in a dead calm, no bullseye).
  float soften = sheet * (1.0 - smoothstep(1.5, 4.0, h));
  float live = (1.0 - 0.6 * soften) * (1.0 - below) * smoothstep(0.06, 0.45, uHsRip);
  float relict = 0.3 * clamp(uBedRip, 0.0, 1.0);
  float rip = max(live, relict);
  lam = mix(lam, max(lam, 0.35), (1.0 - live / max(rip, 1e-4)));
  vec3 vd = normalize(eye - vWorld);
  float fp = max(length(dFdx(sp)), length(dFdy(sp)));
  float gScale = clamp(2.8 / max(fp, 0.03), 0.45, 32.0);
  vec3 col;
  float eta = 0.0;
  float amp = 0.0;
  float grain = 0.5;
  if (dry) {
    float spacing = clamp(0.02 + 0.004 * uHsRip, 0.02, 0.10);
    float ph = dot(sp, wind) / spacing;
    eta = sin(6.2831853 * ph);
    amp = 0.12 * spacing * (1.0 - smoothstep(spacing * 0.35, spacing * 1.4, fp));
#ifdef ISLAND_ON
    grain = sfGrain(sp, fp);
#else
    vec2 puv = sp + vd.xz * eta * amp * 3.0;
    grain = sfNoise(puv * gScale);
#endif
    col = vec3(0.86, 0.82, 0.74) * (0.90 + 0.22 * (grain - 0.5));
    float slope = amp * 6.2831853 / spacing * cos(6.2831853 * ph);
    col *= 0.72 + 0.28 * clamp(dot(normalize(vec3(-wind * slope, 1.0)), normalize(lightDir)), 0.0, 1.0);
  } else {
    // Natural bedforms, not a grating: the phase (in wavelengths) is warped at three scales (metres,
    // a few crests, about one crest), so crests curve and the spacing drifts; a half-wave slip across
    // a noise contour makes crests end and fork (defects, Y-junctions); the height is patchy. All of it
    // is static noise on the sea position, so the field is deterministic and only its heading eases.
    float phN = 1.6 * sfNoise(sp * 0.21) + 0.45 * sfNoise(sp * 0.9 + 9.0)
             + 0.35 * sfNoise(sp / (lam * 3.0) + 17.0);
    phN += 0.5 * smoothstep(0.42, 0.58, sfNoise(sp / (lam * 6.0) + 31.0));
    float ph = dot(sp, dir) / lam + phN;
    eta = sin(6.2831853 * ph);${RIPWRAP_OLD ? "" : `
    float rwSl = 0.0;
    if (rwT > 0.001) {
      float rwA = rwT * rwB + 0.25 * (sfNoise(sp * 0.035 + 51.0) - 0.5);
      float rwQ = rwA / 0.2094395, rwF = floor(rwQ), rwW = smoothstep(0.33, 0.67, fract(rwQ));
      vec2 rd0 = rot2(travel, rwF * 0.2094395), rd1 = rot2(travel, (rwF + 1.0) * 0.2094395);
      float p0 = dot(sp, rd0) / lam + phN, p1 = dot(sp, rd1) / lam + phN + 0.37;
      eta = mix(sin(6.2831853 * p0), sin(6.2831853 * p1), rwW);
      rwSl = mix(cos(6.2831853 * p0), cos(6.2831853 * p1), rwW);
      dir = normalize(mix(rd0, rd1, rwW));
      ph = mix(p0, p1, rwW);
      float rwS = smoothstep(3.14159265 - 0.45, 3.14159265, abs(rwB));
      if (rwS > 0.0) {
        vec2 rdO = rot2(travel, floor(rwT * (rwB - sign(rwB) * 6.2831853) / 0.2094395 + 0.5) * 0.2094395);
        eta = mix(eta, 0.6 * eta + 0.6 * sin(6.2831853 * (dot(sp, rdO) / lam + phN + 0.21)), 0.5 * rwS);
      }
    }`}
    float cross = lee * sin(6.2831853 * dot(sp, vec2(-dir.y, dir.x)) / (lam * 1.7));
    eta = mix(eta, eta * 0.45 + cross, lee);
    amp = 0.15 * lam * rip * mix(1.0, 0.4, lee);
    amp *= mix(0.3, 1.0, smoothstep(0.2, 0.8, sfNoise(sp * 0.45 + 4.0)));   // patchy height
    amp *= mix(1.0, 0.4, smoothstep(3.0, 15.0, h));                          // low contrast through deep water
    amp *= 1.0 - smoothstep(lam * 0.3, lam * 1.25, fp);
    float asym = uCurSpd > 0.05 ? 0.35 * sign(dot(dir, uCurDir)) : 0.0;
    eta += asym * 0.35 * sin(12.5663706 * ph);
#ifdef ISLAND_ON
    grain = sfGrain(sp, fp);
#else
    vec2 puv = sp + vd.xz * eta * amp * 4.0;
    grain = sfNoise(puv * gScale);
#endif
    float wet = smoothstep(0.7, -0.9, bedY);
${hazeOff("wet") ? "    wet *= 1.0 - smoothstep(-3.0, -2.5, bedY); // ?hazedbg=wet: no wet tint in the first metres\n" : ""}    vec3 dryC = vec3(0.84, 0.80, 0.72);
    // Dry sand, then slightly darker warm wet sand (water in the pores darkens and saturates it), then
    // the sand under clear water. The old wet tint (0.90, 0.92, 0.91) and a neutral sky sheen on the
    // wet film cooled it toward grey: the grey band between the beach and the turquoise.
    vec3 carbonate = mix(dryC, dryC * vec3(0.86, 0.81, 0.72), wet * 0.3);
    col = carbonate * (0.88 + 0.24 * (grain - 0.5));
    float slope = amp * 6.2831853 / max(lam, 0.05) * cos(6.2831853 * ph);${RIPWRAP_OLD ? "" : "\n    if (rwT > 0.001) slope = amp * 6.2831853 / max(lam, 0.05) * rwSl;"}
    // Ripple light and shade, faded in over the first metre of water: the swash and sheet-flow zone is
    // smooth, and a thin film over high-contrast ripple shading read as grey bars below the sand. The
    // fade goes to the flat sand's own shade, so the shallows neither brighten nor dim.
    vec3 Ls0 = normalize(lightDir);
    float flatS = 0.78 + 0.22 * clamp(Ls0.y, 0.0, 1.0);
    float ripS = 0.78 + 0.22 * clamp(dot(normalize(vec3(-dir * slope, 1.0)), Ls0), 0.0, 1.0);
${hazeOff("rip") ? "    ripS = mix(flatS, ripS, smoothstep(2.0, 2.6, h)); // ?hazedbg=rip\n" : ""}    col *= mix(flatS, ripS, smoothstep(0.15, 1.1, h));
    col = mix(col, carbonate * 0.96, 0.5 * soften);
    // The seabed.js bedforms as light and shade: the dunes always, the ~2.4 m megaripple until it is
    // under a pixel. These carry the pattern at the distances a side view sees the floor from.
    // The megaripple is a subtle bedform under the orbital ripples, not a scanline field: a third of its
    // slope, less again in deep water.
    vec2 gB = bedReliefGrad(worldXZ, depth, 0.35 * (1.0 - smoothstep(0.5, 1.6, fp)) * mix(1.0, 0.5, smoothstep(4.0, 15.0, h)));
    vec3 Lb = normalize(lightDir);
    float shadeB = clamp(dot(normalize(vec3(-gB.x, 1.0, -gB.y)), Lb) / max(Lb.y, 0.3), 0.55, 1.5);
${hazeOff("rip") ? "    shadeB = mix(1.0, shadeB, smoothstep(2.0, 2.6, h)); // ?hazedbg=rip\n" : ""}    col *= mix(1.0, shadeB, 0.85 * smoothstep(-0.3, -1.2, bedY));
  }
  float faceY = abs(normalize(cross(dFdx(vWorld), dFdy(vWorld))).y);
  float onWall = 1.0 - smoothstep(0.22, 0.62, faceY);
  float layer = sin(6.2831853 * (sp.y * 0.42 + sfNoise(sp * 0.16) * 1.6));
#ifdef ISLAND_ON
  col *= 1.0 + onWall * (0.11 * layer + 0.18 * (sfGrain(sp + 3.0, fp) - 0.5));
#else
  col *= 1.0 + onWall * (0.11 * layer + 0.18 * (sfNoise(sp * gScale * 0.4 + 3.0) - 0.5));
#endif
${ASSETS_OLD ? "" : "  col *= sdSandMul(sp, fp, lightDir, dry ? 0.0 : h, onWall); // #116 the photo detail (sandTex.js)\n"}  return col * sfAlbedo(sp) / vec3(0.76, 0.72, 0.64);
}
// GAD 2.2 hard cap on sand (floor and the wall's floor slice): no channel above sRGB 194, luma <= 150
vec3 sfCap(vec3 o) { o = min(o, vec3(194.0 / 255.0)); float l = dot(o, vec3(0.2126, 0.7152, 0.0722)); return l > 150.0 / 255.0 ? o * (150.0 / 255.0) / l : o; }
// floor: the baked spectral lookup, A(z) + GAIN rho T(z) (exact for the sand spectrum)
vec3 sfFloor(float z, vec3 rho) { return STORM_SLATE_L(sbRow(z, 0.0)) + SF_GAIN * rho * sbRow(z, 1.0); }
// Water in front of the drawn floor: the real depth in the shallows, sqrt(0.38) of it once deep.
float sfFloorZ(float dReal) { return min(dReal, max(3.0, 0.6164 * dReal)); }
uniform float sfRaw;
#define SAND_DBG ${typeof location !== "undefined" && new URLSearchParams(location.search).get("sanddbg") === "1" ? "true" : "false"}
#define SAND_DBG2 SAND_DBG
#define SAND_SAT ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("sandsat") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 1 && v <= 6 ? v.toFixed(3) : "4.0"; })()}
// ?shaftdbg=1: the shared in-water shaft term (shaftScatter), raw: its integrated signed focus before any
// amplitude, sun, clarity or depth fade, magenta where beams gather and green between them, on black. Both
// the sea seen from above (PHYS_SEA) and the cut-away wall show it; on the wall, dark green where the term is
// skipped (faces turned away), and the sand strip stays sand.
#define SHAFT_DBG ${typeof location !== "undefined" && new URLSearchParams(location.search).get("shaftdbg") === "1" ? "true" : "false"}
// Issue #38: the wall's sand strip (the bottom of the slice) follows the clarity. ?clarstrip=old is the 5e7e54f strip
// (fixed colour); ?clarstripglow= the share of the water's glow that fills the lost sun light, ?clarstripmax= the cap on
// the clear-water gain.
#define CLAR_STRIP ${typeof location !== "undefined" && new URLSearchParams(location.search).get("clarstrip") === "old" ? "false" : "true"}
#define CLAR_STRIP_GLOW ${(() => { const v = Number(typeof location !== "undefined" ? new URLSearchParams(location.search).get("clarstripglow") ?? 0.35 : 0.35); return (Number.isFinite(v) ? v : 0.35).toFixed(4); })()}
#define CLAR_STRIP_MAX ${(() => { const v = Number(typeof location !== "undefined" ? new URLSearchParams(location.search).get("clarstripmax") ?? 1.6 : 1.6); return (Number.isFinite(v) ? v : 1.6).toFixed(4); })()}
#ifdef ISLAND_ON
uniform float uIsland;
uniform float uR2;
// Still depth (m) over the island's bed between which the open-sea foam fades out (PHYS_SEA).
#define FOAM_SHOAL_LO 2.0
#define FOAM_SHOAL_HI 7.0
// islandBed (the physics bed), islandBedVis and islandFloorV (the drawn bank):
// one source in island.js, shared with the sea vertex shader.
${ISLAND_VIS_GLSL}
// The real bed under a drawn floor point. The floor is drawn at 38% of the column (and the bank eased
// into it), but the sand's waves, Shields and wet/dry answer to the real water depth.
float sfRealBed(vec2 xz) {
  float b = -depth + bedRelief(xz, depth);
  if (uHasIsland > 0.5) b = max(b, islandBed(xz));
  return b;
}
// The same ripples and grain the scene pass puts on the open floor, so the
// beach, the bank and the seabed are one sand.
// sfSandTex switches between dry and wet sand on a hard height test. Fed
// a vertex height (piecewise linear on the grid mesh), that switch drew an
// axis-aligned stair, and the sea refracts the scene pass, so the stair
// showed through the shallows. Blend the two looks across the analytic
// bed instead, with a little mottle so the blend is not a clean ring.
// The rocky island (uIsF.w 1) is rock, not sand, from its crown down most of its drop: a dark
// grey-brown with a broad and a fine mottle (both under a few cycles a metre, so a far view does not
// sparkle), handing over to the shelf's sand over the last quarter of the drop. Off the rocky type
// the colour is returned as it was.
${ROCKY_PAGE ? `vec3 sfRock(vec2 sp, vec3 c, float y) {
  vec2 rel = sp - uIslandC;
  float th = length(rel) < 1e-3 ? 0.0 : atan(rel.y, rel.x); // (#140: atan(0, 0) at the centre is NaN)
  float lump = 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4);
  float r = length(rel) / max(1.0 + lump, 0.75);
  float w = 1.0 - smoothstep(uIsD.z - 0.25 * (uIsD.z - uIsD.x), uIsD.z, r);
  if (w < 0.001) return c;
  float m = 0.6 * sfNoise(sp * 0.7) + 0.4 * sfNoise(sp * 2.3 + 7.0);
  // Dark grey basalt, a little browner in broad patches, with a finer mottle; under water (y, the bed
  // height) cooler and greener (wet, with a film of algae), so the bench reads as rock, not a brown smear.
  float hue = smoothstep(0.3, 0.8, sfNoise(sp * 0.13 + 3.0));
${ASSETS_OLD ? `  vec3 rock = mix(vec3(0.2, 0.2, 0.205), vec3(0.27, 0.23, 0.19), hue) * (0.65 + 0.7 * m);
  rock = mix(rock, vec3(0.15, 0.17, 0.16) * (0.7 + 0.6 * m), smoothstep(0.1, -0.6, y));` : `  // #116: the broad mottle stays (gentler), the Dark Rock photo carries the cracks, strata and relief
  vec3 rock = mix(vec3(0.2, 0.2, 0.205), vec3(0.27, 0.23, 0.19), hue) * (0.75 + 0.5 * m);
  rock = mix(rock, vec3(0.15, 0.17, 0.16) * (0.78 + 0.44 * m), smoothstep(0.1, -0.6, y));
  rock *= sdRockMul(sp, y, lightDir, max(-y, 0.0));`}
  return mix(c, rock, 0.85 * w);
}
` : "vec3 sfRock(vec2 sp, vec3 c, float y) { return c; }\n"}vec3 sfSandShore(vec2 sp, float b, float y) {
  float w = smoothstep(0.08, 0.55, b);
  if (w < 0.001) return sfRock(sp, sfSandTex(sp, min(y, 0.0)), y);
  if (w > 0.999) return sfRock(sp, sfSandTex(sp, max(y, 0.05)), y);
  return sfRock(sp, mix(sfSandTex(sp, min(b, 0.0)), sfSandTex(sp, max(b, 0.05)), w), y);
}
vec3 sfSandDetail(vec2 sp) {
  if (uIsland < 0.5) return sfSandTex(sp, sfRealBed(sp));
  // sfRealBed(sp) with the island bed taken once: it is the same point, and the bed is most of the cost.
  float bI = islandBed(sp);
  float bR = -depth + bedRelief(sp, depth);
  if (uHasIsland > 0.5) bR = max(bR, bI);
  return sfSandShore(sp, bI + (sfNoise(sp * 3.4 + 4.0) - 0.5) * 0.1, bR);
}
#endif
${lightSampleGlsl()}
uniform mat4 uShVP;
uniform float uCausDay;
uniform float uCausDeep;
uniform float uSeaL;
uniform vec2 uCaustO;
uniform float uCaustTile;
uniform float uBisect;
${shadowGlsl()}
float shadowVis(vec3 w) {
  if (uBisect > 2.5) return 1.0;
  return shadowFactor(w);
}
// v32 side water: the caustic is the live surface's own focusing (causLive in light.js, defined
// further down, where the FFT samplers are declared). fp is the bed's pixel footprint.
uniform float uCausPix;
// ?causdbg=1 / 2 (issue #24): the sea pixel shows the floor's raw caustic multiplier / the one after the
// fade below, as grey at value / 2 (so 0.5 is a flat sea's 1.0); 3: the raw one at value / 4.
#define CAUS_DBG ${CAUS_KNOBS.dbg | 0}
vec3 gCausDbg = vec3(-1.0);
vec3 causLive(vec3 bedP, vec3 sunDir, float fp);
vec3 shaftField(vec2 xzS, vec2 seg, float fp);
vec3 shaftFieldMean();
vec2 shaftExit(vec2 xz, float dR, vec3 sunDir, float dBedR); // v32-realism fix 1 (light.js)
vec2 shaftExitS(vec2 xz, float dR, vec3 sunDir, float dBedR, vec2 s0);
vec2 shaftSlope(vec2 xz, vec3 sunDir);
vec2 causFftSlope(vec2 xz, float lod);
${godRaysDeclGlsl()}// Issue #26: the sun the water refracts, for the floor caustic and the light shafts: the clock sun on
// the sky dome and the dial (uShadeSun, sky.js sunVector; the moon at night), the same one the rock
// clusters' caustic and the shadows use. lightDir, the surface's shading light, keeps the same azimuth
// at an art-directed lower elevation (about 0.39x: 26 deg when the disc is at 67 deg), and refracting
// that leaned the shafts 42 deg off vertical under a 67 deg sun instead of Snell's 17.
// ?causun=art: the old behaviour (refract lightDir), for A/B only.
vec3 causSunDir() { return ${typeof location !== "undefined" && new URLSearchParams(location.search).get("causun") === "art" ? "lightDir" : "uShadeSun.y > 0.02 ? uShadeSun : lightDir"}; }
vec3 floorMul(vec3 bedP) {
  if (uCausDay < 0.01 || (uBisect > 0.5 && uBisect < 1.5)) return vec3(1.0);
  float col = max(0.0, -bedP.y);
  float fp = max(uCausPix * length(eye - bedP), 0.002);
  gCausCalm = true; // v32-realism3 #36: the floor's caustic is the calm one (light.js causCalm)
  vec3 ratio = (uBisect > 1.5 && uBisect < 2.5) ? vec3(1.0) : causLive(bedP, causSunDir(), fp);
  gCausCalm = false;
  // Off the dry beach and the swash. Strongest from about 0.3 m to 3 m, then it fades.
  float ashore = smoothstep(0.08, 0.45, col);
  // Issue #24: the new shaping is energy-normalised (mean ~1, bands paid for by the gaps), so the
  // shallows take more of it and it fades a little more slowly with depth (?causold=1: as before).
  float fine = exp(-max(col - 0.5, 0.0) * ${CAUS_KNOBS.old ? "0.28" : "0.2"});
  float far = exp(-col * max(uClarK, 0.35) / 12.0);
  float strength = ashore * ${CAUS_KNOBS.old ? "clamp(fine * 0.9 + far * 0.14, 0.0, 0.78)" : "clamp(fine * 1.05 + far * 0.14, 0.0, 0.95)"} * max(uCausDay, 0.0);
#if CAUS_DBG
  gCausDbg = CAUS_DBG == 2 ? mix(vec3(1.0), ratio, strength) : ratio;
#endif
  return mix(vec3(1.0), ratio, strength);
}
// Issues #14 / #23: faint light shafts through the whole water column, one term for the sea seen from
// above (PHYS_SEA) and the cut-away wall (a slice of the same volume). Single scatter along the refracted
// view ray from p0, direction dr, as far as the bed len metres away. The light at a point p is the live
// FFT's focusing where the refracted sun ray through p leaves the surface, the exit point
// p.xz + depth * Rf.xz / Rf.y, so the beams are straight lines fixed in the world along the refracted
// sun, from the surface to the bed: they converge in perspective and shift with parallax like real rays.
// The focusing is read for each sample's own depth (#23): SHAFT_FS bakes it at focal 3, 6 and 12 m
// (R3.yzw) and each sample blends the pair around its focal factor, which runs from 2 m at the surface to
// the floor caustic's 12 m by min(bed, SHAFT_FOCUS_D): a broad gather under the crest that narrows on the
// way down into the caustic's own filaments where it meets the bed (the 12 m field is causLive's fold,
// at the same exit point). Each tap is at the mip of its own screen footprint, or a fraction SHAFT_FPK of
// its spacing along the ray, whichever is wider, so no beam is wider than the focus makes it (the old 2 m
// floor and the #22 widening with depth are gone) and nothing aliases into bands.
// Drawn depth: the cut-away draws the column at cutK of its real depth. The march runs in the drawn
// volume (the ray the eye sees through the face), each sample's light, fade and focus at its real depth
// dd / cutK, and its exit point at drawn depth plus offB (the real minus the drawn bed depth under the
// pixel): on screen the beams lean at the refracted sun's own angle, and at the drawn floor the exit point
// is the floor caustic's, so a beam lands on its caustic line. offB is a plain shift of the pattern over the
// rest of the column. From above cutK = 1 and offB = 0.
// SHAFT_N samples, placed by the view path's own extinction, exp(-SHAFT_C Kd t) (the beam attenuation of
// the line of sight): equal shares of it, so each sample counts the same and the near water, which shows
// the most, gets the closest ones. Each is weighted by the sun's path down to it, exp(-Kd z), so red drops
// out of the deeper ones (a pale cyan). In the shallows the bed's own caustic (bedF: its luma minus the
// flat-sea level) closes the column. Phase: Henyey-Greenstein, g = SHAFT_G (seawater's strong forward
// scatter) with a SHAFT_ISO isotropic lobe, relative to a side view (90 deg): at 09:00 a wall seen
// toward the sun gets ~1.5x, one seen away ~0.75x, from straight above ~0.7x; never 0.
// The weighted mean S (about -0.3..0.5, troughs halved) is the shape; the water in front,
// 1 - exp(-len / 2.5), the clarity, the phase and SHAFT_K set the amplitude. The callers use it as a
// relative change of the sunlit in-scatter, so a beam brightens the water it is in and can never go black.
// Returns rgb (not yet lit by the sun colour) and S raw, for ?shaftdbg=1. ?shaftk=, ?shaftc=, ?shafttop=,
// ?shaftfade=, ?shaftg=, ?shaftiso=, ?shaftknee=, ?shaftfocus=, ?shaftfpk= try other values.
#define SHAFT_K ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftk") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : SHAFT_LOOK29 ? "6.5" : "10.0"; })()}
#define SHAFT_N 16
// v32-realism fix 1: the beams' bright side only. The add-only mean S is lifted by SHAFT_PEAK S^2, so a
// curtain where several sheets gather stands out against the faint ones and the gaps get nothing (no
// signed term, so #29's clamp stays and no purple bands come back at a low sun). ?shaftpeak=0 is off.
#define SHAFT_PEAK ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftpeak") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : SHAFT_LOOK29 ? "0.0" : "3.0"; })()}
// From above, a near-vertical ray stays in the same few beams, so its mean S is larger than the wall's,
// where a level ray crosses many: SHAFT_TOP scales the sea's share so both read at about the same strength.
// Issue #29: 0.2 -> 0.6, with SHAFT_C_TOP, so the beams read as light in the volume through the surface.
#define SHAFT_TOP ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shafttop") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : "0.6"; })()}
// Line-of-sight (beam) attenuation as a multiple of the diffuse Kd: seawater's c is ~3-10 Kd. #23 raised it
// from 2 to 5: the march then weights the near water, as the eye does, so looking across the long crests
// (where a long path averages many crest sheets away) the beams still show. Issue #29 lowers it to 3: at 5
// (1/e after ~4.7 m at clarity 40) a wall showed only the skin of water just behind it, so the beams
// looked painted on the face; at 3 the march reaches ~8 m in, with parallax. SHAFT_K 5 -> 6.5 keeps their
// strength, since the longer path averages more sheets.
#define SHAFT_C ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftc") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v > 0 ? v.toFixed(4) : "3.0"; })()}
// Issue #29: the line-of-sight multiple for a view down through the top surface. Lower, so the march reaches past the first
// few metres (where the light is still a broad gather) into the beams below. ?shaftctop= tries others.
#define SHAFT_C_TOP ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftctop") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v > 0 ? v.toFixed(4) : "2.0"; })()}
// Issue #22: the beams fade with depth. Real beams lose contrast on the way down: the water absorbs and
// scatters the focused light, and the waves' many focal patterns average out and fill the gaps. So each
// sample's focus is faded by exp(-SHAFT_FADE x^2), x = Kd d (Kd / Kd0): the optical depth, scaled again by
// how murky the water is against the default (Kd0 = 1.7 / 22.3 m), since murkier water scatters more per
// metre of attenuation. Squared, so the top of the column keeps its beams. With SHAFT_FADE 0.3: at clarity
// 40 x is 0.28 at 12 m, 0.95 at 40 m and 1.9 at 80 m (0.98, 0.76 and 0.34 of the focus); at the default
// 0.91 at 12 m and 2.3 at 30 m (0.78, 0.21); at clarity 10 (murky) 1.1 at 3 m, 2.3 at 6 m and 3.8 at 10 m
// (0.68, 0.21, 0.01). It only touches the signed focus, never the weights or the body, so the column's
// mean colour is unchanged. ?shaftfade=0 is no fade; larger is a faster fade. (#23 dropped the footprint
// widening that went with it: a beam now narrows with depth, as a crest's focus does.)
#define SHAFT_FADE ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftfade") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : "0.3"; })()}
// Henyey-Greenstein asymmetry (0 = isotropic; seawater ~0.8-0.9 for the particles that make beams).
#define SHAFT_G ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftg") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v > -0.95 && v < 0.95 ? v.toFixed(4) : "0.8"; })()}
// Real depth (m) by which the focus reaches the floor caustic's (12 m focal); shallower beds reach it at the bed.
#define SHAFT_FOCUS_D ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftfocus") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v > 0.5 ? v.toFixed(4) : "30.0"; })()}
// Length of a tap's average along the ray, as a share of its spacing (1: the stretches just meet).
#define SHAFT_FPK ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftfpk") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : "1.0"; })()}
// Share of an isotropic lobe beside the forward one (the small particles' near-even scatter): keeps the
// view away from the sun from going dark.
#define SHAFT_ISO ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftiso") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 && v <= 1 ? v.toFixed(4) : "0.1"; })()}
// Soft knee on the bright side of the beams (relative lift of the lit water): a beam seen into the sun
// along the crests rolls off instead of glaring, so the gain can lift the faint views.
// v32-realism fix 1: SHAFT_K 6.5 -> 10 and the knee 0.6 -> 1.6 with the curtain fold: the old fold's sheets
// are fewer and fainter than #29's net, and at 0.6 the knee held every curtain at one flat level (the wall
// read at 1.07-1.12 row-normalised p95/p5 against 1.41 in Michael's old shot).
#define SHAFT_KNEE ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftknee") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v > 0 ? v.toFixed(4) : SHAFT_LOOK29 ? "0.6" : "1.6"; })()}
// v32-bundle3 rays follow-up, for the walls only (the views down through the top surface, which carry the
// floor caustic in 0.5-4 m, keep fix 1's K / peak / knee): fix 1's curtains read dim at Michael's shallow
// wall camera, so a wall's march gets SHAFT_K x SHAFT_WALL_K (10 -> 14), SHAFT_PEAK -> SHAFT_WALL_PEAK (3 -> 5)
// and SHAFT_KNEE -> SHAFT_WALL_KNEE (1.6 -> 2.5), and the bright side of each sample's focus grows toward the
// bed, x (1 + SHAFT_FLOOR smoothstep(0.35, 1, d / dBed)): the beams gather where they meet the floor, as in
// his old shot. The gaps are not touched (S stays clamped add-only). ?shaftfloor= tries others (0 is off);
// ?shaftlook=fix1 (and =net) is the wall as fix 1 shipped it.
#define SHAFT_WALL_NEW ${SHAFT_LOOK29 || SHAFT_LOOK_FIX1 ? 0 : 1}
#define SHAFT_WALL_K 1.4
#define SHAFT_WALL_PEAK 5.0
#define SHAFT_WALL_KNEE 2.5
// v32-bundle3 rays round 3 (?shaftlook=fix2 is the look before it), against Michael's old-rays.png at his
// shallow wall camera: WALL_TINT takes the wall's water to a saturated teal-cyan (the grey came from red
// left in the body), FLOOR_TINT / FLOOR_GAP do the same for the floor seen through a wall and darken its
// caustic's gaps (cm^FLOOR_GAP on the floor drawn behind a wall only, never the floor from above), and
// WALL_STREAK adds long slanted streaks just behind the face (see shaftScatter). TOP_BOOST / VOL_BOOST lift
// the beams seen down through the surface over deep water (6-10 m and deeper only, so the 0.5-4 m caustic
// views keep theirs). ?walltint=r,g,b, ?floortint=r,g,b, ?floorgap=, ?wallstreak=, ?topboost=, ?volboost=.
#define SHAFT_FIX3 ${SHAFT_LOOK_FIX3 ? 1 : 0}
#define WALL_TINT ${R3V("walltint", [0.5, 0.9, 1.06])}
#define FLOOR_TINT ${R3V("floortint", [0.3, 0.85, 1.05])}
#define FLOOR_GAP ${R3Q("floorgap", 1.15, 0.2, 4)}
#define WALL_STREAK ${R3Q("wallstreak", 1.2, 0, 10)}
#define STREAK_F ${R3Q("streakf", 3.5, 0.5, 20)}
#define WALL_STREAK_D ${R3Q("wallstreakd", 7.0, 1, 30)}
#define TOP_BOOST ${R3Q("topboost", 1.0, 0, 10)} // #78: 2.0 -> 1 (no lift: from the air the beams are faint, as real ones)
#define VOL_BOOST ${R3Q("volboost", 2.5, 0, 20)}
#define WALL_VEIL ${R3Q("wallveil", 0.95, 0, 1)}
#define WALL_VEIL_F ${R3Q("wallveilf", 0.75, 0.05, 1)}
#define SHAFT_FLOOR ${(() => { const q = typeof location !== "undefined" ? new URLSearchParams(location.search).get("shaftfloor") : null; const v = q === null ? NaN : Number(q); return Number.isFinite(v) && v >= 0 ? v.toFixed(4) : "1.0"; })()}
// Two-lobe phase, relative to a side view (90 deg): (1 - iso) HG(c, g) + iso, over its value at c = 0.
float shaftPhase(float c) {
  float g = SHAFT_G, g2 = g * g;
  float hg = (1.0 - g2) / pow(max(1.0 + g2 - 2.0 * g * c, 1e-3), 1.5);
  float hg0 = (1.0 - g2) / pow(1.0 + g2, 1.5);
  return min(((1.0 - SHAFT_ISO) * hg + SHAFT_ISO) / ((1.0 - SHAFT_ISO) * hg0 + SHAFT_ISO), 4.0);
}
vec2 gWallN = vec2(0.0); // v32-bundle3 round 3: the wall face's outward normal (xz), set by seafloorShade before its march
float gWallSurfY = 0.0;  // and the live surface height over that face point (vSurfY)
vec4 shaftScatter(vec3 p0, vec3 dr, float len, vec3 Kd, float fpA, float bedF, float cutK, float offB, float dBed, float cLos) {
  if (uCausDay < 0.01 || (uBisect > 0.5 && uBisect < 1.5)) return vec4(0.0);
  vec3 Rf = refract(-normalize(causSunDir()), vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  if (Rf.y > -0.02) Rf = vec3(0.0, -1.0, 0.0);
  vec2 lean = Rf.xz / Rf.y;                 // xz of the surface exit = xz + depth * lean
  vec2 rate = dr.xz - dr.y * lean;          // how fast that exit point moves per metre of view ray
  float rateL = length(rate);
  float kv = cLos * max(Kd.g, 0.005);
  float xK = Kd.g * Kd.g / 0.076225;        // x per metre of depth (SHAFT_FADE)
  float L = max(len, 0.05);
  float eT = 1.0 - exp(-kv * min(L, 2e3));
  vec3 fMean = shaftFieldMean();
  float eyeD = length(eye - p0);
  float dFoc = max(min(dBed, SHAFT_FOCUS_D), 1.0);
  vec3 acc = vec3(0.0);
  vec3 wsum = vec3(0.0);
  // From above (cutK 1, offB 0): the surface slope once a pixel, at the march's mean exit (light.js shaftSlope).
  bool wallNew = SHAFT_WALL_NEW > 0 && !(cutK > 0.999 && offB == 0.0);   // bundle3: the wall look
  vec2 sTop = cutK > 0.999 && offB == 0.0 ? shaftSlope(p0.xz + dr.xz * min(L, 1.0 / kv) + 0.5 * min(L, 1.0 / kv) * (-dr.y) * lean, causSunDir()) : vec2(0.0);
  for (int i = 0; i < SHAFT_N; i++) {
    float u = (float(i) + 0.5) / float(SHAFT_N);
    float q = 1.0 - u * eT;
    float t = -log(q) / kv;
    float dt = eT / (kv * q * float(SHAFT_N));
    vec3 p = p0 + dr * t;
    float dd = max(-p.y, 0.0);              // drawn depth
    float d = dd / cutK;                    // real depth
    float x = xK * d;
    // This depth's focal factor, 2 m at the surface to 12 m by dFoc, as weights on the 3 / 6 / 12 m fields.
    float F = 2.0 + 10.0 * clamp(d / dFoc, 0.0, 1.0);
    vec3 wF = F < 6.0 ? vec3(clamp((6.0 - F) / 3.0, 0.0, 1.0), clamp((F - 3.0) / 3.0, 0.0, 1.0), 0.0)
                      : vec3(0.0, (12.0 - F) / 6.0, (F - 6.0) / 6.0);
    float f = dot(shaftField(cutK > 0.999 && offB == 0.0 ? shaftExitS(p.xz, dd, causSunDir(), dBed, sTop) : shaftExit(p.xz, dd + offB, causSunDir(), dBed), SHAFT_FPK * rate * dt, fpA * (eyeD + t)) - fMean, wF)
            * smoothstep(0.0, 2.0, d) * exp(-SHAFT_FADE * x * x);
#if SHAFT_WALL_NEW
    if (wallNew && f > 0.0) f *= 1.0 + SHAFT_FLOOR * smoothstep(0.35, 1.0, d / max(dBed, 1.0));
#endif
    vec3 w = exp(-Kd * d - (cLos * Kd - kv) * t);
    acc += w * f;
    wsum += w;
  }
  // The bed's caustic, when the bed is close enough to be seen (the shallows); about a sample and a half
  // there, gone once the bed is deep in the haze.
  {
    vec3 pB = p0 + dr * L;
    float dB = max(-pB.y, 0.0) / cutK;
    vec3 w = 1.5 * exp(-Kd * (dB + L));
    float g = 2.5 * clamp(bedF, -0.6, 3.0) / (1.0 + 2.5 * abs(clamp(bedF, -0.6, 3.0)));
    float xB = xK * dB;
    acc += w * (g > 0.0 ? g : 0.5 * g) * exp(-SHAFT_FADE * xB * xB);
    wsum += w;
  }
  // Each colour's own weighted mean, so a far sample (where blue's view-path weight runs up to ~20x
  // green's) cannot swing blue past the others; red keeps the share its lower weight gives it, so the
  // deeper samples still go cyan.
  vec3 S = acc / max(wsum, vec3(1e-4)) * min(wsum / max(wsum.g, 1e-4), vec3(1.0));
  // Shafts only add light (in-scatter >= 0): the gaps between beams get no lift, never a subtraction. #23 kept
  // 0.3 of the negative side; with #29's full caustic shape (gaps to -0.36 of the field, twice the old fold's)
  // times the toward-sun phase (up to 4x) and SHAFT_K, that went past the wall's own sunlit body at a low sun
  // seen toward it, and since each colour has its own weight, red and green went below zero first: near-black
  // purple bands with green fringes on the wall (07:45, (15,3,19) on (18,67,78) teal).
  S = max(S, vec3(0.0));
#if SHAFT_FIX3
  // v32-bundle3 rays round 3: long slanted streaks from the surface down, just behind the face. The level
  // march above crosses many sheets and averages them into broad blobs, and the baked shaft field and the
  // live caustic at 6-12 m are both metres across (a few broad bands on a 10 m wide wall); in Michael's
  // old shot the upper column shows many thin streaks running down toward the sun. Each streak is a line
  // on the face along the sun's lean (its part along the face, with a fifth of the part across it so a
  // streak slowly changes on the way down): at 11:17 the true 17 deg in-water tilt reads ~21 deg on the
  // cut (38% height). Across the face, fine bands (two value-noise octaves, ~0.45 and ~0.2 m) are swayed
  // by the live FFT slope at the exit point, so they move with the waves, and bunched by the live caustic
  // 7 m under that exit (WALL_STREAK_D: the focus the line carries), so they gather where the surface
  // focuses. Bright side only, faded with depth as the beams are, eased off over the bed's last half (the
  // floor caustic is the bright thing there), and the fine octave goes once it is under ~3 pixels away.
  // ?wallstreak=0 is off.
  if (wallNew && WALL_STREAK > 0.0 && dot(gWallN, gWallN) > 0.5) {
    vec2 leanP = lean - gWallN * dot(lean, gWallN);
    vec2 leanS = leanP + 0.2 * (lean - leanP);
    float dF = max(gWallSurfY - p0.y, 0.0) / cutK;   // below the live surface: a crest's face streaks from its top
    float xF = xK * dF;
    float fpS = max(fpA * 0.5 * eyeD, 0.002);
    // Feathered in over the first ~1.5 m under the surface and fading the whole way down (half gone by
    // mid-column), faded with depth as the beams are.
    float env = smoothstep(0.0, 1.5, dF) * exp(-SHAFT_FADE * xF * xF) * (1.0 - 0.85 * smoothstep(0.0, 1.0, dF / max(dBed, 1.0)));
    // Gone once the streaks are under ~5 pixels apart (the far walls keep the march's curtains), and weaker
    // under a low sun, whose long slant on the cut would otherwise comb the whole face.
    env *= smoothstep(2.5, 5.0, dBed) * (1.0 - smoothstep(0.03, 0.08, fpS)) * mix(0.3, 1.0, smoothstep(0.4, 0.85, normalize(causSunDir()).y));
    if (env > 1e-3) {   // the far walls (and the shallow ones) skip the caustic tap and the noise
      vec2 eS = p0.xz + dr.xz * min(0.6, L) + dF * leanS;
      vec2 tF = vec2(-gWallN.y, gWallN.x);
      float gS = dot(causLive(vec3(eS - WALL_STREAK_D * lean, -WALL_STREAK_D), causSunDir(), fpS), vec3(0.2126, 0.7152, 0.0722)) - 1.0;
      float u = dot(eS, tF) + 3.0 * dot(causFftSlope(eS, 2.0), tF);
      float fine = 1.0 - smoothstep(0.012, 0.03, fpS);
      // Round-3 review: soft, feathered streaks of uneven width and brightness that blend into each other,
      // not evenly spaced hard-edged blinds. The across-face coordinate is warped by a slow noise (uneven
      // spacing and width), three octaves (~0.5, ~0.25, ~0.1 m) are summed, and the profile is a wide
      // smoothstep over most of the noise range, so a streak's edge is a long falloff. A slow brightness
      // noise along the face makes some streaks strong and most faint.
      float uw = u + 0.9 * sfNoise(vec2(u * 0.7 + 13.0, 0.06 * dF + 1.0));
      float n = 0.5 * sfNoise(vec2(uw * 0.6 * STREAK_F, 0.08 * dF + 3.0)) + 0.3 * sfNoise(vec2(uw * 1.3 * STREAK_F + 5.0, 0.15 * dF))
              + 0.2 * mix(0.5, sfNoise(vec2(uw * 3.1 * STREAK_F + 9.0, 0.3 * dF)), fine);
      float line = smoothstep(0.3, 0.95, n);
      line *= line * (0.2 + 0.8 * sfNoise(vec2(u * 0.45 + 21.0, 0.04 * dF)));
      S += WALL_STREAK * line * (0.8 + 0.6 * clamp(gS, 0.0, 1.5)) * env * vec3(0.7, 1.0, 1.0);
    }
  }
#endif
  S += (wallNew ? SHAFT_WALL_PEAK : SHAFT_PEAK) * S * S;   // v32-realism fix 1: peaks only
  // v32-bundle3 rays follow-up: at the wall's higher gain the colours' own weighted means drift apart where
  // few beams overlap (an olive smudge where blue lags, a blue patch where it leads). Red may still drop out
  // (the deeper samples' pale cyan), but blue stays within 0.85-1.1 of green and red at or under it.
  if (wallNew) S = vec3(min(S.r, S.g), S.g, clamp(S.b, 0.85 * S.g, 1.1 * S.g));
  float clarK = exp(-6.0 * Kd.g);     // ~0.63 at the default water, ~0.77 at clarity 40, ~0.13 by Zsd 5 m
  // Phase: the light comes down along Rf and leaves toward the eye along -dr.
  float k = SHAFT_K * (wallNew ? SHAFT_WALL_K : 1.0) * clarK * (1.0 - exp(-L / 2.5)) * clamp(uCausDay, 0.0, 1.0) * shaftPhase(dot(Rf, -dr));
  vec3 Sk = S * k;
  Sk /= 1.0 + max(Sk, 0.0) / (wallNew ? SHAFT_WALL_KNEE : SHAFT_KNEE);
  return vec4(Sk, S.g);
}
// Sun on the floor under the sea. The caustic sparkle needs the sun, so it
// fades out inside a shadow instead of rippling over it; then the shadow
// leaves the shallow sand only its sky light.
// cm0 = floorMul(bed point), computed once per pixel by the caller (one inlined caustic, not three).
vec3 floorLight(vec3 cm0, float H, float shF) {
  vec3 cm = mix(vec3(1.0), cm0, shF);
  return cm * mix(mix(0.06, 0.55, smoothstep(0.3, 8.0, H)), 1.0, shF);
}
vec3 underLight(vec3 rgb, vec3 w) {
  // Walls get their light in seafloorShade (shafts through the volume, not an x/z map painted down
  // the cut, which drew bright flickering columns). This is the floor drawn on screen: the floor seen
  // through the wall from the side. From above the opaque surface draws the floor itself (PHYS_SEA).
  if (vKind < 1.5) return rgb;
  float sh = shadowVis(w);
  // The same live caustic as the floor seen through the top, at the real bed this visual floor stands
  // for (the cut draws it at 38% of the column), so it fades with depth and clarity as it does there.
  float bedR = -depth + bedRelief(w.xz, depth);
#ifdef ISLAND_ON
  if (uHasIsland > 0.5) bedR = max(bedR, islandBed(w.xz));
#endif
  vec3 cmU = floorMul(vec3(w.x, min(bedR, -0.02), w.z));
  float belowU = smoothstep(0.4, -1.4, w.y);
#if SHAFT_FIX3
  // v32-bundle3 rays round 3: under water the floor seen through a wall gets darker caustic gaps (its luma
  // to the power FLOOR_GAP, so a gap goes deeper and a band a little brighter, the mean about the same)
  // and the water's teal-cyan (FLOOR_TINT): it read as grey sand behind a grey-teal veil. The floor from
  // above is drawn by the water surface, not here, so the caustic views do not see this.
  // Only past ~2.5-5 m of water: a shallower bed seen through a wall is the shallow caustic look, as before.
  belowU *= smoothstep(2.5, 5.0, -bedR);
  cmU *= mix(1.0, pow(max(dot(cmU, vec3(0.2126, 0.7152, 0.0722)), 1e-3), FLOOR_GAP - 1.0), belowU);
#endif
  rgb *= mix(vec3(1.0), cmU, sh);
  // The first metre stays sand. Darkening ramps with depth, and the sun shadow
  // is a soft shape on top of that, not a black ring at the waterline.
  float below = smoothstep(0.4, -1.4, w.y);
  float col0 = max(0.05, -w.y);
  float dunk = mix(0.96, 0.55, smoothstep(1.5, 12.0, col0));
  rgb *= mix(1.0, mix(dunk * mix(0.48, 1.0, sh), 1.0, sh), below);
#if SHAFT_FIX3
  rgb *= mix(vec3(1.0), FLOOR_TINT, belowU);
#endif
  return rgb;
}
vec4 seafloorShade() {
  if (vKind > 1.5 && sfRaw > 0.5) { // v30.5 scene pass: bare albedo, height 0
    // v30.6 sand texture: wave-formed ripples (~0.8 m crests, wavy, bifurcating via a warped phase)
    // lit on their sun side, plus fine grain; both fade with pixel footprint (no shimmer).
#ifdef ISLAND_ON
    vec3 al = sfSandDetail(vWorld.xz);
#else
    vec3 al = sfSandTex(vWorld.xz, -depth + bedRelief(vWorld.xz, depth));
#endif
    if (SAND_DBG) {
      vec2 sp = vWorld.xz;
      float fpS = max(length(dFdx(vWorld)), length(dFdy(vWorld)));
      float ph = dot(sp, vec2(0.81, 0.59)) * 3.9 + 5.0 * valueNoise(sp * 0.22) + 1.6 * valueNoise(sp * 1.1 + 9.0);
      float rip = (sin(ph) + 0.35 * sin(2.0 * ph + 1.0)) * (1.0 - smoothstep(0.2, 0.6, fpS)) * mix(0.5, 1.0, valueNoise(sp * 0.12 + 4.0));
      al = vec3(0.5 + 0.5 * rip, fpS, 0.0);
    }
    // v32-realism fix 3: the sand colours here are display-like values, and the sea's exposure, shoulder
    // and 1/2.2 gamma flatten them, so the bed under 0.5-1 m of clear water came out a neutral grey
    // instead of the beige the beach overlay shows. Under the first ~0.7-1.2 m of water the bed albedo is
    // taken as that display colour, linearised (pow SAND_SAT, 4: a little past the 2.2 of the gamma, so the beige survives the shoulder) at the same luma; deeper it is left as it
    // was, so the teal ring (sand seen through 2 m and more) keeps its hue. ?sandsat=1 is the old albedo.
#ifdef ISLAND_ON
    float hSat = max(-sfRealBed(vWorld.xz), 0.0);
#else
    float hSat = max(depth - bedRelief(vWorld.xz, depth), 0.0);
#endif
    // v32-realism3 (#36 review): the beige held to ~1.4 m (it ended at 0.7-1.2 m, and 1 m sand read grey-green under
    // the new shallow absorption); ?shorecol=old keeps the old range.
    float eSat = mix(1.0, SAND_SAT, 1.0 - ${typeof location !== "undefined" && new URLSearchParams(location.search).get("shorecol") === "old" ? "smoothstep(0.7, 1.2, hSat)" : "smoothstep(1.0, 1.8, hSat)"});
${typeof location !== "undefined" && !/^(old|r3)$/.test(new URLSearchParams(location.search).get("shorecol") || "") ? `#ifdef ISLAND_ON
    // v32-realism3 shore round 2: with the island on, the beige is held only under the first ~0.9 m. Sand bars at 1-1.8 m
    // kept it and, with the shallows' red taken by the water, showed as khaki rings around the island seen from above.
    if (uHasIsland > 0.5) eSat = mix(1.0, SAND_SAT, 1.0 - smoothstep(${Number(new URLSearchParams(location.search).get("s2hold0") ?? 0.3).toFixed(3)}, ${Number(new URLSearchParams(location.search).get("s2hold1") ?? 0.9).toFixed(3)}, hSat));
#endif
` : ""}    al = eSat > 1.001 ? pow(max(al, 0.0), vec3(eSat)) * (dot(al, vec3(0.2126, 0.7152, 0.0722)) / max(dot(pow(max(al, 0.0), vec3(eSat)), vec3(0.2126, 0.7152, 0.0722)), 1e-4)) : al;
    return vec4(sfEncode(clamp(al, 0.0, 1.0)), 0.0);
  }
  if (vKind > 1.5) {
    // The floor seen from the side (through the cut). At the full real depth the lookup is all fog, so
    // the sand pattern vanished. Its water is taken at the geometric mean of the drawn and the real
    // column (0.62 x real past ~5 m; the real depth in the shallows), so the sand reads as sand.
#ifdef ISLAND_ON
    float bedR = sfRealBed(vWorld.xz);
    vec3 alF = sfSandDetail(vWorld.xz);
#else
    float bedR = -depth + bedRelief(vWorld.xz, depth);
    vec3 alF = sfSandTex(vWorld.xz, bedR);
#endif
    return vec4(sfCap(sfEncode(SF_UPWELL * sfFloor(sfFloorZ(max(-bedR, 0.0)), alF))), 1.0);
  }
  // Wall. The cut-away side is the same water as the top: the surface's own Beer-Lambert absorption
  // aW, backscatter bb (with the clarity slider), Rinf = 0.33 bb / (1.15 aW + bb), the 0.54 body scale,
  // the sun colour, then the same exposure, shoulder and gamma as PHYS_SEA. Seen sideways at depth z the
  // column is the top's body colour lit by the light left at z, exp(-Kd z): turquoise under the surface,
  // deep blue lower down, never the pale cyan glass box the old hardcoded mix drew.
  float z = max(vSurfY - vWorld.y, 0.0);
  // The drawn cut is 38% of the real column, so a point z below the surface on the cut stands for z / 0.38
  // of real water. The floor behind it is shaded at the real depth; the wall darkens to match.
  float cutK = mix(0.38, 1.0, uCutT); // drawn height / real depth on this face
  // #47 (island off): a taller drawn share puts z on the 38% scale too, as the island's real-height wall does
  // below, so the body falloff sees the same real depth; z is drawn again for the meniscus test.
  if (uCutT > 0.0) z *= 0.38 / cutK;
#ifdef ISLAND_ON
  // With the island on, the cut is only drawn at 38% where the whole wall stands on the shelf
  // (uIsF.x 1). Where the bed runs off the edge on its slope the wall is drawn at its real height
  // (uIsF.x 0): a point z down it is z of real water, not z / 0.38, and it was shaded as if it were
  // 2.6 times deeper than it is. z is put on the 38% scale here, so the body falloff sees the same real
  // depth either way (the shafts take cutK itself); the meniscus test further down gets the drawn z back.
  if (uHasIsland > 0.5) { cutK = mix(1.0, 0.38, clamp(uIsF.x, 0.0, 1.0)); z *= 0.38 / cutK; }
#endif
  vec3 v = normalize(eye - vWorld);
  // QM corner fix: the wall's face and corner line come from the undisplaced perimeter position
  // (vSea.xy, linear along each wall, exactly |x| = |z| on the shared corner edge), not from the
  // chop-shifted vWorld, whose diagonal wandered onto a face under a steep crest (the bright line).
  vec2 pW = vSea.xy;
  vec3 nW = abs(pW.x) > abs(pW.y) ? vec3(sign(pW.x), 0.0, 0.0) : vec3(0.0, 0.0, sign(pW.y));
  float cosV = dot(v, nW);
  float F = 0.02 + 0.98 * pow(1.0 - clamp(abs(cosV), 0.0, 1.0), 5.0);
  vec3 aW3 = (vec3(0.35, 0.06, 0.02) + WATER_TURB * vec3(0.03, 0.05, 0.12)) * WATER_SA;
  vec3 bb3 = (vec3(0.0005, 0.0011, 0.0024) + (0.0035 + 0.012 * WATER_TURB) * vec3(0.75, 1.75, 0.9)) * WATER_SB;
  vec3 Kd3 = 1.15 * aW3 + bb3;
  vec3 body3 = 0.54 * WATER_E * 0.33 * bb3 / (1.15 * aW3 + bb3) * mix(vec3(1.0), uSunC, 0.2);
  // Horizontal radiance just under the surface is a few times the upwelling the top shows (WALL_SIDE).
  // Deep down only the scattered blue of the open column is left: the top's plunge tint, dimmer.
  const float WALL_SIDE = 2.2;
  // v32-sidewater3: the top of the cut is the surface's own green-teal, not navy. The old tint
  // (0.97, 1.04, 0.95) left it at about sRGB (15, 52, 66) at the default clarity, much darker and bluer
  // than the surface beside it; this lifts it to about (29, 84, 89). The deep end (deepC) is unchanged,
  // and the falloff runs at 1.6x the drawn depth (not the full 2.63x of zR), so the top third of the cut
  // still reads as the surface water and it only darkens with depth below that.
  vec3 topC = body3 * WALL_SIDE * vec3(3.2, 3.0, 1.9);
  vec3 deepC = body3 * vec3(0.40, 0.70, 0.82) * 0.40;
#if SHAFT_FIX3
  // v32-bundle3 rays round 3: the wall's water a saturated teal-cyan (WALL_TINT, less red, a little more blue),
  // as in Michael's old shot; the beams on it are scaled by the same body, so they go cyan with it.
  // Eased in over 2.5-5 m of sea depth, so the shallow (0.5-4 m) views and their walls keep their look.
  float r3K = smoothstep(2.5, 5.0, depth);
  topC *= mix(vec3(1.0), WALL_TINT, r3K);
  deepC *= mix(vec3(1.0), WALL_TINT, r3K);
  gWallN = nW.xz;
  gWallSurfY = vSurfY;
#endif
  vec3 linW = deepC + (topC - deepC) * exp(-Kd3 * (1.6 * z));
  // #11 deep floor: the cut stands for a bottomless column, so it goes on darkening to a deep navy toward its
  // drawn foot instead of ending on a lit sand strip (the strip and the floor behind it are off, below).
  linW *= mix(1.0, mix(1.0, 0.32, smoothstep(3.0, 30.0, z)), uAbyss);
  // The cut is a slice of the same water, so its shafts are the same term as the sea's (shaftScatter),
  // integrated through the volume behind the face along the refracted view ray, as far as the drawn bed
  // (issue #23: every face that shows water, the march in the drawn volume and each sample's light at its
  // real depth; see shaftScatter). It scales the sunlit part of the face's body (topC - deepC at this
  // depth), in linear light before the exposure and the shoulder: beams seen in the water behind the
  // face, not streaks painted on it.
  vec4 shaftW = vec4(0.0);
  bool dbgIn = false; // SHAFT_DBG: was the shaft term evaluated
  if (cosV > 0.0) {
    vec3 dIn = refract(-v, nW, 1.0 / 1.333);
    // The real bed under this point, and the floor line under this face as the sand strip below finds it
    // (the drawn bank with the island on).
#ifdef ISLAND_ON
    float bedW = sfRealBed(vWorld.xz);
#else
    float bedW = -depth + bedRelief(vWorld.xz, depth);
#endif
    float yFloorV = mix(0.0, -depth + bedRelief(vWorld.xz, depth), mix(0.38, 1.0, uCutT));
#ifdef ISLAND_ON
    if (uHasIsland > 0.5) yFloorV = islandFloorV(vWorld.xz);
#endif
    // Into the drawn volume behind the face as far as the drawn floor (the march stops earlier in the haze).
    float lenW = dIn.y < -1e-3 ? max(vWorld.y - yFloorV, 0.0) / -dIn.y : 1e3;
    // Real minus drawn bed depth: where the exit points line up with the floor caustic's.
    float offB = yFloorV - bedW;
#if RAYS_NEW
    // v32-realism3 (#37): the rays are the sun's single scatter in the water behind the face, marched in
    // the volume (godRays.js) and added here as light: nothing is drawn in the face's own coordinates.
    shaftW.a = raysTap(lenW, 1.0);
    shaftW.rgb = RAYS_WALL_K * RAYS_TINT * shaftW.a * 0.54 * WATER_E * mix(vec3(1.0), uSunC, 0.7) * (1.0 - F)
               * smoothstep(SF_SLICE, SF_SLICE + 0.8, vWorld.y - yFloorV);
#else
    shaftW = shaftScatter(vWorld, dIn, lenW, Kd3, uCausPix * 2.0, 0.0, cutK, offB, max(-bedW, 0.0), SHAFT_C);
    // Down the face it fades with the light left at that depth, on the same 1.6x drawn-depth falloff
    // as the wall body (so it goes cyan, then out, with the water); off on the sand strip, as before.
    shaftW.rgb *= (topC - deepC) * exp(-Kd3 * (1.6 * z)) * smoothstep(SF_SLICE, SF_SLICE + 0.8, vWorld.y - yFloorV) * mix(vec3(1.0), uSunC, 0.5);
#endif
    linW += shaftW.rgb;
    dbgIn = true;
  }
  z = max(vSurfY - vWorld.y, 0.0);
  if (z < 0.10) linW = mix(linW, SF_MENISCUS, 0.2);           // thin lit meniscus at the cut's top edge
  // A cut face is not a mirror. Only a faint, ocean-tinted sky sheen at grazing views.
  linW = mix(linW, SF_SKY * vec3(0.45, 0.85, 0.85), min(F, 0.04));
  linW = STORM_SLATE_L(linW); // #43 storm: slate green-grey wall water
  vec3 linE = linW * PHYS_EXPO;
  linE = linE / (1.0 + 0.35 * linE);
  vec3 outc = pow(max(linE, 0.0), vec3(1.0 / 2.2));
  // The drawn cut is 38% of the real water column (the vertex shader), so the
  // side is not a 40 m slab. The opaque sand on that cut is only a thin strip,
  // SF_SLICE (0.4 m) at its bottom, as before the cut: the bottom 22% of the
  // face was ~3.3 m of tan on a 40 m sea and read as a sand plinth under the
  // water. The strip sits at the visual cut, not at the full depth.
  // Floor line under this face: the open relief drawn at 38% of the real column, and the drawn bank.
  float yVis = mix(0.0, -depth + bedRelief(vWorld.xz, depth), mix(0.38, 1.0, uCutT)); // #47: the true floor island off past 100 m
#ifdef ISLAND_ON
  // The wall-bottom vertex height (fftView): the drawn bank, the open floor away from it.
  if (uHasIsland > 0.5) yVis = islandFloorV(vWorld.xz);
#endif
  float zCol = clamp(vSurfY - vWorld.y, 0.0, 16.0);
  // Opacity. The outer face is blended over the floor and the reef drawn behind it. What gets through is
  // what the water along the refracted view ray to that floor lets through (luma of exp(-Kd s)), times
  // (1 - Fresnel). Mid-column the path is tens of metres and the face holds as a solid body of water;
  // just above the sand strip the floor is close behind and its ripples still show.
  float wallA = 1.0;
  if (cosV > 0.0) {
    vec3 d = refract(-v, nW, 1.0 / 1.333);
    float sP = d.y < -1e-3 ? (yVis - vWorld.y) / d.y : 1e3;
    float Tp = clamp(dot(exp(-Kd3 * max(sP, 0.0)), vec3(0.2126, 0.7152, 0.0722)), 0.0, 1.0);
    // Eased, and never below 0.55: just above the strip the floor behind used to come through at up to
    // 65%, and its regular ripple rows read as horizontal blinds across the bottom of the face. The sand
    // still shows through, softened by the water in front of it.
    wallA = clamp(1.0 - (1.0 - F) * smoothstep(0.0, 1.0, Tp) * 0.8, 0.55, 0.97);
  }
  // Strip top, softened over a few centimetres (and at least a pixel) so it
  // is not a hard line and does not shimmer when the strip gets thin on screen.
  // The edge wanders a few centimetres along the face (noise on the undisplaced perimeter), and its width
  // follows the screen size of the height above the strip top, not of the chop-displaced vertex height,
  // whose fwidth stepped from one mesh row to the next and drew a striped edge.
  float alongW = abs(pW.x) > abs(pW.y) ? pW.y : pW.x;
  float stripTop = yVis + min(SF_SLICE, max(vSurfY - yVis - 0.05, 0.0)) + 0.06 * (sfNoise(vec2(alongW * 1.7, 5.0)) - 0.5);
  float above = vWorld.y - stripTop;
  float soft = clamp(2.0 * fwidth(above), 0.06, 0.4);
  float sandW = 1.0 - smoothstep(-0.5 * soft, soft, above);
  if (sandW > 0.001) {
    // Sand in the wall plane. The horizontal coordinate is the undisplaced
    // perimeter, so the pattern stays put while the waves shift the vertices.
    // No orbital ripple: that wave stands up as columns on this cut.
    vec2 face = abs(pW.x) > abs(pW.y) ? vec2(pW.y, vWorld.y) : vec2(pW.x, vWorld.y);
    float n1 = sfNoise(face * 0.22);
    float n2 = sfNoise(face * vec2(0.9, 1.6) + 3.0);
    float n3 = sfNoise(face * 4.5 + 11.0);
    float g = n1 * 0.5 + n2 * 0.32 + n3 * 0.18;
    vec3 sand = vec3(0.76, 0.70, 0.60) * (0.72 + 0.55 * (g - 0.5));
    sand = mix(sand, sand * vec3(0.92, 0.90, 0.86), 0.35 * sfNoise(vec2(face.y * 0.55, 2.0)));
    // Darker toward the bottom of the strip (buried, out of the light), and
    // the water in front of the cut takes a little of the colour, so the
    // strip is damp sand under the column, not a bright dry edge.
    float bury = clamp((stripTop - vWorld.y) / SF_SLICE, 0.0, 1.0);
    vec3 linS = sand * mix(0.86, 0.6, bury);
    linS = mix(linS, linS * vec3(0.78, 0.9, 1.0), smoothstep(2.0, 14.0, zCol) * 0.6);
    if (CLAR_STRIP) {
      // Issue #38 (Michael: changing the clarity sometimes left the bottom of the slice unchanged): the strip's
      // sand was hard-coded and never saw the clarity, so on every wall the bed band stayed the same colour
      // while the water above it changed. The strip is the bed cut open, lit by the sun's light left at its real
      // depth, exp(-Kd z). The look above was tuned at the default water, so the strip takes the ratio of that
      // light to the default water's (KD0: t = 0, sa = sb = 1): 1 at the default clarity, darker and greener in
      // murky water, a little brighter in clear. As the direct light dies, the light the strip still gets is the
      // glow of the lit water around it: the lost share is lit by the wall body's own colour (x CLAR_STRIP_GLOW x 4),
      // so the sand goes dim and water-tinted but stays sand.
      vec3 KD0 = 1.15 * vec3(0.35, 0.06, 0.02) + vec3(0.0005, 0.0011, 0.0024) + 0.0035 * vec3(0.75, 1.75, 0.9);
      float zR = min(zCol / max(cutK, 0.2), 60.0);
      vec3 rT = min(exp(-(Kd3 - KD0) * zR), vec3(CLAR_STRIP_MAX));
      vec3 glow = pow(max(outc, 0.0), vec3(2.2)) * CLAR_STRIP_GLOW;
      linS *= rT + max(1.0 - rT, 0.0) * min(4.0 * glow, vec3(1.0));
    }
    vec3 sandC = sfCap(pow(max(linS, 0.0), vec3(1.0 / 2.2)));
    sandW *= 1.0 - uAbyss; // #11: no bed at the foot of an abyss cut
    outc = mix(outc, sandC, sandW);
    wallA = mix(wallA, 1.0, sandW);
  }
  wallA = mix(wallA, 1.0, uAbyss); // #11: and no floor showing through it
  float ce = max(abs(pW.x), abs(pW.y)) - min(abs(pW.x), abs(pW.y));
  float edgeW = max(length(vec2(dFdx(ce), dFdy(ce))), 1e-4);
  float corner = 1.0 - smoothstep(0.15 * edgeW, 0.7 * edgeW, ce);
  // A barely-visible edge cue on the corner line, still ocean-coloured (not the old pale wash).
  outc = mix(outc, min(outc * 1.3 + vec3(0.0, 0.025, 0.035), vec3(1.0)), clamp(corner * 0.5, 0.0, 0.5));
  if (corner > 0.65) wallA = 1.0;
  // Dark smooth gradients quantise into 8-bit rows on a tall face. One LSB of triangular screen dither
  // (interleaved gradient noise, two taps) breaks the rows without visible grain.
  float dA = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float dB = fract(52.9829189 * fract(dot(gl_FragCoord.xy + vec2(17.0, 31.0), vec2(0.06711056, 0.00583715))));
  outc += (dA + dB - 1.0) / 255.0;
  if (RAYS_DBG) return vec4(mix(vec3(sqrt(clamp(2.0 * shaftW.a, 0.0, 1.0))), vec3(0.3, 0.2, 0.1), sandW), 1.0); // ?raysdbg=1: the ray buffer, raw
  if (SHAFT_DBG) {
    vec3 dbgC = !dbgIn ? vec3(0.0, 0.25, 0.0) : vec3(max(shaftW.a, 0.0), max(-shaftW.a, 0.0) * 0.6, max(shaftW.a, 0.0));
    return vec4(mix(dbgC, max(outc, vec3(0.0)), sandW), 1.0); // the sand strip stays sand
  }
#if SHAFT_FIX3 && !RAYS_NEW
  // v32-bundle3 rays round 3: the upper column holds as a body of water (in Michael's old shot the floor's
  // net shows only in the lower half, under a flat teal veil with streaks): over the top WALL_VEIL_F of the
  // drawn column the face is at least WALL_VEIL opaque, easing to the path-based opacity below. ?wallveil=0 off.
  {
    float frac = clamp(max(vSurfY - vWorld.y, 0.0) / max(vSurfY - yVis, 0.05), 0.0, 1.0);
    if (sandW < 0.999) wallA = max(wallA, WALL_VEIL * smoothstep(2.5, 5.0, depth) * (1.0 - smoothstep(0.5 * WALL_VEIL_F, WALL_VEIL_F, frac)));
  }
#endif
  return vec4(max(outc, vec3(0.0)), wallA);
}
// Share of the surface pixel that lets the floor through: (1 - Fresnel) x the floor's own luma
// visibility exp(-2 Kd z) (the floor colour already carries the fog). 0 off the block.
float seafloorSeeThrough() {
  if (block < 0.5) return 0.0;
  float cosV = clamp(abs(normalize(eye - vWorld).y), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  vec3 vis = exp(-2.0 * SF_KD * max(depth + vWorld.y, 0.0));
  return (1.0 - fresnel) * dot(vis, vec3(0.2126, 0.7152, 0.0722)) * (1.0 - uAbyss); // #11: no floor under the abyss
}
`;

// 0.10 #item7: ?perf10=old turns off the top-down / far-view savings (view.js, the floor behind the opaque sea).
const PERF10_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("perf10") === "old";
// #130 (dev): ?greyfix=old is 0.12.1's floor gate (10 m, no hysteresis), coral gated with the floor and no main-view
// floor drop. ?floorlift=<m> lifts the main view's floor grid (uFloorMain.y), to stand in for a GPU that loses the
// floor-vs-land-sheet depth fight in the swash band.
const GREYFIX_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("greyfix") === "old";
const FLOOR_LIFT = (() => { const v = Number(typeof location !== "undefined" ? new URLSearchParams(location.search).get("floorlift") : 0); return Number.isFinite(v) ? v : 0; })();
// #130: whether the main view's floor and walls were left out last frame (the hysteresis below).
let floorHidden = false;
// ?skippass=rays,scene,block,clusters,walls,fftMesh (diagnosis only): leave those render passes out, to weigh them by
// A/B frame time where the GPU pass timers are not usable (headless ANGLE/Metal: queue-polluted, or not draining).
const SKIPPASS = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("skippass") || "" : "").split(",");
const PHYS_Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const PQ = (k, d) => Number(PHYS_Q.get(k) ?? d).toFixed(4);
// #89 the sun glitter: aimed at the visible body (the geometric sun, the moon by night: uGlintD, the dome's own
// direction) with a brighter, near-white core. ?glint=old: the art-directed light and the old gain and tint.
const GLINT_OLD = PHYS_Q.get("glint") === "old";
const GLINT_GAIN = PQ("glgain", 4.0), GLINT_A0 = PQ("gla0", 0.03), GLINT_K = PQ("glk2", 6.0), GLINT_SUNK = PQ("glsk", 1.0);
const GLINT_CORE0 = PQ("glc0", 0.3), GLINT_CORE1 = PQ("glc1", 1.5), GLINT_W0 = PQ("glw0", 1.2), GLINT_W1 = PQ("glw1", 3.0), GLINT_WMAX = PQ("glwm", 1.0);
// v32-realism3 #35: ?shorecol=old is the 5e7e54f shallow water (the veil that held the shallows clear: no absorption under
// ~1.7 m whatever the depth or the clarity). The new water is plain Beer-Lambert over the real optical path.
const SHORE_OLD = PHYS_Q.get("shorecol") === "old";
// Issue #44: ?crestfoam=old keeps the fresh crest foam as one closed white sheet (the 34.18 look); ?crestfoam=v19 is the
// 34.19-34.33 broken sheet without the 34.35 lace.
const CRESTFOAM_OLD = PHYS_Q.get("crestfoam") === "old";
const CRESTFOAM_LACE = !CRESTFOAM_OLD && PHYS_Q.get("crestfoam") !== "v19";
// #44 (34.35): the streak field for fresh foam. Ridged value noise (|2n - 1|, small along the noise's mid-contours), long
// along the wind: "field < T" draws meandering streaks downwind, irregular in width, with no closed cells.
const LACE44_GLSL = CRESTFOAM_LACE ? `
float ridge44(vec2 p) { return abs(2.0 * valueNoise(p) - 1.0); }
float streak44(vec2 qw, float fine) {
  vec2 w = qw + vec2(6.0 * (valueNoise(vec2(qw.x / 20.0 + 3.1, qw.y / 8.0)) - 0.5), 2.5 * (valueNoise(vec2(qw.x / 20.0 + 9.7, qw.y / 8.0 + 4.2)) - 0.5));
  float e = 0.65 * ridge44(w / vec2(18.0, 1.8)) + 0.25 * ridge44(w / vec2(7.2, 0.756) + vec2(5.3, 1.7))
          + 0.1 * mix(0.34, ridge44(w / vec2(2.7, 0.306) + vec2(2.1, 8.3)), fine);
  return e + 0.5 * max(valueNoise(vec2(qw.x / 10.0 + 21.0, qw.y / 3.5 + 7.0)) - 0.4, 0.0);
}
` : "";
// ?shorepath= the optical path through the shallow column as a multiple of its depth (down for the sun, back up for
// the eye, slanted); ?shorelift= how much of the old dry-sand lift is taken out in 0.03-0.6 m of water (1: all of it).
// ?shorewl= the waterline line's opacity (0.75), ?shorewldark= the darkening just seaward of it (0.08).
const SHORE_WL = SHORE_OLD ? 0 : Number(PQ("shorewl", 0.75)), SHORE_WL_DARK = Number(PQ("shorewldark", 0.08));
// 0.9.1 #87 (Michael, top-down beach: "pixelated", "jagged", "two shorelines"): one shoreline. The wet sand is joined to
// the live waterline, the swash read is barely warped, the cover has no part-sea strip over sand, the waterline foam is
// anti-aliased lace and only at the live edge. ?shore091=0 is the 0.9.0 shoreline exactly (as is ?shorecol=old).
const SHORE091 = !SHORE_OLD && PHYS_Q.get("shore091") !== "0";
// 0.10 (Michael, shot B at wind 0: "no foam at the waterline with a 2.5 m swell"): the waterline lace is driven by the
// waves that reach the shore, the swell as well as the wind sea (the open sea's Hs, uSurfA0), not by the wind alone,
// which left a calm-wind beach under a big swell with no lace at all. The 0.9.1 anti-aliased lace is kept.
// ?lace=old: wind only.
const LACE10 = SHORE091 && SHORE_ON && PHYS_Q.get("lace") !== "old";
// 0.10 #97 (the beach page; ?swash=old: as before): the swash sheet is drawn as water wherever it runs. The painted shore
// took the film's thickness for the water's level on the face, so the sand covered the sheet wherever the bed stood
// higher than the film was thick: a 10 cm sheet half a metre up the face (which the solver now sends there,
// islandGpu.js SWASH10) drew as wet sand only, and the drawn waterline stayed within ~0.3 m of still water. Now, where
// there is a sheet (over 0.4 to 3 cm), the level is the bed's own height plus the sheet: the waterline is the sheet's
// landward edge, wherever on the face that is.
const SWASH10 = SHORE091 && SHORE_ON && ISLAND_PAGE_TYPE === "beach" && !SWASH_OLD;
// 0.10 #97 lace round 2 (review: at wind 0 with a swell the lace is too thin): a lacy band, not only the 3.5 cm line. ?lace2=old.
const LACE2 = LACE10 && PHYS_Q.get("lace2") !== "old";
// 0.11 #100 (Michael: "pixelated shore foam", flecks on dry sand): the lace band's breakup is rotated, domain-warped
// gradient noise (no axis-aligned value-noise blocks), cut with a softer edge, its 0.2 m octave faded by the pixel's
// footprint; the band and the up-rush flecks are drawn only over visible water (1 - cover), so they drain with the
// backwash and none sit on sand drawn dry. ?foam011=old: as 0.10.
const FOAM011 = LACE2 && PHYS_Q.get("foam011") !== "old";
// #110 (0.11.1) the shore's foam (the waterline, its lace band and the up-rush sheet) in the whitecaps' own white: the
// lit fresh-foam colour (before the open sea's bubble pits and thin-foam dulling, which the shore lace has its own
// pattern for), laid fully opaque at the lace's core (it was 0.95 x that colour at 64% (band) or 90% (sheet) over the
// water: grey-green), and not darkened by the deepening-water edge band under it. ?shorefoam=old: the 0.11 shore foam.
const SHOREFOAM = PHYS_Q.get("shorefoam") !== "old";
const SHORE_K = { path: Number(PQ("shorepath", 2.2)), liftCut: Number(PQ("shorelift", 0.7)) };
// v32-realism3 shore round 2 (#35 follow-up): ?shorecol=r3 is the fed8196 shore (round 1); the default pushes the bank's
// water toward the photo's turquoise (island scenes only). Knobs: ?s2ar= / ?s2ag= extra absorption, 1/m (red, green);
// ?s2caus= the caustic's contrast kept.
const SHORE_R3 = PHYS_Q.get("shorecol") === "r3";
const SHORE2 = !SHORE_OLD && !SHORE_R3;
// v32-realism3 shore round 3 (#35, Michael t656u "cleaner shift/gradient, ours feels a bit abrupt"): ?shorecol=r4 is the
// 38b5591 shore (round 2). The default widens the shallow-to-deep grade (see S3 below); island scenes only.
const SHORE_R4 = PHYS_Q.get("shorecol") === "r4";
const SHORE3 = SHORE2 && !SHORE_R4;
const SHALLOWS_OLD = PHYS_Q.get("shallows") === "old"; // #94, see S2 below
const SH10 = SHORE3 && !SHALLOWS_OLD;
// 0.10 #94 round 2 (review: "the near-shore strip still reads teal, not sand"): 0.3-3 m of clear tropical water shows its
// sand with a light aqua tint at most. Over the bank and only under ~3 m (deeper water keeps round 1's turquoise): the extra
// red eased (0.4 under 1 m, full by 3.5 m), the camera's red band at 0.75 of pure water's 0.35 /m (its 580-620 nm
// half, where water takes 0.1-0.3 /m), and the low-sheen sand band 1.2-4.2 m of still depth (a wide ease: a narrow one left a cyan stripe) (round 1: to 2.6 m).
// No veil (no T = 1 clamp). ?shallows2=old: round 1 (?shallows=old: 0.9.2).
const SH2 = SH10 && PHYS_Q.get("shallows2") !== "old";
// 0.10 #94 round 3: the sand seen through 0.3-3 m of water is lifted and warmed (the light that leaves the water over a
// pale bed), rather than the water's absorption cut (that greyed it, round 2). ?shallows3=old: round 2.
const SH3 = SH2 && PHYS_Q.get("shallows3") !== "old";
// ?s3sand= the sand under the shallows' brightness (round 2: s2sand 1.5); ?s3k0= / ?s3k1= the depths over which the
// shallows' own sand gives way to the open bed's (round 2: 0.7-1.3 m, a tight step); ?s3lift= / ?s3lh0= / ?s3lh1= the
// lift toward the wet sand colour, its peak and the depths it fades over (0.7, 0.1-0.9 m); ?s3wet= its wet tint (r, g, b);
// ?s3far= the extra water column (m) at ?s3f1= metres off the waterline, from 0 at ?s3f0= (shallow boxes only);
// ?s3expo= the bank water's exposure; ?s3hmin= the least water column the beach's swash terrace is filtered by (m);
// ?s3tb= the terrace sand's extra brightness; ?s3ab= a CDOM-like blue absorption (1/m) in the bank's water under ~3-10 m;
// ?s3deep= the deep (plunge) body colour's tint (r, g, b). Defaults were fitted to the photo t647u-5 (HSV bands and the
// shore-to-deep profiles, handoff s3/).
const S3 = { sand: PQ("s3sand", 1.05), k0: PQ("s3k0", 0.5), k1: PQ("s3k1", 1.6), lift: PQ("s3lift", 0.25), lh0: PQ("s3lh0", 0.0), lh1: PQ("s3lh1", 1.4),
  wet: (PHYS_Q.get("s3wet") || "0.86,0.92,0.76").split(",").map(Number), hmin: PQ("s3hmin", 0.35), ab: PQ("s3ab", 0.03), tb: PQ("s3tb", 0.2), deep: (PHYS_Q.get("s3deep") || "0.5,1.6,1.6").split(",").map(Number),
  far: PQ("s3far", 5), f0: PQ("s3f0", 3), f1: PQ("s3f1", 30), expo: PQ("s3expo", 0.9) };
// ?s2sand= the sand under the shallows' brightness; ?s2wet= the wet tint of the lifted sand (r, g, b scale toward 1).
// 0.10 #94 (Michael: "the shallows are too blue, I can't see the sand under a metre of water"): in true shallows the
// water is clear tropical water (Kd(green) ~0.076 /m) over sand. The view leg is bounded (~2.8 H, not H / 0.08), and the
// bank's extra red, the bed image's beam loss and the fake far column (S3.far) ease in with the real depth, so 0.3-3 m
// shows its sand and the water grades to teal and blue past ~5-10 m. No veil (no T = 1). ?shallows=old: the 0.9.2 shallows.
const S2 = { ar: PQ("s2ar", 1.4), ag: PQ("s2ag", 0.0), caus: PQ("s2caus", 0.6), sand: PQ("s2sand", 1.5), wet: PQ("s2wet", 0.5),
  // ?s2liftg= the gamma the lifted sand's water filter is taken to (2.2: display terms, 1: linear, stronger); ?s2lifth= the
  // depth by which the lift is cut (0.6 in round 1).
  liftg: PQ("s2liftg", 1.4), lifth: PQ("s2lifth", 0.4),
  // ?s2mb= the sediment backscatter (1/m) and ?s2mab= the blue absorption (1/m) added in murky water (clarity 5: all of it).
  mb: PQ("s2mb", 0.06), mab: PQ("s2mab", 0.3),
  // ?s2beam= the bed image's extra loss along the view leg past 2 m, in units of Kd(green) (0: off); ?s2frflat= the weight
  // of the flat-surface Schlick floor under the Fresnel (0: off).
  beam: PQ("s2beam", 3.0), frflat: PQ("s2frflat", 1.0) };
// v30c: water clarity is a hidden URL parameter (?clarity=1 clear tropical, default; 0 = turbid coastal)
// v30.23 clarity (modern-ui-spec Addendum A): Secchi depth Zsd (m) -> the water model. Green Kd = 1.7 / Zsd.
// 18.5..22.3 m runs the v30.8 turbidity t = (Kd - 0.076225) / 0.0785 up to t = 0.2 (22.30 m, t = 0, is the default K).
// Clearer than 22.3 m: t = 0 and absorption x sa, backscatter x sb = sa^2 (bluer, darker). Murkier than 18.5 m: t stays
// 0.2 and absorption x sa, backscatter x sa^1.3 (greener than the default, lighter), because the v30.8 t = 1 green
// measured hue 165 deg at 3-10 m (Addendum A bar 170-210). sa solves the green Kd exactly (bisection).
export const WATER_TCAP = 0.2;
export function waterFromZsd(z) {
  const K = 1.7 / Math.min(40, Math.max(3, z)), K0 = 0.076225, K1 = 0.076225 + 0.0785 * WATER_TCAP;
  if (K >= K0 && K <= K1) return { t: (K - K0) / 0.0785, sa: 1, sb: 1, K };
  const t = K < K0 ? 0 : WATER_TCAP, aG = 1.15 * (0.06 + 0.05 * t), bG = 0.0011 + 1.75 * (0.0035 + 0.012 * t), pw = K < K0 ? 2 : 1.3;
  let lo = 0.05, hi = 10; for (let i = 0; i < 60; i++) { const m = 0.5 * (lo + hi); if (aG * m + bG * Math.pow(m, pw) > K) hi = m; else lo = m; }
  const sa = 0.5 * (lo + hi); return { t, sa, sb: Math.pow(sa, pw), K };
}
const PHYS_DECL = `uniform highp sampler2D sceneTex;\nuniform mat4 viewProj;\nuniform float sceneOn;\nuniform highp sampler2D physK;\nuniform highp sampler2D physA;\nuniform vec2 foamOff;\nuniform float waterTurb;\nuniform vec2 waterSc;\nuniform highp sampler2D foamLace;\nuniform float foamT;\nuniform highp sampler2DArray physS;\nuniform float strandsOn;\nuniform float uAirOn;\nuniform float fineWin;\nuniform vec2 fineCam;\n#define WATER_TURB waterTurb\n#define WATER_SA waterSc.x\n#define WATER_SB waterSc.y\n#define SAND_ALBEDO vec3(${PQ("sandr", 0.26)}, ${PQ("sandg", 0.42)}, ${PQ("sandb", 0.34)})\n#define SAND_K ${PQ("sandk", 1.2)}\n#define WATER_E ${PQ("wate", 1.0)}\n#define PHYS_EXPO ${PQ("expo", 0.86)}\n#define PHYS_GLINT ${PQ("glk", 0.35)}\n#define FOAM_CELL ${PQ("fcell", 2.2)}\n#define WC_D ${PQ("wcd", 0.8)}\n#define WC_G ${PQ("wcg", 0.15)}\n#define WC_GE ${PQ("wcge", 0.8)}\n#define WC_HW ${PQ("wchw", 0.9)}\n#define WC_T0 ${PQ("wct0", 0.6)}\n#define WC_T1 ${PQ("wct1", 0.1)}\n#define LACE_FAR ${PQ("flf", PHYS_Q.get("fcov") === "0" ? 0.04 : 2.0)}\n#define FOAM_NEW ${PHYS_Q.get("fcov") === "0" ? "false" : "true"}\n#define LACE_YLO ${PQ("fly", 0.12)}\n#define LACE_SOFT ${PQ("lsoft", 0.8)}\n#define FAR_STREAK ${PQ("fstreak", 1.0)}\n#define FAR_MILK ${PQ("fmilk", PHYS_Q.get("fcov") === "0" ? 0.85 : 0.2)}\n#define WC_ON ${PHYS_Q.get("wc") === "0" ? "false" : "true"}\n#define FOAM_DEBUG ${PHYS_Q.get("foamdebug") === "1" ? "true" : "false"}\n`;
const PHYS_SEA = String.raw`
  // ===== v30c physical sea colour + physics foam (replaces the v30a grade and v30b foam look) =====
  float glWhite = 0.0; vec3 glWhiteC = vec3(1.0); // #89 the glint core, whitened after dayTint
  float foamDetailG = 0.5; vec3 foamWhiteG = vec3(0.9); // v32: the foam's detail and lit white, for the shore surf
  vec3 foamWhiteS = vec3(0.9); float shoreFoamW = 0.0; // #110 the shore foam's white, and how much of the pixel it covers
  {
    float spK = fftL / float(physN);
    vec2 pk = vSea.xy - foamOff;
    vec2 pw = vSea.xy + 2.6 * spK * vec2(valueNoise(pk / (3.7 * spK) + 11.0) - 0.5, valueNoise(pk / (3.7 * spK) + 47.0) - 0.5)
                     + 0.6 * spK * vec2(valueNoise(pk / (0.9 * spK) + 5.0) - 0.5, valueNoise(pk / (0.9 * spK) + 63.0) - 0.5);
    vec2 uk = (pw + 0.5 * fftL) / spK; vec2 k0 = floor(uk); vec2 kf = uk - k0; ivec2 kc = ivec2(k0);
    #define JAT(o) texelFetch(physA, ((kc + o) % physN + physN) % physN, 0).w
    // v30.8: the coverage grid is finer than the physics grid (512 at N=256)
    int kN = textureSize(physK, 0).x; float rK = float(kN) / float(physN);
    vec2 ukK = uk * rK; vec2 kK0 = floor(ukK); vec2 kfK = ukK - kK0; ivec2 kcK = ivec2(kK0);
    #define KAT(o) texelFetch(physK, ((kcK + o) % kN + kN) % kN, 0)
    // v30.6: cubic B-spline read of the coverage grid (C2, no crease at cell borders: no staircase edges)
    vec4 K = vec4(0.0);
    {
      vec2 t = kfK, t2 = t * t, t3 = t2 * t;
      vec2 w0 = (1.0 - 3.0 * t + 3.0 * t2 - t3) / 6.0, w1 = (4.0 - 6.0 * t2 + 3.0 * t3) / 6.0, w2 = (1.0 + 3.0 * t + 3.0 * t2 - 3.0 * t3) / 6.0, w3 = t3 / 6.0;
      vec4 wx = vec4(w0.x, w1.x, w2.x, w3.x), wy = vec4(w0.y, w1.y, w2.y, w3.y);
      for (int j = 0; j < 4; j++) { vec4 row = vec4(0.0); for (int i = 0; i < 4; i++) row += wx[i] * KAT(ivec2(i - 1, j - 1)); K += wy[j] * row; }
    }
    float J = mix(mix(JAT(ivec2(0,0)), JAT(ivec2(1,0)), kf.x), mix(JAT(ivec2(0,1)), JAT(ivec2(1,1)), kf.x), kf.y);
    // surface density = carried coverage / area change (Jacobian): gathers where the surface converges
    float jv = clamp(J, 0.25, 2.5);
    float dense = clamp(K.x / jv, 0.0, 1.0), resid = clamp(K.y / jv, 0.0, 1.0), freshK = K.z;
    // v32 (A2): the same coverage 2.5 mips down (~3 m): a wide, soft under-foam mask for the
    // aeration skirt, the foam rim and the glint cut. Same sampler, another LOD.
    vec2 uvK = (ukK + 0.5) / float(kN);
    vec4 Kh = textureLod(physK, uvK, 2.5);
    float halo = clamp(1.6 * (0.4 * Kh.x + Kh.y) / jv, 0.0, 1.0);
    // --- water body: Beer-Lambert per channel, single-scattering reflectance, sand return ---
    vec3 aW = (vec3(0.35, 0.06, 0.02) + WATER_TURB * vec3(0.03, 0.05, 0.12)) * WATER_SA;       // absorption 1/m (R,G,B)
    vec3 bb = (vec3(0.0005, 0.0011, 0.0024) + (0.0035 + 0.012 * WATER_TURB) * vec3(0.75, 1.75, 0.9)) * WATER_SB; // backscatter 1/m
    vec3 Kd = 1.15 * aW + bb;                         // diffuse attenuation (mean cosine ~0.87)
    float H = block > 0.5 || depth < 200.0 ? max(depth + vWorld.y, 0.0) : 1e4;
    H += 1e4 * uAbyss; // #11: the drawn floor stands at 250 m (#47); the real one is out of reach of the light
    // v32 shore: a tight waterline band, 1 in the first ~0.7 m of water on the island bank, 0 by 1.3 m
    // (where the turquoise was already right) and off the bank (open sea, walls and deep water never see it). The grey band between the beach and the turquoise was a
    // grazing see-through ray (tb up to H / 0.08) landing off the beach or off-screen on the cool
    // SAND_ALBEDO, broken into dashes and milky blotches by full Fresnel sky on ankle-deep facets.
    float shoreK = 0.0, bankK = 0.0; // bankK: 1 with the island on (its water), 0 on the open-ocean page
${REEF_PAGE ? "    float reefFlatK = 0.0;\n" : ""}#ifdef ISLAND_ON
    {
      // Shallow water over the bank only. Outside the bank, H is the open
      // sea, so the colour away from the island does not change.
      float openH = max(depth + vWorld.y, 0.0);
      // (#41) The spur-and-groove fades out of the depth tint (and the surf read from the same bed below)
      // as its 7.5 m spacing nears a pixel: a comb at range otherwise. Nothing changes under 0.35 m a pixel.
      { vec2 fpS = fwidth(vSea.xy); gSpurK = 1.0 - smoothstep(0.35, 0.75, max(fpS.x, fpS.y)); }
      float bedA = islandBed(vSea.xy);
      float localH = max(vWorld.y - bedA, 0.15);
      float toe = 1.0 - smoothstep(uIsD.z - 6.0, uIsD.z + 3.0, length(vSea.xy - uIslandC));
      H = mix(openH, min(openH, localH), toe);
      shoreK = toe * (1.0 - smoothstep(${SHORE3 ? `${SH2 ? "1.2" : S3.k0}, ${SH2 ? "4.2" : SH10 ? Number(PQ("sh10k1", 2.6)).toFixed(4) : S3.k1}` : "0.7, 1.3"}, H)) * step(0.5, uIsland);
      bankK = step(0.5, uIsland); // the whole island scene's water (a toe-weighted bank drew a hard disc on the open water)
${REEF_PAGE ? `      // Issue #6: 1 over the reef flat (still water deeper than 0.25 m), 0 on the beach face and its
      // swash (shallower than 5 cm). Below, the flat's thin water keeps more of its own look.
      reefFlatK = toe * smoothstep(0.05, 0.25, -bedA) * step(0.5, uIsland);
` : ""}    }
    // The foam coverage is the open sea's: its whitecaps are the breaking of waves that have not
    // felt the bed, and the field knows nothing of the island. Read over the bank (and, turned to
    // the shore, from deeper and choppier water) it stamped them on the reef flat and in the
    // shallow lee as soft white patches. It is faded out with the still depth over the island's
    // bed: all of it in FOAM_SHOAL_HI metres of water and deeper, none in FOAM_SHOAL_LO and
    // shallower. The white, the residual foam, the folding lip and the bubble halo under them go
    // together; the far (mip) coverage takes the same weight below.
    float foamSh = mix(1.0, smoothstep(FOAM_SHOAL_LO, FOAM_SHOAL_HI, -islandBed(vSea.xy)), step(0.5, uIsland));
    dense *= foamSh; resid *= foamSh; freshK *= foamSh; halo *= foamSh;
#endif
    vec3 KdW = Kd, aWW = aW;
${SHORE2 ? `    // v32-realism3 shore round 2: over the bank the water's red band is absorbed faster (a camera's red channel spans
    // ~590-700 nm, where pure water takes 0.2-0.6 /m, and the sunlit bank is seen down and back up a slanted path), so
    // sand under 0.3-1 m of water turns aqua, not a grey of sand and pale water. The open-ocean page (no island) is untouched.
    // Murkier than the default water (murk 0 at clarity >= ~22 m, 1 by 5 m) the extra is suspended sediment and
    // dissolved matter: a fairly flat, slightly yellow backscatter that sends red back before the water takes it, and
    // some blue absorbed, so murky shallows go green and dull, not a brighter cyan.
    float murk = clamp((Kd.g - 0.0773) / (0.34 - 0.0773), 0.0, 1.0);
    // (The clarity's own absorption scale already takes red fast in murky water; the bank's extra red eases off there.)
    aWW = aW + bankK * (vec3(${S2.ar} * (1.0 - 0.8 * murk)${SH2 ? " * mix(0.4, 1.0, smoothstep(1.0, 3.5, H))" : SH10 ? ` * mix(${Number(PQ("sh10ar", 0.3)).toFixed(4)}, 1.0, smoothstep(1.5, 5.0, H))` : ""}, ${S2.ag}, 0.0) + murk * vec3(0.0, 0.0, ${S2.mab})${SHORE3 ? ` + (1.0 - murk) * (1.0 - smoothstep(3.0, 10.0, H)) * vec3(0.0, 0.0, ${S3.ab})` : ""});
${SH2 ? "    aWW.r *= mix(1.0, mix(0.75, 1.0, smoothstep(1.5, 3.5, H)), bankK); // #94 r2: the camera's red band in thin clear water\n" : ""}    vec3 bbW = bb + bankK * murk * ${S2.mb} * vec3(1.0, 0.9, 0.6);
    KdW = 1.15 * aWW + bbW;
    vec3 Rinf = 0.33 * bbW / (1.15 * aWW + bbW);         // deep-water irradiance reflectance
    // Shore round 2 (Michael t655u, "I can look really deep into the ocean" from an oblique view): Kd is the diffuse
    // light's attenuation. The bed's image, seen down the slanted refracted view leg, is lost to the beam attenuation
    // c = a + b, about 4 Kd at these Secchi depths (Zsd ~ 8.7 / (c + Kd), Kd = 1.7 / Zsd). Past the first 2 m of view
    // path (the shallows seen from above keep their sand), the bed fades at ${S2.beam} Kd into the water's own colour,
    // so a 10-25 m floor and the drop-off no longer show through the oblique ring.
    #define s2View(pv) exp(-${S2.beam} * bankK * KdW.g * max((pv) - 2.0, 0.0)${SH10 ? " * smoothstep(2.0, 6.0, H)" : ""})
` : `    vec3 Rinf = 0.33 * bb / (1.15 * aW + bb);         // deep-water irradiance reflectance
`}    // Ankle-deep water stays clear over the sand. Past the drop-off the
    // body shifts from turquoise toward deep blue. Clarity still drives Kd.
    // v32-realism3 #35: no veil. It held T at 1 (no absorption at all) under ~1.7 m of water, whatever the depth or the
    // clarity: the shallows were drawn as clear glass, so the shore could not be told from the sand.
    float veil = ${SHORE_OLD ? "smoothstep(0.2, 1.7, H)" : "1.0"};
${hazeOff("fog") ? "    veil *= smoothstep(2.5, 3.5, H); // ?hazedbg=fog: clear see-through under ~3 m\n" : ""}    float plunge = smoothstep(6.0, 22.0, H);
    vec3 Rcol = mix(Rinf, Rinf * vec3(0.38, 0.55, 0.95), plunge);
${SHORE3 && S3.deep.some(v => v !== 1) ? `    // Shore round 3: past the drop-off the island scene's deep water reads a deeper teal-blue, not slate.
    Rcol *= mix(vec3(1.0), vec3(${S3.deep.join(", ")}), bankK * plunge);
` : ""}    vec3 Rw;
    // v30.5 see-through: the view ray refracted at the wave normal (Snell, n = 1.33) is traced to the
    // seabed; the bed, rocks and corals under it come from the scene pass (bare albedo + rock height).
    // Light goes down to the hit (depth - rock height) and back along the refracted path, each
    // Beer-Lambert per channel; the water column in between adds its in-scatter Rinf (1 - T).
    vec3 dr = refract(-V, n, 1.0 / 1.33);
    float tb = H / max(-dr.y, 0.08);
${SH10 ? "    tb = mix(tb, min(tb, 2.8 * H), bankK); // #94: the view leg through the bank's water is bounded (a steep facet sent it to H / 0.08)\n" : ""}    vec4 cp = viewProj * vec4(vWorld + dr * tb, 1.0);
${SHORE_ON ? `#ifdef ISLAND_ON
    // v32-caustics2 (#40, made by Fable): the shore waves over this bed point, for the floor caustic (light.js,
    // causWave2). The three baked trains (the swell, the wind sea's longer waves, its chop: height now, a quarter
    // cycle on, wavenumber) run in toward the island. A steep or nearly breaking crest is sharply curved and pulls
    // the light under it into a bright band (gCausShH: -1 would be a fold), a trough spreads it; the net slides
    // back and forth with the face (gCausShS, m); broken water (a bore's face, its foam, a crest past breaking)
    // scatters it (gCausShT).
    {
      // Each train's heading is the gradient of its own phase (screen derivatives of the baked height pair, turned
      // into world metres): the wind sea's waves do not all run straight at the beach.
      vec2 gX = dFdx(vSea.xy), gY = dFdy(vSea.xy);
      float gD = gX.x * gY.y - gX.y * gY.x;
      vec3 bX0 = dFdx(vSwB), bY0 = dFdy(vSwB), bX1 = dFdx(vWsB), bY1 = dFdy(vWsB), bX2 = dFdx(vWcB), bY2 = dFdy(vWcB);
      if (uIsland > 0.5 && abs(gD) > 1e-12) {
        float dC = max(-islandBed(vSea.xy), 0.05);
        vec2 rC = vSea.xy - uIslandC; rC /= max(length(rC), 1e-3);
        vec3 pullM = vec3(0.0); vec2 slide = vec2(0.0); float over = 0.0;
        for (int j = 0; j < 3; j += 1) {
          vec3 B = j == 0 ? vSwB : j == 1 ? vWsB : vWcB;
          vec3 bX = j == 0 ? bX0 : j == 1 ? bX1 : bX2, bY = j == 0 ? bY0 : j == 1 ? bY1 : bY2;
          float A = length(B.xy);
          if (A < 1e-4) continue;
          float pX = B.y * bX.x - B.x * bX.y, pY = B.y * bY.x - B.x * bY.y;
          vec2 kd = vec2(gY.y * pX - gX.y * pY, gX.x * pY - gY.x * pX) / gD;
          kd = dot(kd, kd) > 1e-12 ? normalize(kd) : -rC;
          float sn = B.x / A, cs = B.y / A, nu = clamp(2.0 * A / (0.78 * dC), 0.0, 1.0);
          float st = clamp(max(A * B.z / 0.12, 1.6 * nu), 0.0, 1.0); // full by a steepness of 0.12, or 0.6 of the breaking height
          float pk = max(sn, 0.0); pk *= pk * pk;
          pullM -= st * sn * (0.3 + 0.7 * pk) * vec3(kd.x * kd.x, kd.y * kd.y, kd.x * kd.y);
          slide += 0.3 * st * cs * min(1.0 / max(B.z, 1e-3), 0.3 + 1.5 * dC) * kd; // (the trough share only: it must not stretch the net into streaks)
          over = max(over, smoothstep(0.85, 1.5, (2.0 * A + max(B.x, 0.0)) / (0.5 * dC)) * smoothstep(-0.2, 0.5, sn));
        }
        float shK = (1.0 - smoothstep(2.5, 5.0, dC)) * smoothstep(0.05, 0.3, dC);
        float trP = pullM.x + pullM.y;
        pullM *= 0.8 * shK * (trP < -1.0625 ? -1.0625 / trP : 1.0); // never past a fold on their own
        gCausShH = pullM;
        gCausShS = slide * shK;
        gCausShT = max(over, vSwS.z * max(vSwS.y, smoothstep(0.05, 0.3, vSwS.x / max(dC, 0.25)))) * shK;
      }
    }
#endif
` : ""}    vec3 causC = floorMul(vWorld + dr * tb); // the live caustic at the refracted floor hit, once
${SHORE2 ? `    causC = mix(vec3(1.0), causC, mix(1.0, ${S2.caus}, bankK)); // round 2: a subtler web on the bank's shallows
` : ""}    // Issue #24: rock and coral hits (already lit by the same caustic in their own pass) take its light
    // and shade but only a trace of the sand's warm-band / blue-gap tint, so a stone is not painted navy.
    vec3 causRock = ${CAUS_KNOBS.old ? "causC" : "mix(vec3(dot(causC, vec3(0.2126, 0.7152, 0.0722))), causC, 0.3)"};
    float shB = shadowVis(vWorld + dr * tb);  // and its sun shadow, once (each call was inlined three times)
    vec2 suv = cp.xy / cp.w * 0.5 + 0.5;
    // Shore (A): the beach sand a short step down the refracted ray (at most ~2 H of travel, not H / 0.08),
    // from the same procedural sand the scene pass and the beach overlay draw (sfSandDetail, linear, so
    // clamp * SAND_K is what a scene hit decodes to). It replaces the far sand hit and the cool
    // SAND_ALBEDO miss in the shallows; rock and coral hits keep their own colour.
    vec3 albShore = SAND_ALBEDO;
#ifdef ISLAND_ON
    if (shoreK > 0.001) albShore = clamp(sfSandDetail(vSea.xy + dr.xz * min(tb, 2.0 * H)), 0.0, 1.0) * SAND_K${SHORE3 ? ` * ${S3.sand}` : SHORE2 ? ` * ${S2.sand}` : ""};
${SHORE3 && S3.tb > 0 ? `    // Shore round 3: the swash terrace (a ~0.12 m film, filtered as ${S3.hmin} m above) drew darker than the 0.5-1 m water just
    // past its knee, a dark rim along the beach. Its sand is a touch brighter (wet, lit sand under a hand of water).
    if (shoreK > 0.001) albShore *= 1.0 + ${S3.tb} * clamp(uIsC.x, 0.0, 1.0) * (1.0 - uIsF.w) * (1.0 - smoothstep(0.15, 0.6, H));
` : ""}
#endif
#ifdef ISLAND_ON
    {
      // Past the island's shelf the refracted rays run on down the scarp and leave the block before
      // they reach the floor (the scene pass draws no walls), so the scene is black there: a miss,
      // which is right. Two things drew the shelf's edge as a rim on the water there (issue 16):
      //  - a filtered read across the edge mixed that black into the sand, still passed the hit
      //    test, and came out as dark sand: a dark dotted line along the edge;
      //  - a miss was shaded another way (a flat SAND_ALBEDO, 2 H of water) than the hit next to it
      //    (the scene's sand, H plus the slant), so the shelf stood out as a paler slab.
      // The four texels are read one by one here: only the hits are averaged, and their share (cov)
      // blends the hit into the miss. The miss is shaded as a hit on the sand the scene pass would
      // have drawn at the same point (sfSandDetail, as albShore), so nothing marks the boundary.
${SH3 ? `      // 0.10 #94 round 3 (the drone photo of a tropical beach: pale sand under 0.3-3 m of clear water, aqua only
      // faintly): a sand hit over the bank under ~2-4 m of still depth goes over to the shore sand seen through clear
      // water: pure water's absorption (0.35, 0.06, 0.03 /m: red first) down and back up (2 H), lit as the floor is, with
      // a gain that brings it back to the dry sand's level (the body takes 0.54 of this), plus a little of the column's own
      // light. ~0.5 m reads as cream sand, ~1.5 m as pale aqua sand, 3 m aqua, and the bank's turquoise takes over by
      // 4 m. Rock and coral hits are left alone. Not a multiply of the water's colour (that went cyan).
      #define SH3TC exp(-vec3(0.35, 0.06, 0.03) * ${PQ("sh3path", 2.0)} * H)
      #define SH3MIX(R, k) mix(R, albShore * floorLight(causC, H, shB) * SH3TC * ${PQ("sh3gain", 1.8)} + Rcol * (1.0 - SH3TC) * 0.5, bankK * (k) * (1.0 - smoothstep(2.0, 4.0, H)) * smoothstep(0.05, 0.3, H))
` : ""}      float cov = 0.0;
      vec4 sc = vec4(0.0);
      if (sceneOn > 0.5 && H < 200.0 && cp.w > 0.0 && all(greaterThan(suv, vec2(0.0))) && all(lessThan(suv, vec2(1.0)))) {
        vec2 sxy = suv * vec2(textureSize(sceneTex, 0)) - 0.5;
        ivec2 s00 = ivec2(floor(sxy)), sMax = textureSize(sceneTex, 0) - 1;
        vec2 sfr = sxy - vec2(s00);
        for (int k = 0; k < 4; k += 1) {
          ivec2 o = ivec2(k & 1, k >> 1);
          vec4 t = texelFetch(sceneTex, clamp(s00 + o, ivec2(0), sMax), 0);
          float w = (o.x == 1 ? sfr.x : 1.0 - sfr.x) * (o.y == 1 ? sfr.y : 1.0 - sfr.y);
          // #45: the texel is what the camera sees at the projected end of this pixel's refracted ray. A coral
          // head or rock there whose top stands well above that end is an occluder in front of it, not on the
          // ray. The heads stand on the bank's rim with the water a few metres deep just past them, and the
          // rays from there projected onto them: each head was drawn up the screen as a tall vertical streak
          // (worse at low tide, which raises the bed and brings more heads up to the rim). Such a texel is a
          // miss. A head on the ray stands at most about its own height above the end.
          if (t.a > 0.001) w *= 1.0 - smoothstep(0.8 + 0.25 * H, 1.4 + 0.25 * H, (t.a - 1.0) * depth - (vWorld.y - H));
          if (t.a > 0.001 || dot(t.rgb, vec3(1.0)) > 0.04) { sc += w * t; cov += w; }
        }
        sc /= max(cov, 1e-4);
      }
      Rw = vec3(0.0);
      if (cov > 1e-4) {
        vec3 alb = pow(sc.rgb, vec3(2.2)) * SAND_K;
        float sandK = sc.a > 0.001 ? 0.0 : shoreK;
        alb = mix(alb, albShore, sandK);
        float hr = min(sc.a * depth, 4.0); // #45: the island page stores the height as a share of the depth; same 4 m cap as before
        float down = max(H - hr, 0.0), path = tb * (down / max(H, 1e-3));
        path = mix(path, min(path, 2.0 * down), sandK); // shore: a short optical path, on the order of the column
        vec3 T = exp(-KdW * (down + path))${SHORE2 ? " * s2View(path)" : ""};
        T = mix(vec3(1.0), T, veil);
        // Rock and coral (scene alpha > 0) are already shaded with their own
        // shadow in the cluster pass. The bed point under them would put the
        // rock in its own shadow a second time.
        float shF = sc.a > 0.001 ? 1.0 : shB;
        Rw = Rcol * (1.0 - T) + alb * T * floorLight(sc.a > 0.001 ? causRock : causC, H, shF);
${SH3 ? "        Rw = SH3MIX(Rw, sandK);\n" : ""}      }
      if (cov < 0.999) {
        vec3 T = exp(-KdW * (H + mix(tb, min(tb, 2.0 * H), shoreK)))${SHORE2 ? " * s2View(mix(tb, min(tb, 2.0 * H), shoreK))" : ""};
        T = mix(vec3(1.0), T, veil);
        // The sand's own texture only where the bed still shows through (deep, T is a few
        // thousandths and the flat albedo is the same to the eye): it costs a sand read a pixel.
        float sandW = smoothstep(0.004, 0.02, max(T.g, T.b));
        vec3 albM = SAND_ALBEDO;
        if (sandW > 0.0) albM = mix(albM, clamp(sfSandDetail(vWorld.xz + dr.xz * tb), 0.0, 1.0) * SAND_K, sandW);
        albM = mix(albM, albShore, shoreK);
        Rw = mix(${SH3 ? "SH3MIX(Rcol * (1.0 - T) + albM * T * floorLight(causC, H, shB), shoreK)" : "Rcol * (1.0 - T) + albM * T * floorLight(causC, H, shB)"}, Rw, cov);
      }
    }
#else
    if (sceneOn > 0.5 && H < 200.0 && cp.w > 0.0 && all(greaterThan(suv, vec2(0.0))) && all(lessThan(suv, vec2(1.0)))) {
      vec4 sc = texture(sceneTex, suv);
      // The scene is cleared black. A ray that misses the floor used to read
      // the old pale clear colour and wear it as sand. On the open sea the
      // floor sits 40 m down and a wide view misses it often, so the pale
      // colour sat on the water. The island lifts the floor into that view,
      // which is why the film was gone with the island on.
      bool hit = sc.a > 0.001 || dot(sc.rgb, vec3(1.0)) > 0.04;
      if (hit) {
        vec3 alb = pow(sc.rgb, vec3(2.2)) * SAND_K;
        float sandK = sc.a > 0.001 ? 0.0 : shoreK;
        alb = mix(alb, albShore, sandK);
        float hr = sc.a * 4.0;
        float down = max(H - hr, 0.0), path = tb * (down / max(H, 1e-3));
        path = mix(path, min(path, 2.0 * down), sandK); // shore: a short optical path, on the order of the column
        vec3 T = exp(-KdW * (down + path))${SHORE2 ? " * s2View(path)" : ""};
        T = mix(vec3(1.0), T, veil);
        // Rock and coral (scene alpha > 0) are already shaded with their own
        // shadow in the cluster pass. The bed point under them would put the
        // rock in its own shadow a second time.
        float shF = sc.a > 0.001 ? 1.0 : shB;
        Rw = Rcol * (1.0 - T) + alb * T * floorLight(sc.a > 0.001 ? causRock : causC, H, shF);
      } else {
        vec3 T = exp(-2.0 * KdW * H);
        T = mix(vec3(1.0), T, veil);
        float shF = shB;
        Rw = Rcol * (1.0 - T) + mix(SAND_ALBEDO, albShore, shoreK) * T * floorLight(causC, H, shF);
      }
    } else {
      vec3 T = exp(-2.0 * KdW * H);
      T = mix(vec3(1.0), T, veil);
      float shF = shB;
      Rw = Rcol * (1.0 - T) + mix(SAND_ALBEDO, albShore, shoreK) * T * floorLight(causC, H, shF);
    }
#endif
${SHORE3 && (S3.far > 0 || S3.hmin > 0) ? `#ifdef ISLAND_ON
    // Shore round 3: the box under a small sea is capped (2 m at 250 m), so the far water stayed a lit 1-2 m column over
    // sand. Off the waterline an extra column (0 by ${S3.f0} m out, ${S3.far} m by ${S3.f1} m, on sand banks only, and only
    // where the box is shallow) lies over it: the deep teal the photo's 5-10 m water has, graded across the whole band.
    {
      float offS = length(vSea.xy - uIslandC) - uIsC.w;
      float xK = bankK * (1.0 - uIsF.w) * (1.0 - smoothstep(4.0, 8.0, depth)) * smoothstep(0.5, 1.2, H);
      float Hx = xK * (1.0 - murk) * ${S3.far} * smoothstep(${S3.f0}, ${S3.f1}, offS); // (murky water: its own Kd already closes it)
${SH10 ? "      Hx *= smoothstep(min(1.5, 0.6 * depth), min(3.0, 0.95 * depth), H); // #94: none over true shallows (only once the box's own cap is reached)\n" : ""}      // The beach's swash terrace is a flat ~0.12 m film some metres wide that then drops to 0.5 m and more: drawn
      // by its own depth, its sand stayed a pale grey-beige that ended at the knee in a hard edge to aqua. It is
      // filtered as at least ${S3.hmin} m of water (the waterline's own sand comes back through the lift below).
      Hx += bankK * clamp(uIsC.x, 0.0, 1.0) * (1.0 - uIsF.w) * max(${SH10 ? Number(PQ("sh10hmin", 0.0)).toFixed(4) : S3.hmin} - H, 0.0); // beach type only (no terrace on reef / rocky)
      vec3 Tx = exp(-2.0 * KdW * Hx);
      Rw = Rcol * (1.0 - Tx) + Rw * Tx;
    }
#endif
` : ""}    // v30.6 aeration: bubbles are bright, non-absorbing scatterers; in a shallow layer (za ~ 2 m) they
    // raise the backscatter, so light comes back up after a short path: red still absorbed, green-blue
    // kept -> lighter turquoise, through the same Beer-Lambert. Mottled at metre scale.
    {
      // Underwater bubbles under the surface foam. v32: there is no separate 15-30 s air
      // store any more (K.w now holds the fold gate). The bubbles are a blurred copy of the
      // foam itself (the halo, ~3 m wide), so the milky turquoise skirt sits under and around
      // the white and dies with it, never lingering over empty sea. The lift is of this
      // water's own backscatter, so a weak crash stays a small lightening.
      float aer = halo * uAirOn;
${hazeOff("aer") ? "      aer *= smoothstep(2.5, 3.5, H); // ?hazedbg=aer: no bubble lift under ~3 m\n" : ""}      vec3 bbA = bb + aer * vec3(0.02, 0.16, 0.13) * (0.35 + 0.65 * aer);
      vec3 RinfA = 0.33 * bbA / (1.15 * aW + bbA);
      Rw = mix(Rw, RinfA, aer * 0.75 * (1.0 - exp(-2.0 * Kd * 2.0)));
    }
    float cosV = clamp(dot(n, V), 0.0, 1.0); float cosV0 = cosV;
    float Fr = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
${SHORE2 ? `    // Shore round 2: Schlick (n = 1.33) on the mean (flat) surface as a floor. The wave normal tilted toward the eye took
    // the reflection out at oblique views; a rough sea's average reflectance only rises toward grazing.
    Fr = max(Fr, bankK * ${S2.frflat} * (0.02 + 0.98 * pow(1.0 - clamp(V.y, 0.0, 1.0), 5.0)));
` : ""}    vec3 Rr = reflect(-V, n);
    vec3 skyLin = mix(vec3(0.36, 0.70, 0.68) * uSkyHorM, vec3(0.05, 0.35, 0.37) * uSkyZenM, sqrt(clamp(Rr.y, 0.0, 1.0))); // v30.24: sky-keyed (was fixed teal: no sunset colour)
    // v31.9: uWarm.rgb is the live horizon divided by the noon horizon, so this is the
    // actual low sky in linear light. uWarm.w is 0 at 11:00 and at night, and the noon
    // reflection above is left as it was. Fresnel (Fr) still weights it, strongest
    // when the view grazes the surface.
    vec3 horSky = uWarm.rgb * vec3(0.578, 0.723, 0.831);
    float lowSun = clamp(uWarm.w, 0.0, 1.0);
    vec3 skyWarm = mix(horSky, uSkyZenM * vec3(0.06, 0.16, 0.32), sqrt(clamp(Rr.y, 0.0, 1.0)));
    skyLin = mix(skyLin, skyWarm, lowSun);
    float seen = smoothstep(-0.02, 0.06, Rr.y);
    vec3 body = 0.54 * Rw * WATER_E * mix(vec3(1.0), uSunC, 0.2); // v30.24 item 11: the upwelling is lit by the sun's colour
    // The noon body is a dark intrinsic reflectance. Under a low sun the diffuse
    // light is the horizon, so the body goes dim and warm instead of staying a
    // teal that the exposure multiply then turns black.
    body = mix(body, body * vec3(0.72, 0.5, 0.32) + horSky * (0.05 + 0.035 * Fr), lowSun);
    // v30.6 top-down relief: (a) upwelling depends on how the facet faces the sun (more light enters
    // and returns on sun-facing faces), (b) wave-face subsurface glow on raised crests, strongest
    // looking toward the sun, (c) troughs darkened (less light reaches them, the next wave occludes).
    // A soft dim where the boat, buoy or reef blocks the sun. Foam is added later.
    float shSurf = uBisect > 2.5 ? 1.0 : shadowFactorFast(vec3(vWorld.x, min(vWorld.y, -0.05), vWorld.z));
    body *= mix(0.42, 1.0, shSurf);
    float sunFace = clamp(dot(n, L) / max(L.y, 0.25), 0.4, 1.8);
    body *= mix(1.0, sunFace, 0.65 * (1.0 - 0.8 * lowSun));
    float crestH = max(vWorld.y, 0.0), troughH = max(-vWorld.y, 0.0);
    body += WATER_E * vec3(0.004, 0.028, 0.026) * crestH * (0.4 + 0.6 * pow(max(dot(V, -L), 0.0), 4.0) + 0.4 * (1.0 - cosV0));
    body *= 1.0 - 0.38 * smoothstep(0.0, 1.6, troughH);
    // v32 (A3, Sea of Thieves / Atlas): turquoise crest subsurface light on the same mask as the
    // foam. Peak = height above still water, raised where the crest is squeezed (J < 1, the fold
    // the foam is seeded on); strongest looking toward the sun (pow(V . -L, 4)), and boosted under
    // the foam halo, so the turquoise sits under and around the white instead of beside it.
    {
      vec3 Lsn = normalize(L);
      float peak = clamp(crestH / (crestH + 0.8), 0.0, 1.0) * mix(0.5, 1.0, smoothstep(0.95, 0.55, J));
      float backL = pow(max(dot(V, -Lsn), 0.0), 4.0);
      float sss = peak * (backL * (1.0 + 2.5 * halo) + 0.3 * halo);
      body += WATER_E * vec3(0.003, 0.040, 0.034) * sss * (0.25 + 0.75 * clamp(Lsn.y, 0.0, 1.0)) * (1.0 - 0.6 * lowSun);
    }
    // v31.8 crest transmission. The old term was a hard strip: steepness had to clear
    // smoothstep(0.18, 0.5) and height had to clear smoothstep(0.2, 1.2), so the colour
    // switched on along a nearly horizontal elevation contour and sat apart from the face.
    // A heightfield still cannot see the true sheet thickness (3D curls come later). This
    // stand-in is continuous in face slope, height above still water, the physics lip
    // transmission (vThin), and the light direction. Flat water and troughs stay dark.
    // Foam is applied later and is not part of this term.
    {
      float slope = length(n.xz) / max(n.y, 0.12);
      float above = crestH / (crestH + 0.6);
      float geo = exp(-1.2 / max(slope, 0.05)) * above;
      // v32 (A3): the physics' thin-lip transmission and the foam halo are one crest mask here
      float sheet = geo + max(clamp(vThin, 0.0, 1.0), 0.6 * halo * above) * (1.0 - geo);
      vec3 Ls = normalize(L);
      float sunEl = clamp(Ls.y, 0.0, 1.0);
      float intoSun = pow(max(dot(V, -Ls), 0.0), 2.0);
      float through = (0.08 + sunEl * (0.15 + 0.95 * intoSun)) * sheet;
      body += WATER_E * vec3(0.004, 0.046, 0.038) * through;
    }
    // reflections aimed below the horizon see the next wave's face (the water body), not black
    // Shore (C): ankle-deep water is the body seen through, not a grey sky mirror on every grazing
    // facet (that was the dashes and the milky film). A hint of sheen is kept; full Fresnel by ~3 m.
${REEF_PAGE ? `    // Issue #6: on the reef flat a bore leaves 5 to 15 cm of water behind it, and with the sheen cut to
    // 0.15 and the sand lift below at 70% that thin water read as dry sand: a sandy flat behind the
    // bore and a hard colour step at its face (0.44 m of water in front, sand-lifted 40%). There it
    // keeps a third of its sky sheen.
    // Its body is clear water over sand: the sand seen through it, its red taken a little more than its
    // green and blue the deeper it is, toward the lagoon's own turquoise by ~1.2 m. (The body the
    // shallows had here is the sand albedo through the exposure and the shoulder: a grey, which with the
    // sheen above read milky.) Set as a display colour and taken back through the tone curve below
    // (gamma, shoulder, exposure), so the sheen and the glint go on top of it as on any water. Weighted
    // by shoreK, so it is gone where the shallows' own body takes over (1.3 m), and smooth in the live
    // depth H: no step at a bore's face.
    {
      vec3 sandW = (albShore / SAND_K) * vec3(0.86, 0.82, 0.76) * mix(0.7, 1.0, shB);
      vec3 turqD = mix(sandW * vec3(0.62, 1.12, 1.24), vec3(0.27, 0.58, 0.58), smoothstep(0.1, 1.2, H));
      vec3 yT = pow(clamp(turqD, 0.0, 0.95), vec3(2.2));
      vec3 bodyT = yT / max(1.0 - 0.35 * yT, 0.05) / PHYS_EXPO;
      body = mix(body, bodyT, 0.85 * reefFlatK * shoreK);
    }
    float FrS = Fr * mix(1.0, mix(0.15, 0.35, reefFlatK), shoreK);
` : `    float FrS = Fr * mix(1.0, 0.15, shoreK);
`}    vec3 lin = (1.0 - FrS) * body + FrS * mix(body * 1.4 + vec3(0.004, 0.012, 0.02), skyLin, seen);
    // Faint in-water shafts (shaftScatter), seen through the surface like the body, marched down the
    // refracted ray to the floor (issue #14). Full in the shallows and over the bank. Over the open deep
    // column 1.7x: the march there averages a long path and the mean is small. Off in the surf's first
    // half metre (the sand and the swash own that), in a sun shadow, and under foam.
    vec4 shaftW = vec4(0.0);
    // Past ~200 m the beams are sub-pixel and the march is skipped (most of an oblique view).
    {
      float eyeS = length(eye - vWorld);
      float deepF = mix(1.7, 1.0, 1.0 - smoothstep(6.0, 25.0, H)) * smoothstep(0.3, 0.9, H)
                  * (1.0 - smoothstep(80.0 * lodScale, 200.0 * lodScale, eyeS)) * (1.0 - FrS);
      // v32-bundle3 rays round 3: over deep water (6-10 m and more) the beams seen down through the surface
      // are lifted (TOP_BOOST, VOL_BOOST): they were hard to see at 11:17. Both terms keep their phase, so
      // they still fade looking straight down with the sun behind. 4 m and shallower are unchanged.
#if SHAFT_FIX3
      // Under a low sun the boost eases off (to none by ~25 deg): the slanted march's per-pixel jitter shows as a fine
      // hatch there when it is lifted, and the beams are fainter then anyway.
      float deepB = smoothstep(6.0, 10.0, H) * smoothstep(0.45, 0.8, normalize(causSunDir()).y);
      float TOP_BOOSTK = mix(1.0, TOP_BOOST, deepB), VOL_BOOSTK = mix(1.0, VOL_BOOST, deepB);
#else
      const float TOP_BOOSTK = 1.0, VOL_BOOSTK = 1.0;
#endif
#if !RAYS_NEW
      const float RAYS_SH = 1.0;
#endif
#if RAYS_NEW
      // v32-realism3 (#37): the same in-volume rays seen down through the surface (godRays.js), along this
      // pixel's own refracted path to the bed; in the sun's shadow and under foam they go, as before.
      float RAYS_SH = 1.0 - smoothstep(4.5, 7.0, H);
      shaftW.a = RAYS_TOP > 0 ? (1.0 - RAYS_SH) * raysTap(tb, 0.0) : 0.0;
      // #78: from the air the volume shafts are not added (RAYS_AIR_K 0, ?raysair=): seen down through the surface they
      // are back scatter, the phase's weakest lobe, and the 34.33 gain (2.5) drew them as white streaks in the water.
      shaftW.a *= step(1e-4, RAYS_AIR_K);
      lin += (1.0 - FrS) * RAYS_AIR_K * RAYS_TINT * shaftW.a * 0.54 * WATER_E * mix(vec3(1.0), uSunC, 0.7) * smoothstep(0.3, 0.9, H)
           * mix(0.3, 1.0, shSurf) * (1.0 - smoothstep(0.05, 0.5, max(dense, resid)));
#endif
      // v32-realism3: over a shallow bed (to 4.5 m, gone by 7 m) the older from-above terms stay as they
      // were: there they are mostly the bed's own caustic seen through a short column (the caustic views
      // at 0.5-4 m are unchanged by the new rays), and the new march takes over as they fade (RAYS_SH).
      // ?rays=old: at every depth, as before.
      if ((deepF * exp(-6.0 * Kd.g) > 0.01 || SHAFT_DBG) && RAYS_SH > 0.001) {
        float bedF = dot(causC, vec3(0.2126, 0.7152, 0.0722)) - 1.0;
        vec4 shaftO = shaftScatter(vWorld, dr, tb, Kd, uCausPix * 2.0, bedF, 1.0, 0.0, H, SHAFT_C_TOP);
#if !RAYS_NEW
        shaftW = shaftO;
#endif
        lin += RAYS_SH * (1.0 - FrS) * body * shaftO.rgb * SHAFT_TOP * deepF * TOP_BOOSTK * mix(vec3(1.0), uSunC, 0.5) * mix(0.3, 1.0, shSurf)
             * (1.0 - smoothstep(0.05, 0.5, max(dense, resid)));
      }
#if SHAFT_VOL
      // v32-realism fix 4: the shafts as single scatter in the volume (shaftVol.js), toward the sun most.
      // #78: the same additive volume term from the air: off with the rays (RAYS_AIR_K, relative to raystop's old 2.5).
      if (RAYS_AIR_K > 0.0 && deepF > 0.01 && RAYS_SH > 0.001) lin += (RAYS_AIR_K / 2.5) * RAYS_SH * (1.0 - FrS) * 0.54 * WATER_E * uSunC * shaftVol(vWorld, dr, tb, Kd, bb, H) * VOL_BOOSTK * mix(0.3, 1.0, shSurf) * (1.0 - smoothstep(0.05, 0.5, max(dense, resid)));
#endif
    }
${hazeOff("sheen") ? "    lin = mix(body, lin, smoothstep(2.5, 3.5, H)); // ?hazedbg=sheen: no Fresnel sky under ~3 m\n" : ""}    // v30.24 item 11 (Michael: the water must take on the sunrise / sunset colour, like the real photo): the warm horizon
    // sky reaches the water as a broad sheen (a rough sea reflects the low sky over a wide band of facets), strongest on
    // facets turned toward the sun and on glancing views; weight uWarm.w is 0 above ~24 deg of sun, so noon is unchanged.
    {
      // the low sky: orange at the horizon, pink a little above it (the colour the reflected rays see)
      vec3 warmC = mix(uWarm.rgb * vec3(0.58, 0.72, 0.83), vec3(0.80, 0.34, 0.42), 0.45 * smoothstep(0.02, 0.4, Rr.y));
      float toSun = max(dot(normalize(vec3(Rr.x, 0.0, Rr.z) + 1e-4), normalize(vec3(L.x, 0.0, L.z) + 1e-4)), 0.0);
      float wk = uWarm.w * ((0.025 + 1.6 * FrS) * (0.5 + 0.9 * toSun * toSun) + 0.3 * pow(toSun, 8.0) * (0.25 + 3.0 * FrS)) * (0.5 + 0.5 * seen);
      lin += warmC * wk;
    }
    // v30.24: the glitter takes the sun's colour (warm path at sunset). v32 (A4, Atlas): foam is
    // rough, so there is no mirror glint on it (the foam itself is drawn below).
${GLINT_OLD ? `    lin += vec3(glintRadiance) * PHYS_GLINT * uGlitM * (1.0 - smoothstep(0.05, 0.5, max(dense, resid)));` : `    // #89: brighter (GLINT_GAIN), and white in its core: the key's warm tint (uGlitM over its own peak) only on the
    // dimmer outer path and sheen; a strong facet goes to white and, past the shoulder below, may clip.
    // The Cox and Munk glint is (lobe peak) x (alignment): glintRadiance = gA x glintQ. Its peak runs ~100x from a high
    // sun seen from above (Fresnel 2%) to a grazing sunset, so the peak is exposed on a saturating curve (GLINT_A0): a
    // camera's sun path is blown out at either. The alignment, raised to GLINT_K, is what keeps the wave structure: only
    // the facets that mirror the body go white, the rest of the lobe falls off instead of a milky sheet.
    {
      float gK = max(max(uGlitM.r, uGlitM.g), max(uGlitM.b, 1e-4));
      float foamK = 1.0 - smoothstep(0.05, 0.5, max(dense, resid));
      float gA = glintRadiance / max(glintQ, 1e-4);
      float gR = ${GLINT_GAIN} * gK * foamK * (1.0 - exp(-gA / ${GLINT_A0})) * pow(glintQ, ${GLINT_K});
      lin += gR * mix(uGlitM / gK, vec3(1.0), smoothstep(${GLINT_CORE0}, ${GLINT_CORE1}, gR));
      // the core is white in display terms too (after the day's dimming, below): the peaks clip
      glWhite = ${GLINT_WMAX} * foamK * smoothstep(${GLINT_W0}, ${GLINT_W1}, gR);
      glWhiteC = mix(vec3(1.0), uGlitM / gK, 0.12);
    }`}
    lin = STORM_SLATE_L(lin); // #43: under the storm sky the water (body, scatter, sheen) goes slate green-grey and darker (0 = unchanged)
    lin *= PHYS_EXPO${SHORE3 ? ` * mix(1.0, ${S3.expo}, bankK)` : ""};
    lin = lin / (1.0 + 0.35 * lin);                   // gentle shoulder
    vec3 water = pow(max(lin, 0.0), vec3(1.0 / 2.2));
    // Shore warmth: the sand albedo through exposure, shoulder and gamma comes out a desaturated grey,
    // while the beach overlay shows the same sand as a display colour. In the first ~0.9 m the water is
    // lifted toward that overlay sand, a little darker and warmer (wet), keeping a share of the water's
    // own colour as a light turquoise wash. Before the foam, so the swash stays white on top.
    {
      float warmK = 1.0;
#ifdef ISLAND_ON
      // Rocky: the dark rock under the first metre would pull this into a brown halo at the cliff foot.
${ROCKY_PAGE ? "      warmK = 0.3;\n" : ""}${REEF_PAGE ? "      // Issue #6: the reef flat's thin water is clear water over sand (its body, above), not lifted toward\n      // dry sand: a little of the lift is kept so the flat still meets the beach face without a seam.\n      warmK = 1.0 - 0.85 * reefFlatK;\n" : ""}#endif
      float warmW = ${SHORE3 ? S3.lift : 0.7} * shoreK * (1.0 - smoothstep(${SHORE3 ? `${S3.lh0}, ${S3.lh1}` : "0.1, 0.9"}, H)) * warmK;
      vec3 sandD = (albShore / SAND_K) * ${SHORE3 ? `mix(vec3(0.86, 0.82, 0.76), vec3(${S3.wet.join(", ")}), bankK)` : SHORE2 ? `mix(vec3(0.86, 0.82, 0.76), vec3(1.0), ${S2.wet} * bankK)` : "vec3(0.86, 0.82, 0.76)"} * mix(0.7, 1.0, shB);
${SHORE_OLD ? "" : `      // v32-realism3 #35: the lifted sand is still seen through the water over it: down and back up the live
      // column (Beer-Lambert per channel on ~2.2 H of path), in display terms (^1/2.2), so a hand-deep film
      // is sand and half a metre already loses red toward turquoise; murky water greens it sooner.
      sandD *= pow(exp(-KdW * (${SHORE_K.path.toFixed(3)} * ${SHORE3 && S3.hmin > 0 ? `mix(H, max(H, ${S3.hmin}), bankK)` : "H"})), vec3(1.0 / ${SHORE2 ? `mix(2.2, ${S2.liftg}, bankK)` : "2.2"}));
      warmW *= 1.0 - smoothstep(0.03, ${SHORE2 ? `mix(0.6, ${S2.lifth}, bankK)` : "0.6"}, H) * ${SHORE_K.liftCut.toFixed(3)};
`}      water = mix(water, sandD, warmW);
    }
    // --- foam (v32: one soft mask, revealed through the lace; Sea of Thieves / Tessendorf 2020) ---
    // The 30 Hz sim (gpuSurface COVER_FS) is the mask: fresh whitewater, residual foam and the
    // crest tip. The detail texture (assets/foam-lace.png: a bubble-raft power diagram, R/G/B/A at
    // several scales) is shown where it beats the mask's threshold m = 1 - F, so as F decays the
    // foam erodes into lace and holes instead of fading as a uniform decal. The detail moves from
    // high-frequency bubble cells (fresh) to a low-frequency blotch-and-streak texture (old).
    vec2 qd = vSea.xy - foamOff;
    float fpM = max(length(dFdx(vWorld)), length(dFdy(vWorld)));
    float eyeD = length(eye - vWorld);
    vec2 dd = length(foamDrift) > 1e-4 ? normalize(foamDrift) : vec2(1.0, 0.0);
    float fFr = clamp(dense / 0.9, 0.0, 1.0), fRe = clamp(resid / 0.9, 0.0, 1.0);
    float Fm = max(fFr, fRe);
    float freshW = clamp(fFr / max(Fm, 1e-3), 0.0, 1.0);   // 1 = still being fed, 0 = residual only
    float oldK = 1.0 - freshW;
    float tip = clamp(freshK / 0.9, 0.0, 1.0);             // the lip while it is still folding
    float age = oldK;
    // v32 wind streaks: one world-locked field, long along the wind and narrow across it. Three
    // octaves (16 x 2.2 m, 7 x 0.8 m, 3 x 0.35 m); each fades to its mean once a pixel can no
    // longer resolve it, so it never shimmers and never scrolls. Old foam lines up along it.
    vec2 qw = vec2(dot(qd, dd), dot(qd, vec2(-dd.y, dd.x)));
    float oSm = 1.0 - smoothstep(0.5, 1.6, fpM), oSf = 1.0 - smoothstep(0.08, 0.3, fpM);
    float strk = 0.5 * valueNoise(vec2(qw.x / 16.0, qw.y / 2.2) + 71.0)
               + 0.3 * mix(0.5, valueNoise(vec2(qw.x / 7.0, qw.y / 0.8) + 77.0), oSm)
               + 0.2 * mix(0.5, valueNoise(vec2(qw.x / 3.0, qw.y / 0.35) + 83.0), oSf);
    // stretched along the wind as the foam ages (accumulated strain, capped)
    float stx = mix(1.0, clamp(0.84 * sqrt(max(jv, 0.36)), 0.78, 0.92), smoothstep(0.4, 0.85, age));
    vec2 qs = vec2(qw.x * stx, qw.y);
    const mat2 R2 = mat2(0.809, 0.588, -0.588, 0.809), R3 = mat2(0.276, -0.961, 0.961, 0.276);
    float o2 = 1.0 - smoothstep(0.03, 0.08, fpM), o3 = 1.0 - smoothstep(0.009, 0.025, fpM);
    vec4 t1 = texture(foamLace, qs / 40.0);
    vec4 t2 = texture(foamLace, R2 * qs / 12.0 + 0.31);
    vec4 t3 = texture(foamLace, R3 * qs / 3.5 + 0.67);
    // fresh: 0.6 m bubble pits (A) and the 0.17 m pits where resolved. The cell walls (G, a
    // sparse connected ridge network) are never a positive term: thresholded they drew a bright
    // Voronoi crackle on the water. They only open faint holes between bubbles (x 0.6 at most),
    // so the raft reads as holey bubbles, not filaments of light. Mean kept at ~0.27.
    float dHi = (0.5 * t2.a + 0.22 * mix(0.4, t3.a, o3)) * (1.0 - 0.4 * t2.g);
    // old: blurred pits (A at mip 2.5-3, blotches, no wall lines), the wind streaks and the 40 m
    // pit field (organic patches), mean as before
    float dLo = 0.3 * (texture(foamLace, qs / 10.0 + 0.43, 3.0).a + texture(foamLace, R2 * qs / 3.0 + 0.11, 2.5).a) + 0.4 * strk + 0.1 * t1.a;
    float detail = mix(clamp((dHi - 0.04) / 0.6, 0.0, 1.0), clamp((dLo - 0.22) / 0.55, 0.0, 1.0), smoothstep(0.2, 0.8, oldK));
    foamDetailG = detail;
    // A1: opacity through the mask. The edge is wider on old foam and where the halo is thin
    // (the rim of a patch, a lone fleck), so no patch has a hard cut-out outline.
    float Fn = pow(Fm, 0.8);
${CRESTFOAM_OLD ? "" : `    // Issue #44: dense fresh foam drove the threshold 1 - Fn to 0, so every crest was one closed white sheet.
    // A broken-foam field (the wind streaks above, long downwind, and a band field long along the crest)
    // scales the fresh mask by 0.55-1.65 (mean ~1.1 before the cap, so the coverage holds) and keeps it under 0.9: the bubble
    // detail always opens holes and streaks, the edges are softer, the folding lip opens where the field is
    // low. Only the near lace path; past the lace (farW) the foam is the mip-averaged coverage, as before.
    float brkB = valueNoise(vec2(qw.x / 2.6, qw.y / 9.0) + 131.0);  // bands along the crest
    float brk = clamp(0.55 * strk + 0.45 * mix(0.5, brkB, oSm), 0.0, 1.0);
    float brkK = freshW * smoothstep(0.25, 0.8, Fm);
${CRESTFOAM_LACE ? `    // #44 (34.35): the streak field (below, with the far foam) shapes the fresh mask here instead: the bubble detail
    // still draws the foam, so the streaks keep their bubbly texture; their gaps take the mask down to 0.35 of itself,
    // their middles up to 1.65 (the field's median splits them, so the mean holds); a whitecap's densest core is left alone.
    float nsf44 = 1.0; // (the island page: 1 - the surf's share, swellFoamSea; the shore's surf keeps its own look)
    vec2 lP = vec2(qw.x / 18.0, qw.y / 1.8);
    float lFp = max(length(dFdx(lP)), length(dFdy(lP)));
    float lW1 = nsf44 * (1.0 - smoothstep(0.25, 0.6, lFp)), lW3 = 1.0 - smoothstep(0.15, 0.4, 5.9 * lFp);
    float lKn = lW1 * smoothstep(0.3, 0.7, freshW * smoothstep(0.1, 0.5, fFr)) * smoothstep(0.1, 0.35, Fn) * (1.0 - smoothstep(0.8, 0.95, Fn));
    float le = 1.0;
    if (lKn > 0.0) le = streak44(qw, lW3);
    float sm = 1.0 - smoothstep(0.4174 - 0.08 - lFp, 0.4174 + 0.08 + lFp, le);
    Fn = mix(Fn, min(Fn * (0.35 + 1.3 * sm), 0.95), lKn);` : `    Fn = mix(Fn, min(Fn * (0.55 + 1.1 * smoothstep(0.25, 0.75, brk)), 0.9), brkK);`}
`}    float mT = 1.0 - Fn;
    float wE = mix(0.05, 0.15, oldK) + 0.1 * (1.0 - smoothstep(0.15, 0.6, halo)) + fwidth(detail)${CRESTFOAM_OLD ? "" : " + 0.08 * brkK"};
    float aN = smoothstep(mT - wE, mT + wE, detail) * smoothstep(0.0, 0.1, Fm);
    aN = max(aN, smoothstep(0.3, 0.8, tip) * smoothstep(0.1, 0.35, detail)${CRESTFOAM_OLD ? "" : " * mix(1.0, smoothstep(0.3, 0.7, brk), brkK)"});  // the folding lip is nearly closed
    // A5: once the lace is sub-pixel or past ~150 m, the foam is the mip-averaged coverage
    // (Dupuy-Bruneton): thresholding a ~uniform detail by 1 - F covers about F of the area,
    // so the far opacity is the coverage at the pixel's footprint, a smooth whitening.
    float lodK = log2(max(fpM * float(kN) / fftL, 1.0));
    vec4 Kf = textureLod(physK, uvK, lodK + 0.5);
    float FmF = clamp(max(Kf.x, Kf.y) / (0.9 * jv), 0.0, 1.0);
#ifdef ISLAND_ON
    FmF *= foamSh;
#endif
    float farW = max(smoothstep(0.35, 1.0, fpM), smoothstep(120.0 * lodScale, 180.0 * lodScale, eyeD));
${CRESTFOAM_OLD ? "" : `    // #44, mid range: the dense far coverage (a solid 0.9 sheet where FmF nears 1) takes the slow octaves of the
    // same streak and crest-band fields, 0.8-1.4 (mean 1.1, the clamp at 1 takes the top back), faded to the plain coverage as the 2.2 m streaks
    // drop under a pixel (fpM 0.6-2 m), so nothing aliases, greys or crawls at distance.
    float fSf = 1.0 - smoothstep(0.6, 2.0, fpM);
    float brkF = mix(0.5, 0.6 * valueNoise(vec2(qw.x / 16.0, qw.y / 2.2) + 71.0) + 0.4 * valueNoise(vec2(qw.x / 2.6, qw.y / 9.0) + 131.0), fSf);
    FmF = FmF * mix(1.0, 0.8 + 0.6 * smoothstep(0.2, 0.8, brkF), smoothstep(0.3, 0.8, FmF));
`}    float fa = clamp(mix(aN, 0.9 * pow(FmF, 0.8), farW), 0.0, 1.0);
${CRESTFOAM_LACE ? `    // #44 (34.35, Michael's call: new shapes, not less foam; review round 2): fresh foam takes streaks instead of a sheet:
    // long downwind, irregular widths, gaps, three scales (18 x 1.8 m, 7 x 0.76 m, 2.7 x 0.3 m while it resolves),
    // warped, cut by a 10 x 3.5 m gap field (streak44). Near, they shape the bubble mask (above). In the mid range, where the
    // far coverage takes over, the coverage is drawn as the streaks at the field's own quantile of it (a cubic fitted
    // to 200k samples, tools/shot/lace-preview2.mjs), so it is a reshape, not a cut; the densest core (over ~0.7-0.9)
    // stays solid. Residual (old, decaying) foam keeps its soft, low-opacity look. Past ~0.6 of a streak's width per
    // pixel the far foam is exactly as before.
    float fr44 = clamp(Kf.x / max(max(Kf.x, Kf.y), 1e-3), 0.0, 1.0);
    float aT = clamp(${PQ("lacefar", 1.1)} * 0.9 * pow(FmF, 0.8) * (0.8 + 0.4 * valueNoise(vec2(qw.x / 30.0, qw.y / 12.0) + 51.0)), 0.0, 0.92);
    float lK = farW * lW1 * smoothstep(0.08, 0.3, aT) * smoothstep(0.3, 0.7, fr44);
    float lIn = 0.0;
    if (lK > 0.0) {
      if (le >= 1.0) le = streak44(qw, lW3);
      float lT = (0.1089 + aT * (0.9518 + aT * (-1.073 + aT * 0.8063))) * smoothstep(0.0, 0.05, aT);
      float lw = 0.06 + lFp;   // a soft edge, wider than a pixel
      float aL = 1.0 - smoothstep(lT - lw, lT + lw, le);
      lIn = smoothstep(0.0, 0.2, lT - le);   // 0 at a streak's edge, 1 in its middle
      aL *= mix(0.7, 1.0, lIn);               // edges a thinner film
      aL = max(aL, smoothstep(0.68, 0.9, aT)); // the whitecap's core stays solid
      fa = mix(fa, aL, lK);
    }
` : ""}    float freshV = mix(freshW * smoothstep(0.1, 0.5, fFr), clamp(Kf.x / max(max(Kf.x, Kf.y), 1e-3), 0.0, 1.0), farW);
    // Lighting: wrap-Lambert on the wave normal plus the foam height bump (B channel), sun and sky.
    float e1 = 1.0 / 1024.0;
    float bh = t2.b, bhx = texture(foamLace, R2 * qs / 12.0 + 0.31 + vec2(e1, 0.0)).b, bhz = texture(foamLace, R2 * qs / 12.0 + 0.31 + vec2(0.0, e1)).b;
    // foam volume: the roller stands ~0.03 U m proud of the surface, older foam is a thin raft
    float rollH = clamp(0.1 * length(foamDrift), 0.2, 0.8);
    float hf = (0.3 * smoothstep(0.1, 0.8, fFr) + 0.15 * smoothstep(0.05, 0.5, fRe)) * rollH + 0.08 * bh * o2;
    vec3 pF = vWorld + vec3(0.0, hf, 0.0);
    vec3 nR = normalize(cross(dFdx(pF), dFdy(pF))); if (nR.y < 0.0) nR = -nR;
    vec3 nF = normalize(mix(n, nR, 0.85) + vec3(bh - bhx, 0.0, bh - bhz) * 3.0 * o2);
    float sunT = clamp(dot(nF, L), 0.0, 1.0);
    vec3 foamC = mix(vec3(0.84, 0.87, 0.89), vec3(0.98, 0.99, 1.0) * mix(vec3(1.0), uSunC, 0.45), 0.55 + 0.45 * sunT);
    foamC = mix(foamC, foamC * (0.55 + 0.9 * uWarm.rgb * vec3(0.58, 0.72, 0.83)), 0.3 * uWarm.w); // a pink/orange cast at sunset
    foamWhiteS = foamC; // #110
    foamC *= 1.0 - 0.22 * t3.a * o3 * freshV;                       // 1-3 cm bubble pits
${CRESTFOAM_OLD ? "" : "    foamC *= 1.0 - 0.1 * brkK * (1.0 - farW) * (1.0 - smoothstep(0.2, 0.7, detail)); // #44: thin foam a little duller, so the sheet has texture\n"}${CRESTFOAM_LACE ? "    foamC *= mix(1.0, (0.88 + 0.12 * lIn) * (0.94 + 0.06 * detail), lK); // #44 streaks: edges a little greyer than their middles\n" : ""}    // A4: foam albedo ~0.45 for aged foam (Koepke 1984 via Dupuy-Bruneton), the active crest
    // brighter (~0.85). foamC above is the lit colour at fresh albedo, in display space.
    foamWhiteG = foamC; // the surf is fresh foam
    float alb = mix(0.45, 0.85, max(freshV, tip));
    foamC *= pow(alb / 0.85, 1.0 / 2.2);
    // A2: white -> turquoise skirt -> deep blue. Thin residual foam shows the bubbly water under
    // it, and the halo tints the water around and between the foam.
    vec3 milkyW = mix(water, vec3(0.60, 0.86, 0.85), 0.6);
    vec3 foamCol = mix(mix(milkyW, foamC, 0.55), foamC, max(freshV, smoothstep(0.5, 0.9, mix(Fm, FmF, farW))));
    vec3 waterB = mix(water, milkyW, 0.4 * halo * (1.0 - fa));
    color = mix(waterB, foamCol, fa);
    glWhite *= 1.0 - clamp(fa, 0.0, 1.0); // #89 foam keeps its own white
    // ?shaftdbg=1: the shared shaft term, raw (the integrated signed focus, before any amplitude, sun,
    // clarity or depth fade): magenta for a gathered beam, green between beams, on black.
    if (SHAFT_DBG) color = vec3(max(shaftW.a, 0.0), max(-shaftW.a, 0.0) * 0.6, max(shaftW.a, 0.0));
    if (RAYS_DBG) color = vec3(sqrt(clamp(2.0 * shaftW.a, 0.0, 1.0)));
    if (FOAM_DEBUG) color = vec3(clamp(max(dense, 0.6 * resid), 0.0, 1.0));
    // 3 = (dW young strands, Sd.r old strands, fpM / 2 m)
    if (SAND_DBG2) color = texture(sceneTex, gl_FragCoord.xy / vec2(textureSize(sceneTex, 0))).rgb;
  }
`;
// The foam turned to face the shore (fftView.js, SHORE_ROT_GLSL). vRot is the weight of the
// shore-facing read at this pixel; the foam coverage and the wind-streak field are read through
// the same smooth map of the sea round the island as the chop (shoreWrap, shoreWaves.js) and
// cross-faded with the unturned read by it. At weight 0 (away from the island, or seen at a
// grazing angle) nothing changes and nothing more is fetched. Same samplers (physK), other
// coordinates.
const SHORE_FRAG_DECL = SHORE_ROT ? `in float vRot;
uniform vec2 uShoreC;
uniform vec2 uShoreWind;
${SHORE_WRAP_GLSL}
float shoreStrk(vec2 qd, vec2 dd, float oSm, float oSf) {
  vec2 qw = vec2(dot(qd, dd), dot(qd, vec2(-dd.y, dd.x)));
  return 0.5 * valueNoise(vec2(qw.x / 16.0, qw.y / 2.2) + 71.0)
       + 0.3 * mix(0.5, valueNoise(vec2(qw.x / 7.0, qw.y / 0.8) + 77.0), oSm)
       + 0.2 * mix(0.5, valueNoise(vec2(qw.x / 3.0, qw.y / 0.35) + 83.0), oSf);
}
` : "";
function shoreRotSea(src) {
  if (!SHORE_ROT) return src;
  const swap = (a, b) => { if (!src.includes(a)) throw new Error("shore foam turn: the sea shader changed under it"); src = src.replace(a, b); };
  const L = `${SHORE_WRAP_L.toFixed(4)} * fftL`;
  // the coverage, near (the cubic read stays the unturned read; the turned one is one bilinear tap,
  // two across the cut straight downwind)
  swap("    float J = mix(mix(JAT(ivec2(0,0)), JAT(ivec2(1,0)), kf.x), mix(JAT(ivec2(0,1)), JAT(ivec2(1,1)), kf.x), kf.y);",
    `    float J = mix(mix(JAT(ivec2(0,0)), JAT(ivec2(1,0)), kf.x), mix(JAT(ivec2(0,1)), JAT(ivec2(1,1)), kf.x), kf.y);
    bool rotOn = vRot > 4e-3;
    float seamR = 0.0;
    vec2 uRA = vec2(0.0), uRB = vec2(0.0);
    if (rotOn) {
      vec2 rcR; float scR, seamX;
      uRA = ((shoreWrap(pw, uShoreC, uShoreWind, ${L}, 0.0, rcR, scR, seamR) + 0.5 * fftL) / spK * rK + 0.5) / float(kN);
      if (seamR > 0.0) uRB = ((shoreWrap(pw, uShoreC, uShoreWind, ${L}, 1.0, rcR, scR, seamX) + 0.5 * fftL) / spK * rK + 0.5) / float(kN);
      // past 180 m the foam is the far coverage alone (below): the near read is not looked at
      if (length(eye - vWorld) < 180.0) {
        vec4 KT = textureLod(physK, uRA, 0.0);
        if (seamR > 0.0) KT = mix(KT, textureLod(physK, uRB, 0.0), seamR);
        K = mix(K, KT, vRot);
      }
    }`);
  // the wind streaks old foam lines up along
  swap("               + 0.2 * mix(0.5, valueNoise(vec2(qw.x / 3.0, qw.y / 0.35) + 83.0), oSf);",
    `               + 0.2 * mix(0.5, valueNoise(vec2(qw.x / 3.0, qw.y / 0.35) + 83.0), oSf);
    if (rotOn && oSm + oSf > 0.0) {
      vec2 rcS; float scS, seamS, seamX;
      float sT = shoreStrk(shoreWrap(vSea.xy, uShoreC, uShoreWind, ${L}, 0.0, rcS, scS, seamS) - foamOff, dd, oSm, oSf);
      if (seamS > 0.0) sT = mix(sT, shoreStrk(shoreWrap(vSea.xy, uShoreC, uShoreWind, ${L}, 1.0, rcS, scS, seamX) - foamOff, dd, oSm, oSf), seamS);
      strk = mix(strk, sT, vRot);
    }`);
  // the coverage, far (the mip the pixel's footprint asks for)
  swap("    vec4 Kf = textureLod(physK, uvK, lodK + 0.5);",
    `    vec4 Kf = textureLod(physK, uvK, lodK + 0.5);
    if (rotOn && (fpM > 0.35 || eyeD > 120.0)) {
      vec4 KfT = textureLod(physK, uRA, lodK + 0.5);
      if (seamR > 0.0) KfT = mix(KfT, textureLod(physK, uRB, lodK + 0.5), seamR);
      Kf = mix(Kf, KfT, vRot);
    }`);
  return src;
}
// The island's surf (fftView.js, vSwB and vSwS). The open sea's foam knows nothing of the island and
// is faded out over its shallows (foamSh); this is the foam the island makes itself. It has two
// sources, joined where the solver's water takes over from the baked sea, in about a metre of water:
//  - Outside, the baked sea: the swell, the wind sea's longer waves and its chop. Where the wave
//    passing a point is higher than SWELL_BREAK (0.78, Miche) of the still depth there, it
//    breaks: a roller along the crest, in long sections that are not the same from one wave to
//    the next (surfLine). (On the beach the swell is broken down in the bake itself, so its own
//    line breaks where the bake has it breaking: on the sandbar, not in the trough behind it.) On the beach the swell's runs on past the bake's end (a third of a metre
//    of water) to the swash; on the reef it stops where the solver's water takes the flat over.
//  - Inside, over the reef flat and the beach face, the solver's own water: the roller is the face
//    of a bore (the surface falling steeply toward the shore), read from the solver in the vertex
//    stage. This is foam on the water that is drawn there, whatever made the bore: the swell, or
//    the wind sea's shore waves, so the lee shore has the small surf of what reaches it.
// Behind a roller comes a second or two of whitewater and thin foam,
// eaten into streaks and holes as it thins; the roller is lit as a lumpy ridge. All of it is drawn
// through the same lace, light and bubble skirt as the sea's own foam and is not touched by the
// open-sea fade. Nothing outside the breaking water pays for it. Island on only; no sampler.
// ?surfdbg=1..5: the island surf on the water instead of the shaded sea (compiled out otherwise).
// 1: roller, whitewater just behind it, thin foam behind that (r, g, b). 2: which lines drew it: the
// swell's own (r), the waves riding on it (g), the wind sea and its chop (b). 3: how far past breaking
// each train is, over / 3: the swell (r; on the beach island its breaking, bk.x, 0 to 1), the wind
// sea (g), its chop (b).
// 4: the sea as drawn but with none of the island's surf (what else paints white). 5: the water's own
// whites: the foam's opacity (r), the sky mirrored at grazing facets (g, Fresnel x sky seen), the sun's
// glint (b).
// ?circdbg=1..7 (v32-circle diagnosis; compiled out otherwise): why the island's surf ends on a circle.
// 1: the still depth, a colour ramp (0 m white-cyan, 2 m green, 6 m yellow, 20 m red, 60 m+ blue) with black
// contours at 2 m (uDLo), 6 m (uDHi) and every 10 m. 2: the drawn solver's weight (fftView.js, sweEdge r,
// sweWgt g, the depth weight 1 - tS b). 3: the baked trains' envelopes over this view's scale: swell (r,
// |vSwB| / 3 m), the wind sea's longer bands (g, |vWsB| / 3 m), its chop (b, |vWcB| / 1.5 m). 4: the surf
// gate (brk) by its two halves: depth-limited (r), steepness eSw k > 0.2 (g); the solver's bore gate (b).
// 5: which train passes the steepness half alone: swell (r), wind sea (g), chop (b), each e k / 0.2 / 2.
// 6: the gate's steepness inputs: the swell's mean k / 0.1 (r), eSw / 3 m (g), the wind sea's or chop's k (b).
// 7: still depth at least 25.99 m (r: the 250 m sea's 26 m shelf), the chop's (g) and wind sea's (b) envelope x 10.
// 8 (#41): the surf's energy weight gSurfE / 2 (r), the incidence weight (g), the island whitecaps (b).
const CIRC_DBG = SHORE_ON ? Math.max(0, Math.min(8, Math.round(Number(PHYS_Q.get("circdbg")) || 0))) : 0;
// The surf gate's steepness half (#41): each train's own envelope times its own k (the wind sea's and
// its chop's 1.3 times over, as they break), the largest of the three. ?surfgate=old: the largest
// envelope (the swell's, as a rule) times the largest k (the chop's), which passed wherever any chop
// was baked at all, out to the wind bake's edge on the fade-depth contour.
const SURFGATE_STEEP = PHYS_Q.get("surfgate") === "old" ? "eSw * max(vSwB.z, max(vWsB.z, vWcB.z))"
  : "max(length(vSwB.xy) * vSwB.z, 1.3 * max(length(vWsB.xy) * vWsB.z, length(vWcB.xy) * vWcB.z))";
// Island whitecaps and the surf's energy (#41). Seaward of the break line the baked swell and wind sea
// throw whitecaps of their own, on their crests, in patches, fading out over the depth (isWF, isWO), and
// the open sea's whitecaps fade out on the same noisy contour (foamSh) instead of at 2 to 7 m of water.
// The surf's saturation, how much of each crest breaks, how far out it starts and how long its trail
// lasts all follow the bake's energy flux (A^2 cg, against the open sea's) and the angle the waves meet
// the slope at (gSurfE): a broad heavy band on the side the waves come from, thin at the sides, quiet in
// the lee. ?islefoam=old: neither.
const ISLE_FOAM = SHORE_ON && PHYS_Q.get("islefoam") !== "old";
const SURF_DBG = SHORE_ON ? Math.max(0, Math.min(5, Math.round(Number(PHYS_Q.get("surfdbg")) || 0))) : 0;
// The beach page's swell surf breaks where the bake has the swell breaking (surfLine, bk).
const BEACH_SURF = SHORE_ON && ISLAND_PAGE_TYPE === "beach";
// #4 (34.35): the inner surf's strength on the beach (1); ?innersurf=0 turns it off (the 34.33 beach).
const INNER_SURF = BEACH_SURF ? Math.max(0, Number(PHYS_Q.get("innersurf") ?? 1)) : 0;
// #5 (34.35): ?ride=0 takes the wind sea's ride on the swell out of the sea's drawing (height, slopes, whitecaps), for an
// on/off comparison; ?ride=old is the 34.33 ride.
const RIDE_OFF = PHYS_Q.get("ride") === "0", RIDE_OLD = PHYS_Q.get("ride") === "old";
const RIDE_SH = Math.max(0, Number(PHYS_Q.get("rideshallow") ?? 1)).toFixed(3); // #5: the shallows' short wind sea (1)
// #50 the bar's whitewater (sbB) and the thin old foam round it stood wherever the swell's rms envelope is over
// 0.43 of the depth, whatever the phase: on the beach face that is every metre under ~0.6 m, so a 0.4 m swell
// in a light breeze drew a static white ring right round the island, lee and all. Now only a surf that is
// really running (the open sea's Hs times the local energy and incidence, gSurfE) keeps foam standing between
// crests; under it the foam comes in behind each crest and goes again, fainter and shorter, scaled to the
// height. ?barfoam=old: as before.
const BAR_OLD = PHYS_Q.get("barfoam") === "old";
// 0.10 #95/#96 (Michael: "hard stop lines", "a foam-free moat", "a permanent ring"): the beach's surf foam is born where a
// wave breaks and is carried in with it, fading softly and in clumps, over the bar's trough too, on into the inner surf
// and the swash. Each wave breaks by its own height (a set of bigger waves every ~7, and one wave to the next drawn
// afresh), so the outer bar's ring comes and goes with the waves and the sets instead of standing; no hard 0.43 gate,
// no straight seam where the two arrivals' wave counts met. ?surffoam=old: the 0.9.2 surf foam.
const SURF10 = BEACH_SURF && PHYS_Q.get("surffoam") !== "old";
// ?seamdbg=1..11 (beach page only; compiled out otherwise): the boundaries under the surf, tinted.
// 1: the foam's near (r) and far (b) path, farW, and the pixel footprint fpM / 1 m (g). 2: the tile
// mesh: a vertex off the 2-cell lattice (r: a full-density or refined chunk shows a weave, a half-density
// one none), the thinning morph mt (g), the 16 x 16 chunk checker (b). 3: the FFT tile's edge fade vSea.w
// (r), the pixel lod / 8 (g). 4: vShW (r), the bake's Hs / 0.78 d (g), its
// breaking bk.x (b). 5: the shore bake's bilinear cell checker (r), bk.x (g), the swell's wave count,
// fract (b). 6: the surf's fresh (r) and old (g) mask and the foam's final opacity (b). 7: the swell's
// wave count (surfCount): the share of its weight lost where the count and the drawn phase part (r), which
// wave, odd or even (g), where on it (b). 8: the standing whitewater: the time since the last crest,
// fract(uQ - 0.5) (r), sbB (g), its old-foam floor (b). 9: the far band: the pixel footprint fpM (r), the
// flat-sea footprint its noise now scales with (g), that noise (b). 10: the lace: its threshold mT (r), the
// lace detail it is cut against (g), the foam's final opacity (b). 11: raw inputs: which arrival the
// swell's wave count took in the vertex stage (r), the shore bake's bilinear cell checker (g), the raw
// polar angle round the island, 0 to 1 (b: its cut is the line out from the island's middle on -x).
const SEAM_DBG = BEACH_SURF ? Math.max(0, Math.min(11, Math.round(Number(PHYS_Q.get("seamdbg")) || 0))) : 0;
// #7 (34.35) The island's wind shadow. Downwind of the land the wind blows over a short fetch from the lee
// shore, so the wind sea there is younger: lower and shorter, with few whitecaps, filling in again downwind and
// in from the sides. leeCalm: 1 in the open, down to 0.3 behind the island. The land is taken as its
// waterline circle (uIslandC, uIsC.w) and the shelter's sides are soft and wander (noise), so it is a lee and
// not a wedge; it turns with the wind (uLeeW, the wind's heading). The swell and the shore bake's trains are
// left alone (they have their own diffracted shadow, shoreBake.js); only the wind sea's own slopes (the FFT's,
// the ripple patches') and the whitecaps are calmed here; the shore bake's wind-sea trains in fftView.js (shoreMod).
// ?lee=0 turns it off, ?lee=<k> scales the calm. (leeCalm: fftView.js, LEE_FN_GLSL.)
const LEE_GLSL = LEE_K > 0 ? LEE_FN_GLSL : "";
const SWELL_FRAG_DECL = SHORE_ON ? `${BEACH_SURF ? "in float vSwR; // the swell's rms envelope, m (fftView.js)\nin float vShW; // the FFT sea's weight here over the shallows (fftView.js, shoreFade)\nuniform float uGridMss; // the FFT sea's resolved mean square slope (roughness.js, grid)\n" : ""}${SEAM_DBG ? "in vec4 vSeamDbg; // (?seamdbg: fftView.js)\n" : ""}in vec3 vSwB;
in vec3 vWsB;
in vec3 vWcB;
in vec3 vSwU;
in vec3 vSwS;
uniform float uSwellT; // the swell's period, s
uniform float uWindT;  // the wind sea's peak period, s
uniform float uChopT;  // its shortest band's, s
uniform highp vec3 uSurfN; // how many waves of each of the three have gone by (time / period)
uniform highp float uSwMod; // the wind sea's lift per metre of swell (shoreWaves.js, swMod)
uniform vec2 uSurfA0; // the open sea's swell (x) and wind sea (y) amplitude, m, as the bake's trains carry them (#41)
float gSurfE = 1.0; // the surf's energy and incidence weight here (#41, swellFoamSea; 1 = as before)
// One train of waves (the swell, the wind sea's longer bands, or its short chop) breaking on the
// baked sea. B: its height here and the same a quarter cycle on, m, and its wavenumber, rad/m
// (fftView.js, vSwB). T: its period, s. d: the still depth, m. w: the baked sea's share of the
// surf here. lift: what the wave rides on, m: the other trains' height here now. It is the whole
// sea's height that the depth has to carry, so a wave breaks first where it meets a crest of the
// others, and holds off in their troughs.
// A surf zone: not a line, and not a sheet. A wave starts to break where it is higher than
// SWELL_BREAK (0.78) of the depth, or steeper than a wave can stand (a k over 0.3). "sat" is how
// far past that the water is, 0 at the first break and 1 where the unbroken wave would have been
// 2.4 times too high. A breaking crest is one roller along its face, a metre to two and a half
// thick (thinner in under a metre of water), standing a twentieth of a wave ahead of the crest,
// with its back torn into whitewater and a few metres of thin foam behind that. It is broken only
// where that wave is not breaking: at the first break about half of the crest goes, in sections
// twenty or so metres long with frayed, tapering ends; further in and in shallower water nearly
// all of it, and the roller is thicker. (It used to be cut into 4 to 7 m pieces with a gap at
// each end of every one, which read as a dashed line, not as surf.)
// The train's own wave, and the shorter ones riding on it, of a half and a third its length, each
// make a line of surf. Shallow water carries them all at one speed, so they hold their places on
// the long wave. They are lower, so they break further in: the nearer the shore, the more lines
// of surf there are. A crest that is breaking claims the few metres round it (clm): a lesser line
// does not break there too. (Without that the shorter waves, which stand a few metres behind the
// long wave's crest, and the wind sea broke beside every swell crest in stretches of their own,
// and the crest was lost in a field of dashes.)
// The roller is measured in metres behind a line of constant phase, the same line at every
// depth. (It used to slide from the crest to the toe as the zone saturated, a quarter of a wave
// across the zone. Over a zone 25 m wide that is as fast as the phase itself runs, so the line
// stood still and the "roller" covered the whole zone at once: a white sheet.)
// Which sections of a crest go is drawn afresh for every wave. U counts the train's waves as
// they come in (surfCount), so each wave has a number, and the number picks its own pattern. No
// place on the bed breaks wave after wave. The pattern is laid along the crest alone (pol.x:
// metres round the island), not across it, so a section stays on its crest as it runs in and
// only grows. (A pattern that also came and went along the run cut a crest that meets the shore
// at a slant into pieces that lined up along the breaking band, a staircase, not one crest.)
// One line of surf: the train's own wave (fh 1) or a shorter one riding on it. T4: g (the train's
// weight here), its phase in cycles, its length in m, its speed in m/s. eh: this wave's envelope, m.
// lh: what it rides on, m. sd: the line's own draw, the length of its sections along the crest, m,
// and how much less of its crest goes than of the swell's. clm: how far a crest already drawn here
// claims this water (0 to 1).${BEACH_SURF ? `
// bk (the beach's swell line; x under 0 for every other line): x how far into breaking the swell is
// here, 0 to 1, y its envelope here over its rms. On the beach the bake breaks the swell down to what
// the depth holds (shoreBake.js, BEACH_BREAK): its Hs is at most 0.78 of the depth, and about 0.42 of
// it where it has stopped breaking. Read against the 0.78 per wave as below, that is never past it
// (the swell would break nowhere); read against the old uncapped bake it was 2.5 times past it on the
// 250 m sea's sandbar, every term here saturated at 1 and the surf was drawn as opaque white sheets
// with none of the foam's texture. So the swell breaks where the bake has it breaking: x rises from
// an Hs of 0.43 of the depth to 0.55 (BEACH_BREAK.on is 0.6; the stable 0.42 does not break). Where it is, most of each crest goes (the
// sections' threshold drops by 0.45, and no 9 m noise decides it), save where the two arrivals'
// crests cancel (y under 0.05 to 0.35); how hard (sat) is 0.6 at most, so the roller stays a metre or
// two thick; and its whitewater lasts 3 s behind it, not 1.3. (The bar is a ring 10 to 15 m deep
// across and the swell's crests are 40 m apart and nearly straight: at any one time a crest crosses
// it in short arcs only, and the rollers alone left a few isolated pieces on it.)` : ""}
${BEACH_SURF ? `
// (Beach.) The along-crest pattern's noise, periodic in s with a whole period P. pol.x, metres round the
// island, is the angle from atan and jumps by the whole way round across the line straight out from
// the island's middle on its -x side (atan's cut, angle +-pi). Read through the 37 degree turned
// valueNoise the sections, the roller's edge and its width all changed there at once: a straight seam
// across the 1000 m sea's outer bar, which lies on that line. Here each of the four reads is scaled to
// a whole number of cells round the island (within half a cell of its old scale) and its lattice wraps
// after that many, so the pattern meets itself at the cut. The second lattice axis (which wave, which
// line) is as before.
// The share of a breaking crest's whitewater left a part phC of a wave after it went by (0 to 1 of a
// wave; e-folding tau waves): exp(-phC / tau), as it was, save that it rises to it over the first 2%
// (under the roller) from what is left a whole wave on, exp(-1 / tau), so it is continuous across the
// crest line, where phC wraps from 1 to 0.
${SURF10 ? `// (#95) this pixel's swell Hs over the depth (the bake's, read in surfLine's caller), and each wave's own
// height over the rms: about 0.72 to 1.22, a set of larger waves every 7 or so and each wave drawn afresh.
float gBkR = 0.0, gBk1 = 1.0;
float waveF(float lb) {
  return 0.72 + 0.5 * (0.55 * hash(vec2(mod(lb, 61.0), 5.3)) + 0.45 * (0.5 + 0.5 * sin(0.8975979 * lb + 1.3)));
}
` : ""}float surfAfter(float phC, float tau) {
  float e1 = exp(-1.0 / tau);
  return e1 + smoothstep(0.0, 0.02, phC) * (exp(-phC / tau) - e1);
}
float crestNoise(float s, float y, float P) {
  vec2 i = floor(vec2(s, y)), f = vec2(s, y) - i, u = f * f * (3.0 - 2.0 * f);
  float i0 = i.x - P * floor((i.x + 0.5) / P); // (a whole lattice index 0 to P - 1, exactly: no mod on a rounded quotient)
  float i1 = i0 + 1.0 > P - 0.5 ? 0.0 : i0 + 1.0;
  return mix(mix(hash(vec2(i0, i.y)), hash(vec2(i1, i.y)), u.x), mix(hash(vec2(i0, i.y + 1.0)), hash(vec2(i1, i.y + 1.0)), u.x), u.y);
}
// (Beach.) The swell's own line over the bar (surfLine with bk; fh 1): its roller and the whitewater
// behind it, for this wave and for the one before it. The straight seam the 1000 m sea's outer bar showed
// (reviewed on 6c41df8) was not a tile, page or bake boundary: it moved with the waves. It was the bore
// front, the crest line where this wave's fresh whitewater met what the last one had left. Behind it the
// thick whitewater (near) ran up to 0.85; ahead of it the last wave's had been cut off at the middle of
// the trough between them (where the count passes from one wave to the next), so ahead of the roller
// there was only the bar's thin standing floor; and the 13 s swell's crests are nearly straight across
// the bar, so it was a straight cut 40 m and more long. Here the last wave's whitewater runs on, decaying,
// up to this wave's roller: near over 3 s as before, the thin old foam (far) over 8 s, so the thinnest the
// last wave's foam gets, just ahead of the next roller, is about a fifth of its far, over the bar's
// standing floor. The two meet exactly where the count passes from one wave to the next: there the last
// wave is the same wave, at the same distance behind its roller, read through the same noise. The front
// itself is scalloped harder (the 2.5 m and 1 to 3 m clumps push it 0.9 and 0.45 m either way, not 0.55
// and 0.15) and its crest meanders (surfMeander), so it is a lumpy roller line, not a ruled one.
void surfBar(vec4 T4, float gU, float lab, float zn, float th, float sat, float d, vec2 pol, vec3 sd, float nA, float nB, float tex, inout float roll, inout float near, inout float far) {
  float cA = max(6.2831853 * 1.4 * uIsC.w, 1.0);
  for (int k = 0; k < 2; k += 1) { // 0: this wave, 1: the one before it
    float lb = lab - float(k);
    float wv = mod(lb, 61.0), ofs = 61.0 * fract(lb * 0.618034 + sd.x);
    float pS = max(floor(cA / (sd.y * (0.85 + 0.3 * hash(vec2(wv, 17.0 * sd.x)))) + 0.5), 1.0);
    vec4 pP = max(floor(vec4(1.0, 3.3, 1.7, 2.3) * pS + 0.5), 1.0);
    vec4 sP = pol.x * pP / cA;
    float mk = 0.68 * crestNoise(sP.x + ofs, 7.0 * sd.x + 3.1 * wv, pP.x) + 0.32 * crestNoise(sP.y - ofs, 11.0 + 5.0 * sd.x + 1.3 * wv, pP.y);
    float m = smoothstep(th - 0.05, th + 0.2, mk);${SURF10 ? `
    // (#95) this wave's own: its whitewater (memK) where its height reaches a quarter of the depth, its roller
    // (brkK) where it is really breaking; zn came in at the most any wave here could (bk.x)
    float rK = gBkR * waveF(lb), memK = smoothstep(0.26, 0.5, rK), brkK = smoothstep(0.43, 0.58, rK);
    float q = m * zn * memK / max(gBk1, 1e-3);` : `
    float q = m * zn;`}
    if (q < 0.002) continue;
    float x = (gU - lb - 0.5) * T4.z + 1.8 * (nB - 0.5) + 0.9 * (tex - 0.5) + 1.2 * (crestNoise(sP.z - ofs, 3.0 + wv, pP.z) - 0.5);
    float front = min(1.0, 2.0 * q) * smoothstep(-0.3, 0.0, x);
    float wR = (1.3 + 1.2 * sat) * (0.75 + 0.5 * nA) * (0.1 + 0.9 * smoothstep(0.0, 0.8, q)) * clamp(sqrt(d / 0.8), 0.6, 1.0)
             * (0.55 + 0.9 * crestNoise(sP.w + ofs, 19.0 + 2.0 * wv, pP.w));
    if (k == 0) roll = max(roll, front${SURF10 ? " * brkK" : ""} * (1.0 - smoothstep(0.3 * wR, wR, x - 0.9 * wR * (tex - 0.5))));
    float xa = max(x - 0.5 * wR, 0.0);
    float dk = exp(-xa / (3.0 * T4.w)), dkF = exp(-xa / (8.0 * T4.w));
    near = max(near, front * smoothstep(0.05, 0.4, m - 0.35 * (1.0 - dk)) * (0.85 + 0.15 * sat) * dk * sqrt(dk));
    far = max(far, front * smoothstep(0.05, 0.4, m - 0.35 * (1.0 - dkF)) * (0.3 + 0.4 * sat) * dkF);
  }
}
// (Beach.) The swell's crest phase pushed on or held back along the crest, by up to 0.07 of a wave, by a
// noise 25 m and 10 m across round the island and 18 m and 7.5 m across outward: periodic round it
// (crestNoise), so no new cut. The swell's breaking lines and the bar's standing whitewater all read the
// crest through it, so the bore front meanders as a whole; the drawn swell is not moved.
float surfMeander(vec2 pol) {
  float cA = max(6.2831853 * 1.4 * uIsC.w, 1.0), t = pol.x / cA;
  float p1 = max(floor(cA / 25.0 + 0.5), 1.0), p2 = max(floor(cA / 10.0 + 0.5), 1.0);
  return 0.14 * (0.7 * crestNoise(t * p1 + 5.0, pol.y / 18.0 + 3.0, p1) + 0.3 * crestNoise(t * p2 + 9.0, pol.y / 7.5 + 11.0, p2) - 0.5);
}
` : ""}void surfLine(vec4 T4, float U, float eh, float kh, float lh, float fh, float d, vec2 pol, vec3 sd, float nA, float nB, float tex, ${BEACH_SURF ? "vec2 bk, " : ""}inout float clm, inout float roll, inout float near, inout float far) {
  float over = max((2.0 * eh + lh) / (${SWELL_BREAK.toFixed(3)} * d), eh * kh / 0.3)${ISLE_FOAM ? " * (0.9 + 0.25 * smoothstep(0.3, 2.0, gSurfE))" : ""};${BEACH_SURF ? `
  bool bQ = bk.x >= 0.0;
  if (bQ) over = bk.x > 0.002 ? 0.7 + bk.x : 0.0;` : ""}
  if (T4.x < 0.004 || over < 0.7) return; // not breaking here: nothing to work out
  float sat = ${BEACH_SURF ? "bQ ? 0.6 * bk.x * smoothstep(0.6, 1.6, bk.y) : " : ""}smoothstep(1.0, 2.4, over${ISLE_FOAM ? " * mix(0.75, 1.35, smoothstep(0.2, 2.0, gSurfE))" : ""});
  float gU = fh * U + 0.37 * (fh - 1.0);
  float lab = floor(gU);
  // Which of this crest breaks: a pattern along the crest drawn afresh for each wave, sections of
  // about sd.y (two or three times as long as they are apart at the first break), with their ends
  // frayed by a finer one. It is laid along the crest alone, not across it, so a crest breaks the
  // same way wherever it is on its run in: what changes as it runs in is only how much of it goes
  // (more, the further past breaking the water is), so a section grows along its crest from where
  // it first went.
  float wv = mod(lab, 61.0), ofs = 61.0 * fract(lab * 0.618034 + sd.x);
${BEACH_SURF ? `  // (the four along-crest reads, each a whole number of cells round the island: crestNoise)
  float cA = max(6.2831853 * 1.4 * uIsC.w, 1.0); // pol.x the whole way round, m
  float pS = max(floor(cA / (sd.y * (0.85 + 0.3 * hash(vec2(wv, 17.0 * sd.x)))) + 0.5), 1.0);
  vec4 pP = max(floor(vec4(1.0, 3.3, 1.7, 2.3) * pS + 0.5), 1.0);
  vec4 sP = pol.x * pP / cA;
  float mk = 0.68 * crestNoise(sP.x + ofs, 7.0 * sd.x + 3.1 * wv, pP.x) + 0.32 * crestNoise(sP.y - ofs, 11.0 + 5.0 * sd.x + 1.3 * wv, pP.y);` : `  float sA = pol.x / (sd.y * (0.85 + 0.3 * hash(vec2(wv, 17.0 * sd.x))));
  float mk = 0.68 * valueNoise(vec2(sA + ofs, 7.0 * sd.x + 3.1 * wv)) + 0.32 * valueNoise(vec2(3.3 * sA - ofs, 11.0 + 5.0 * sd.x + 1.3 * wv));`}
  float th = 0.6 + sd.z - 0.36 * sat - 0.1 * (1.0 - smoothstep(0.6, 2.5, d)) - 0.1 * (1.0 - uIsC.x)${ISLE_FOAM ? " - 0.14 * (smoothstep(0.2, 2.0, gSurfE) - 0.4)" : ""}${BEACH_SURF ? " - (bQ ? 0.45 * bk.x : 0.0)" : ""};
  float m = smoothstep(th - 0.05, th + 0.2, mk);
  float zn = T4.x * ${BEACH_SURF ? "(bQ ? bk.x * smoothstep(0.05, 0.35, bk.y) : smoothstep(0.85, 1.5, over * (0.85 + 0.3 * nA)))" : "smoothstep(0.85, 1.5, over * (0.85 + 0.3 * nA))"} * smoothstep(0.04, 0.14, eh);
  // (a breaking crest claims from a few metres ahead of it to six behind, or a third of its own
  // wave if that is less)
  float xc = (gU - lab - 0.5) * T4.z / fh;
  float cl = clm;
  clm = max(clm, zn * (1.0 - smoothstep(0.6, 1.0, abs(xc - 1.0) / min(6.0, 0.3 * T4.z / fh))));
  float q = (1.0 - cl) * m * zn; // (zn: a wave of a few centimetres makes no surf, however thin the water)${BEACH_SURF ? `
  if (bQ) { surfBar(T4, gU, lab, (1.0 - cl) * zn, th, sat, d, pol, sd, nA, nB, tex, roll, near, far); return; }` : ""}
  if (q < 0.002) return;
  // metres behind the roller's leading edge (under 0: ahead of it). The clumps push the edge on
  // or hold it back by half a metre, so it is scalloped, and the crest's own wobble (which rides
  // with it) by as much again; less than the phase runs, so it is still one line.
  float x = xc + 1.1 * (nB - 0.5) + 0.3 * (tex - 0.5) + 1.2 * (${BEACH_SURF ? "crestNoise(sP.z - ofs, 3.0 + wv, pP.z)" : "valueNoise(vec2(1.7 * sA - ofs, 3.0 + wv))"} - 0.5);
  float front = min(1.0, ${BEACH_SURF ? "(bQ ? 2.0 : 1.5)" : "1.5"} * q) * smoothstep(-0.3, 0.0, x);
  // the roller: a metre or two thick, thicker and thinner along the crest from wave to wave,
  // thinner toward wherever it ends (the section's frayed end, or where the wave is not
  // breaking yet, or a crest's claim), so it tapers to a point, and in thin water
  float wR = (1.3 + 1.2 * sat) * (0.75 + 0.5 * nA) * (fh > 1.5 ? 0.75 : 1.0) * (0.1 + 0.9 * smoothstep(0.0, 0.8, q)) * clamp(sqrt(d / 0.8), 0.6, 1.0)
           * (0.55 + 0.9 * ${BEACH_SURF ? "crestNoise(sP.w + ofs, 19.0 + 2.0 * wv, pP.w)" : "valueNoise(vec2(2.3 * sA + ofs, 19.0 + 2.0 * wv))"});
  // (its back is torn: the whitewater pours off it in clumps)
  roll = max(roll, front * (1.0 - smoothstep(0.3 * wR, wR, x - 0.9 * wR * (tex - 0.5))));
  float dk = exp(-max(x - 0.5 * wR, 0.0) / (${BEACH_SURF ? "(bQ ? 3.0 : 1.3)" : "1.3"} * T4.w${ISLE_FOAM ? " * (0.7 + smoothstep(0.2, 2.0, gSurfE))" : ""})); // 1.3 s since the roller went by; to the power 1.5, 0.9 s${BEACH_SURF ? " (the beach's swell: 3 s)" : ""}
  // (the foam left behind narrows from the section's ends as it falls back from the roller)
  float tp = smoothstep(0.05, 0.4, m - 0.35 * (1.0 - dk));
  near = max(near, front * tp * (0.85 + 0.15 * sat) * dk * sqrt(dk));
  far = max(far, front * tp * (0.3 + 0.4 * sat) * dk${ISLE_FOAM ? " * (0.8 + 0.5 * smoothstep(0.2, 2.0, gSurfE))" : ""});
}
// A train's phase counted on from wave to wave, in whole waves: the whole number is which wave
// this is, the rest where on it. y: the phase as the sea draws it here, known only within its
// own wave (surfTrain). est: the count as the bake's own phase and the time give it (vSwU,
// uSurfN), which is right to within a part of a wave. Where the two are half a wave apart there
// is no telling which wave this is, and no surf is drawn on that seam (g, the train's weight).
float surfCount(float y, float est, inout float g) {
  float n = floor(est - y + 0.5);
  g *= 1.0 - smoothstep(0.36, 0.48, abs(est - y - n));
  return n + y;
}
// A train's weight here, phase (cycles), length (m) and speed (m/s).
// The surf needs the phase to run on at about the rate of a wave of this period in this depth
// (k = omega / sqrt(g d)). Hard against the lee shore the bake's phase stands in blocks a few
// metres wide with no slope of its own: no crest runs there.
// The bake runs on to 0.3 m of water, and so does the wind sea's surf.
// In from there the bake's tiles hold the last phase they had (shoreBake.js). On the beach the
// swell is run on in from it to the swash by hand (tau: how long a wave takes from 0.31 m of
// water to here, s; inn 1): there its phase falls behind by tau, and its length and speed are
// those of a shallow-water wave in this depth.
vec4 surfTrain(vec3 B, float T, float d, float w, float tau, float inn) {
  float c = sqrt(9.81 * d);
  float kRel = B.z * T * sqrt(9.81 * max(d, 0.31 * inn)) / 6.2831853;
  float g = smoothstep(0.3, 0.6, kRel) * (1.0 - smoothstep(2.5, 4.0, kRel)) * w * (inn > 0.5 ? smoothstep(0.03, 0.08, d) : smoothstep(0.3, 0.38, d)); // the bake ends in 0.3 m of water (shoreBake.js, LAND_DEPTH)
  return vec4(g, 0.8 - atan(B.x, B.y) / 6.2831853 - tau / T, tau > 0.0 ? c * T : 6.2831853 / max(B.z, 0.02), c);
}
` : "";
// The wind sea rides the swell in what the pixel draws, too. The vertex stage lifts and lowers the
// wind sea's height with the swell under it (fftView.js, shoreMod), but nearly all the wind sea
// the eye sees is in the slopes each pixel reads for itself: the FFT's slope maps and the two
// ripple patches. Those are scaled here by the same swell height, and further: on a swell crest
// the short waves stand steeper and closer (all their slopes up to twice over), and in a trough
// they are drawn out and laid flatter (down to a third of their slope, and the shortest of them
// left out, by reading the slope maps up to 1.3 levels coarser): flatter, but not glass, in a
// 12 m/s wind. Island on only.
// (#131 ?flip=1 with island=1: flipSeaFs below)
// (step 6) ?flipsh= the barrel shade's strength (1; 0 off), ?flipshtint=r,g,b its colour at full shade (the drawn barrel's
// inside against its face in off-q3-t09.25: about 0.16, 0.39, 0.43; round 2 0.14, 0.36, 0.4: the shade is seldom full)
const FLIP_Q = typeof globalThis.location !== "undefined" ? new URLSearchParams(globalThis.location.search) : new URLSearchParams("");
const FLIP_SH = Math.max(0, Math.min(1.5, Number(FLIP_Q.get("flipsh") ?? (FLIP_FULLMESH_MODE > 0 ? 0 : 1)) || 0));
const FLIP_TINT = (() => { const v = (FLIP_Q.get("flipshtint") || "0.14,0.36,0.4").split(",").map(Number); return v.length === 3 && v.every((x) => Number.isFinite(x)) ? v.map((x) => Math.max(0, Math.min(1, x))) : [0.14, 0.36, 0.4]; })();
const FLIP_SHDBG = FLIP_Q.get("flipshdbg") === "1";
const FLIP_FULLMESH = FLIP_FULLMESH_MODE > 0;   // (brief 15, #160) the box drawn by its own mesh only: no sheet inside it (flipBoxes.js FULLMESH)
const FLIP_DBG8 = FLIP_Q.get("flipshdbg") === "2";   // (step 8) red = the cavity weight (a mesh pixel's), green = the stretch's weight, blue = the lip's shadow (sun cut) / white = the mouth's reflection on the lip; a mesh pixel at half brightness
const FLIP_THICK = FLIP_Q.get("flipthick") !== "0";
const FLIP_FOAM = FLIP_Q.get("foam") !== "0";   // (brief 26, #161) the box's aeration as broken lace, not a flat sheet (flipBoxes.js FOAM)
// (brief 10, #154) ?flipww=k: the box's whitewater (its aeration: impact foam on landed rows only, mesh and sheet) x (1 + k)
// before the whitening ramps. 2 by default (round 10a: the splash-up's curtain white where it was grey-teal; the lip in
// flight stays clear, it has no aeration); 0 = step 9
const FLIP_WW = (() => { const v = Number(FLIP_Q.get("flipww") ?? 2); return Number.isFinite(v) ? Math.max(0, Math.min(4, v)) : 0; })();   // (step 7) the jet coloured by its real thickness (flipBoxes.js TH_ON)
// (step 6, debug round) ?flipmeshdbg=1: the box's mesh in flat colour, opaque, no rim fade or discard: magenta where the eye
// sees its outside (lit by its normal's height), yellow where it sees its inside (a back face); 2: the same without the depth test
const FLIP_MESHDBG = Number(FLIP_Q.get("flipmeshdbg") || 0);
const FLIP_FS = typeof globalThis.location !== "undefined" && new URLSearchParams(globalThis.location.search).get("flip") === "1" && new URLSearchParams(globalThis.location.search).get("island") === "1";
const SWELL_RIDE_NBIG = `float rideM = 1.0 + clamp(2.0 * uSwMod * vSwB.x, -0.65, 1.0);${LEE_K > 0 ? `
  // #7 the lee: the FFT's slopes and the grid's normal lie flatter there, the short ripple patches keep more
  // (rideP), so the sea behind the island is calmer and shorter.
  float leeS = leeCalm(vSea.xy);
  float rideP = rideM * mix(1.0, leeS, 0.6);
  rideM *= leeS;` : `
  float rideP = rideM;`}
  vec3 nPix = seaNormalPix(vSea.xy, vSea.z + 2.0 * max(1.0 - rideM, 0.0));
  nPix = normalize(vec3(rideM * nPix.x, nPix.y, rideM * nPix.z));
  vec3 nV = normalize(vNormal);${LEE_K > 0 ? `
  { float lV = mix(1.0, leeS, 0.6 * clamp(vSea.w, 0.0, 1.0)); nV = normalize(vec3(lV * nV.x, nV.y, lV * nV.z)); }` : ""}
  vec3 nBig = normalize(mix(nV, nPix, clamp(vSea.w, 0.0, 1.0)));${RIDE_OLD ? "" : `
  // #5 (34.35) Over the shallows the FFT's own slopes are faded out (vSea.w, shoreFade) and the shore bake's
  // trains carry the sea, at the mesh's spacing: the short wind sea (a few metres and under) had gone, and with
  // it nearly all the ride. Those short waves are deep-water waves still in 1-3 m of water, so here they are
  // read back from the FFT's slope maps, its short end only (the slopes at this level less those 2.5 levels
  // coarser), as much as the FFT was faded, and ridden on the swell: up to 2.3 times as steep and finer
  // (read up to 0.6 levels finer) on a crest, half as steep and coarser in a trough, never glass.
  { float shW = (1.0 - clamp(vSea.w, 0.0, 1.0)) * smoothstep(0.15, 0.6, -islandBed(vSea.xy));
    if (shW > 0.01${FLIP_FS ? " && vFlip.y < 0.5" : ""}) {
      float rS = 1.0 + clamp(2.6 * uSwMod * vSwB.x, -0.5, 1.3);
      float lS = max(vSea.z - 0.6 * max(rS - 1.0, 0.0) + 1.2 * max(1.0 - rS, 0.0), 0.0);
      vec3 sA = seaNormalPix(vSea.xy, lS), sB = seaNormalPix(vSea.xy, lS + 2.5);
      vec2 sS = sA.xz / max(sA.y, 0.2) - sB.xz / max(sB.y, 0.2);
      float nYb = max(nBig.y, 0.2);
      nBig = normalize(vec3(nBig.x / nYb + ${RIDE_SH} * shW * rS${LEE_K > 0 ? " * mix(1.0, leeS, 0.55)" : ""} * sS.x, 1.0, nBig.z / nYb + ${RIDE_SH} * shW * rS${LEE_K > 0 ? " * mix(1.0, leeS, 0.55)" : ""} * sS.y));
    } }`}`;
function swellFoamSea(src) {
  if (!SHORE_ON) return src;
  const swap = (a, b) => { if (!src.includes(a)) throw new Error("swell-break foam: the sea shader changed under it"); src = src.replace(a, b); };
  // #44: the crest-foam streaks are for the sea's whitecaps; the shore's surf (swFresh, swOld) has its own shapes.
  if (CRESTFOAM_LACE) swap("float nsf44 = 1.0;", "float nsf44 = 1.0 - smoothstep(0.05, 0.3, max(swFresh, swOld));");
  if (ISLE_FOAM) swap("    float foamSh = mix(1.0, smoothstep(FOAM_SHOAL_LO, FOAM_SHOAL_HI, -islandBed(vSea.xy)), step(0.5, uIsland));",
    `    // (#41) The island's own sea, read once here for the surf below. isE: the baked trains' energy flux,
    // A^2 cg (cg the shallow-water speed, at most the deep-water group speed g T / 4 pi), over the open
    // sea's: about 1 where the waves come in unhindered, more where the bed focuses them, a tenth in the
    // lee. isInc: how square the waves (the swell's phase, or the wind sea's where there is no swell) meet
    // the slope, 1 head on, 0 along it or running off it; 1 on the flat, where there is no slope to meet.
    float isD = -islandBed(vSea.xy);
    float isEq = length(vSwB.xy), isEw = 1.3 * length(vWsB.xy), isEc = 1.3 * length(vWcB.xy);
    float isN = valueNoise(vSea.xy / 17.0 + 41.0);
    float isCg = sqrt(9.81 * max(isD, 0.3));
    // (The baked wind sea is only what the FFT sea has lost over the shallows, so it has no open-sea level
    // to be read against: the flux is the swell's, and counts for the swell's share of the open sea's
    // energy. With no swell isE is 1 and only the incidence and the bake's own amplitudes shape the surf.)
    float isF0 = uSurfA0.x * uSurfA0.x * 0.78 * uSwellT, isS = isF0 / max(isF0 + uSurfA0.y * uSurfA0.y * 0.78 * uWindT, 1e-6);
    float isE = mix(1.0, isEq * isEq * min(isCg, 0.78 * uSwellT) / max(isF0, 1e-6), isS);
    float isInc = 1.0;
    {
      vec2 dpx = dFdx(vSea.xy), dpy = dFdy(vSea.xy);
      float det = dpx.x * dpy.y - dpx.y * dpy.x;
      vec3 bI = mix(vWsB, vSwB, step(0.05, isEq));
      vec2 sP = vec2(bI.y * dFdx(bI.x) - bI.x * dFdx(bI.y), bI.y * dFdy(bI.x) - bI.x * dFdy(bI.y));
      vec2 sD = vec2(dFdx(isD), dFdy(isD));
      vec2 gP = vec2(dpy.y * sP.x - dpx.y * sP.y, -dpy.x * sP.x + dpx.x * sP.y);
      vec2 gD = vec2(dpy.y * sD.x - dpx.y * sD.y, -dpy.x * sD.x + dpx.x * sD.y) / (abs(det) > 1e-12 ? det : 1e-12);
      float cI = dot(gP, -gD) / max(length(gP) * length(gD), 1e-9) * sign(det);
      isInc = mix(1.0, smoothstep(-0.1, 0.7, cI), smoothstep(0.004, 0.03, length(gD)));
    }
    gSurfE = clamp(isE * (0.45 + 0.55 * isInc), 0.0, 3.0);
    // How near breaking the trains' envelopes are (their height over 0.78 of the depth), with the noise:
    // it falls off over the depth seaward of the break line, tens of metres on a gentle slope.
    float isOv = 2.0 * max(isEq, max(isEw, isEc)) / (${SWELL_BREAK.toFixed(3)} * max(isD, 0.3)) * (0.9 + 0.25 * smoothstep(0.3, 2.0, gSurfE)) * (0.75 + 0.5 * isN);
    // The island's whitecaps: where the steepest train is steep (e k over 0.03 to 0.10) and carries energy,
    // fading in from about a twelfth of the breaking height to the break line. Broken streaks, not slabs:
    // each wave throws its own (the pattern is drawn afresh per wave, from its count, surfCount), rising
    // as the crest arrives and dying off over a third of a wave (isWF, fresh), leaving a fainter, wider
    // residue that lasts into the next wave (isWO). The streaks run along the reef (round the island,
    // where the bent crests run), 10 m by 2.5 m and a finer 4 m by 1.2 m, sparser and thinner seaward of
    // the break line. As a pixel grows past half a metre the fine octave goes and then the streaks blur
    // into a faint even tint, so the far sea is not salt and pepper.
    float isSt = max(isEq * vSwB.z, max(isEw * vWsB.z, isEc * vWcB.z));
    float isSeed = uIsland * smoothstep(0.03, 0.10, isSt) * smoothstep(0.25, 1.0, gSurfE) * smoothstep(0.08, 0.7, isOv) * smoothstep(0.3, 0.6, isD);
    float isWF = 0.0, isWO = 0.0;
    if (isSeed > 0.001) {
      vec3 isBc = vSwB; vec2 isTc = vec2(uSwellT, 0.8 - vSwU.x + uSurfN.x);
      if (isEw * vWsB.z > isEq * vSwB.z || isEc * vWcB.z > isEq * vSwB.z) {
        if (isEw * vWsB.z >= isEc * vWcB.z) { isBc = vWsB; isTc = vec2(uWindT, 0.8 - vSwU.y + uSurfN.y); }
        else { isBc = vWcB; isTc = vec2(uChopT, 0.8 - vSwU.z + uSurfN.z); }
      }
      float isG = 1.0;
      float isU = surfCount(0.8 - atan(isBc.x, isBc.y) / 6.2831853, isTc.y, isG) - 0.45; // the crest at .05 of a wave
      float isNw = floor(isU), isS = isU - isNw;
      float isRise = smoothstep(0.0, 0.06, isS);
      float isFr = isRise * exp(-max(isS - 0.06, 0.0) / 0.16);
      float isO1 = isRise * exp(-isS / 0.55), isO0 = exp(-(isS + 1.0) / 0.55);
      vec2 isFw = fwidth(vSea.xy);
      float isFp = max(isFw.x, isFw.y);
      float isK1 = 1.0 - smoothstep(0.15, 0.5, isFp), isKF = smoothstep(0.45, 1.3, isFp);
      vec2 isR = vSea.xy - uIslandC;
      float isA = atan(isR.y, isR.x), isRr = length(isR), isC = 1.4 * uIsC.w;
      // (the angle is cut at -x for one read and at +x for the other; on the half where they differ the
      // two are blended, away from either cut, with their contrast kept)
      float isB = isA < 0.0 ? isA + 6.2831853 : isA, isBw = isA < 0.0 ? smoothstep(0.15, 0.85, -isA / 3.1415927) : 0.0;
      vec2 isQa = vec2(isA * isC, isRr), isQb = vec2(isB * isC, isRr);
      float isN1 = 0.0, isN0 = 0.0;
      for (int iw = 0; iw < 2; iw += 1) {
        vec2 oW = 61.0 * fract((isNw - float(iw)) * vec2(0.618034, 0.414214));${SURF10 ? `
        // (0.10 #96) one read, periodic round the island (crestNoise: a whole number of cells), so there is no cut line
        // and no half where two reads are cross-faded (and the streaks' contrast changed)
        float cP = 6.2831853 * isC, pA = max(floor(cP / 10.0 + 0.5), 1.0), pB = max(floor(cP / 4.0 + 0.5), 1.0), tA = isA / 6.2831853;
        float nz = 0.7 * crestNoise(tA * pA + oW.x, isRr / 2.5 + oW.y, pA) + 0.3 * mix(0.5, crestNoise(tA * pB + oW.y, isRr / 1.2 + oW.x + 7.0, pB), isK1);` : `
        float na = 0.7 * valueNoise(isQa / vec2(10.0, 2.5) + oW) + 0.3 * mix(0.5, valueNoise(isQa / vec2(4.0, 1.2) + oW.yx + 7.0), isK1);
        float nb = na;
        if (isBw > 0.0) nb = 0.7 * valueNoise(isQb / vec2(10.0, 2.5) + oW) + 0.3 * mix(0.5, valueNoise(isQb / vec2(4.0, 1.2) + oW.yx + 7.0), isK1);
        float nz = 0.5 + (mix(na, nb, isBw) - 0.5) / sqrt(isBw * isBw + (1.0 - isBw) * (1.0 - isBw));`}
        if (iw == 0) isN1 = nz; else isN0 = nz;
      }
      // sparser seaward: the threshold climbs as the waves fall away from breaking
      float isTh = mix(0.74, 0.52, smoothstep(0.15, 0.9, isOv)), isWd = 0.2 + 0.3 * isKF;
      float isP1 = smoothstep(isTh, isTh + isWd, isN1), isQ1 = smoothstep(isTh - 0.1, isTh + 0.2 + isWd, isN1), isQ0 = smoothstep(isTh - 0.1, isTh + 0.2 + isWd, isN0);
      float isTint = 0.3 * smoothstep(0.15, 0.9, isOv);
      isP1 = mix(isP1, isTint, isKF); isQ1 = mix(isQ1, isTint, isKF); isQ0 = mix(isQ0, isTint, isKF);
      isWF = isSeed * isG * isFr * isP1 * 0.55;
      isWO = isSeed * isG * max(isO1 * isQ1, isO0 * isQ0) * 0.28;
    }
    // The open sea's whitecaps fade out on the same contour (where the island's surf takes over), with the
    // same noise, and over the shallows as before, but on a noisy depth.
    float foamSh = mix(1.0, min(smoothstep(FOAM_SHOAL_LO, FOAM_SHOAL_HI, isD * (0.75 + 0.5 * isN)), 1.0 - smoothstep(0.55, 1.0, isOv)), step(0.5, uIsland));`);
  swap("    dense *= foamSh; resid *= foamSh; freshK *= foamSh; halo *= foamSh;",
    `    dense *= foamSh; resid *= foamSh; freshK *= foamSh; halo *= foamSh;
    // The wind sea rides the swell (fftView.js, shoreMod): it stands higher and steeper on a swell
    // crest and whitecaps more there, and lies lower in a trough and whitecaps less.
    { float mQ = 1.0 + clamp(1.5 * uSwMod * vSwB.x, -0.7, 0.9); dense *= mQ; freshK *= mQ; resid *= 0.5 + 0.5 * mQ; }${LEE_K > 0 ? "\n    { float lF = leeCalm(vSea.xy); lF *= lF; dense *= lF; freshK *= lF; resid *= lF; halo *= lF; } // #7 few whitecaps in the lee" : ""}
    float swFresh = 0.0, swOld = 0.0, swRel = 0.0;${SURF_DBG ? " vec3 surfDbg = vec3(0.0);" : ""}${CIRC_DBG ? " vec3 circDbg = vec3(0.0);" : ""}${SEAM_DBG ? " vec2 seamBk = vec2(0.0); vec3 seamU = vec3(0.0), seamC = vec3(0.0), seamF = vec3(0.0);" : ""}
    {
      float dSw = -islandBed(vSea.xy);
      float eSw = max(length(vSwB.xy), max(length(vWsB.xy), length(vWcB.xy)));${SURF10 ? `
      // (#95, the "capsule") the swell's two arrivals cross into a standing pattern: along its nodal lines, which run
      // with the swell, their crests cancel and the envelope is near 0 (under the 0.04 gate here), a foam-free strip
      // with a rounded end that never moved. A real swell's spread of directions has no fixed nodes: the gate and the
      // bar read the rms height (vSwR) as well.
      if (uIsC.x > 0.5) eSw = max(eSw, vSwR);` : ""}
      // where the solver's water is what is drawn and runs free of the baked sea (under a metre).
      // The baked surf gives way to it on the reef flat, where the solver's bores are the surf. On
      // the beach face the solver only has a bore at the waterline, so the baked surf carries on.
      float wSol = vSwS.z * (1.0 - smoothstep(1.2, 1.7, dSw));
      float wBk = 1.0 - (1.0 - uIsC.x) * vSwS.z * (1.0 - smoothstep(0.75, 1.05, dSw));
${BEACH_SURF ? "      // (On the beach also wherever the bake has the swell breaking, Hs over 0.43 of the depth: surfLine, bk.)\n" : ""}      bool brk = eSw > 0.04 && dSw > 0.3 - 0.27 * uIsC.x && wBk > 0.01 && (${ISLE_FOAM ? "(2.0 * eSw + max(vSwB.x, 0.0)) * (0.9 + 0.25 * smoothstep(0.3, 2.0, gSurfE))" : "2.0 * eSw + max(vSwB.x, 0.0)"} > 0.5 * dSw || ${SURFGATE_STEEP} > 0.2${BEACH_SURF ? ` || (uIsC.x > 0.5 && 2.8284 * vSwR > ${SURF10 ? "0.19" : "0.43"} * dSw)` : ""});
      // a bore's face here, or the foam of one further in (under these the solver has no surf)
      bool sol = wSol > 0.01 && (vSwS.y > 0.01 || vSwS.x > 0.05 * max(dSw, 0.25));
${CIRC_DBG === 1 ? `      { float dC = max(dSw, 0.0);
        vec3 cR = dC < 2.0 ? mix(vec3(0.8, 1.0, 1.0), vec3(0.1, 0.8, 0.2), dC / 2.0) : dC < 6.0 ? mix(vec3(0.1, 0.8, 0.2), vec3(1.0, 0.9, 0.1), (dC - 2.0) / 4.0)
          : dC < 20.0 ? mix(vec3(1.0, 0.9, 0.1), vec3(0.9, 0.15, 0.1), (dC - 6.0) / 14.0) : mix(vec3(0.9, 0.15, 0.1), vec3(0.1, 0.2, 0.9), clamp((dC - 20.0) / 40.0, 0.0, 1.0));
        float fw = max(fwidth(dC), 1e-3);
        float ln = max(max(1.0 - smoothstep(0.0, 1.5 * fw, abs(dC - 2.0)), 1.0 - smoothstep(0.0, 1.5 * fw, abs(dC - 6.0))), (1.0 - smoothstep(0.0, 1.5 * fw, abs(mod(dC + 5.0, 10.0) - 5.0))) * step(9.0, dC));
        circDbg = dSw <= 0.0 ? vec3(0.35, 0.3, 0.25) : cR * (1.0 - ln); }
` : ""}${CIRC_DBG === 3 ? "      circDbg = vec3(length(vSwB.xy) / 3.0, length(vWsB.xy) / 3.0, length(vWcB.xy) / 1.5);\n" : ""}${CIRC_DBG === 4 ? "      circDbg = vec3(eSw > 0.04 && dSw > 0.3 - 0.27 * uIsC.x && wBk > 0.01 && 2.0 * eSw + max(vSwB.x, 0.0) > 0.5 * dSw ? 1.0 : 0.0, eSw > 0.04 && dSw > 0.3 - 0.27 * uIsC.x && wBk > 0.01 && " + SURFGATE_STEEP + " > 0.2 ? 1.0 : 0.0, sol ? 1.0 : 0.0);\n" : ""}${CIRC_DBG === 5 ? "      circDbg = vec3(length(vSwB.xy) * vSwB.z, 1.3 * length(vWsB.xy) * vWsB.z, 1.3 * length(vWcB.xy) * vWcB.z) / 0.4;\n" : ""}${CIRC_DBG === 2 ? "      circDbg = vSwS;\n" : ""}${CIRC_DBG === 7 ? "      circDbg = vec3(step(25.99, dSw), 10.0 * length(vWcB.xy), 10.0 * length(vWsB.xy));\n" : ""}${CIRC_DBG === 6 ? "      circDbg = vec3(vSwB.z / 0.1, eSw / 3.0, max(vWsB.z, vWcB.z) / 1.0);\n" : ""}${CIRC_DBG === 8 && ISLE_FOAM ? "      circDbg = vec3(0.5 * gSurfE, isInc, max(isWF, isWO));\n" : ""}      if (uIsland > 0.5 && (brk || sol)) {
        // Fixed to the sea floor: 9 m sections of a crest that go early or late, 2.5 m clumps, and
        // streaks a metre wide and three or four long that lie across the shore (foam left behind
        // a bore is drawn out along the way it ran), with 0.8 m flecks in them.
        float nA = valueNoise(vSea.xy / 9.0 + 19.0), nB = valueNoise(vSea.xy / 2.5 + 53.0);
        vec2 pS = vSea.xy + 1.6 * vec2(nB - 0.5, nA - 0.5);
        vec2 rSw = vSea.xy - uIslandC; rSw *= rSw / max(dot(rSw, rSw), 1e-4);
        float nS = rSw.x * valueNoise(pS / vec2(3.4, 1.0) + 31.0) + rSw.y * valueNoise(pS / vec2(1.0, 3.4) + 37.0);
        float tex = 0.6 * nS + 0.4 * valueNoise(pS / 0.8 + 71.0);
        // roll: the roller. near: the thick whitewater just behind it. far: the thin foam it
        // leaves for a second or two after that.
        float roll = 0.0, near = 0.0, far = 0.0;${BEACH_SURF ? " float sbB = 0.0; // (the beach: the bar's standing whitewater, below)" : ""}
        if (brk) {
          // The swell (and the waves of a half and a third its length that ride on it), the wind
          // sea's longer waves and its short chop: five lines of surf, each breaking in its own
          // sections, drawn in that order so that the swell's crests have the first claim on
          // the water. The wind sea and its chop break in less of their crests than the swell. Short,
          // steep and irregular, the wind sea goes at 0.6 of the depth, not 0.78: 1.3 times over.
          float lQ = 0.39 * dSw;
          vec3 bW = vec3(1.3 * vWsB.xy, vWsB.z), bC = vec3(1.3 * vWcB.xy, vWcB.z);
          // On the beach the swell runs on in past the bake's end to the swash, over the last
          // few metres of the face, losing height with the depth: every crest that gets there is
          // a bore. The face there is the straight 1:8 swash face (island.js, beachFaceBed; it
          // runs to 0.38 m and more), d = faceSlope x, x metres out from the waterline, so a
          // shallow-water wave takes 2 (sqrt(0.31) - sqrt(d)) / (faceSlope sqrt(g)) to come in
          // from 0.31 m. (Without a swash face, the Dean curve d = A ((x + x0)^2/3 - x0^2/3).)
          // (Built in on the beach page only: elsewhere inQ is the constant 0 and the block folds away.)
          float inQ = ${ISLAND_PAGE_TYPE === "beach" ? "uIsC.x" : "0.0"}, tau = 0.0;
          if (inQ > 0.5 && dSw < 0.31) {
            float dIn = max(dSw, 0.02);
            if (uIsG.y > 0.0) tau = 2.0 * (0.5568 - sqrt(dIn)) / (uIsB.z * 3.1321);
            else {
              float x23 = pow(uIsC.z, 2.0 / 3.0);
              float xR = pow(0.31 / uIsC.y + x23, 1.5), xI = pow(dIn / uIsC.y + x23, 1.5);
              tau = 2.0 * (xR - xI) / (3.1321 * (0.5568 + sqrt(dIn)));
            }
          }
          float eQ = length(vSwB.xy) * (tau > 0.0 ? sqrt(max(dSw, 0.0) / 0.31) : 1.0), eW = length(bW.xy), eC = length(bC.xy);
          vec4 tQ = surfTrain(vSwB, uSwellT, dSw, wBk, tau, inQ), tW = surfTrain(bW, uWindT, dSw, wBk, 0.0, 0.0), tC = surfTrain(bC, uChopT, dSw, wBk, 0.0, 0.0);
          vec3 cU = 0.8 - vSwU + uSurfN - vec3(tau / uSwellT, 0.0, 0.0);
${SEAM_DBG ? "          float seamG0 = tQ.x;\n" : ""}          float uQ = surfCount(tQ.y, cU.x, tQ.x), uW = surfCount(tW.y, cU.y, tW.x), uC = surfCount(tC.y, cU.z, tC.x);
${SEAM_DBG ? "          seamU = vec3(seamG0 > 0.004 ? 1.0 - tQ.x / seamG0 : 0.0, mod(floor(uQ), 2.0), fract(uQ));\n" : ""}          // metres round the island, and out from its middle
          vec2 rI = vSea.xy - uIslandC;
          vec2 pol = vec2(atan(rI.y, rI.x) * 1.4 * uIsC.w, length(rI));
${BEACH_SURF ? "          if (uIsC.x > 0.5) uQ += surfMeander(pol); // (the beach: the bore front meanders: surfMeander)\n" : ""}          float tI = 1.0 - tex, clm = 0.0;
          float lS = clamp(0.5 * (vWsB.x + vWcB.x), -0.5 * lQ, lQ), lW = clamp(vSwB.x + 0.5 * vWcB.x, -0.5 * lQ, lQ), lC = clamp(vSwB.x + vWsB.x, -0.5 * lQ, lQ);
          ${SURF_DBG === 2 ? "vec3 g1 = vec3(0.0), g2 = vec3(0.0), g3 = vec3(0.0);\n          " : ""}${BEACH_SURF ? `// (the beach: how far into breaking the bake has the swell here (surfLine, bk); its rms run in
          // past the bake's end as eQ is. Only on the beach island: on the page's reef the bake does not break it.)
          float rQ = vSwR * (tau > 0.0 ? sqrt(max(dSw, 0.0) / 0.31) : 1.0);
          vec2 bkQ = uIsC.x > 0.5 ? vec2(smoothstep(0.43, 0.55, 2.8284 * rQ / max(dSw, 0.02)), eQ / max(rQ, 1e-4)) : vec2(-1.0);${SURF10 ? `
          // (#95) the gate is each wave's (surfBar, waveF), on a ragged edge (the 9 m clumps): bkQ.x is now the most any
          // wave here could break; bkI the 0.9.2 gate, which the inner surf still gives way to
          float bkI = max(bkQ.x, 0.0);
          gBkR = 2.8284 * rQ / max(dSw, 0.02) * (0.9 + 0.2 * nA);
          // (the open box round the island holds the swell at the same stable 0.42 of its depth as a trough behind the bar
          // does, but nothing has broken there: the surf and its foam are kept to the island's shoreface, water clearly
          // shallower than the box, and the read there falls under any wave's threshold)
          gBkR *= mix(0.6, 1.0, 1.0 - smoothstep(0.72, 0.88, dSw / max(depth, 0.5)));
          if (uIsC.x > 0.5) { bkQ.x = smoothstep(0.26, 0.5, 1.22 * gBkR); gBk1 = bkQ.x; bkQ.y = max(bkQ.y, 0.6); eQ = max(eQ, 0.8 * rQ); }` : ""}
${SEAM_DBG ? "          seamBk = vec2(2.8284 * rQ / max(dSw, 0.02) / 0.78, bkQ.x);\n" : ""}          ` : ""}surfLine(tQ, uQ, eQ, vSwB.z, lS, 1.0, dSw, pol, vec3(0.11, 26.0, 0.0), nA, nB, tex, ${BEACH_SURF ? "bkQ, " : ""}clm, ${SURF_DBG === 2 ? "g1.x, g1.y, g1.z" : "roll, near, far"});
          // (the waves riding on the swell are not run on past the bake's end: in there one bore
          // a swell wave)
          tQ.x *= 1.0 - inQ + inQ * smoothstep(0.3, 0.38, dSw);
          surfLine(tQ, uQ, 0.6 * eQ, 2.0 * vSwB.z, lS + 0.5 * vSwB.x, 2.0, dSw, pol, vec3(0.23, 18.0, 0.0), 1.0 - nA, 1.0 - nB, tI, ${BEACH_SURF ? "vec2(-1.0), " : ""}clm, ${SURF_DBG === 2 ? "g2.x, g2.y, g2.z" : "roll, near, far"});
          surfLine(tQ, uQ, 0.45 * eQ, 3.0 * vSwB.z, lS + 0.5 * vSwB.x, 3.0, dSw, pol, vec3(0.31, 14.0, 0.04), nA, 1.0 - nB, tex, ${BEACH_SURF ? "vec2(-1.0), " : ""}clm, ${SURF_DBG === 2 ? "g2.x, g2.y, g2.z" : "roll, near, far"});
          surfLine(tW, uW, eW, bW.z, lW, 1.0, dSw, pol, vec3(0.37, 18.0, 0.06), 1.0 - nA, 1.0 - nB, tex, ${BEACH_SURF ? "vec2(-1.0), " : ""}clm, ${SURF_DBG === 2 ? "g3.x, g3.y, g3.z" : "roll, near, far"});
          surfLine(tC, uC, eC, bC.z, lC, 1.0, dSw, pol, vec3(0.61, 12.0, 0.14), nA, 1.0 - nB, tI, ${BEACH_SURF ? "vec2(-1.0), " : ""}clm, ${SURF_DBG === 2 ? "g3.x, g3.y, g3.z" : "roll, near, far"});
${SURF_DBG === 2 ? `          roll = max(g1.x, max(g2.x, g3.x)); near = max(g1.y, max(g2.y, g3.y)); far = max(g1.z, max(g2.z, g3.z));
          surfDbg = vec3(max(g1.x, max(g1.y, g1.z)), max(g2.x, max(g2.y, g2.z)), max(g3.x, max(g3.y, g3.z)));\n` : ""}${SURF_DBG === 3 ? `          surfDbg = vec3(${BEACH_SURF ? "uIsC.x > 0.5 ? bkQ.x : " : ""}(2.0 * eQ + lS) / (${SWELL_BREAK.toFixed(3)} * dSw) / 3.0, (2.0 * eW + lW) / (${SWELL_BREAK.toFixed(3)} * dSw) / 3.0, (2.0 * eC + lC) / (${SWELL_BREAK.toFixed(3)} * dSw) / 3.0);\n` : ""}${BEACH_SURF ? `          // (the beach: where the swell breaks wave after wave, the water over the bar stays white with the
          // whitewater of the last few, between the crests too, densest just behind each crest: sbB, drawn
          // below as fresh foam through the lace. Round it, a thin old foam of 0.6 of the breaking (bk.x).)
          // How fresh it is runs with the time since the last crest went by, phC = fract(uQ - 0.5) of a wave
          // (the roller sits at 0): surfAfter, a decay that is 0 at both ends of the wave and rises over its
          // first 2%, under the roller. Its floor is 0.52 (was 0.5): with the last wave's trail carried up to the
          // next roller (surfBar), the bar's foam is 1.94 times as much just behind a roller as 3.7 m ahead of
          // it, and 1.04 times 6c41df8's over a wave (a node port of these lines, sections all breaking). (exp(-phC / 0.3) alone jumped from 0.04 to 1 at every crest, all along
          // it, wherever the bar breaks and not only where a roller is drawn: a straight seam across the surf
          // at each crest line, bright and fresh behind it, grey and old ahead.)
          if (bkQ.x > 0.0) { float phC = fract(uQ - 0.5);${SURF10 ? `
            // (#95) the whitewater the last wave to pass left (its own height, waveF), fading over most of a wave: a
            // thin floor only, so the bar is white after a big wave and nearly clear before the next
            float hRun = 2.8284 * length(uSurfA0), amt = mix(0.3, 1.0, smoothstep(0.25, 1.6, hRun));
            float rL = gBkR * waveF(floor(uQ - 0.5)), memL = smoothstep(0.26, 0.5, rL);
            far = max(far, amt * 0.6 * memL * (0.15 + 0.85 * surfAfter(phC, 0.45)));
            sbB = amt * memL * smoothstep(0.35, 0.55, rL) * (0.12 + 0.88 * surfAfter(phC, 0.25));` : BAR_OLD ? `
            far = max(far, 0.6 * bkQ.x * (0.6 + 0.4 * surfAfter(phC, 0.35))); sbB = bkQ.x * (0.52 + 0.48 * surfAfter(phC, 0.3));` : `
            // (#50) how much surf is running: the open sea's Hs, swell and wind sea (uSurfA0 is sqrt 2 sigma
            // each). (Not gSurfE: inside the surf zone the bake's energy is already spent, so it read a Trade
            // bar as a ripple.) From 1.6 m it is as before.
            float hRun = 2.8284 * length(uSurfA0);
            float stand = smoothstep(0.7, 1.6, hRun), amt = mix(0.3, 1.0, smoothstep(0.25, 1.6, hRun));
            far = max(far, amt * 0.6 * bkQ.x * (0.6 * stand + (1.0 - 0.6 * stand) * surfAfter(phC, mix(0.12, 0.35, stand))));
            sbB = amt * bkQ.x * (0.52 * stand + (1.0 - 0.52 * stand) * surfAfter(phC, mix(0.1, 0.3, stand)));`}${SEAM_DBG ? " seamC = vec3(phC, sbB, 0.6 * bkQ.x * (0.6 + 0.4 * surfAfter(phC, 0.35)));" : ""} }
${INNER_SURF ? `          // #4 (34.35) the inner surf: the last ~12 m before the sand (under ~0.6 m of still water) had only the
          // solver's thin swash line where the bake's waves were spent (it holds their last phase from 0.3 m in).
          // Broken waves go on in there as bores: thin fronts along the depth contours, one per wave of the
          // train that carries most of the open sea's energy, advancing at the shallow-water speed (tauI: the
          // time from 0.6 m of water to here, as tau above from 0.31 m), each front in sections that come and
          // go wave by wave, with a short trail. Their amount follows the open sea's Hs (hRun) and the bake's
          // amplitude here; they fade in from 0.6 m to 0.45 m and run on to the swash (0.03 m). Where the
          // swell's own run-in already draws bores (bkQ.x) they give way to it.
          if (inQ > 0.5 && dSw > 0.02 && dSw < 0.6) {
            float dI = max(dSw, 0.02), tauI;
            if (uIsG.y > 0.0) tauI = 2.0 * (0.7746 - sqrt(dI)) / (uIsB.z * 3.1321);
            else {
              float x23 = pow(uIsC.z, 2.0 / 3.0);
              tauI = 2.0 * (pow(0.6 / uIsC.y + x23, 1.5) - pow(dI / uIsC.y + x23, 1.5)) / (3.1321 * (0.7746 + sqrt(dI)));
            }
            bool swD = uSurfA0.x >= 0.5 * uSurfA0.y;
            float TI = swD ? uSwellT : uWindT, nI = swD ? uSurfN.x : uSurfN.y;
            float phI = nI - tauI / TI + surfMeander(pol) + 0.25 * (nA - 0.5);
            float wI = floor(phI), fI = fract(phI);
            // sections along the shore (9 m and 3.5 m), drawn afresh for each wave
            float secI = smoothstep(0.46, 0.62, 0.7 * valueNoise(vec2(pol.x / 9.0, wI * 3.7) + 13.0) + 0.3 * valueNoise(vec2(pol.x / 3.5, wI * 5.1) + 29.0));
            float hRunI = 2.8284 * length(uSurfA0);
            float aI = ${INNER_SURF.toFixed(3)} * smoothstep(0.35, 1.2, hRunI) * smoothstep(0.03, 0.12, eSw)
                     * smoothstep(0.02, 0.06, dSw) * (1.0 - smoothstep(0.45, 0.6, dSw)) * (1.0 - ${SURF10 ? "bkI" : "bkQ.x"}) * secI;
            float frontI = smoothstep(0.0, 0.012, fI) * (1.0 - smoothstep(0.025, 0.06, fI));
            float trailI = exp(-fI / 0.1);
            roll = max(roll, aI * frontI * (0.75 + 0.25 * tex));
            near = max(near, 0.8 * aI * trailI * smoothstep(0.0, 0.01, fI));
            far = max(far, 0.45 * aI * exp(-fI / 0.3) * smoothstep(0.0, 0.01, fI));
          }
` : ""}` : ""}        }
        if (sol) {
          // The solver's own water: a bore's face (its surface falling steeply toward the shore)
          // is the roller, and the water it has just crossed carries the foam it left.
          // On the sand itself (under half a metre, and up the beach face) only the steepest part
          // of the face is white, more in some clumps than others, and it leaves little behind
          // it: the swash is a thin bright line in pieces, not a band three metres wide. (The
          // face is read over 3 m, so anything that counts the whole of it draws it 3 m wide.)
          float sand = 1.0 - smoothstep(0.1, 0.6, dSw);
          float thS = max(dSw, 0.25) * (0.07 + 0.1 * tex) * (1.0 + sand * (2.5 + 3.0 * nB));
          float fS = wSol * smoothstep(thS, 1.5 * thS, vSwS.x * (0.75 + 0.5 * nA));
          float oS = wSol * vSwS.y * smoothstep(-0.05, 0.15, dSw) * (1.0 - 0.6 * sand);
          roll = max(roll, fS);
          near = max(near, max(fS, 0.9 * smoothstep(0.55, 0.9, oS)));
          far = max(far, 0.7 * oS);
        }
        // The whitewater is eaten away as it thins: where the streaks and clumps stand above what
        // is left of it there is foam, between them water, so it goes to streaks and holes, not
        // to a fainter band.
        float nearE = near * smoothstep(-0.08, 0.12, near - 0.8 * tex);
        float farE = far * smoothstep(-0.05, 0.1, far - 0.55 * tex);
        swFresh = roll * (0.85 + 0.15 * nB);
        swOld = max(swFresh, max(0.9 * nearE, farE) * (0.55 + 0.45 * tex));
        // the roller stands a hand or two proud of the water, in lumps
        swRel = (0.28 * roll + 0.1 * nearE) * (0.4 + 1.2 * tex);${BEACH_SURF ? `
        // (The beach island: the surf is never more than 0.8 of the foam's mask, so the mask's threshold
        // (1 - F^0.8) never falls under about 0.16 and the bubble lace always shows through it. At 1 the
        // threshold was 0 and every texel of the lace beat it: an opaque white with no texture.)
        // Where the lace is finer than a pixel (from some tens of metres out) its threshold sees the lace's
        // mean, and a mask of 0.8 is still an even white: the surf is also thinned in clumps a metre to
        // three across (tex), to 0.7 of itself, so it stays ragged at every distance.
        // The bar's standing whitewater (sbB), eaten into clumps and holes where tex stands above it, comes
        // in as fresh foam at up to 0.7: bright white through the lace's bubble pits, not the grey of old
        // foam. (As old foam alone it was a mask of 0.1 to 0.4: a faint grey film, the bar looked empty.)
        // All of the beach's whitewater (the rollers' trails, the thin old foam, the bar's standing
        // whitewater, the solver's bores) is one amount, aW, eaten into the same clumps and holes and
        // textured by the same clumps: only how much there is changes from place to place, so across a
        // bore front only the amount steps. (Each term had its own: the thick whitewater eaten where tex
        // stood 0.8 of it, the thin 0.55, the standing 0.6, and the largest won, so the clumps and streaks
        // changed with whichever term was largest: the texture changed at every bore front.)
        // (The one erosion reads each term on the scale it used to be eaten at: the thick whitewater at
        // 0.8 tex, so 0.75 near; the thin at 0.55 tex, so 1.09 far; the standing at 0.6 tex, as is. Each term
        // keeps its own amount and brightness: the standing whitewater is fresh foam at 0.7 of sbB, the
        // trails old foam at 0.8 of their 0.55 to 1 clumps.)
        if (uIsC.x > 0.5) {
          float clmp = mix(0.7, 1.0, smoothstep(0.3, 0.7, tex));
          float eW = smoothstep(-0.05, 0.15, max(max(0.75 * near, 1.09 * far), sbB) - 0.6 * tex);
          swFresh = max(0.8 * clmp * roll * (0.85 + 0.15 * nB), 0.7 * sbB * clmp * eW);
          swOld = max(swFresh, 0.8 * clmp * (0.55 + 0.45 * tex) * max(0.9 * near, far) * eW);
        }` : ""}${SURF_DBG === 4 ? "\n        swFresh = 0.0; swOld = 0.0; swRel = 0.0;" : ""}${SURF_DBG === 1 ? "\n        surfDbg = vec3(roll, nearE, farE);" : ""}
      }
    }
    dense = max(dense, swFresh); resid = max(resid, swOld); freshK = max(freshK, swFresh); halo = max(halo, 0.8 * max(swFresh, swOld));${ISLE_FOAM ? `
    dense = max(dense, isWF); resid = max(resid, max(isWF, isWO)); freshK = max(freshK, isWF); halo = max(halo, 0.8 * max(isWF, isWO));` : ""}`);
  swap("    float hf = (0.3 * smoothstep(0.1, 0.8, fFr) + 0.15 * smoothstep(0.05, 0.5, fRe)) * rollH + 0.08 * bh * o2;", "    float hf = (0.3 * smoothstep(0.1, 0.8, fFr) + 0.15 * smoothstep(0.05, 0.5, fRe)) * rollH + swRel + 0.08 * bh * o2;");
  swap("    FmF *= foamSh;", ISLE_FOAM ? "    FmF = max(FmF * foamSh, max(max(swFresh, swOld), 0.6 * max(isWF, isWO)));" : "    FmF = max(FmF * foamSh, max(swFresh, swOld));");
  if (SURF_DBG && SURF_DBG <= 3) swap("    if (FOAM_DEBUG) color = ", "    color = surfDbg;\n    if (FOAM_DEBUG) color = ");
  // #7 ?leedbg=1: the lee's calm in red (1 - leeCalm), over the sea
  if (LEE_K > 0 && PHYS_Q.get("leedbg") === "1") swap("    if (FOAM_DEBUG) color = ", "    color = mix(color, vec3(1.0, 0.0, 0.0), 1.0 - leeCalm(vSea.xy));\n    if (FOAM_DEBUG) color = ");
  if (CIRC_DBG) swap("    if (FOAM_DEBUG) color = ", "    color = circDbg;\n    if (FOAM_DEBUG) color = ");
  if (SEAM_DBG) swap("    if (FOAM_DEBUG) color = ", "    color = " + [
    "vec3(1.0 - farW, clamp(fpM, 0.0, 1.0), farW)",
    "vec3(vSeamDbg.x, vSeamDbg.y, mod(dot(floor((vSea.xy + 0.5 * fftL) / (fftL / 16.0)), vec2(1.0)), 2.0))",
    "vec3(vSea.w, vSea.z / 8.0, 0.0)",
    "vec3(vShW, clamp(seamBk.x, 0.0, 1.0), seamBk.y)",
    "vec3(vSeamDbg.z, seamBk.y, fract(vSwU.x))",
    "vec3(swFresh, swOld, fa)", "seamU", "seamC", "seamF", "vec3(1.0 - pow(Fm, 0.8), detail, fa)", "vec3(vSeamDbg.w, vSeamDbg.z, 0.5 + atan(vSea.y - uIslandC.y, vSea.x - uIslandC.x) / 6.2831853)"][SEAM_DBG - 1] + ";\n    if (FOAM_DEBUG) color = ");
  if (SURF_DBG === 5) swap("    if (FOAM_DEBUG) color = ", "    color = vec3(fa, FrS * seen, clamp(glintRadiance * PHYS_GLINT * uGlitM, 0.0, 1.0));\n    if (FOAM_DEBUG) color = ");
  swap("clamp(Kf.x / max(max(Kf.x, Kf.y), 1e-3), 0.0, 1.0), farW);", "clamp(Kf.x / max(max(Kf.x, Kf.y), 1e-3), 0.0, 1.0), farW);\n    freshV = max(freshV, swFresh);" + (BEACH_SURF ? `
    // (The beach island, far off (farW): the lace is under a pixel and the far path draws the mip-averaged
    // mask, 0.9 F^0.8, mixed toward the milky water by how fresh it is. The bar's surf (a mask of 0.4 to
    // 0.7, a band 150 to 250 m from the eye on the 1000 m sea) came out a grey veil, and drawn instead as an
    // opacity of 0.95 wherever the mask passed 0.5, a roller or swash bore (0.56 to 0.8 inside its outline)
    // was a smooth white sliver with a crisp edge (in a 230 m top view all the inner band is far); cut by a
    // noise threshold it was binary confetti. So far off the surf is a band of its own: its core where the
    // mask is, the outline frayed softly by a world noise drawn out 3 to 1 along the crest (round the
    // island) with cells at least 1.2 m (4 px) across, and inside it the same noise only varies it: 0.75 to
    // 1 of the opacity, 0.6 to 1 of the fresh foam's brightness. No hard edge anywhere.)
    if (uIsC.x > 0.5) {
      // (Its cells were max(1.2, 4 fpM) across, and fpM, the pixel's footprint on the drawn surface, changes
      // from one displaced triangle to the next: the noise was rescaled triangle by triangle, in straight-
      // edged blocks. And its along-crest coordinate, dot(p, the tangent round the island) with p from the
      // island's middle, is 0 everywhere: the noise only ran outward. Now the footprint is that of the flat
      // sea at this distance and angle (the pixel's own ray angle, which no triangle changes), the noise runs
      // round the island as crestNoise does (a whole number of cells, so nothing changes across atan's cut)
      // at two power-of-two cell sizes either side of max(1.2, 4 fp), mixed by where between them it is.)
      float sF = max(swFresh, swOld);
      vec3 vF = normalize(vWorld - eye);
      float fpS = length(vWorld - eye) * max(length(dFdx(vF)), length(dFdy(vF))) / max(abs(vF.y), 0.05);
      float lvF = log2(max(4.0 * fpS, 1.2) / 1.2), l0F = floor(lvF);
      vec2 rIF = vSea.xy - uIslandC;
      float thF = atan(rIF.y, rIF.x) / 6.2831853, rF = length(rIF), cAF = max(6.2831853 * 1.4 * uIsC.w, 1.0);
      float nF = 0.0;
      for (int lv = 0; lv < 2; lv += 1) {
        float scF = 1.2 * exp2(l0F + float(lv));
        float pA = max(floor(cAF / (3.0 * scF) + 0.5), 1.0), pB = max(floor(2.1 * pA + 0.5), 1.0);
        float nL = 0.65 * crestNoise(thF * pA + 17.0, rF / scF + 17.0, pA) + 0.35 * crestNoise(thF * pB + 29.0, 2.1 * rF / scF + 29.0, pB);
        nF += nL * (lv == 0 ? 1.0 - (lvF - l0F) : lvF - l0F);
      }
      // (two different noises mixed lose contrast toward the middle: give it back, as the shore turn does)
      { float wF = lvF - l0F; nF = 0.5 + (nF - 0.5) / sqrt(wF * wF + (1.0 - wF) * (1.0 - wF)); }
      float coreF = smoothstep(0.06, 0.45, sF + 0.3 * (nF - 0.5));
      float laceF = smoothstep(0.2, 0.8, nF);
      fa = max(fa, farW * 0.95 * coreF * mix(0.75, 1.0, laceF));
      freshV = max(freshV, farW * coreF * mix(0.6, 1.0, laceF));${SEAM_DBG === 9 ? "\n      seamF = vec3(clamp(fpM, 0.0, 1.0), clamp(fpS, 0.0, 1.0), nF);" : ""}
    }` : ""));
  return src;
}
// v0.14 #131 step 3 (?flip=1 with island=1 only): the sea's fragment stage also draws the FLIP boxes' meshes (fftView.js,
// FLIP_VERT_MAIN). vFlip.y marks a mesh pixel: its normal is turned to the eye (a lip's underside, a barrel's roof)
// and it is drawn with vFlip.x of its opacity. No sampler is added.
function flipSeaFs(src) {
  if (!FLIP_FS) return src;
  const decl = "in vec3 vNormal;", head = "void main() {";
  const i = src.indexOf(decl), m = src.lastIndexOf(head);
  if (i < 0 || m < 0 || src.indexOf(decl, i + 1) >= 0) throw new Error("flip: the sea shader changed under it");
  src = src.slice(0, m) + "void seaMainF() {" + src.slice(m + head.length);
  src = src.replace(decl, "in vec3 vNormalF;\nin vec4 vFlip;\nin vec3 vFlipL;\nin vec3 vFlipS;\nvec3 vNormal;");
  // (step 8) the lip's shadow (vFlipS.x: the sun past the box's own lip, fftView.js flipLipHit) on the bed under it and on
  // the face's own sunlit body; the mouth (vFlipS.y): the face under the lip mirrors the lip's water, not the sky
  for (const [a, b] of [["    float shB = shadowVis(vWorld + dr * tb);", "\n    shB *= clamp(vFlipS.x, 0.0, 1.0);"], ["    body *= mix(0.42, 1.0, shSurf);", ""], ["    float seen = smoothstep(-0.02, 0.06, Rr.y);", "\n    seen *= 1.0 - clamp(vFlipS.y, 0.0, 1.0);"]]) {
    if (src.split(a).length !== 2) { console.info("[flip] sea shader: a step-8 hook was not found: " + a.trim()); continue; }
    src = b ? src.replace(a, a + b) : src.replace(a, "    shSurf *= clamp(vFlipS.x, 0.0, 1.0);\n" + a);
  }
  // (step 7, brief: the jet coloured by its real thickness) A box's mesh pixel over the barrel's cavity (vFlipL, from the
  // box's columns: the jet's underside over the first surface, fftView.js flipZ) is not a column of water down to the sand:
  // the view goes through the lip's own water only (its thickness, along the refracted ray, at most 3 x it), then across
  // the air of the cavity to the face's water beyond (the water's own colour, Rcol), which lies in the lip's shadow (the
  // column's shade, the same tint the face under the lip takes). The bed, its sand and its marker are not seen through it.
  const cv = "    // v30.6 aeration: bubbles are bright";
  if (FLIP_THICK && src.split(cv).length === 2) src = src.replace(cv, `    if (vFlipL.x > 0.01) {
      float cK = clamp(vFlipL.x, 0.0, 1.0), Lh = vFlipL.y / max(vFlipL.x, 1e-3);
      float Lp = min(Lh / max(abs(dr.y), 0.2), 3.0 * Lh);
      vec3 Tl = exp(-KdW * (Lh + Lp));
      vec3 cav = Rcol * mix(vec3(1.0), vec3(${FLIP_TINT.map((v) => v.toFixed(3)).join(", ")}), clamp(${FLIP_SH.toFixed(3)} * vFlipL.z, 0.0, 1.0));
      Rw = mix(Rw, Rcol * (1.0 - Tl) + cav * Tl, cK);
    }
` + cv);
  else if (FLIP_THICK) console.info("[flip] sea shader: the cavity hook was not found (the jet's thickness is off)");
  // the sea's foam cover is faded out over the island's shallows (foamSh); where a box has laid its foam it is shown
  const fo = "    dense *= foamSh; resid *= foamSh; freshK *= foamSh; halo *= foamSh;";
  if (src.split(fo).length === 2) src = src.replace(fo, "    foamSh = max(foamSh, clamp(vFlip.z, 0.0, 1.0));\n" + fo);
  // (step 4) whitewater from the box: a mesh pixel's aeration (vFlip.y - 1) and the sheet's column aeration (vFlip.x) are
  // foam cover, drawn with the sea's own fresh-foam look (opaque, lit white). No sampler.
  const fc = "    color = mix(waterB, foamCol, fa);";
  if (src.split(fc).length === 2 && FLIP_FOAM) src = src.replace(fc, `    { float fwF = vFlip.y > 0.5 ? smoothstep(0.08, 0.5, ${(1 + FLIP_WW).toFixed(3)} * (vFlip.y - 1.0)) : smoothstep(0.05, 0.6, ${(1 + FLIP_WW).toFixed(3)} * vFlip.x);
      if (fwF > 0.0) {
        // (brief 26) a world-anchored two-octave noise breaks the edge: thick aeration covers, thin only on the noise's peaks
        // (lace with holes); a ring of lace at the leading edge; at most 0.9 so the water shows through
        vec2 fp = vSea.xy * 1.6; float fn = 0.0, am = 0.6;
        for (int k = 0; k < 2; k++) {
          vec2 fi = floor(fp), ff = fract(fp); ff = ff * ff * (3.0 - 2.0 * ff);
          float a00 = fract(sin(dot(fi, vec2(127.1, 311.7))) * 43758.5453), a10 = fract(sin(dot(fi + vec2(1.0, 0.0), vec2(127.1, 311.7))) * 43758.5453);
          float a01 = fract(sin(dot(fi + vec2(0.0, 1.0), vec2(127.1, 311.7))) * 43758.5453), a11 = fract(sin(dot(fi + vec2(1.0, 1.0), vec2(127.1, 311.7))) * 43758.5453);
          fn += am * mix(mix(a00, a10, ff.x), mix(a01, a11, ff.x), ff.y); fp = fp * 2.3 + 7.1; am = 0.4;
        }
        float thr = 0.12 + 0.7 * (1.0 - fn);
        float fwL = smoothstep(thr - 0.12, thr + 0.12, fwF);
        float ring = smoothstep(0.05, 0.25, fwF) * (1.0 - smoothstep(0.3, 0.55, fwF)) * smoothstep(0.55, 0.72, fn);
        float fw = max(fwL, ring);
        // the inside of a thick patch is not flat paper either: the noise shades its white and its cover a little
        foamCol = mix(foamCol, foamWhiteG, 0.9 * fw * (0.72 + 0.28 * fn)); fa = max(fa, 0.9 * fw * (0.8 + 0.2 * fn));
      } }
` + fc);
  else if (src.split(fc).length === 2) src = src.replace(fc, `    { float fwF = vFlip.y > 0.5 ? smoothstep(0.08, 0.5, ${(1 + FLIP_WW).toFixed(3)} * (vFlip.y - 1.0)) : smoothstep(0.05, 0.6, ${(1 + FLIP_WW).toFixed(3)} * vFlip.x);
      if (fwF > 0.0) { foamCol = mix(foamCol, foamWhiteG, 0.85 * fwF); fa = max(fa, fwF); } }
` + fc);
  else console.info("[flip] sea shader: the foam hook was not found (whitewater from the box is off)");
  return src + `
void main() {
  vNormal = vNormalF;
${FLIP_FULLMESH ? "  if (vFlip.y < 0.5 && vFlipS.z > 0.985) discard;   // (brief 15) inside a box its mesh draws the water\n" : ""}  if (vFlip.y > 0.5) {
    if (vFlip.x < 0.004${FLIP_MESHDBG ? " && false" : ""}) discard;
    if (dot(vNormalF, eye - vWorld) < 0.0) vNormal = -vNormalF;
  }
  seaMainF();
  if (vFlip.y > 0.5) fragColor.a *= clamp(vFlip.x, 0.0, 1.0);${FLIP_SH > 0 ? `
  // (step 6, brief item 2) the box's own barrel: the face under its lip and the jet's underside are shaded by the water
  // hanging over them (vFlip.w, from the box's columns: fftView.js flipZ), darker and bluer, as the drawn lip's
  // barrel is (its skin and vLipSh)
  fragColor.rgb *= mix(vec3(1.0), vec3(${FLIP_TINT.map((v) => v.toFixed(3)).join(", ")}), clamp(${FLIP_SH.toFixed(3)} * vFlip.w, 0.0, 1.0));` : ""}${FLIP_MESHDBG ? `
  if (vFlip.y > 0.5) { bool fr = dot(vNormalF, eye - vWorld) > 0.0; float l = 0.45 + 0.55 * clamp(0.5 + 0.5 * (fr ? vNormalF.y : -vNormalF.y), 0.0, 1.0); fragColor = vec4((fr ? vec3(1.0, 0.0, 1.0) : vec3(1.0, 0.9, 0.0)) * l, 1.0); }` : ""}${FLIP_DBG8 ? `
  fragColor = vec4(vec3(clamp(vFlipL.x, 0.0, 1.0), clamp(vFlipS.z, 0.0, 1.0), 1.0 - clamp(vFlipS.x, 0.0, 1.0)) + vec3(clamp(vFlipS.y, 0.0, 1.0)) * 0.6, 1.0);
  if (vFlip.y > 0.5) fragColor.rgb *= 0.5;` : ""}${FLIP_SHDBG ? `
  // ?flipshdbg=1: red = the barrel shade, green = a box mesh pixel (blue where its own normal faces away from the eye)
  fragColor.rgb = mix(fragColor.rgb, vec3(1.0, 0.0, 0.0), clamp(vFlip.w, 0.0, 1.0));
  if (vFlip.y > 0.5) fragColor.rgb = mix(fragColor.rgb, dot(vNormalF, eye - vWorld) < 0.0 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0), 0.35);` : ""}
}
`;
}
// v0.14 #131 step 6 (brief: transparency, a real see-through measure): ?seemark=1 (debug only; without it this adds no
// source) puts up to two black-and-white checker patches (0.5 m squares) on the bed as the sea's refracted rays see it,
// so a marker under a lip can be compared with and without, through the lip and through open water
// (tools/flip-live-shots.mjs --mode seethru). uSeeMark[i] = (world x, z of the centre, half size m, 1 on, 2 on with the squares swapped).
const SEEMARK = typeof globalThis.location !== "undefined" && new URLSearchParams(globalThis.location.search).get("seemark") === "1";
function seeMarkFs(src) {
  if (!SEEMARK) return src;
  const head = "#version 300 es\n", a = "alb = mix(alb, albShore, sandK);", m = "albM = mix(albM, albShore, shoreK);";
  if (!src.startsWith(head) || !src.includes(a) || !src.includes(m)) { console.info("[seemark] the sea shader changed: no marker"); return src; }
  const fn = `uniform highp vec4 uSeeMark[2];
highp vec3 seeMark(highp vec2 q, highp vec3 c) {
  for (int i = 0; i < 2; i += 1) {
    highp vec4 M = uSeeMark[i];
    if (M.w < 0.5 || abs(q.x - M.x) > M.z || abs(q.y - M.y) > M.z) continue;
    highp vec2 g = floor((q - M.xy) / 0.5);
    bool w = (mod(g.x + g.y, 2.0) < 0.5) == (M.w > 1.5);
    c = w ? vec3(0.9) : vec3(0.02);
  }
  return c;
}
`;
  return head + fn + src.slice(head.length).split(a).join(a + " alb = seeMark(vWorld.xz + dr.xz * tb, alb);").split(m).join(m + " albM = seeMark(vWorld.xz + dr.xz * tb, albM);");
}
function toEs3(source, stage) {
  let out = source.replace(/^#extension[^\n]*\n/gm, "");
  out = out.replace(/\btexture2D\b/g, "texture");
  if (stage === "vertex") {
    out = out.replace(/\battribute\b/g, "in").replace(/\bvarying\b/g, "out");
  } else {
    out = out.replace(/\bvarying\b/g, "in").replace(/\bgl_FragColor\b/g, "fragColor");
    out = "out highp vec4 fragColor;\n" + out;
  }
  return "#version 300 es\n" + out;
}

// Reflection tuning, kept together.
// v30a colour pass (GAD): reflection sky, body colours, facing ramp and display grade.
const V30_DEFS = [
  "#define REFL_HORIZON 0.6627, 0.7961, 0.8784", "#define REFL_ZENITH 0.3098, 0.5608, 0.7686", // GAD: #A9CBE0 -> #4F8FC4 (reflection only; backdrop stays white)
  "#define BODY_DEEP 0.004, 0.018, 0.035", "#define BODY_FACE 0.05, 0.16, 0.26", "#define BODY_LIP 0.10, 0.32, 0.44",
  "#define FACE_W 0.15", "#define AWAY_REFL 0.2",
  "#define GRADE_P 0.1023", "#define GRADE_M 0.39", "#define GRADE_G 1.0", "#define GRADE_CAP 0.77", "#define GRADE_KNEE 0.56",
  "#define GRADE_HUE 204.0", "#define SUNW_LO 0.0", "#define SUNW_HI 0.7", "#define SUNW_VY0 0.15", "#define SUNW_VY1 0.45", "#define SUN_REFL_K 0.5", "#define SUN_TROUGH_K 0.25", "#define SUN_GLINT_K 0.2", "#define SUN_EXPO_K 0.72", "#define PATCH_ROT 1.0", "#define GRADE_WK 3.5", "#define GRADE_SAT 0.82", "#define GRADE_VMAX 0.898",
].join("\n") + "\n";
const REFLECT_DEFS = V30_DEFS + "#define SKY_SEEN_LO mix(-0.04, -0.40, uStorm)\n#define SKY_SEEN_HI mix(0.14, -0.20, uStorm)\n" + "#define REFLECT_GAIN 2.4\n";
// Finer patch distance fade (metres from the eye), kept together. Set by measurement:
// at full strength out to 30-40 m its ripples drove the sun glint into frame-to-frame
// sparkle there (sub-pixel normals, and glint is too nonlinear for mips to average);
// fading over 20-40 m leaves the water from 30 m out moving exactly as without it.
// #21 (c) near detail (?neardetail=0 leaves it out): capillary ripples under the finer patch, drawn
// within 40 m of the eye only (nearDetail below), so a view from further out is the same picture.
const NEAR_DETAIL = typeof location === "undefined" || new URLSearchParams(location.search).get("neardetail") !== "0";
const FINE_DEFS = "#define FINE_FADE_NEAR (20.0 * lodScale)\n#define FINE_FADE_FAR (40.0 * lodScale)\n" + `#define NEAR_DETAIL ${NEAR_DETAIL ? 1 : 0}\n`;
// Sun lighting, kept together. These are light levels, not roughness (roughness comes
// only from roughness.js). SUN_IRRADIANCE is the display exposure of the sun's glint.
// Physically the sun is about 18 times the sky's radiance (about 11.5 in these units);
// no screen shows that, so the glint is exposed down to 0.25 (the art direction's call
// from the v25 sweep). The lobe keeps its physical shape and normalisation, so its peak
// falls as the slope spread widens. Water luminance rolls off softly from WATER_KNEE (110)
// toward WATER_MAX (135), so aged foam (about 140-165) and fresh foam (195) stay brighter.
// Beyond about 60 m the shoulder starts at WATER_KNEE_FAR (100) instead (see the glint display).
const LIGHT_DEFS = `#define UPWELL ${UPWELL_GLSL}\n#define SUN_IRRADIANCE (0.25 * (1.0 - uStorm))\n` + "#define WATER_KNEE 0.4314\n#define WATER_MAX 0.5294\n#define WATER_KNEE_FAR 0.3922\n#define SHOULDER_BLEND_NEAR (50.0 * lodScale)\n#define SHOULDER_BLEND_FAR (70.0 * lodScale)\n#define SHOULDER_FAR_N 3.0\n#define LUMA 0.2126, 0.7152, 0.0722\n#define GLINT_FADE_REF 0.03\n#define GLINT_FADE_NEAR (15.0 * lodScale)\n#define GLINT_FADE_FAR (30.0 * lodScale)\n";
// Translucency (subsurface light through thin crests), kept together. vThin is the
// physics' transmission through the crest (surface.js, TRANSLUCENCY): 0 on flat or thick
// water. Light reaching the eye through it: the sun (TRANSL_SCATTER x irradiance x a
// Henyey-Greenstein phase of (V . -L), g = TRANSL_G, strongest with the sun behind the
// wave) and the bright sky behind the crest (TRANSL_SKY). Same constants at every wind.
// The water is pulled toward a lighter green-teal (TRANSL_COLOR, luminance about 130),
// saturating softly at TRANSL_MAX, so it
// never turns white and the body stays teal; glint and foam are drawn on top as before.
// GAD 18:03: TRANSL_COLOR is back to the v28 teal and is NOT part of the 265 hue rotation (the rotated
// 0.3177, 0.5570, 0.7756 drew blue slivers ~(66,115,160) on the lips).
const TRANSL_DEFS = "#define TRANSL_COLOR 0.22, 0.60, 0.50\n#define TRANSL_G 0.7\n#define TRANSL_SCATTER 80.0\n#define TRANSL_SKY 6.5\n#define TRANSL_TIP 0.8\n#define TRANSL_MAX 0.85\n";
const LACE_DEFS = `#define BUMP_ON ${SEA_PARAMS.get("bump") === "0" ? "0.0" : "1.0"}\n#define FOAM_BUMP 2.2\n` + "#define FOAM_WHITE 0.94\n#define FOAM_HOLE_M 1.2\n#define FOAM_HOLE_AT 0.82\n#define FOAM_OLD_DIM 0.75\n#define FRESH_LO 0.1\n#define FRESH_HI 0.38\n#define CREST_ALPHA 0.9\n#define FRESH_GRAIN 0.25\n#define DIM_LACE 0.3\n#define DIM_DENSE 0.64\n#define LACE_HOLE_BASE 0.06\n#define LACE_HOLE_DENSE 0.08\n#define LACE_HOLE_SOFT 0.08\n#define LACE_CAP 0.62\n#define LACE_WARP 0.5\n#define LACE_EDGE 0.3\n#define LACE_RIDGE_LO 0.65\n#define LACE_RIDGE_HI 0.9\n#define LACE_MASK_LO 0.6\n#define LACE_SHIFT_X 2.5\n#define LACE_SHIFT_Y 1.5\n#define LACE_DASH 0.45\n#define LACE_SHOULDER 0.8\n#define LACE_FINE_LINE 0.35\n#define LACE_SH_LO 0.45\n#define LACE_SH_HI 0.65\n#define LACE_MASK_HI 0.95\n" + `#define LACE_GRAIN ${Number(new URLSearchParams(globalThis.location?.search ?? "").get("lacegrain") ?? 0.8).toFixed(3)}\n`;

// Sun glitter and sky reflection spread by the physical slope distribution (roughness.js).
// The glint adds to the water and rolls off softly below foam brightness.
// Crest glow stays on the thin lip. Neither goes white.
const FRAG = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying float vBroken;
varying float vLip;
varying float vFoam;
varying float vFlag;
varying float vRecent;
varying float vFade;
varying float vAge;
varying float vAhead;
varying float vRun;
varying float vThin;
varying vec3 vNormal;
varying vec3 vWorld;
uniform vec3 lightDir;
uniform vec3 eye;
uniform float lodScale; // #34 Detail distance (1 = as before): the camera-distance fades are multiplied by it
uniform float depth;
uniform vec3 uSkyHorM; uniform vec3 uSkyZenM; uniform vec3 uGlitM; // v30.23 sky keys (1 at 11:00)
${STORM_DECL}
uniform vec3 uSunC; uniform vec4 uWarm; uniform float uClarK; // v30.24: sun light colour / noon, warm horizon / noon + weight; clarity Kd scale for the seabed LUT
${BED_GLSL}${RIPPLE_GLSL}${SHIP_WAKE_GLSL}
uniform float showFlags;
uniform vec2 travel;
// The chop band's fine patch: slopes (dh/dx, its quarter-period partner, dh/dz, its
// partner), tiled every chopSize metres and sampled at the water's own position.
uniform sampler2D chopTex;
uniform float chopSize;
uniform float chopScale;
uniform float chopOn;
// The band's second, finer patch (about 1.05 to 0.25 m waves), its own texture and tile.
uniform sampler2D fineTex;
uniform float fineSize;
uniform float fineScale;
uniform float fineOn;
// Roughness (roughness.js): the sub-grid mss from the physics, each patch's resolved mss,
// and the share of each patch's slope variance its texture keeps at mip level 0..7.
uniform float subMss;
uniform float chopMss;
uniform float fineMss;
uniform float chopKept[8];
uniform float fineKept[8];
uniform float chopN;
uniform float fineN;
uniform float anisoMax;

// Cheap value noise. It is looked up at the water's own position (grid point plus
// the choppy shift), so it rides with the water and never depends on the camera.
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float detailL0(vec2 qw) { return 1.0 - smoothstep(0.5, 1.0, max(qw.x / 1.6, qw.y / 0.12)); }
float valueNoise(vec2 p) {
  p = mat2(0.8, 0.6, -0.6, 0.8) * p; // v30b.4: lattice rotated 37 deg off the world/grid axes (no grid-aligned noise edges)
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
vec4 patchFetch(sampler2D tex, float size, float scale, vec2 p) {
  return (texture2D(tex, p / size) * 255.0 - 128.0) * (scale / 127.0);
}
// One sampling of the patch with every wave's phase turned by psi: the real part of
// z * e^(-i psi). A phase turn keeps each wave's length, direction and speed.
vec2 chopTurn(vec4 c, float psi) {
  float cs = cos(psi);
  float sn = sin(psi);
  return vec2(c.x * cs + c.y * sn, c.z * cs + c.w * sn);
}
// Fine chop slope at world point p. The patch repeats every chopSize metres. Three
// samplings of it, each offset by an odd fraction of a tile, are each phase-turned by
// an angle that wanders slowly over the sea, then blended with weights from slow
// world-space masks. The weights' squares sum to 1 and the three are uncorrelated, so
// the ripple strength is the same everywhere, while the pattern at any point differs
// from the same point one tile away (slopes there correlate about 0.05; where ripples
// are a little stronger or weaker correlates about 0.3). Nothing scales or rotates the
// patch, so every ripple keeps the length, heading and speed the physics gave it.
//
// The same function serves the finer patch: its noise is scaled with its tile (s =
// tile / 56 m, so every mask and phase wander keeps the same size relative to the tile)
// and shifted by o, so its masks are independent of the first patch's. Measured offline
// on the 13.5 m patch: slopes one tile apart correlate 0.00 to 0.08, ripple strength
// about 0.3, the same as the first patch. For the first patch s = 1, o = 0, exactly as before.
vec4 patchRot(sampler2D tex, float size, float scale, vec2 p, float ang) {
  float cr = cos(ang), sr = sin(ang);
  vec2 q = vec2(cr * p.x - sr * p.y, sr * p.x + cr * p.y);
  vec4 g = patchFetch(tex, size, scale, q);   // (slope x re, im, slope z re, im)
  return vec4(cr * g.xy + sr * g.zw, -sr * g.xy + cr * g.zw);
}
vec2 patchSlope(sampler2D tex, float size, float scale, vec2 p, float s, float o) {
  float psiA = 6.2832 * (valueNoise(p / (41.0 * s) + (11.0 + o)) + 0.6 * valueNoise(p / (17.0 * s) + (23.0 + o)));
  float psiB = 6.2832 * (valueNoise(p / (37.0 * s) + (41.0 + o)) + 0.6 * valueNoise(p / (15.0 * s) + (53.0 + o)));
  float psiC = 6.2832 * (valueNoise(p / (33.0 * s) + (71.0 + o)) + 0.6 * valueNoise(p / (13.0 * s) + (83.0 + o)));
  float wA = valueNoise(p / (23.0 * s) + (101.0 + o)) + 0.02;
  float wB = valueNoise(p / (23.0 * s) + (117.0 + o)) + 0.02;
  float wC = valueNoise(p / (23.0 * s) + (131.0 + o)) + 0.02;
  float total = wA + wB + wC;
  // v30a banding fix: the three fetches also read the patch through rotated coordinates
  // (0, +PATCH_ROT, -PATCH_ROT rad), so the patch grid's axis-aligned features no longer line up
  // into a cross-hatch; each slope is turned back by the same angle (grad_p = R^T grad_q).
  vec2 a = chopTurn(patchFetch(tex, size, scale, p), psiA);
  vec2 b = chopTurn(patchRot(tex, size, scale, p + vec2(0.383, 0.617) * size, PATCH_ROT), psiB);
  vec2 c = chopTurn(patchRot(tex, size, scale, p + vec2(0.711, 0.229) * size, -PATCH_ROT), psiC);
  return (sqrt(wA) * a + sqrt(wB) * b + sqrt(wC) * c) / sqrt(total);
}
vec2 fineSlope(vec2 p) {
  return patchSlope(chopTex, chopSize, chopScale, p, 1.0, 0.0);
}
vec2 finerSlope(vec2 p) {
  return patchSlope(fineTex, fineSize, fineScale, p, fineSize / 56.0, 200.0);
}
#if NEAR_DETAIL
// #21 (c) near detail: the capillary and short gravity ripples (6.5 to 42 cm) the finer patch is too
// coarse to hold when the eye is a metre or two over the water. Four octaves of value noise with its
// analytic gradient, each stretched across its own heading near the wind's (crests long across the
// wind), each carried downwind at its own phase speed, their slopes added to the finer patch's. No
// texture: a 289-cell permutation hash, and four headings, so no repeat shows inside 40 m. Strength
// follows the wind; each octave goes as its wavelength nears the pixel; all of it is 0 from 40 m out.
uniform vec3 uNear; // sim time (s), wind (m/s), on
float ndHash(vec2 i) {
  i = i - floor(i / 289.0) * 289.0;
  float a = mod((34.0 * i.x + 1.0) * i.x, 289.0) + i.y;
  return mod((34.0 * a + 1.0) * a, 289.0) / 289.0;
}
vec3 ndNoise(vec2 p) {
  vec2 i = floor(p), f = p - i;
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = ndHash(i), b = ndHash(i + vec2(1.0, 0.0)), c = ndHash(i + vec2(0.0, 1.0)), d = ndHash(i + vec2(1.0, 1.0));
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * (vec2(b - a, c - a) + k * u.yx));
}
vec2 nearDetail(vec2 p, float d, float fw) {
${DETAIL011 ? `  // #104: by distance (x Detail distance) or, nearer the camera's footprint, while its longest octave still has ~6 px
  float amp = uNear.z * clamp((uNear.y - 1.0) / 9.0, 0.0, 1.3) * max(1.0 - smoothstep(12.0 * lodScale, 40.0 * lodScale, d), 1.0 - smoothstep(0.04, 0.07, fw / lodScale));`
 : `  float amp = uNear.z * clamp((uNear.y - 1.0) / 9.0, 0.0, 1.3) * (1.0 - smoothstep(12.0, 40.0, d));`}
  if (amp <= 0.0) return vec2(0.0);
  vec2 w = travel / max(length(travel), 1e-4);
  vec2 s = vec2(0.0);
  for (int o = 0; o < 4; o += 1) {
    float fo = float(o);
    float lam = 0.42 * pow(0.535, fo);            // 0.42, 0.22, 0.12, 0.064 m
    float spd = 0.8 - 0.16 * fo;                  // phase speed, m/s
    float turn = fo == 0.0 ? 0.0 : fo == 1.0 ? 0.55 : fo == 2.0 ? -0.62 : 1.05;
    float cs = cos(turn), sn = sin(turn);
    vec2 dir = vec2(w.x * cs - w.y * sn, w.x * sn + w.y * cs), per = vec2(-dir.y, dir.x);
    vec2 q = p - dir * spd * uNear.x;
    vec3 nz = ndNoise(vec2(dot(q, dir), 0.55 * dot(q, per)) / lam + vec2(17.3 * fo, 41.9 * fo));
    float keep = 1.0 - smoothstep(0.25 * lam, 0.5 * lam, fw);
    s += keep * (nz.y * dir + 0.55 * nz.z * per);
  }
  return 0.09 * amp * s;
}
#endif
// The mip level the GPU samples a patch at (texel footprint, with anisotropic filtering
// taking up to anisoMax samples along the long axis), and the slope variance kept there.
float mipLevel(vec2 uv, float n) {
#ifdef HAS_DERIV
  vec2 dx = dFdx(uv * n);
  vec2 dy = dFdy(uv * n);
  float a = dot(dx, dx);
  float b = dot(dy, dy);
  float major = max(a, b);
  float minor = min(a, b);
  return clamp(0.5 * log2(max(max(major / (anisoMax * anisoMax), minor), 1e-8)), 0.0, 7.0);
#else
  return 0.0;
#endif
}
float keptAt(float kept[8], float level) {
  float r = 0.0;
  for (int i = 0; i < 8; i += 1) r += kept[i] * max(0.0, 1.0 - abs(level - float(i)));
  return r;
}
// Sky seen in one facet: Schlick Fresnel for water (0.02 head-on, rising toward 1 at a
// glancing angle); the view ray reflected off the facet looks up a sky gradient (the
// horizon is exactly the sky we draw, deepening toward the zenith); rays reflected just
// above the horizon mostly meet the next wave instead of the sky (skySeen). Returns the
// reflected colour already weighted; w gets the weight.
// #104 the touch ripples fade as their wavelength nears two pixels (they aliased into moire far off)
float ripKeep(vec2 xz) {
#ifdef HAS_DERIV
  float lamR = 6.2832 / max(uRipP.x, 1e-3);
  return 1.0 - smoothstep(0.25 * lamR, 0.5 * lamR, length(fwidth(xz)));
#else
  return 1.0;
#endif
}
vec3 skyFacet(vec3 nn, vec3 V, out float w) {
  // v30a: the reflection sees a brighter, bluer sky than the drawn backdrop (GAD v30a).
  vec3 skyHorizon = vec3(REFL_HORIZON) * uSkyHorM;
  vec3 skyZenith = vec3(REFL_ZENITH) * uSkyZenM;
  float cosV = clamp(dot(nn, V), 0.0, 1.0);
  float fresnel = 0.02 + 0.98 * pow(1.0 - cosV, 5.0);
  vec3 R = reflect(-V, nn);
  vec3 skyR = mix(skyHorizon, skyZenith, sqrt(clamp(R.y, 0.0, 1.0)));
  w = min(fresnel * smoothstep(SKY_SEEN_LO, SKY_SEEN_HI, R.y) * REFLECT_GAIN, 1.0);
  return skyR * w;
}
${LOBE_GLSL}
uniform vec4 uBoat;
uniform vec3 uShadeSun;
${GLINT_OLD ? "" : "uniform vec3 uGlintD; // #89 the glitter's light: the sun or the moon where the dome draws it\n"}float boatShade(vec2 xz, vec3 L) {
  if (uBoat.w < 0.5 || L.y < 0.03) return 1.0;
  float horiz = max(length(L.xz), 1e-4);
  vec2 s = L.xz / horiz;
  float elev = max(L.y, 0.04);
  vec2 ctr = uBoat.xy - s * (max(uBoat.z, 0.05) * horiz / elev);
  vec2 q = xz - ctr;
  float along = dot(q, s);
  float cross = q.x * s.y - q.y * s.x;
  float len = ${SHADE.len} * horiz / elev;
  float e = along * along / (len * len) + cross * cross / (${SHADE.wid} * ${SHADE.wid});
  return mix(0.62, 1.0, smoothstep(0.35, 1.15, sqrt(e)));
}
void main() {
  vec3 nBig = normalize(vNormal);
  { vec3 rp = ripple(vWorld.xz)${DETAIL011 ? " * ripKeep(vWorld.xz)" : ""} + shipWake(vWorld.xz); nBig = normalize(nBig + vec3(-rp.y, 0.0, -rp.z) * nBig.y * 1.35); } // v30.27 ripples: a little more slope so the ring reads in wind sea
  vec3 L = normalize(lightDir);
  vec3 Lg = ${GLINT_OLD ? "L" : "dot(uGlintD, uGlintD) > 0.25 ? normalize(uGlintD) : L"}; // #89 the glint's light (the diffuse keeps L)
  // Fine chop shades the water per pixel on top of the big grid's normal (heights add,
  // so slopes add). It fades out with distance, after the texture's own mip levels
  // have already averaged away what a pixel cannot hold.
  float distEye = length(eye - vWorld);
  float chopFade = min(chopOn, 1.0) * (1.0 - smoothstep(160.0 * lodScale * max(chopOn, 1.0), 320.0 * lodScale * max(chopOn, 1.0), distEye)); // #74 chopOn > 1: light-air reach
  vec2 fs = fineSlope(vWorld.xz) * chopFade;
  // The finer patch adds its slopes to the normal only (per pixel). Its mips average
  // away waves a pixel cannot hold, and it is faded out completely by FINE_FADE_FAR
  // (40 m), before its longest waves (1.05 m) shrink to a few pixels from the 6.8 m camera.
  // Foam shaping below keeps using the first patch alone (fs), so foam cover is unchanged.
  float fineFade = min(fineOn, 1.0) * (1.0 - smoothstep(FINE_FADE_NEAR * max(fineOn, 1.0), FINE_FADE_FAR * max(fineOn, 1.0), distEye)); // #74 fineOn > 1: light-air reach
${DETAIL011 ? `#ifdef HAS_DERIV
  // #104: or while the pixel is small against the finer patch's 1 m waves (top-down and zoomed views), whatever the distance
  fineFade = max(fineFade, min(fineOn, 1.0) * (1.0 - smoothstep(0.05, 0.12, length(fwidth(vWorld.xz)) / lodScale)));
#endif
` : ""}
  // Always sampled (no branch), so its mip level comes from well-defined derivatives.
  vec2 ff = finerSlope(vWorld.xz) * fineFade;
#if NEAR_DETAIL
#ifdef HAS_DERIV
  float ndFw = length(fwidth(vWorld.xz));
#else
  float ndFw = distEye * 0.0015;
#endif
  ff += nearDetail(vWorld.xz, distEye, ndFw);
#endif
  float ny = max(nBig.y, 0.2);
#ifdef HAS_DERIV
  vec2 sBig = nBig.xz / ny;
  vec2 gridDx = dFdx(sBig);
  vec2 gridDy = dFdy(sBig);
#else
  vec2 gridDx = vec2(0.0);
  vec2 gridDy = vec2(0.0);
#endif
  // Inside the sun's glint, from GLINT_FADE_NEAR to GLINT_FADE_FAR out, the ripple
  // patches leave the normal in proportion to how strong the glint is there. At that
  // range their short, fast waves are only a few pixels across and the glint turns
  // them into frame-to-frame blinking; their slope does not vanish, it moves into the
  // glint lobe (the kept fractions below), so the roughness budget and the glint's
  // energy are unchanged. The weight comes from the glint the big grid's normal alone
  // would show with no patch slope kept; outside the glint nothing changes, and foam
  // keeps using the unfaded patch slope (fs).
  vec3 V = normalize(eye - vWorld);
  vec3 H = normalize(Lg + V);
  vec3 nGrid = normalize(nBig);
  float mssGrid = max(lobeVariance(subMss, chopMss, 0.0, fineMss, 0.0, gridDx, gridDy), 1e-4);
  float cbG = max(dot(nGrid, H), 1e-3);
  float cbG2 = cbG * cbG;
  float glintGrid = step(0.0, Lg.y) * SUN_IRRADIANCE * (0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0))
                  * exp(-((1.0 - cbG2) / cbG2) / mssGrid) / (3.14159265 * mssGrid)
                  / (4.0 * max(dot(nGrid, V), 0.05) * cbG2 * cbG2);
  float glintWeight = glintGrid / (glintGrid + GLINT_FADE_REF);
  float glintFade = 1.0 - glintWeight * smoothstep(GLINT_FADE_NEAR, GLINT_FADE_FAR, distEye);
  vec2 fsN = fs * glintFade;
  vec2 ffN = ff * glintFade;
  vec3 n = normalize(vec3(nBig.x / ny - fsN.x - ffN.x, 1.0, nBig.z / ny - fsN.y - ffN.y));
  float light = clamp(dot(n, L), 0.0, 1.0);
  float lightFoam = clamp(dot(normalize(vec3(nBig.x / ny - fs.x - ff.x, 1.0, nBig.z / ny - fs.y - ff.y)), L), 0.0, 1.0);
  float lightBig = clamp(dot(nBig, L), 0.0, 1.0);
  float shade = 0.12 + 0.88 * light;
  // palette 10:01 / GAD 10:14: v28 water-body constants rotated in CIELAB to hue 265 (Forel-Ule 2-3),
  // same L*, C*. TUNED value: the model's own upwelling hue (286.6) plus the v28 sky reflection gives
  // 284.8 in the standard view (> 10 deg off 265), so the rotation is kept (hue-test-upwelling.png).
  // v30a (GAD colour pass): hue ~200 body, no 265 rotation. Slopes turned away from the camera
  // fall to a blue-black; slopes facing it show the lit body. The sky reflection (below) lights
  // the sky-tilted slopes; a final grade (V30_GRADE) sets the display range and hue.
  vec3 trough = vec3(BODY_DEEP);
  vec3 face = vec3(BODY_FACE);
  // relative to flat water at this view angle, so distance (grazing) does not read as "away"
  float facing = smoothstep(-FACE_W, FACE_W, dot(n, V) - V.y);
  vec3 color = mix(trough, face, shade * facing);

  float lip = smoothstep(0.45, 0.85, vLip);
  float depthFade = clamp(10.0 / max(depth, 2.0), 0.2, 1.0);
  color = mix(color, vec3(BODY_LIP), lip * depthFade);
  color *= UPWELL; // storm: overcast upwelling (Kasten & Czeplak 1980); 1 under the clear sky

  // Translucency: subsurface light through thin crests (see TRANSL_DEFS).
  // Sun: irradiance (the glint's SUN_IRRADIANCE exposure) x cos(incidence) on the crest
  // x the in-water scattering phase toward the eye, Henyey-Greenstein with g = TRANSL_G
  // (forward-peaked like sea water: about 10 times stronger with the sun behind the wave
  // than behind the camera, never zero). Sky: the bright sky behind the crest, diffusely.
  float mu = dot(V, -L);
  float hg = (1.0 - TRANSL_G * TRANSL_G) / pow(1.0 + TRANSL_G * TRANSL_G - 2.0 * TRANSL_G * mu, 1.5);
  // The sunlight enters through the lip's sun-side back face (for a thin symmetric lip, the
  // visible face mirrored about the vertical), so the incidence is taken there, not on
  // flat water: strongest when the sun stands behind the lip.
  float cosBack = max(dot(normalize(vec3(-n.x, n.y, -n.z)), L), 0.0);
  float sunIn = step(0.0, L.y) * SUN_IRRADIANCE * cosBack * hg;
  // Transmission x light, saturating softly (1 - e^-x) toward TRANSL_MAX: never white.
  // Applied just before the foam (below), as part of the water body.
  // Sky part saturates per lip; the sun part is kept linear (its pixel average is taken below
  // before it saturates), so a bright, sub-pixel sunlit lip can still fill its pixel.
  float transl = TRANSL_MAX * (1.0 - exp(-vThin * TRANSL_SKY));
  float translSun = vThin * TRANSL_SCATTER * sunIn;

  // Slope spread under this pixel (roughness.js): the sub-grid mss from the physics plus
  // every resolved slope this pixel does not show through n (faded or mip-averaged patch
  // slopes, and the big grid's slope changing inside the pixel). Together they add up to
  // the Cox and Munk total at the live wind, so the light spreads as the wind rises.
  float chopKeptHere = chopFade * chopFade * glintFade * glintFade * keptAt(chopKept, mipLevel(vWorld.xz / chopSize, chopN));
  float fineKeptHere = fineFade * fineFade * glintFade * glintFade * keptAt(fineKept, mipLevel(vWorld.xz / fineSize, fineN));
  float mss = max(lobeVariance(subMss, chopMss, chopKeptHere, fineMss, fineKeptHere, gridDx, gridDy), 1e-4);

  // Reflected sky, averaged over that Gaussian spread of facet slopes around n: four
  // sigma points at plus and minus sqrt(mss) along each axis (each axis carries mss / 2),
  // which keeps the mean and the variance of the spread exactly. With no spread this is
  // the single mirror reflection of n. Sky colours stay off white, the body stays teal.
  vec2 g = n.xz / n.y;
  float spread = sqrt(mss);
  float w0; float w1; float w2; float w3;
  vec3 sky = skyFacet(normalize(vec3(g.x + spread, 1.0, g.y)), V, w0)
           + skyFacet(normalize(vec3(g.x - spread, 1.0, g.y)), V, w1)
           + skyFacet(normalize(vec3(g.x, 1.0, g.y + spread)), V, w2)
           + skyFacet(normalize(vec3(g.x, 1.0, g.y - spread)), V, w3);
  // v30a: slopes turned away from the camera keep only AWAY_REFL of the sky (blue-black backs).
  float awayK = mix(AWAY_REFL, 1.0, facing);
  // v30a.3 (GAD sun-view ruling): looking toward the sun at a glancing angle, the sky reflection
  // is softened (SUN_REFL_K, troughs SUN_TROUGH_K) so the sun band keeps dark troughs and wave
  // detail instead of washing out flat. Zero away from the sun's bearing and at steeper views.
  vec2 lookXZ = -V.xz / max(length(V.xz), 1e-4);
  float sunward = smoothstep(SUNW_LO, SUNW_HI, dot(lookXZ, normalize(L.xz + vec2(1e-5))))
                * (1.0 - smoothstep(SUNW_VY0, SUNW_VY1, V.y));
  awayK *= mix(1.0, mix(SUN_TROUGH_K, SUN_REFL_K, facing), sunward);
  float reflShare = 0.25 * (w0 + w1 + w2 + w3) * awayK;
  vec3 shadeSun = uShadeSun.y > 0.02 ? normalize(uShadeSun) : lightDir;
  float bodySh = boatShade(vWorld.xz, shadeSun);
#ifdef ISLAND_ON
  {
    // Shadow only where the bed has actually risen. Open water, including
    // the border of the heightmap, stays at 1 (no dark square).
    float risen = smoothstep(0.4, 5.0, depth - max(0.0, -vCoast.r));
    bodySh *= mix(1.0, mix(0.9, 1.0, clamp(vCoast.b, 0.0, 1.0)), risen);
  }
#endif
  color *= bodySh;
  color = color * (1.0 - reflShare) + 0.25 * sky * awayK;

  // Sun glitter (Cox and Munk 1954): radiance = E * rho * p(facet) / (4 cos(view) cos^4(beta)),
  // with p the Gaussian slope distribution of mss above, centred on this pixel's normal,
  // beta the tilt from n of the facet that mirrors the sun into the eye, and rho the
  // Fresnel reflectance at that facet. p is normalised, so as the wind rises the glints
  // widen and dim together; nothing switches on or off.
  float cb = max(dot(n, H), 1e-3);
  float cb2 = cb * cb;
  float p = exp(-((1.0 - cb2) / cb2) / mss) / (3.14159265 * mss);
  float rhoSun = 0.02 + 0.98 * pow(1.0 - clamp(dot(V, H), 0.0, 1.0), 5.0);
  float glintRadiance = step(0.0, Lg.y) * SUN_IRRADIANCE * rhoSun * p / (4.0 * max(dot(n, V), 0.05) * cb2 * cb2);
  float glintQ = exp(-((1.0 - cb2) / cb2) / mss); // #89 the facet's alignment with the mirror direction (1 at the lobe's centre)
  // Display: the glint is added on top of the water colour (white sunlight; the Fresnel
  // term already holds the reflectance, so there is no tint), then the water's luminance
  // rolls off softly above WATER_KNEE toward WATER_MAX. Below the knee nothing changes.
  // Foam is drawn after this and keeps its own colour.
  // Far out (blended in over SHOULDER_BLEND_NEAR to SHOULDER_BLEND_FAR metres, so there
  // is no seam) the shoulder starts lower, at WATER_KNEE_FAR, and follows
  // k + s (1 - (1 + o / (n s))^-n) with n = SHOULDER_FAR_N: slope 1 at the knee like the near
  // curve, but it approaches the top polynomially (n = 1 is Reinhard, large n the near
  // exponential), so the distant glint path, where many facets mirror the sun, keeps
  // compressing and shows its wave structure instead of pinning as a flat pale sheet, while
  // its brightest water still reaches above 120. The top (WATER_MAX) is the same everywhere.
  vec3 preGlint = color;
  glintRadiance *= mix(1.0, ${GLINT_OLD ? "SUN_GLINT_K" : GLINT_SUNK}, sunward); // v30a.3: narrower, dimmer sun path at a glancing look (#89: GLINT_SUNK)
  color += vec3(glintRadiance) * uGlitM;
  float waterY = dot(color, vec3(LUMA));
  float overKnee = max(waterY - WATER_KNEE, 0.0);
  float yNear = waterY > WATER_KNEE ? WATER_KNEE + (WATER_MAX - WATER_KNEE) * (1.0 - exp(-overKnee / (WATER_MAX - WATER_KNEE))) : waterY;
  float spanFar = WATER_MAX - WATER_KNEE_FAR;
  float overFar = max(waterY - WATER_KNEE_FAR, 0.0);
  float yFar = waterY > WATER_KNEE_FAR ? WATER_KNEE_FAR + spanFar * (1.0 - pow(1.0 + overFar / (SHOULDER_FAR_N * spanFar), -SHOULDER_FAR_N)) : waterY;
  float rolledY = mix(yNear, yFar, smoothstep(SHOULDER_BLEND_NEAR, SHOULDER_BLEND_FAR, distEye));
  float rollK = waterY > 1e-5 ? rolledY / waterY : 1.0;
  color *= rollK;
  vec3 glintPart = vec3(glintRadiance) * uGlitM * rollK; // the glint as displayed (GAD 10:26 clamp below)

  // Foam is a band along the top of the front face. The physics grades it 1 at the
  // break or crest and lower down the face; here it is shaped softly and broken up.
  // flagMask keeps every foam pixel inside the outline of current plus recent flags
  // (the two sets never overlap, so their sum interpolates as their union; the red and
  // amber outlines are drawn at 0.5). vFoam is the grade the foam was laid with and
  // vFade its fade (1 for fresh foam): fading raises the threshold, so old foam thins
  // toward the lip and breaks up before it loses much strength, instead of greying out.
  float marked = vFlag + vRecent;
  float flagMask = smoothstep(0.55, 0.9, marked);
  float fadeCut = 1.0 - clamp(vFade, 0.0, 1.0);
  float fadeStrength = mix(0.6, 1.0, clamp(vFade, 0.0, 1.0));
  float band = smoothstep(0.15, 0.95, vFoam);
  float amount = band * flagMask;
  // Noise frame: across the crest (travel) and along it, stretched along the crest
  // so breaks look like streaks. The fine layer fades out where it would be sub-pixel.
  vec2 t = normalize(travel);
  vec2 q = vec2(dot(vWorld.xz, t), dot(vWorld.xz, vec2(-t.y, t.x)));
  float dist = length(eye - vWorld);
#ifdef HAS_DERIV
  vec2 qw = fwidth(q);
#else
  vec2 qw = vec2(dist * 0.0012, dist * 0.0012);
#endif
  vec2 gM = vec2(0.0);
  vec2 gF = vec2(0.0);
#ifdef HAS_DERIV
  vec2 qdx = dFdx(q);
  vec2 qdy = dFdy(q);
  float qdet = qdx.x * qdy.y - qdx.y * qdy.x;
  if (abs(qdet) > 1e-10) {
    float mdx = dFdx(marked), mdy = dFdy(marked), fdx = dFdx(vFoam), fdy = dFdy(vFoam);
    gM = vec2(qdy.y * mdx - qdx.y * mdy, qdx.x * mdy - qdy.x * mdx) / qdet;
    gF = vec2(qdy.y * fdx - qdx.y * fdy, qdx.x * fdy - qdy.x * fdx) / qdet;
  }
#endif
  vec2 warpQ = vec2(LACE_SHIFT_X * (valueNoise(q * vec2(1.0 / 0.9, 1.0 / 0.6) + 261.0) - 0.5 + 0.5 * (valueNoise(q * vec2(1.0 / 0.35, 1.0 / 0.3) + 263.0) - 0.5)),
                    LACE_SHIFT_Y * (valueNoise(q * vec2(1.0 / 0.8, 1.0 / 0.5) + 267.0) - 0.5 + 0.5 * (valueNoise(q * vec2(1.0 / 0.3, 1.0 / 0.3) + 269.0) - 0.5)));
  // 01:08 GAD (cell-shaped streaks): the foam edge is perturbed with world noise before every
  // threshold, as v25 did up close, but now wherever the ~1 m edge noise is resolved
  // (detailE), not only where the 0.12 m lace is (detailL), so mid-range foam no longer
  // traces the cells in straight parallel edges. ?lacegrain=0 restores the old edges.
  float detailE = LACE_GRAIN > 0.0 ? 1.0 - smoothstep(0.5, 1.0, max(qw.x / 1.0, qw.y / 0.7)) : 0.0;
  float detailW = max(detailL0(qw), detailE);
  float markedW = marked + dot(gM, warpQ) * detailW;
  float foamW = vFoam + dot(gF, warpQ) * detailW;
  // Warped flag mask and grade for the fresh band too; never past the flag outline (0.5).
#ifdef HAS_DERIV
  float fpG = max(max(length(dFdx(vWorld)), length(dFdy(vWorld))), 1e-4);
#else
  float fpG = 0.02;
#endif
  float lg2 = log2(fpG * 2.5);
  float oG = floor(lg2);
  float nS = smoothstep(0.25, 0.75, mix(valueNoise(q / exp2(oG) + 307.0), valueNoise(q / exp2(oG + 1.0) + 311.0), lg2 - oG));
  // Pixel-scale edge jitter (~2.5 px world noise): added to every foam threshold below, so
  // even where perspective squeezes the ~1 m edge noise into a few rows, no thresholded edge
  // runs straight for more than a few pixels.
  float edgeJ = LACE_GRAIN > 0.0 ? 0.16 * (nS - 0.5) : 0.0;
  if (LACE_GRAIN > 0.0) {
    flagMask = smoothstep(0.55, 0.9, markedW) * smoothstep(0.5, 0.55, marked);
    band = smoothstep(0.15, 0.95, foamW);
    amount = band * flagMask;
  }
  float fine = 1.0 - smoothstep(25.0, 70.0, dist);
  float grain = valueNoise(q * vec2(1.0 / 0.9, 1.0 / 2.6));
  grain = mix(grain, 0.6 * grain + 0.4 * valueNoise(q * vec2(1.0 / 0.35, 1.0 / 0.9) + 17.0), fine);
  // Noise only removes foam: alpha never exceeds amount, and the core near the crest
  // (amount close to 1) stays solid while the edges and ends break up.
  float alphaFar = amount * clamp((amount - 0.6 * grain - fadeCut + edgeJ) / 0.3, 0.0, 1.0) * fadeStrength;

  // Up close a grid cell is metres wide, so the per-sample grade would paint a slab.
  // Near the camera the band is measured in metres ahead of the crest it came from
  // instead (vAhead, linear across flagged cells, rising toward cells without foam): solid at the lip, fading out over about 1.5 m down the face, and the fine noise tears
  // the lower edge and the ends. Beyond ~28 m this is not used at all, so the look at
  // range is exactly the far band above.
  // Brightest right at the lip, half by ~0.35 m down the face, nearly gone by 1.5 m.
  float lipFade = exp(-abs(vAhead) / (0.5 * mix(0.4, 1.0, clamp(vFade, 0.0, 1.0))));
  float tear = 0.55 * valueNoise(q * vec2(1.0 / 0.8, 1.0 / 2.2) + 5.0)
             + 0.45 * valueNoise(q * vec2(1.0 / 0.22, 1.0 / 0.6) + 31.0);
  // Lengthwise taper: vRun falls to 0 at the last foam sample of a run, so the band
  // thins out along the crest inside the last foam cell instead of stopping in a step.
  float lengthTaper = smoothstep(0.0, 0.9, vRun);
  float amountNear = flagMask * smoothstep(0.1, 0.6, vFoam) * lipFade * lengthTaper;
  // Tearing only removes: holes open where the band is already thin, so the lower
  // edge and the ends break up while the lip itself stays whole.
  float alphaNearFresh = amountNear * smoothstep(0.0, 0.3, amountNear - 0.5 * tear - fadeCut + edgeJ) * fadeStrength;

  // Aged foam up close. Once the crest has moved on, every sample it swept over was
  // laid as a crest (grade 1, 0 m ahead, full run), so drawing it as a lip band filled
  // the whole swept area with solid foam on grid edges. Old foam has no lip: draw it
  // as streaks along the travel direction that thin into gaps as it ages, at 0.6 to
  // 0.8 strength, with a softer mask that starts further inside the amber outline.
  // vAge is 0 for foam flagged now, but it is interpolated across a cell, so it is
  // also gated by the current flag: inside the red outline (vFlag >= 0.5) fresh foam
  // keeps exactly the lip band above; the switch to streaks happens outside it.
  float oldness = smoothstep(0.0, 0.12, vAge) * (1.0 - smoothstep(0.25, 0.5, vFlag));
  float fadeV = clamp(vFade, 0.0, 1.0);
  // 1 where a streak octave is several pixels wide, 0 where it is under a pixel.
  float detailC = 1.0 - smoothstep(0.5, 1.0, max(qw.x / 2.8, qw.y / 0.45));
  float detailF = 1.0 - smoothstep(0.5, 1.0, max(qw.x / 0.9, qw.y / 0.18));
  // 01:08 GAD: the streaks (2.8 m x 0.45 m noise, thresholded) came out as straight, hard,
  // parallel strips at mid range; their across-crest coordinate now wanders with ~1 m and
  // ~0.4 m world noise (about +-0.3 m), so no strip edge runs straight.
  vec2 qS = q + (LACE_GRAIN > 0.0 ? vec2(0.3 * (valueNoise(q * vec2(1.0 / 1.5, 1.0 / 1.0) + 413.0) - 0.5),
      0.7 * (valueNoise(q * vec2(1.0 / 0.7, 1.0 / 0.6) + 401.0) - 0.5) + 0.3 * (valueNoise(q * vec2(1.0 / 0.35, 1.0 / 0.3) + 409.0) - 0.5)) : vec2(0.0));
  // with the grain on the long streak octave is less stretched (1.8 m instead of 2.8 m)
  float streakLen = LACE_GRAIN > 0.0 ? 1.8 : 2.8;
  float streak = 0.65 * mix(0.5, valueNoise(qS * vec2(1.0 / streakLen, 1.0 / 0.45) + 53.0), detailC)
               + 0.35 * mix(0.5, valueNoise(qS * vec2(1.0 / 0.9, 1.0 / 0.18) + 71.0), detailF);
  float oldAmount = smoothstep(0.6, 1.0, marked) * smoothstep(0.1, 0.6, vFoam);
  float cover = 0.3 + 0.55 * (1.0 - fadeV);
  float strengthOld = mix(0.6, 0.8, fadeV);
  float sharpW = LACE_GRAIN > 0.0 ? 0.3 : 0.18; // softer streak edges with the grain on (GAD: no hard straight edges)
  float alphaSharp = smoothstep(cover, cover + sharpW, streak * oldAmount + edgeJ);
  // Expected cover of a sub-pixel streak pattern (noise spread about 0.2 to 0.8).
  float alphaShare = clamp((0.8 * oldAmount - cover - 0.09) / max(0.6 * oldAmount, 1e-3), 0.0, 1.0);
  // Close to the camera the streak noise's widths (0.45 m and 0.18 m) are 10 to 30 px,
  // so young old foam (low cover) filled them solid and read as pale scraps whose outline
  // followed the cell-interpolated mask (cells are 2.2 m, about 170 x 85 px at 15 m).
  // Where the lace scale is resolved, dense old foam is opened from the inside instead:
  // streaks along the travel direction whose width wanders from about 0.08 to 0.3 m and
  // whose spacing is jittered (so no regular comb shows), torn by irregular holes that
  // open more where the foam is denser, with soft edges throughout. It fades out
  // (detailL) as the lace shrinks under a pixel, so the look from about 30 m out is as
  // before. Old foam stays inside the flags: oldAmount is 0 outside them.
  float detailL = 1.0 - smoothstep(0.5, 1.0, max(qw.x / 1.6, qw.y / 0.12));
  float yJ = q.y + LACE_WARP * (valueNoise(q * vec2(1.0 / 1.4, 1.0 / 0.7) + 201.0) + 0.5 * valueNoise(q * vec2(1.0 / 0.6, 1.0 / 0.4) + 205.0));
  float widthSel = valueNoise(q * vec2(1.0 / 1.6, 1.0 / 0.7) + 211.0);
  // 02:xx GAD straight-edge bar: with the grain on the lace lines are about half as long
  // (thin 0.9 m instead of 1.7 m) so no ridge runs straight past ~20 px near the camera.
  float laceLenK = LACE_GRAIN > 0.0 ? 0.53 : 1.0;
  float laceThin = valueNoise(vec2(q.x / (1.7 * laceLenK), yJ / 0.08) + 217.0);
  float laceMid = valueNoise(vec2(q.x / (2.3 * laceLenK), yJ / 0.16) + 219.0);
  float laceWide = valueNoise(vec2(q.x / (3.2 * laceLenK), yJ / 0.3) + 221.0);
  float laceLine = mix(mix(laceThin, laceMid, smoothstep(0.2, 0.5, widthSel)), laceWide, smoothstep(0.5, 0.8, widthSel));
  // Each streak is the mid contour of its noise: a ridge, brightest in its core and soft to
  // both sides, so lines stay thin and separate instead of filling between dark gaps.
  // A finer term (about 0.05 m across) keeps the mid contour from spreading into a broad
  // core wherever the coarser noise happens to sit near its mid value over an area.
  float laceRidge = 1.0 - abs(2.0 * (laceLine + LACE_FINE_LINE * (valueNoise(vec2(q.x / 0.5, yJ / 0.05) + 289.0) - 0.5)) - 1.0);
  float holeN = 0.6 * valueNoise(q * vec2(1.0 / 0.9, 1.0 / 0.55) + 223.0)
              + 0.4 * valueNoise(q * vec2(1.0 / 0.4, 1.0 / 0.26) + 229.0);
  // Near the camera the old-foam mask is a smooth noise-thresholded alpha: the cell-
  // interpolated flag (marked) and grade (vFoam) are compared with world-space noise at
  // about 1 m and 0.35 m instead of fixed levels, so the edge wanders through the 2.2 m
  // cell rather than tracing it. The threshold never goes below LACE_MASK_LO, inside the
  // flag outline (drawn at 0.5), so foam stays on the flags.
  float edgeN = 0.6 * valueNoise(q * vec2(1.0 / 1.0, 1.0 / 0.7) + 241.0)
              + 0.4 * valueNoise(q * vec2(1.0 / 0.35, 1.0 / 0.3) + 247.0);
  float edgeAt = mix(LACE_MASK_LO, LACE_MASK_HI, edgeN);
  float gradeAt = mix(0.1, 0.55, valueNoise(q * vec2(1.0 / 0.8, 1.0 / 0.5) + 251.0));
  // The lookup itself is also displaced by world-space noise (typically +-0.4 m, up to
  // about +-0.9 m, along the travel; about 0.6 of that along the crest): inside a triangle marked and vFoam are linear, so
  // their value a displacement w away is the value here plus gradient . w, with the
  // gradient in metres solved from the screen derivatives. Where the cell ramp is steep
  // this moves the edge by up to the full displacement, so it no longer traces the cell.
  // The switch from the fresh lip band to old streaks (oldness, from the cell-interpolated
  // vAge and vFlag) is displaced the same way, so it does not cut the foam along a cell.
  vec2 gA = vec2(0.0);
  vec2 gG = vec2(0.0);
#ifdef HAS_DERIV
  if (abs(qdet) > 1e-10) {
    float adx = dFdx(vAge), ady = dFdy(vAge), gdx = dFdx(vFlag), gdy = dFdy(vFlag);
    gA = vec2(qdy.y * adx - qdx.y * ady, qdx.x * ady - qdy.x * adx) / qdet;
    gG = vec2(qdy.y * gdx - qdx.y * gdy, qdx.x * gdy - qdy.x * gdx) / qdet;
  }
#endif
  float oldnessW = smoothstep(0.0, 0.12, vAge + dot(gA, warpQ)) * (1.0 - smoothstep(0.25, 0.5, vFlag + dot(gG, warpQ)));
  oldness = mix(oldness, oldnessW, detailW);
  // Never past the flag outline (drawn at marked 0.5), whatever the displacement.
  float oldAmountL = smoothstep(0.5, 0.58, marked)
                   * smoothstep(edgeAt - 0.05, edgeAt + 0.05, markedW) * smoothstep(gradeAt - 0.08, gradeAt + 0.08, foamW);
  oldAmount = mix(oldAmount, oldAmountL, detailW);
  float denseOld = smoothstep(cover, cover + 0.18, streak * oldAmount);
  float holeAt = LACE_HOLE_BASE + LACE_HOLE_DENSE * denseOld;
  // Core at full strength, then a thinner translucent shoulder (LACE_SHOULDER of the core)
  // either side, as thin foam is: the streak is no dimmer, it just has a soft margin.
  // The bright cores are cut into short dashes (about 0.1 to 0.3 m) so no bright patch
  // grows large; the shoulders run on between them, so the streak still reads as one line.
  float laceDash = smoothstep(LACE_DASH, LACE_DASH + 0.15, valueNoise(vec2(q.x / 0.3, yJ / 0.2) + 271.0));
  // A second, independent break across the streak (about 0.08 m) splits cores that come
  // out broad where the noise sits near its mid value; they drop to the shoulder there.
  laceDash *= smoothstep(0.3, 0.42, valueNoise(vec2(q.x / 0.25, q.y / 0.08) + 281.0));
  float lace = max(smoothstep(LACE_RIDGE_LO, LACE_RIDGE_HI, laceRidge) * laceDash, LACE_SHOULDER * smoothstep(LACE_SH_LO, LACE_SH_HI, laceRidge))
             * smoothstep(holeAt, holeAt + LACE_HOLE_SOFT, holeN);
  // The fill threshold wanders near the camera so the outline does not follow the
  // 2.2 m cells in straight edges (slightly biased low, so the lace keeps about the old
  // foam cover; it can only add foam where oldAmount is already non-zero, inside flags).
  float coverJ = cover + LACE_EDGE * (valueNoise(q * vec2(1.0 / 0.7, 1.0 / 0.4) + 233.0) - 0.58) * detailW;
  alphaSharp = smoothstep(coverJ, coverJ + sharpW, streak * oldAmount + edgeJ);
  float alphaOld = mix(alphaShare, alphaSharp, detailC) * strengthOld;
  // Near the camera the lace carries the foam: each streak peaks in its core and softens
  // to its edges, and the densest foam is held to LACE_CAP so it never fills solid.
  alphaOld = mix(alphaOld, min(alphaOld, LACE_CAP) * lace, detailL);
  // The fine chop breaks up the flat fill of old streaks: on the side of each ripple
  // that rises toward the travel direction some foam is taken away. Only removes.
  float rise = dot(fs, t);
  alphaOld *= 1.0 - 0.5 * smoothstep(-0.02, 0.1, rise);
  float nearWeight = 1.0 - smoothstep(20.0, 28.0, dist);
  // Old foam takes the streak treatment at every distance, not only within 28 m: seen
  // from higher up all the water is far, and the far band drew crest-swept samples as
  // solid cells. Where a streak is narrower than a pixel its noise is replaced by the
  // share of the pixel it would cover, so distant old foam thins smoothly instead of
  // shimmering. Fresh foam (oldness 0) is exactly the near or far band as before.
  float alphaFresh = mix(alphaFar, alphaNearFresh, nearWeight);
  float alpha = mix(alphaFresh, alphaOld, oldness);
#ifdef HAS_FOAMNEAR
  // v29.1 crest foam: a breaking wave whitecaps along its whole crest line, not only at the cells
  // the break test flagged. Where breaking was flagged within ~3 cells (foamNear), the crest itself
  // (the lip field, the same crest cells that glow) carries foam, feathered on both.
  {
    float crestF = smoothstep(0.35, 0.8, vLip) * smoothstep(0.03, 0.3, foamNear(vSea.xy)) * clamp(vFoamKeep, 0.0, 1.0);
    alpha = max(alpha, CREST_ALPHA * crestF); // v30b: the whole breaking crest whitecaps (was 0.6)
  }
#endif
  // GAD (c): fading foam keeps a dim lace (alpha up to DIM_LACE, peak under 130), only
  // inside the flag outline (edgeAt >= LACE_MASK_LO 0.6).
  // GAD 06:27: no floor. The lace fades to 0 with age (fadeV) and its edge is broken up by
  // world-space noise (edgeAt / gradeAt thresholds at ~1 m and 0.35 m, as in v25), so it never
  // shows as a flat sheet with a cell outline; inside, sub-pixel lace is replaced by ~1 m noise.
  float dimLace = DIM_LACE * fadeV * smoothstep(edgeAt - 0.08, edgeAt + 0.08, marked) * smoothstep(gradeAt - 0.1, gradeAt + 0.1, vFoam)
                * mix(0.25 + 0.75 * holeN, lace, detailL);
  alpha = max(alpha, dimLace);
  // Foam grain over the whole foam range (21:55 lace bar; 01:08 GAD dense grain): world-
  // anchored value noise with cells ~2.5 px at every distance (two octaves blended by the
  // pixel footprint, so it does not swim). Lace (alpha < ~0.3): alpha x (1 - 0.8 n);
  // dense foam: weaker, alpha x (1 - 0.4 n), times a second, larger noise (~15 px).
  // Each factor is divided by its mean (QM 01:09: lingering foam already reads as lighter
  // water, so the grain must not dim it on average); alpha is capped at 1.
  // ?lacegrain=0 turns it off (LACE_GRAIN 0).
  float lg15 = log2(fpG * 15.0);
  float oL = floor(lg15);
  float nL = smoothstep(0.25, 0.75, mix(valueNoise(q / exp2(oL) + 331.0), valueNoise(q / exp2(oL + 1.0) + 337.0), lg15 - oL));
  float denseW = smoothstep(0.25, 0.45, alpha);
  // v30b: fresh foam is one crisp white sheet; the grain (the streaky texture) is kept for ageing foam only.
  float grainK = mix(FRESH_GRAIN, 1.0, oldness);
  float ampS = LACE_GRAIN * grainK * mix(1.0, 0.5, denseW);           // 0.8 lace, 0.4 dense
  float ampL = LACE_GRAIN * grainK * 0.5 * denseW;                     // 0.4 on dense only
  float grainF = (1.0 - ampS * nS) / (1.0 - 0.5 * ampS) * (1.0 - ampL * nL) / (1.0 - 0.5 * ampL);
  alpha = min(alpha * grainF, 1.0);
  // v30b crisp edges: fresh foam goes from clear to solid over a short alpha step instead of a
  // grey ramp; ageing foam keeps its soft lace (oldness 1 is exactly the old alpha).
  // ageing foam breaks into holes (its threshold rises with age) instead of turning translucent grey;
  // only where a pixel covers a lot of water (far off) does fractional cover stay as it is.
  float crispW = max(1.0 - smoothstep(0.15, 0.6, fpG), 0.6);
  float lo = mix(FRESH_LO, 0.28, oldness) + 0.3 * (nS - 0.5); // noise-broken edge (~2.5 px noise, so no edge runs straight past a few px)
  alpha = mix(alpha, smoothstep(lo, lo + FRESH_HI - FRESH_LO, alpha), crispW);
  // v30b.3 (GAD 4): big fresh patches were flat solid slabs. Inside dense fresh foam (deep inside
  // the flag outline, where only large patches reach), world noise of ~1.2 m and ~0.45 m cells
  // opens holes and darker gaps (~20% of the interior); small patches and their edges are untouched.
  {
    float interior = smoothstep(0.9, 1.0, marked) * smoothstep(0.85, 1.0, alpha) * (1.0 - oldness);
    float hn = 0.65 * valueNoise(q / FOAM_HOLE_M + 401.0) + 0.35 * valueNoise(q / (0.38 * FOAM_HOLE_M) + 409.0);
    float hole = smoothstep(FOAM_HOLE_AT, FOAM_HOLE_AT + 0.06, hn);
    float gap = smoothstep(FOAM_HOLE_AT - 0.1, FOAM_HOLE_AT, hn) * (1.0 - hole);
    alpha *= 1.0 - interior * (0.9 * hole + 0.25 * gap);
  }
  // Foam takes the fine chop's shading only where it darkens: never brighter than the
  // big grid's lighting alone would make it.
  // v30b: fresh foam is near white (luma ~236 lit, FOAM_WHITE); it dulls as it ages (FOAM_OLD_DIM).
  // v32: aged foam at albedo ~0.45 against ~0.85 fresh (Koepke), (0.45 / 0.85)^(1 / 2.2) = 0.75.
  vec3 foamColor = FOAM_WHITE * vec3(0.985, 1.0, 1.0) * (0.95 + 0.05 * min(lightFoam, lightBig)) * mix(1.0, FOAM_OLD_DIM, oldness);
  // Old streaks also take a little shade on ripple sides turned from the sun
  // (up to 15% darker). Fresh foam is not touched.
  // v30b foam volume: bubbly relief (~0.2 m and ~0.6 m cells) tilts the foam's own normal, so foam
  // catches light on its sun side and shadows in its pits instead of reading as flat paint.
  // Mean factor ~1 (fresh foam stays 230-245); faded out where the cells shrink below a pixel.
  {
    vec2 bq = q / 0.2; vec2 bq2 = q / 0.6;
    float b0 = valueNoise(bq + 71.0), bx = valueNoise(bq + vec2(0.4, 0.0) + 71.0), bz = valueNoise(bq + vec2(0.0, 0.4) + 71.0);
    float c0 = valueNoise(bq2 + 19.0), cx = valueNoise(bq2 + vec2(0.4, 0.0) + 19.0), cz = valueNoise(bq2 + vec2(0.0, 0.4) + 19.0);
    vec2 gb = vec2(b0 - bx, b0 - bz) + 0.8 * vec2(c0 - cx, c0 - cz);
    vec3 nB = normalize(nBig + FOAM_BUMP * vec3(gb.x * t.x - gb.y * t.y, 0.0, gb.x * t.y + gb.y * t.x));
    float lit = clamp(dot(nB, L), 0.0, 1.0) / max(dot(nBig, L), 0.25);
    float vis = 1.0 - smoothstep(0.08, 0.35, fpG);
    float bub = clamp(0.84 + 0.16 * lit + 0.08 * (b0 + c0 - 1.0), 0.72, 1.0); // GAD v30b.2: highlights capped (brightest foam <= 245)
    foamColor *= mix(1.0, bub, vis * BUMP_ON);
  }
  float awayFromSun = smoothstep(0.0, 0.12, dot(fs, normalize(L.xz)));
  foamColor *= 1.0 - 0.06 * awayFromSun * oldness;
  // Translucency lifts the water toward TRANSL_COLOR by the body's (non-reflected) share:
  // per channel never past it (so never white, never above about 130, and glint already
  // brighter is left alone). Where foam is drawn the aerated crest scatters that light as
  // the foam's own brightness, so none shows through: foam pixels stay exactly as before.
  // Far out a pixel covers more water than the thin tip itself (TRANSL_TIP wide): it sees
  // the tip averaged with the thicker water beside it, so the lift is scaled by
  // tip / (tip + pixel footprint), about 1 near the camera.
#ifdef HAS_DERIV
  float footprint = max(length(dFdx(vWorld)), length(dFdy(vWorld)));
#else
  float footprint = 0.0;
#endif
  float translCover = TRANSL_TIP / (TRANSL_TIP + footprint);
  // Screen-space smoothing: where the transmission changes by about its own value within
  // one pixel, the lit lip is narrower than the pixel and would alias; it is scaled down
  // in proportion. Up close a lip spans many pixels and is left as it is.
#ifdef HAS_DERIV
  translCover *= vThin / (vThin + 2.0 * (abs(dFdx(vThin)) + abs(dFdy(vThin))) + 1e-6);
#endif
  // The pixel sees cover x the lip's light. Sky part: as before. Sun part: averaged first
  // (linear radiance), then the same soft cap, so the display limit acts on the pixel.
  float sunPart = TRANSL_MAX * (1.0 - exp(-translCover * translSun));
  transl = min(1.0 - (1.0 - transl * translCover) * (1.0 - sunPart), TRANSL_MAX);
  color += UPWELL * transl * (1.0 - reflShare) * max(vec3(TRANSL_COLOR) - color, 0.0) * (1.0 - smoothstep(0.0, 0.05, alpha));
  // GAD 04:15 over-130: dense foam is dimmed, not cut: where alpha nears solid the foam
  // colour drops to DIM_DENSE of itself (about 125 instead of 190), so the foam area and
  // the lace (alpha <= DIM_LACE) are unchanged.
  // v30b: dense fresh foam is no longer dimmed (it read grey); only ageing dense foam keeps DIM_DENSE.
  foamColor *= mix(1.0, DIM_DENSE, smoothstep(0.35, 0.8, alpha) * 0.0);
  // v30a grade (water only, before the foam is laid on): luma through a contrast curve about
  // GRADE_P -> GRADE_M (power GRADE_G), soft shoulder from GRADE_KNEE (143) to the cap GRADE_CAP (196), then rebuilt at hue GRADE_HUE with
  // saturation GRADE_SAT, eased off only where full saturation cannot hold that luma (bright glints).
  {
    // Exposure rises a little with the wind's slope variance: a rough sea mirrors more sky
    // (more facets tilted toward it), so the two winds land at the same mid-tone.
    float yIn = max(dot(color, vec3(LUMA)), 0.0) * (1.0 + GRADE_WK * (subMss + chopMss + fineMss))
               * mix(1.0, SUN_EXPO_K, sunward); // v30a.3: less exposure looking into the sun at a glancing angle
    float yC = GRADE_M * pow(yIn / GRADE_P, GRADE_G);
    float yOut = yC < GRADE_KNEE ? yC : GRADE_KNEE + (GRADE_CAP - GRADE_KNEE) * (1.0 - exp(-(yC - GRADE_KNEE) / (GRADE_CAP - GRADE_KNEE)));
    float hf = (240.0 - GRADE_HUE) / 60.0;                   // hue in 180..240: R min, B max
    float satMax = (1.0 - yOut / GRADE_VMAX) / (0.9278 - 0.7152 * hf); // keeps every channel <= GRADE_VMAX (229)
    float sat = clamp(min(GRADE_SAT, satMax), 0.0, 1.0);
    vec3 hc = vec3(1.0 - sat, 1.0 - sat + sat * hf, 1.0);
    color = hc * (yOut / dot(hc, vec3(LUMA)));
    // #43: under the storm sky the graded body is rebuilt as slate green-grey, darker (0 = unchanged).
    color = mix(color, ${v3(STORM_SLATE)} * (${STORM_WATER_DIM.toFixed(4)} * yOut / ${lumOf(STORM_SLATE)}), uStorm);
  }
  // GAD 10:26 glint clamp (v29): the specular under foam is scaled by (1 - foam alpha) before the
  // foam is laid over it, so sun glitter cannot shine through lace past the foam cap.
  color = mix(color - alpha * glintPart, foamColor, alpha);

  // Break flags. Red: samples flagged now (outline at vFlag = 0.5, light red tint
  // inside, stronger on the break sample). Amber: the outline of everything flagged
  // within the fade window (current plus recent), with a light amber tint where only
  // recent. All foam sits inside the amber or red outline.
  if (showFlags > 0.5) {
#ifdef HAS_DERIV
    float w = max(fwidth(vFlag), 1e-4);
    float wm = max(fwidth(marked), 1e-4);
#else
    float w = 0.06;
    float wm = 0.06;
#endif
    vec3 red = vec3(0.78, 0.20, 0.16);
    vec3 amber = vec3(0.95, 0.66, 0.12);
    float inside = smoothstep(0.5 - w * 0.5, 0.5 + w * 0.5, vFlag);
    float insideMarked = smoothstep(0.5 - wm * 0.5, 0.5 + wm * 0.5, marked);
    float edge = 1.0 - smoothstep(w * 0.75, w * 1.75, abs(vFlag - 0.5));
    float edgeMarked = 1.0 - smoothstep(wm * 0.75, wm * 1.75, abs(marked - 0.5));
    float breakSample = smoothstep(0.08, 0.16, vBroken);
    // v30.20: red only where a cell is breaking right now; the foam set (current + recent flags)
    // is just a faint amber outline, no fill, so the overlay no longer paints the whole sea.
    color = mix(color, amber, edgeMarked * 0.25);
    color = mix(color, red, breakSample * 0.85);
  }
  gl_FragColor = vec4(color, 1.0);
}
`;

function compile(gl, type, source) {
  const shader = gl.createShader(type);
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) || "shader compile failed";
    console.error("sea shader compile failed:", log);
    throw new Error(log);
  }
  return shader;
}

export function seaFragmentSources(derivatives, island) {
  const location = { search: island ? "?island=1" : "" };
  const fragBody = (derivatives ? "#extension GL_OES_standard_derivatives : enable\n#define HAS_DERIV 1\n" : "") + REFLECT_DEFS + FINE_DEFS + LIGHT_DEFS + TRANSL_DEFS + LACE_DEFS + FRAG;
  const cpu = toEs3(fragBody, "fragment");
  // GPU physics: the patches' slope variance per mip level comes from their stats textures
  // (level L's variance at texel L; kept = level L / level 0, as keptPerLevel computes),
  // so nothing is read back. The rest of the shader is the same text.
  // (0.12 #119) the lip's shadow on the sea, from the vertex shader (fftView.js vLipSh); not under ?curl=old
  const gpu = toEs3(fragBody
    .replace("uniform float chopKept[8];\nuniform float fineKept[8];", "float chopKept[8];\nfloat fineKept[8];\nuniform highp sampler2D bandStats;")
    .replace("void main() {", `void main() {
  {
    float c0 = texelFetch(bandStats, ivec2(0, 0), 0).x;
    float f0 = texelFetch(bandStats, ivec2(0, 1), 0).x;
    for (int i = 0; i < 8; i += 1) {
      chopKept[i] = texelFetch(bandStats, ivec2(i, 0), 0).x / (c0 > 0.0 ? c0 : 1.0);
      fineKept[i] = texelFetch(bandStats, ivec2(i, 1), 0).x / (f0 > 0.0 ? f0 : 1.0);
    }
  }`), "fragment");
  const fft = toEs3((typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1" ? "#define ISLAND_ON 1\n" : "") + (island && LIP_ON ? fragBody.replace("varying float vBroken;", "varying float vBroken;\nvarying float vLipSh;") : fragBody)
    .replace("uniform float chopKept[8];\nuniform float fineKept[8];", "float chopKept[8];\nfloat fineKept[8];\nuniform highp sampler2D bandStats;")
    .replace("uniform float subMss;", "uniform float subMssU;\nvarying float vLodLost;\nfloat subMss;")
    // v31.8: do not gate vThin through smoothstep(0.14, 0.18) * 4.2. That isosurface was a
    // second hard lip. The live colour is PHYS_SEA; this path stays the continuous transmission.
    .replace("vec3 nBig = normalize(vNormal);", SHORE_ON ? SWELL_RIDE_NBIG : "vec3 nBig = normalize(mix(normalize(vNormal), seaNormalPix(vSea.xy, vSea.z), clamp(vSea.w, 0.0, 1.0)));")
    .replace("  vec2 fsN = fs * glintFade;\n  vec2 ffN = ff * glintFade;", SHORE_ON ? "  vec2 fsN = fs * glintFade * rideP;\n  vec2 ffN = ff * glintFade * rideP;" : "  vec2 fsN = fs * glintFade;\n  vec2 ffN = ff * glintFade;")
    // GAD per-pixel foam (see foamPix in fftView.js): the foam varyings become globals set per pixel.
    .replace("varying float vFoam;", "varying float vFoam;\nfloat fFoam; float rawFoam() { return vFoam; }\n#define vFoam fFoam\n")
    .replace("varying float vFlag;", "varying float vFlag;\nfloat fFlag; float rawFlag() { return vFlag; }\n#define vFlag fFlag\n")
    .replace("varying float vRecent;", "varying float vRecent;\nfloat fRecent; float rawRecent() { return vRecent; }\n#define vRecent fRecent\n")
    .replace("varying float vFade;", "varying float vFade;\nfloat fFade; float rawFade() { return vFade; }\n#define vFade fFade\n")
    .replace("varying float vAge;", "varying float vAge;\nfloat fAge; float rawAge() { return vAge; }\n#define vAge fAge\n")
    .replace("varying float vAhead;", "varying float vAhead;\nfloat fAhead; float rawAhead() { return vAhead; }\n#define vAhead fAhead\n")
    .replace("varying float vRun;", "varying float vRun;\nfloat fRun; float rawRun() { return vRun; }\n#define vRun fRun\n")
    .replace("  // Break flags. Red: samples flagged now", swellFoamSea(shoreRotSea(PHYS_SEA)) + "  // Break flags. Red: samples flagged now")
    .replace("gl_FragColor = vec4(color, 1.0);", `${typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1" ? `if (uIsland > 0.5) {
    // The beach is the bed, already in the mesh. This only paints that sand
    // and the sheet that is actually on it. It does not tint the sea, so
    // there is no teal disc and no bright ring at a radius.
    vec2 rest = vSea.xy;
    // Four taps of the analytic bed on a 1.6 m box. The mean is the height,
    // the differences are the slope. One tap per pixel let the contour follow
    // a single chord of the mesh; the box mean is smooth across triangles.
    const float eB = 0.8;
${ISLAND_PAGE_TYPE === "beach" ? `    // Beach page: the toe runs out to the wall, so the four taps ran the whole bed on nearly every sea
    // pixel. Every term below (cover, inland, dry, damp, the surf band and lip, the aeration skirt) is
    // exactly 0 once rel = box mean + grain (under 0.08) - vEta is at or below -0.68 and the box mean is
    // at or below cap - 0.35 (cap >= 0.15). The box mean is within 1.1314 uIsJ.y of the centre (uIsJ.y:
    // the bed's slope bound, island.js islandTapSlope). Where the centre is that far under, it stands in
    // for the four taps: the same zeros, the same pixel, one bed call instead of four.
    float bC = islandBed(rest);
    float bHi = bC + 1.1314 * uIsJ.y;
    bool farB = bHi + 0.08 - vEta < -0.69 && bHi < -0.21;
    float bPP = bC, bPM = bC, bMP = bC, bMM = bC;
    if (!farB) {
      bPP = islandBed(rest + vec2(eB, eB));
      bPM = islandBed(rest + vec2(eB, -eB));
      bMP = islandBed(rest + vec2(-eB, eB));
      bMM = islandBed(rest + vec2(-eB, -eB));
    }
` : `    float bPP = islandBed(rest + vec2(eB, eB));
    float bPM = islandBed(rest + vec2(eB, -eB));
    float bMP = islandBed(rest + vec2(-eB, eB));
    float bMM = islandBed(rest + vec2(-eB, -eB));
`}    float bedS = 0.25 * (bPP + bPM + bMP + bMM);
    float cap = max(uR2, 0.15);
    float inland = smoothstep(cap - 0.35, cap + 0.55, bedS);
    // Sand grain and a broader mottle move the contour, so no fade draws a
    // clean ring. Heights: the beach face drops ~0.08 m per metre.
    float grit = sfNoise(rest * 11.0);
    float grit2 = sfNoise(rest * 3.4 + 4.0);
${ROCKY_PAGE ? `    // (Rocky: the cliff foot keeps the vertex stage's waterline and no wet-sand terms.)
    float etaW = vEta;
    float onFace = 0.0, filmF = 0.0, wetF = 0.0;
` : `    // Issue #6: the solver's water and wetness at this pixel (sweSmooth), on the beach face only (above
    // the still waterline, below the dry crest). On the face the vertex stage's waterline (vEta) is the
    // film, and it too was a ramp over the mesh's triangles: here it is the same film, capped at the
    // run-up limit as the vertex caps it, read smoothly at this pixel. Below the still line vEta stays.
    float onFace = smoothstep(-0.05, 0.05, bedS);
    vec2 sweF = vec2(0.0);
    // The solver's run-up fronts are long and straight (a bore runs up the face as one line), and the
    // grid's cells still show as a faint stair along a diagonal front. A real swash mark is lobed. The
    // read is moved by a smooth world-space warp (value noise at ~3 m and ~1 m, up to ~1 m): the fronts
    // bend into lobes and cusps, fixed to the sand, and nothing is added or taken away.
    vec2 wq = vec2(sfNoise(rest * 0.33 + 3.1), sfNoise(rest * 0.33 + 17.3)) - 0.5
            + 0.5 * (vec2(sfNoise(rest * 1.05 + 5.7), sfNoise(rest * 1.05 + 29.1)) - 0.5);
    // (0.9.1 #87: up to ~1 m of warp cut the swash edge into lobes of its own, a second contour beside the
    // water's. Now ~0.15 m at most: a slight cusp.)
    if (onFace > 0.0 && bedS < cap + 0.55) sweF = ${LAND_NEW ? "shoreRead(rest)" : `sweSmooth(rest + ${SHORE091 ? "0.2" : "1.4"} * wq)`};
    float filmF = bedS > cap ? 0.0 : min(sweF.x, max(cap - bedS, 0.0));
    float etaW = mix(vEta, filmF${SWASH10 ? " + max(bedS, 0.0) * smoothstep(0.004, 0.03, filmF)" : ""}, onFace);
    float wetF = sweF.y;
`}    // Issue #6: the live water depth over the smooth bed: the film on the beach face (etaW is the
    // film there), surface minus bed in the sea. Below the still waterline the grain only roughens the
    // contour where the bed is bare or nearly so: under a few centimetres of water it is gone. With it, the thin water a
    // reef bore leaves behind it (2 to 15 cm) was cut by the ramp below into patches of dry sand
    // (a ~0.08 m grain against ~0.1 m of water), a blotchy flat behind a hard sandy step.
    float wD = max(etaW - min(bedS, 0.0), 0.0);
    // (The fine grain, ~9 cm, fades out once a pixel covers more than a few centimetres of sand: under-
    // sampled it cut the still waterline into a stair of single pixels, a hard jagged line where the
    // dark wet sand meets the light swash water.)
    float fpG = length(fwidth(rest));
${SHORE091 ? `    // 0.9.1 #87: and at every zoom the grain is gone near the live waterline (bed within ~0.1 m of the surface), the
    // mottle mostly so: zoomed in, the fine grain cut the contour into pixel stairs and the mottle into ~0.3 m teeth.
    // A swash edge is a smooth curve.
    float gK = smoothstep(0.04, 0.14, abs(bedS - etaW));
    float bedN = bedS + ((grit - 0.5) * 0.06 * (1.0 - smoothstep(0.02, 0.06, fpG)) * gK + (grit2 - 0.5) * 0.1 * mix(0.25, 1.0, gK)) * (1.0 - smoothstep(0.02, 0.08, wD) * (1.0 - smoothstep(-0.05, 0.05, bedS)));
` : `    float bedN = bedS + ((grit - 0.5) * 0.06 * (1.0 - smoothstep(0.02, 0.06, fpG)) + (grit2 - 0.5) * 0.1) * (1.0 - smoothstep(0.02, 0.08, wD) * (1.0 - smoothstep(-0.05, 0.05, bedS)));
`}    // Bed height above the live waterline. vEta is the free surface measured
    // from still water with the dry bed taken out (see the vertex shader): the
    // SWE η in the water, the film thickness on the beach face, 0 on dry sand
    // and on a still sea. So at 0 m/s rel is bedN, the still-water shore, and
    // with waves the painted waterline rises and falls with them.
    float rel = bedN - etaW;
    // Dry sand covers from just under the waterline up the face, with no
    // edge. The sea under it is the clear shallows. v32: the ramp used to run
    // to 0.7 m above still water, so up to there the sand was still part sea
    // pixel (its aeration, residual foam and sky sheen): a grey haze on dry
    // sand above the surf. It now completes ~0.3 m up, above the swash band.
    // v32 t591u: sand above the still waterline with no film on it is dry, so it is all sand.
    // The ramp alone left that strip (0 to 0.32 m up, ~4 m of beach face) 5-100% sea pixel with
    // no water there: the shallows' refraction (rocks, the floor) and sheen showed through dry
    // sand as grey translucent shapes. The ramp is kept where the swash has a film (vEta over a
    // few cm; a thinner film is damp sand, which the damp term below already darkens).
    float dryK = smoothstep(0.0, 0.08, bedN) * (1.0 - smoothstep(0.02, 0.08, etaW));
    float cover = max(max(smoothstep(-0.1, 0.32, rel), inland), dryK);
${SHORE091 && !ROCKY_PAGE ? `    // 0.9.1 #87: above the live waterline there is no water, so it is all sand; the ramp above left 30-100% sea
    // pixel up to 0.32 m over the water (wet sand under a translucent, darker sheet: a second shoreline). Now the
    // sand comes through the last 3 cm of water (thin swash is clear) and is whole at the waterline.
    cover = max(cover, smoothstep(-0.03, 0.0, rel));
` : ""}    // Issue #6: the swash sheet on the face, now (the solver's film over 4 mm to 3 cm). The sand stays
    // drawn under it (cover above): a sheet a few centimetres deep is sand seen through water, drawn
    // wet below, so its landward edge is the moving waterline.
    float filmNow = onFace * smoothstep(0.004, 0.03, filmF);
    // The rocky cliff face (vBedG.x, fftView): rock wherever a triangle reaches up to the cliff top.
${LAND_NEW ? `    // 0.13.1 #139: the land mesh is all land (its own sand, rock and wet sand below); the sea pixel paints no rock face
    if (vBedG.y > 0.5) cover = 1.0;
` : ""}${ROCKY_PAGE && !LAND_NEW ? `    cover = max(cover, smoothstep(0.0, 0.2, vBedG.x));
    // ... and anything drawn inside the cliff foot (uIsA.y) more than ~0.2 m up is the face itself: thin
    // face triangles whose corners all sit near the foot ring left a few pale specks.
    {
      vec2 rq = rest - uIslandC;
      float thq = length(rq) < 1e-3 ? 0.0 : atan(rq.y, rq.x); // (#140)
      float kq = max(1.0 + 0.055 * sin(3.0 * thq) + 0.032 * sin(5.0 * thq + 1.7) + 0.018 * sin(8.0 * thq + 0.4), 0.75);
      if (length(rq) / kq < uIsA.y + 0.1) cover = max(cover, smoothstep(0.1, 0.3, vWorld.y));
    }
` : ""}    // Damp only darkens sand that is already covering: a band a couple of
    // metres wide just above the waterline, between the dry sand and the
    // clear shallows. It never replaces the sea colour.
    float damp = smoothstep(0.0, 0.2, rel) * (1.0 - smoothstep(0.34, 0.6, rel));
    // Issue #6: the wet sand follows the water. The only wet look left on the default page (the painted
    // damp band above is off without ?smudge=1) was the sand's own wet tint, a function of bed height:
    // a still contour whatever the swash did. This is where the swash is or was a moment ago: the
    // solver's wetness memory (rises within ~0.7 s under water, then drains with a 3 s time constant,
    // 1.5 s above the run-up limit; islandGpu.js), read smoothly at this pixel (wetF, sweSmooth). The
    // sand darkens as the up-rush reaches it and pales again a few seconds after the back-wash leaves.
    // Its upper edge is the memory's own fall-off (spread over ~1 m by the filter), moved up and down
    // the face by up to a quarter by two octaves of world-space noise (~0.6 m and ~0.35 m lobes): a
    // lobed, scalloped swash mark that stays put on the sand as the camera moves. Dry sand (no memory)
    // stays dry whatever the noise. The darkening is a wide smooth ramp of the memory, no threshold:
    // darkest where the sand was wetted a moment ago, fading over a few seconds as it drains.
    float lobe = 0.7 * sfNoise(rest * 1.7 + 11.0) + 0.3 * sfNoise(rest * 2.9 + 23.0);
    float wetE = wetF * ${SHORE091 ? "(0.95 + 0.1 * lobe)" : "(0.75 + 0.5 * lobe)"};
    float wetMask = onFace * (1.0 - inland) * (uBeach > 0.5 && uBeach < 1.5 ? 0.0 : 1.0);
    // Sand high on the face holds less water and drains first, so the wet band is darkest near the
    // water and pales up the face (to 60% at the run-up limit).
    float wetLive = smoothstep(0.02, 0.95, wetE) * wetMask * mix(1.0, 0.6, smoothstep(0.0, cap, bedS));
${SHORE091 && !ROCKY_PAGE ? `    // 0.9.1 #87: one shoreline. The memory's own edge (above) is a contour of its own, so the wet sand is now led by
    // the live waterline: darkest at the water (rel 0) and fading up the face over ~2 m (rel 0.16), joined softly with
    // the memory where the back-wash has just left. It darkens only the sand (cover), never the sea pixel under it.
    {
      // (On the smooth bed, without the grain: the grain cut this ramp into blotches.)
      float nearW = 1.0 - smoothstep(0.0, 0.16, bedS - etaW);
      float memW = 0.8 * smoothstep(0.05, 0.95, wetE) * onFace * mix(1.0, 0.55, smoothstep(0.0, cap, bedS));
      wetLive = (1.0 - (1.0 - nearW) * (1.0 - memW)) * (1.0 - inland) * (uBeach > 0.5 && uBeach < 1.5 ? 0.0 : 1.0)
              * clamp(cover, 0.0, 1.0);
    }
` : ""}    // Just wetted (the memory near 1): a little glossy (below, with the bed's normal).
    float wetFresh = smoothstep(0.55, 1.0, wetE) * wetMask;
${SHORE091 && !ROCKY_PAGE ? "    wetFresh *= 1.0 - smoothstep(0.0, 0.1, bedS - etaW); // 0.9.1 #87: the water skin is at the edge, not over the whole band\n" : ""}    damp *= (1.0 - inland) * (uBeach > 0.5 && uBeach < 1.5 ? 0.0 : 1.0);
${hazeOff("wet") ? "    damp = 0.0; wetLive = 0.0; wetFresh = 0.0; filmNow = 0.0; // ?hazedbg=wet\n" : ""}    // Surf: a wide band around the *live* waterline, broken into rounded
    // blobs that drift. No film texel. Position follows incoming (refracted)
    // waves via rel; the fake time-varying still-water phase is gone.
    float swPh = foamT * 0.75 + dot(rest, vec2(0.09, 0.06)) + grit2 * 2.5;
    float c0 = 0.02;
    float band = smoothstep(c0 - 0.42, c0 - 0.12, rel) * (1.0 - smoothstep(c0 - 0.02, c0 + 0.12, rel));
    float foamN = sfNoise(rest * 1.35 + vec2(foamT * 0.16, foamT * 0.05));
    float foamN2 = sfNoise(rest * 3.2 - vec2(foamT * 0.09, foamT * 0.12) + 7.0);
    float blobs = smoothstep(0.4, 0.75, foamN * 0.6 + foamN2 * 0.4);
    // v32: the surf is the same foam language as the sea: a soft mask (the swash band, broken
    // by the drifting blobs) revealed through the sea foam's holey bubble detail (foamDetailG).
    // The edge is wide and feathered (plus fwidth), never a binary cut of the lace, so the surf
    // erodes into pits and holes. Residual surf is part-transparent; only the fresh lip (the
    // landward front of the run-up while the swash advances) is close to opaque white.
    // Cosmetic analytic surf (blobs, aeration skirt, fake swash phase). At 0 m/s
    // the water is calm: no foam. Fade in by a gentle breeze so 8–12 m/s is unchanged.
    float surfOn = (uBeach > 1.5 ? 0.0 : 1.0) * smoothstep(0.4, 6.0, uWindU);
    float surfM = band * mix(0.35, 1.0, blobs) * (1.0 - inland) * surfOn;
    float sT = 1.0 - surfM;
    float sE = 0.2 + 0.15 * (1.0 - surfM) + 1.5 * fwidth(foamDetailG);
    float surf = smoothstep(sT - sE, sT + sE, foamDetailG) * smoothstep(0.0, 0.3, surfM);
    float lip = smoothstep(c0 - 0.14, c0 - 0.04, rel) * (1.0 - smoothstep(c0 - 0.02, c0 + 0.1, rel))
              * smoothstep(0.15, 0.55, vWet) * blobs * (1.0 - inland) * surfOn;
    float surfA = surf * mix(0.4, 0.78, lip);
${hazeOff("surf") ? "    surf = 0.0; surfA = 0.0; // ?hazedbg=surf (aerS kept)\n" : ""}    // White -> turquoise aeration skirt on the water side of the surf (the open-ocean halo's
    // milky turquoise), broken by the drifting noise, dying out into the clear shallows.
    float aerS = smoothstep(c0 - 0.7, c0 - 0.3, rel) * (1.0 - smoothstep(c0 - 0.1, c0 + 0.05, rel))
               * mix(0.3, 1.0, smoothstep(0.3, 0.7, foamN)) * (1.0 - inland) * surfOn;
${hazeOff("aer") ? "    aerS = 0.0; // ?hazedbg=aer\n" : ""}${SHORE_SMUDGE ? "" : "    damp = 0.0; surf = 0.0; surfA = 0.0; aerS = 0.0; // the painted shore ring is off (?smudge=1 draws it)\n"}    // Rocky: the painted surf, its aeration skirt and the damp band belong at the water's edge, not up the
    // cliff face: off on the face triangles (vBedG.x, 1 at the cliff top; 0 off the rocky type).
${ROCKY_PAGE ? "    { float rockF = smoothstep(0.1, 0.5, vBedG.x); surf *= 1.0 - rockF; surfA *= 1.0 - rockF; aerS *= 1.0 - rockF; damp *= 1.0 - rockF; }\n" : ""}    if (cover > 0.002 || surf > 0.002 || aerS > 0.002) {
      // Dry and wet sand blended on the smooth contour, not the vertex height.
      vec3 sand = sfSandShore(rest, bedN${SHORE_SMUDGE ? "" : " + 0.45"}, bedN);
      vec3 nBed = normalize(vec3(-(bPP + bPM - bMP - bMM) * 0.5, 2.0 * eB, -(bPP + bMP - bPM - bMM) * 0.5));
      float ndl = clamp(dot(nBed, normalize(lightDir)), 0.0, 1.0);
      sand *= 0.94 + 0.1 * ndl;
${ROCKY_PAGE ? `      {
        // Rocky: the crown's relief shaded a little harder than sand, and the cliff (the drawn triangle's own
        // normal, steep) lit by its own facing with faint vertical striations, so it reads as a rock face.
        vec3 nG = normalize(cross(dFdx(vWorld), dFdy(vWorld)));
        if (nG.y < 0.0) nG = -nG;
        // (The drawn face runs from the cliff top to the water at its foot, about 55 degrees: steep from ~25.)
        float steep = smoothstep(0.1, 0.35, 1.0 - nG.y);
        vec2 rr = rest - uIslandC;
        float arc = atan(rr.y, rr.x) * length(rr);
        float stri = 0.6 * sfNoise(vec2(arc * 2.2, vWorld.y * 0.35)) + 0.4 * sfNoise(vec2(arc * 6.0, vWorld.y * 0.8 + 3.0));
        float ndlG = clamp(dot(nG, normalize(lightDir)), 0.0, 1.0);
        // Crown: the relief's own height (rockRelief, island.js) darkens its hollows and lifts its knobs.
        float crownW = 1.0 - smoothstep(0.75, 1.0, length(rr) / max(uIsA.x, 1.0));
        float knob = 0.5 + 0.5 * rockRelief(rr.x / uIsC.y, rr.y / uIsC.y);
        float crownK = (0.62 + 0.6 * ndl) * mix(1.0, 0.72 + 0.5 * knob, crownW);
        sand *= mix(crownK, (0.42 + 0.6 * ndlG) * (0.72 + 0.45 * stri), steep);
      }
` : ""}      color = mix(color, sand, clamp(cover, 0.0, 1.0));
      glWhite *= 1.0 - clamp(cover, 0.0, 1.0); // #89 no glint core on the sand
      // Damp sand is darker and a little warmer (water in the pores), not a cool grey film.
      color = mix(color, color * vec3(0.76, 0.72, 0.66), damp * smoothstep(0.1, 0.6, cover) * 0.7);
      // (wetLive and filmNow are only on the face, above the still waterline: the sea pixel that shows
      // through gaps in the cover there is the same water over the same sand, and darkens with it.)
      // Under the running sheet the sand is a touch less dark (the water over it is lit), so the
      // darkest sand is just landward of the water, where it has only just drained. Warm: water in the
      // pores darkens and saturates the sand, it does not grey it.
      color = mix(color, color * vec3(0.74, 0.68, 0.59), wetLive * (1.0 - damp * 0.7) * (1.0 - 0.15 * filmNow) * ${SHORE_OLD ? "0.68" : "0.82"}); // v32-realism3 #35: 0.68 -> 0.82
      // Issue #6: sand under the running sheet is a little cooler (seen through a few centimetres of
      // water), so the sheet's landward edge, the moving waterline, shows against the wet sand it
      // leaves behind.
      color = mix(color, color * vec3(0.92, 0.97, 0.98), filmNow * (1.0 - inland) * 0.6);
      // Freshly wet sand has a thin water skin: a soft sun highlight and a little sky sheen on the bed's
      // smooth normal (the box taps above), fading as it drains.
      if (wetFresh > 0.002) {
        vec3 Vw = normalize(eye - vWorld);
        vec3 Hw = normalize(Vw + normalize(lightDir));
        float spw = pow(max(dot(nBed, Hw), 0.0), 48.0);
        float frw = 0.02 + 0.98 * pow(1.0 - max(dot(nBed, Vw), 0.0), 5.0);
${SHORE091 ? `        // 0.9.1 #87: looking straight down the sky sheen on a flat skin is the sky overhead at normal incidence, a dull
        // ~2% (frw) and the sun far off the half vector: the x1.4 boost read as blotchy white. Calmer as N.V nears 1.
        float topK = mix(1.0, 0.35, smoothstep(0.8, 0.97, dot(nBed, Vw)));
` : ""}        color += wetFresh * clamp(cover, 0.0, 1.0) * ${SHORE_OLD ? "1.0" : SHORE091 ? "1.1 * topK" : "1.4"} * (0.18 * spw * vec3(1.0, 0.96, 0.88) + 0.22 * frw * vec3(0.70, 0.78, 0.86)); // #35: glossier
      }
      // The milky aeration skirt belongs to the water: only on the part of the pixel that is still sea.
      vec3 milkyS = mix(color, vec3(0.60, 0.86, 0.85), 0.55);
      color = mix(color, milkyS, 0.4 * aerS * (1.0 - surfA) * (1.0 - clamp(cover, 0.0, 1.0)));
      vec3 surfC = mix(mix(color, vec3(0.60, 0.86, 0.85), 0.5), foamWhiteG * (0.9 + 0.1 * ndl), smoothstep(0.15, 0.7, surf) * mix(0.75, 1.0, lip));
      color = mix(color, surfC, clamp(surfA, 0.0, 0.78));
    }
${SHORE_OLD ? "" : `    // v32-realism3 #35 (Michael: "the shoreline is super hard to see"): the waterline. A thin bright line of foam and
    // bubbles where the water is 1-5 cm deep at the live edge (rel, the bed above the solver's surface: it runs up
    // and drains back with the swash), brightest on a fresh run-up front (the film just arrived over sand), broken by
    // drifting noise and the foam detail so it is a lace, not an outline; and just seaward of it the water darkens a
    // touch where it first gets deep enough to absorb and refract. Off on dry sand, inland and up a rocky cliff.
    {
${SHORE091 ? `      // 0.9.1 #87: thin (water 0 to 3.5 cm deep) and anti-aliased: both edges are ~2 px wide on screen (fwidth of
      // rel), and once the line is under a pixel wide it fades by its coverage instead of aliasing into stairs.
      float aw = clamp(fwidth(rel), 0.0005, 0.03);
      float wl = (1.0 - smoothstep(0.0175 - aw, 0.0175 + aw, abs(rel + 0.0175))) * min(0.0175 / aw, 1.0);
` : `      float wl = smoothstep(-0.055, -0.02, rel) * (1.0 - smoothstep(-0.012, 0.006, rel));
`}      float runF = onFace * smoothstep(0.003, 0.012, filmF) * (1.0 - smoothstep(0.02, 0.05, filmF)) * smoothstep(0.3, 0.8, wetF);
${SHORE091 ? "      // (0.9.1 #87: the fresh run-up film (runF) is no longer drawn as foam: over the whole wet band it was blotchy white.\n      // The line is only at the live edge.)\n" : "      wl = max(wl, 0.8 * runF);\n"}      float brk = smoothstep(${SHORE091 ? "0.35, 0.65" : "0.3, 0.7"}, 0.6 * sfNoise(rest * 2.3 + vec2(foamT * 0.11, -foamT * 0.07)) + 0.4 * foamDetailG);
      float keep = (1.0 - inland) * ${LACE10 ? "max(smoothstep(0.3, 3.0, uWindU), smoothstep(0.25, 1.2, 2.8284 * length(uSurfA0)))" : "smoothstep(0.3, 3.0, uWindU)"}${ROCKY_PAGE ? " * (1.0 - smoothstep(0.1, 0.5, vBedG.x))" : ""};
${LACE2 ? `      // 0.10 #97 round 2: the line alone (0-3.5 cm of water, broken by brk) read as a thin dotted thread at wind 0. Behind
      // it, a lace band over the first ~40 cm of water at the live edge (rel follows the solver, so it runs up and drains
      // with the swash): a noise field cut at a threshold that rises with depth, so it is dense at the edge and breaks into
      // holes and threads seaward. The cut is anti-aliased by the field's own fwidth (the 0.9.1 lace), the band's landward
      // edge by rel's, and it fades out by depth, so there is no hard white line. The line itself is less broken.
      {
        float dW = -rel;
        float envL = smoothstep(-aw, aw, dW) * (1.0 - smoothstep(0.12, 0.42, dW));
${FOAM011 ? `        float fpL = max(length(dFdx(rest)), length(dFdy(rest)));
        float nL = 0.55 * sfLace(rest, vec2(-foamT * 0.09, foamT * 0.13), fpL) + 0.45 * foamDetailG;
        float thL = mix(0.38, 0.7, smoothstep(0.0, 0.42, dW)), fnL = max(fwidth(nL) * 1.5, 0.05);
        envL *= 1.0 - cover; // only over visible water
` : `        float nL = 0.55 * sfNoise(rest * 5.1 + vec2(-foamT * 0.09, foamT * 0.13)) + 0.45 * foamDetailG;
        float thL = mix(0.38, 0.7, smoothstep(0.0, 0.42, dW)), fnL = max(fwidth(nL), 0.002);
`}
        float laceL = smoothstep(thL - fnL, thL + fnL, nL) * mix(0.55, 1.0, smoothstep(0.25, 0.7, nL));
        wl = max(wl * mix(0.3, 1.0, brk), 0.85 * envL * laceL);
      }
${SHOREFOAM ? `      shoreFoamW = clamp(1.25 * wl * keep, 0.0, 1.0); // #110: the lace's core (0.85) fully white
      color = mix(color, foamWhiteS, shoreFoamW);
` : `      color = mix(color, foamWhiteG * 0.95, clamp(${SHORE_WL.toFixed(3)} * wl * keep, 0.0, 0.85));
`}` : `      color = mix(color, foamWhiteG * 0.95, clamp(${SHORE_WL.toFixed(3)} * wl * ${SHORE091 ? "brk" : "mix(0.3, 1.0, brk)"} * keep, 0.0, 0.85));
`}
${SWASH10 ? `      // 0.10 #97: the up-rush carries its foam. A bore that collapses on the face runs up as a thin sheet with a
      // foaming front: lace, thick at the leading edge and thinning back to where the sheet is ~25 cm deep, there
      // while the sheet runs up the face (the solver's own flow, toward the land at over ~0.3 m/s) and breaking up
      // into a few drifting flecks once it turns and drains.
      if (onFace > 0.0 && filmF > 0.003) {
        vec2 inl = uIslandC - rest;
        float uOn = dot(sweFlux(rest), inl / max(length(inl), 1e-3)) / max(filmF, 0.03);
        float rush = max(smoothstep(0.3, 1.5, uOn), 0.22 * smoothstep(0.3, 0.8, wetF));
        float nearE = 1.0 - smoothstep(0.02, 0.14, filmF);
        float sheetF = onFace * smoothstep(0.003, 0.015, filmF) * (1.0 - smoothstep(0.08, 0.28, filmF)) * rush * (1.0 - inland)${FOAM011 ? " * (1.0 - cover)" : ""};
        // (the sea foam's own bubble lace, foamLace: 0.6 m pits and 0.17 m pits, laid on the sand and broken into
        // patches by a slow drifting noise)
        const mat2 Rl2 = mat2(0.809, 0.588, -0.588, 0.809), Rl3 = mat2(0.276, -0.961, 0.961, 0.276);
        vec4 l2 = texture(foamLace, Rl2 * rest / 12.0 + 0.31), l3 = texture(foamLace, Rl3 * rest / 3.5 + 0.67);
        float lace = clamp(((0.5 * l2.a + 0.22 * l3.a) * (1.0 - 0.4 * l2.g) - 0.04) / 0.6, 0.0, 1.0);
        lace = 0.7 * lace + 0.3 * sfNoise(rest * 0.9 + vec2(foamT * 0.13, -foamT * 0.08));
        float th = mix(0.8, 0.22, sheetF * mix(0.5, 1.0, nearE));
        float lw = 0.08 + 1.5 * fwidth(lace);
${SHOREFOAM ? `        { float sw = smoothstep(0.0, 0.15, sheetF) * smoothstep(th - lw, th + lw, lace); shoreFoamW = max(shoreFoamW, sw); color = mix(color, foamWhiteS, sw); } // #110
` : `        color = mix(color, foamWhiteG * 0.95, 0.9 * smoothstep(0.0, 0.15, sheetF) * smoothstep(th - lw, th + lw, lace));
`}
      }
` : ""}
      float edgeD = smoothstep(-0.3, -0.08, rel) * (1.0 - smoothstep(${SHORE091 ? "-0.05 - aw, -0.015 + aw" : "-0.05, -0.015"}, rel));
      color *= 1.0 - ${SHORE_WL_DARK.toFixed(3)} * edgeD * (1.0 - inland)${SHOREFOAM ? " * (1.0 - shoreFoamW)" : ""};
    }
`}${CREST_DIR ? `    // ?crestdir=1: colour the water by horizontal slope direction so reef-crest bending is obvious.
    {
      vec2 sl = vNormal.xz;
      float ang = atan(sl.y, sl.x);
      vec3 wheel = 0.5 + 0.5 * vec3(cos(ang), cos(ang + 2.094395), cos(ang + 4.18879));
      float wC = 0.62 * (1.0 - smoothstep(0.2, 0.85, cover));
      color = mix(color, wheel, wC);
    }
` : ""}${SHORE_DBG >= 0 ? `    // ?shoredbg=1: the bake itself on the water. Crest lines of cos(S) (white crest, blue trough,
    // as in the reference figures), dimmed where the baked amplitude is low, red where it is above 1.
    {
      vec3 oS = mix(vec3(0.03, 0.19, 0.42), vec3(0.97), 0.5 + 0.5 * cos(vShoreDbg.x));
      oS *= mix(0.3, 1.0, clamp(vShoreDbg.y, 0.0, 1.0));
${WRAPSEAM_OLD ? "" : `      // (0.10 #98 seam) no stripes where the bake hands the sea no wave at all (an arrival's cut line): the phase there is no wave's
      oS = mix(vec3(0.05, 0.08, 0.13), oS, smoothstep(0.0, 0.12, vShoreDbg.y));
`}      oS = mix(oS, vec3(0.95, 0.22, 0.08), 0.6 * clamp(vShoreDbg.y - 1.0, 0.0, 1.0));
      color = mix(color, oS, 0.9 * (1.0 - smoothstep(0.2, 0.85, cover)));
    }
` : ""}${WRAP_DBG ? `    // ?wrapdebug=1 (#8): the wind sea's peak band as baked: hue its heading's turn off the wind (blue straight on,
    // green turned 90 degrees, red turned back on itself), light and dark its crests, dimmed with its amplitude;
    // grey where the FFT's straight sea is still drawn (the bake's share, vWrapDbg.z, low).
    {
      float tn = clamp(vWrapDbg.x, 0.0, 1.0);
      vec3 hue = tn < 0.5 ? mix(vec3(0.15, 0.35, 1.0), vec3(0.1, 0.95, 0.25), 2.0 * tn) : mix(vec3(0.1, 0.95, 0.25), vec3(1.0, 0.15, 0.1), 2.0 * tn - 1.0);
      vec3 oW = hue * (0.2 + 0.8 * (0.5 + 0.5 * clamp(vWrapDbg.y, -1.0, 1.0))) * mix(0.35, 1.0, clamp(vWrapDbg.w, 0.0, 1.0));
      oW = mix(vec3(dot(oW, vec3(0.3, 0.5, 0.2))) * 0.6, oW, clamp(vWrapDbg.z, 0.0, 1.0));
      color = mix(color, oW, 0.9 * (1.0 - smoothstep(0.2, 0.85, cover)));
    }
` : ""}  }` : ""}
${island && LIP_ON ? "  color *= mix(vec3(1.0), vec3(0.44, 0.62, 0.67), vLipSh); // #119: in the lip's shadow the water is darker and bluer (less of the pale bed's light)\n" : ""}  color *= dayTint;
  color = mix(color, glWhiteC, glWhite); // #89 (0 with ?glint=old)
#if CAUS_DBG
  if (gCausDbg.x >= 0.0) color = vec3((CAUS_DBG == 3 ? 0.25 : 0.5) * dot(gCausDbg, vec3(0.2126, 0.7152, 0.0722))); // ?causdbg (issue #24)
#endif
  gl_FragColor = vec4(color, 1.0);`)
    .replace("void main() {", PHYS_DECL + LACE44_GLSL + SEAFLOOR_FS + SHORE_FRAG_DECL + SWELL_FRAG_DECL + LEE_GLSL + "#define HAS_FOAMNEAR 1\n#define FOAM_PIX " + ((typeof location !== "undefined" && new URLSearchParams(location.search).get("foampix") === "0") ? "false" : "true") + "\n" + FRAG_FFT_NORMAL.replace("in vec4 vSea;\n", "").replace("uniform highp sampler2D physG;\n", "").replace(/\bphysG\b/g, "physK") + `in vec3 vCurl;
uniform vec3 dayTint;
${UW_ENV_DEF}${UW_GLSL}
${uwShaftGlsl()}
// #76 the shafts (godRays.js) on an underwater eye's own path: the march starts at the eye (face 0, as the top's).
float uwRays(float len) { return raysTap(len, 0.0); }
// 34.33 the surface from below: looking toward the refracted sun the view ray runs along the beams, so the march maps
// all its samples onto one surface point and a defocusing crest there leaves no glow at all on that ray: dark holes
// in the window (34.32's blotches, clusters up to ~300 px across). Toward the sun, the tap is filled up to most of the
// brightest of eight taps on two rings (60 and 160 px) round it, the same buffer: no new sampler.
float uwRaysSun(float len, vec3 dir) {
  float r = raysTap(len, 0.0);
  float sw = smoothstep(0.62, 0.85, dot(dir, uwSunDown()));
  if (sw > 0.0) {
    float m = 0.0;
    for (int k = 0; k < 8; k++) {
      float a = float(k) * 0.7854 + (k < 4 ? 0.39 : 0.0);
      m = max(m, raysTapAt(gl_FragCoord.xy + vec2(cos(a), sin(a)) * (k < 4 ? 60.0 : 160.0), len, 0.0));
    }
    r = max(r, sw * 0.8 * m);
  }
  return r;
}
// #76 the floor seen directly from an eye under the water: the sand lit by the sun left at its drawn depth, with
// the floor caustic and the sun shadow, then the water between it and the eye (uwFog), and the shafts on that path.
vec3 uwFloorLin() {
  vec3 w = vWorld;
#ifdef ISLAND_ON
  float bedR = sfRealBed(w.xz);
  vec3 al = sfSandDetail(w.xz);
#else
  float bedR = -depth + bedRelief(w.xz, depth);
  vec3 al = sfSandTex(w.xz, bedR);
#endif
  float sh = shadowVis(w);
  vec3 cm = floorMul(vec3(w.x, min(bedR, -0.02), w.z));
  // Pass 2 (#78 addendum, Michael: at 75 m the rocks float on flat blue, no seabed). The floor was drawn, at its true
  // depth, and was that blue (?uwnadir=0 leaves the frame unchanged: no veil in it), but lit by one uniform term: at
  // 80 m the sun is gone (exp(-Kd z)) and the caustic is ~1, so the bed took only the overhead glow, the same on every
  // slope; its bedforms (sfSandTex: shaded by the air sun and faded to 40% through deep water) and the reef heads' contact
  // shadow (under the rock only) left nothing to read as a surface. Under the water the bed is now lit by the light that
  // is there: from above and the refracted sun, by its own slope (the seabed.js dunes and megaripple, full strength), and
  // the heads sit in a wider contact shade (the cluster table the sea already samples: no new sampler).
  vec2 gU = bedReliefGrad(w.xz, depth, 1.0);
  vec3 nU = normalize(vec3(-gU.x * UW_BED_RELIEF, 1.0, -gU.y * UW_BED_RELIEF));
  vec3 Lu = normalize(uwSunDown() + vec3(0.0, 1.5, 0.0));
  float shU = clamp(dot(nU, Lu) / Lu.y, 0.6, 1.4);
  float aoU = 1.0;
  if (clusterGrid.z > 0.5) {
    vec2 cell = floor((w.xz - clusterGrid.xx) / clusterGrid.y);
    for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
      vec2 c = cell + vec2(float(i), float(j));
      if (c.x < 0.0 || c.y < 0.0 || c.x >= clusterGrid.z || c.y >= clusterGrid.z) continue;
      vec4 e = ${CLUSTER_READ};
      if (e.w < 0.5) continue;
      float rad = e.z * 8.0;
      aoU = min(aoU, 1.0 - UW_BED_AO * (1.0 - smoothstep(rad * 0.2, rad * 0.9, length(w.xz - clusterGrid.xx - (c + e.xy) * clusterGrid.y))));
    }
  }
  return uwBed(al * shU * aoU, w, mix(vec3(1.0), cm, sh) * mix(0.45, 1.0, sh), SF_GAIN);
}
${causLiveGlsl()}
// Issues #14 / #23: the baked shaft fields (R3.yzw, SHAFT_FS in fftSea.js: the focus at 3, 6 and 12 m)
// at surface point xz, averaged along seg (metres on the surface: the stretch of exit points one march
// sample stands for) and fp across it. R3 is anisotropic (fftSea.js), so this is one tap.
vec3 shaftField(vec2 xz, vec2 seg, float fp) {
  float sl = length(seg);
  vec2 ax = sl > 1e-4 ? seg / sl : vec2(1.0, 0.0);
  vec2 gA = ax * max(sl, fp) / fftL;
  vec2 gP = vec2(-ax.y, ax.x) * fp / fftL;
  return textureGrad(fftR3, (xz + 0.5 * fftL) / fftL + 0.5 / float(physN), gA, gP).yzw;
}
// Their means over the whole tile (the last mip): taken off, so the shafts are beams and the gaps between
// them, not a lift of the whole column.
vec3 shaftFieldMean() { return textureLod(fftR3, vec2(0.5), log2(float(physN))).yzw; }
${shaftVolGlsl()}${godRaysGlsl()}${typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1" ? `in vec4 vCoast;
in vec2 vBedG;
in float vFloorGrid;
in float vEta;
in float vWet;
${SHORE_DBG >= 0 ? "in vec2 vShoreDbg;\n" : ""}${WRAP_DBG ? "in vec4 vWrapDbg;\n" : ""}uniform float uSteep;
// 0 normal, 1 beach=nodamp, 2 beach=nosurf.
uniform float uBeach;
uniform float uWindU; // state.fx.speed (m/s); the analytic shore surf is off at calm wind
// Issue #6: the solver's state, read again here (the unit the vertex stage already samples, 15). The
// wet sand used to come from the vertex stage (vWet, vEta), and the island mesh is coarse up the beach:
// one vertex with fresh wetness and its neighbours metres away without drew the wetness as a flat ramp
// over whole triangles, the hard-edged wedges and facets on the sand. Here it is read at the pixel's
// own world position, with a smooth filter, so its contour has no relation to the mesh at all.
uniform highp sampler2D coastState;
uniform highp float uHm;
uniform highp float uSweN;
uniform highp vec2 uSweOrigin;
uniform highp float uSweSpan;
// The solver's water depth (x) and wetness memory (y) at a world point: a cubic B-spline over the
// 4 x 4 cells around it (texelFetch: the atlas is nearest on a Mac without float-linear). The B-spline
// is smooth in its value, slope and curvature everywhere, so a cell's step is spread over about two
// cells (0.7 m) with no kinks or facets. A cell off the grid reads as dry, as the vertex stage reads it.
vec4 bspl3(float t) {
  float u = 1.0 - t, t2 = t * t, t3 = t2 * t;
  return vec4(u * u * u, 3.0 * t3 - 6.0 * t2 + 4.0, -3.0 * t3 + 3.0 * t2 + 3.0 * t + 1.0, t3) / 6.0;
}
uniform float uSweLin; // 1 when the atlas is linear-filtered (OES_texture_float_linear, islandGpu.js)
uniform highp float uAtlasW;
uniform highp float uAtlasH;
vec2 sweSmooth(vec2 world) {
  vec2 g = (world - uSweOrigin) / max(uSweSpan, 1.0) * uSweN - 0.5;
  vec2 c = floor(g);
  vec4 wx = bspl3(g.x - c.x), wy = bspl3(g.y - c.y);
  ivec2 c0 = ivec2(c) - 1;
  int nM = int(uSweN) - 1, row = int(uHm);
  vec2 acc = vec2(0.0);
  // With hardware filtering the same B-spline is four bilinear taps (each pair of weights folded into
  // one tap placed between its two cells), a quarter of the fetches. Not on the grid's last two cells
  // (a tap there would blend in the atlas rows next to the solver's).
  if (uSweLin > 0.5 && c0.x >= 0 && c0.y >= 0 && c0.x + 3 <= nM && c0.y + 3 <= nM) {
    vec2 g0 = vec2(wx.x + wx.y, wy.x + wy.y), g1 = vec2(wx.z + wx.w, wy.z + wy.w);
    vec2 h0 = c - 1.0 + vec2(wx.y, wy.y) / max(g0, 1e-6), h1 = c + 1.0 + vec2(wx.w, wy.w) / max(g1, 1e-6);
    vec2 sz = vec2(max(uAtlasW, 1.0), max(uAtlasH, 1.0));
    vec2 oT = vec2(0.0, uHm);
    vec4 t00 = textureLod(coastState, (oT + vec2(h0.x, h0.y) + 0.5) / sz, 0.0);
    vec4 t10 = textureLod(coastState, (oT + vec2(h1.x, h0.y) + 0.5) / sz, 0.0);
    vec4 t01 = textureLod(coastState, (oT + vec2(h0.x, h1.y) + 0.5) / sz, 0.0);
    vec4 t11 = textureLod(coastState, (oT + vec2(h1.x, h1.y) + 0.5) / sz, 0.0);
    vec4 m = g0.y * (g0.x * t00 + g1.x * t10) + g1.y * (g0.x * t01 + g1.x * t11);
    // Finite (a NaN fails the test and reads as dry), as below.
    return vec2(m.r > 0.0 ? (m.r < 1.0e3 ? m.r : 1.0e3) : 0.0, m.a > 0.0 ? (m.a < 1.0 ? m.a : 1.0) : 0.0);
  }
  for (int j = 0; j < 4; j++) {
    for (int i = 0; i < 4; i++) {
      ivec2 q = c0 + ivec2(i, j);
      if (q.x < 0 || q.y < 0 || q.x > nM || q.y > nM) continue;
      vec4 s = texelFetch(coastState, ivec2(q.x, row + q.y), 0);
      // Finite, whatever the solver holds (as sweCell in the vertex stage).
      float h = s.r > 0.0 ? (s.r < 1.0e3 ? s.r : 1.0e3) : 0.0;
      float wt = s.a > 0.0 ? (s.a < 1.0 ? s.a : 1.0) : 0.0;
      acc += wx[i] * wy[j] * vec2(h, wt);
    }
  }
  return acc;
}
// (0.10 #97) the solver's flow (depth x velocity, m^2/s) at a world point: one tap, bilinear where the atlas is
// filtered (the nearest cell otherwise)
vec2 sweFlux(vec2 world) {
  vec2 g = (world - uSweOrigin) / max(uSweSpan, 1.0) * uSweN;
  if (g.x < 1.0 || g.y < 1.0 || g.x > uSweN - 1.0 || g.y > uSweN - 1.0) return vec2(0.0);
  vec2 f = uSweLin > 0.5 ? textureLod(coastState, (vec2(0.0, uHm) + g) / vec2(max(uAtlasW, 1.0), max(uAtlasH, 1.0)), 0.0).gb
                         : texelFetch(coastState, ivec2(int(g.x), int(uHm) + int(g.y)), 0).gb;
  return vec2(abs(f.x) < 1.0e3 ? f.x : 0.0, abs(f.y) < 1.0e3 ? f.y : 0.0);
}
${LAND_NEW ? `// 0.13.1 #139: the one swash read at a pixel (rest: its undisplaced x, z), shared by the sea's shape (water drawn only where
// it is 1 cm deep or more) and the sand's colour (the film and the wetness memory on the face): sweSmooth, moved by the
// same slight world-space warp the face's read always had. Computed once a pixel (gShoreOk).
uniform float uLandOn;
vec2 gShoreRd = vec2(0.0);
float gShoreOk = 0.0;
vec2 shoreRead(vec2 rest) {
  if (gShoreOk > 0.5) return gShoreRd;
  vec2 wq = vec2(sfNoise(rest * 0.33 + 3.1), sfNoise(rest * 0.33 + 17.3)) - 0.5
          + 0.5 * (vec2(sfNoise(rest * 1.05 + 5.7), sfNoise(rest * 1.05 + 29.1)) - 0.5);
  gShoreRd = sweSmooth(rest + ${SHORE091 ? "0.2" : "1.4"} * wq);
  gShoreOk = 1.0;
  return gShoreRd;
}
` : ""}` : ""}
void main() {
  // #76 seen from under the water (uUW.x: the eye is in or at the water): the floor directly, through the water.
  if (vKind > 1.5 && uUW.x > 0.5 && sfRaw < 0.5 && uwWaterPx(normalize(vWorld - uUWEye)) > 0.5) {
    float dU = length(vWorld - uUWEye);
    // #78: looking down (the sun behind) the shafts are dimmed by the march's own phase (g 0.87: back scatter), not a 0.35 floor
    vec3 dirU = normalize(vWorld - uUWEye);
    vec3 lin = uwShaft(uwFog(uwFloorLin(), vWorld), uwRays(dU) * uwEdgeK(vWorld), dirU);
    gl_FragColor = vec4(uwOut(lin), 1.0);
    return;
  }
  if (vKind > 0.5) {
    gl_FragColor = seafloorShade();
    // Walls return the colour unchanged (underLight). The scene copy stays
    // plain sand: the water shader samples the caustic map once, at the
    // refracted hit, so the filaments are not applied twice. The floor drawn
    // on screen still carries them.
    if (sfRaw < 0.5) gl_FragColor.rgb = underLight(gl_FragColor.rgb, vWorld);
    ${typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1" ? `if (uIsland > 0.5 && vFloorGrid > 0.5 && sfRaw < 0.5) {
      // Scene pass (sfRaw) keeps seafloorShade, ripples and all, on the
      // whole floor. Only the direct mound uses the local water depth, and
      // only where the bed has actually risen. The open floor is untouched.
      { vec2 fpS = fwidth(vWorld.xz); gSpurK = 1.0 - smoothstep(0.35, 0.75, max(fpS.x, fpS.y)); }
      float bedS = islandBed(vWorld.xz);
      float D = max(0.0, -bedS);
      float risen = smoothstep(0.45, 6.0, depth - D);
      if (risen > 0.002) {
        vec3 al = sfSandDetail(vWorld.xz);
        vec3 lit = sfCap(sfEncode(SF_UPWELL * sfFloor(sfFloorZ(max(D, 0.25)), al)));
        gl_FragColor.rgb = mix(gl_FragColor.rgb, lit, risen);
      }
    }` : ""}
    gl_FragColor.rgb *= dayTint;
    return;
  }
${LAND_NEW ? `  // 0.13.1 #139: the sea is water only. Over the land mesh's footprint, where the swash read says the water here is under
  // 1 cm deep, there is no sea pixel: the land mesh under it shows. (Not the land mesh itself, vBedG.y 1.)
  // Only inside the solver's square, well within its drawn edge (sweEdgeW's rounded square starts at 0.76; under 2 m of
  // water the solver is the whole drawn surface there): outside it the read is 0 and the sea is the FFT's, over the bed.
  if (uIsland > 0.5 && uLandOn > 0.5 && vBedG.y < 0.5) {
    vec2 lq = abs(vSea.xy - (uSweOrigin + 0.5 * uSweSpan)) / max(0.5 * uSweSpan, 1.0);
    if (lq.x * lq.x * lq.x + lq.y * lq.y * lq.y < ${(LAND_SQ ** 3).toFixed(6)}) {
      float lbC = islandBed(vSea.xy);
      if (lbC > ${LAND_BOTTOM.toFixed(2)} + 0.5 && shoreRead(vSea.xy).x < 0.01) discard;
    }
  }
` : ""}  // #76 the surface seen from below: Snell's window through the live normal (the grid's and the chop patch's),
  // total internal reflection outside it, then the water on the way to the eye and its shafts.
  // Which side is the pixel's: below the waterline split (its ray starts in the water) every surface fragment is the
  // underside, whichever way its facet leans; above it an underside facet is left out (nothing added, no discard).
  float uwP = uUW.x > 0.5 ? uwWaterPx(normalize(vWorld - uUWEye)) : 0.0;
  if (uUW.x > 0.5 && uwP < 0.5 && dot(vNormal, uUWEye - vWorld) < 0.0) { gl_FragColor = vec4(0.0); return; }
  // the pixel's foam, read once (above the water as before; the underside below shows it too)
  if (FOAM_PIX) {
    vec4 pf, pg; foamPix(vSea.xy, pf, pg);
    float kp = clamp(vFoamKeep, 0.0, 1.0);
    vFoam = pf.x * kp; vFade = pf.y * kp; vAge = pf.z; vAhead = pg.x; vRun = pg.y; vRecent = pg.z * kp; vFlag = pg.w * kp;
  } else { vFoam = rawFoam(); vFlag = rawFlag(); vRecent = rawRecent(); vFade = rawFade(); vAge = rawAge(); vAhead = rawAhead(); vRun = rawRun(); }
  if (uwP > 0.5) {
    vec2 sU = fineSlope(vWorld.xz) * min(chopOn, 1.0) * (1.0 - smoothstep(${UW_KNOBS.v011 ? "60.0, 200.0" : "30.0, 120.0"}, length(vWorld - uUWEye))); // #99: further out (the window's ripple)
    vec3 nG = normalize(mix(normalize(vNormal), seaNormalPix(vSea.xy, vSea.z), clamp(vSea.w, 0.0, 1.0))); // the sea's own per-pixel normal
    vec3 nU = normalize(vec3(nG.x / max(nG.y, 0.2) - sU.x, 1.0, nG.z / max(nG.y, 0.2) - sU.y));
    float dU = length(vWorld - uUWEye);
    // the foam seen from below: soft and whitish (the daylight diffused through it), over the window and the mirror
    float fmU = smoothstep(0.05, 0.9, clamp(vFoam, 0.0, 1.0)) * 0.85;
    vec3 dirU = normalize(vWorld - uUWEye);
${UW_KNOBS.v011 ? `#ifdef HAS_DERIV
    uwCiW = fwidth(dot(dirU, nU));
#endif
` : ""}    vec3 sU0 = mix(uwSurface(nU, vWorld), uwFoam(vWorld), fmU);
#if UW_WINTR
    // #108 pass 2: through the window the sky is what the water passes (uwFog); the sun's shafts are scattered light on
    // that short path too, a few percent of the window's, so they are not added over it (they lifted it +60 green: cyan)
    uwWin *= 1.0 - fmU;
    vec3 lin = uwShaft(uwFog(sU0, vWorld), uwRaysSun(dU, dirU) * uwEdgeK(vWorld) * (1.0 - uwWin), dirU);
#else
    vec3 lin = uwShaft(uwFog(sU0, vWorld), uwRaysSun(dU, dirU) * uwEdgeK(vWorld), dirU);
#endif
    gl_FragColor = vec4(uwOut(lin), 1.0);
    if (UW_DBG > 0) gl_FragColor = vec4(fmU, uwDbgT, sqrt(raysTap(dU, 0.0) * 4.0), 1.0);
    return;
  }
  subMss = subMssU + vLodLost;
  {
    float c0 = texelFetch(bandStats, ivec2(0, 0), 0).x;
    float f0 = texelFetch(bandStats, ivec2(0, 1), 0).x;
    for (int i = 0; i < 8; i += 1) {
      chopKept[i] = texelFetch(bandStats, ivec2(i, 0), 0).x / (c0 > 0.0 ? c0 : 1.0);
      fineKept[i] = texelFetch(bandStats, ivec2(i, 1), 0).x / (f0 > 0.0 ? f0 : 1.0);
    }
  }`), "fragment");
  // Beach page: the glint's and the sky's lobe takes back the FFT sea's slopes that the shore fade takes
  // off the drawn surface. The slope budget (roughness.js) counts the FFT's resolved slopes (grid) as
  // shown through the normal, so the sub-grid share is the Cox and Munk total less them. Over the
  // island's shallows the FFT sea is drawn at vShW of its height (shoreFadeW, 0.25 in the shallowest
  // water) and the shore waves that stand in for it are a dozen smooth components: a share 1 - vShW^2
  // of the grid's slope variance was in no normal and no lobe. A 20 m/s gale over the 250 m sea's bar
  // was a glassy mirror to the glint: mss fell toward its 1e-4 floor, the Cox and Munk lobe's peak
  // went from about 3 to about 3000, and every smooth swell face that mirrored the sun saturated to a
  // flat white oval. It goes back in as a width, as the faded patches' slopes do. (Reef and rocky: as
  // they were.)
  const fftM = BEACH_SURF ? (() => {
    const a = "float mss = max(lobeVariance(subMss, chopMss, chopKeptHere, fineMss, fineKeptHere, gridDx, gridDy), 1e-4);";
    if (fft.split(a).length !== 2) throw new Error("beach lobe: the sea shader changed under it");
    return fft.replace(a, "float mss = max(lobeVariance(subMss, chopMss, chopKeptHere, fineMss, fineKeptHere, gridDx, gridDy) + (1.0 - vShW * vShW) * uGridMss, 1e-4);");
  })() : fft;
  // Beach page: the sea fragment's four beds at vSea.xy (the coast box's centre, rest, is that point) are one.
  const fftB = BEACH_SURF && fftM.includes("float islandBed(vec2 xz)") ? islandBedOnce(fftM, ["float bedA = islandBed(vSea.xy);", ISLE_FOAM ? "float isD = -islandBed(vSea.xy);" : "smoothstep(FOAM_SHOAL_LO, FOAM_SHOAL_HI, -islandBed(vSea.xy))", "float dSw = -islandBed(vSea.xy);", "float bC = islandBed(rest);"]) : fftM;
  return { fragBody, cpu, gpu, fft: flipSeaFs(seeMarkFs(fftB)) };
}

// v29 coral / rock clusters: instanced heads seated on the drawn floor (see buildClusters).
// #45: the island page (?island=1 at load, as ISLAND_ON in the sea shader) stores the scene hits' height differently.
const ISLAND_PAGE = typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1";
const CLUSTER_VS_011 = `#version 300 es
layout(location=0) in vec3 pos; layout(location=1) in vec4 inst0; layout(location=2) in vec4 inst1; layout(location=3) in vec4 inst2;
uniform mat4 viewProj; uniform float depth;
uniform float uSeatK;   // #78 addendum: 1, or 1 / cutOf(D) with the eye under the water (the slice drawn at its true depth)
out vec3 vW; out vec3 vN; out vec3 vCol; out float vY; out float vKind;
void main() {
  // inst0.w is the stored height; buildClusters already fitted it to the drawn (visual) water column.
  float r = inst0.z, h = 1.8 * inst0.w, a = r * inst1.z;
  float c = cos(inst1.w), s = sin(inst1.w);
  vec2 l = vec2(pos.x * a, pos.z * r); l = vec2(c * l.x - s * l.y, s * l.x + c * l.y);
  vec3 nl = vec3(pos.x / a, pos.y / h, pos.z / r); nl.xz = vec2(c * nl.x - s * nl.z, s * nl.x + c * nl.z);
  // inst2.x is the seat. Spawn sets it so this mesh's lowest vertex
  // (pos.y * h + 0.02) meets the drawn sand (the 38% visual floor and the
  // island lift, at every depth) and sinks a few centimetres. No second
  // compression here: the old y < -4 m squash moved heads off a floor that
  // was already drawn at 38%, so shallow beds (5 m, 9 m) phased through it.
  float fy = inst2.x * max(uSeatK, 1.0);
  // (x, height, z). A vertex above still water is pulled back under it: a tip
  // at y > 0 is drawn at full colour on top of the sea (the floating reef).
  float y = min(fy + pos.y * h + 0.02, -0.04);
  vW = vec3(inst0.x + l.x, y, inst0.y + l.y);
  vN = normalize(nl); vCol = inst2.yzw * inst1.y; vY = pos.y; vKind = inst1.x;
  gl_Position = viewProj * vec4(vW, 1.0);
}`;
const CLUSTER_FS_011 = `#version 300 es
precision highp float;
in vec3 vW; in vec3 vN; in vec3 vCol; in float vY; in float vKind;
out vec4 fragColor;
uniform sampler2D seabedLut;
${lightSampleGlsl()}
uniform mat4 uShVP;
uniform vec3 uSun;
uniform float uCausDay;
uniform float uCausDeep;
uniform float uSeaL;
uniform vec2 uCaustO;
uniform float uCaustTile;
${shadowGlsl()}
uniform float raw; uniform float depth; uniform float uClarK;
// The live surface the caustics come from: the sea's own FFT and patch textures, already bound for the
// sea draw (units 10, 11, 0, 1), and their sizes.
uniform highp sampler2D fftR1;
uniform highp sampler2D fftR2;
uniform highp float fftL;
uniform highp int physN;
uniform sampler2D chopTex; uniform float chopSize, chopScale, chopN, chopOn;
uniform sampler2D fineTex; uniform float fineSize, fineScale, fineN, fineOn;
uniform float uCausPix; uniform vec3 uEye;
${UW_GLSL}
${godRaysDeclGlsl()}${godRaysGlsl()}${uwShaftGlsl()}
${RIPPLE_GLSL}
float hash(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float valueNoise(vec2 p) {
  p = mat2(0.8, 0.6, -0.6, 0.8) * p;
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
             mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
}
${causLiveGlsl()}
const vec3 SF_KD = ${v3(SEAFLOOR.kd)};
const float SF_GAIN = ${Number(SEAFLOOR.gain).toFixed(6)};
${STORM_DECL}${STORM_SLATE_GLSL}
const vec3 SF_RINF = ${v3(SEAFLOOR.rInf)};
vec3 sfEncode(vec3 c) { c = clamp(c, 0.0, 1.0); return mix(12.92 * c, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }
void main() {
  if (vW.y > -0.02) discard; // above still water: not a surface decal
  vec3 rho = vCol;
  // Face normal of this triangle, so a rock reads as a solid instead of a flat card.
  vec3 nFace = normalize(cross(dFdx(vW), dFdy(vW)));
  vec3 Ls = uSun.y > 0.02 ? normalize(uSun) : vec3(0.2, 0.9, 0.15);
  float nd = clamp(dot(nFace, Ls), 0.0, 1.0);
  // Rocks read as stone: dark, a little algae low down, and the base sits in a contact shadow.
  float rock = step(0.5, vKind) * (1.0 - step(1.5, vKind));
  rho = mix(rho, rho * vec3(0.42, 0.52, 0.38), rock * smoothstep(0.65, 0.12, vY));
  float lit = mix(0.16, 1.35, nd);
  lit *= mix(0.45, 1.0, mix(smoothstep(0.0, 0.18, vY), 1.0, 1.0 - rock));
  // Grass keeps its colour. Coral fades only at the contact; rock only at the very foot.
  float edge = vKind > 1.5 && vKind < 2.5 ? 0.95 : mix(smoothstep(0.0, 0.2, vY), smoothstep(0.0, 0.07, vY), rock);
  rho = mix(${v3(SEAFLOOR.sand)} * 0.7, rho * lit, edge);
  float z = max(-vW.y, 0.0) * uClarK; // v30.24: the clarity's equivalent depth
  vec2 uA = vec2((clamp(z / ${SEABED_LUT.dz}, 0.0, ${SEABED_LUT.n - 1}.0) + 0.5) / ${SEABED_LUT.n}.0, 0.5 / 3.0);
  {
    // Normal offset toward the sun side, so a rock face is not shadowed by
    // its own shadow texel. Neighbouring rocks and the boat still block it.
    vec3 nSun = dot(nFace, Ls) < 0.0 ? -nFace : nFace;
    float sh = shadowFactorFast(vW + nSun * 0.3);
    float col = max(0.05, -vW.y);
    // v32 side water: the same live-surface caustic as the sand (refracted through the real FFT normal,
    // focused by the live Hessian), on the coral's own depth.
    gCausCalm = true; // v32-realism3 #36: the calm floor caustic on the rocks and coral too
    vec3 ratio = causLive(vW, uSun, max(uCausPix * length(uEye - vW), 0.002));
    gCausCalm = false;
${CAUS_KNOBS.old ? "" : "    ratio = mix(vec3(dot(ratio, vec3(0.2126, 0.7152, 0.0722))), ratio, 0.3); // issue #24: a trace of the sand's tint\n"}    float clar = max(uClarK, 0.35);
    float near = exp(-col * clar / 2.6);
    float deep = uCausDeep * 0.08 * exp(-col * clar / 16.0);
    float strength = clamp(near + deep, 0.0, 1.0) * uCausDay;
    rho *= mix(0.5, 1.0, sh);
    rho *= mix(vec3(1.0), ratio, strength);
  }
  // v30.5 scene pass: albedo + the hit's height above the open floor in alpha (0 = sand). #45: on the island page
  // as a share of the depth, not clamped at 4 m: every head on the bank stood > 4 m up, so the sea could not
  // tell where one was (see the hit test in PHYS_SEA). The island-off page keeps its 4 m scale.
  if (raw > 0.5) { fragColor = vec4(sfEncode(clamp(rho, 0.0, 1.0)), ${ISLAND_PAGE ? "clamp((vW.y + depth) / max(depth, 1.0), 1.0 / 255.0, 1.0)" : "clamp((vW.y + depth) / 4.0, 0.0, 1.0)"}); return; }
  float gain = SF_GAIN * mix(1.65, 1.35, rock);
  // #76 a head seen from under the water: lit at its depth, then the water between it and the eye
  // #78 addendum: and the shafts in the water in front of it, as on the floor round it (uwShaft, the same ray buffer through
  // the uLight sampler it already has). Without them a head was darker than the shaft-lit floor beside it by the whole
  // shaft light: from near the surface, through 70+ m of water that hides the floor, the heads stood out as black
  // floating rocks (Michael's "dark blobs"; ?uwdbg=1 shows no foam there).
  if (uUW.x > 0.5 && uwWaterPx(normalize(vW - uUWEye)) > 0.5) { vec3 dW = normalize(vW - uUWEye); fragColor = vec4(uwOut(uwShaft(uwFog(uwBed(rho, vW, vec3(1.0), gain), vW), raysTap(length(vW - uUWEye), 0.0) * uwEdgeK(vW), dW)), 1.0); return; }
  fragColor = vec4(sfEncode(${UPWELL_GLSL} * (STORM_SLATE_L(texture(seabedLut, uA).rgb) + gain * rho * texture(seabedLut, uA + vec2(0.0, 1.0 / 3.0)).rgb)), 1.0);
}`;

// #113: how far behind a breaking crest the sea sheet's drop is put, in the sea mesh's own cells near the island
const lipCell = (state) => { const f = state.gpu && state.gpu.fft; return f && f.L > 0 && f.N > 0 ? (0.75 * f.L) / f.N : 0.75; };

// #117 the species' own surface, procedural (no sampler: the reef program keeps its 5). In the head's local metres
// (lp: the unit point times its radius, so the patterns keep their size on every head), faded by the pixel's
// footprint fp before they could alias. Out: x a height (m) for the bump, y an albedo factor, z how pale the
// growing tips go, w < 0 to cut a hole (the sea fan's lattice).
const CORAL_SURF_GLSL = `float cn3(vec3 p) {
  vec3 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  float n = dot(i, vec3(1.0, 57.0, 113.0));
  vec4 a = fract(sin(vec4(n, n + 1.0, n + 57.0, n + 58.0)) * 43758.5453);
  vec4 b = fract(sin(vec4(n + 113.0, n + 114.0, n + 170.0, n + 171.0)) * 43758.5453);
  vec4 m = mix(a, b, f.z);
  vec2 q = mix(m.xy, m.zw, f.y);
  return mix(q.x, q.y, f.x);
}
vec3 coralBump(vec3 n, float h) {
  vec3 dpx = dFdx(vW), dpy = dFdy(vW);
  float dhx = dFdx(h), dhy = dFdy(h);
  vec3 r1 = cross(dpy, n), r2 = cross(n, dpx);
  float det = dot(dpx, r1);
  if (abs(det) < 1e-14) return n;
  vec3 g = sign(det) * (dhx * r1 + dhy * r2);
  vec3 o = abs(det) * n - g;
  return dot(o, o) > 1e-30 ? normalize(o) : n;
}
// corallite cups: a lattice of dots about sp metres apart, warped so the rows wander
float coralCups(vec3 lp, float sp) {
  vec3 q = lp * (6.2831853 / sp) + 2.5 * vec3(cn3(lp * 7.0), cn3(lp * 7.0 + 11.0), cn3(lp * 7.0 + 23.0));
  return sin(q.x) * sin(q.y) * sin(q.z);
}
vec4 coralSurf(int sp, vec3 w, vec3 p, float r, float seed, float fp) {
  vec3 lp = p * r + seed * 17.0;
  float h = 0.0, alb = 1.0, tip = 0.0, keep = 1.0;
  float mott = cn3(lp * 4.0 + 3.0) - 0.5;                     // a broad mottle, every species
  alb *= 1.0 + 0.22 * mott * (1.0 - smoothstep(0.05, 0.3, fp));
  if (sp == 0) {
    // brain: the meandering ridges and valleys, as the contour lines of a slow noise (a labyrinth of closed and
    // winding valleys ~4-5 cm apart), the valleys darker
    float m = cn3(lp * 6.5) + 0.45 * cn3(lp * 13.0 + 5.0);
    float t = fract(m * 3.4), ridge = 1.0 - abs(2.0 * t - 1.0);
    float k = 1.0 - smoothstep(0.006, 0.03, fp);
    h = (ridge - 0.5) * 0.008 * k;
    alb *= mix(0.93, mix(0.62, 1.1, smoothstep(0.15, 0.6, ridge)), k);
  } else if (sp == 1 || sp == 6) {
    // staghorn / elkhorn: corallite cups (1.6 cm) on the branches, the tips pale (axial polyps)
    float k = 1.0 - smoothstep(0.003, 0.014, fp);
    float c = coralCups(lp, 0.016);
    h = smoothstep(0.2, 0.9, c) * 0.0025 * k;
    alb *= 1.0 - 0.12 * smoothstep(0.4, 0.9, -c) * k;
    tip = sp == 1 ? 1.0 : 0.6;
  } else if (sp == 2) {
    // table: radiating rows of cups over the plate, pale rim
    float rr = length(p.xz) * r, th = atan(p.z, p.x);
    float k = 1.0 - smoothstep(0.003, 0.016, fp), k2 = 1.0 - smoothstep(0.02, 0.1, fp);
    float rows = sin(th * (rr * 6.2831853 / 0.022) + 3.0 * cn3(lp * 5.0)) * (0.6 + 0.4 * cn3(lp * 9.0));
    h = (smoothstep(0.3, 0.95, rows) * 0.0012 + smoothstep(0.3, 0.9, coralCups(lp, 0.012)) * 0.0015) * k;
    alb *= 1.0 + 0.04 * rows * k2;
    tip = 0.7;
  } else if (sp == 3) {
    // sea fan: a net of branches and cross links in its plane (unit z, y), ~2-3 cm meshes; holes cut while a
    // mesh is wider than ~3 pixels, then a solid, darker membrane (the holes averaged)
    vec2 q = vec2(p.z, p.y - 0.1);
    float ang = atan(q.x, q.y), rad = length(q);
    float wv = cn3(vec3(q * 5.0, seed * 9.0));
    float a1 = fract(ang * 30.0 / max(0.25, 0.4 + rad) + 1.5 * wv);
    float a2 = fract(rad * r / 0.024 + 1.2 * cn3(vec3(q * 7.0, 3.0 + seed)));
    float dl = min(0.5 - abs(a1 - 0.5), 0.5 - abs(a2 - 0.5)); // 0 on a branch, 0.5 mid-hole
    float mesh = 0.024 / max(fp, 1e-4);
    if (mesh > 3.0 && dl > 0.13) keep = -1.0;
    float k = 1.0 - smoothstep(1.5, 4.0, mesh);
    alb *= mix(1.0, 0.8, k);
    h = mesh > 3.0 ? (0.13 - dl) * 0.01 : 0.0;
    tip = 0.3;
  } else if (sp == 4) {
    // sponges: pores (dark pits ~1 cm) and a coarse ribbing up the tube
    float k = 1.0 - smoothstep(0.003, 0.012, fp);
    float pore = smoothstep(0.68, 0.8, cn3(lp * 70.0));
    h = -pore * 0.003 * k + 0.002 * sin(lp.y * 140.0 + 4.0 * cn3(lp * 6.0)) * (1.0 - smoothstep(0.004, 0.015, fp));
    alb *= 1.0 - 0.35 * pore * k;
  } else if (sp == 5) {
    // foliose plates: concentric growth ridges out from the core, rows of cups on them, the rim pale
    float rr = length(p.xz) * r;
    float g = sin(rr * 6.2831853 / 0.018 + 5.0 * cn3(lp * 4.0)) * smoothstep(0.25, 0.75, cn3(lp * 3.0 + 7.0));
    float k = 1.0 - smoothstep(0.003, 0.014, fp);
    h = g * 0.0008 * k;
    alb *= 1.0 + 0.04 * g * (1.0 - smoothstep(0.01, 0.06, fp));
    tip = 0.6;
  } else if (sp == 7) {
    // rock: grains and pits
    float k = 1.0 - smoothstep(0.004, 0.03, fp);
    float k0 = 1.0 - smoothstep(0.02, 0.1, fp);
    h = (cn3(lp * 3.5) - 0.5) * 0.05 * k0 + ((cn3(lp * 11.0) - 0.5) * 0.014 + (cn3(lp * 37.0) - 0.5) * 0.004) * k;
    alb *= 0.85 + 0.3 * cn3(lp * 5.0);
  } else if (sp == 9) {
    float th = atan(p.z, p.x);
    h = 0.002 * sin(th * 16.0) * (1.0 - smoothstep(0.003, 0.012, fp));
  }
  return vec4(h, alb, tip, keep);
}
`;
// #117 (0.12) the coral: smooth vertex normals (nrm), exposure / sheet (ex), the unit-space point for the species'
// own surface (vP), and the LOD cross-fade: uLod 0 draws the near mesh, 1 the far one; each keeps its share of a
// screen-door dither over [uLodD.x, uLodD.y] metres from the eye, so a head swaps without a pop.
const CLUSTER_VS_012 = `#version 300 es
layout(location=0) in vec3 pos; layout(location=1) in vec4 inst0; layout(location=2) in vec4 inst1; layout(location=3) in vec4 inst2;
layout(location=4) in vec3 nrm; layout(location=5) in vec2 ex;
uniform mat4 viewProj; uniform float depth;
uniform float uSeatK;
uniform vec3 uLodEye; uniform vec2 uLodD;
out vec3 vW; out vec3 vN; out vec3 vCol; out float vY; out float vKind;
out vec3 vP; out vec2 vEx; out float vFade; out float vR; out float vSeed;
void main() {
  float r = inst0.z, h = 1.8 * inst0.w, a = r * inst1.z;
  float c = cos(inst1.w), s = sin(inst1.w);
  vec2 l = vec2(pos.x * a, pos.z * r); l = vec2(c * l.x - s * l.y, s * l.x + c * l.y);
  vec3 nl = vec3(nrm.x / a, nrm.y / h, nrm.z / r); nl.xz = vec2(c * nl.x - s * nl.z, s * nl.x + c * nl.z);
  float fy = inst2.x * max(uSeatK, 1.0);
  float y = min(fy + pos.y * h + 0.02, -0.04);
  vW = vec3(inst0.x + l.x, y, inst0.y + l.y);
  vN = normalize(nl); vCol = inst2.yzw * inst1.y; vY = pos.y; vKind = inst1.x;
  vP = pos; vEx = ex; vR = r; vSeed = fract(sin(dot(inst0.xy, vec2(12.9898, 78.233))) * 43758.5453);
  vFade = smoothstep(uLodD.x, uLodD.y, length(uLodEye - vec3(inst0.x, fy + 0.5 * h, inst0.y)));
  gl_Position = viewProj * vec4(vW, 1.0);
}`;
const CLUSTER_FS_012 = CLUSTER_FS_011
  .replace("in vec3 vW; in vec3 vN; in vec3 vCol; in float vY; in float vKind;", `in vec3 vW; in vec3 vN; in vec3 vCol; in float vY; in float vKind;
in vec3 vP; in vec2 vEx; in float vFade; in float vR; in float vSeed;
uniform float uSpecies; uniform float uLod;`)
  .replace("void main() {\n  if (vW.y > -0.02) discard; // above still water: not a surface decal\n  vec3 rho = vCol;\n  // Face normal of this triangle, so a rock reads as a solid instead of a flat card.\n  vec3 nFace = normalize(cross(dFdx(vW), dFdy(vW)));",
`${CORAL_SURF_GLSL}
void main() {
  if (vW.y > -0.02) discard; // above still water: not a surface decal
  // LOD cross-fade (interleaved gradient noise): the near mesh keeps the pixels over vFade, the far one the rest
  float ign = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  if (uLod < 0.5 ? ign < vFade : ign >= vFade) discard;
  vec3 rho = vCol;
  // #117: the smooth vertex normal (a thin sheet lit on the side that faces the eye), bumped by the species' surface
  vec3 nFace = normalize(vN);
  if (vEx.y > 0.5 && !gl_FrontFacing) nFace = -nFace;
  float fpC = max(length(dFdx(vW)), length(dFdy(vW)));
  vec4 surf = coralSurf(int(uSpecies + 0.5), vW, vP, vR, vSeed, fpC);
  if (surf.w < 0.0) discard; // the sea fan's lattice
  vec3 nB = coralBump(nFace, surf.x);
  nFace = any(isnan(nB)) ? nFace : nB;
  rho *= surf.y;
  // occlusion inside the colony and down a tube; the growing tips paler
  rho *= mix(0.42, 1.0, smoothstep(0.0, 1.0, vEx.x));
  rho = mix(rho, rho * 0.55 + vec3(0.42, 0.40, 0.36), surf.z * smoothstep(0.8, 1.0, vEx.x));`);

export const CLUSTER_VS = ASSETS_OLD ? CLUSTER_VS_011 : CLUSTER_VS_012;
export const CLUSTER_FS = ASSETS_OLD ? CLUSTER_FS_011 : CLUSTER_FS_012;
// #117 LOD band (m from the eye, times the detail distance): near mesh inside, far outside, dithered between. ?corallod=22,32
const CORAL_LOD = (() => { const q = (typeof location !== "undefined" ? new URLSearchParams(location.search).get("corallod") : null) || ""; const v = q.split(",").map(Number); return v.length === 2 && v.every((x) => x >= 0) && v[1] > v[0] ? v : [22, 32]; })();

export function createView(canvas) {
  // WebGL2 when available (GPU physics needs it); WebGL1 still draws the CPU physics.
  // v33 (#21): reversed-Z needs EXT_clip_control; then the MSAA lives in the offscreen target (depth.js).
  const revzOk = revzWanted();
  const gl = canvas.getContext("webgl2", { antialias: !revzOk }) || canvas.getContext("webgl", { antialias: true });
  if (!gl) throw new Error("WebGL is not available");
  const webgl2 = typeof WebGL2RenderingContext !== "undefined" && gl instanceof WebGL2RenderingContext;
  const revz = webgl2 && revzOk ? enableRevz(gl) : null;
  globalThis.__oceanDepth = revz ? "reversed-Z, float32 depth, clip 0..1 (EXT_clip_control)" : "standard depth (24-bit)";
  const bandStatsTex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, bandStatsTex);
  if (webgl2) {
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, 8, 2);
    gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 8, 2, gl.RGBA, gl.FLOAT, new Float32Array(64));
  } else {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 8, 2, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(64));
  }
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const statRead = gl.createFramebuffer();
  function copyBandStats(chop, fine) {
    const prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING);
    const unit = gl.getParameter(gl.ACTIVE_TEXTURE);
    // Unit 7 is the bandStats unit; the caller's unit keeps its texture.
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, bandStatsTex);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, statRead);
    const row = (src, y) => {
      if (!src) return;
      gl.framebufferTexture2D(gl.READ_FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, src, 0);
      gl.readBuffer(gl.COLOR_ATTACHMENT0);
      gl.copyTexSubImage2D(gl.TEXTURE_2D, 0, 0, y, 0, 0, 8, 1);
    };
    row(chop, 0);
    row(fine, 1);
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
    gl.activeTexture(unit);
  }
  // Derivatives give a one-pixel-ish flag outline at any distance. Without them the
  // outline is a fixed band in attribute space.
  const derivatives = webgl2 || gl.getExtension("OES_standard_derivatives");
  const islandDraw = typeof location !== "undefined" && new URLSearchParams(location.search).get("island") === "1";
  const seaSrc = seaFragmentSources(!!derivatives, islandDraw);
  const fragBody = seaSrc.fragBody;
  const cpuText = webgl2 ? seaSrc.cpu : seaSrc.fragBody;
  const fragShader = compile(gl, gl.FRAGMENT_SHADER, cpuText);
  const gpuText = seaSrc.gpu;
  const gpuFragShader = webgl2 ? compile(gl, gl.FRAGMENT_SHADER, gpuText) : null;
  function link(vertSource, frag = fragShader) {
    const program = gl.createProgram();
    gl.attachShader(program, compile(gl, gl.VERTEX_SHADER, vertSource));
    gl.attachShader(program, frag);
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) || "program link failed";
      console.error("sea program link failed:", log);
      throw new Error(log);
    }
    return program;
  }
  // Two programs, one fragment shader: per-vertex values streamed from the CPU physics,
  // or read from the GPU physics textures.
  const cpuProgram = link(webgl2 ? toEs3(VERT, "vertex") : VERT);
  const gpuProgram = webgl2 ? link(VERT_GPU, gpuFragShader) : null;
  // v28 FFT sea: its own vertex shader and mesh; the fragment shader is the GPU one with the
  // lod-lost slope variance added to the sub-grid roughness (so it goes into every lobe).
  const fftText = seaSrc.fft;
  const fftFragShader = webgl2 ? compile(gl, gl.FRAGMENT_SHADER, fftText) : null;
  const fftProgram = webgl2 ? link(VERT_FFT, fftFragShader) : null;
  const samplerReports = {};
  samplerReports.cpu = assertFragmentSamplers(gl, cpuProgram, cpuText, "cpu");
  if (gpuProgram) samplerReports.gpu = assertFragmentSamplers(gl, gpuProgram, gpuText, "gpu");
  if (fftProgram) samplerReports.fft = assertFragmentSamplers(gl, fftProgram, fftText, islandDraw ? "fft+island" : "fft");
  globalThis.__samplerBudget = samplerReports;
  for (const pr of [cpuProgram, gpuProgram, fftProgram]) uwEnvSampler(gl, pr); // #108
  const spray = webgl2 && SEA_PARAMS.get("spray") !== "0" ? createSpray(gl) : null;
  // The plunging curl sheet and the coarse lip ribbon are gone. Breaking stays
  // in the foam field, on the spectral surface.
  const curlSheet = null;
  // 0.12 #112, ?curldbg=1: the break lines on the island's bed, by kind of breaker (breakDebug.js)
  // (0.13 #129, ?rockdbg=1: the cliff points of the surging stretches too, breakRock.js)
  const breakDbg = webgl2 && (CURL_DBG || ROCK_DBG) ? createBreakDebug(gl, { lines: !!CURL_DBG, rock: ROCK_DBG }) : null;
  // 0.12 #113: the plunging breaker's own mesh (lipView.js); its stations' texture also reshapes the sea's sheet (fftView.js)
  const lipView = webgl2 && LIP_ON && islandDraw ? createLipView(gl) : null;
  // 0.13 #129 stage 3: the burst where a bore meets the cliff (rockView.js), from the same stations' texture
  const rockView = lipView && ROCK_SPRAY_ON ? createRockView(gl) : null;
  // stage 4: the run-up sheet on the face, the overtopping, the backwash and its foam (rockSheet.js)
  const rockSheet = lipView && ROCK_SHEET_ON ? createRockSheet(gl) : null;
  const lip = null;
  // v29.1 fix5 review check (?edgecheck=1, off by default): runs the SAME vertex shader with the
  // same uniforms and textures over the surface tile vertices and the wall-top vertices through
  // transform feedback and reports the largest surface-edge to wall-top distance and how far any
  // surface vertex reaches past a wall (window.__edgeGap, running max in window.__edgeGapMax).
  const edgeCheck = webgl2 && new URLSearchParams(typeof location !== "undefined" ? location.search : "").get("edgecheck") === "1";
  const edgeTf = { prog: null, n: 0 };
  function edgeCheckRun(L) {
    if (!fftMesh.cpu || !blockMesh.cpu) return;
    if (!edgeTf.prog) {
      const pr = gl.createProgram();
      gl.attachShader(pr, compile(gl, gl.VERTEX_SHADER, VERT_FFT)); gl.attachShader(pr, fftFragShader);
      gl.transformFeedbackVaryings(pr, ["vWorld"], gl.INTERLEAVED_ATTRIBS); gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(pr) || "edgecheck link failed");
      edgeTf.prog = pr; edgeTf.vao = gl.createVertexArray(); edgeTf.bx = gl.createBuffer(); edgeTf.bm = gl.createBuffer(); edgeTf.out = gl.createBuffer(); edgeTf.tf = gl.createTransformFeedback();
    }
    if (!edgeTf.n) {
      const xs = [], ms = [], kind = [];
      const add = (xz, meta, w) => { for (let i = 0; i < xz.length / 2; i += 1) if (Math.abs(meta[4 * i + 3] - w) < 0.1) { xs.push(xz[2 * i], xz[2 * i + 1]); ms.push(0, 0, 0, w); kind.push(w); } };
      add(fftMesh.cpu.xz, fftMesh.cpu.meta, 1); add(blockMesh.cpu.xz, blockMesh.cpu.meta, 2);
      edgeTf.xs = xs; edgeTf.kind = kind; edgeTf.n = kind.length;
      gl.bindVertexArray(edgeTf.vao);
      const lx = gl.getAttribLocation(edgeTf.prog, "xz"), lm = gl.getAttribLocation(edgeTf.prog, "meta");
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeTf.bx); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(xs), gl.STATIC_DRAW); gl.enableVertexAttribArray(lx); gl.vertexAttribPointer(lx, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeTf.bm); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(ms), gl.STATIC_DRAW); gl.enableVertexAttribArray(lm); gl.vertexAttribPointer(lm, 4, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, edgeTf.out); gl.bufferData(gl.ARRAY_BUFFER, edgeTf.n * 12, gl.STREAM_READ);
      gl.bindVertexArray(vao);
    }
    const src = fftProgram, dst = edgeTf.prog;
    gl.useProgram(dst);
    const nU = gl.getProgramParameter(src, gl.ACTIVE_UNIFORMS);
    for (let u = 0; u < nU; u += 1) {
      const info = gl.getActiveUniform(src, u), base = info.name.replace(/\[0\]$/, "");
      for (let k = 0; k < info.size; k += 1) {
        const name = info.size > 1 ? `${base}[${k}]` : info.name;
        const ls = gl.getUniformLocation(src, name), ld = gl.getUniformLocation(dst, name);
        if (!ls || !ld) continue;
        const v = gl.getUniform(src, ls), t = info.type;
        if (t === gl.FLOAT) gl.uniform1f(ld, v);
        else if (t === gl.FLOAT_VEC2) gl.uniform2fv(ld, v); else if (t === gl.FLOAT_VEC3) gl.uniform3fv(ld, v); else if (t === gl.FLOAT_VEC4) gl.uniform4fv(ld, v);
        else if (t === gl.FLOAT_MAT4) gl.uniformMatrix4fv(ld, false, v); else if (t === gl.FLOAT_MAT3) gl.uniformMatrix3fv(ld, false, v);
        else if (t === gl.INT_VEC2) gl.uniform2iv(ld, v); else if (t === gl.INT_VEC3) gl.uniform3iv(ld, v); else if (t === gl.INT_VEC4) gl.uniform4iv(ld, v);
        else gl.uniform1i(ld, Number(v));
      }
    }
    gl.bindVertexArray(edgeTf.vao);
    gl.enable(gl.RASTERIZER_DISCARD);
    gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, edgeTf.tf); gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, edgeTf.out);
    gl.beginTransformFeedback(gl.POINTS); gl.drawArrays(gl.POINTS, 0, edgeTf.n); gl.endTransformFeedback();
    gl.bindBufferBase(gl.TRANSFORM_FEEDBACK_BUFFER, 0, null); gl.bindTransformFeedback(gl.TRANSFORM_FEEDBACK, null);
    gl.disable(gl.RASTERIZER_DISCARD);
    const r = new Float32Array(edgeTf.n * 3);
    gl.bindBuffer(gl.COPY_READ_BUFFER, edgeTf.out); gl.getBufferSubData(gl.COPY_READ_BUFFER, 0, r); gl.bindBuffer(gl.COPY_READ_BUFFER, null);
    gl.bindVertexArray(vao); gl.useProgram(program);
    const half = L / 2, key = (i) => `${Math.round(edgeTf.xs[2 * i] * 1000)},${Math.round(edgeTf.xs[2 * i + 1] * 1000)}`, surf = new Map();
    let over = -Infinity, gap = 0, pairs = 0, unmatched = 0;
    for (let i = 0; i < edgeTf.n; i += 1) if (edgeTf.kind[i] === 1) { surf.set(key(i), i); over = Math.max(over, Math.abs(r[3 * i]) - half, Math.abs(r[3 * i + 2]) - half); }
    for (let i = 0; i < edgeTf.n; i += 1) if (edgeTf.kind[i] === 2) {
      const j = surf.get(key(i)); if (j === undefined) { unmatched += 1; continue; }
      pairs += 1; gap = Math.max(gap, Math.hypot(r[3 * i] - r[3 * j], r[3 * i + 1] - r[3 * j + 1], r[3 * i + 2] - r[3 * j + 2]));
    }
    // fix6: adjacent surface vertices: largest vertical step |dy| and slope |dy| / |dxz| (displaced),
    // for edges within 3 cells of a wall vs the interior
    const N = Math.round(Math.sqrt(surf.size)) - 1, sp = L / N, grid = new Int32Array((N + 1) * (N + 1)).fill(-1);
    for (const [, i] of surf) { const gi = Math.round((edgeTf.xs[2 * i] + half) / sp), gj = Math.round((edgeTf.xs[2 * i + 1] + half) / sp); if (gi >= 0 && gj >= 0 && gi <= N && gj <= N) grid[gj * (N + 1) + gi] = i; }
    let dyE = 0, dyI = 0, slE = 0, slI = 0;
    for (let gj = 0; gj <= N; gj += 1) for (let gi = 0; gi <= N; gi += 1) for (const [di, dj] of [[1, 0], [0, 1]]) {
      if (gi + di > N || gj + dj > N) continue;
      const a = grid[gj * (N + 1) + gi], b = grid[(gj + dj) * (N + 1) + gi + di]; if (a < 0 || b < 0) continue;
      const dy = Math.abs(r[3 * a + 1] - r[3 * b + 1]), dh = Math.hypot(r[3 * a] - r[3 * b], r[3 * a + 2] - r[3 * b + 2]), sl = dy / Math.max(dh, 1e-3);
      const near = Math.min(gi, gj, N - gi - di, N - gj - dj) < 3;
      if (gi + di === N || gj + dj === N) window.__dyWrap = Math.max(window.__dyWrap || 0, dy); else if (near) window.__dyNear = Math.max(window.__dyNear || 0, dy);
      if (near) { dyE = Math.max(dyE, dy); slE = Math.max(slE, sl); } else { dyI = Math.max(dyI, dy); slI = Math.max(slI, sl); }
    }
    const res = { gap, overhang: over, pairs, unmatched, dyEdge: dyE, dyIn: dyI, slopeEdge: slE, slopeIn: slI };
    window.__edgeGap = res;
    const m = window.__edgeGapMax || { gap: 0, overhang: -Infinity, frames: 0, unmatched: 0 };
    window.__edgeGapMax = { gap: Math.max(m.gap, gap), overhang: Math.max(m.overhang, over), frames: m.frames + 1, unmatched: Math.max(m.unmatched, unmatched), pairs,
      dyEdge: Math.max(m.dyEdge || 0, dyE), dyIn: Math.max(m.dyIn || 0, dyI), slopeEdge: Math.max(m.slopeEdge || 0, slE), slopeIn: Math.max(m.slopeIn || 0, slI) };
  }
  const vao = webgl2 ? gl.createVertexArray() : null;
  if (vao) gl.bindVertexArray(vao);
  gl.enable(gl.DEPTH_TEST);
  const cpuLocs = locate(cpuProgram);
  const gpuLocs = gpuProgram ? locate(gpuProgram) : null;
  const fftLocs = fftProgram ? locate(fftProgram) : null;
  if (fftLocs) {
    for (const name of ["physA", "physB", "physL", "physF", "physG", "physK", "foamLace", "foamT", "physS", "strandsOn", "crestLift", "physSF", "fineWin", "fineCam", "foamOff", "waterTurb", "waterSc", "sceneTex", "sceneOn", "sfRaw", "uFloorMain", "uLandOn", "physN", "foamDrift", "curlU", "physC", "dayTint", "bandStats", "fftR0", "fftR1", "fftR2", "fftR3", "fftStats", "fftLevels", "fftL", "choppiness", "pixAngle", "uCausPix", "lodBias", "minLod", "farHalve", "oneCopyFar", "tileThin", "ringLodAdd", "antiTile", "block", "xCount", "x0", "x1"]) {
      fftLocs[name] = gl.getUniformLocation(fftProgram, name);
    }
    fftLocs.subMss = gl.getUniformLocation(fftProgram, "subMssU");
    fftLocs.gridMss = gl.getUniformLocation(fftProgram, "uGridMss"); // (beach page only; null elsewhere)
    fftLocs.meta = gl.getAttribLocation(fftProgram, "meta");
    fftLocs.clusterTex = gl.getUniformLocation(fftProgram, "clusterTex");
    fftLocs.sandArr = gl.getUniformLocation(fftProgram, "sandArr"); // #116 (null with ?assets=old)
    fftLocs.uSandOn = gl.getUniformLocation(fftProgram, "uSandOn");
    fftLocs.clusterGrid = gl.getUniformLocation(fftProgram, "clusterGrid");
    fftLocs.seabedLut = gl.getUniformLocation(fftProgram, "seabedLut");
  }
  // Explicit sampler units at link, including programs that are not drawn yet and the
  // ?assets=old / ?curl=old variants (the location is null when that sampler is compiled out).
  // sandArr is a sampler2DArray on SAND_UNIT (25). uLip is a sampler2D on LIP_TEX_UNIT (26).
  {
    const was = gl.getParameter(gl.CURRENT_PROGRAM);
    for (const pr of [cpuProgram, gpuProgram, fftProgram]) {
      if (!pr) continue;
      gl.useProgram(pr);
      const sand = gl.getUniformLocation(pr, "sandArr");
      if (sand) gl.uniform1i(sand, SAND_UNIT);
      const lip = gl.getUniformLocation(pr, "uLip");
      if (lip) gl.uniform1i(lip, LIP_TEX_UNIT);
      // sceneTex lives on unit 16 (see the scene pass). Left at 0 it shares chopTex's unit.
      const sceneU = gl.getUniformLocation(pr, "sceneTex");
      if (sceneU) gl.uniform1i(sceneU, 16);
    }
    gl.useProgram(was);
  }
  const fftMesh = { xz: gl.createBuffer(), meta: gl.createBuffer(), index: gl.createBuffer(), count: 0, key: "" };
  // 0.13.1 #139: the island's static land mesh (fftView.js buildLandMesh), drawn with the sea's program
  const landMesh = LAND_NEW ? { xz: gl.createBuffer(), meta: gl.createBuffer(), index: gl.createBuffer(), count: 0, key: "" } : null;
  const fftParams = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
  const lodBias = Number(fftParams.get("lodBias") || 1);
  const minLod = Number(fftParams.get("minLod") || 0);
  const oneCopyFar = fftParams.has("onecopy") ? Number(fftParams.get("onecopy")) : ONE_COPY_DEFAULT;
  const tileThin = fftParams.has("tilethin") ? Number(fftParams.get("tilethin")) : TILE_THIN_DEFAULT;
  const frontToBack = (fftParams.has("f2b") ? Number(fftParams.get("f2b")) : 1) > 0.5; // v28-lod: nearest chunks first (?f2b=0 off)
  // v28-lod: ?farhalve=1 quarters the ring density past 840 m (default set below after the estimate)
  const farHalve = fftParams.has("farhalve") ? Number(fftParams.get("farhalve")) : FAR_HALVE_DEFAULT;
  const antiTile = fftParams.get("antiTile") === "0" ? 0 : 1;
  const chunkOnly = (fftParams.has("chunk") ? Number(fftParams.get("chunk")) : CHUNK_DEFAULT) > 0.5;
  // v29: the cut-away block (walls + floor) on the chunk; ?block=0 = the v28 chunk alone;
  // ?seafloordebug=1 leaves the surface out (floor colour checks, GAD spec section 4).
  const blockOn = (fftParams.has("block") ? Number(fftParams.get("block")) : 1) > 0.5;
  const floorDebug = fftParams.get("seafloordebug") === "1";
  const blockMesh = { xz: gl.createBuffer(), meta: gl.createBuffer(), index: gl.createBuffer(), count: 0, key: "" };
  // Four walls (top row = the surface edge vertices, meta.w 2; bottom row at the floor, 3) and the
  // floor (meta.w 4), at the tile's own vertex spacing so the wall top meets every surface vertex.
  function buildBlockMesh(N, L) {
    const xz = [], meta = [], idx = [], h = L / 2, s = L / N;
    // QM corner fix: one perimeter loop of 4N top/bottom vertex pairs, so each corner vertex is
    // shared by both walls (one vertex, one displaced height and horizontal shift = the corner texel).
    const P = 4 * N;
    for (let k = 0; k < P; k += 1) {
      const side = Math.floor(k / N), i = k % N;
      const x = [-h + i * s, h, h - i * s, -h][side], z = [-h, -h + i * s, h, h - i * s][side];
      xz.push(x, z, x, z); meta.push(0, 0, 0, 2, 0, 0, 0, 3);
    }
    for (let k = 0; k < P; k += 1) { const a = 2 * k, b = 2 * ((k + 1) % P); idx.push(a, a + 1, b, b, a + 1, b + 1); }
    // v29.1 fix2: the floor is a fan from the centre to the walls' (displaced) bottom vertices
    const f = xz.length / 2;
    // v29.1 fix3: the fan's rim has its OWN floor vertices (meta.w 5: floor kind, shifted like the wall
    // bottom at the same perimeter point). fix2 reused the wall-bottom vertices (kind 1), so vKind was
    // interpolated 2 -> 1 across every fan triangle and the centre square / corner diagonals switched
    // between the floor and the wall shader.
    if (fftParams.get("island") !== "1") {
      xz.push(0, 0); meta.push(0, 0, 0, 4);
      for (let k = 0; k < P; k += 1) { xz.push(xz[2 * (2 * k + 1)], xz[2 * (2 * k + 1) + 1]); meta.push(0, 0, 0, 5); }
      for (let k = 0; k < P; k += 1) idx.push(f, f + 1 + k, f + 1 + ((k + 1) % P));
    } else {
      // A fan from the tile centre draws a straight edge across the island.
      // The floor is a grid instead, so that edge is not there.
      const cols = N + 1;
      const base = xz.length / 2;
      for (let j = 0; j <= N; j += 1) for (let i = 0; i <= N; i += 1) {
        xz.push(-h + i * s, -h + j * s);
        meta.push(0, 0, 0, 6);
      }
      for (let j = 0; j < N; j += 1) for (let i = 0; i < N; i += 1) {
        const a = base + j * cols + i;
        const b = a + 1, c = a + cols, d = c + 1;
        idx.push(a, b, c, b, d, c);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, blockMesh.xz); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(xz), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ARRAY_BUFFER, blockMesh.meta); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(meta), gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, blockMesh.index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(idx), gl.STATIC_DRAW);
    blockMesh.count = idx.length; blockMesh.wallCount = 6 * P; blockMesh.cpu = { xz, meta }; edgeTf.n = 0; blockMesh.key = `${N}/${L}`;
  }
  // v29 coral / rock clusters (GAD spec 2.3): ~3 per 100 m^2 (a 5.4 m jittered cell, 12% empty, so
  // 2-4 locally), 1-3 m across, 3-8 heads 0.3-1.0 m high, instanced low domes. Seeded, so the same
  // size always gives the same reef. Visual only: nothing is read back by the physics.
  const CLUSTER_CELL = 9.9; // AO table cell: holds at most one reef patch centre
  const clusters = { key: "", count: 0, grid: [0, CLUSTER_CELL, 0], tex: gl.createTexture(), program: null, vao: null, inst: null, indexCount: 0 };
  const sandArr = webgl2 ? createSandArray(gl) : null; // #116 the photo detail, and the cluster table's layer
  if (webgl2 && blockOn) {
    const vs = CLUSTER_VS, fs = CLUSTER_FS;
    const prog = gl.createProgram();
    gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fs));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "cluster link failed");
    samplerReports.reef = assertFragmentSamplers(gl, prog, fs, "reef");
    clusters.program = prog;
    clusters.viewProj = gl.getUniformLocation(prog, "viewProj"); clusters.lutLoc = gl.getUniformLocation(prog, "seabedLut"); clusters.depth = gl.getUniformLocation(prog, "depth"); clusters.raw = gl.getUniformLocation(prog, "raw");
    clusters.sun = gl.getUniformLocation(prog, "uSun");
    clusters.seatK = gl.getUniformLocation(prog, "uSeatK");
    clusters.light = gl.getUniformLocation(prog, "uLight");
    clusters.shVP = gl.getUniformLocation(prog, "uShVP");
    clusters.causDay = gl.getUniformLocation(prog, "uCausDay");
    clusters.causDeep = gl.getUniformLocation(prog, "uCausDeep");
    clusters.seaL = gl.getUniformLocation(prog, "uSeaL");
    clusters.caustO = gl.getUniformLocation(prog, "uCaustO");
    clusters.caustTile = gl.getUniformLocation(prog, "uCaustTile");
    clusters.causT = gl.getUniformLocation(prog, "uCausT");
    clusters.causRough = gl.getUniformLocation(prog, "uCausRough");
    clusters.causMss = gl.getUniformLocation(prog, "uCausMss");
    clusters.rip = gl.getUniformLocation(prog, "uRip"); clusters.ripP = gl.getUniformLocation(prog, "uRipP"); // #73
    clusters.causK = gl.getUniformLocation(prog, "uCausK");
    clusters.lodLoc = gl.getUniformLocation(prog, "uLod"); clusters.spLoc = gl.getUniformLocation(prog, "uSpecies"); // #117 (null on ?assets=old)
    clusters.lodEye = gl.getUniformLocation(prog, "uLodEye"); clusters.lodD = gl.getUniformLocation(prog, "uLodD");
    clusters.wave = Object.fromEntries(["fftR1", "fftR2", "fftL", "physN", "chopTex", "chopSize", "chopScale", "chopN", "chopOn", "fineTex", "fineSize", "fineScale", "fineN", "fineOn", "uCausPix", "uEye"].map((n) => [n, gl.getUniformLocation(prog, n)]));
    // unit dome: 10 segments x 3 rings + apex, base ring slightly flared, flattened top
    const SEG = 10, RINGS = 3, P = [], I = [];
    for (let k = 0; k < RINGS; k += 1) {
      const el = (k / RINGS) * Math.PI / 2, rr = Math.cos(el) * (k === 0 ? 1.08 : 1), y = Math.pow(Math.sin(el), 0.8);
      for (let i = 0; i < SEG; i += 1) { const t = (i / SEG) * 2 * Math.PI; P.push(rr * Math.cos(t), y, rr * Math.sin(t)); }
    }
    P.push(0, 1, 0);
    for (let k = 0; k < RINGS - 1; k += 1) for (let i = 0; i < SEG; i += 1) {
      const a = k * SEG + i, b = k * SEG + (i + 1) % SEG; I.push(a, a + SEG, b, b, a + SEG, b + SEG);
    }
    const apex = RINGS * SEG;
    for (let i = 0; i < SEG; i += 1) I.push((RINGS - 1) * SEG + i, apex, (RINGS - 1) * SEG + (i + 1) % SEG);
    clusters.indexCount = I.length;
    clusters.vao = gl.createVertexArray(); gl.bindVertexArray(clusters.vao);
    const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(P), gl.STATIC_DRAW);
    const lp = gl.getAttribLocation(prog, "pos"); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 3, gl.FLOAT, false, 0, 0);
    const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(I), gl.STATIC_DRAW);
    clusters.inst = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, clusters.inst);
    for (const [name, off] of [["inst0", 0], ["inst1", 16], ["inst2", 32]]) {
      const l = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(l);
      gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 48, off); gl.vertexAttribDivisor(l, 1);
    }
    const bindInst = (vao, buf) => {
      gl.bindVertexArray(vao); gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      for (const [name, off] of [["inst0", 0], ["inst1", 16], ["inst2", 32]]) {
        const l = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(l);
        gl.vertexAttribPointer(l, 4, gl.FLOAT, false, 48, off); gl.vertexAttribDivisor(l, 1);
      }
    };
    bindInst(clusters.vao, clusters.inst);
    function partMesh(positions, indices) {
      const vaoP = gl.createVertexArray(); gl.bindVertexArray(vaoP);
      const pb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, pb);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(positions), gl.STATIC_DRAW);
      const lp = gl.getAttribLocation(prog, "pos"); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 3, gl.FLOAT, false, 0, 0);
      const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(indices), gl.STATIC_DRAW);
      const inst = gl.createBuffer();
      bindInst(vaoP, inst);
      return { vao: vaoP, inst, indexCount: indices.length, count: 0 };
    }
    // A tapered cone with a closed top, so a head reads from above.
    const cone = (pos, idx, x0, z0, x1, z1, y0, y1, rad, seg = 6) => {
      const base = pos.length / 3;
      for (let i = 0; i < seg; i += 1) {
        const a = (i / seg) * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
        pos.push(x0 + c * rad, y0, z0 + s * rad, x1 + c * rad * 0.45, y1, z1 + s * rad * 0.45);
      }
      const tip = pos.length / 3;
      pos.push(x1, y1 + rad * 0.15, z1);
      for (let i = 0; i < seg; i += 1) {
        const a = base + i * 2, b = base + ((i + 1) % seg) * 2;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
        idx.push(a + 1, b + 1, tip);
      }
    };
    const tubeP = [], tubeI = [];
    [[0, 0, 0, 0, 0.2, 1], [0.34, 0.06, 0.34, 0.06, 0.12, 0.7], [-0.28, 0.18, -0.28, 0.18, 0.11, 0.55], [0.08, -0.32, 0.08, -0.32, 0.13, 0.82], [-0.1, -0.16, -0.1, -0.16, 0.09, 0.42]].forEach(([x, z, x1, z1, rad, h]) => cone(tubeP, tubeI, x, z, x1, z1, 0, h, rad, 6));
    const branchP = [], branchI = [];
    [[0.85, 0.2, 1.15, 0.16], [-0.75, 0.55, 0.95, 0.12], [0.35, -0.9, 1.05, 0.13], [-0.25, -0.7, 0.8, 0.1], [0.15, 0.85, 0.7, 0.09]].forEach(([x, z, h, rad]) => cone(branchP, branchI, 0, 0, x, z, 0.02, h, rad, 5));
    const tableP = [], tableI = [];
    cone(tableP, tableI, 0, 0, 0, 0, 0, 0.35, 0.14, 6);
    {
      const base = tableP.length / 3;
      const seg = 12;
      tableP.push(0, 0.4, 0);
      for (let i = 0; i < seg; i += 1) {
        const a = (i / seg) * Math.PI * 2;
        tableP.push(Math.cos(a) * 1.55, 0.34, Math.sin(a) * 1.55);
      }
      const hub = base;
      for (let i = 0; i < seg; i += 1) tableI.push(hub, hub + 1 + i, hub + 1 + (i + 1) % seg);
    }
    const fanP = [], fanI = [];
    {
      const seg = 8;
      const hubL = fanP.length / 3; fanP.push(-0.06, 0.08, 0);
      const hubR = fanP.length / 3; fanP.push(0.06, 0.08, 0);
      for (let i = 0; i <= seg; i += 1) {
        const a = -Math.PI * 0.15 + (i / seg) * Math.PI * 1.15;
        fanP.push(0, 0.08 + Math.sin(a) * 1.05, Math.cos(a) * 0.85);
      }
      for (let i = 0; i < seg; i += 1) {
        fanI.push(hubL, 2 + i, 3 + i);
        fanI.push(hubR, 3 + i, 2 + i);
      }
    }
    const rockP = [], rockI = [];
    {
      const seg = 8, rings = 4;
      for (let k = 0; k <= rings; k += 1) {
        const t = k / rings, el = (t - 0.5) * Math.PI, rr = Math.cos(el);
        const y = Math.sin(el) * 0.42 + 0.48;
        for (let i = 0; i < seg; i += 1) {
          const a = (i / seg) * Math.PI * 2;
          const wob = 0.82 + 0.18 * Math.sin(2 * a + k);
          rockP.push(Math.cos(a) * rr * wob, y, Math.sin(a) * rr * wob * 0.9);
        }
      }
      for (let k = 0; k < rings; k += 1) for (let i = 0; i < seg; i += 1) {
        const a = k * seg + i, b = k * seg + (i + 1) % seg;
        rockI.push(a, a + seg, b, b, a + seg, b + seg);
      }
    }
    const grassP = [], grassI = [];
    for (let b = 0; b < 5; b += 1) {
      const a = (b / 5) * Math.PI, c = Math.cos(a), s = Math.sin(a);
      const o = grassP.length / 3;
      grassP.push((c - s) * 0.08, 0, (s + c) * 0.08, (c + s) * 0.08, 0, (s - c) * 0.08, c * 0.35, 1, s * 0.35);
      grassI.push(o, o + 1, o + 2);
    }
    const shellP = [], shellI = [];
    for (let i = 0; i < 8; i += 1) {
      const a = (i / 8) * Math.PI * 2;
      shellP.push(Math.cos(a) * 0.7, 0.08 + 0.12 * Math.sin(a * 2), Math.sin(a) * 0.45);
    }
    shellP.push(0, 0.22, 0);
    for (let i = 0; i < 8; i += 1) shellI.push(i, (i + 1) % 8, 8);
    // #117 the new coral: near and far meshes per species and variant, each its own instanced draw (the shadow pass
    // draws every entry as it did the v011 parts)
    if (!ASSETS_OLD) {
      const meshes = buildCoralMeshes(), parts = {}, base = {}, tris = {}, tops = {};
      for (const [key, e] of Object.entries(meshes)) {
        base[key] = e.base; tops[key] = e.top; tris[key] = {};
        for (const lod of [0, 1]) {
          const pm = packMesh(lod ? e.far : e.near);
          const vaoP = gl.createVertexArray(); gl.bindVertexArray(vaoP);
          const vb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, vb); gl.bufferData(gl.ARRAY_BUFFER, pm.data, gl.STATIC_DRAW);
          gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 32, 0);
          gl.enableVertexAttribArray(4); gl.vertexAttribPointer(4, 3, gl.FLOAT, false, 32, 12);
          gl.enableVertexAttribArray(5); gl.vertexAttribPointer(5, 2, gl.FLOAT, false, 32, 24);
          const ib = gl.createBuffer(); gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, pm.index, gl.STATIC_DRAW);
          const inst = gl.createBuffer();
          bindInst(vaoP, inst);
          parts[`${key}:${lod ? "f" : "n"}`] = { vao: vaoP, inst, indexCount: pm.index.length, count: 0, lod, sp: e.species, key };
          tris[key][lod ? "far" : "near"] = pm.tris;
        }
      }
      clusters.coral = { parts, base, tris, top: (k) => tops[k], all: {}, eye: null, dd: 0, D: CORAL_LOD.slice() };
      globalThis.__coralTris = tris;
    }
    clusters.parts = clusters.coral ? clusters.coral.parts : {
      brain: { vao: clusters.vao, inst: clusters.inst, indexCount: clusters.indexCount, count: 0 },
      branch: partMesh(branchP, branchI),
      table: partMesh(tableP, tableI),
      fan: partMesh(fanP, fanI),
      tube: partMesh(tubeP, tubeI),
      rock: partMesh(rockP, rockI),
      grass: partMesh(grassP, grassI),
      shell: partMesh(shellP, shellI),
    };
    gl.bindVertexArray(vao);
  }
  const REEF_DENSITY = fftParams.has("reefdensity") ? Number(fftParams.get("reefdensity")) : 0.5;
  const latt = (i, j) => { let t = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) >>> 0; t = Math.imul(t ^ (t >>> 13), 1274126177); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; };
  const lowNoise = (x, y) => { const i = Math.floor(x), j = Math.floor(y); let u = x - i, v = y - j; u = u * u * (3 - 2 * u); v = v * v * (3 - 2 * v);
    return (latt(i, j) * (1 - u) + latt(i + 1, j) * u) * (1 - v) + (latt(i, j + 1) * (1 - u) + latt(i + 1, j + 1) * u) * v; };
  // GAD 09:52 reef: clusters come in patches of 3-8 with >= 10 m of bare sand between patches
  // (dart throwing, seeded), patch radius 2-6 m and cluster radius 0.5-1.5 m (3x each), so the
  // floor reads as scattered reef patches, not a dot field. ?reefdensity= scales the count
  // relative to the spec's 3 per 100 m^2 (default 0.5). The AO table holds one patch per 9.9 m cell.
  const seabedTex = gl.createTexture();
  if (webgl2) {
    const n = SEABED_LUT.n, d = new Float32Array(n * 3 * 4);
    ["A", "T", "Td"].forEach((k, r) => SEABED_LUT[k].forEach((c, i) => { d.set([c[0], c[1], c[2], 1], 4 * (r * n + i)); }));
    gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, seabedTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, n, 3, 0, gl.RGBA, gl.FLOAT, d);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    gl.activeTexture(gl.TEXTURE0);
  }
  // #117 the near / far instance lists, cut round the eye with an 8 m margin either side of the dither band (the shader
  // fades by the exact distance each frame), recut when the eye has moved 4 m or the detail distance changed.
  function coralLod(eye) {
    const C = clusters.coral; if (!C) return;
    const dd = detailDist(), M = 8;
    if (C.eye && C.dd === dd && Math.hypot(eye[0] - C.eye[0], eye[1] - C.eye[1], eye[2] - C.eye[2]) < M / 2) return;
    C.eye = eye.slice(); C.dd = dd; C.D = [CORAL_LOD[0] * dd, CORAL_LOD[1] * dd];
    const [D0, D1] = C.D;
    for (const [key, data] of Object.entries(C.all)) {
      const near = [], far = [];
      for (let i = 0; i < data.length; i += 12) {
        const h = 1.8 * data[i + 3], d = Math.hypot(eye[0] - data[i], eye[1] - (data[i + 8] + 0.5 * h), eye[2] - data[i + 1]);
        if (d < D1 + M) near.push(i); if (d > D0 - M) far.push(i);
      }
      for (const [lod, list] of [["n", near], ["f", far]]) {
        const part = C.parts[`${key}:${lod}`], buf = new Float32Array(list.length * 12);
        list.forEach((i, k) => buf.set(data.subarray(i, i + 12), k * 12));
        gl.bindBuffer(gl.ARRAY_BUFFER, part.inst); gl.bufferData(gl.ARRAY_BUFFER, buf, gl.DYNAMIC_DRAW);
        part.count = list.length;
      }
    }
    let nN = 0, nF = 0, tN = 0, tF = 0;
    for (const p of Object.values(C.parts)) { if (p.lod) { nF += p.count; tF += p.count * p.indexCount / 3; } else { nN += p.count; tN += p.count * p.indexCount / 3; } }
    globalThis.__coralLod = { D: C.D, near: nN, far: nF, nearTris: tN, farTris: tF };
  }
  // the reef draw (scene pass and the view): every part, with its LOD and species (#117)
  function drawClusterParts(eye) {
    if (clusters.lodEye) { gl.uniform3f(clusters.lodEye, eye[0], eye[1], eye[2]); gl.uniform2f(clusters.lodD, clusters.coral.D[0], clusters.coral.D[1]); }
    for (const part of Object.values(clusters.parts)) if (part.count) {
      if (clusters.lodLoc) { gl.uniform1f(clusters.lodLoc, part.lod); gl.uniform1f(clusters.spLoc, part.sp); }
      gl.bindVertexArray(part.vao); gl.drawElementsInstanced(gl.TRIANGLES, part.indexCount, gl.UNSIGNED_SHORT, 0, part.count);
    }
  }
  function buildClusters(L, N, depthIn, islandIn) {
    const C = CLUSTER_CELL, n = Math.ceil(L / C), x0 = -n * C / 2, half = L / 2, GAP = 10;
    const cells = new Uint8Array(n * n * 4), heads = [];
    let st = 0x5eaf1009 >>> 0;
    const rng = () => { st = (st + 0x6d2b79f5) >>> 0; let t = st; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
    // The same depth and island state the draw uses (and the rebuild key holds).
    const depth = Number(depthIn) > 0 ? Number(depthIn) : 40;
    const islandOn = !!islandIn && fftParams.get("island") === "1";
    const shore = islandOn ? useIsland(L, depth) : null;
    const sc = shore ? Math.min(1.7, Math.max(0.6, shore.scale)) : 1;
    // Lowest local y of each mesh. The shader puts that vertex at
    // seat + baseY * h + 0.02, so the seat has to cancel baseY and the 0.02.
    const MESH_BASE = {
      brain: 0,
      branch: 0.02,
      table: 0,
      fan: 0.08 + Math.sin(-Math.PI * 0.15) * 1.05,
      tube: 0,
      rock: Math.sin(-Math.PI / 2) * 0.42 + 0.48,
      grass: 0,
      shell: 0.08 - 0.12,
    };
    const SINK = 0.04; // metres the lowest vertex is set into the sand
    // rise/run; steeper than this and a head cannot rest. 0.10 #item6: on the beach's deeper shelf, 0.25: its drop-off
    // (up to 1:3.3) is bare sand, and a head seated at the foot of its footprint there stood 3-4 m tall, up into the
    // swell's troughs, and read as a block.
    const SLOPE_MAX = BEACH_SHELF10 && ISLAND_PAGE_TYPE === "beach" ? 0.25 : 0.5;
    // One floor vertex, the same y the block mesh writes: the visual cut
    // (VISUAL_CUT of the real column), then, island on, the drawn bank
    // (islandFloorV in fftView: the physics bed through the visual map).
    // Island off: that vertex is only the centre and the rim; the span is the fan, drawn at cutOf(depth)
    // of the column (#47: the true depth past 100 m; uCutT in the shaders).
    const vertBed = (x, z) => {
      const yOpen = islandIn ? visualBedY(x, z, L, depth) : openBedY(x, z, L, depth);
      if (!shore) return yOpen;
      return islandFloorVisual(x, z, depth, shore, yOpen);
    };
    const rimXZ = (k) => {
      const hh = L / 2, s = L / N, P = 4 * N;
      k = ((k % P) + P) % P;
      const side = Math.floor(k / N), i = k % N;
      return [[-hh + i * s, -hh], [hh, -hh + i * s], [hh - i * s, hh], [-hh, hh - i * s]][side];
    };
    // Height of the triangle that is actually drawn under (x, z).
    const renderedBed = (x, z) => {
      const hh = L / 2;
      if (!shore) {
        const yC = vertBed(0, 0);
        const ax = Math.abs(x), az = Math.abs(z);
        if (ax < 1e-8 && az < 1e-8) return yC;
        const tHit = hh / Math.max(ax, az);
        const hx = x * tHit, hz = z * tHit, s = L / N;
        let u;
        if (hz <= -hh + 1e-3) u = (hx + hh) / s;
        else if (hx >= hh - 1e-3) u = N + (hz + hh) / s;
        else if (hz >= hh - 1e-3) u = 2 * N + (hh - hx) / s;
        else u = 3 * N + (hh - hz) / s;
        const u0 = Math.floor(u), f = Math.min(1, Math.max(0, u - u0));
        const P = 4 * N, k0 = ((u0 % P) + P) % P, k1 = (k0 + 1) % P;
        const r0 = rimXZ(k0), r1 = rimXZ(k1);
        const yRim = vertBed(r0[0], r0[1]) * (1 - f) + vertBed(r1[0], r1[1]) * f;
        const a = Math.max(ax, az) / hh;
        return yC * (1 - a) + yRim * a;
      }
      const s = L / N;
      let u = (x + hh) / s, v = (z + hh) / s;
      u = Math.min(N - 1e-6, Math.max(0, u));
      v = Math.min(N - 1e-6, Math.max(0, v));
      const i = Math.floor(u), j = Math.floor(v), fu = u - i, fv = v - j;
      const yAt = (ii, jj) => vertBed(-hh + ii * s, -hh + jj * s);
      const y00 = yAt(i, j), y10 = yAt(i + 1, j), y01 = yAt(i, j + 1), y11 = yAt(i + 1, j + 1);
      // Same split as the floor grid: (i,j) (i+1,j) (i,j+1) and the other half.
      if (fu + fv <= 1) return y00 * (1 - fu - fv) + y10 * fu + y01 * fv;
      return y10 * (1 - fv) + y11 * (fu + fv - 1) + y01 * (1 - fu);
    };
    // Disc of the instance, in the same ellipse the shader scales and rotates.
    const footprint = (x, z, rad, aspect, rot) => {
      const pts = [[x, z]];
      const a = rad * aspect * 1.08, b = rad * 1.08, c = Math.cos(rot), sn = Math.sin(rot);
      for (let i = 0; i < 8; i += 1) {
        const t = (i / 8) * Math.PI * 2, lx = Math.cos(t) * a, lz = Math.sin(t) * b;
        pts.push([x + c * lx - sn * lz, z + sn * lx + c * lz]);
      }
      return pts;
    };
    // Seat on the lowest rendered sample in the footprint, a few centimetres
    // into that sand. Reject dry ground, anything above still water, and a
    // slope a head cannot rest on. hShader is min(1.8 * stored, 0.8 * depth).
    const fitHead = (x, z, radWorld, aspect, rot, hWant, baseY) => {
      const pts = footprint(x, z, radWorld, aspect, rot);
      let lowest = Infinity, steep = 0;
      const bedC = renderedBed(x, z);
      if (!(bedC < 0)) return null;
      if (shore && sandbarBed(x, z, depth, shore) >= 0) return null;
      for (let i = 0; i < pts.length; i += 1) {
        const b = renderedBed(pts[i][0], pts[i][1]);
        if (!(b < 0)) return null;
        if (shore && sandbarBed(pts[i][0], pts[i][1], depth, shore) >= 0) return null;
        if (b < lowest) lowest = b;
        if (i > 0) {
          const dist = Math.hypot(pts[i][0] - x, pts[i][1] - z);
          if (dist > 1e-3) steep = Math.max(steep, Math.abs(b - bedC) / dist);
        }
      }
      if (steep > SLOPE_MAX) return null;
      // Height is limited by the drawn column over the seat, not the real
      // depth: a 5 m sea draws a 1.9 m column, which cannot host a 4 m head.
      // The tallest mesh point (1.25 h above its base) stays under the
      // surface cap, and a head takes at most 70% of the column it stands in.
      const rise = Math.max(1.25 - baseY, 0.2);
      // 0.10 #item6: on the beach's deeper shelf the heads on the bars stood up to 3 m and their tops came out in the
      // swell's troughs: there they keep 0.8 m of water over them and are at most 2 m tall.
      const SH6 = BEACH_SHELF10 && ISLAND_PAGE_TYPE === "beach";
      const hCap = (-(SH6 ? 0.8 : 0.06) - lowest + SINK) / rise;
      let hShader = Math.min(1.8 * hWant * sc, 0.7 * -lowest, hCap, SH6 ? 2.0 : Infinity);
      if (!(hShader >= 0.22)) return null;
      const stored = hShader / 1.8;
      const seat = lowest - SINK - baseY * hShader - 0.02;
      return { bed: lowest, bedC, seat, stored, hShader, steep };
    };
    // Real still-water depth (what grows where), not the drawn one.
    const stillAt = (x, z) => {
      const open = -depth + bedRelief(x, z, L, depth);
      if (!shore) return Math.max(0, -open);
      const b = sandbarBed(x, z, depth, shore);
      if (b >= 0) return 0;
      return Math.max(0, -Math.max(open, b));
    };
    const CORAL = {
      brain: [[0.55, 0.28, 0.42], [0.62, 0.34, 0.26], [0.48, 0.30, 0.22], [0.72, 0.48, 0.36], [0.70, 0.32, 0.38], [0.80, 0.76, 0.68]],
      branch: [[0.50, 0.24, 0.40], [0.66, 0.38, 0.24], [0.34, 0.46, 0.28], [0.58, 0.30, 0.22], [0.46, 0.28, 0.48], [0.84, 0.80, 0.72]],
      table: [[0.58, 0.32, 0.36], [0.42, 0.48, 0.30], [0.64, 0.42, 0.26], [0.52, 0.26, 0.44], [0.76, 0.55, 0.38], [0.82, 0.78, 0.70]],
      fan: [[0.56, 0.26, 0.42], [0.60, 0.32, 0.24], [0.36, 0.44, 0.30], [0.68, 0.40, 0.32], [0.48, 0.28, 0.36], [0.86, 0.82, 0.74]],
      tube: [[0.46, 0.26, 0.44], [0.58, 0.36, 0.26], [0.38, 0.46, 0.30], [0.64, 0.38, 0.30], [0.52, 0.30, 0.28], [0.80, 0.76, 0.68]],
    };
    const ROCKC = [[0.28, 0.26, 0.23], [0.22, 0.24, 0.2], [0.34, 0.28, 0.22], [0.18, 0.17, 0.16], [0.30, 0.27, 0.22]];
    const GRASSC = [[0.24, 0.40, 0.18], [0.30, 0.42, 0.16], [0.20, 0.34, 0.16]];
    const SHELLC = [[0.70, 0.62, 0.50], [0.62, 0.48, 0.40], [0.78, 0.72, 0.64], [0.58, 0.42, 0.38]];
    const bags = {};
    for (const name of Object.keys(clusters.coral ? clusters.coral.base : clusters.parts || {})) bags[name] = [];
    const audit = [];
    // #117: richer, per-species colours (linear albedo, as the v011 palette)
    const CORAL2 = {
      brain: [[0.62, 0.50, 0.30], [0.48, 0.50, 0.30], [0.70, 0.62, 0.42], [0.58, 0.38, 0.28], [0.50, 0.56, 0.40], [0.66, 0.46, 0.50]],
      branch: [[0.62, 0.48, 0.32], [0.55, 0.42, 0.30], [0.68, 0.58, 0.40], [0.50, 0.34, 0.52], [0.46, 0.52, 0.60]],
      table: [[0.52, 0.44, 0.30], [0.42, 0.48, 0.32], [0.60, 0.52, 0.36], [0.46, 0.50, 0.56], [0.62, 0.46, 0.48]],
      fan: [[0.56, 0.24, 0.56], [0.82, 0.58, 0.22], [0.72, 0.26, 0.24], [0.62, 0.34, 0.64], [0.80, 0.72, 0.40]],
      tube: [[0.46, 0.24, 0.56], [0.86, 0.46, 0.20], [0.80, 0.70, 0.30], [0.36, 0.50, 0.72], [0.62, 0.30, 0.30]],
      plate: [[0.42, 0.46, 0.28], [0.66, 0.42, 0.48], [0.54, 0.44, 0.30], [0.48, 0.56, 0.40]],
      elkhorn: [[0.68, 0.52, 0.30], [0.62, 0.46, 0.28], [0.72, 0.60, 0.40]],
    };
    // #117: the species by depth from one draw u (the v011 pick took one too, so the seeded stream and the layout are
    // the v011 ones); old is the shape v011 drew from the same u, for the seat emulation in put.
    const OLD5 = ["brain", "branch", "table", "fan", "tube"];
    const SPEC7 = ["brain", "branch", "table", "fan", "tube", "plate", "elkhorn"];
    const speciesFor = (u, still) => {
      const d = Math.min(1, Math.max(0, (still - 3) / 15)); // 0 shallow (<3 m) .. 1 deep (>18 m)
      const w = [2.5, 3 - 2 * d, 2.2 - 1 * d, 0.4 + 2.6 * d, 0.5 + 2.5 * d, 1 + 1.5 * d, 3 * (1 - d) * (1 - d)];
      const tot = w.reduce((a, b) => a + b, 0);
      let acc = 0, name = SPEC7[6];
      for (let i = 0; i < 7; i += 1) { acc += w[i] / tot; if (u < acc) { name = SPEC7[i]; break; } }
      return { name, old: OLD5[Math.min(4, Math.floor(u * 5))] };
    };
    const hashXZ = (x, z) => { let t = (Math.imul(Math.round(x * 1000), 374761393) + Math.imul(Math.round(z * 1000), 668265263)) >>> 0; t = Math.imul(t ^ (t >>> 13), 1274126177); return ((t ^ (t >>> 16)) >>> 0) / 4294967296; };
    const put = (name, x, z, rad, h, kind, aspect, rot, rgb, oldName = name) => {
      if (clusters.coral) {
        const key = `${name}#${Math.floor(hashXZ(x, z) * (CORAL_VARIANTS[name] || 1))}`;
        const bagN = bags[key]; if (!bagN) return;
        // the v011 stream drew the colour scale only when its own mesh seated: emulate that draw, then seat the new mesh
        const fitOld = fitHead(x, z, rad * sc, aspect, rot, h, MESH_BASE[oldName] ?? 0);
        const cs = fitOld ? 0.85 + 0.3 * rng() : 0.85 + 0.3 * hashXZ(z, x);
        const baseN = clusters.coral.base[key];
        const fitN = fitHead(x, z, rad * sc, aspect, rot, h, baseN);
        if (!fitN) return;
        bagN.push(x, z, rad * sc, fitN.stored, kind, cs, aspect, rot, fitN.seat, rgb[0], rgb[1], rgb[2]);
        const baseD = Math.min(fitN.seat + baseN * fitN.hShader + 0.02, -0.04);
        const topD = Math.min(fitN.seat + clusters.coral.top(key) * fitN.hShader + 0.02, -0.04);
        audit.push({ x, z, kind, name: key, bed: fitN.bed, base: baseD, gap: baseD - fitN.bed, top: topD });
        return;
      }
      const bag = bags[name]; if (!bag) return;
      const baseY = MESH_BASE[name] ?? 0;
      const fit = fitHead(x, z, rad * sc, aspect, rot, h, baseY);
      if (!fit) return;
      bag.push(x, z, rad * sc, fit.stored, kind, 0.85 + 0.3 * rng(), aspect, rot, fit.seat, rgb[0], rgb[1], rgb[2]);
      // Drawn base: the shader's lowest vertex, including the 2 cm lift and the under-water cap.
      const base = Math.min(fit.seat + baseY * fit.hShader + 0.02, -0.04);
      const top = Math.min(fit.seat + 1.25 * fit.hShader + 0.02, -0.04);
      audit.push({ x, z, kind, name, bed: fit.bed, base, gap: base - fit.bed, top });
    };
    const pick = (list) => list[Math.floor(rng() * list.length)];
    const want = L * L * 0.03 * REEF_DENSITY, patches = [];
    let nClusters = 0;
    for (let tries = 0; tries < 120000 && nClusters < want; tries += 1) {
      const rp = 2 * Math.pow(3, rng());                         // 2-6 m (3x)
      const px = (rng() - 0.5) * L, pz = (rng() - 0.5) * L;
      // reef zones: patches gather where an ~80 m seeded noise is high (Clark-Evans R ~1), leaving wide bare sand between
      if (rng() > Math.min(1, Math.max(0, (lowNoise(px / 80 + 31.7, pz / 80 + 11.3) - 0.7) / 0.05))) continue;
      if (Math.abs(px) + rp + 1.5 + 0.015 * L > half || Math.abs(pz) + rp + 1.5 + 0.015 * L > half) continue; // fix4: clear of the edge shift
      if (stillAt(px, pz) < 0.05) continue; // dry sand: no coral, no rock
      const ci = Math.floor((px - x0) / C), cj = Math.floor((pz - x0) / C);
      if (cells[4 * (cj * n + ci) + 3]) continue;
      let ok = true;
      for (const q of patches) { const dx = q[0] - px, dz = q[1] - pz, m = q[2] + rp + GAP; if (dx * dx + dz * dz < m * m) { ok = false; break; } }
      if (!ok) continue;
      patches.push([px, pz, rp]);
      const o = 4 * (cj * n + ci);
      cells[o] = Math.round(((px - x0) / C - ci) * 255); cells[o + 1] = Math.round(((pz - x0) / C - cj) * 255);
      cells[o + 2] = Math.min(255, Math.round((rp + 1) / 8 * 255)); cells[o + 3] = 255;
      const k = 3 + Math.floor(rng() * 6), placed = [];
      for (let c = 0, a = 0; c < k && a < 60; a += 1) {
        const rad = 0.5 * Math.pow(3, rng());                       // 0.5-1.5 m (1-3 m across)
        const t = rng() * 2 * Math.PI, d = Math.sqrt(rng()) * Math.max(rp - rad, 0.2);
        const cx = px + d * Math.cos(t), cz = pz + d * Math.sin(t);
        if (placed.some((q) => Math.hypot(q[0] - cx, q[1] - cz) < 0.7 * (q[2] + rad))) continue;
        placed.push([cx, cz, rad]); c += 1; nClusters += 1;
        const stillC = stillAt(cx, cz);
        const H = (0.35 + 0.75 * rng()) * (0.7 + 0.5 * rng());
        if (stillC >= 1) {
          const sp = clusters.coral ? speciesFor(rng(), stillC) : null;
          const shape = sp ? sp.name : pick(["brain", "branch", "table", "fan", "tube"]);
          const nHeads = 1 + Math.floor(rng() * 3);
          for (let h = 0; h < nHeads; h += 1) {
            const th = rng() * 2 * Math.PI, dd = Math.sqrt(rng()) * rad * 0.55;
            put(shape, cx + dd * Math.cos(th), cz + dd * Math.sin(th), rad * (0.45 + 0.4 * rng()), h === 0 ? H : H * (0.55 + 0.4 * rng()), 0, 0.7 + 0.6 * rng(), rng() * Math.PI * 2, pick(sp ? CORAL2[shape] : CORAL[shape]), sp ? sp.old : shape);
          }
          if (stillC < 10 && rng() < 0.4) put("grass", cx, cz, 0.7 + rng() * 0.6, 0.35 + 0.45 * rng(), 2, 1, rng() * Math.PI, pick(GRASSC));
        }
        if (stillC > 0.05 && rng() < 0.7) {
          const nR = 1 + Math.floor(rng() * 2);
          for (let h = 0; h < nR; h += 1) {
            const th = rng() * 2 * Math.PI, dd = Math.sqrt(rng()) * Math.max(rp * 0.8, 0.4);
            const rr = (0.45 + rng() * 0.85) * (rng() < 0.22 ? 1.6 : 1);
            put("rock", cx + dd * Math.cos(th), cz + dd * Math.sin(th), rr, rr * (0.55 + 0.35 * rng()), 1, 0.75 + 0.5 * rng(), rng() * Math.PI * 2, pick(ROCKC));
          }
        }
        if (stillC > 0.3 && rng() < 0.25) put("shell", cx + (rng() - 0.5) * rp, cz + (rng() - 0.5) * rp, 0.18 + 0.2 * rng(), 0.08, 3, 1, rng() * Math.PI * 2, pick(SHELLC));
      }
    }
    gl.activeTexture(gl.TEXTURE14); gl.bindTexture(gl.TEXTURE_2D, clusters.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, n, n, 0, gl.RGBA, gl.UNSIGNED_BYTE, cells);
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
    // #116 set the 2D table's filters while it is still bound. sandArr.setCells()
    // switches the active unit, and these texParameteri calls would then hit
    // whatever 2D texture is on unit 0 (the sea's per-pixel normals), so Snell's
    // window followed the coarse mesh facets.
    if (sandArr) sandArr.setCells(n, cells);
    gl.activeTexture(gl.TEXTURE0);
    let headN = 0;
    if (clusters.coral) { // #117: every instance kept per mesh key; the near / far lists are cut round the eye (coralLod)
      for (const [key, data] of Object.entries(bags)) { clusters.coral.all[key] = new Float32Array(data); headN += data.length / 12; }
      clusters.coral.eye = null;
    }
    for (const [name, part] of Object.entries(clusters.coral ? {} : clusters.parts)) {
      const data = bags[name] || [];
      gl.bindBuffer(gl.ARRAY_BUFFER, part.inst);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(data), gl.STATIC_DRAW);
      part.count = data.length / 12;
      headN += part.count;
    }
    clusters.count = headN; clusters.grid = [x0, C, n]; clusters.key = `${L}/${N}/${depth}/${islandIn ? 1 : 0}/${VISUAL_CUT}${shore && shore.tide ? `/t${shore.tide}` : ""}`;
    let maxGap = -Infinity, above = 0, nan = 0;
    for (const a of audit) {
      if (!Number.isFinite(a.gap) || !Number.isFinite(a.base) || !Number.isFinite(a.bed)) nan += 1;
      else if (a.gap > maxGap) maxGap = a.gap;
      if (!(a.base < 0) || !(a.top < 0) || !(a.bed < 0)) above += 1;
    }
    if (typeof window !== "undefined") {
      window.__reefAudit = audit;
      window.__reefSeat = { n: audit.length, maxGap: audit.length ? maxGap : 0, above, nan, sink: SINK };
    }
    if (typeof window !== "undefined") window.__reefPatches = patches; window.__clusters = { patches: patches.length, clusters: nClusters, heads: clusters.count, perHundredM2: nClusters / (L * L) * 100, minGapM: GAP, parts: clusters.coral ? Object.fromEntries(Object.entries(clusters.coral.all).map(([k, d]) => [k, d.length / 12])) : Object.fromEntries(Object.entries(clusters.parts).map(([k, p]) => [k, p.count])) };
  }
  // ?top=1: straight down from high up, for the tiling map (review only).
  const topView = fftParams.get("top") === "1";
  const topHeight = Number(fftParams.get("topHeight") || 4200);
  if (gpuLocs) {
    gpuLocs.physA = gl.getUniformLocation(gpuProgram, "physA");
    gpuLocs.physB = gl.getUniformLocation(gpuProgram, "physB");
    gpuLocs.physL = gl.getUniformLocation(gpuProgram, "physL");
    gpuLocs.physF = gl.getUniformLocation(gpuProgram, "physF");
    gpuLocs.physG = gl.getUniformLocation(gpuProgram, "physG");
    gpuLocs.physN = gl.getUniformLocation(gpuProgram, "physN");
    gpuLocs.bandStats = gl.getUniformLocation(gpuProgram, "bandStats");
  }
  let program = cpuProgram;
  let locs = cpuLocs;
  gl.useProgram(program);

  function locate(program) { return {
    xz: gl.getAttribLocation(program, "xz"),
    height: gl.getAttribLocation(program, "height"),
    normal: gl.getAttribLocation(program, "normal"),
    shift: gl.getAttribLocation(program, "shift"),
    broken: gl.getAttribLocation(program, "broken"),
    lip: gl.getAttribLocation(program, "lip"),
    foam: gl.getAttribLocation(program, "foam"),
    flag: gl.getAttribLocation(program, "flag"),
    recent: gl.getAttribLocation(program, "recent"),
    fade: gl.getAttribLocation(program, "fade"),
    age: gl.getAttribLocation(program, "age"),
    ahead: gl.getAttribLocation(program, "ahead"),
    run: gl.getAttribLocation(program, "run"),
    thin: gl.getAttribLocation(program, "thin"),
    viewProj: gl.getUniformLocation(program, "viewProj"),
    lightDir: gl.getUniformLocation(program, "lightDir"),
    eye: gl.getUniformLocation(program, "eye"),
    depth: gl.getUniformLocation(program, "depth"),
    showFlags: gl.getUniformLocation(program, "showFlags"),
    travel: gl.getUniformLocation(program, "travel"),
    chopTex: gl.getUniformLocation(program, "chopTex"),
    chopSize: gl.getUniformLocation(program, "chopSize"),
    chopScale: gl.getUniformLocation(program, "chopScale"),
    chopOn: gl.getUniformLocation(program, "chopOn"),
    fineTex: gl.getUniformLocation(program, "fineTex"),
    fineSize: gl.getUniformLocation(program, "fineSize"),
    fineScale: gl.getUniformLocation(program, "fineScale"),
    fineOn: gl.getUniformLocation(program, "fineOn"),
    nearU: gl.getUniformLocation(program, "uNear"),
    subMss: gl.getUniformLocation(program, "subMss"),
    chopMss: gl.getUniformLocation(program, "chopMss"),
    fineMss: gl.getUniformLocation(program, "fineMss"),
    chopKept: gl.getUniformLocation(program, "chopKept"),
    fineKept: gl.getUniformLocation(program, "fineKept"),
    chopN: gl.getUniformLocation(program, "chopN"),
    fineN: gl.getUniformLocation(program, "fineN"),
    anisoMax: gl.getUniformLocation(program, "anisoMax"),
  }; }

  // Fine chop texture: re-uploaded each step, repeating, mipmapped so distant pixels
  // average the ripples instead of aliasing; anisotropic where available so ripples
  // stay sharp across the view at a glancing angle.
  // The finer patch has its own texture on unit 1, set up the same way and with the
  // same range (on Elfouhaily its slopes reach about 0.45 at 25 m/s).
  const CHOP_SCALE = 0.6;
  const FINE_SCALE = 0.6;
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic") || gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
  let anisoUsed = 1;
  function makePatchTexture(unit) {
    const tex = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + unit);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (aniso) {
      const most = gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1;
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, most));
      anisoUsed = Math.min(16, most);
    }
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([128, 128, 128, 128]));
    gl.generateMipmap(gl.TEXTURE_2D);
    return { tex, unit, version: -1, bytes: null, kept: new Float32Array([1, 1, 1, 1, 1, 1, 1, 1]), n: 1 };
  }
  // Share of a patch's slope variance each mip level keeps: the levels are built here the
  // way generateMipmap builds them (2x2 box averages of the level below), on the patch's
  // own slopes, so the shader knows how much slope a mip-averaged pixel no longer shows.
  function keptPerLevel(slopes, n, kept) {
    let level = Float64Array.from(slopes);
    let size = n;
    let base = 0;
    for (let L = 0; L < 8; L += 1) {
      let v = 0;
      for (let i = 0; i < level.length; i += 1) v += level[i] * level[i];
      v /= size * size;
      if (L === 0) base = v || 1;
      kept[L] = size >= 1 ? v / base : 0;
      if (size === 1) { for (let r = L + 1; r < 8; r += 1) kept[r] = 0; break; }
      const half = size >> 1;
      const next = new Float64Array(half * half * 4);
      for (let z = 0; z < half; z += 1) for (let x = 0; x < half; x += 1) for (let c = 0; c < 4; c += 1) {
        const a = ((2 * z) * size + 2 * x) * 4 + c;
        next[(z * half + x) * 4 + c] = 0.25 * (level[a] + level[a + 4] + level[a + size * 4] + level[a + size * 4 + 4]);
      }
      level = next;
      size = half;
    }
  }
  const chopTex = makePatchTexture(0);
  const fineTex = makePatchTexture(1);
  function uploadPatch(target, patch, range) {
    if (!patch || patch.version === target.version) return;
    const count = patch.n * patch.n * 4;
    if (!target.bytes || target.bytes.length !== count) target.bytes = new Uint8Array(count);
    const k = 127 / range;
    for (let i = 0; i < count; i += 1) {
      const v = Math.round(patch.slopes[i] * k) + 128;
      target.bytes[i] = v < 1 ? 1 : v > 255 ? 255 : v;
    }
    gl.activeTexture(gl.TEXTURE0 + target.unit);
    gl.bindTexture(gl.TEXTURE_2D, target.tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, patch.n, patch.n, 0, gl.RGBA, gl.UNSIGNED_BYTE, target.bytes);
    gl.generateMipmap(gl.TEXTURE_2D);
    target.version = patch.version;
    target.n = patch.n;
    keptPerLevel(patch.slopes, patch.n, target.kept);
  }

  const buffers = {
    xz: gl.createBuffer(),
    height: gl.createBuffer(),
    normal: gl.createBuffer(),
    shift: gl.createBuffer(),
    broken: gl.createBuffer(),
    lip: gl.createBuffer(),
    foam: gl.createBuffer(),
    flag: gl.createBuffer(),
    recent: gl.createBuffer(),
    fade: gl.createBuffer(),
    age: gl.createBuffer(),
    ahead: gl.createBuffer(),
    run: gl.createBuffer(),
    thin: gl.createBuffer(),
    index: gl.createBuffer(),
  };
  let indexCount = 0;
  let builtFor = 0;
  let builtSize = -1;
  // v30.6 foam lace texture (offline, tools/make_lace.py): grey until loaded, then mipmapped + aniso
  let laceT = null;
  function laceTex() {
    if (laceT) return laceT;
    laceT = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, laceT);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([28, 28, 128, 100]));
    const img = new Image();
    img.onload = () => {
      gl.activeTexture(gl.TEXTURE17); gl.bindTexture(gl.TEXTURE_2D, laceT);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.generateMipmap(gl.TEXTURE_2D);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
      const an = gl.getExtension("EXT_texture_filter_anisotropic");
      if (an) gl.texParameterf(gl.TEXTURE_2D, an.TEXTURE_MAX_ANISOTROPY_EXT, 8);
      gl.activeTexture(gl.TEXTURE0); window.__laceReady = true;
    };
    img.src = "assets/foam-lace.png?v=0.14.0";
    return laceT;
  }
  // Editing frame. 560 left the block small under the sky; 320 starts to clip a
  // handle. 460 keeps the fixed controls on screen at 1440 and 1024.
  // v33 real scale (#21 phase 1): camera.distance is METRES from the look target. The eye no
  // longer backs up with Size (v30.20's distance x size / 250 is gone), so a bigger Size is a
  // bigger box in the window and the boat, buoy, foam and lips keep their true size on screen.
  // A Size change keeps the metre distance, yaw, pitch and target (clamped into the new slice);
  // Fit (the HUD's Fit, __oceanViewCmd.fit()) frames the whole slice again.
  const OPEN_DIST = 460;
  const FIT_TALL = drawnDepth(40); // #47: the drawn height up to which Fit frames the top corners only (15.2 m)
  // #88 the default orbit pitch: low enough that the true horizon sits in the upper third of the frame (vertical
  // field 45 degrees: tan(0.15) / tan(22.5) puts it 32% down from the top), so a rising or setting sun is in view.
  // It was 0.5, which put the horizon above the frame. It is also the drag's lower limit (PITCH_MIN).
  const ORBIT_PITCH = 0.15;
  const camera = { yaw: 0.75, pitch: ORBIT_PITCH, distance: OPEN_DIST };
  // Zoom: a few metres from the target at every Size, out to 5.6 x Size (1400 m at 250 m, as
  // before), so the whole slice plus the left-hand controls always fit (5600 m at 1000 m).
  const CAM_MIN = 4, CAM_MAX_K = 1400 / 250;
  let viewSize = 250;
  const camMax = () => Math.max(1400, CAM_MAX_K * viewSize);
  const clampDist = (v) => Math.max(CAM_MIN, Math.min(camMax(), v));
  let lastCamDist = OPEN_DIST;
  // v30.22e: the curl size boost (curlx) follows the live camera distance, also when physics steps run without a draw (?nodraw=1)
  globalThis.__oceanCamDistFn = () => lastCamDist;
  // v29 review camera from the address (?camdist=, ?campitch=, ?camyaw=, ?camtarget=). camdist is metres
  // (the same number as before at 250 m).
  const camFixed = fftParams.has("camdist");
  const camTarget = (fftParams.get("camtarget") || "0,0,0").split(",").map(Number);
  const homeTarget = camTarget.slice();
  // Click-to-look eases the target over EASE_S; a pan or a new click replaces the ease.
  const EASE_S = 0.4;
  let camEase = null;
  const clampTarget = (t) => {
    const h = viewSize / 2;
    t[0] = Math.max(-h, Math.min(h, t[0]));
    t[2] = Math.max(-h, Math.min(h, t[2]));
    return t;
  };
  let sized = false;
  const sizeChanged = (size) => {
    viewSize = size || 250;
    // The first size is the page's own: an address camdist is taken as given.
    if (sized || !camFixed) camera.distance = clampDist(camera.distance);
    sized = true;
    if (camEase) clampTarget(camEase.to);
    clampTarget(camTarget);
  };
  const lookTo = (p, dur = EASE_S) => {
    boatCamOn(false);
    const to = clampTarget([p[0], p[1], p[2]]);
    camEase = { from: camTarget.slice(), to, t0: performance.now(), dur: Math.max(1e-3, dur) * 1000 };
    globalThis.__oceanLook = { to: to.slice(), at: performance.now() };
  };
  // #51 the mode glide: a camera change (the dock, the keys, the Camera row, Fit, Reset, Esc) eases the drawn world
  // eye, look-at point and up from the pose last drawn to the destination's LIVE pose (orbit or first person,
  // worked out every frame as usual) over GLIDE_S, then simply stops blending, so the hand-off has no pop. A press
  // mid-glide starts again from the pose on screen. A drag, the wheel or WASD drive the destination meanwhile.
  // Never on load (?cam=, the first frame has drawn nothing), never with prefers-reduced-motion.
  const GLIDE_S = 0.6;
  let glide = null, lastDrawn = null;
  const reducedMotion = () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  const glideStart = () => {
    if (!lastDrawn || topView || reducedMotion()) { glide = null; return; }
    glide = { eye: lastDrawn.eye.slice(), look: lastDrawn.look.slice(), up: lastDrawn.up.slice(), t0: performance.now(), dur: GLIDE_S * 1000, free: FP.mode === "free" };
  };
  const stepEase = (now) => {
    if (!camEase) return;
    const t = Math.min(1, (now - camEase.t0) / camEase.dur), e = 1 - (1 - t) * (1 - t) * (1 - t);
    for (let i = 0; i < 3; i++) camTarget[i] = camEase.from[i] + (camEase.to[i] - camEase.from[i]) * e;
    if (t >= 1) camEase = null;
  };
  // #11 boat camera (the Storm preset, ?cam=boat, __oceanViewCmd.boat()): the look target rides with the
  // boat (its heave eased over ~1.5 s) and the eye sits a few metres above the sea where it is (main.js
  // probes the drawn surface there, slot 12 of the boat's probe), so a 13 m sea never swallows it. The
  // orbit, zoom and pitch stay the user's; a pan, a click-to-look, Reset or Fit hands the camera back.
  // #57 the 35 m ship (masts ~29 m): farther back, the target ~9 m up the rig, the eye 3 m over the sea.
  const BOAT_CAM = BOAT_OLD ? { dist: 55, pitch: 0.06, clear: 2.5, lift: 1.4 } : { dist: 92, pitch: 0.06, clear: 3, lift: 9 + SHIP_RISE };
  let boatCam = null;
  const boatCamOn = (on, o = {}) => {
    if (!on) { if (boatCam) camTarget[1] = homeTarget[1]; boatCam = null; globalThis.__oceanBoatCam = null; globalThis.__oceanEyeXZ = null; return; }
    camEase = null;
    camera.distance = Number.isFinite(o.dist) ? o.dist : BOAT_CAM.dist;
    camera.pitch = Number.isFinite(o.pitch) ? o.pitch : BOAT_CAM.pitch;
    if (Number.isFinite(o.yaw)) camera.yaw = o.yaw;
    boatCam = { y: null, sea: null, t: 0 };
  };
  globalThis.__oceanViewCmd = {
    reset() { glideStart(); fpExit(false); boatCamOn(false); camera.yaw = 0.75; camera.pitch = ORBIT_PITCH; camera.distance = OPEN_DIST; camEase = null; for (let i = 0; i < 3; i++) camTarget[i] = homeTarget[i]; clampTarget(camTarget); },
    boat(on = true, o) { if (on) fpExit(false); boatCamOn(on, o); camModeEmit(); },
    // #21 (b): orbit | fit | boat | deck | chase | beach; returns the mode now in force
    mode(m) { return m === undefined ? camModeName() : camMode(m); },
    // #75 the free camera: free(true | false[, { eye, yaw, pitch, fov }]); fov() reads the field of view (degrees)
    free(on = true, pose) { return freeOn(!!on, pose); },
    get fov() { return (FP.mode === "free" ? FP.fov : fovyNow) * 180 / Math.PI; },
    get fp() { return FP.mode ? { mode: FP.mode, yaw: FP.yaw, pitch: FP.pitch, chase: FP.chase } : null; },
    look2(yaw, pitch) { if (Number.isFinite(yaw)) FP.yaw = yaw; if (Number.isFinite(pitch)) FP.pitch = pitch; },
    get boatOn() { return !!boatCam; },
    dist(v) { if (Number.isFinite(v)) camera.distance = clampDist(v); },
    look(x, y, z, dur) { lookTo([x, y || 0, z], dur); },
    // #53 photo mode's slow orbit: turn the orbit camera round its look-at point (radians)
    yaw(d) { if (Number.isFinite(d)) camera.yaw += d; },
    target: () => camTarget.slice(),
    fit() {
      glideStart(); fpExit(false); boatCamOn(false);
      // Fit centres the slice (target back to its home) and then zooms until the projected
      // footprint of the four top corners is 58% of the short viewport side.
      // #47: a slice drawn taller than the 40 m one (island off, FIT_TALL) also counts its four floor
      // corners, and the target drops by half the extra height, so the whole block, top to floor, is framed.
      camEase = null; for (let i = 0; i < 3; i++) camTarget[i] = homeTarget[i]; clampTarget(camTarget);
      const V0 = globalThis.__oceanView;
      const tallD = V0 && V0.drawnD > FIT_TALL + 1e-6 ? V0.drawnD : 0;
      if (tallD) camTarget[1] = homeTarget[1] - 0.5 * (tallD - FIT_TALL);
      const targetOf = () => {
        const V = globalThis.__oceanView;
        // #51: while the glide runs the drawn matrix is the blend; measure on the destination's own (vpDest).
        const vpm = V && V.vpDest;
        // #47: the tall slice projects with this frame's matrix (the HUD's proj is a frame behind, and the
        // eight-corner fit stepped on that stale span out to camMax).
        const P = tallD || vpm ? (V && ((x, y, z) => { const m = vpm || V.vp, cw = m[3] * x + m[7] * y + m[11] * z + m[15]; if (cw <= 1e-6) return null;
          return [((m[0] * x + m[4] * y + m[8] * z + m[12]) / cw * 0.5 + 0.5) * V.cw, (1 - ((m[1] * x + m[5] * y + m[9] * z + m[13]) / cw * 0.5 + 0.5)) * V.ch]; }))
          : globalThis.__oceanUI23 && globalThis.__oceanUI23.proj;
        if (!V || !P) return 0;
        const h = (V.size || 250) / 2;
        const corners = [[-h, 0, -h], [-h, 0, h], [h, 0, -h], [h, 0, h]];
        if (tallD) for (const c of corners.slice()) corners.push([c[0], -tallD, c[2]]);
        const pts = corners.map((p) => P(p[0], p[1], p[2])).filter(Boolean);
        if (pts.length < corners.length) return 0;
        const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
        return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
      };
      let guard = 0;
      const step = () => {
        const V = globalThis.__oceanView;
        if (!V || guard++ > 12) return;
        const span = targetOf();
        // A corner behind the eye (a close view) does not project: back out and measure again.
        if (!span) { camera.distance = clampDist(Math.max(camera.distance * 3, viewSize)); requestAnimationFrame(step); return; }
        const ratio = span / (Math.min(V.cw, V.ch) * 0.58);
        if (Math.abs(ratio - 1) < 0.05) return;
        camera.distance = clampDist(camera.distance * ratio);
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    },
  };
  if (camFixed) camera.distance = Number(fftParams.get("camdist"));
  if (fftParams.has("campitch")) camera.pitch = Number(fftParams.get("campitch"));
  if (fftParams.has("camyaw")) camera.yaw = Number(fftParams.get("camyaw"));
  if (fftParams.get("cam") === "boat") boatCamOn(true, { dist: camFixed ? camera.distance : undefined, pitch: fftParams.has("campitch") ? camera.pitch : undefined });
  globalThis.__oceanCamCtl = { camTarget, camera }; // v30.22c review shots (aim at a curl)
  // What the last frame drew, for picking a click: eye, camera basis, aspect, sea state.
  const lastPick = { eye: null, state: null };
  const PITCH_MIN = 0.15, PITCH_MAX = 1.2;
  // #21 (b) first-person cameras: boat deck, boat chase and a walk on the beach (?cam=deck|chase|beach, the
  // HUD's Camera row, __oceanViewCmd.mode()). Entering one keeps the orbit view (FP.saved); Orbit or Esc puts it
  // back. #81 (34.36): the boat cameras are fixed to the hull pose it is drawn with (boat.matrix(), the same
  // state.boat in the same frame, after boat.step), with no spring and no lag: the deck eye is DECK_EYE in the
  // body frame under the full yaw, pitch and roll, and the chase camera hangs off the hull origin on the hull's
  // heading (a level arm, so an 80 m boom does not swing with the roll). A drag looks round (FP.yaw,
  // FP.pitch; on deck in the hull's frame); the wheel sets the chase distance. The beach eye is 1.6 m over the island's ground (tide
  // included), walks on WASD or the arrows (1.4 m/s, Shift 4 m/s) and refuses a step into the water or off the slice.
  // #57 the ship: chase 80 m back on the same 15 degree rise, looking 11 m up the rig, so the 35 m hull
  // and its masts fit a 1280x800 frame; the deck eye on the main deck between the mizzen and the main
  // mast, 1.8 m over the planking (deck at file y 8.6), 2.4 m to starboard of the centreline.
  // #58 the hull rides SHIP_RISE higher (draft 2.3 m): the chase look-at rises with it.
  // #63 the Boat deck eye is a person at the helm: the quarterdeck under the wheel is 6.44 m over the keel
  // (measured down through the glb at x -10, z 0; the main deck is only 4.23 m over the keel, 1.93 m over the
  // water), the wheel's hub ~1 m over it at x -9.3, so the eye stands 0.8 m aft of the wheel, 1.68 m over the
  // planking (body frame: the still waterline at y 0). The sloop: the cockpit deck aft of the cabin is 0.63 m
  // (its SEC table), the eye 1.68 m over it, to starboard of the boom as before.
  const EYE_HUMAN = 1.68, HELM_DECK = SHIP_HELM[1], SLOOP_DECK = 0.63; // #118 the galleon's helm (v011: 6.44 - SHIP_DRAFT at x -10.1)
  const SHIP_CAM = { chase: 80, min: 20, max: 180, lookUp: 11 + SHIP_RISE, deck: [SHIP_HELM[0], HELM_DECK + EYE_HUMAN, 0.0] };
  let fovyNow = Math.PI / 4; const HUMAN_FOVY = 62 * Math.PI / 180;
  const FP = { mode: null, yaw: 0, pitch: 0, chase: BOAT_OLD ? Math.hypot(22, 6) : SHIP_CAM.chase, saved: null, s: null, walk: null, keys: new Set(), pending: null, t: 0, run: false, free: null, prev: null, fov: Math.PI / 4 };
  // #75 photo mode's free camera: WASD fly in the look frame, Q / E straight down / up, Shift slow, a drag aims
  // (full pitch, the right vector from the yaw alone so the zenith and the nadir have a defined up), the wheel
  // sets the field of view (R puts back the default), and no water floor: the eye may go under the sea. It
  // stops 0.3 m over the drawn seabed / island ground inside the slice.
  const FREE_EDGE_IN = 1, FREE_EDGE_SOFT = 6; // #79: the free camera's soft stop (m inside the edge, m to ease over)
  const FREE_SPEED = 5, FREE_SLOW = 0.8, FREE_FOV0 = Math.PI / 4, FREE_FOV_MIN = 20 * Math.PI / 180, FREE_FOV_MAX = 90 * Math.PI / 180;
  const DECK_EYE = BOAT_OLD ? [-2.6, SLOOP_DECK + EYE_HUMAN, 1.0] : SHIP_CAM.deck; // body frame (#63: was 2.6 on the sloop, 2 m over its deck)
  const CHASE_UP = Math.atan2(6, 22), EYE_H = 1.6, LAND_MIN = 0.15;
  const FP_PITCH = 1.2, CHASE_MIN = BOAT_OLD ? 8 : SHIP_CAM.min, CHASE_MAX = BOAT_OLD ? 80 : SHIP_CAM.max, CHASE_LOOK = BOAT_OLD ? 1.2 : SHIP_CAM.lookUp;
  const camModeUrl = fftParams.get("cam");
  // the boat's body frame (boat.js world()): roll about x, pitch about z, then yaw about y
  const bodyToWorld = (p, yaw, pitch, roll, o) => {
    const cp = Math.cos(pitch), sp2 = Math.sin(pitch), cr = Math.cos(roll), sr = Math.sin(roll), cy = Math.cos(yaw), sy = Math.sin(yaw);
    let x = p[0], y = p[1] * cr - p[2] * sr; const z = p[1] * sr + p[2] * cr;
    const x2 = x * cp - y * sp2; y = x * sp2 + y * cp; x = x2;
    return [o[0] + x * cy + z * sy, o[1] + y, o[2] - x * sy + z * cy];
  };
  const dirOf = (yaw, pitch) => [Math.cos(pitch) * Math.cos(yaw), Math.sin(pitch), -Math.cos(pitch) * Math.sin(yaw)];
  const islandOnNow = () => { const st = lastPick.state; return st ? !!(st.island && st.island.on) : fftParams.get("island") === "1"; };
  const camModeName = () => FP.mode || (boatCam ? "boat" : "orbit");
  const camModeEmit = () => {
    globalThis.__oceanCamMode = camModeName();
    if (typeof dispatchEvent === "function") dispatchEvent(new CustomEvent("oceancam", { detail: globalThis.__oceanCamMode }));
  };
  const fovEmit = () => { if (typeof dispatchEvent === "function") dispatchEvent(new CustomEvent("oceanfov", { detail: FP.fov * 180 / Math.PI })); };
  function fpExit(restore) {
    if (!FP.mode) return;
    const s = FP.saved; FP.mode = null; FP.s = null; FP.walk = null; FP.keys.clear(); FP.saved = null; FP.free = null; FP.prev = null;
    globalThis.__oceanEyeXZ = null; globalThis.__oceanFp = null;
    if (restore && s) {
      camera.yaw = s.yaw; camera.pitch = s.pitch; camera.distance = s.distance;
      for (let i = 0; i < 3; i++) camTarget[i] = s.target[i];
      if (s.boat) boatCamOn(true, { dist: s.distance, pitch: s.pitch, yaw: s.yaw });
    } else for (let i = 0; i < 3; i++) camTarget[i] = s ? s.target[i] : camTarget[i];
    camModeEmit();
  }
  const ensureBoat = () => {
    const inp = typeof document !== "undefined" && document.getElementById("boat");
    if (inp && !inp.checked) { inp.checked = true; inp.dispatchEvent(new Event("change", { bubbles: true })); }
  };
  function camMode(m, instant = false) {
    const go = () => { if (instant) glide = null; else glideStart(); };
    if (m === "orbit") { go(); fpExit(true); camModeEmit(); return "orbit"; }
    if (m === "fit") { go(); fpExit(true); globalThis.__oceanViewCmd.fit(); camModeEmit(); return "orbit"; }
    if (m === "boat") { go(); fpExit(false); boatCamOn(true); camModeEmit(); return "boat"; }
    if (m === "free") return freeOn(true);
    if (m !== "deck" && m !== "chase" && m !== "beach") return camModeName();
    if (m === "beach" && !islandOnNow()) return camModeName();
    go();
    if (m !== "beach") ensureBoat();
    if (!FP.mode) FP.saved = { yaw: camera.yaw, pitch: camera.pitch, distance: camera.distance, target: camTarget.slice(), boat: !!boatCam };
    if (boatCam) { boatCam = null; globalThis.__oceanBoatCam = null; }
    camEase = null;
    FP.mode = m; FP.yaw = 0; FP.pitch = m === "chase" ? 0 : m === "beach" ? -0.14 : -0.05; FP.s = null; FP.walk = null; FP.keys.clear(); FP.t = 0; FP.free = null; FP.prev = null;
    camModeEmit();
    return m;
  }
  // #75 into the free camera from the pose on screen (eye, look and field of view), or out of it to the camera it
  // was entered from (Orbit, the boat orbit, Boat deck, Boat chase or Shore; the orbit pose as it was left).
  // pose (optional): { eye: [x, y, z], yaw, pitch, fov (radians) }.
  function freeOn(on, pose) {
    if (!on) {
      if (FP.mode !== "free") return camModeName();
      const p = FP.prev;
      if (/^(deck|chase|beach)$/.test(p || "") && !(p === "beach" && !islandOnNow())) return camMode(p);
      glideStart(); fpExit(true); camModeEmit(); return camModeName();
    }
    if (FP.mode !== "free") {
      const prev = camModeName(), ld = lastDrawn;
      const e = ld ? ld.eye.slice() : [camTarget[0], camTarget[1] + 10, camTarget[2] + 10], lk = ld ? ld.look : camTarget;
      let d = [lk[0] - e[0], lk[1] - e[1], lk[2] - e[2]]; const dl = Math.hypot(d[0], d[1], d[2]) || 1; d = d.map((v) => v / dl);
      if (!FP.mode) FP.saved = { yaw: camera.yaw, pitch: camera.pitch, distance: camera.distance, target: camTarget.slice(), boat: !!boatCam };
      if (boatCam) { boatCam = null; globalThis.__oceanBoatCam = null; }
      camEase = null; glide = null;
      FP.mode = "free"; FP.prev = prev; FP.s = null; FP.walk = null; FP.keys.clear(); FP.t = 0;
      FP.yaw = Math.atan2(-d[2], d[0]); FP.pitch = Math.asin(Math.max(-1, Math.min(1, d[1])));
      FP.fov = fovyNow; FP.free = { pos: e, sea: null };
    }
    if (pose) {
      if (Array.isArray(pose.eye) && pose.eye.length === 3 && pose.eye.every(Number.isFinite)) FP.free.pos = pose.eye.slice();
      if (Number.isFinite(pose.yaw)) FP.yaw = pose.yaw;
      if (Number.isFinite(pose.pitch)) FP.pitch = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, pose.pitch));
      if (Number.isFinite(pose.fov)) FP.fov = Math.max(FREE_FOV_MIN, Math.min(FREE_FOV_MAX, pose.fov));
    }
    camModeEmit(); fovEmit();
    return "free";
  }
  // The drawn floor under (x, z): the open bed at its drawn share of the column, the island's drawn bank.
  function drawnFloorY(x, z, st) {
    const S = st.size || viewSize, D = st.depth;
    if (st.island && st.island.on) return islandFloorVisual(x, z, D, currentIsland(), visualBedY(x, z, S, D));
    return openBedY(x, z, S, D);
  }
  // The beach spawn: along the bearing of the boat's mooring, 10 m inland of the waterline (bed 0.15 m over
  // the still water), on ground at least 0.3 m up, facing out to sea.
  function beachSpawn(st) {
    const I = currentIsland(), h = (st.size || viewSize) / 2 - 2;
    const bed = (x, z) => sandbarBed(x, z, st.depth, I);
    for (const th0 of [Math.atan2(12, 76), 0.8, -0.8, 1.6, -1.6, 2.4, -2.4, Math.PI]) {
      const ux = Math.cos(th0), uz = Math.sin(th0);
      if (bed(I.cx, I.cz) <= 0.6) continue;
      let lo = 0, hi = h;
      if (bed(I.cx + ux * hi, I.cz + uz * hi) > LAND_MIN) continue;
      for (let i = 0; i < 30; i++) { const mid = (lo + hi) / 2; if (bed(I.cx + ux * mid, I.cz + uz * mid) > LAND_MIN) lo = mid; else hi = mid; }
      let r = Math.max(0, lo - 10);
      while (r > 0 && bed(I.cx + ux * r, I.cz + uz * r) < 0.3) r -= 1;
      const x = I.cx + ux * r, z = I.cz + uz * r;
      if (Math.abs(x) <= h && Math.abs(z) <= h) return { x, z, yaw: -th0 };
    }
    return null;
  }
  // One frame of a first-person camera: { eye, look, up } or null (and back to orbit) when it cannot run.
  function fpStep(state) {
    const now = performance.now() / 1000, dt = FP.t ? Math.min(0.1, Math.max(0, now - FP.t)) : 0;
    FP.t = now;
    if (FP.mode === "free") {
      const F = FP.free, k = FP.keys, P = F.pos;
      const d = dirOf(FP.yaw, FP.pitch), sy = Math.sin(FP.yaw), cy = Math.cos(FP.yaw), rt = [sy, 0, cy];
      const f = (k.has("f") ? 1 : 0) - (k.has("b") ? 1 : 0), r = (k.has("r") ? 1 : 0) - (k.has("l") ? 1 : 0), u = (k.has("u") ? 1 : 0) - (k.has("d") ? 1 : 0);
      const h = (state.size || viewSize) / 2;
      if ((f || r || u) && dt > 0) {
        const v = (FP.run ? FREE_SLOW : FREE_SPEED) * dt / Math.hypot(f, r, u);
        const dv = [0, 1, 2].map((i) => (d[i] * f + rt[i] * r + (i === 1 ? u : 0)) * v);
        // #79: a soft stop at the sea's edge (the live tile / block, state.size: 250 m, 1000 m for the storm, the island's
        // own). Moving outward, x and z slow to nothing over the last FREE_EDGE_SOFT metres before FREE_EDGE_IN inside the
        // edge; inward and along the edge stay free. An eye that starts outside (a pose from orbit far out, a URL) is not
        // moved, it just cannot go further out.
        for (const i of [0, 2]) if (dv[i] * P[i] > 0) dv[i] *= Math.min(1, Math.max(0, (h - FREE_EDGE_IN - Math.abs(P[i])) / FREE_EDGE_SOFT));
        for (let i = 0; i < 3; i++) P[i] += dv[i];
      }
      // #78 addendum: under the water the island-off slice is drawn at its true depth, so the eye stops on the true floor
      // (the drawn cut floor stopped it at 67 m over an 80 m bed, 15 m over 40 m).
      if (Math.abs(P[0]) <= h && Math.abs(P[2]) <= h) { const g = drawnFloorY(P[0], P[2], state) / (state.island && state.island.on ? 1 : cutOf(state.depth)) + 0.3; if (P[1] < g) P[1] = g; }
      P[1] = Math.min(P[1], 3000);
      // the drawn sea under the eye (probe slot 12, main.js), a frame or two old
      const pd = state.probe && state.probe.data, hs = pd && pd.length > 48 ? pd[48] : NaN;
      F.sea = Number.isFinite(hs) && Math.abs(hs) < 60 ? hs : F.sea;
      const eye = P.slice();
      const up = [rt[1] * d[2] - rt[2] * d[1], rt[2] * d[0] - rt[0] * d[2], rt[0] * d[1] - rt[1] * d[0]];
      globalThis.__oceanEyeXZ = [eye[0], eye[2]];
      globalThis.__oceanFp = { mode: "free", eye: eye.slice(), yaw: FP.yaw, pitch: FP.pitch, fov: FP.fov * 180 / Math.PI, seaAtEye: F.sea, slow: !!FP.run };
      return { eye, look: [eye[0] + d[0] * 10, eye[1] + d[1] * 10, eye[2] + d[2] * 10], up, free: true };
    }
    if (FP.mode === "beach") {
      if (!(state.island && state.island.on)) { fpExit(true); return null; }
      const I = currentIsland(), h = (state.size || viewSize) / 2 - 1.5;
      const ground = (x, z) => sandbarBed(x, z, state.depth, I);
      const land = (x, z) => Math.abs(x) <= h && Math.abs(z) <= h && ground(x, z) > LAND_MIN;
      if (!FP.walk) {
        const s = beachSpawn(state);
        if (!s) { fpExit(true); return null; }
        FP.walk = { x: s.x, z: s.z, gy: ground(s.x, s.z), refused: 0 }; FP.yaw = s.yaw;
      }
      const W = FP.walk, k = FP.keys;
      const f = (k.has("f") ? 1 : 0) - (k.has("b") ? 1 : 0), r = (k.has("r") ? 1 : 0) - (k.has("l") ? 1 : 0);
      if ((f || r) && dt > 0) {
        const v = (FP.run ? 4 : 1.4) * dt / Math.hypot(f, r), cy = Math.cos(FP.yaw), sy = Math.sin(FP.yaw);
        const mx = (cy * f + sy * r) * v, mz = (-sy * f + cy * r) * v;
        if (land(W.x + mx, W.z + mz)) { W.x += mx; W.z += mz; }
        else if (land(W.x + mx, W.z)) { W.x += mx; W.refused += 1; }
        else if (land(W.x, W.z + mz)) { W.z += mz; W.refused += 1; }
        else W.refused += 1;
      }
      // #63 the drawn sand on the bank sits 8 cm under the analytic bed (island.js islandFloorSink): stand on that
      const g = Math.max(0, ground(W.x, W.z) - 0.08);
      W.gy = dt > 0 ? W.gy + (g - W.gy) * (1 - Math.exp(-dt / 0.08)) : g;
      const eye = [W.x, W.gy + EYE_H, W.z], d = dirOf(FP.yaw, FP.pitch);
      globalThis.__oceanFp = { mode: "beach", eye: eye.slice(), ground: g, refused: W.refused, yaw: FP.yaw, pitch: FP.pitch };
      return { eye, look: [eye[0] + d[0] * 10, eye[1] + d[1] * 10, eye[2] + d[2] * 10], up: [0, 1, 0], human: true };
    }
    const b = state.boat;
    if (!b) { fpExit(true); return null; }
    if (!FP.s) FP.s = { sea: null };
    const S = FP.s;
    // the drawn sea under the eye (probe slot 12, main.js), up fast and down slowly
    const pd = state.probe && state.probe.data, hs = pd && pd.length > 48 ? pd[48] : NaN;
    if (Number.isFinite(hs) && Math.abs(hs) < 60) S.sea = S.sea === null ? hs : S.sea + (hs - S.sea) * (1 - Math.exp(-dt / (hs > S.sea ? 0.12 : 0.9)));
    let eye, look, up = [0, 1, 0];
    if (FP.mode === "deck") {
      // #81 rigid: the eye, the look and the up all go through the hull's own pose (boat.js world()), so the
      // person at the helm stays on the planking; the drag's look round (FP.yaw, FP.pitch) is in the hull frame.
      const o = [b.x, b.y, b.z], z0 = [0, 0, 0];
      eye = bodyToWorld(DECK_EYE, b.yaw, b.pitch, b.roll, o);
      const d = bodyToWorld(dirOf(FP.yaw, Math.max(-FP_PITCH, Math.min(FP_PITCH, FP.pitch))), b.yaw, b.pitch, b.roll, z0);
      look = [eye[0] + d[0] * 10, eye[1] + d[1] * 10, eye[2] + d[2] * 10];
      up = bodyToWorld([0, 1, 0], b.yaw, b.pitch, b.roll, z0);
    } else {
      // #81 rigid: the look-at is the hull origin CHASE_LOOK up, on the hull's heading, this frame
      const a = Math.max(0.02, Math.min(FP_PITCH, CHASE_UP + FP.pitch)), yaw = b.yaw + FP.yaw;
      look = [b.x, b.y + CHASE_LOOK, b.z];
      eye = [look[0] - Math.cos(a) * Math.cos(yaw) * FP.chase, look[1] + Math.sin(a) * FP.chase, look[2] + Math.cos(a) * Math.sin(yaw) * FP.chase];
      if (S.sea !== null && eye[1] < S.sea + 2) eye[1] = S.sea + 2;
    }
    globalThis.__oceanEyeXZ = [eye[0], eye[2]];
    globalThis.__oceanFp = { mode: FP.mode, eye: eye.slice(), boatY: b.y, seaAtEye: S.sea, yaw: FP.yaw, pitch: FP.pitch, chase: FP.chase };
    return { eye, look, up, human: FP.mode === "deck" };
  }
  const WALK = { KeyW: "f", ArrowUp: "f", KeyS: "b", ArrowDown: "b", KeyA: "l", ArrowLeft: "l", KeyD: "r", ArrowRight: "r" };
  const FLY = { ...WALK, KeyE: "u", KeyQ: "d" }; // #75 the free camera's keys
  if (typeof addEventListener === "function") {
    // Capture, ahead of the page's own keys (S is the stats line): only while the beach camera runs and
    // nothing has the focus (a focused HUD control keeps its own arrows), and never with a modifier.
    const free = (t) => !t || t === document.body || t === document.documentElement || t === canvas;
    addEventListener("keydown", (e) => {
      if (!FP.mode) return;
      FP.run = e.shiftKey;
      if (e.key === "Escape" && free(e.target)) { if (!(globalThis.__oceanHudBusy && globalThis.__oceanHudBusy())) camMode("orbit"); return; } // #52 an open HUD level takes Esc first
      // #75 the free camera owns W A S D, Q, E, the arrows and R (field of view back to 45 degrees) while it flies,
      // also with the photo chrome focused (its rows take Enter and Space only); S is then not the stats line.
      if (FP.mode === "free") {
        const t = e.target, chrome = t && t.closest && t.closest("#photo-chrome");
        if (!(free(t) || chrome) || e.ctrlKey || e.metaKey || e.altKey) return;
        if (e.code === "KeyR") { if (!e.repeat) FP.fov = FREE_FOV0; e.preventDefault(); e.stopImmediatePropagation(); fovEmit(); return; }
        const k = FLY[e.code]; if (!k) return;
        FP.keys.add(k); e.preventDefault(); e.stopImmediatePropagation(); return;
      }
      if (FP.mode !== "beach" || !free(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      const k = WALK[e.code]; if (!k) return;
      FP.keys.add(k); e.preventDefault(); e.stopImmediatePropagation();
    }, true);
    addEventListener("keyup", (e) => { FP.run = e.shiftKey; const k = FLY[e.code]; if (k) FP.keys.delete(k); }, true);
    addEventListener("blur", () => FP.keys.clear());
  }
  let drag = null;
  // #88 sky follow: while the solar dial is being scrubbed (drag, wheel, keys, its coast, or __setTod: solar.js
  // stamps __oceanTodScrubAt), the default orbit turns softly toward the sun (the moon by night) so the body stays in
  // frame. Only the orbit camera, never while the camera itself is dragged. ?skyfollow=0 turns it off.
  // #88 (0.9.2) it also lifts the view: at pitch 0.15 the sun was in frame only below ~14 degrees. The follow tilts
  // the view up (skyTilt: the look direction turns up about the eye, so the eye stays where the orbit puts it) just
  // enough to hold the body 40% of the half-frame below the top edge (about 14 degrees above the centre); higher, it
  // keeps the horizon near the bottom edge while the body fits (up to ~38 degrees); above that the body wins. Meanwhile the orbit pitch eases to
  // ORBIT_PITCH. When the scrub stops, the tilt (and any pitch left) ease back over SKY_BACK_MS (in-out cubic) to the
  // plain pitch-0.15 orbit, keeping the new yaw.
  // __oceanSkyFollow reports it (on, active, yaw, want, tilt, pitch, viewPitch) for the capture scripts.
  // #102 (0.11) Automatic: off by default. ?skyfollow=0/1 wins over the stored choice (localStorage os.skyFollow,
  // set by the View panel's Automatic row, which writes globalThis.__oceanSkyAuto; read live every frame).
  // ?skyfollow=old is the 0.10 follow: on, with its framing (tilt about a low eye, the sky only near noon) and lag.
  const SKY_Q = new URLSearchParams(location.search).get("skyfollow"), SKY_OLD = SKY_Q === "old";
  {
    let stored = null; try { stored = localStorage.getItem("os.skyFollow"); } catch { /* private mode */ }
    const v = SKY_OLD ? "1" : SKY_Q === "0" || SKY_Q === "1" ? SKY_Q : stored === "0" || stored === "1" ? stored : "0";
    globalThis.__oceanSkyAuto = v === "1";
  }
  const FOLLOW_TAU = SKY_OLD ? 0.45 : 0.25, FOLLOW_HOLD_MS = SKY_OLD ? 220 : 400, SKY_BACK_MS = 1500;
  // #102 high sun: a body above ~38 degrees cannot share the 45 degree frame with the horizon. From SKY_HI0 to SKY_HI1
  // elevation the framing turns from the body in the sky (horizon low in the frame) to facing it over the sea: the eye
  // a little higher (SKY_HI_PITCH, looking that much down), the horizon about a quarter down from the top, the bright
  // sky toward the body above it.
  const SKY_HI0 = 0.55, SKY_HI1 = 0.85, SKY_HI_PITCH = 0.2;
  let prevWant = null;
  const T8 = Math.tan(Math.PI / 8); // the half-frame of the 45 degree field
  const SKY_TOP = Math.atan(0.6 * T8), SKY_TOP_MAX = Math.atan(0.8 * T8), SKY_HZ = Math.atan(0.85 * T8);
  const SKY_EL_MAX = 1.3; // a body higher than ~75 degrees is framed as if it were at 75 (no tilt toward the zenith)
  let followT = 0, skyTilt = 0, skyBack = null, followed = false;
  const skyFollow = (allowed, orbit) => {
    const now = performance.now(), dt = followT ? Math.min(0.1, Math.max(0, (now - followT) / 1000)) : 0;
    followT = now;
    const at = globalThis.__oceanTodScrubAt, sk = globalThis.__oceanSky, dirs = sk && sk.dirs;
    const active = globalThis.__oceanSkyAuto === true && allowed && !(sk && (+sk.storm || 0) >= 0.6) && Number.isFinite(at) && now - at < FOLLOW_HOLD_MS && !!dirs && dirs.distant !== false; // not ?sunarc=screen (its disc rides the camera)
    let want = null;
    if (!orbit) { skyTilt = 0; skyBack = null; followed = false; } // boat, deck, chase, beach, free and top views: never tilted
    else if (active) {
      skyBack = null; followed = true;
      // the sun through twilight (its glow is on that side until it is 6 degrees down), else the moon opposite it
      const b = dirs.sun[1] > -0.1 ? dirs.sun : dirs.moon;
      const el = Math.asin(Math.max(-1, Math.min(1, b[1] / (Math.hypot(b[0], b[1], b[2]) || 1))));
      // the orbit eye is target + d (cos p sin yaw, sin p, cos p cos yaw): it looks along -(sin yaw, cos yaw)
      want = Math.atan2(-b[0], -b[2]);
      const k = 1 - Math.exp(-dt / FOLLOW_TAU);
      const gain = 1 - Math.min(1, Math.max(0, (el - 1.35) / 0.15)); // full to ~77 degrees, none near the zenith
      if (!SKY_OLD && prevWant !== null) { // #102 feed forward the body's own swing (2.9x the hour rate at noon): no trailing
        const dw = Math.atan2(Math.sin(want - prevWant), Math.cos(want - prevWant));
        if (Math.abs(dw) < 0.3) camera.yaw += dw * gain;
      }
      prevWant = want;
      const dy = Math.atan2(Math.sin(want - camera.yaw), Math.cos(want - camera.yaw));
      camera.yaw += dy * k * gain;
      const e = Math.min(el, SKY_EL_MAX);
      if (SKY_OLD) {
        camera.pitch += (ORBIT_PITCH - camera.pitch) * k;
        // the view pitch (down from level): the body SKY_TOP above the centre; when that would drop the horizon below
        // 85% of the lower half-frame, hold the horizon there while the body still fits under SKY_TOP_MAX; above that
        // the body at SKY_TOP_MAX. Never steeper than the orbit.
        const viewWant = Math.min(camera.pitch, Math.max(SKY_TOP - e, Math.min(-SKY_HZ, SKY_TOP_MAX - e)));
        skyTilt += (Math.max(0, camera.pitch - viewWant) - skyTilt) * k;
      } else {
        // #102 low body: as 0.10 but the horizon never leaves the bottom 15% of the frame (the body fits to ~38 deg).
        // High body: look SKY_HZ down at its glitter from a lifted eye, the horizon in the top 15%.
        const lo = Math.max(-SKY_HZ, Math.max(SKY_TOP - e, Math.min(-SKY_HZ, SKY_TOP_MAX - e)));
        const t = Math.min(1, Math.max(0, (e - SKY_HI0) / (SKY_HI1 - SKY_HI0))), s = t * t * (3 - 2 * t);
        const viewWant = lo + (SKY_HI_PITCH - lo) * s;
        const pitchWant = Math.max(ORBIT_PITCH, Math.min(PITCH_MAX, ORBIT_PITCH + (SKY_HI_PITCH - ORBIT_PITCH) * s));
        camera.pitch += (pitchWant - camera.pitch) * k;
        skyTilt += (Math.max(0, camera.pitch - Math.min(camera.pitch, viewWant)) - skyTilt) * k;
      }
    } else if (skyBack || followed) {
      // the scrub has stopped: ease the tilt out and the pitch to ORBIT_PITCH (a camera drag meanwhile keeps its pitch)
      if (!skyBack) { skyBack = { t0: now, tilt: skyTilt, pitch: camera.pitch, free: false }; followed = false; prevWant = null; }
      const t = Math.min(1, (now - skyBack.t0) / SKY_BACK_MS), e = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
      if (drag) skyBack.free = true;
      skyTilt = skyBack.tilt * (1 - e);
      if (!skyBack.free) camera.pitch = skyBack.pitch + (ORBIT_PITCH - skyBack.pitch) * e;
      if (t >= 1) { skyTilt = 0; skyBack = null; }
    }
    globalThis.__oceanSkyFollow = { on: globalThis.__oceanSkyAuto === true, old: SKY_OLD, active, yaw: camera.yaw, want, tilt: skyTilt, pitch: camera.pitch, viewPitch: camera.pitch - skyTilt, back: !!skyBack };
  };
  // turn the look point up by skyTilt about the eye (same bearing, same distance)
  const skyLift = (eye, look) => {
    if (!(skyTilt > 1e-5)) return look;
    const dx = look[0] - eye[0], dy = look[1] - eye[1], dz = look[2] - eye[2], h = Math.hypot(dx, dz), d = Math.hypot(h, dy);
    if (h < 1e-6) return look;
    const e = Math.min(1.45, Math.atan2(dy, h) + skyTilt), c = Math.cos(e) * d / h;
    return [eye[0] + dx * c, eye[1] + Math.sin(e) * d, eye[2] + dz * c];
  };
  // #82 drag direction. Inverted (the default): the camera turns with the pointer. Normal: the scene follows the
  // pointer (#80, 34.36-34.37). ?invert=0 / ?invert=1 wins over the stored choice (localStorage os.invertDrag, set
  // by the View panel's Invert drag row, which writes globalThis.__oceanInvertDrag). +1 grabs the scene, -1 turns.
  {
    const q = new URLSearchParams(location.search).get("invert");
    let stored = null; try { stored = localStorage.getItem("os.invertDrag"); } catch { /* private mode */ }
    const v = q === "0" || q === "1" ? q : stored === "0" || stored === "1" ? stored : "1";
    globalThis.__oceanInvertDrag = v === "1";
  }
  const dragGrab = () => (globalThis.__oceanInvertDrag === false ? 1 : -1);
  // #103 (0.11) the boat cameras (Boat deck, Boat chase) drag the other way on both axes from orbit, free and shore,
  // under either Invert drag choice. ?boatdrag=old: as 0.10 (the same sign as every other camera).
  const BOAT_DRAG_OLD = new URLSearchParams(location.search).get("boatdrag") === "old";
  canvas.addEventListener("contextmenu", (event) => event.preventDefault());
  canvas.addEventListener("pointerdown", (event) => {
    // Left drag orbits (as before). Right drag, middle drag or Shift + left drag pans the target.
    // The on-sea UI (core.js) has already taken any press on a handle, the buoy or a slider.
    const pan = !FP.mode && (event.button === 1 || event.button === 2 || (event.button === 0 && event.shiftKey));
    if (event.button === 1) event.preventDefault();
    drag = { pan, x0: event.clientX, y0: event.clientY, lastX: event.clientX, lastY: event.clientY, moved: false, button: event.button };
    canvas.setPointerCapture(event.pointerId);
  });
  canvas.addEventListener("pointerup", (event) => {
    const d = drag; drag = null;
    if (!d || d.moved || d.pan || d.button !== 0 || event.__oceanUsed || topView || FP.mode) return;
    const p = pickAt(event.offsetX, event.offsetY);
    if (p) lookTo(p.p);
    globalThis.__oceanPick = p ? { kind: p.kind, p: p.p.map((v) => Math.round(v * 100) / 100), x: event.offsetX, y: event.offsetY } : { kind: "miss", x: event.offsetX, y: event.offsetY };
  });
  canvas.addEventListener("pointercancel", () => { drag = null; });
  canvas.addEventListener("pointermove", (event) => {
    if (!drag) return;
    const dx = event.clientX - drag.lastX, dy = event.clientY - drag.lastY;
    if (Math.hypot(event.clientX - drag.x0, event.clientY - drag.y0) >= 4) drag.moved = true;
    drag.lastX = event.clientX; drag.lastY = event.clientY;
    if (drag.pan) { if (drag.moved && !topView) panBy(dx, dy); return; }
    if (FP.mode) { // #21 (b) look round: grab the view
      // #75 the free camera: all the way up and down, slower at a narrow field of view
      const fk = FP.mode === "free" ? FP.fov / FREE_FOV0 : 1, lim = FP.mode === "free" ? Math.PI / 2 : FP_PITCH;
      const g = dragGrab() * (!BOAT_DRAG_OLD && (FP.mode === "deck" || FP.mode === "chase") ? -1 : 1);
      FP.yaw += g * dx * 0.004 * fk;
      FP.pitch = Math.max(-lim, Math.min(lim, FP.pitch + g * dy * 0.004 * fk));
      return;
    }
    // #80 (34.36) grab the world: the scene follows the pointer (drag left, the sea and the horizon go left; drag
    // down, they come down), as the first-person look round above already did. #82: that is now "Normal"; the
    // default "Inverted" turns the camera with the pointer instead (the 34.35 orbit drag), in every camera.
    const g = dragGrab();
    camera.yaw += g * dx * 0.005;
    camera.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, camera.pitch - g * dy * 0.004));
  });
  // #21 wheel: a plain mouse wheel zooms (as before); a pinch (ctrlKey, as browsers send it) zooms by its
  // own amount; a two-finger trackpad scroll pans like a drag. A trackpad is told by a sideways delta or a
  // small pixel delta (a mouse notch is 50+ px, or lines/pages), and a gesture stays a pan for 150 ms after.
  let padT = -1e9;
  canvas.addEventListener("wheel", (event) => {
    event.preventDefault();
    const dx = event.deltaX, dy = event.deltaY, now = performance.now();
    if (FP.mode) { // #21 (b): the wheel sets the chase distance; the deck and the beach eye stay put
      // #75 the free camera: the wheel (or a pinch) sets the field of view, 20-90 degrees
      if (FP.mode === "free" && dy) { FP.fov = Math.max(FREE_FOV_MIN, Math.min(FREE_FOV_MAX, FP.fov * Math.exp(Math.max(-0.2, Math.min(0.2, dy * (event.deltaMode ? 0.04 : 0.0015)))))); fovEmit(); return; }
      if (FP.mode === "chase" && dy) FP.chase = Math.max(CHASE_MIN, Math.min(CHASE_MAX, FP.chase * Math.exp(Math.max(-0.3, Math.min(0.3, dy * (event.deltaMode ? 0.05 : 0.002))))));
      return;
    }
    if (event.ctrlKey) {
      camera.distance = clampDist(camera.distance * Math.exp(Math.max(-0.5, Math.min(0.5, dy * 0.01))));
      return;
    }
    const pad = event.deltaMode === 0 && (Math.abs(dx) >= 0.5 || (dy !== 0 && Math.abs(dy) < 50) || now - padT < 150);
    if (pad) {
      padT = now;
      if (!topView) panBy(-dx, -dy);
      return;
    }
    camera.distance = clampDist(camera.distance * (dy > 0 ? 1.08 : 0.92));
  }, { passive: false });
  // Grab-the-sea pan: the point under the cursor follows it across the sea plane (camera right,
  // and camera forward foreshortened by the pitch), at the target's metres per pixel.
  function panBy(dx, dy) {
    boatCamOn(false);
    camEase = null;
    const ch = canvas.clientHeight || 800;
    const mpp = lastCamDist * 2 * Math.tan(Math.PI / 8) / ch;
    const sy = Math.sin(camera.yaw), cy = Math.cos(camera.yaw);
    const fore = 1 / Math.max(0.25, Math.sin(camera.pitch));
    camTarget[0] += (-cy * dx - sy * dy * fore) * mpp;
    camTarget[2] += (sy * dx - cy * dy * fore) * mpp;
    clampTarget(camTarget);
  }
  // Screen pixel -> what the eye sees there: the boat (a 5 m sphere round the hull, or 14 px
  // round its centre on screen), else the island's land or the sea surface (y = 0), inside the
  // slice. Null for the sky or beyond the walls.
  function pickAt(sx, sy) {
    const V = globalThis.__oceanView, eye = lastPick.eye;
    if (!V || !eye || !V.vp) return null;
    const cw = V.cw || 1, ch = V.ch || 1;
    const nx = (sx / cw) * 2 - 1, ny = 1 - (sy / ch) * 2;
    const f = [camTarget[0] - eye[0], camTarget[1] - eye[1], camTarget[2] - eye[2]];
    const fl = Math.hypot(f[0], f[1], f[2]) || 1; f[0] /= fl; f[1] /= fl; f[2] /= fl;
    const r = [-f[2], 0, f[0]]; const rl = Math.hypot(r[0], r[2]) || 1; r[0] /= rl; r[2] /= rl;
    const u = [r[1] * f[2] - r[2] * f[1], r[2] * f[0] - r[0] * f[2], r[0] * f[1] - r[1] * f[0]];
    const ty = Math.tan(Math.PI / 8), tx = ty * (cw / ch);
    const d = [f[0] + r[0] * nx * tx + u[0] * ny * ty, f[1] + r[1] * nx * tx + u[1] * ny * ty, f[2] + r[2] * nx * tx + u[2] * ny * ty];
    const dl = Math.hypot(d[0], d[1], d[2]); d[0] /= dl; d[1] /= dl; d[2] /= dl;
    const st = lastPick.state, b = st && st.boat;
    if (b && Number.isFinite(b.x)) {
      const c = [b.x, (b.y || 0) + 0.4, b.z];
      const oc = [c[0] - eye[0], c[1] - eye[1], c[2] - eye[2]], tc = oc[0] * d[0] + oc[1] * d[1] + oc[2] * d[2];
      const miss = Math.hypot(oc[0] - d[0] * tc, oc[1] - d[1] * tc, oc[2] - d[2] * tc);
      const sp = V.vp, cwc = sp[3] * c[0] + sp[7] * c[1] + sp[11] * c[2] + sp[15];
      let px = Infinity;
      if (cwc > 1e-6) {
        const bx = ((sp[0] * c[0] + sp[4] * c[1] + sp[8] * c[2] + sp[12]) / cwc * 0.5 + 0.5) * cw;
        const by = (1 - ((sp[1] * c[0] + sp[5] * c[1] + sp[9] * c[2] + sp[13]) / cwc * 0.5 + 0.5)) * ch;
        px = Math.hypot(bx - sx, by - sy);
      }
      if (tc > 0 && (miss < 5 || px < 14)) return { kind: "boat", p: c };
    }
    const h = (st && st.size ? st.size : viewSize) / 2;
    const island = !!(st && st.island && st.island.on);
    const ground = (x, z) => island ? Math.max(0, sandbarBed(x, z, st.depth, currentIsland())) : 0;
    // March to the first point under the ground (sea or land), then bisect.
    const tMax = Math.min(6 * h + 2 * lastCamDist + 200, 12000);
    let t0 = 0, t = 0;
    const step = Math.max(0.25, lastCamDist / 200);
    for (let i = 0; i < 4000 && t < tMax; i++) {
      const tn = t + step * (1 + t / Math.max(lastCamDist, 1));
      const y = eye[1] + d[1] * tn;
      if (y <= ground(eye[0] + d[0] * tn, eye[2] + d[2] * tn)) {
        let lo = t, hi = tn;
        for (let k = 0; k < 24; k++) { const m = (lo + hi) / 2; if (eye[1] + d[1] * m <= ground(eye[0] + d[0] * m, eye[2] + d[2] * m)) hi = m; else lo = m; }
        const p = [eye[0] + d[0] * hi, 0, eye[2] + d[2] * hi];
        if (Math.abs(p[0]) > h || Math.abs(p[2]) > h) return null;
        p[1] = ground(p[0], p[2]);
        return { kind: p[1] > 0.01 ? "land" : "sea", p };
      }
      t0 = t; t = tn;
      if (d[1] >= 0 && y > 50 + eye[1]) break;
    }
    void t0;
    return null;
  }

  function buildGrid(n, size) {
    const xz = new Float32Array(n * n * 2);
    const half = size / 2;
    const denom = Math.max(n - 1, 1);
    for (let iz = 0; iz < n; iz += 1) {
      for (let ix = 0; ix < n; ix += 1) {
        const index = (iz * n + ix) * 2;
        xz[index] = -half + (ix / denom) * size;
        xz[index + 1] = -half + (iz / denom) * size;
      }
    }
    const indices = [];
    for (let iz = 0; iz < n - 1; iz += 1) {
      for (let ix = 0; ix < n - 1; ix += 1) {
        const a = iz * n + ix;
        indices.push(a, a + 1, a + n, a + 1, a + n + 1, a + n);
      }
    }
    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.xz);
    gl.bufferData(gl.ARRAY_BUFFER, xz, gl.STATIC_DRAW);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint32Array(indices), gl.STATIC_DRAW);
    const ext = webgl2 || gl.getExtension("OES_element_index_uint");
    if (!ext) throw new Error("Need OES_element_index_uint");
    indexCount = indices.length;
    builtFor = n;
  }

  function stream(location, buffer, data, size) {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.DYNAMIC_DRAW);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, gl.FLOAT, false, 0, 0);
  }

  const noCull = typeof location !== "undefined" && /[?&]nocull=1/.test(location.search);
  let buoyView = null; let boatView = null;
  let lightMaps = null;
  let godRays = null; // v32-realism3 (#37): the in-volume ray pass (godRays.js)
  let uwR = null; // #76 the underwater backdrop, marine snow and waterline (underwater.js)
  let uwIsle = null; // #108 pass 2 the island above the water, into that cube (uwIsland.js)
  let uwEnv = null; // #108 the scene above the water for Snell's window (underwater.js createUwEnv)
  // Menu ink probe: up to 16 exact screen pixels, every 10th frame. A downscale blit of the
  // default framebuffer came back black on this GL, so these are direct reads (a few hundred bytes).
  const lumProbe = { buf: new Uint8Array(4), n: 0 };
  // Synchronous GL readbacks (__oceanLum probe, __sceneErr) run only with ?gldebug=1 or globalThis.__glDebug = true.
  const glDebugUrl = typeof location !== "undefined" && /[?&]gldebug=1/.test(location.search);
  const glDebug = () => glDebugUrl || globalThis.__glDebug === true;
  function sampleBackdrop() {
    if (!glDebug()) return;
    try { sampleBackdropInner(); } catch (e) { globalThis.__oceanLumErr = String(e && e.message || e); }
  }
  function sampleBackdropInner() {
    const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight; if (w < 8 || h < 8) return;
    const cw = canvas.clientWidth || w, ch = canvas.clientHeight || h;
    if ((lumProbe.n++ % 10) !== 0 && globalThis.__oceanLum) return;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (revz) { presentMain(gl); gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null); } // v33: read the resolved canvas, not the MSAA target
    gl.bindBuffer(gl.PIXEL_PACK_BUFFER, null);
    while (gl.getError()) { /* drop a stale error so this probe is not blamed for one */ }
    const toL = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    const pix = lumProbe.buf;
    // 4x4 screen grid, straight from the frame. A downscale blit came back black on this GL, so these
    // are 16 single pixels, and only every 10th frame.
    const want = Array.isArray(globalThis.__oceanLumWant) ? globalThis.__oceanLumWant : null;
    const pts = [];
    if (want && want.length) for (const q of want) { if (q && pts.length < 16) pts.push(q); }
    else for (let j = 0; j < 4; j++) for (let i = 0; i < 4; i++) pts.push([((i + 0.5) / 4) * cw, ((j + 0.5) / 4) * ch]);
    const samples = [];
    for (const q of pts) {
      const x = q[0], y = q[1];
      const px = Math.max(0, Math.min(w - 1, Math.round(x * w / cw))), py = Math.max(0, Math.min(h - 1, h - 1 - Math.round(y * h / ch)));
      gl.readPixels(px, py, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pix);
      const r = toL(pix[0] / 255), g = toL(pix[1] / 255), b = toL(pix[2] / 255);
      samples.push({ x, y, L: 0.2126 * r + 0.7152 * g + 0.0722 * b });
    }
    globalThis.__oceanLum = { w: cw, h: ch, samples };
    const err = gl.getError(); if (err) globalThis.__oceanLumErr = err;
  }
  const scene = { fb: null, tex: null, rb: null, w: 0, h: 0 };
  let islandDummyTex = null;
  let coastTex = null;
  function islandDummy() {
    if (islandDummyTex) return islandDummyTex;
    islandDummyTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, islandDummyTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 0]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return islandDummyTex;
  }
  const ripDbg = fftParams.get("ripdebug") === "1";
  const ripEase = { dir: [0, 1], wind: [0, 1], hs: 0.8, tp: 6, t: 0, ready: false };
  const seaAgeNow = () => {
    const el = document.querySelector("#age");
    const v = el ? Number(el.value) : 0.28;
    return Number.isFinite(v) ? v : 0.28;
  };
  function bindClusterLight() {
    if (!lightMaps || !clusters.sun) return;
    const I = lightMaps.info;
    gl.uniform3f(clusters.sun, I.sun[0], I.sun[1], I.sun[2]);
    gl.uniformMatrix4fv(clusters.shVP, false, I.vp);
    gl.uniform1f(clusters.causDay, I.day);
    if (clusters.causT) gl.uniform1f(clusters.causT, I.t || 0);
    if (clusters.causRough) gl.uniform1f(clusters.causRough, CAUS_KNOBS.rough >= 0 ? CAUS_KNOBS.rough : I.rough || 0);
    if (clusters.causK) gl.uniform4f(clusters.causK, CAUS_KNOBS.gap, CAUS_KNOBS.soft, CAUS_KNOBS.warm, CAUS_KNOBS.ripple);
    if (clusters.causMss) gl.uniform2f(clusters.causMss, I.mss[0], I.mss[1]);
    if (clusters.ripP) { const r = rippleUniforms(I.t || 0); gl.uniform4fv(clusters.rip, r.pack); gl.uniform4f(clusters.ripP, r.p[0], r.p[1], r.p[2], r.p[3]); } // #73: touch ripples in the coral's caustic
    gl.uniform1f(clusters.causDeep, I.deep);
    gl.uniform1f(clusters.seaL, I.seaL);
    if (clusters.caustO) gl.uniform2f(clusters.caustO, I.origin[0], I.origin[1]);
    if (clusters.caustTile) gl.uniform1f(clusters.caustTile, I.tile);
    gl.activeTexture(gl.TEXTURE20); gl.bindTexture(gl.TEXTURE_2D, lightMaps.tex);
    if (clusters.light) gl.uniform1i(clusters.light, 20);
    gl.activeTexture(gl.TEXTURE0);
  }
  function seaFoot(eye, target, aspect) {
    const fy = Math.tan(Math.PI / 8);
    const fx = fy * Math.max(0.2, aspect);
    const zx = eye[0] - target[0], zy = eye[1] - target[1], zz = eye[2] - target[2];
    const zl = Math.hypot(zx, zy, zz) || 1;
    const z = [zx / zl, zy / zl, zz / zl];
    const xl = Math.hypot(z[2], z[0]) || 1;
    const x = [z[2] / xl, 0, -z[0] / xl];
    const y = [z[1] * x[2] - z[2] * x[1], z[2] * x[0] - z[0] * x[2], z[0] * x[1] - z[1] * x[0]];
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity, n = 0;
    for (const su of [-1, 0, 1]) for (const sv of [-1, 0, 1]) {
      const dx = -z[0] + x[0] * su * fx + y[0] * sv * fy;
      const dy = -z[1] + x[1] * su * fx + y[1] * sv * fy;
      const dz = -z[2] + x[2] * su * fx + y[2] * sv * fy;
      const dl = Math.hypot(dx, dy, dz) || 1;
      const diry = dy / dl;
      if (diry > -0.04) continue;
      const t = -eye[1] / diry;
      if (!(t > 0 && t < 900)) continue;
      const hx = eye[0] + dx / dl * t, hz = eye[2] + dz / dl * t;
      if (hx < x0) x0 = hx;
      if (hx > x1) x1 = hx;
      if (hz < z0) z0 = hz;
      if (hz > z1) z1 = hz;
      n += 1;
    }
    if (!n) return null;
    return { cx: (x0 + x1) / 2, cz: (z0 + z1) / 2, half: Math.max(36, Math.max(x1 - x0, z1 - z0) * 0.5 * 1.7) };
  }
  // v33: every draw path ends by resolving the reversed-Z target into the canvas.
  function draw(state, showFlags) {
    drawScene(state, showFlags);
    drawSunLens(gl); // #90 the lens sun, over the finished scene
    if (revz) presentMain(gl);
  }
  function drawScene(state, showFlags) {
    // The GPU physics shares this context: take back the program, vertex state, target
    // and depth test every frame.
    const fromTextures = !!(state.gpu && gpuProgram);
    const fft = fromTextures && state.gpu.fft && fftProgram ? state.gpu.fft : null;
    program = fft ? fftProgram : fromTextures ? gpuProgram : cpuProgram;
    locs = fft ? fftLocs : fromTextures ? gpuLocs : cpuLocs;
    gl.useProgram(program);
    const lodS = detailDist();
    { const lu = gl.getUniformLocation(program, "lodScale"); if (lu) gl.uniform1f(lu, lodS); }
    {
      const iu = gl.getUniformLocation(program, "uIsland");
      if (iu) {
        const on = state.island && state.island.on ? 1 : 0;
        gl.uniform1f(iu, on);
        const C = state.island || {};
        const shore = useIsland(state.size || 250, state.depth);
        setIslandUniforms(gl, program, shore, C.cx, C.cz);
        gl.uniform2f(gl.getUniformLocation(program, "uMapOrigin"), Number.isFinite(C.ox) ? C.ox : -200, Number.isFinite(C.oz) ? C.oz : -200);
        gl.uniform1f(gl.getUniformLocation(program, "uMapSpan"), C.mapSpan || 400);
        gl.uniform1f(gl.getUniformLocation(program, "uHm"), C.mapN || 512);
        gl.uniform1f(gl.getUniformLocation(program, "uAtlasH"), C.atlasH || 576);
        gl.uniform1f(gl.getUniformLocation(program, "uAtlasW"), C.atlasW || C.mapN || 512);
        gl.uniform1f(gl.getUniformLocation(program, "uR2"), C.r2 > 0 ? C.r2 : 0.6);
        gl.uniform1f(gl.getUniformLocation(program, "uBeach"), BEACH_MODE);
        gl.uniform1f(gl.getUniformLocation(program, "uWindU"), state.fx && Number.isFinite(state.fx.speed) ? state.fx.speed : 0);
        gl.uniform1f(gl.getUniformLocation(program, "uDLo"), C.dLo || 2);
        gl.uniform1f(gl.getUniformLocation(program, "uDHi"), C.dHi || 6);
        gl.uniform1f(gl.getUniformLocation(program, "uSweN"), C.sweN || 256);
        gl.uniform2f(gl.getUniformLocation(program, "uSweOrigin"), C.sweOx || -90, C.sweOz || -90);
        gl.uniform1f(gl.getUniformLocation(program, "uSweSpan"), C.sweSpan || 180);
        { const ll = gl.getUniformLocation(program, "uSweLin"); if (ll) gl.uniform1f(ll, gl.getExtension("OES_texture_float_linear") ? 1 : 0); }
        gl.uniform1f(gl.getUniformLocation(program, "uHs"), C.hs > 0 ? C.hs : 0.2);
        if (lipView) {
          // #113 the breaker's stations for this frame, and the sea sheet's reshaping round it (fftView.js, breakerMove)
          lipView.set(on ? state.lip || null : null);
          const lu = gl.getUniformLocation(program, "uLip"), lc = gl.getUniformLocation(program, "uLipC");
          if (lu) { gl.activeTexture(gl.TEXTURE0 + LIP_TEX_UNIT); gl.bindTexture(gl.TEXTURE_2D, lipView.texture); gl.uniform1i(lu, LIP_TEX_UNIT); gl.activeTexture(gl.TEXTURE0); }
          if (lc) gl.uniform4f(lc, C.cx || 0, C.cz || 0, lipCell(state), lipView.ready ? 1.25 * (C.Rbank || 0) + 30 : 0);
        }
        if (globalThis.__flipSea) globalThis.__flipSea(gl, program); // #131 ?flip=1: the sheet takes a live FLIP box's surface (fftView.js, flipAt)
        else { const lf = gl.getUniformLocation(program, "uFlipH"); if (lf) gl.uniform1i(lf, 15); } // (until the boxes are up: a unit that holds a 2D texture; no slot is on)
        if (SEEMARK) { const l = gl.getUniformLocation(program, "uSeeMark"), v = globalThis.__seeMark; if (l) gl.uniform4fv(l, v && v.length === 8 ? v : [0, 0, 0, 0, 0, 0, 0, 0]); } // ?seemark=1 (step 6)
        {
          // Shore-wave layer (shoreWaves.js). No bake yet, or ?shore=0 (no such uniform): mix 0.
          const lm = gl.getUniformLocation(program, "uShoreMix");
          if (lm) {
            const S = on ? C.shore : null;
            gl.uniform1f(lm, S ? S.mix : 0);
            gl.uniform4f(gl.getUniformLocation(program, "uShoreAtlas"), C.shoreRow || 0, S ? S.n : 256, S ? S.fadeDepth : 1, S ? S.floor : 1);
            gl.uniform1f(gl.getUniformLocation(program, "uShoreSw"), S ? S.swell : 0);
            gl.uniform1f(gl.getUniformLocation(program, "uSwellT"), S && S.swellT > 0 ? S.swellT : 10);
            gl.uniform1f(gl.getUniformLocation(program, "uWindT"), S && S.windT > 0 ? S.windT : 6);
            gl.uniform1f(gl.getUniformLocation(program, "uChopT"), S && S.chopT > 0 ? S.chopT : 4);
            { // waves gone by, for the surf to tell one wave from the next (kept small: a count of 1024 starts again)
              const nT = (T) => ((S ? S.t : 0) / T) % 1024;
              gl.uniform3f(gl.getUniformLocation(program, "uSurfN"), nT(S && S.swellT > 0 ? S.swellT : 10), nT(S && S.windT > 0 ? S.windT : 6), nT(S && S.chopT > 0 ? S.chopT : 4)); }
            gl.uniform1f(gl.getUniformLocation(program, "uSwMod"), S && !RIDE_OFF ? S.swMod : 0);
            { const la = gl.getUniformLocation(program, "uSurfA0"); // (#41) open-sea amplitudes the surf's energy is read against
              if (la) { let q = 0, w = 0; if (S && S.sw0) for (let i = 0; i < 16; i += 1) { const a = S.sw0[4 * i] || 0; if (i >= 12) q += a * a; else w += a * a; }
                gl.uniform2f(la, Math.sqrt(2 * q) * (S ? S.swell || 0 : 0), Math.sqrt(2 * w)); } } // (x sqrt 2: each band comes in as two arrivals)
            if (S) {
              gl.uniform4fv(gl.getUniformLocation(program, "sw0"), S.sw0);
              gl.uniform4fv(gl.getUniformLocation(program, "sw1"), S.sw1);
              { const ll = gl.getUniformLocation(program, "uLeeW"); if (ll) gl.uniform2f(ll, S.turn.wind[0], S.turn.wind[1]); }
              { const lw = gl.getUniformLocation(program, "uShoreWrapZ"); if (lw && S.wrapZ) gl.uniform4f(lw, S.wrapZ[0], S.wrapZ[1], S.wrapZ[2], S.wrapZ[3]); }
              const lk = gl.getUniformLocation(program, "uShoreWind");
              if (lk) gl.uniform2f(lk, S.turn.wind[0], S.turn.wind[1]);
              const lc = gl.getUniformLocation(program, "uShoreC");
              if (lc) gl.uniform2f(lc, C.cx || 0, C.cz || 0);
              const ld = gl.getUniformLocation(program, "uShoreDbg");
              if (ld && S.dbg) gl.uniform4f(ld, S.dbg[0], S.dbg[1], S.dbg[2], S.dbg[3]);
            }
          }
        }
        const steep = window.__steep;
        gl.uniform1f(gl.getUniformLocation(program, "uSteep"), steep && Number.isFinite(steep.S) ? steep.S : 0.56);
        const cs = gl.getUniformLocation(program, "coastState");
        if (cs) {
          // Unit 15, not 21. The vertex stage on a Mac only has 16 units
          // (0..15). Sampling 21 from the vertex shader returned a huge or
          // NaN height and the sea sheet tore. The seabed lookup is fragment
          // only, so it moves to 21 for this program. Reef draws rebind 15.
          coastTex = (on && C.tex) || islandDummy();
          gl.activeTexture(gl.TEXTURE15);
          gl.bindTexture(gl.TEXTURE_2D, coastTex);
          gl.uniform1i(cs, 15);
          gl.activeTexture(gl.TEXTURE0);
        } else coastTex = null;
      }
    }
    if (vao) gl.bindVertexArray(vao);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.enable(gl.DEPTH_TEST);
    const width = canvas.clientWidth || 1;
    const height = canvas.clientHeight || 1;
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    if (revz) bindMain(gl, canvas.width, canvas.height); // v33: the reversed-Z target (depth.js)
    if (fft && fftMesh.key !== `${fft.N}/${fft.L}`) {
      const m = buildFftMesh(fft.N, fft.L, chunkOnly || blockOn ? 0 : undefined, farHalve > 0.5); // chunk: reach 0 = no rings
      fftMesh.cpu = m; edgeTf.n = 0;
      gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.xz);
      gl.bufferData(gl.ARRAY_BUFFER, m.xz, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.meta);
      gl.bufferData(gl.ARRAY_BUFFER, m.meta, gl.STATIC_DRAW);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fftMesh.index);
      gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.index, gl.STATIC_DRAW);
      fftMesh.count = m.fullCount ?? m.index.length; // v28-lod: the thin tile lists sit after fullCount
      fftMesh.chunks = m.chunks;
      fftMesh.key = `${fft.N}/${fft.L}`;
    }
    if (fft && landMesh && state.island && state.island.on) {
      const C = state.island, key = `${state.size || 250}/${state.depth}/${C.cx}/${C.cz}`;
      if (landMesh.key !== key) {
        const I = useIsland(state.size || 250, state.depth);
        const m = buildLandMesh({ ...I, cx: C.cx || 0, cz: C.cz || 0, size: state.size || 250, sweSpan: C.sweSpan, sweOx: C.sweOx, sweOz: C.sweOz }, state.depth, (x, z) => sandbarBed(x, z, state.depth, I));
        gl.bindBuffer(gl.ARRAY_BUFFER, landMesh.xz); gl.bufferData(gl.ARRAY_BUFFER, m.xz, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ARRAY_BUFFER, landMesh.meta); gl.bufferData(gl.ARRAY_BUFFER, m.meta, gl.STATIC_DRAW);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, landMesh.index); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, m.index, gl.STATIC_DRAW);
        landMesh.count = m.index.length; landMesh.key = key;
        globalThis.__oceanLand = { verts: m.verts, tris: m.index.length / 3, rings: m.rings, rhoMax: m.rhoMax };
      }
    }
    if (!fft && (builtFor !== state.n || builtSize !== state.size)) {
      buildGrid(state.n, state.size);
      if (builtSize !== state.size) sizeChanged(state.size);
      builtSize = state.size;
    }
    gl.viewport(0, 0, canvas.width, canvas.height);
    const dayT = globalThis.__oceanDay || null; // v30.22b time of day (null = 11:00, untouched)
    if (dayT) gl.clearColor(dayT[0], dayT[1], dayT[2], 1); else
    gl.clearColor(1, 1, 1, 1); // v29.2.1: white backdrop (Michael); sky reflection and lighting still use SKY_HORIZON
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (fft && builtSize !== state.size) {
      sizeChanged(state.size);
      builtSize = state.size;
    }
    if (state.size && state.size !== viewSize) sizeChanged(state.size);
    stepEase(performance.now());
    // v32: a low camtarget plus a short camDist can put the orbit eye under the water
    // (SIDE100 at 100 m: y ≈ -6.25, 2.3 m inside the box). This sim is an
    // above-water aquarium view, so push camDist along the existing orbit ray
    // until the eye is in air. Flat or downward pitch cannot climb; clamp y.
    // v33: camera.distance is metres (no v30.20 size / 250 display scale).
    const EYE_MIN_Y = 0.5;
    let camDist = camera.distance;
    let boatEyeY = null;
    if (boatCam && !topView && state.boat) {
      const now = performance.now() / 1000, dtc = boatCam.t ? Math.min(0.25, Math.max(0, now - boatCam.t)) : 0;
      boatCam.t = now;
      const b = state.boat, by = b.y + BOAT_CAM.lift;
      boatCam.y = boatCam.y === null ? by : boatCam.y + (by - boatCam.y) * (1 - Math.exp(-dtc / 1.5));
      camTarget[0] = b.x; camTarget[1] = boatCam.y; camTarget[2] = b.z;
      // The drawn sea under the eye (probe slot 12), a frame or two old: up fast, down slowly.
      const pd = state.probe && state.probe.data, h = pd && pd.length > 48 ? pd[48] : NaN;
      if (Number.isFinite(h) && Math.abs(h) < 60) {
        const want = h + BOAT_CAM.clear;
        boatCam.sea = boatCam.sea === null ? want : boatCam.sea + (want - boatCam.sea) * (1 - Math.exp(-dtc / (want > boatCam.sea ? 0.12 : 0.9)));
      }
      boatEyeY = boatCam.sea;
    }
    if (FP.pending === null && /^(deck|chase|beach|orbit|free)$/.test(camModeUrl || "")) FP.pending = camModeUrl;
    if (FP.pending && !topView) {
      const m = FP.pending; FP.pending = false;
      // #75 ?cam=free&freeeye=x,y,z&freeyaw=&freepitch= (radians)&freefov= (degrees)
      if (m === "free") { const ev = (fftParams.get("freeeye") || "").split(",").map(Number), fv = Number(fftParams.get("freefov"));
        freeOn(true, { eye: ev.length === 3 ? ev : null, yaw: fftParams.has("freeyaw") ? Number(fftParams.get("freeyaw")) : NaN, pitch: fftParams.has("freepitch") ? Number(fftParams.get("freepitch")) : NaN, fov: fv > 0 ? fv * Math.PI / 180 : NaN }); }
      else if (m !== "orbit") camMode(m, true); else camModeEmit();
    }
    const fpv = FP.mode && !topView ? fpStep(state) : null;
    if (fpv) {
      for (let i = 0; i < 3; i++) camTarget[i] = fpv.look[i];
      camDist = Math.hypot(fpv.look[0] - fpv.eye[0], fpv.look[1] - fpv.eye[1], fpv.look[2] - fpv.eye[2]);
    }
    skyFollow(!topView && !fpv && !boatCam && !drag && !glide, !topView && !fpv && !boatCam && !glide);
    if (!topView && !fpv) {
      const s = Math.sin(camera.pitch);
      const eyeY = camTarget[1] + s * camDist;
      if (eyeY < EYE_MIN_Y && s > 1e-3) camDist = (EYE_MIN_Y - camTarget[1]) / s;
    }
    lastCamDist = camDist;
    globalThis.__oceanCamDist = camDist; // v30.22e: the curl size boost (curlx) follows the camera distance
    const eye = fpv ? fpv.eye.slice() : topView ? [0, topHeight, 0] : [
      camTarget[0] + Math.cos(camera.pitch) * Math.sin(camera.yaw) * camDist,
      camTarget[1] + Math.sin(camera.pitch) * camDist,
      camTarget[2] + Math.cos(camera.pitch) * Math.cos(camera.yaw) * camDist,
    ];
    if (!topView && eye[1] < EYE_MIN_Y && !(fpv && fpv.free)) eye[1] = EYE_MIN_Y; // #75 no water floor for the free camera
    if (boatEyeY !== null && eye[1] < boatEyeY) eye[1] = boatEyeY;
    if (!fpv) globalThis.__oceanEyeXZ = boatCam ? [eye[0], eye[2]] : null; // main.js probes the sea here (slot 12)
    globalThis.__oceanBoatCam = boatCam ? { eyeY: eye[1], target: camTarget.slice(), dist: camDist, pitch: camera.pitch, yaw: camera.yaw, seaAtEye: boatCam.sea === null ? null : boatCam.sea - BOAT_CAM.clear } : null;
    // v33: with a target on the island and a low pitch the eye could sit inside the land. Keep it
    // 0.7 m above the island's ground at its own x, z (sandbarBed is continuous, so the lift is smooth).
    if (!topView && !fpv && state.island && state.island.on) {
      const gY = sandbarBed(eye[0], eye[2], state.depth, currentIsland()) + 0.7;
      if (eye[1] < gY) eye[1] = gY;
    }
    const look = topView ? [0, 0, 0] : skyLift(eye, camTarget.slice()), up = topView ? [0, 0, -1] : fpv ? fpv.up.slice() : [0, 1, 0];
    // #51 the mode glide (see glideStart): blend from the pose drawn when the change began to this live pose.
    let dest = null;
    if (glide && !topView) {
      const t = Math.min(1, (performance.now() - glide.t0) / glide.dur);
      if (t >= 1) glide = null;
      else {
        const k = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; // ease in-out cubic
        dest = { eye: eye.slice(), look: look.slice(), up: up.slice() };
        for (let i = 0; i < 3; i++) {
          eye[i] = glide.eye[i] + (eye[i] - glide.eye[i]) * k;
          look[i] = glide.look[i] + (look[i] - glide.look[i]) * k;
          up[i] = glide.up[i] + (up[i] - glide.up[i]) * k;
        }
        const ul = Math.hypot(up[0], up[1], up[2]); if (ul > 1e-6) for (let i = 0; i < 3; i++) up[i] /= ul; else up.splice(0, 3, 0, 1, 0);
        if (eye[1] < EYE_MIN_Y && !glide.free && !(fpv && fpv.free)) eye[1] = EYE_MIN_Y;
        if (state.island && state.island.on && !glide.free && !(fpv && fpv.free)) { const gY = sandbarBed(eye[0], eye[2], state.depth, currentIsland()) + 0.7; if (eye[1] < gY) eye[1] = gY; }
        if (Math.hypot(look[0] - eye[0], look[1] - eye[1], look[2] - eye[2]) < 1e-3) for (let i = 0; i < 3; i++) look[i] = dest.look[i];
        camDist = Math.hypot(look[0] - eye[0], look[1] - eye[1], look[2] - eye[2]);
        lastCamDist = camDist; globalThis.__oceanCamDist = camDist;
      }
    }
    lastDrawn = { eye: eye.slice(), look: look.slice(), up: up.slice() };
    const view = lookAt(eye, look, up);
    globalThis.__oceanCam = topView ? [0, 0] : fpv || glide ? [look[0], look[2]] : [camTarget[0], camTarget[2]]; // v30.14 fine foam window follows the camera
    // v28: the FFT sea reaches past 2 km.
    // v33: near 0.15 m with reversed-Z (float depth holds a 4 m close-up against a 2 km far plane);
    // the old standard path keeps its 1 m / 0.5 m near, eased in for a close camera.
    // #63 the human cameras (Boat deck, Shore): a 62 degree vertical field (45 elsewhere) and a 6 cm near plane, so a
    // rail at arm's length is not cut.
    const human = !!(fpv && fpv.human && !glide);
    const freeV = !!(fpv && fpv.free);
    fovyNow = freeV && !glide ? FP.fov : human ? HUMAN_FOVY : Math.PI / 4;
    const near = human ? 0.06 : freeV ? 0.1 : revz ? 0.15 : Math.min(fft ? 1 : 0.5, Math.max(0.1, camDist * 0.01));
    const far = Math.max(fft ? (topView ? topHeight + 200 : 4500) : 2000, camDist + 1.5 * (state.size || 0) + 500); // v30.20 far plane follows the zoom
    const proj = perspectiveFor(gl, fovyNow, canvas.width / canvas.height, near, far);
    lastPick.eye = eye; lastPick.state = state;
    const vpMat = multiply(proj, view);
    const vpDest = dest ? multiply(proj, lookAt(dest.eye, dest.look, dest.up)) : null;
    // #76 under the water: only the free camera (#75) goes there. The eye is in (or within UW_KNOBS.lens over) the local
    // waved surface (probe slot 12 under the eye, main.js); then the water's uniforms, the backdrop, no cut walls,
    // the marine snow and the waterline. Otherwise uUW.x is 0 and nothing of it runs.
    let uw = null;
    if (fpv && fpv.free && webgl2 && fft && !topView) {
      const hS = FP.free && Number.isFinite(FP.free.sea) ? FP.free.sea : 0;
      // #79: and only inside the water volume: within the sea's x / z extent (state.size). Below sea level outside the
      // block the eye is in the air (no water there): the above-water path.
      const hE = (state.size || viewSize) / 2, inside = Math.abs(eye[0]) <= hE && Math.abs(eye[2]) <= hE;
      if (inside && eye[1] < hS + UW_KNOBS.lens) { // above the lens every ray starts in the air: the 34.31 path, walls and all
        const sk = globalThis.__oceanSky, sa = globalThis.__oceanShadeSun || globalThis.__oceanSun || sun;
        const day = Math.max(0, Math.min(1, (sa[1] + 0.02) / 0.15)), dT = globalThis.__oceanDay;
        // #78 addendum (depth): under the water the island-off slice is drawn at its true depth (uwTrueK below), so the
        // floor under the eye is the true one too.
        const isl0 = !!(state.island && state.island.on), k0 = isl0 ? 1 : cutOf(state.depth);
        const hB = (Math.abs(eye[0]) <= (state.size || viewSize) / 2 && Math.abs(eye[2]) <= (state.size || viewSize) / 2 ? drawnFloorY(eye[0], eye[2], state) : -drawnDepth(state.depth)) / k0;
        uw = { on: true, h: hS, eye: eye.slice(), floorY: hB, gain: SEAFLOOR.gain, half: (state.size || viewSize) / 2, boat: state.boat, p: uwParams(state.clarity ?? 22.3024, waterFromZsd, sa, sk && sk.sunC, day, dT ? [dT[0], dT[1], dT[2]] : null, sk && sk.reflHor, sk && sk.reflZen, { H: hS - hB, warm: sk && sk.warm, storm: sk && +sk.storm, slate: [STORM_SLATE_LIN, STORM_WATER_DIM] }) };
        if (!uwR) uwR = createUnderwater(gl);
      }
    }
    globalThis.__oceanUW = uw ? { h: uw.h, eye: uw.eye.slice(), under: uw.eye[1] < uw.h } : null;
    globalThis.__oceanUWFull = uw; // boatView's fog
    // #108 under the water: the sky dome and the boat above the surface into the window's cube, from the surface over the eye
    if (uw && UW_KNOBS.see && uw.eye[1] < uw.h) {
      if (!uwEnv) uwEnv = createUwEnv(gl, sceneDepthFormat(gl));
      const projE = perspectiveFor(gl, Math.PI / 2, 1, 0.1, 6000), sunE = globalThis.__oceanSun || sun, oE = [uw.eye[0], uw.h + 0.05, uw.eye[2]];
      const uwWas = globalThis.__oceanUWFull; globalThis.__oceanUWFull = null; // the boat as seen in the air
      uw.envOn = uwEnv.render(oE, (e, c, up) => multiply(projE, lookAt(e, c, up)), (vpE) => {
        drawSkyDome(gl, vpE);
        if (UW_KNOBS.p2 && UW_KNOBS.isle && state.island && state.island.on && webgl2) {
          if (!uwIsle) uwIsle = createUwIsland(gl);
          const skI = globalThis.__oceanSky, wI = skI && skI.warm;
          uwIsle.draw(vpE, { I: currentIsland(), depth: state.depth, sun: sunE, sun11: sun, sunC: skI && skI.sunC, day: uw.p.sun[3],
            amb: wI ? [0, 1, 2].map((i) => Math.min(1.5, wI[i])) : null, tint: globalThis.__oceanDay, storm: skI ? +skI.storm || 0 : 0 });
        }
        if (state.boat && webgl2) { if (!boatView) boatView = createBoatView(gl); boatView.setClip(uw.h - 0.02); boatView.draw(state.boat, vpE, sunE, state.fx || null, oE); boatView.setClip(null); }
      });
      globalThis.__oceanUWFull = uwWas;
      gl.useProgram(program); if (vao) gl.bindVertexArray(vao);
    }
    if (drawSkyDome(gl, vpMat)) { gl.useProgram(program); if (vao) gl.bindVertexArray(vao); } // v30.23 sky dome backdrop
    const vpInv = uw ? invert4(vpMat) : null;
    if (uw && vpInv) { uwR.backdrop(uw, vpInv); gl.useProgram(program); if (vao) gl.bindVertexArray(vao); }
    gl.uniformMatrix4fv(locs.viewProj, false, vpMat);
    const sunU = globalThis.__oceanSun || sun; // v30.21: time-of-day slider (identity at 11:00)
    gl.uniform3f(locs.lightDir, sunU[0], sunU[1], sunU[2]);
    if (FLIP_FS) { const fs = gl.getUniformLocation(program, "uFlipSun"); if (fs) gl.uniform3f(fs, sunU[0], sunU[1], sunU[2]); } // (#131 step 8) the lip's shadow
    if (lipView) { const ls = gl.getUniformLocation(program, "uLipSun"); if (ls) gl.uniform3f(ls, sunU[0], sunU[1], sunU[2]); } // #119
    {
      const bu = gl.getUniformLocation(program, "uBoat");
      const b = state && state.boat;
      if (bu) gl.uniform4f(bu, b ? b.x : 0, b ? b.z : 0, b ? Math.max(0.2, b.y + SHADE.up) : 0, b ? 1 : 0);
      const su = gl.getUniformLocation(program, "uShadeSun");
      const sd = globalThis.__oceanShadeSun;
      if (su) gl.uniform3f(su, sd ? sd[0] : sunU[0], sd ? sd[1] : sunU[1], sd ? sd[2] : sunU[2]);
    }
    globalThis.__oceanView = { vp: vpMat, eye, w: canvas.width, h: canvas.height, cw: canvas.clientWidth, ch: canvas.clientHeight, size: state.size, sun, camDist, target: camTarget.slice(), vpDest, glide: !!glide, revz: !!revz, near, far, drawnD: state.island && state.island.on ? 0 : drawnDepth(state.depth) };
    gl.uniform3f(locs.eye, eye[0], eye[1], eye[2]);
    if (uwR) uwR.set(program, uw);
    // #11 deep floor (island off): the block is drawn for at most DRAW_DEPTH_MAX of column and the abyss is
    // shaded (uAbyss); the physics, the buoy and the HUD keep the real depth. #47: island off, the slice is
    // drawn at cutOf(depth) of that column (uCutT: 38% to 40 m, the true depth from 100 to 250 m).
    // Island on: always the real depth at the 38% cut (uCutT 0).
    const islandView = !!(state.island && state.island.on);
    const rDepth = islandView ? state.depth : drawDepth(state.depth);
    gl.uniform1f(locs.depth, rDepth);
    { const ab = gl.getUniformLocation(program, "uAbyss"); if (ab) gl.uniform1f(ab, islandView ? 0 : abyssOf(state.depth)); }
    // #78 addendum (depth inversion): island off, the slice is drawn at cutOf(D) of its column (84% at 80 m, 38% to 40 m)
    // while an eye under the water is in true metres. Near the surface the floor was only cutOf(D) x D away (seen far
    // too clearly), and going down the eye passed under the drawn floor (67 m at 80 m) and saw the backdrop. With the eye
    // in the water the slice is drawn at its true depth (uCutT 1); the reef heads' seats follow (uSeatK), the rays' cutK
    // is 1. Island on is drawn at its true depth already. Above the water nothing changes.
    { const ct = gl.getUniformLocation(program, "uCutT"); if (ct) gl.uniform1f(ct, islandView ? 0 : uw ? 1 : cutT(state.depth)); }
    if (locs.sceneOn) gl.uniform1f(locs.sceneOn, 0);
    gl.uniform1f(locs.showFlags, showFlags ? 1 : 0);
    { const af = gl.getUniformLocation(program, "uAirOn"); if (af) gl.uniform1f(af, globalThis.__airVis === 0 ? 0 : 1); }
    gl.uniform2f(locs.travel, state.travelX || 0, state.travelZ || 1);
    {
      // Wind-sea band eases over 8 s. The bed follows that, not the slider.
      const now = performance.now() / 1000;
      const forced = Number(globalThis.__rippleDt);
      const dt = Number.isFinite(forced) ? forced : (ripEase.t ? Math.min(0.25, now - ripEase.t) : 0);
      if (Number.isFinite(forced)) globalThis.__rippleDt = undefined;
      ripEase.t = now;
      const follow = ripEase.ready ? 1 - Math.exp(-dt / 8) : 1;
      const tx = state.travelX || 0, tz = state.travelZ || 1;
      const tl = Math.hypot(tx, tz) || 1;
      const target = [tx / tl, tz / tl];
      ripEase.dir[0] += (target[0] - ripEase.dir[0]) * follow;
      ripEase.dir[1] += (target[1] - ripEase.dir[1]) * follow;
      const dl = Math.hypot(ripEase.dir[0], ripEase.dir[1]) || 1;
      ripEase.dir[0] /= dl; ripEase.dir[1] /= dl;
      let hs = 0.4, tp = 6;
      if (state.bands) {
        for (const b of state.bands) hs += (b.significantHeight || 0) ** 2;
        hs = Math.sqrt(hs) || 0.4;
        const w = state.bands.find((b) => b.id === "wind-sea");
        const om = w && Number.isFinite(w.omegaMin) ? (w.omegaMin + w.omegaMax) * 0.5 : 1.3;
        tp = (6.2831853 / om) * (0.75 + seaAgeNow());
      }
      ripEase.hs += (hs - ripEase.hs) * follow;
      ripEase.tp += (tp - ripEase.tp) * follow;
      ripEase.ready = true;
      const windA = state.fx && Number.isFinite(state.fx.dir) ? state.fx.dir : Math.atan2(target[1], target[0]);
      const windT = [Math.cos(windA), Math.sin(windA)];
      ripEase.wind[0] += (windT[0] - ripEase.wind[0]) * follow;
      ripEase.wind[1] += (windT[1] - ripEase.wind[1]) * follow;
      const wl = Math.hypot(ripEase.wind[0], ripEase.wind[1]) || 1;
      ripEase.wind[0] /= wl; ripEase.wind[1] /= wl;
      const curEl = document.querySelector("#cur");
      const curSpd = curEl ? Number(curEl.value) : 0;
      const curDir = windA + (curSpd < 0 ? Math.PI : 0);
      const wsp0 = state.fx && Number.isFinite(state.fx.speed) ? state.fx.speed : 0;
      const calm0 = wsp0 <= 0.4 ? 0 : Math.min(1, (wsp0 - 0.4) / 2.6);
      setBedRippleDir(ripEase.dir[0], ripEase.dir[1], calm0);
      const uf = (name, v) => { const loc = gl.getUniformLocation(program, name); if (loc) gl.uniform1f(loc, v); };
      const u2 = (name, x, y) => { const loc = gl.getUniformLocation(program, name); if (loc) gl.uniform2f(loc, x, y); };
      u2("uRipDir", ripEase.dir[0], ripEase.dir[1]);
      uf("uBedRip", calm0);
      u2("uWindDir", ripEase.wind[0], ripEase.wind[1]);
      u2("uCurDir", Math.cos(curDir), Math.sin(curDir));
      uf("uCurSpd", Math.abs(curSpd) || 0);
      uf("uTp", Math.max(ripEase.tp, 1));
      uf("uHsRip", Math.max(ripEase.hs, 0.0) * calm0);
      uf("uRipDbg", ripDbg ? 1 : 0);
      const shore = useIsland(state.size || 250, state.depth);
      const islandOn = state.island && state.island.on ? 1 : 0;
      uf("uHasIsland", islandOn);
      u2("uRipC", shore.cx, shore.cz);
      // The ripple turn and lee keep the old 122 m bank (not Rbank, which now grows with depth).
      uf("uRipBank", shore.leeBank);
      uf("uRipFace", shore.Rface);
      const ang = Math.atan2(ripEase.dir[1], ripEase.dir[0]);
      const tang = Math.atan2(target[1], target[0]);
      globalThis.__rippleNow = { dir: ang, target: tang, hs: ripEase.hs, tp: ripEase.tp, follow };
    }
    // GPU physics: the card already wrote the patch textures (gpuPatch.js); otherwise
    // quantise and upload the CPU patches as before.
    const gpuChop = fromTextures && state.chopPatch && state.chopPatch.gpu;
    const gpuFine = fromTextures && state.finePatch && state.finePatch.gpu;
    if (!gpuChop) uploadPatch(chopTex, state.chopPatch, CHOP_SCALE);
    if (!gpuFine) uploadPatch(fineTex, state.finePatch, FINE_SCALE);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, gpuChop ? gpuChop.slopeTex : chopTex.tex);
    gl.uniform1i(locs.chopTex, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, gpuFine ? gpuFine.slopeTex : fineTex.tex);
    gl.uniform1i(locs.fineTex, 1);
    if (fromTextures && locs.bandStats) {
      copyBandStats(gpuChop && gpuChop.statsTex, gpuFine && gpuFine.statsTex);
      gl.activeTexture(gl.TEXTURE7);
      gl.bindTexture(gl.TEXTURE_2D, bandStatsTex);
      gl.uniform1i(locs.bandStats, 7);
    }
    gl.activeTexture(gl.TEXTURE0);
    gl.uniform1f(locs.chopSize, state.chopPatch ? state.chopPatch.size : 1);
    gl.uniform1f(locs.chopScale, CHOP_SCALE);
    gl.uniform1f(locs.chopOn, state.chopPatch && !chopOff ? patchReach(state).chop : 0);
    gl.uniform1f(locs.fineSize, state.finePatch ? state.finePatch.size : 1);
    gl.uniform1f(locs.fineScale, FINE_SCALE);
    gl.uniform1f(locs.fineOn, state.finePatch && state.finePatch.modes && !chopOff && !fineOff ? patchReach(state).fine : 0);
    if (locs.nearU) gl.uniform3f(locs.nearU, state.fx ? state.fx.t : 0, state.fx ? state.fx.speed : 0, chopOff ? 0 : 1);
    const rough = state.roughness || { subGrid: 0, coarse: 0, fine: 0 };
    gl.uniform1f(locs.subMss, rough.subGrid);
    if (locs.gridMss) gl.uniform1f(locs.gridMss, rough.grid || 0);
    gl.uniform1f(locs.chopMss, state.chopPatch ? rough.coarse : 0);
    gl.uniform1f(locs.fineMss, state.finePatch ? rough.fine : 0);
    if (!fromTextures) {
      gl.uniform1fv(locs.chopKept, chopTex.kept);
      gl.uniform1fv(locs.fineKept, fineTex.kept);
    }
    gl.uniform1f(locs.chopN, gpuChop ? state.chopPatch.n : chopTex.n);
    gl.uniform1f(locs.fineN, gpuFine ? state.finePatch.n : fineTex.n);
    gl.uniform1f(locs.anisoMax, anisoUsed);

    gl.bindBuffer(gl.ARRAY_BUFFER, buffers.xz);
    // One vertex array for both programs: only the attributes this program reads stay on.
    for (let i = 0; i < 16; i += 1) gl.disableVertexAttribArray(i);
    gl.enableVertexAttribArray(locs.xz);
    gl.vertexAttribPointer(locs.xz, 2, gl.FLOAT, false, 0, 0);
    if (fft) {
      const g = state.gpu;
      gl.disableVertexAttribArray(locs.xz);
      gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.xz);
      gl.enableVertexAttribArray(locs.xz);
      gl.vertexAttribPointer(locs.xz, 2, gl.FLOAT, false, 0, 0);
      gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.meta);
      gl.enableVertexAttribArray(locs.meta);
      gl.vertexAttribPointer(locs.meta, 4, gl.FLOAT, false, 0, 0);
      const units = [["physA", g.A], ["physB", g.B], ["physL", g.L], ["physF", g.F], ["physG", g.K || g.G],
        ["fftR0", fft.R[0]], ["fftR1", fft.R[1]], ["fftR2", fft.R[2]], ["fftR3", fft.R[3]], ["fftStats", fft.stats]];
      const unitOf = [2, 3, 4, 5, 6, 9, 10, 11, 12, 13];
      units.forEach(([name, tex], i) => {
        gl.activeTexture(gl.TEXTURE0 + unitOf[i]);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(locs[name], unitOf[i]);
      });
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(locs.physN, fft.N);
      if (locs.dayTint) { const d = globalThis.__oceanDay; gl.uniform3f(locs.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      setV23Uniforms(gl, program, state);
      if (state.fx) { // v30b foam drift over a foam life: ~3.5% of the wind + 0.4 m/s Stokes drift, times the foam window
        const win = 2 * (1 + 2 * Math.min(1, Math.max(0, (state.fx.speed - 10) / 15)));
        const v = (0.035 * state.fx.speed + 0.4) * win;
        gl.uniform2f(locs.foamDrift, v * Math.cos(state.fx.dir), v * Math.sin(state.fx.dir));
      }
      if (locs.curlU) gl.uniform1f(locs.curlU, state.fx ? state.fx.speed : 0);
      if (locs.physC) { gl.activeTexture(gl.TEXTURE19); gl.bindTexture(gl.TEXTURE_2D, g.CU || null); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(locs.physC, 19); } // v30.22c curl field (vertex only)
      if (locs.waterTurb) { const w = waterFromZsd(state.clarity ?? 22.3024); gl.uniform1f(locs.waterTurb, w.t); if (locs.waterSc) gl.uniform2f(locs.waterSc, w.sa, w.sb); }
      if (locs.foamLace) { gl.activeTexture(gl.TEXTURE17); gl.bindTexture(gl.TEXTURE_2D, laceTex()); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(locs.foamLace, 17); }
      if (state.fx && locs.foamT) gl.uniform1f(locs.foamT, state.fx.t);
      if (locs.physS) { gl.activeTexture(gl.TEXTURE18); gl.bindTexture(gl.TEXTURE_2D_ARRAY, g.STR || null); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(locs.physS, 18); }
      if (locs.strandsOn) gl.uniform1f(locs.strandsOn, g.STR ? 1 : 0);
      if (locs.fineWin) gl.uniform1f(locs.fineWin, g.fineOn ? g.fineWin : 0);
      if (locs.fineCam) { const c = globalThis.__oceanCam || [0, 0]; gl.uniform2f(locs.fineCam, c[0], c[1]); }
      if (locs.crestLift) gl.uniform1f(locs.crestLift, g.STR && state.fx && PHYS_Q.get("lift") !== "0" ? Math.min(0.8, Math.max(0.3, 0.032 * state.fx.speed)) : 0);
      if (locs.physK) gl.uniform1i(locs.physK, 6); // v30c: coverage shares unit 6 (the old flag field is no longer drawn)
      if (state.fx && locs.foamOff) { const dr = 0.03 * state.fx.speed + 0.25; gl.uniform2f(locs.foamOff, dr * Math.cos(state.fx.dir) * state.fx.t, dr * Math.sin(state.fx.dir) * state.fx.t); }
      gl.uniform1f(locs.fftLevels, fft.levels);
      gl.uniform1f(locs.fftL, fft.L);
      gl.uniform1f(locs.choppiness, fft.choppiness);
      gl.uniform1f(locs.pixAngle, fovyNow / canvas.height);
      if (locs.uCausPix) gl.uniform1f(locs.uCausPix, fovyNow / canvas.height / lodS);
      gl.uniform1f(locs.lodBias, lodBias / lodS);
      gl.uniform1f(locs.minLod, minLod);
      gl.uniform1f(locs.farHalve, farHalve);
      gl.uniform1f(locs.tileThin, tileThin);
      gl.uniform1f(locs.ringLodAdd, fftParams.has("ringlodadd") ? Number(fftParams.get("ringlodadd")) : 0);
      gl.uniform1f(locs.oneCopyFar, oneCopyFar);
      gl.uniform1f(locs.antiTile, antiTile);
      const count = Math.min(fft.explicitCount, 64);
      gl.uniform1i(locs.xCount, count);
      if (count > 0) {
        gl.uniform4fv(locs.x0, fft.explicit0.subarray(0, count * 4));
        gl.uniform4fv(locs.x1, fft.explicit1.subarray(0, count * 4));
      }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fftMesh.index);
      // v28 perf: only the chunks that can reach the screen (?nocull=1 draws all, for checks)
      const ranges = noCull ? [[0, fftMesh.count]] : visibleRanges(fftMesh.chunks, vpMat, 60, tileThin > 0.5 || frontToBack ? eye : null, tileThin > 0.5 ? TILE_THIN_D1 * lodS + 1 : Infinity, frontToBack);
      fftMesh.drawn = ranges.reduce((a, r) => a + r[1], 0);
      if (typeof window !== "undefined") window.__fftDrawn = [fftMesh.drawn / 3, fftMesh.count / 3];
      gl.uniform1f(locs.block, blockOn ? 1 : 0);
      if (blockOn) {
        // v29: floor and walls first (opaque), then the surface blended over the floor by its
        // see-through share (alpha written stays 1 so the canvas never shows the page through).
        if (blockMesh.key !== `${fft.N}/${fft.L}`) buildBlockMesh(fft.N, fft.L);
        gl.bindBuffer(gl.ARRAY_BUFFER, blockMesh.xz);
        gl.vertexAttribPointer(locs.xz, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, blockMesh.meta);
        gl.vertexAttribPointer(locs.meta, 4, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, blockMesh.index);
        // Everything the seat depends on: size, grid, depth, island, and the visual cut.
        // #42: a tide moves the bed the heads sit on (left out at 0, so the key is as it was)
        const reefTide = state.island && state.island.on ? currentIsland().tide || 0 : 0;
        const reefKey = `${fft.L}/${fft.N}/${rDepth}/${state.island && state.island.on ? 1 : 0}/${VISUAL_CUT}${reefTide ? `/t${reefTide}` : ""}`;
        // The reef's caustics read the same live surface as the sand: the FFT slopes (units 10, 11) and
        // the chop and fine patches (units 0, 1), all already bound for the sea draw.
        const bindClusterWaves = () => {
          const W = clusters.wave; if (!W) return;
          if (W.fftR1) gl.uniform1i(W.fftR1, 10); if (W.fftR2) gl.uniform1i(W.fftR2, 11);
          if (W.chopTex) gl.uniform1i(W.chopTex, 0); if (W.fineTex) gl.uniform1i(W.fineTex, 1);
          gl.uniform1f(W.fftL, fft.L); gl.uniform1i(W.physN, fft.N);
          gl.uniform1f(W.chopSize, state.chopPatch ? state.chopPatch.size : 1); gl.uniform1f(W.chopScale, CHOP_SCALE);
          gl.uniform1f(W.chopN, gpuChop ? state.chopPatch.n : chopTex.n); gl.uniform1f(W.chopOn, state.chopPatch && !chopOff ? 1 : 0);
          gl.uniform1f(W.fineSize, state.finePatch ? state.finePatch.size : 1); gl.uniform1f(W.fineScale, FINE_SCALE);
          gl.uniform1f(W.fineN, gpuFine ? state.finePatch.n : fineTex.n);
          gl.uniform1f(W.fineOn, state.finePatch && state.finePatch.modes && !chopOff && !fineOff ? 1 : 0);
          gl.uniform1f(W.uCausPix, fovyNow / canvas.height / lodS); gl.uniform3f(W.uEye, eye[0], eye[1], eye[2]);
        };
        if (clusters.program && clusters.key !== reefKey) buildClusters(fft.L, fft.N, rDepth, state.island && state.island.on);
        if (clusters.coral) coralLod(eye);
        gl.activeTexture(gl.TEXTURE14); gl.bindTexture(gl.TEXTURE_2D, clusters.tex); gl.activeTexture(gl.TEXTURE0);
        gl.uniform1i(locs.clusterTex, 14);
        if (sandArr && locs.sandArr) { gl.activeTexture(gl.TEXTURE0 + SAND_UNIT); gl.bindTexture(gl.TEXTURE_2D_ARRAY, sandArr.tex); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(locs.sandArr, SAND_UNIT); gl.uniform1f(locs.uSandOn, sandArr.ready ? 1 : 0); }
        gl.activeTexture(gl.TEXTURE21); gl.bindTexture(gl.TEXTURE_2D, seabedTex); gl.activeTexture(gl.TEXTURE0); gl.uniform1i(locs.seabedLut, 21);
        gl.uniform3f(locs.clusterGrid, clusters.grid[0], clusters.grid[1], clusters.program ? clusters.grid[2] : 0);
        if (webgl2 && !lightMaps) lightMaps = createLightMaps(gl);
        if (lightMaps && state.gpu) {
          if (!boatView) boatView = createBoatView(gl);
          if (globalThis.__oceanBuoy && !buoyView) buoyView = createBuoyView(gl);
          const tLight = performance.now();
          lightMaps.update({
            physA: state.gpu.A, physB: state.gpu.B, physN: fft.N, L: fft.L, depth: rDepth,
            sun: sunU, boatView, buoyView, boat: state.boat, buoy: globalThis.__oceanBuoy,
            clusters: clusters.program ? clusters : null,
            island: state.island && state.island.on ? useIsland(state.size || fft.L, state.depth) : null,
            bedS: state.size || fft.L,
            rip: ripEase.dir,
            bedRip: state.fx && state.fx.speed > 0.4 ? Math.min(1, (state.fx.speed - 0.4) / 2.6) : 0,
            camXZ: [camTarget[0] || 0, camTarget[2] || 0],
            camDist: camera.distance,
            foot: seaFoot(eye, camTarget, canvas.width / Math.max(1, canvas.height)),
            bisect: fftParams.get("bisect") === "off" ? 1 : fftParams.get("bisect") === "read1" ? 2 : fftParams.get("bisect") === "noshadow" ? 3 : 0,
            t: state.fx ? state.fx.t : 0,
            wind: state.fx ? state.fx.speed : 0,
            windDir: state.fx ? state.fx.dir : 0, // v32-caustics2 (#40): the caustic's ripple layer runs with the wind
            chopMss: state.chopPatch && state.roughness ? state.roughness.coarse : 0,
            gridMss: state.roughness ? state.roughness.grid || 0 : 0,
            // v32-caustics-wave (#36): the fine patch the wave caustic's rays are refracted through.
            // #64: the caustic's own copy of the fine patch (gpuSurface causFine: its clock follows the drawn size)
            fineTex: gpuFine ? (state.causFine && state.causFine.gpu ? state.causFine.gpu.slopeTex : gpuFine.slopeTex) : fineTex.tex,
            fine: [state.finePatch ? state.finePatch.size : 1, FINE_SCALE, gpuFine ? state.finePatch.n : fineTex.n, state.finePatch ? 1 : 0],
            fineMss: state.finePatch && state.roughness ? state.roughness.fine || 0 : 0,
          });
          lightMaps.clar = (state.clarity ?? 22.3) > 1 ? 22.3 / (state.clarity ?? 22.3) : 4;
          globalThis.__lightMaps = lightMaps;
          lightMaps.bindSea(program);
          globalThis.__lightCost.frameAt = performance.now() - tLight;
          // v32-realism3 (#37): the in-volume god rays, marched at low resolution into the light atlas' free
          // block (godRays.js), before anything of the main view is drawn.
          if (RAYS_ON && !godRays) godRays = createGodRays(gl, lightMaps.tex);
          if (godRays) timed("render:rays", SKIPPASS.includes("rays") ? () => {} : () => {
            const wz = waterFromZsd(state.clarity ?? 22.3024);
            const bbG = (0.0011 + 1.75 * (0.0035 + 0.012 * wz.t)) * wz.sb;
            const isl = state.island && state.island.on ? useIsland(state.size || fft.L, state.depth) : null;
            const sq = isl && Number.isFinite(isl.visSquash) ? Math.min(1, Math.max(0, isl.visSquash)) : 1;
            const sd = globalThis.__oceanShadeSun;
            godRays.render({
              vp: vpMat, eye, cw: canvas.width, ch: canvas.height, L: fft.L, N: fft.N, depth: rDepth,
              cutK: isl ? 1 + (VISUAL_CUT - 1) * sq : uw ? 1 : cutOf(state.depth), // #47: the island-off slice's drawn share (#78: true under the water)
              sun: sd && sd[1] > 0.02 ? sd : sunU, day: lightMaps.info.bisect > 0.5 && lightMaps.info.bisect < 1.5 ? 0 : lightMaps.info.day,
              kd: 1.15 * (0.06 + 0.05 * wz.t) * wz.sa + bbG, bb: bbG,
              fftR0: fft.R[0], fftR1: fft.R[1], fftR2: fft.R[2], chopTex: gpuChop ? gpuChop.slopeTex : chopTex.tex,
              chop: [state.chopPatch ? state.chopPatch.size : 1, CHOP_SCALE, gpuChop ? state.chopPatch.n : chopTex.n, state.chopPatch && !chopOff ? 1 : 0],
              chopMss: state.chopPatch && state.roughness ? state.roughness.coarse : 0,
              // #64: the floor caustic's murk and C3 roughness, as lightMaps.bindSea / v23hooks set them for the sea
              clarK: 22.3024 / Math.min(40, Math.max(3, state.clarity ?? 22.3024)), causRough: lightMaps.causRough(),
              island: isl, islandC: isl ? [state.island.cx, state.island.cz] : null,
              t: state.fx ? state.fx.t : 0, // #73: the touch ripples' clock, as v23hooks gives the sea
              under: uw ? uw.h : null, // #76: the eye is in the water: march from the eye
              fov: fpv && fpv.free ? fovyNow : undefined, // #75 (other cameras: the 45 degrees as before)
            });
            gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, canvas.width, canvas.height);
            gl.enable(gl.DEPTH_TEST); gl.useProgram(program); if (vao) gl.bindVertexArray(vao);
            godRays.bindSea(program);
            globalThis.__oceanRaysBind = (p) => godRays.bindSea(p); // 34.33: boatView, for the hull from under the water
          });
        }
        // The caustic pass binds the height field on units 0 and 1. The chop
        // patches live there. Put them back before the floor, the walls and
        // the surface. This is the same call for island on and island off.
        // On a flat sea the height field is (0, 0, 0, 1); read as a patch it
        // is a constant slope, and the patch's phase turn paints that into
        // the pale islands.
        const bindChop = () => {
          gl.activeTexture(gl.TEXTURE0);
          gl.bindTexture(gl.TEXTURE_2D, gpuChop ? gpuChop.slopeTex : chopTex.tex);
          gl.uniform1i(locs.chopTex, 0);
          gl.activeTexture(gl.TEXTURE1);
          gl.bindTexture(gl.TEXTURE_2D, gpuFine ? gpuFine.slopeTex : fineTex.tex);
          gl.uniform1i(locs.fineTex, 1);
          gl.activeTexture(gl.TEXTURE0);
        };
        bindChop();
        // v30.5 scene pass: floor + rocks/corals as bare albedo (+ rock height in alpha) into sceneTex,
        // read by the surface at its refracted ray's hit point.
        timed("render:scene", SKIPPASS.includes("scene") ? () => {} : () => {
          const w = canvas.width, h = canvas.height;
          if (!scene.fb || scene.w !== w || scene.h !== h) {
            if (scene.fb) { gl.deleteFramebuffer(scene.fb); gl.deleteTexture(scene.tex); gl.deleteRenderbuffer(scene.rb); }
            // Unit 16, not 0. Creating the target on the active unit replaced
            // the chop patch, and the next draws sampled the scene colour as a slope.
            gl.activeTexture(gl.TEXTURE16);
            scene.tex = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D, scene.tex);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, w, h);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.activeTexture(gl.TEXTURE0);
            scene.rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, scene.rb); gl.renderbufferStorage(gl.RENDERBUFFER, sceneDepthFormat(gl), w, h);
            scene.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, scene.tex, 0);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, scene.rb);
            scene.w = w; scene.h = h;
          }
          gl.bindFramebuffer(gl.FRAMEBUFFER, scene.fb);
          gl.viewport(0, 0, w, h);
          // Black, not pale sand. A miss must not read as a sand albedo.
          gl.clearColor(0.0, 0.0, 0.0, 0.0); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
          const blendWas = gl.isEnabled(gl.BLEND); gl.disable(gl.BLEND); // v30.6 fix: raw albedo has alpha 0 (rock height); blending dropped the floor
          gl.uniform1f(locs.sfRaw, 1);
          // The sea shader samples sceneTex. Binding that unit to null makes
          // the floor draw illegal, so the pass stayed black and the water
          // never saw the caustic-lit sand. A 1x1 stand-in keeps the draw
          // legal without sampling the texture we are writing.
          gl.activeTexture(gl.TEXTURE16); gl.bindTexture(gl.TEXTURE_2D, islandDummy()); gl.activeTexture(gl.TEXTURE0);
          gl.enable(gl.POLYGON_OFFSET_FILL);
          polyOffset(gl, 1.5, 2.0);
          if (vao) gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, blockMesh.index);
          gl.drawElements(gl.TRIANGLES, blockMesh.count - blockMesh.wallCount, gl.UNSIGNED_INT, blockMesh.wallCount * 4);
          if (glDebug()) globalThis.__sceneErr = gl.getError();
          gl.disable(gl.POLYGON_OFFSET_FILL);
          if (clusters.program && clusters.count > 0) {
            gl.useProgram(clusters.program);
            gl.uniformMatrix4fv(clusters.viewProj, false, vpMat); gl.uniform1f(clusters.depth, rDepth); gl.uniform1f(clusters.seatK, uw && !islandView ? 1 / cutOf(state.depth) : 1); setBedOnly(gl, clusters.program, state.size); bindClusterLight(); bindClusterWaves(); gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, seabedTex);
            gl.uniform1i(clusters.lutLoc, 15); gl.uniform1f(clusters.raw, 1);
            drawClusterParts(eye);
            gl.uniform1f(clusters.raw, 0);
            gl.bindVertexArray(vao); gl.useProgram(program);
            if (coastTex) { gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, coastTex); gl.activeTexture(gl.TEXTURE0); }
          }
          gl.uniform1f(locs.sfRaw, 0); if (blendWas) gl.enable(gl.BLEND);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null); gl.viewport(0, 0, w, h);
          gl.clearColor(1, 1, 1, 1);
          gl.activeTexture(gl.TEXTURE16); gl.bindTexture(gl.TEXTURE_2D, scene.tex); gl.activeTexture(gl.TEXTURE0);
          gl.uniform1i(locs.sceneTex, 16); gl.uniform1f(locs.sceneOn, 1);
          bindChop();
        });
        // v29.1 fix4: opaque floor first (the wall quads are the first 6P indices, the floor fan after)
        // 0.10 (perf): the sea is opaque (alpha 1; the see-through is the scene pass, read in its shader), so the floor, the
        // coral and the walls drawn here only show through the box's outer side walls. With the eye in the air (10 m up and
        // more) and inside the box's footprint no outer face can be seen: every one of their pixels is overdrawn by the sea,
        // so they are not drawn (the scene pass, which the sea refracts through, still is). ?perf10=old draws them always.
        // #130: with a hard 10 m line (and the footprint edge) a tiny camera move flipped the floor, coral and walls in and
        // out. The gate now has hysteresis: hidden from 11 m up and 4 m inside the edge, shown again under 9 m or within 1 m.
        const insideBox = (m) => Math.abs(eye[0]) < 0.5 * fft.L - m && Math.abs(eye[2]) < 0.5 * fft.L - m;
        let hideFloor;
        if (GREYFIX_OLD) hideFloor = !PERF10_OLD && !uw && eye[1] > 10 && insideBox(1);
        else if (PERF10_OLD || uw) hideFloor = false;
        else if (floorHidden) hideFloor = eye[1] > 9 && insideBox(1);
        else hideFloor = eye[1] > 11 && insideBox(4);
        floorHidden = hideFloor;
        globalThis.__oceanFloorHidden = hideFloor;
        // #130: the floor grid drawn here sits lower in the swash band than the scene pass's (fftView, uFloorMain). Only
        // with the eye in the air, where the sea in front of it is opaque: from under the water the shallow floor is
        // seen directly, and stays where it was.
        gl.uniform2f(locs.uFloorMain, GREYFIX_OLD || uw ? 0 : 1, FLOOR_LIFT);
        if (!hideFloor) timed("render:block", SKIPPASS.includes("block") ? () => {} : () => {
          gl.enable(gl.POLYGON_OFFSET_FILL);
          polyOffset(gl, 1.5, 2.0);
          if (vao) gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, blockMesh.index);
          gl.drawElements(gl.TRIANGLES, blockMesh.count - blockMesh.wallCount, gl.UNSIGNED_INT, blockMesh.wallCount * 4);
          gl.disable(gl.POLYGON_OFFSET_FILL);
        });
        // #130: coral is drawn whenever the eye is above the water, whatever the floor gate: the opaque sea overdraws the
        // submerged heads, and the ones standing out of the water no longer pop in and out with the gate. (Under the
        // water the gate is never shut.) ?greyfix=old gates them with the floor again.
        if (clusters.program && clusters.count > 0 && !(GREYFIX_OLD && hideFloor)) {
          timed("render:clusters", SKIPPASS.includes("clusters") ? () => {} : () => {
            gl.useProgram(clusters.program);
            gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, seabedTex);
            gl.uniformMatrix4fv(clusters.viewProj, false, vpMat); gl.uniform1f(clusters.depth, rDepth); gl.uniform1f(clusters.seatK, uw && !islandView ? 1 / cutOf(state.depth) : 1); setBedOnly(gl, clusters.program, state.size); bindClusterLight(); bindClusterWaves(); gl.uniform1i(clusters.lutLoc, 15);
            if (uwR) uwR.set(clusters.program, uw);
            if (godRays) godRays.bindSea(clusters.program); // #78 addendum: the shafts in front of a head seen from under the water
            drawClusterParts(eye);
            gl.bindVertexArray(vao); gl.useProgram(program);
            if (coastTex) { gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, coastTex); gl.activeTexture(gl.TEXTURE0); }
          });
        }
        // v29.1 fix4: walls after the floor and coral. Inner faces (front-facing, seen through the top)
        // opaque; outer faces (back-facing by the perimeter winding) blended over the real floor + coral.
        if (!uw && !hideFloor) timed("render:walls", SKIPPASS.includes("walls") ? () => {} : () => { // #76: not from inside the water (no glowing box round the eye)
          gl.enable(gl.CULL_FACE); gl.cullFace(gl.BACK);
          gl.drawElements(gl.TRIANGLES, blockMesh.wallCount, gl.UNSIGNED_INT, 0);
          gl.cullFace(gl.FRONT); gl.enable(gl.BLEND);
          gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
          gl.drawElements(gl.TRIANGLES, blockMesh.wallCount, gl.UNSIGNED_INT, 0);
          gl.disable(gl.BLEND); gl.cullFace(gl.BACK); gl.disable(gl.CULL_FACE);
        });
        gl.uniform2f(locs.uFloorMain, 0, 0);
        // 0.13.1 #139: the land, a static mesh on the bed, before the sea (which is water only over it); pushed back a
        // little so a thin sheet of water over it wins the depth test. From under the water: not drawn (#135).
        const landOn = !!(landMesh && landMesh.count > 0 && !uw && state.island && state.island.on);
        if (locs.uLandOn) gl.uniform1f(locs.uLandOn, landOn ? 1 : 0);
        if (landOn) timed("render:land", SKIPPASS.includes("land") ? () => {} : () => {
          if (vao) gl.bindVertexArray(vao);
          gl.bindBuffer(gl.ARRAY_BUFFER, landMesh.xz);
          gl.vertexAttribPointer(locs.xz, 2, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ARRAY_BUFFER, landMesh.meta);
          gl.vertexAttribPointer(locs.meta, 4, gl.FLOAT, false, 0, 0);
          gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, landMesh.index);
          gl.enable(gl.POLYGON_OFFSET_FILL);
          polyOffset(gl, 1.0, 1.0);
          gl.drawElements(gl.TRIANGLES, landMesh.count, gl.UNSIGNED_INT, 0);
          gl.disable(gl.POLYGON_OFFSET_FILL);
        });
        gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.xz);
        gl.vertexAttribPointer(locs.xz, 2, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ARRAY_BUFFER, fftMesh.meta);
        gl.vertexAttribPointer(locs.meta, 4, gl.FLOAT, false, 0, 0);
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, fftMesh.index);
        if (floorDebug) return;
        // Clusters and the scene target touch texture units. The surface
        // samples the chop patches, island on or off, so bind them again
        // immediately before that draw.
        bindChop();
        gl.enable(gl.BLEND);
        gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
      }
      // #58 dry hull: the ship's inside, dark and in the depth buffer, before the water (boatView.drawMask)
      // 34.33: not from under the water (the hull hides the inside from below; its near-black edge showed as a black seam)
      if (state.boat && webgl2 && !uw && boatView && boatView.drawMask(state.boat, vpMat)) { gl.bindVertexArray(vao); gl.useProgram(program); }
      timed("render:fftMesh", SKIPPASS.includes("fftMesh") ? () => {} : () => { for (const [first, count] of ranges) gl.drawElements(gl.TRIANGLES, count, gl.UNSIGNED_INT, first * 4); });
      // #131 ?flip=1: the FLIP boxes' overhangs (lip, barrel roof, detached sheets), through the sea's own program
      if (globalThis.__flipSeaDraw) timed("render:flipsea", () => { globalThis.__flipSeaDraw(gl, program, locs.xz, locs.meta); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (spray && state.fx) /* v30.19: Break Flags only adds outlines */ timed("render:spray", () => { spray.draw(state, g, fft, vpMat, eye, fovyNow / canvas.height, uwR ? (p) => uwR.set(p, uw) : null); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (lip && state.fx) timed("render:lip", () => { lip.draw(state, g, fft, vpMat, eye); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (rockSheet && lipView.ready && state.rock) timed("render:rocksheet", () => { rockSheet.draw(state.rock, lipView.texture, vpMat, eye, sunU, state.time || 0); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (lipView && lipView.ready && !globalThis.__hideLip) timed("render:lip", () => { lipView.draw(vpMat, eye, sunU, lipCell(state), state.time || 0); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (globalThis.__flipDraw) timed("render:flip", () => { globalThis.__flipDraw(gl, vpMat, eye, sunU, fovyNow / canvas.height); gl.bindVertexArray(vao); gl.useProgram(program); }); // #131 ?flip=1: the FLIP boxes' spray (and the debug particles)
      if (rockView && lipView.ready && state.rock) timed("render:rock", () => { const ws = state.fx && Number.isFinite(state.fx.speed) ? state.fx.speed : 0, wd = state.fx && Number.isFinite(state.fx.dir) ? state.fx.dir : 0; rockView.draw(lipView.texture, vpMat, eye, sunU, [ws * Math.cos(wd), ws * Math.sin(wd)], state.rock.t.T); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (breakDbg && state.breakers) { breakDbg.draw(state.breakers, vpMat, eye, fovyNow / canvas.height, state.rock || null); gl.bindVertexArray(vao); gl.useProgram(program); }
      if (curlSheet && state.fx) timed("render:curl", () => { curlSheet.draw(state, g, fft, vpMat, eye, sunU, blockOn); gl.bindVertexArray(vao); gl.useProgram(program); });
      if (state.boat && webgl2) { if (!boatView) boatView = createBoatView(gl); boatView.draw(state.boat, vpMat, sunU, state.fx || null, eye); gl.bindVertexArray(vao); gl.useProgram(program); }
      if (globalThis.__oceanBuoy && webgl2) { if (!buoyView) buoyView = createBuoyView(gl); buoyView.draw(globalThis.__oceanBuoy, vpMat, sunU); gl.bindVertexArray(vao); gl.useProgram(program); } // v30.21
      // #76 the marine snow round the eye, then the waterline's meniscus over everything
      if (uw && vpInv) { uwR.snow(uw, vpMat, canvas.height / (2 * Math.tan(fovyNow / 2))); uwR.meniscus(uw, vpInv, fovyNow / canvas.height); gl.bindVertexArray(vao); gl.useProgram(program); }
      if (edgeCheck && blockOn) { gl.disable(gl.BLEND); edgeCheckRun(fft.L); }
      gl.disable(gl.BLEND);
      // The shallow-water step renders into this atlas. Leave it unbound so
      // that pass is not a feedback loop on unit 15.
      if (coastTex) { gl.activeTexture(gl.TEXTURE15); gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0); }
      sampleBackdrop();
      return;
    }
    if (fromTextures) {
      const g = state.gpu;
      [["physA", g.A], ["physB", g.B], ["physL", g.L], ["physF", g.F], ["physG", g.G]].forEach(([name, tex], i) => {
        gl.activeTexture(gl.TEXTURE2 + i);
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.uniform1i(locs[name], 2 + i);
      });
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(locs.physN, g.n);
      if (locs.dayTint) { const d = globalThis.__oceanDay; gl.uniform3f(locs.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
      gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
      return;
    }
    stream(locs.height, buffers.height, state.heights, 1);
    stream(locs.normal, buffers.normal, state.normals, 3);
    stream(locs.shift, buffers.shift, state.shifts, 2);
    stream(locs.broken, buffers.broken, state.breaks, 1);
    stream(locs.lip, buffers.lip, state.lips, 1);
    // The shader takes the grade foam was laid with and its fade separately.
    stream(locs.foam, buffers.foam, state.foamGrade, 1);
    stream(locs.flag, buffers.flag, state.flags, 1);
    stream(locs.recent, buffers.recent, state.recent, 1);
    stream(locs.fade, buffers.fade, state.foamFade, 1);
    stream(locs.age, buffers.age, state.foamAge, 1);
    stream(locs.ahead, buffers.ahead, state.ahead, 1);
    stream(locs.run, buffers.run, state.runs, 1);
    stream(locs.thin, buffers.thin, state.thins, 1);
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, buffers.index);
    gl.drawElements(gl.TRIANGLES, indexCount, gl.UNSIGNED_INT, 0);
  }

  // The sun: the standard one (24.8 degrees up), or with ?sun=low a review sun at the same
  // azimuth only 10 degrees up, for judging ripple relief under low raking light.
  const lowSun = typeof location !== "undefined" && /[?&]sun=low\b/.test(location.search);
  const sun = lowSun ? [0.947, 0.174, 0.267] : [0.78, 0.38, 0.22];
  // ?chop=0 in the address turns the fine chop off, for side-by-side comparison only.
  const chopOff = typeof location !== "undefined" && /[?&]chop=0\b/.test(location.search);
  // #74 light air: chopOn and fineOn are also how far each ripple patch reaches (1 = their usual fades,
  // 160-320 m and 20-40 m). When the patches carry most of the sea (1-2 m/s: the whole wind sea is
  // shorter than the grid holds), the first reaches up to 2.5 x as far (400-800 m) and the finer as far
  // as the first usually does (x8, 160-320 m), so the short waves show across the sea instead of a
  // mirror; the mips still average away what a pixel cannot hold. Under a 5% share (every wind from
  // about 4 m/s up) both are exactly 1, as before. The caustic reads min(chopOn, 1) (light.js).
  // ?subgrid=old: always 1.
  const subgridOld = typeof location !== "undefined" && /[?&]subgrid=old\b/.test(location.search);
  function patchReach(state) {
    if (subgridOld) return { chop: 1, fine: 1 };
    let total = 0, chopV = 0, fineV = 0;
    for (const b of state.bands || []) total += (b.significantHeight / 4) ** 2;
    if (state.chopPatch && state.chopPatch.modes) chopV = (state.chopPatch.significantHeight / 4) ** 2;
    if (state.finePatch && state.finePatch.modes) fineV = (state.finePatch.significantHeight / 4) ** 2;
    total += chopV + fineV;
    const ramp = (share) => { const t = Math.min(1, Math.max(0, (share - 0.05) / 0.55)); return t * t * (3 - 2 * t); };
    return total > 0 ? { chop: 1 + 1.5 * ramp((chopV + fineV) / total), fine: 1 + 7 * ramp(fineV / total) } : { chop: 1, fine: 1 };
  }
  // ?fine=0 turns only the finer patch off, likewise for comparison only.
  const fineOff = typeof location !== "undefined" && /[?&]fine=0\b/.test(location.search);

  function cameraHeight() {
    return lastPick.eye ? lastPick.eye[1] : Math.sin(camera.pitch) * camera.distance; // v33 metres
  }

  return { draw, cameraHeight, gl, webgl2 };
}

// v30b spray: GPU points thrown from breaking crests. Stateless: point i lives a 0.7-1.5 s cycle;
// each cycle it picks a random physics cell, and only cells breaking now (break flag, or flagged
// foam) launch it: up 2-6 m/s and downwind, under gravity, fading as it falls. The share of
// points in use climbs with the wind (none below 8 m/s, all at 25). ?spray=0 turns it off.
const SPRAY_SHARE = Number(SEA_PARAMS.get("sprayshare") ?? 1);
const SPRAY_LAND = SEA_PARAMS.get("sland") !== "0";
const SPRAY_N = Number(SEA_PARAMS.get("sprayn") ?? 3072); // v30.19 mist: was 24576 chunky points
// v30.17 visible crash: a plunging lip sheet over the heightfield. Each riding (active) strand segment
// is the crest line of a breaker; from it a thin sheet is thrown forward along the wind and curls down
// onto the face (a parabola: ~0.07 U m forward, falling ~0.05 U m), translucent turquoise at the root
// (light through the thin sheet), aerated white toward the tip. It grows over the first 0.6 s of the
// break and falls/fades as the chain stops riding. The fresh whitecap trail (strand G) and its bubble
// plume, already laid along the crest, are where it lands and trail behind.
function createLip(gl) {
  // v30.17b: driven by the breaking detector on the physics grid (physL: x breaks, y lips), every
  // 2nd cell: where the crest is breaking, a lip segment ~2 cells long along the crest is thrown
  // forward along the wind and curls down. Strength follows the detector, so it grows and fades
  // with the break itself (no dependence on riding strand chains; starburst fix untouched).
  const CURL = SEA_PARAMS.get("curl") === "lip"; // v30.22b: the lip-sheet curl is replaced by the mesh curl (fftView); ?curl=lip for the old one. v30.22: pre-made curl on the biggest breakers (?curl=0 off)
  const SUB = CURL ? 8 : 4, STRIDE = 2;
  const CURL_K = Number(SEA_PARAMS.get("curlk") ?? 0.2); // crest height / Hs(PM) where curls start (tuned on the box)
  const vs = `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D physA; uniform highp sampler2D physL;
uniform int physN; uniform float fftL, uU, uT; uniform vec2 uDir; uniform mat4 viewProj; uniform vec3 eye;
out float vS; out float vA; out vec3 vW; out vec3 vN; out float vCurl;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
vec3 at(ivec2 c, float sp) { c = (c % physN + physN) % physN; vec4 a = texelFetch(physA, c, 0);
  vec2 xz = (vec2(c) + 0.5) * sp - 0.5 * fftL + a.yz; return vec3(xz.x, a.x, xz.y); }
void main() {
  int v = gl_VertexID % 6, q = gl_VertexID / 6; int sub = q % ${SUB}, cell = q / ${SUB};
  int nS = physN / ${STRIDE};
  ivec2 c = ivec2(cell % nS, cell / nS) * ${STRIDE};
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCurl = 0.0; vA = 0.0; vS = 0.0; vW = vec3(0.0); vN = vec3(0.0, 1.0, 0.0);
  // v30.19 lip SHEET: one connected ribbon along the breaking stretch of the crest. Only crest-line cells
  // (height max along the wind within 2 cells) carry it; each segment joins this crest cell to the next
  // one along the crest, and every vertex takes its shape from its OWN cell's break strength (no
  // per-segment random), so neighbouring segments share edges and the sheet tapers to nothing where the
  // break ends. Deep water mostly spills: a short throw (~0.02-0.045 U m) that curls down onto the face.
  float sp = fftL / float(physN);
  vec2 cr = vec2(-uDir.y, uDir.x);
  ivec2 o = ivec2(round(cr * float(${STRIDE})));
  ivec2 wv = ivec2(round(uDir)); if (wv == ivec2(0)) wv = ivec2(1, 0);
  #define HAT(q) texelFetch(physA, ((q) % physN + physN) % physN, 0).x
  float hc = HAT(c);
  if (hc <= 0.0 || hc < HAT(c + wv) || hc < HAT(c - wv) || hc < HAT(c + 2 * wv) || hc < HAT(c - 2 * wv)) return; // crest line only
  int side = (v == 1 || v == 2 || v == 4) ? 1 : 0; int up = (v == 2 || v == 4 || v == 5) ? 1 : 0;
  float s = float(sub + up) / float(${SUB});
  ivec2 ce = side == 0 ? c : c + o;
  vec4 l = texelFetch(physL, (ce % physN + physN) % physN, 0);
  float brk = clamp(max(4.0 * l.x, l.y), 0.0, 1.0);
  float g = smoothstep(0.35, 0.8, brk);
  vec4 l0 = texelFetch(physL, c, 0); if (max(4.0 * l0.x, l0.y) < 0.35) return;
  vec3 P0 = at(ce, sp);
  vec3 fw = vec3(uDir.x, 0.0, uDir.y);
  P0 += fw * min(0.35 * max(P0.y, 0.0), 1.2 * sp) * smoothstep(0.1, 0.6, brk);   // starts on the leaned crest (same lean as the mesh)
  float Hc = max(P0.y, 0.0); float Lf = min((0.25 + 0.35 * g) * g * Hc, 0.045 * uU), Hf = min(0.3 * g * Hc, 0.03 * uU); // v30.19: sheet size follows the breaker (crest height), small waves -> tiny spill
  vec3 P = P0 + vec3(0.0, 0.05, 0.0) + fw * Lf * s + vec3(0.0, Hf * (0.6 * s - 1.6 * s * s), 0.0);
  vec3 T = fw * Lf + vec3(0.0, Hf * (0.6 - 3.2 * s), 0.0);
#define CURL_K0 ${(CURL_K).toFixed(3)}
#define CURL_K1 ${(CURL_K * 1.3).toFixed(3)}
#if ${CURL ? 1 : 0}
  // v30.22 pre-made plunging curl (Michael): only the biggest breakers. Gate: the crest stands above
  // CURL_K x the wind's significant height (PM: Hs ~ 0.0246 U^2, so the bar rises with wind and small
  // waves never curl), the break is strong, U >= 11 m/s, and ~half of such crests (per-crest hash).
  // Each crest (cells grouped 8 along the crest x 6 along the wind, so a crest's segments share one
  // timing) runs its own 1.2-2.0 s cycle: rise -> pitch forward -> fold over the trough -> land and fade;
  // the landing area is where the existing lip foam spawns. Size 0.75-1.3x per crest.
  {
    float HsW = 0.0246 * uU * uU;
    vec2 cid = floor(vec2(dot(vec2(c), cr), dot(vec2(c), vec2(wv))) / vec2(8.0, 6.0));
    float r1 = h21(cid), r2 = h21(cid + 17.3), r3 = h21(cid + 41.7);
    float Hcen = max(at(c, sp).y, 0.0);
    float big = smoothstep(CURL_K0 * HsW, CURL_K1 * HsW, Hcen) * smoothstep(10.5, 12.5, uU) * step(r1, 0.55) * smoothstep(0.5, 0.85, max(4.0 * l0.x, l0.y));
    if (big > 0.0) {
      float per = mix(1.2, 2.0, r2); float ph = fract(uT / per + r3);           // 0..1 through one curl
      float sz = mix(0.75, 1.3, r1 / 0.55) * big;
      float Rr = 0.8 * Hc * sz;                                                  // curl radius ~ crest height
      float th = mix(0.25, 3.6, smoothstep(0.0, 0.8, ph));                       // rise (small) -> pitch -> fold past vertical-down
      float a = s * th;
      vec3 Pc = P0 + vec3(0.0, 0.05, 0.0) + fw * (Rr * (1.0 - cos(a)) + 0.35 * Rr * s) + vec3(0.0, Rr * sin(a), 0.0);
      Pc.y -= smoothstep(0.55, 1.0, ph) * s * s * 1.1 * Hc * sz;                 // the lip falls onto the trough
      vec3 Tc = fw * (Rr * th * sin(a) + 0.35 * Rr) + vec3(0.0, Rr * th * cos(a) - 2.2 * smoothstep(0.55, 1.0, ph) * s * Hc * sz, 0.0);
      float land = 1.0 - smoothstep(0.85, 1.0, ph);                              // collapse: fades as it lands (foam takes over)
      P = mix(P, Pc, big); T = normalize(mix(T, Tc, big)); g = mix(g, g * land, big) + 0.0 * land;
      g = max(g, big * land * 0.9); vCurl = big;
    }
  }
#endif
  vec3 B = vec3(cr.x, 0.0, cr.y);
  vN = normalize(cross(B, T)); if (vN.y < 0.0) vN = -vN;
  vW = P; vS = s; vA = g;
  gl_Position = viewProj * vec4(P, 1.0);
}`;
  const fs = `#version 300 es
precision highp float;
uniform vec3 eye;
in float vS; in float vA; in vec3 vW; in vec3 vN; in float vCurl; out vec4 o;
float hn(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
void main() {
  if (vA <= 0.0) discard;
  float br = hn(floor(vW.xz * 3.0));
  float tipA = 1.0 - smoothstep(0.7, 1.0, vS) * (0.6 + 0.4 * br);  // v30.19: the tip thins out softly (no blobs)
  vec3 L = normalize(vec3(0.4, 0.8, 0.3)); vec3 V = normalize(eye - vW);
  float sun = 0.55 + 0.45 * clamp(dot(vN, L), 0.0, 1.0);
  vec3 turq = vec3(0.30, 0.78, 0.74), white = vec3(0.93, 0.97, 0.98);
  vec3 col = mix(turq, white, smoothstep(0.35, 0.9, vS) * smoothstep(0.2, 0.7, vA)) * sun;   // turquoise sheet, white where thin/broken
  col += vec3(0.05, 0.18, 0.15) * pow(max(dot(V, -L), 0.0), 3.0) * (1.0 - vS);   // light through the thin root
  o = vec4(col, vA * tipA * mix(0.35, 0.75, smoothstep(0.1, 0.7, vS)));
  if (${SEA_PARAMS.get("curldbg") === "1" ? 1 : 0} == 1 && vCurl > 0.0) o = vec4(1.0, 0.0, 0.0, 1.0);
  if (${SEA_PARAMS.get("curldbg") === "2" ? 1 : 0} == 1) o = vCurl > 0.0 ? vec4(1.0, 0.0, 0.0, 1.0) : vec4(0.0, 1.0, 0.0, 1.0);
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("lip compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("lip link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const n of ["physA", "physL", "physN", "fftL", "uU", "uT", "uDir", "viewProj", "eye"]) U[n] = gl.getUniformLocation(prog, n);
  const vao = gl.createVertexArray();
  return {
    draw(state, g, fft, vp, eye) {
      if (state.fx.speed < 9) return;
      gl.useProgram(prog); gl.bindVertexArray(vao);
      gl.activeTexture(gl.TEXTURE0 + 2); gl.bindTexture(gl.TEXTURE_2D, g.A); gl.uniform1i(U.physA, 2);
      gl.activeTexture(gl.TEXTURE0 + 4); gl.bindTexture(gl.TEXTURE_2D, g.L); gl.uniform1i(U.physL, 4);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(U.physN, fft.N); gl.uniform1f(U.fftL, fft.L); gl.uniform1f(U.uU, state.fx.speed); if (U.uT) gl.uniform1f(U.uT, state.fx.t || 0);
      gl.uniform2f(U.uDir, Math.cos(state.fx.dir), Math.sin(state.fx.dir)); gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.eye, eye[0], eye[1], eye[2]);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.disable(gl.CULL_FACE); if (SEA_PARAMS.get("lipdbg") === "1") gl.disable(gl.DEPTH_TEST);
      const n = (fft.N / STRIDE) * (fft.N / STRIDE);
      gl.drawArrays(gl.TRIANGLES, 0, n * SUB * 6);
      gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST);
    },
  };
}
// v30.22c plunging curl (Michael: "realistic curls"): a finely tessellated sheet along each curling
// crest, driven by the physics curl field (gpuSurface CURL_*). One instance per (column across travel,
// curling crest in that column); each joins its crest point to the next column's crest, so one breaker
// is one continuous lip. The profile (curlAt) throws forward from the crest top and comes down over
// the trough as the break ages, then slumps into whitewater. Outer side: water that thins to lighter
// turquoise toward the tip; inner side (under the lip): a smooth dark-turquoise gradient; the leading
// edge is whitewater. ?curl=0 off, ?curldbg=4 paints the sheets red.
function createCurl(gl) {
  const SUB = 16, SLOTS = CURL_SLOTS;
  const vs = `#version 300 es
precision highp float; precision highp int;
uniform highp sampler2D physA; uniform highp sampler2D physL; uniform highp sampler2D curlF; uniform highp sampler2D curlList;
uniform int physN; uniform float fftL; uniform int uAxisX; uniform ivec2 uAx; uniform vec2 uDir; uniform mat4 viewProj; uniform float uBlock; uniform float uCurlX;
out float vS; out float vAmp; out float vPh; out vec3 vW; out vec3 vN; out float vU; out float vH; out float vClear; out float vOpen; flat out vec3 vDbg;
${CURL_SHAPE_GLSL}
ivec2 wrapc(ivec2 c) { return (c % physN + physN) % physN; }
ivec2 cellOf(int u, int v) { return uAxisX == 1 ? ivec2(v, u) : ivec2(u, v); }
vec2 wallShift(vec2 p0, vec2 shift) { // the block's wall taper of the horizontal shift, exactly as the sea mesh (fftView v29.1 fix5)
  if (uBlock < 0.5) return shift;
  float half_ = 0.5 * fftL, band = 0.6 * half_, lim = 0.03 * half_;
  vec2 wN = smoothstep(vec2(0.0), vec2(band), half_ - abs(p0));
  float kx = min(1.0, lim / max(abs(shift.x), 1e-4)), kz = min(1.0, lim / max(abs(shift.y), 1e-4));
  shift.x *= wN.x * mix(kx, 1.0, wN.y); shift.y *= wN.y * mix(kz, 1.0, wN.x);
  return shift;
}
float surfH(vec2 xz, float sp) { // sea height under a world point (one fixed-point step for the chop shift, bilinear)
  vec2 g = (xz + 0.5 * fftL) / sp;
  vec2 sh = wallShift(xz, texelFetch(physA, wrapc(ivec2(floor(g + 0.5))), 0).yz);
  g = (xz - sh + 0.5 * fftL) / sp;
  ivec2 i = ivec2(floor(g)); vec2 f = g - floor(g);
  float h00 = texelFetch(physA, wrapc(i), 0).x, h10 = texelFetch(physA, wrapc(i + ivec2(1, 0)), 0).x;
  float h01 = texelFetch(physA, wrapc(i + ivec2(0, 1)), 0).x, h11 = texelFetch(physA, wrapc(i + ivec2(1, 1)), 0).x;
  return mix(mix(h00, h10, f.x), mix(h01, h11, f.x), f.y);
}
vec3 crestPos(ivec2 c, float sub, float sp) {
  { float k = floor(sub + 0.5); c += int(k) * uAx; sub -= k; } // smoothed crest offset may reach past the neighbour cell
  vec4 a0 = texelFetch(physA, wrapc(c), 0), am = texelFetch(physA, wrapc(c - uAx), 0), ap = texelFetch(physA, wrapc(c + uAx), 0);
  float hpk = a0.x - 0.25 * (am.x - ap.x) * sub;
  vec2 shift = sub >= 0.0 ? mix(a0.yz, ap.yz, sub) : mix(a0.yz, am.yz, -sub);
  vec2 p0 = (vec2(c) + sub * vec2(uAx)) * sp - 0.5 * fftL;
  shift = wallShift(p0, shift);
  vec2 xz = p0 + shift;
  vec4 l = texelFetch(physL, wrapc(c), 0);
  float lean = smoothstep(0.1, 0.6, clamp(max(4.0 * l.x, l.y), 0.0, 1.0));   // same lean as the sea mesh
  xz += uDir * lean * min(0.35 * max(hpk, 0.0), 1.2 * sp);
  return vec3(xz.x, hpk + 0.08 * lean * max(hpk, 0.0), xz.y);
}
void main() {
  int j = gl_VertexID / 2, side = gl_VertexID % 2;
  int k = gl_InstanceID % ${SLOTS}, u = gl_InstanceID / ${SLOTS};
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vS = 0.0; vAmp = 0.0; vPh = 0.0; vW = vec3(0.0); vN = vec3(0.0, 1.0, 0.0); vU = 0.0; vH = 1.0; vClear = 1.0; vOpen = 0.0; vDbg = vec3(0.0);
  float vf = texelFetch(curlList, ivec2(k, u), 0).x;
  if (vf < 0.0) return;
  if (uBlock > 0.5 && u >= physN - 1) return;
  float sp = fftL / float(physN);
  int v = int(vf);
  ivec2 c0 = cellOf(u, v);
  vec4 f0 = texelFetch(curlF, c0, 0);
  ivec2 c1 = c0; vec4 f1 = f0; bool found = false;
  int du = 1;
  for (int e = 1; e <= 2 && !found; e += 1) { // the next column's crest; across a one-column gap, the one after
    if (uBlock > 0.5 && u + e > physN - 1) break;
    for (int d = 0; d < 11; d += 1) { // +-5 cells: an oblique crest line steps more than 3 cells per column
      int dd = (d + 1) / 2 * (d % 2 == 1 ? 1 : -1);
      ivec2 t = wrapc(cellOf(u + e, v + dd)); vec4 ft = texelFetch(curlF, t, 0);
      if (ft.x >= 0.0) { c1 = t; f1 = ft; found = true; du = e; break; }
    }
  }
  vec3 C; vec4 f;
  if (side == 0) { C = crestPos(c0, f0.w, sp); f = f0; }
  else if (found) { C = crestPos(c1, f1.w, sp); f = f1; }
  else { C = crestPos(c0, f0.w, sp); ivec2 bx = cellOf(1, 0); C.xz += vec2(bx) * sp; f = vec4(f0.x * 0.5, f0.yzw); } // it24: no neighbour found -> continue half a column instead of collapsing to a wedge (the saw-tooth)
  float amp = f.x, ph = f.y, Hc = f.z;
  if (uBlock > 0.5) amp *= smoothstep(4.0, 14.0, 0.5 * fftL - max(abs(C.x), abs(C.z))); // no curls hugging the walls
  float s = float(j) / float(${SUB});
  float g = smoothstep(0.0, 0.3, amp);
  vec3 fw = vec3(uDir.x, 0.0, uDir.y);
  // v30.22d it28: the lip LANDS on the water where its tip comes down: the falling (below-crest) part of the
  // profile is scaled so the tip ends just above the water there (lips bigger than their wave no longer get
  // flattened onto it and vanish). Water height at the tip, 2 taps +-1.5 m along the crest (10 fetches/vertex).
  float tg = curlTight(uCurlX, ph); // boosted lips curl tighter; same as the cavity field's reach (CURL_FIELD_FS)
  vec2 qt = curlAtT(1.0, ph, Hc, amp, tg) * g;
  vec2 acr = vec2(-uDir.y, uDir.x);
  vec2 tipXZ = C.xz + fw.xz * qt.x;
  float ht = 0.5 * (surfH(tipXZ - 1.5 * acr, sp) + surfH(tipXZ + 1.5 * acr, sp));
  vec2 q = curlAtT(s, ph, Hc, amp, tg) * g;
  vec2 dq = curlDsT(s, ph, Hc, amp, tg);
  float kd = qt.y < -1e-3 ? clamp((ht + 0.1 * Hc - C.y) / qt.y, 0.0, 1.6) : 1.0;
  kd = max(kd, 0.5 * (1.0 - smoothstep(1.2, 2.6, uCurlX))); // it34: true size may land on the water too (kd >= 0.5: no blobs); kd >= 1 buried the small 25 m/s lips (invisible close)
  kd = mix(1.0, kd, smoothstep(0.15, 0.5, ph));
  if (q.y < 0.0) { q.y *= kd; dq.y *= kd; }
  q += vec2(-0.06, -0.05) * Hc * (1.0 - s) * (1.0 - s); // the root sits just inside the crest (no gap)
  vec3 P = C + fw * q.x + vec3(0.0, q.y, 0.0);
  if (s > 0.15) { // it35: the sheet stays above the face it spans (a small true-size lip on a convex face was hidden under it)
    float hs = surfH(P.xz, sp) + 0.12 * Hc;
    float lift = max(hs - P.y, 0.0) * smoothstep(0.15, 0.35, s);
    P.y += lift; if (lift > 0.0) dq.y = mix(dq.y, 0.0, smoothstep(0.0, 0.1 * Hc, lift));
  }
  vH = mix(1.0, (P.y - ht) / max(Hc, 0.3), smoothstep(0.35, 0.7, s)); // height above the landing water in lip heights
  // Metres above the sea under this vertex. The drawn mesh (and the foam on it) does not
  // match that sample, so a depth test against it used to slice the opaque sheet into a
  // straight-edged facet a few cells wide.
  vClear = P.y - surfH(P.xz, sp);
  float prevA = -1.0;
  if (u > 0) {
    prevA = texelFetch(curlF, wrapc(cellOf(u - 1, v)), 0).x;
    prevA = max(prevA, texelFetch(curlF, wrapc(cellOf(u - 1, v - 1)), 0).x);
    prevA = max(prevA, texelFetch(curlF, wrapc(cellOf(u - 1, v + 1)), 0).x);
  }
  vOpen = side == 1 ? (found ? 0.0 : 1.0) : (prevA > 0.02 ? 0.0 : 1.0);
  vec3 N = fw * (-dq.y) + vec3(0.0, dq.x, 0.0);
  vN = length(N) > 1e-6 ? normalize(N) : vec3(0.0, 1.0, 0.0);
  vDbg = vec3(float(u), found ? float(du) : 0.0, float(k));
  vS = s; vAmp = amp; vPh = ph; vW = P; vU = dot(P.xz, vec2(-uDir.y, uDir.x));
  gl_Position = viewProj * vec4(P, 1.0);
}`;
  const fs = `#version 300 es
precision highp float;
uniform vec3 eye; uniform vec3 uSun; uniform vec3 dayTint; uniform float uU;
in float vS; in float vAmp; in float vPh; in vec3 vW; in vec3 vN; in float vU; in float vH; in float vClear; in float vOpen; flat in vec3 vDbg; out vec4 o;
float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float vn(vec2 x) { vec2 i = floor(x), f = x - i; f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main() {
  if (vAmp <= 0.002) discard;
  vec3 N = normalize(vN), V = normalize(eye - vW), L = normalize(uSun);
  bool outer = dot(N, V) > 0.0; if (!outer) N = -N;
  float thin = smoothstep(0.2, 1.0, vS);
  float dl = max(dot(N, L), 0.0), back = pow(max(dot(V, -L), 0.0), 2.0);
  float F = 0.02 + 0.98 * pow(1.0 - max(dot(N, V), 0.0), 5.0);
  // outer side: the face of the lip (seen from in front it is the falling curtain): water that turns a
  // translucent, lighter turquoise where the lip is thin (light through it), faint streaks along the flow
  vec3 sea = vec3(${PQ("curlr", 0.10)}, ${PQ("curlg", 0.35)}, ${PQ("curlb", 0.40)});
  vec3 glow = vec3(0.16, 0.50, 0.50), dark = vec3(0.03, 0.15, 0.17), sky = vec3(0.72, 0.81, 0.85);
  float streak = 0.975 + 0.05 * vn(vec2(vU * 0.5 + 2.0 * vS, vS * 1.5 - 0.4 * vPh)); // subtle, no ribs
  vec3 col;
  if (outer) {
    // over the crest the lip is thin and lit through (lighter, greener); down the falling curtain it is
    // the colour of the wave face, a little darker toward the bottom (its own shadow)
    float lit = smoothstep(0.0, 0.25, vS) * (1.0 - smoothstep(0.35, 0.8, vS));
    col = mix(sea, glow, 0.65 * lit) * (0.88 + 0.22 * dl) * mix(1.0, 0.8, smoothstep(0.5, 1.0, vS)) * streak;
    col += vec3(0.03, 0.12, 0.10) * lit * back;
    col = mix(col, sky, 0.55 * F);
  } else {
    col = mix(dark, 0.8 * glow, 0.6 * thin * thin) * streak;    // under the lip: dark root, lighter thin tip
  }
  // v30.22d storm lips (17-24 m/s): a darker curl (curtain and underside) so the lip reads against the foam
  float storm = smoothstep(17.0, 24.0, uU);
  col *= mix(1.0, outer ? 0.62 : 0.5, storm * (1.0 - 0.5 * smoothstep(0.75, 1.0, vS)));
  // whitewater: a feathered white lip edge from the start, spreading back up the curtain as it falls and
  // lands, plus streaks of white on the curtain (colour only: the sheet edge itself stays smooth)
  float nz = 0.6 * vn(vec2(vU * 0.9 + 1.7 * vS, vS * 4.0 + 0.7 * vPh)) + 0.4 * vn(vec2(vU * 2.6 - 3.1 * vS, vS * 9.0 + 3.0)); // blotchy, not banded across the lip
  float wwW = min(mix(0.14, 0.6, smoothstep(0.35, 1.2, vPh)) - 0.06 * storm, 0.95); // v30.22d: storm lips no longer mostly white (white on white foam did not read)
  float ww = smoothstep(1.0 - wwW, 1.0 - wwW + 0.25, vS + 0.35 * (nz - 0.5));
  float nearW = 1.0 - smoothstep(0.0, 0.35, vH + 0.15 * (nz - 0.5)); // where the lip comes down onto the water it is all whitewater
  ww = max(ww, nearW * smoothstep(0.4, 0.7, vS));
  ww = max(ww, (1.0 - smoothstep(0.15, 0.6, vAmp)) * smoothstep(0.3, 0.6, nz + 0.3 * vS)); // the lip's ends break up into whitewater (spilling), not a clean shell edge
  // the curling top of the lip (the part that reads from a distance) is a broken white rim once it throws
  float rim = smoothstep(0.22, 0.38, vS) * (1.0 - smoothstep(0.55, 0.78, vS + 0.2 * (nz - 0.5))) * smoothstep(0.15, 0.5, vPh);
  ww = max(ww, mix(0.6, 1.0, storm) * rim * smoothstep(mix(0.35, 0.3, storm), mix(0.7, 0.55, storm), nz + 0.2)); // broken, not a solid white shell; brighter on storm lips
  col = mix(col, vec3(0.90, 0.94, 0.95) * (0.82 + 0.18 * dl), 0.95 * ww);
  // v31.9: alpha is a hump across the profile, not a plateau of 1. A plateau ran into
  // the depth test and the end of a short crest and left a flat parallelogram with
  // straight edges (turquoise where the sheet is still water, white once it breaks).
  // ?curlfade=0 is the old plateau, for comparison only.
  float a = smoothstep(0.0, 0.12, vAmp);
  if (${SEA_PARAMS.get("curlfade") === "0" ? "false" : "true"}) {
    float along = clamp(vS + 0.2 * (nz - 0.5), 0.0, 1.0);
    float hump = sin(along * 3.14159265);
    a *= pow(max(hump, 0.0), 0.4);
    a *= smoothstep(0.0, 1.15, vClear + 0.4 * (nz - 0.5));
    a *= 1.0 - smoothstep(0.0, 0.85, vOpen);
    a = min(a, 0.62);
  } else {
    a *= (1.0 - smoothstep(0.7, 1.0, vS + 0.3 * (nz - 0.5)));
    a *= smoothstep(0.0, 0.18, vS);
    a *= mix(1.0, smoothstep(0.12, 0.5, vH + 0.12 * (nz - 0.5)), smoothstep(0.3, 0.6, vS));
  }
  a *= 1.0 - smoothstep(0.95, 1.35, vPh + 0.35 * (nz - 0.5) + 0.25 * vS);
  a *= mix(1.0, 0.85, thin * (1.0 - ww));
  o = vec4(col * dayTint, a);
  if (${SEA_PARAMS.get("curldbg") === "4" || SEA_PARAMS.get("curldbg") === "5" ? 1 : 0} == 1) o = vec4(1.0, 0.0, 0.0, 1.0);
  if (${SEA_PARAMS.get("curldbg") === "7" || SEA_PARAMS.get("curldbg") === "8" ? 1 : 0} == 1) { // per-column colour; white = no neighbour found, magenta = bridged a gap
    float hc = fract(sin(vDbg.x * 12.9898 + vDbg.z * 4.1) * 43758.5453);
    o = vec4(0.5 + 0.5 * cos(6.2832 * (hc + vec3(0.0, 0.33, 0.67))), 1.0);
    if (vDbg.y < 0.5) o = vec4(1.0); else if (vDbg.y > 1.5) o = vec4(1.0, 0.0, 1.0, 1.0);
  }
  if (${SEA_PARAMS.get("curldbg") === "6" ? 1 : 0} == 1) o = vec4(clamp(3.0 * vH, 0.0, 1.0), vS, outer ? 1.0 : 0.0, 1.0); // red: height above the water, green: s, blue: outer side
}`;
  const sh = (t, src) => { const x = gl.createShader(t); gl.shaderSource(x, src); gl.compileShader(x); if (!gl.getShaderParameter(x, gl.COMPILE_STATUS)) console.error("curl compile fail", gl.getShaderInfoLog(x)); return x; };
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fs)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.error("curl link fail", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const n of ["physA", "physL", "curlF", "curlList", "physN", "fftL", "uAxisX", "uAx", "uDir", "viewProj", "uBlock", "eye", "uSun", "dayTint", "uU", "uCurlX"]) U[n] = gl.getUniformLocation(prog, n);
  const vao = gl.createVertexArray();
  return {
    draw(state, g, fft, vp, eye, sun, block) {
      if (state.fx.speed < 11.5 || !g.CU || !g.CL) return;
      gl.useProgram(prog); gl.bindVertexArray(vao);
      [["physA", g.A, 2], ["physL", g.L, 4], ["curlF", g.CU, 7], ["curlList", g.CL, 8]].forEach(([n, t, u]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, t); gl.uniform1i(U[n], u); });
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(U.physN, fft.N); gl.uniform1f(U.fftL, fft.L); gl.uniform1i(U.uAxisX, g.curlAxis.x); gl.uniform2i(U.uAx, g.curlAxis.ax[0], g.curlAxis.ax[1]);
      gl.uniform2f(U.uDir, Math.cos(state.fx.dir), Math.sin(state.fx.dir)); gl.uniformMatrix4fv(U.viewProj, false, vp); gl.uniform3f(U.eye, eye[0], eye[1], eye[2]);
      gl.uniform1f(U.uBlock, block ? 1 : 0); gl.uniform1f(U.uCurlX, curlX(SEA_PARAMS, state.fx.speed)); gl.uniform3f(U.uSun, sun[0], sun[1], sun[2]); gl.uniform1f(U.uU, state.fx.speed);
      { const d = globalThis.__oceanDay; gl.uniform3f(U.dayTint, d ? d[0] : 1, d ? d[1] : 1, d ? d[2] : 1); }
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.disable(gl.CULL_FACE);
      if (SEA_PARAMS.get("curldbg") === "5" || SEA_PARAMS.get("curldbg") === "8") gl.disable(gl.DEPTH_TEST);
      // Don't let the sheet's own triangles clip each other into facets.
      gl.depthMask(false);
      gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 2 * (SUB + 1), SLOTS * fft.N);
      gl.depthMask(true);
      gl.enable(gl.DEPTH_TEST);
      gl.disable(gl.BLEND);
    },
  };
}
function createSpray(gl) {
  const vs = `#version 300 es
uniform highp sampler2D physA; uniform highp sampler2D physL; uniform highp sampler2D physG; uniform highp sampler2DArray physS; uniform float uStr; uniform float uU;
uniform int physN; uniform float fftL; uniform float uT; uniform float uFrac; uniform float pixAngle;
uniform vec2 uDir; uniform vec3 eye; uniform mat4 viewProj; uniform float uLand;
out float vA; out vec3 vS; out vec3 vP;
float hsh(float n) { return fract(sin(n * 12.9898 + 78.233) * 43758.5453); }
void main() {
  float id = float(gl_VertexID);
  float h1 = hsh(id * 0.731 + 1.0), h2 = hsh(id * 1.913 + 2.0), h3 = hsh(id * 0.377 + 3.0);
  gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; vA = 0.0; vP = vec3(0.0);
  if (h3 > uFrac) return;
  float wk = clamp((uU - 8.0) / 17.0, 0.0, 1.0);   // v30.13: 0 at 8 m/s .. 1 at 25
  float life = (0.3 + 0.25 * h2) * (1.0 + 1.6 * wk * wk); // short droplets at low wind, streaming spume (to ~1.4 s) at 25
  float ph = uT / life + h1; float cyc = floor(ph); float tau = fract(ph) * life;
  vec2 r = vec2(hsh(cyc * 13.17 + id * 0.71), hsh(cyc * 7.31 + id * 1.37 + 5.0));
  // look for a breaking cell in a 4x4 block (2-cell stride) around the random pick
  ivec2 c0 = ivec2(r * float(physN)); ivec2 cell = c0; float emit = 0.0;
  for (int k = 0; k < 16; k += 1) {
    ivec2 c = (c0 + (uStr > 0.5 ? 5 : 2) * ivec2(k % 4, k / 4)) % physN; // v30.13: wider search (whitecap bands are sparse lines)
    // lips of actively breaking crests only: a break cell, or a flagged-now cell on a lip
    vec4 lc = texelFetch(physL, c, 0);
    float e = smoothstep(0.5, 0.9, clamp(max(4.0 * lc.x, lc.y), 0.0, 1.0));   // v30.19: actually-breaking lips only
    if (e > emit) { emit = e; cell = c; }
  }
  if (emit < 0.12) return;
  vec4 a = texelFetch(physA, cell, 0);
  float sp = fftL / float(physN);
  float h4 = hsh(cyc * 3.7 + id * 2.1), h5 = hsh(cyc * 5.3 + id * 0.9), h6 = hsh(cyc * 9.1 + id * 0.3);
  vec2 p0 = (vec2(cell) + vec2(h4, h5) - 0.5) * sp - 0.5 * fftL + a.yz;
  vec2 side = vec2(-uDir.y, uDir.x);
  vec2 hv = uDir * (1.0 + uU * (0.1 + 0.15 * h4)) + side * (h5 - 0.5) * 1.0; // v30.19 mist: drifts downwind (~0.1-0.25 U)
  float vy = 0.4 + 0.8 * h6;
  // v30.16 ballistic flight ends where it lands (back at launch height), not at a timed fade
  float tLand = (vy + sqrt(vy * vy + 2.0 * 4.9 * 0.25)) / 9.8;
  float tEnd = min(life, tLand);
  if (tau > tEnd) return;
  vec3 pos = vec3(p0.x + hv.x * tau, a.x + 0.25 + vy * tau - 4.9 * tau * tau, p0.y + hv.y * tau);
  // v30.16 real size in metres: droplet clumps 3-12 cm at 10 m/s, spume blobs to ~0.5 m at 25 m/s
  float h7 = hsh(cyc * 2.3 + id * 3.1);
  float sizeM = mix(0.3, 0.7, h7);   // v30.19: a soft haze puff (droplets far below a pixel), never a chunk
  if (uLand > 0.5) {
    // landing pass: in the last 0.12 s of flight, splat a small fresh-foam mark into the strand buffer
    // (G = whitecap trail): it shows as a little white patch with its bubble plume and decays like a trail
    if (tau < tLand - 0.12 || tLand > life) return;
    vec3 pl = vec3(p0.x + hv.x * tLand, 0.0, p0.y + hv.y * tLand);
    vec2 uv = fract((pl.xz + 0.5 * fftL) / fftL);
    gl_Position = vec4(uv * 2.0 - 1.0, 0.0, 1.0);
    gl_PointSize = clamp(2.5 * sizeM / (fftL / 1024.0), 1.0, 6.0);
    vA = 0.04 * emit; vS = vec3(h7, 1.0, 0.0);
    return;
  }
  float d = length(pos - eye);
  float px = sizeM / (d * pixAngle);
  vec3 vel = vec3(hv.x, vy - 9.8 * tau, hv.y);
  vec4 q0 = viewProj * vec4(pos, 1.0), q1 = viewProj * vec4(pos + 0.05 * vel, 1.0);
  vP = pos;
  vec2 sd = q1.xy / q1.w - q0.xy / q0.w;
  float elong = 1.0;
  gl_PointSize = clamp(px * (1.0 + tau), 1.0, 24.0);                 // the puff spreads as it drifts
  float cover = clamp(px * px / 4.0, 0.0, 1.0);
  vA = 0.07 * emit * cover * smoothstep(0.0, 0.1, tau) * (1.0 - smoothstep(0.5 * tEnd, tEnd, tau)); // faint
  vS = vec3(h7, elong, atan(sd.y, sd.x));
  gl_Position = q0;
}`;
  const fs = `#version 300 es
precision highp float;
${UW_GLSL}
precision mediump float;
#define SPRAY_MASK ${SEA_PARAMS.get("spraymask") === "1" ? "true" : "false"}
in float vA; in vec3 vS; in highp vec3 vP; out vec4 o;
void main() { vec2 c = gl_PointCoord * 2.0 - 1.0;
  // v30.16 uneven shapes: rotated to the motion, squashed by the elongation, lumpy rim from the seed
  float ca = cos(vS.z), sa = sin(vS.z); c = vec2(ca * c.x - sa * c.y, sa * c.x + ca * c.y); c.y *= vS.y;
  float r2 = dot(c, c); if (r2 > 1.0) discard;   // v30.19: round soft puff
  if (SPRAY_MASK) { if (vA * (1.0 - r2 * r2) < 0.02) discard; o = vec4(0.0, 1.0, 0.0, 1.0); return; } // QM spray mask: pure green
  vec3 col = mix(vec3(0.66, 0.74, 0.82), vec3(0.94, 0.96, 0.96), 0.45 + 0.55 * clamp(0.5 - 0.5 * c.y, 0.0, 1.0)); // sunlit top, sky-lit underside (as the foam)
  float aS = vA * exp(-3.0 * r2) * (1.0 - r2);
  // #76 seen from under the water (only through the window): soft whitish foam through the water, not a dark blot
  if (uUW.x > 0.5 && uwWaterPx(normalize(vP - uUWEye)) > 0.5) { o = vec4(uwOut(uwFog(uwFoam(vP), vP)), aS * 0.8); return; }
  o = vec4(col, aS); } // peak 0.96 x 255 = 245`;
  const prog = gl.createProgram();
  gl.attachShader(prog, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(prog, compile(gl, gl.FRAGMENT_SHADER, fs));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) { console.warn("spray", gl.getProgramInfoLog(prog)); return null; }
  const U = {}; for (const n of ["physA", "physL", "physG", "physS", "uStr", "uU", "physN", "fftL", "uT", "uFrac", "pixAngle", "uDir", "eye", "viewProj", "uLand"]) U[n] = gl.getUniformLocation(prog, n);
  // #76: the water's uniforms (uUW.x 0 in the air), set by the caller's uwSet after useProgram
  const vao = gl.createVertexArray(); let landFb = null;
  return {
    draw(state, g, fft, vp, eye, pixAngle, uwSet) {
      const frac = SPRAY_SHARE * Math.min(1, Math.max(0, (state.fx.speed - 8) / 17)) ** 1.5; // v30.13: a little from 8-10 m/s, all points at 25
      if (frac <= 0) return;
      gl.useProgram(prog); gl.bindVertexArray(vao);
      if (uwSet) uwSet(prog);
      [["physA", g.A, 2], ["physL", g.L, 4], ["physG", g.G, 6]].forEach(([n, tex, u]) => { gl.activeTexture(gl.TEXTURE0 + u); gl.bindTexture(gl.TEXTURE_2D, tex); gl.uniform1i(U[n], u); });
      gl.activeTexture(gl.TEXTURE0 + 18); gl.bindTexture(gl.TEXTURE_2D_ARRAY, g.STR || null); gl.uniform1i(U.physS, 18); gl.uniform1f(U.uStr, g.STR ? 1 : 0); gl.uniform1f(U.uU, state.fx.speed); if (U.uT) gl.uniform1f(U.uT, state.fx.t || 0);
      gl.activeTexture(gl.TEXTURE0);
      gl.uniform1i(U.physN, fft.N); gl.uniform1f(U.fftL, fft.L); gl.uniform1f(U.uT, state.fx.t); gl.uniform1f(U.uFrac, frac);
      gl.uniform1f(U.pixAngle, pixAngle); gl.uniform2f(U.uDir, Math.cos(state.fx.dir), Math.sin(state.fx.dir));
      gl.uniform3f(U.eye, eye[0], eye[1], eye[2]); gl.uniformMatrix4fv(U.viewProj, false, vp);
      gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); gl.depthMask(false);
      gl.uniform1f(U.uLand, 0);
      gl.drawArrays(gl.POINTS, 0, SPRAY_N);
      gl.depthMask(true); gl.disable(gl.BLEND);
      // v30.16 landing: splat into the strand array layer 0 (level 0) while sampling only levels >= 2
      if (g.STR && SPRAY_LAND) {
        const prevFb = gl.getParameter(gl.FRAMEBUFFER_BINDING), vpw = gl.getParameter(gl.VIEWPORT);
        if (!landFb) { landFb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, landFb); gl.framebufferTextureLayer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, g.STR, 0, 0); }
        gl.bindFramebuffer(gl.FRAMEBUFFER, landFb); gl.viewport(0, 0, 1024, 1024);
        gl.activeTexture(gl.TEXTURE0 + 18); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, 2);
        gl.disable(gl.DEPTH_TEST); gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE); gl.colorMask(false, true, false, false);
        gl.uniform1f(U.uLand, 1); gl.drawArrays(gl.POINTS, 0, SPRAY_N);
        gl.colorMask(true, true, true, true); gl.disable(gl.BLEND); gl.enable(gl.DEPTH_TEST);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_BASE_LEVEL, 0); gl.activeTexture(gl.TEXTURE0);
        gl.bindFramebuffer(gl.FRAMEBUFFER, prevFb); gl.viewport(vpw[0], vpw[1], vpw[2], vpw[3]);
      }
    },
  };
}
