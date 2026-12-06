// v31.8 boat: one procedural sloop, about 8 m, the same scale the floater was built for.
// The hull, cabin, mast and rigging are rigid. Only sail vertices (sail.x > 0) move, in
// the vertex shader, from the apparent wind. The buoy mesh does not set that attribute.
// Float, drift and yaw stay in physics/boat.js.
import { lightSampleGlsl, shadowGlsl, SH_FS, lookAt, ortho, mul } from "./light.js";
import { assertFragmentSamplers } from "./samplerBudget.js";
import { parseGLB } from "./glb.js";
import { BOAT_OLD, SHIP_DRAFT, SLOOP_PHYS } from "../physics/boat.js";
import { UW_GLSL, UW_KNOBS, setUwUniforms } from "./underwater.js";
import { godRaysGlsl, godRaysDeclGlsl, uwShaftGlsl, RAYS_ON } from "./godRays.js";
import { ASSETS_OLD } from "./sandTex.js";
// #118 the galleon (assets/galleon.glb, tools/build-galleon.mjs) is the default ship; ?ship=old (or ?assets=old)
// loads the v011 assets/ship.glb with the v011 shaders, unchanged. ?galleonsails=furled shows the model's furled
// sails instead of the set ones.
const SHIP_Q = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
export const SHIP_OLD = ASSETS_OLD || SHIP_Q.get("ship") === "old";
const GALLEON_SAILS = SHIP_Q.get("galleonsails") === "furled" ? "furled" : "set";
const GALLEON_NRM = Number(SHIP_Q.get("galnrm") ?? 1); // tuning: the normal maps' strength
// #146 ?boat=sloop draws the Grab3D Pirate Sloop (assets/sloop.glb, tools/build-sloop.mjs) with the galleon's textured
// shading, on the sloop's physics hull (physics/boat.js unchanged); ?sloop=old (or ?assets=old) the v31.8 procedural
// sloop, unchanged. ?sloopscale=n: its size against the model's own (1: the 12 m hull, 16.6 m over the bowsprit).
export const SLOOP_OLD = ASSETS_OLD || SHIP_Q.get("sloop") === "old";
export const SLOOP_NEW = BOAT_OLD && !SLOOP_OLD;
export const SLOOP_S = Math.min(3, Math.max(0.3, Number(SHIP_Q.get("sloopscale")) || 1));
// the physics' still waterline in the sloop's body frame: its float points at y -0.8 sink 0.363 m (6500 kg over
// 12 x 1.456 m2 of waterplane, boat.js K); measured -0.437 in a calm (-0.40 .. -0.44 in wind 8). The model's painted
// waterline (the boot stripe's foot, the glb's y 0) goes there. #146 (item 5) on the physics sized to the model
// (boat.js SLOOP_PHYS, the default; ?sloopphys=old the above) the body origin floats at the still water: 0.
export const SLOOP_WL = SLOOP_PHYS ? 0 : -0.437;
// how far the body origin sits under item 4's (the model stays where it was, on the water): the cameras' and the sea
// shade's heights over the origin (view.js) add it, so their framing is item 4's
export const SLOOP_LIFT = SLOOP_NEW && SLOOP_PHYS ? 0.437 : 0;
// its sails are the model's own sheets (irregular facets, a 0.5 m belly): with the sun in (or near) their plane the boat
// map shadowed them in big polygonal patches, the rippled sheet over itself. Real canvas lets that light through: on its
// cloth the map's shadow fades in from the sun's plane over this cosine (?sloopsailsh=0: off, the galleon's rule)
const SLOOP_SAIL_SH = Number(SHIP_Q.get("sloopsailsh") ?? 0.3);
// #146 (item 5) the sloop's colours toned toward the galleon's measured palette (side view, same light: out/item5): its
// cream sails greyed and darkened toward the galleon's weathered canvas, the rest (hull, deck, the teal and red paint)
// desaturated a little; gain rgb and saturation per class, [cloth rgb, sat, the rest rgb, sat]. ?sloopcolor=old: item 4's
// colours (no tint); ?slooptint=8 numbers (tuning) overrides.
// #146 (item 6) lighter, neutral canvas: the cloth gain in a mild warm ratio 1 : 0.96 : 0.88 (no green skew, R >= G >= B),
// on the texture desaturated to grey (sat 0: the cream had a yellow that read olive when darkened), lifted so the main is
// about level with the galleon's lateen at 11:00. ?sloopcolor=g: item 5's (660e59c) grey-olive cloth.
const SLOOP_COLOR_OLD = SHIP_Q.get("sloopcolor") === "old";
const SLOOP_CLOTH = SHIP_Q.get("sloopcolor") === "g" ? [0.22, 0.21, 0.195, 0.8] : [0.296, 0.284, 0.26, 0];
const SLOOP_TINT = (() => {
  const q = (SHIP_Q.get("slooptint") || "").split(",").map(Number);
  return q.length === 8 && q.every(Number.isFinite) ? q : [...SLOOP_CLOTH, 1.4, 1.4, 1.4, 0.7];
})();
// the model's measures at scale 1 (tools/build-sloop.mjs dims, from its painted waterline): the waterline 10.9 m long and
// 3.24 m wide, the keel 1.0 m under it, the deck 1.07 m (midships) to 1.19 m (aft) over it, the truck 11.6 m
const SLOOP_M = { wlHalf: 5.46, wlHalfBeam: 1.62, keel: 1.0, deckAft: 1.19, truck: 11.6, stern: -6.31, bow: 10.29 };
// body frame (y from the physics' origin) at the chosen scale, for the cameras, the sea's shade and the underwater hull
export const SLOOP_DIM = SLOOP_NEW ? { s: SLOOP_S, half: SLOOP_M.wlHalf * SLOOP_S, halfBeam: SLOOP_M.wlHalfBeam * SLOOP_S, draft: SLOOP_M.keel * SLOOP_S,
  deckAft: SLOOP_WL + SLOOP_M.deckAft * SLOOP_S, truck: SLOOP_WL + SLOOP_M.truck * SLOOP_S, stern: SLOOP_M.stern * SLOOP_S, bow: SLOOP_M.bow * SLOOP_S } : null;
// the deck camera's helm position, body frame [x, deck y]: v011's poop deck, or the galleon's quarterdeck (5.68 m at x -7, measured on galleon.glb)
export const SHIP_HELM = SHIP_OLD ? [-10.1, 6.44 - SHIP_DRAFT] : [-7.0, 5.68];
// #68 the cloth and anchor motion, shared by the boat's draw (VS) and its shadow pass (SHADOW_VS), so the
// shadow follows the flapping sails, the streaming flag and the swinging anchor the eye sees.
const DEFORM_GLSL = `in vec3 sail;
in vec4 clA; in vec4 clB; // #59 the ship's cloth: axis.xyz, kind (1 sail, 2 flag, 3 anchor); u, v, height, seed
uniform vec4 uSail; // cross m/s (+starboard), apparent speed, fill 0..1, camber metres
uniform float uSailT; uniform float uFlap;
uniform vec2 uWind2; // #59 apparent wind in the body frame (along +bow, cross +starboard), m/s
uniform vec3 uFlagP; uniform vec3 uAnchorP; uniform vec2 uAnchorA;
mat3 rotX(float a) { float c = cos(a), s = sin(a); return mat3(1.0, 0.0, 0.0, 0.0, c, s, 0.0, -s, c); }
mat3 rotZ(float a) { float c = cos(a), s = sin(a); return mat3(c, s, 0.0, -s, c, 0.0, 0.0, 0.0, 1.0); }
void deform(inout vec3 p, inout vec3 n) {
  float kind = clA.w;
  if (kind > 0.5) {
    float ws = length(uWind2), wk = clamp(ws / 14.0, 0.0, 1.0), t = uSailT;
    vec3 wdir = ws > 1e-3 ? vec3(uWind2.x, 0.0, uWind2.y) / ws : vec3(0.0);
    if (kind < 1.5) {
      // #59 a sail: pinned along its yard (v = 0) and sheeted at the clews, so the belly is sin(pi u) sin(pi v / 2),
      // pushed to leeward along the sail's own axis by the wind's share across it. The flutter grows down the sail
      // (v^2) and with the wind; a bigger sail (heavier canvas) is slower (1/sqrt(height)) and moves less per metre.
      float u = clB.x, v = clB.y, h = max(clB.z, 0.5), sd = clB.w;
      float belly = sin(3.14159265 * u) * sin(1.5707963 * v);
      float push = dot(clA.xyz, wdir);
      float w = (1.3 + 0.2 * ws) * inversesqrt(h / 4.0);
      float flap = uFlap * h * (0.25 + wk) * (0.010 * v * v * (0.6 + 0.4 * sin(3.14159265 * u)) * sin(w * t + 5.0 * u + 2.0 * v + sd)
        + 0.004 * v * sin(1.7 * w * t - 7.0 * u + 1.3 * sd));
      p += clA.xyz * (push * 0.075 * h * wk * belly + flap);
    } else if (kind < 2.5) {
      // #59 the flag (light bunting): turned about the mast to stream downwind, drooping in a calm, with a fast
      // wave running out along the fly (u) that grows toward the free end.
      vec3 q = p - uFlagP;
      float u = clB.x, L = max(clB.z, 0.5), sd = clB.w;
      float droop = (1.0 - smoothstep(1.0, 7.0, ws)) * 1.2;
      float f = q.z * cos(droop), y = q.y - q.z * sin(droop);
      float w = 6.0 + 1.1 * ws;
      float side = q.x + uFlap * L * (0.05 + 0.07 * wk) * pow(u, 1.5) * sin(9.0 * u - w * t + sd);
      y += uFlap * L * 0.03 * u * sin(7.0 * u - 0.8 * w * t + 2.0 * sd);
      vec2 d = ws > 0.3 ? normalize(vec2(uWind2.x, uWind2.y)) : vec2(0.0, 1.0); // body (x, z) the fly points along
      p = uFlagP + vec3(side * d.y + f * d.x, y, -side * d.x + f * d.y);
      n = normalize(vec3(n.x * d.y + n.z * d.x, n.y, -n.x * d.x + n.z * d.y));
    } else if (kind > 3.5) {
      // #146 the sloop's fore-and-aft rig (its gaff mainsail and jib, the boom, the gaff and their lines): modelled swung
      // out to port, mirrored to starboard while the apparent wind blows that way (a gybe is a flip), the normal turned
      // with the winding; the sails then take kind 1's belly to leeward and flutter, with v folded (1 - |2t - 1|, the
      // build tool) so the belly is pinned at the mast, the gaff, the boom and the leech
      float sgn = uWind2.y > 0.0 ? -1.0 : 1.0;
      float u = clB.x, v = clB.y, h = max(clB.z, 0.5), sd = clB.w;
      p.z *= sgn; n = vec3(-sgn * n.x, -sgn * n.y, n.z);
      float belly = sin(3.14159265 * u) * sin(1.5707963 * v);
      float w = (1.3 + 0.2 * ws) * inversesqrt(h / 4.0);
      float flap = uFlap * h * (0.25 + wk) * (0.010 * v * v * (0.6 + 0.4 * sin(3.14159265 * u)) * sin(w * t + 5.0 * u + 2.0 * v + sd)
        + 0.004 * v * sin(1.7 * w * t - 7.0 * u + 1.3 * sd));
      p.z -= sgn * (abs(wdir.z) * 0.03 * h * wk * belly + flap);
    } else {
      // #59 the anchor, a pendulum from its ring (CPU, boatView.anchorStep): swung about the body's x then z axes
      mat3 R = rotZ(uAnchorA.y) * rotX(uAnchorA.x);
      p = uAnchorP + R * (p - uAnchorP); n = R * n;
    }
  }
  if (sail.x > 0.5) {
    float u = clamp(sail.y, 0.0, 1.0), v = clamp(sail.z, 0.0, 1.0);
    float crossW = uSail.x, aw = max(uSail.y, 0.0), fill = clamp(uSail.z, 0.0, 1.0), camber = max(uSail.w, 0.0);
    float lee = crossW >= 0.0 ? 1.0 : -1.0;
    float breeze = 1.0 - exp(-aw / 3.2);
    float luff = (1.0 - fill) * breeze;
    float amp = uFlap * (luff * (0.05 + 0.32 * clamp(aw / 9.0, 0.0, 1.0)) + fill * 0.018 * clamp(aw / 14.0, 0.0, 1.0));
    float freq = mix(1.8, 8.5, 1.0 - fill) * (0.4 + clamp(aw / 11.0, 0.0, 1.15));
    float leech = u * u;
    float wave = sin(uSailT * freq + v * 7.2 + u * 3.4);
    wave += (1.0 - fill) * 0.42 * sin(uSailT * freq * 1.67 + v * 11.0 - u);
    p.z += lee * (camber * sin(3.14159265 * u) * (0.28 + 0.72 * v) + amp * wave * leech);
    p.y -= 0.04 * leech + luff * 0.2 * leech * (0.3 + 0.7 * v);
    n.z += lee * camber * 3.14159265 * cos(3.14159265 * u) * 0.35;
    // #59 a light cloth ripple over the trim above, always on in a breeze: deterministic in sim time, seeded by
    // the sail (main 1, jib 2), largest at the leech; the trim (camber, luff, fill) is unchanged under it
    p.z += lee * uFlap * (0.012 + 0.02 * clamp(aw / 12.0, 0.0, 1.0)) * breeze * leech * sin(uSailT * (4.5 + 0.45 * aw) + v * 9.0 - u * 6.0 + sail.x * 2.1);
    n = normalize(n);
  }
}`;
const VS = `#version 300 es
layout(location=0) in vec3 pos;
in vec3 nrm; in vec3 col;
in vec2 mat; // #60 material class (0 wood/paint, 1 cloth/rope, 2 metal, 3 glass) and baked AO
uniform mat4 vp; uniform mat4 model;
${DEFORM_GLSL}
out vec3 vN; out vec3 vC; out vec3 vW; out vec2 vMat;
void main() {
  vec3 p = pos; vec3 n = nrm;
  vMat = mat;
  deform(p, n);
  vec4 w = model * vec4(p, 1.0);
  vW = w.xyz; vN = mat3(model) * n; vC = col; gl_Position = vp * w;
}`;
// #68 the boat's own shadow caster: the same motion, then light.js's depth encoding (SH_FS, no samplers).
const SHADOW_VS = `#version 300 es
layout(location=0) in vec3 pos;
in vec3 nrm;
uniform mat4 uMVP;
${DEFORM_GLSL}
void main() { vec3 p = pos; vec3 n = nrm; deform(p, n); gl_Position = uMVP * vec4(p, 1.0); }`;
// #92 self-shadows: the boat's own shadow (sails, masts, rigging, cabin) darkens its base colour on every surface,
// not only below 0.4 m, and the offset is sized for the 0.18 m texel of the 2048² map (it was 0.35 m along the
// normal for the old 0.7 m texel). ?boatself=0 restores the old receive exactly (0.35 m offset, the vW.y < 0.4 gate).
const BOAT_SELF = typeof location === "undefined" || new URLSearchParams(location.search).get("boatself") !== "0";
// #144 A: by day the boat is lit by the clock sun the shadow map is drawn along (light.js sunLit; it was the art-directed
// __oceanSun, 7 degrees against the shadow's 21 at 16:30), and a shadow takes away only the light it blocks: the direct
// term and the sun's speculars and glints, not the sky's ambient or the water's bounce (it multiplied the whole colour
// by 0.5-0.72). Sails let 37.5% of the direct light through (thin canvas, lit from behind). ?boatsun=art restores both.
// B: the boat's own shadow map (BOAT_SH texels a side over its bounding sphere, ~2 cm a texel on the galleon; hardware
// PCF on a sampler2DShadow, unit 29), drawn after the atlas' cast; the sea and the seabed keep reading the atlas.
// ?boatshmap=0 receives from the atlas as before (no fourth sampler).
const BQ = typeof location === "undefined" ? new URLSearchParams() : new URLSearchParams(location.search);
const BOAT_SUN_ART = BQ.get("boatsun") === "art";
const BOAT_SHMAP = BQ.get("boatshmap") !== "0";
const BOAT_SH = 2048, BOAT_SH_UNIT = 29;
const SPLIT = !BOAT_SUN_ART;
// 8 Poisson taps of the hardware 2x2 PCF, 1.25 texels (and at least 3 cm) out: a ~9 cm soft edge, about the sun's own
// penumbra a few metres below a spar; a stay reads as a faint line. The depth bias
// follows the slope: across the taps' reach (~1.75 texels) a face at angle a to the sun changes depth by 1.75 tan(a)
// texels, so the bias is (0.5 + 2 tan a) texels (tan capped at 6), plus a 1.5 texel push along the normal; at least
// 1.5 cm and 3 cm, so the small sloop's fine texels do not bring the offsets down to its modelling tolerance.
const BOAT_SH_GLSL = BOAT_SHMAP ? `
uniform highp sampler2DShadow uBoatSh; uniform mat4 uBoatShVP;
uniform vec3 uBoatShK; // on, metres per texel, metres per unit of depth
uniform float uBoatShC; // #146 the Grab3D sloop's sails: the boat map's shadow on cloth fades out as the sun nears the sail's plane (0: off)
float boatShadow(vec3 w, float cosL) {
  if (uCausDay < 0.01) return 1.0;
  vec3 p = (uBoatShVP * vec4(w, 1.0)).xyz * 0.5 + 0.5;
  if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
  float tanL = min(sqrt(max(1.0 - cosL * cosL, 0.0)) / max(cosL, 1e-3), 6.0);
  float r = max(1.25 / ${BOAT_SH}.0, 0.03 / (uBoatShK.y * ${BOAT_SH}.0)), z = p.z - (uBoatShK.y * 2.0 * tanL + max(0.5 * uBoatShK.y, 0.015)) / uBoatShK.z;
  float s = textureLod(uBoatSh, vec3(p.xy + vec2(-0.613, 0.617) * r, z), 0.0) + textureLod(uBoatSh, vec3(p.xy + vec2(0.170, -0.040) * r, z), 0.0)
    + textureLod(uBoatSh, vec3(p.xy + vec2(-0.299, -0.791) * r, z), 0.0) + textureLod(uBoatSh, vec3(p.xy + vec2(0.645, 0.493) * r, z), 0.0)
    + textureLod(uBoatSh, vec3(p.xy + vec2(-0.651, -0.149) * r, z), 0.0) + textureLod(uBoatSh, vec3(p.xy + vec2(0.421, -0.668) * r, z), 0.0)
    + textureLod(uBoatSh, vec3(p.xy + vec2(-0.039, 0.912) * r, z), 0.0) + textureLod(uBoatSh, vec3(p.xy + vec2(0.913, -0.090) * r, z), 0.0);
  return s * 0.125; // textureLod: the call sits in non-uniform flow, where texture()'s implicit derivatives are undefined
}
` : "";
const FS = `#version 300 es
precision highp float;
in vec3 vN; in vec3 vC; in vec3 vW;
uniform vec3 lightDir;
${lightSampleGlsl()}
${godRaysDeclGlsl()}${godRaysGlsl()}
uniform mat4 uShVP;
uniform float uCausDay;
${shadowGlsl()}
${BOAT_SH_GLSL}
uniform float uCausDeep;
uniform float uSeaL;
uniform vec2 uCaustO;
uniform float uCaustTile;
uniform float uClarK;
uniform float uTwoSide;
in vec2 vMat;
uniform float uLit; uniform vec3 uEye; uniform vec3 uSkyHor; uniform vec3 uSkyZen; uniform vec3 uSunC;
// #145 the day and night on the boat (sky.js boatLight): uAmbK the sky's light, uSunK the direct light (the sun by day,
// the moon x phase by night), both relative to 11:00; uSunUp the true sun's elevation 0..1, for the water's bounce.
// The speculars and glints take uSunC, which draw() sets to the same direct light. ?boatlight=old: 1, 1, 1.
uniform vec3 uAmbK; uniform vec3 uSunK; uniform float uSunUp;
uniform float uClipY; // #108 the underwater window's cube draws only what is above the water (-1e9 otherwise)
${UW_GLSL}
${uwShaftGlsl()}
out vec4 o;
// #60 the sky the boat reflects: the sky keys (sky.js __oceanSky, linear) from horizon to zenith, the sea below
vec3 envAt(vec3 r) {
  if (r.y >= 0.0) return mix(uSkyHor, uSkyZen, sqrt(clamp(r.y, 0.0, 1.0)));
  return mix(uSkyHor * 0.35, vec3(0.012, 0.045, 0.06) * uAmbK, clamp(-r.y * 4.0, 0.0, 1.0)); // #145 the sea dims with the sky
}
void main() {
  if (vW.y < uClipY) discard;
  vec3 n = normalize(vN);
  if (uTwoSide > 0.5 && !gl_FrontFacing) n = -n;
  vec3 Ld = normalize(lightDir);
  float d = max(dot(n, Ld), 0.0);
  float sky = 0.5 + 0.5 * n.y;
  vec3 c = vC * (0.32 * sky * uAmbK + 0.78 * d * uSunK);
  vec3 add = vec3(0.0);${SPLIT ? `
  // #144 the direct light (cD) and the sun's speculars (addS) apart, for the shadow
  vec3 cD = vC * 0.78 * d * uSunK, addS = vec3(0.0); float clothK = 0.0;
  c = vC * 0.32 * sky * uAmbK;` : ""}
  if (uLit > 0.5) {
    // #60 per material: wood/paint a soft sheen, cloth matte (wrapped, a little light through), metal a tight
    // tinted highlight, glass a Fresnel mirror of the sky with a sun glint. Ambient carries the baked AO; faces
    // turned down pick up a blue-green bounce off the water; the wet hull near the waterline reflects the sky.
    float cls = vMat.x, ao = vMat.y;
    vec3 V = normalize(uEye - vW), H = normalize(Ld + V), R = reflect(-V, n);
    float ndv = max(dot(n, V), 0.0), nh = max(dot(n, H), 0.0), fr = pow(1.0 - ndv, 5.0);
    float day = clamp(Ld.y * 4.0 + 0.2, 0.0, 1.0) * uSunUp; // #145 the sun on the water, not the moon
    float cloth = cls > 0.5 && cls < 1.5 ? 1.0 : 0.0, metal = cls > 1.5 && cls < 2.5 ? 1.0 : 0.0, glass = cls > 2.5 ? 1.0 : 0.0;
    float dif = mix(d, max(dot(n, Ld) * 0.55 + 0.45, 0.0) * 0.8 + 0.2 * max(-dot(n, Ld), 0.0), cloth);
    ${SPLIT ? "c = vC * 0.32 * sky * mix(1.0, ao, 0.85) * uAmbK; cD = vC * 0.78 * dif * mix(1.0, ao, 0.25) * uSunK; clothK = cloth;"
      : "c = vC * (0.32 * sky * mix(1.0, ao, 0.85) * uAmbK + 0.78 * dif * mix(1.0, ao, 0.25) * uSunK);"}
    vec3 bounceC = mix(vec3(0.55, 1.0, 0.95), uSkyHor * 1.2, 0.4);                        // the sea's blue-green, with the sky in it
    add += vC * bounceC * 0.30 * max(-n.y, 0.0) * day * ao;                               // water bounce
    add += (1.0 - cloth) * bounceC * 0.011 * max(-n.y, 0.0) * day * ao;                   // the same on near-black paint
    float lit = d > 0.0 ? 1.0 : 0.0;
    float wood = 1.0 - cloth - metal - glass;
    float wet = wood * (1.0 - smoothstep(0.2, 1.1, vW.y)) * step(-0.25, vW.y);
    ${SPLIT ? "addS" : "add"} += uSunC * lit * (wood * (0.05 + 0.35 * wet) * pow(nh, mix(24.0, 160.0, wet)) + metal * 0.9 * pow(nh, 90.0) * mix(vec3(1.0), clamp(vC * 6.0, 0.0, 1.0), 0.5));
    float F = mix(0.03, 0.08, glass) + (1.0 - mix(0.03, 0.08, glass)) * fr;
    vec3 env = envAt(R);
    float glint = pow(max(dot(R, Ld), 0.0), 500.0) * 5.0 * lit;
    ${SPLIT ? `float kF = (glass * F + wet * 0.6 * F + metal * 0.12 * F) * mix(1.0, ao, 0.5);
    add += kF * env; addS += kF * uSunC * glint;
    c *= 1.0 - glass * F; cD *= 1.0 - glass * F;` : `add += (glass * F + wet * 0.6 * F + metal * 0.12 * F) * (env + uSunC * glint) * mix(1.0, ao, 0.5);
    c *= 1.0 - glass * F;`}
  }
  // Offset along the normal so a hull face is not shadowed by its own shadow texel. #92: slope-scaled for the
  // 0.18 m texel, 0.1 m on a face toward the sun (the deck: no peter-panning) up to the old 0.35 m at grazing, plus
  // 0.15 m toward the sun (no sideways shift): without it the thin sails showed a cross-hatch of acne. Faces
  // turned from the sun are already dark.
  ${SPLIT ? `// #144 a sail lit from behind takes its shadow on the side toward the sun
  vec3 nL = clothK > 0.5 && dot(n, Ld) < 0.0 ? -n : n; float dL = dot(nL, Ld);
  float sh = dL > 0.0 ? ` : "float sh = d > 0.0 ? "}${BOAT_SHMAP ? `(uBoatShK.x > 0.5
    // #144 B: 1.5 texels along the normal, the slope-scaled depth bias in boatShadow (the caster has a polygon offset too)
    ? boatShadow(vW + ${SPLIT ? "nL" : "n"} * max(uBoatShK.y * 1.5, 0.03), ${SPLIT ? "dL" : "d"})
    : ` : "("}shadowFactorFast(vW + n * ${BOAT_SELF ? "mix(0.35, 0.1, d * d * d) + Ld * 0.15" : "0.35"})) : 1.0;
${SPLIT ? `  ${BOAT_SHMAP ? "float shC = uBoatShC > 0.0 ? mix(1.0, sh, smoothstep(0.0, uBoatShC, dL)) : sh;" : "float shC = sh;"}
  c += cD * mix(sh, mix(0.375, 1.0, shC), clothK); add += addS * sh;
  if (vW.y < -0.05 && uCausDay > 0.01) {
    float col = max(0.05, -vW.y);
    vec2 uv = (vW.xz - uCaustO) / max(uCaustTile, 1.0);
    float cau = lightCau(uv) * cauEdge(uv);
    float k = exp(-col * max(uClarK, 0.35) / 5.0) * uCausDay * cau * sh;
    c += c * vec3(1.02, 0.94, 0.78) * k * 0.8;
  }
  c += add;
` : `  if (vW.y < -0.05 && uCausDay > 0.01) {
    float col = max(0.05, -vW.y);
    vec2 uv = (vW.xz - uCaustO) / max(uCaustTile, 1.0);
    float cau = lightCau(uv) * cauEdge(uv);
    float clar = max(uClarK, 0.35);
    float k = exp(-col * clar / 5.0) * uCausDay * cau * sh;
    c += c * vec3(1.02, 0.94, 0.78) * k * 0.8;
    c *= mix(0.5, 1.0, sh);
  } else if (${BOAT_SELF ? "true" : "vW.y < 0.4"}) { // #92 every surface above the water too
    // the waterline's 0.72 floor read too pale on the deck and sails in the sails' shadow: deeper (0.5) from
    // 0.4 m up, blended so a shadow crossing the hull shows no seam
    c *= mix(${BOAT_SELF ? "mix(0.72, 0.5, smoothstep(0.3, 0.9, vW.y))" : "0.72"}, 1.0, sh);
  }
  c += add * (uLit > 0.5 ? mix(0.45, 1.0, sh) : 1.0);
`}  // #76 seen from under the water (the free camera): the water between the hull and the eye
  // 34.32 polish: the water's own light on the hull (what reaches it from where the face points: dim on the flat
  // bottom, brighter up the sides) and a faint lit rim on edges that turn up toward the light, then the fog.
  if (uUW.x > 0.5 && uwWaterPx(normalize(vW - uUWEye)) > 0.5) {
    vec3 Vu = normalize(uUWEye - vW);
    vec3 wl = uwInf(n, vW.y) + 0.25 * uwInf(vec3(0.0, 1.0, 0.0), vW.y) * clamp(0.5 + 0.5 * n.y, 0.0, 1.0);
    float rimU = pow(1.0 - clamp(abs(dot(n, Vu)), 0.0, 1.0), 3.0) * smoothstep(-0.6, 0.4, n.y);
    vec3 hc = c + vC * 1.4 * wl + rimU * 0.9 * uwInf(vec3(0.0, 1.0, 0.0), vW.y);
    // 34.33: the water's scattered light all round the hull (it was a flat dark cutout), and a veil of the water
    // behind it along the view (the same path light as the fog's), heavier where the face turns away, so the
    // silhouette's edge dissolves into the water instead of a hard black line.
    hc += vC * 0.9 * uwInf(vec3(0.0, 1.0, 0.0), vW.y) + 0.12 * uwInf(vec3(0.0, 1.0, 0.0), vW.y);
    vec3 dV = -Vu;
    vec3 bg = uwInf(dV, uUWEye.y + dV.y * 4.0);
    float edgeV = pow(1.0 - clamp(abs(dot(n, Vu)), 0.0, 1.0), 1.5);
    // and the god-ray shafts in the water between (the sea's own buffer, through the uLight atlas the hull already
    // samples): the surface round the hull carries them, so without them the hull read as a dark cutout.
    // #78: as a lift of what is seen there (uwShaft), not an overlay
#if UW011
    // #99 (0.11): the hull lit by what reaches it under the water: the refracted sun left at its depth on faces turned
    // to it (with the moving caustic), the water's light from above and from where the face points; a little
    // reflectance even on the near-black paint (growth, scatter). No veil floor: the water between is uwFog's alone
    // (1 - T), so near the eye the hull is a dark, crisp silhouette against the window.
    {
      vec3 sdn = uwSunDown();
      float zH = max(uUW.y - vW.y, 0.0), muH = max(sdn.y, 0.25), dayH = clamp(uUWSun.w, 0.0, 1.0);
      float cauH = 0.0;
      if (uCausDay > 0.01) { vec2 uvH = (vW.xz - uCaustO) / max(uCaustTile, 1.0); cauH = lightCau(uvH) * cauEdge(uvH); }
      vec3 rhoH = max(vC, vec3(0.07, 0.08, 0.075));
#if UW_HULLP
      // #108 pass 2: the hull's radiance is its reflectance times what reaches the face, rho (Ed + L), no more: Ed the
      // refracted sun left at its depth on a face turned to it (cos incidence, the caustic and the boat's shadow), L the
      // water's light averaged over the face's half of the sky (cosine-weighted: the bright up-light for a face that
      // looks up, the dark down-light for one that looks down, half and half plus the horizontal for a side). It was
      // x1.6 with an Ed spread of +0.25 and twice the up-light, which lit the near-black hull as bright as the water
      // behind it (side on at 15 m: green 60 vs 63), so the hull vanished; now it is darker than the water, by its paint.
      vec3 Ed = dayH * exp(-uUWKd * zH / muH) * max(dot(n, sdn), 0.0) * (0.5 + 2.0 * cauH) * mix(0.35, 1.0, sh);
      vec3 hz = length(n.xz) > 1e-3 ? normalize(vec3(n.x, 0.0, n.z)) : vec3(1.0, 0.0, 0.0);
      vec3 Lh = uwInf(hz, vW.y);
      vec3 Lu = 0.5 * (uwInf(vec3(0.0, 1.0, 0.0), vW.y) + Lh), Ld = 0.5 * (uwInf(vec3(0.0, -1.0, 0.0), vW.y) + Lh);
      vec3 Es = mix(Ld, Lu, clamp(0.5 + 0.5 * n.y, 0.0, 1.0));
      hc = rhoH * (Ed + Es) + rimU * 0.25 * uwInf(vec3(0.0, 1.0, 0.0), vW.y);
      // and the sun's shafts on the way to it only where that water is in the sun: the water under and beside the hull
      // is in its shadow (three points on the path, the boat's shadow map), so the hull is not lifted pale by beams
      // that are not there (from below at 7 m its bottom read 46 / 129 / 148, paler than the window round it)
      float shP = (shadowFactorFast(mix(uUWEye, vW, 0.25)) + shadowFactorFast(mix(uUWEye, vW, 0.5)) + shadowFactorFast(mix(uUWEye, vW, 0.85))) / 3.0;
${RAYS_ON ? `      // and held to the share of an endless path's in-scatter the water between holds at the fog's own extinction (uwFog's
      // green c, 0.077 / m by default: 69% at 15 m), not the march's steeper one (that put the same shaft light on the
      // hull 15 m off as on the open water behind it: +0.019 green on both, so the hull's contrast was lost)
      { float Lh = length(vW - uUWEye); shP *= min((1.0 - exp(-uwCK().g * Lh)) / max(1.0 - exp(-uRays.z * Lh), 1e-3), 1.0); }
` : ""}
      o = vec4(uwOut(uwShaft(uwFogOcc(hc, vW), raysTap(length(vW - uUWEye), 0.0) * uwEdgeK(vW) * shP, dV)), 1.0); return;
#else
      vec3 Ed = 0.9 * dayH * exp(-uUWKd * zH / muH) * max(dot(n, sdn) + 0.25, 0.0) * (0.5 + 2.0 * cauH) * mix(0.35, 1.0, sh); // +0.25: the light's spread (a side face still takes some)
      vec3 Es = 0.9 * uwInf(vec3(0.0, 1.0, 0.0), vW.y) * clamp(0.5 + 0.5 * n.y, 0.0, 1.0) + 0.5 * uwInf(n, vW.y);
      hc = rhoH * (Ed + Es) * ${UW_KNOBS.hull.toFixed(3)} + rimU * 0.25 * uwInf(vec3(0.0, 1.0, 0.0), vW.y);
#endif
      o = vec4(uwOut(uwShaft(uwFog(hc, vW), raysTap(length(vW - uUWEye), 0.0) * uwEdgeK(vW), dV)), 1.0); return;
    }
#endif
    o = vec4(uwOut(uwShaft(mix(uwFog(hc, vW), bg, 0.3 + 0.6 * edgeV), raysTap(length(vW - uUWEye), 0.0) * uwEdgeK(vW), dV)), 1.0); return;
  }
  o = vec4(pow(max(c, 0.0), vec3(1.0 / 2.2)), 1.0);
}`;
// #118 the galleon's textured variants: the same shading with the albedo, AO, roughness, metalness and normal
// from two texture arrays (albedo sRGB with the map's AO in alpha; surface: normal x, y, roughness, metalness),
// three layers each (hull, rigging, sails); vTx.z < 0 (the flag, the anchor) keeps the vertex colour. The normal
// map's frame comes from screen derivatives (no tangents in the mesh); glTF's +Y is up the image, against v.
const VS_TEX = VS.replace("in vec2 mat;", "in vec2 mat; in vec3 tx; out vec3 vTx;").replace("vMat = mat;", "vMat = mat; vTx = tx;");
const FS_TEX = FS.replace(/\bvC\b/g, "bC")
  .replace("in vec3 vN; in vec3 bC; in vec3 vW;", "in vec3 vN; in vec3 vC; in vec3 vW; in vec3 vTx;\nuniform highp sampler2DArray uShipA; uniform highp sampler2DArray uShipS; uniform float uTexOn;\nuniform float uTintOn; uniform vec4 uTintC; uniform vec4 uTintW;")
  .replace("  if (uTwoSide > 0.5 && !gl_FrontFacing) n = -n;\n", `  if (uTwoSide > 0.5 && !gl_FrontFacing) n = -n;
  vec3 bC = vC; float tAO = 1.0, gloss = 1.0, tMetal = 0.0;
  if (uTexOn > 0.5 && vTx.z > -0.5) {
    vec4 ta = texture(uShipA, vTx), ts = texture(uShipS, vTx);
    bC = ta.rgb; tAO = mix(1.0, ta.a, 0.75); gloss = clamp(1.35 - ts.b, 0.1, 1.0); tMetal = ts.a;
    if (uTintOn > 0.5) { // #146 (item 5) the sloop's albedo toward the galleon's palette: per class (cloth / the rest) saturation (w) and gain (rgb)
      vec4 tq = vMat.x > 0.5 && vMat.x < 1.5 ? uTintC : uTintW;
      bC = max(mix(vec3(dot(bC, vec3(0.2126, 0.7152, 0.0722))), bC, tq.w) * tq.rgb, 0.0);
    }
    vec3 dp1 = dFdx(vW), dp2 = dFdy(vW); vec2 du1 = dFdx(vTx.xy), du2 = dFdy(vTx.xy);
    vec3 dp2p = cross(dp2, n), dp1p = cross(n, dp1);
    vec3 Tg = dp2p * du1.x + dp1p * du2.x, Bg = dp2p * du1.y + dp1p * du2.y;
    float inv = inversesqrt(max(max(dot(Tg, Tg), dot(Bg, Bg)), 1e-24));
    vec2 nxy = (ts.rg * 2.0 - 1.0) * ${GALLEON_NRM.toFixed(3)};
    vec3 np = normalize(Tg * inv * nxy.x - Bg * inv * nxy.y + n * sqrt(max(1.0 - dot(nxy, nxy), 0.04)));
    if (all(equal(np, np))) n = np;
  }
`)
  .replace("float cls = vMat.x, ao = vMat.y;", "float cls = vMat.x, ao = vMat.y * tAO;")
  .replace("glass = cls > 2.5 ? 1.0 : 0.0;", "glass = cls > 2.5 ? 1.0 : 0.0;\n    metal = max(metal, tMetal * (1.0 - cloth - glass));")
  .replace("wood * (0.05 + 0.35 * wet)", "wood * (0.05 * gloss + 0.35 * wet)")
  // #146 class 4 glows (the sloop's stern lantern): its colour x its strength (the AO slot) x uEmisK (stronger at night)
  .replace("uniform float uLit; uniform vec3 uEye;", "uniform float uEmisK;\nuniform float uLit; uniform vec3 uEye;")
  .replace("  o = vec4(pow(max(c, 0.0), vec3(1.0 / 2.2)), 1.0);\n}", "  if (vMat.x > 3.5) c = vC * vMat.y * uEmisK;\n  o = vec4(pow(max(c, 0.0), vec3(1.0 / 2.2)), 1.0);\n}");
// #144 B: the boat map's caster writes depth only
const BOAT_SH_FS = `#version 300 es
precision mediump float;
void main() {}`;
// #58 the dry-hull mask's shaders: position only, a near-black hold (no samplers).
const MASK_VS = `#version 300 es
layout(location=0) in vec3 pos;
uniform mat4 vp; uniform mat4 model;
void main() { gl_Position = vp * model * vec4(pos, 1.0); }`;
const MASK_FS = `#version 300 es
precision mediump float;
out vec4 o;
void main() { o = vec4(0.035, 0.028, 0.024, 1.0); }`;
const smooth01 = (x) => { const t = Math.min(1, Math.max(0, x)); return t * t * (3 - 2 * t); };
// Apparent wind in the boat frame. fill is 0 head-to-wind and in a calm, and rises once
// the wind is far enough off the bow to hold a sail. camber is the billow in metres.
// This does not push the hull.
export function sailPose(boat, fx) {
  const spd = fx && Number.isFinite(fx.speed) ? fx.speed : 0;
  const dir = fx && Number.isFinite(fx.dir) ? fx.dir : 0;
  const yaw = boat && Number.isFinite(boat.yaw) ? boat.yaw : null;
  if (yaw == null) return { cross: 0, along: 0, aw: 0, fill: 0, camber: 0, t: fx && fx.t || 0, off: 0 };
  const ax = Math.cos(dir) * spd - (boat.vx || 0);
  const az = Math.sin(dir) * spd - (boat.vz || 0);
  const cy = Math.cos(yaw), sy = Math.sin(yaw);
  const along = ax * cy - az * sy;
  const cross = ax * sy + az * cy;
  const aw = Math.hypot(along, cross);
  const from = Math.atan2(-cross, -along);
  const off = Math.abs(from);
  const point = smooth01((off - 0.5) / 0.7);
  const breeze = 1 - Math.exp(-aw / 3.2);
  const fill = point * breeze;
  const reach = Math.sin(Math.min(off, Math.PI));
  const camber = fill * (0.18 + 0.62 * Math.min(1, aw / 14)) * (0.62 + 0.38 * reach);
  return { cross, along, aw, fill, camber, t: fx && Number.isFinite(fx.t) ? fx.t : 0, off };
}
// #68 the sloop's pennant: hoisted at FLAG_P (the staff above the masthead), L long, H deep at the hoist
const SLOOP_FLAG = typeof location === "undefined" || new URLSearchParams(location.search).get("sloopflag") !== "0";
const SLOOP_FLAG_P = [0.27, 7.42, 0], SLOOP_FLAG_L = 1.25, SLOOP_FLAG_H = 0.36;
function buildMesh() {
  const P = [], N = [], C = [], S = [];
  const push = (p, n, col, sail) => { P.push(...p); N.push(...n); C.push(...col); S.push(...sail); };
  const tri = (a, b, c, col, sa = [0, 0, 0], sb = [0, 0, 0], sc = [0, 0, 0]) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1; n = n.map((x) => x / l);
    const cc = typeof col === "function" ? col((a[1] + b[1] + c[1]) / 3) : col;
    push(a, n, cc, sa); push(b, n, cc, sb); push(c, n, cc, sc);
  };
  const quad = (a, b, c, d, col) => { tri(a, b, c, col); tri(a, c, d, col); };
  const hullCol = (y) => (y < -0.02 ? [0.10, 0.13, 0.20] : y < 0.07 ? [0.16, 0.17, 0.18] : [0.93, 0.94, 0.93]);
  // sections along x (stern -4 .. bow +4): [x, half beam, deck y, keel y]
  const SEC = [[-4, 0.95, 0.58, -0.42], [-2.4, 1.38, 0.64, -0.82], [-0.4, 1.42, 0.7, -0.86], [1.4, 1.15, 0.74, -0.7], [2.8, 0.62, 0.82, -0.38], [3.7, 0.16, 0.96, -0.08], [4.05, 0.02, 1.05, 0.2]];
  const ring = ([x, hb, dy, ky]) => [[x, dy, -hb], [x, -0.2, -hb * 0.9], [x, ky, 0], [x, -0.2, hb * 0.9], [x, dy, hb]];
  for (let i = 0; i + 1 < SEC.length; i++) {
    const a = ring(SEC[i]), b = ring(SEC[i + 1]);
    for (let k = 0; k < 4; k++) quad(a[k], b[k], b[k + 1], a[k + 1], hullCol);
    quad(a[4], b[4], b[0], a[0], [0.48, 0.34, 0.2]);
  }
  const st = ring(SEC[0]); for (let k = 1; k < 4; k++) tri(st[0], st[k + 1], st[k], hullCol);
  const box = (x0, x1, y0, y1, z0, z1, col, top) => {
    const v = (x, y, z) => [x, y, z];
    quad(v(x0, y0, z1), v(x1, y0, z1), v(x1, y1, z1), v(x0, y1, z1), col);
    quad(v(x1, y0, z0), v(x0, y0, z0), v(x0, y1, z0), v(x1, y1, z0), col);
    quad(v(x1, y0, z1), v(x1, y0, z0), v(x1, y1, z0), v(x1, y1, z1), col);
    quad(v(x0, y0, z0), v(x0, y0, z1), v(x0, y1, z1), v(x0, y1, z0), col);
    quad(v(x0, y1, z1), v(x1, y1, z1), v(x1, y1, z0), v(x0, y1, z0), top || col);
    quad(v(x0, y0, z0), v(x1, y0, z0), v(x1, y0, z1), v(x0, y0, z1), col);
  };
  const cloth = [0.94, 0.91, 0.82];
  const spar = [0.72, 0.73, 0.7];
  box(-0.15, 1.35, 0.68, 1.48, -0.62, 0.62, [0.95, 0.95, 0.93], [0.86, 0.87, 0.84]); // cabin
  box(0.55, 0.62, 1.48, 1.72, -0.28, 0.28, [0.22, 0.28, 0.34]); // companion hatch
  box(0.22, 0.32, 0.72, 7.15, -0.04, 0.04, spar); // mast
  box(-2.45, 0.28, 1.16, 1.26, -0.03, 0.03, spar); // boom
  box(-0.15, 0.85, -1.2, -0.5, -0.035, 0.035, [0.12, 0.13, 0.15]); // keel
  box(-3.85, -3.7, -0.65, 0.45, -0.02, 0.02, [0.2, 0.21, 0.22]); // rudder
  const stay = (a, b, w, col) => {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const l = Math.hypot(...d) || 1;
    let s = Math.abs(d[1]) > 0.9 * l ? [1, 0, 0] : [0, 1, 0];
    let px = d[1] * s[2] - d[2] * s[1], py = d[2] * s[0] - d[0] * s[2], pz = d[0] * s[1] - d[1] * s[0];
    const pl = Math.hypot(px, py, pz) || 1; px = px / pl * w; py = py / pl * w; pz = pz / pl * w;
    quad([a[0] - px, a[1] - py, a[2] - pz], [b[0] - px, b[1] - py, b[2] - pz], [b[0] + px, b[1] + py, b[2] + pz], [a[0] + px, a[1] + py, a[2] + pz], col);
  };
  stay([0.27, 7.05, 0], [-3.6, 0.62, 0], 0.015, spar); // backstay
  stay([0.27, 7.05, 0], [0.2, 0.7, 1.15], 0.015, spar);
  stay([0.27, 7.05, 0], [0.2, 0.7, -1.15], 0.015, spar);
  const sheet = (id, nu, nv, luff0, luff1, leech0, leech1) => {
    const at = (u, v) => {
      const a = [luff0[0] + (luff1[0] - luff0[0]) * v, luff0[1] + (luff1[1] - luff0[1]) * v, 0];
      const b = [leech0[0] + (leech1[0] - leech0[0]) * v, leech0[1] + (leech1[1] - leech0[1]) * v, 0];
      return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u, 0];
    };
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const u0 = i / nu, u1 = (i + 1) / nu, v0 = j / nv, v1 = (j + 1) / nv;
      const p00 = at(u0, v0), p10 = at(u1, v0), p11 = at(u1, v1), p01 = at(u0, v1);
      const s00 = [id, u0, v0], s10 = [id, u1, v0], s11 = [id, u1, v1], s01 = [id, u0, v1];
      tri(p00, p10, p11, cloth, s00, s10, s11); tri(p00, p11, p01, cloth, s00, s11, s01);
      tri(p00, p11, p10, cloth, s00, s11, s10); tri(p00, p01, p11, cloth, s00, s01, s11);
    }
  };
  sheet(1, 7, 8, [0.26, 1.28, 0], [0.26, 6.95, 0], [-2.4, 1.2, 0], [-0.05, 6.7, 0]); // main
  sheet(2, 6, 7, [3.45, 0.95, 0], [0.4, 6.55, 0], [0.85, 1.15, 0], [0.4, 6.55, 0]); // jib
  // #68 a masthead pennant on a short staff, the pirate ship's flag motion (kind 2: streams downwind about
  // FLAG_P, droops in a calm, a wave runs out along the fly): drawn at rest in the x = 0.27 plane flying to +z,
  // both windings, cloth. ?sloopflag=0 leaves it off.
  let flag0 = -1, flag1 = -1;
  if (SLOOP_FLAG) {
    box(0.255, 0.285, 7.15, 7.62, -0.015, 0.015, spar); // staff
    flag0 = P.length / 3;
    const red = [0.78, 0.07, 0.06], NU = 10;
    const at = (u, v) => [0.27, SLOOP_FLAG_P[1] + (v - 0.5) * SLOOP_FLAG_H * (1 - 0.85 * u), u * SLOOP_FLAG_L + 0.016];
    for (let i = 0; i < NU; i++) {
      const u0 = i / NU, u1 = (i + 1) / NU;
      const a = at(u0, 0), b = at(u1, 0), c = at(u1, 1), d = at(u0, 1);
      tri(a, b, c, red); tri(a, c, d, red); tri(a, c, b, red); tri(a, d, c, red);
    }
    flag1 = P.length / 3;
  }
  // #60 classes: the sails cloth, the spars and the keel metal, the rest painted wood; then the AO bake
  const PF = new Float32Array(P), NF = new Float32Array(N), M = new Float32Array(P.length / 3 * 2);
  for (let i = 0; i < P.length / 3; i++) {
    const r = C[i * 3], g = C[i * 3 + 1], b = C[i * 3 + 2];
    M[i * 2] = S[i * 3] > 0.5 ? 1 : (r === 0.72 && g === 0.73) || (r === 0.12 && g === 0.13) || (r === 0.2 && g === 0.21) ? 2 : 0;
  }
  let A = null, B = null;
  if (flag1 > flag0) {
    A = new Float32Array(P.length / 3 * 4); B = new Float32Array(P.length / 3 * 4);
    for (let i = flag0; i < flag1; i++) {
      M[i * 2] = 1;
      A[i * 4] = 1; A[i * 4 + 3] = 2;
      const u = Math.max(0, (P[i * 3 + 2] - 0.016) / SLOOP_FLAG_L);
      B[i * 4] = u; B[i * 4 + 1] = 0.5 - (P[i * 3 + 1] - SLOOP_FLAG_P[1]) / SLOOP_FLAG_H; B[i * 4 + 2] = SLOOP_FLAG_L; B[i * 4 + 3] = 1.3;
    }
  }
  bakeAO(PF, NF, M, 0.25);
  return { P: PF, N: NF, C: new Float32Array(C), S: new Float32Array(S), M, A, B, flagP: A ? SLOOP_FLAG_P : null, count: P.length / 3, lit: true };
}
// #60 cheap AO, baked once at load: the mesh is splatted into a 3D occupancy grid (cell `cell` m), then each
// vertex casts 14 fixed rays over its normal's hemisphere out to ~3.2 m (sloop: x0.5); the share that hit is
// its occlusion. Cloth is left at 1 (sails are thin and lit through). Deterministic: no random numbers.
const AO_DIRS = (() => { const a = []; for (let k = 0; k < 14; k++) { const z = 0.15 + 0.85 * ((k + 0.5) / 14), r = Math.sqrt(1 - z * z), ph = k * 2.39996; a.push([r * Math.cos(ph), r * Math.sin(ph), z]); } return a; })();
export function bakeAO(P, N, M, cell = 0.4) {
  const n = P.length / 3, mn = [1e9, 1e9, 1e9], mx = [-1e9, -1e9, -1e9];
  for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) { mn[k] = Math.min(mn[k], P[i * 3 + k]); mx[k] = Math.max(mx[k], P[i * 3 + k]); }
  const G = [0, 1, 2].map((k) => Math.max(1, Math.ceil((mx[k] - mn[k]) / cell) + 2));
  const occ = new Uint8Array(G[0] * G[1] * G[2]);
  const at = (x, y, z) => { const i = Math.floor((x - mn[0]) / cell) + 1, j = Math.floor((y - mn[1]) / cell) + 1, k = Math.floor((z - mn[2]) / cell) + 1; return i < 0 || j < 0 || k < 0 || i >= G[0] || j >= G[1] || k >= G[2] ? -1 : (k * G[1] + j) * G[0] + i; };
  for (let t = 0; t < n; t += 3) {
    if (M[t * 2] === 1) continue; // cloth does not occlude
    const a = t * 3, b = a + 3, c = a + 6;
    const e = Math.max(Math.hypot(P[b] - P[a], P[b + 1] - P[a + 1], P[b + 2] - P[a + 2]), Math.hypot(P[c] - P[a], P[c + 1] - P[a + 1], P[c + 2] - P[a + 2]));
    const s = Math.min(60, Math.max(1, Math.ceil(e / (cell * 0.5))));
    for (let i = 0; i <= s; i++) for (let j = 0; i + j <= s; j++) {
      const u = i / s, v = j / s, w = 1 - u - v, q = at(P[a] * w + P[b] * u + P[c] * v, P[a + 1] * w + P[b + 1] * u + P[c + 1] * v, P[a + 2] * w + P[b + 2] * u + P[c + 2] * v);
      if (q >= 0) occ[q] = 1;
    }
  }
  const STEPS = [1.2, 1.8, 2.6, 3.6, 5.0, 6.6, 8.0].map((x) => x * cell);
  for (let i = 0; i < n; i++) {
    if (M[i * 2] === 1) { M[i * 2 + 1] = 1; continue; }
    const nx = N[i * 3], ny = N[i * 3 + 1], nz = N[i * 3 + 2];
    // a frame round the normal
    const tx = Math.abs(nx) < 0.9 ? [0, nz, -ny] : [-nz, 0, nx], tl = Math.hypot(...tx) || 1; tx[0] /= tl; tx[1] /= tl; tx[2] /= tl;
    const bx = [ny * tx[2] - nz * tx[1], nz * tx[0] - nx * tx[2], nx * tx[1] - ny * tx[0]];
    let hit = 0;
    for (const [dx, dy, dz] of AO_DIRS) {
      const rx = tx[0] * dx + bx[0] * dy + nx * dz, ry = tx[1] * dx + bx[1] * dy + ny * dz, rz = tx[2] * dx + bx[2] * dy + nz * dz;
      for (const st of STEPS) { const q = at(P[i * 3] + rx * st, P[i * 3 + 1] + ry * st, P[i * 3 + 2] + rz * st); if (q >= 0 && occ[q]) { hit++; break; } }
    }
    M[i * 2 + 1] = Math.max(0.3, 1 - 0.8 * hit / AO_DIRS.length);
  }
}
// v30.21 buoy (Michael): NOAA/NDBC-style 3 m discus weather buoy, classic yellow #F2C230, mast with
// instruments and a top light (the light's glow is drawn by the on-sea UI overlay). Origin at the waterline.
function buildBuoyMesh() {
  const P = [], N = [], C = [];
  const tri = (a, b, c, col) => {
    const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    const l = Math.hypot(...n) || 1; n = n.map((x) => x / l);
    for (const p of [a, b, c]) { P.push(...p); N.push(...n); C.push(...col); }
  };
  const Y = [0.90, 0.58, 0.05], YD = [0.62, 0.38, 0.03], G = [0.55, 0.56, 0.58], DK = [0.12, 0.13, 0.15], W = [0.9, 0.9, 0.88];
  const cyl = (r0, r1, y0, y1, col, seg = 20, capTop = true) => {
    for (let i = 0; i < seg; i++) {
      const a0 = (i / seg) * 2 * Math.PI, a1 = ((i + 1) / seg) * 2 * Math.PI;
      const p = (r, y, a) => [r * Math.cos(a), y, r * Math.sin(a)];
      tri(p(r0, y0, a0), p(r1, y1, a1), p(r1, y1, a0), col); tri(p(r0, y0, a0), p(r0, y0, a1), p(r1, y1, a1), col);
      if (capTop) tri([0, y1, 0], p(r1, y1, a0), p(r1, y1, a1), col);
    }
  };
  cyl(1.2, 1.5, -0.9, -0.2, YD);   // hull below/at the waterline
  cyl(1.5, 1.45, -0.2, 0.35, Y);   // discus rim
  cyl(1.45, 0.9, 0.35, 0.5, Y);    // deck slope
  cyl(0.55, 0.5, 0.5, 1.1, W, 12); // electronics well
  for (const [x, z] of [[0.35, 0.35], [-0.35, 0.35], [0.35, -0.35], [-0.35, -0.35]]) { // 4-leg mast tower
    const q = (y, k) => [x * k, y, z * k];
    tri(q(1.1, 1), q(4.2, 0.25), [x * 0.25 + 0.06, 4.2, z * 0.25], G); tri(q(1.1, 1), [x + 0.06, 1.1, z], [x * 0.25 + 0.06, 4.2, z * 0.25], G);
  }
  cyl(0.25, 0.25, 2.4, 2.9, Y, 10);  // instrument housing (anemometer/temp)
  cyl(0.05, 0.05, 2.9, 3.5, G, 6);   // instrument arm
  cyl(0.18, 0.18, 3.5, 3.6, DK, 8);  // anemometer cups (disc)
  cyl(0.12, 0.10, 4.2, 4.55, [1.0, 0.92, 0.55], 8); // lantern
  cyl(0.05, 0.05, 4.55, 4.8, G, 6);   // finial
  return { P: new Float32Array(P), N: new Float32Array(N), C: new Float32Array(C), count: P.length / 3 };
}
export const BUOY_LAMP_Y = 4.4;
// #57 the pirate ship (assets/ship.glb: the Plane, the lights and the camera stripped, the ship node's
// scale and translation baked in; bow +x, 59.2 m long in the file). Scaled 0.59 to 35 m overall, the
// waterline's midpoint (file x -1.6) on the body origin and the keel (file y 0.26) SHIP_DRAFT under it.
// Nine untextured materials: each one's linear baseColorFactor becomes a vertex colour, the one-sided
// ones first, then the double-sided ones (drawn with the back faces' normals turned round).
// SHIP_LIFT: the hull, the black sails and the rigging are 0.000-0.024 linear; +0.008 keeps their hue and
// keeps them from going flat black in Storm's light (the white and the deck's brown barely move).
const SHIP_URL = "assets/ship.glb?v=0.13.1", SHIP_S = 0.59, SHIP_CX = -1.6, SHIP_KEEL = 0.26, SHIP_LIFT = 0.008;
const GALLEON_URL = "assets/galleon.glb?v=0.13.1";
let shipMesh = null, shipLoad = null;
function loadShip() {
  if (shipLoad || typeof fetch !== "function") return;
  if (!SHIP_OLD) {
    shipLoad = fetch(GALLEON_URL).then((r) => { if (!r.ok) throw new Error("galleon.glb " + r.status); return r.arrayBuffer(); })
      .then((buf) => { shipMesh = galleonFromPrims(parseGLB(buf)); })
      .catch((e) => { console.warn("galleon not loaded:", e && e.message); });
    return;
  }
  shipLoad = fetch(SHIP_URL).then((r) => { if (!r.ok) throw new Error("ship.glb " + r.status); return r.arrayBuffer(); })
    .then((buf) => { shipMesh = shipFromPrims(parseGLB(buf)); })
    .catch((e) => { console.warn("pirate ship not loaded:", e && e.message); });
}
// #118 the galleon's mesh: already in the body frame (the build tool placed, squeezed and baked AO), every material
// double-sided. Per vertex: the material's mean colour (until the textures arrive; the flag's red, the anchor's iron),
// tx = (u, v, texture layer or -1), mat = (class, AO), and the cloth from the primitives' extras: the set sails kind 1
// (u, v from TEXCOORD_1, height, seed), the pennant kind 2 about its hoist, the anchor kind 3 from its ring.
export function galleonFromPrims(prims) {
  const use = prims.filter((p) => p.name === "galleon_furled" ? GALLEON_SAILS === "furled" : p.name === "galleon_sail" ? GALLEON_SAILS === "set" : true);
  let n = 0; for (const p of use) n += p.idx.length;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3), T = new Float32Array(n * 3), M = new Float32Array(n * 2), A = new Float32Array(n * 4), B = new Float32Array(n * 4);
  let o = 0, flagP = null, anchorP = null, anchorSide = 1, anchorL = 1.2;
  for (const p of use) {
    const me = p.matExtras || {}, ex = p.extras || {}, kind = ex.kind || 0, layer = me.layer ?? -1, cls = me.class ?? 0, col = me.color || p.color;
    if (kind === 2) flagP = ex.hoist.slice();
    if (kind === 3) { anchorP = ex.ring.slice(); anchorSide = Math.sign(ex.ring[2]) || 1; anchorL = ex.length * 0.55; }
    for (let t = 0; t < p.idx.length; t++, o++) {
      const i = p.idx[t];
      for (let k = 0; k < 3; k++) { P[o * 3 + k] = p.pos[i * 3 + k]; N[o * 3 + k] = p.nrm ? p.nrm[i * 3 + k] : k === 1 ? 1 : 0; C[o * 3 + k] = col[k]; }
      T[o * 3] = p.uv0 ? p.uv0[i * 2] : 0; T[o * 3 + 1] = p.uv0 ? p.uv0[i * 2 + 1] : 0; T[o * 3 + 2] = layer;
      M[o * 2] = cls; M[o * 2 + 1] = p.ao ? p.ao[i] : 1;
      if (!kind) continue;
      A[o * 4 + 3] = kind;
      if (kind === 1 || kind === 4) { A[o * 4] = ex.axis[0]; A[o * 4 + 1] = ex.axis[1]; A[o * 4 + 2] = ex.axis[2]; }
      if ((kind <= 2 || kind === 4) && p.uv1) { B[o * 4] = p.uv1[i * 2]; B[o * 4 + 1] = p.uv1[i * 2 + 1]; B[o * 4 + 2] = kind === 1 ? ex.height : ex.length; B[o * 4 + 3] = ex.seed || 0; }
    }
  }
  const hullW = (p, i) => [p.pos[i * 3], p.pos[i * 3 + 1] + SHIP_DRAFT, p.pos[i * 3 + 2]];
  const layers = prims.extras && prims.extras.layers || [];
  return { P, N, C, T, M, A, B, count: n, oneSided: 0, mask: shipMask(prims, GALLEON_HULL, hullW), lit: true, flagP, anchorP, anchorSide, anchorL, layers, texSize: prims.extras && prims.extras.texSize || 2048 };
}
// #146 the Grab3D sloop: the galleon's mesh layout (galleonFromPrims: per-material layer, class, AO, cloth), then scaled
// by ?sloopscale about its painted waterline's midpoint and set on the physics' still waterline (SLOOP_WL). No dry-hull
// mask (its names are the galleon's; the old sloop had none either).
const SLOOP_URL = "assets/sloop.glb?v=0.13.1";
let sloopMesh = null, sloopLoad = null;
export function sloopFromPrims(prims) {
  const m = galleonFromPrims(prims), s = SLOOP_S;
  for (let i = 0; i < m.P.length; i += 3) { m.P[i] *= s; m.P[i + 1] = m.P[i + 1] * s + SLOOP_WL; m.P[i + 2] *= s; }
  for (let i = 0; i < m.count; i++) if (m.A[i * 4 + 3] > 0.5) m.B[i * 4 + 2] *= s; // the cloth's height / the flag's length
  if (m.flagP) m.flagP = [m.flagP[0] * s, m.flagP[1] * s + SLOOP_WL, m.flagP[2] * s];
  m.mask = null;
  // the underwater hull (underwater.js: half length, half beam, draft under the water) and the buoy's clearance (buoy.js)
  globalThis.__oceanSloop = { tris: m.count / 3, scale: s, wl: SLOOP_WL, half: SLOOP_DIM.half, halfBeam: SLOOP_DIM.halfBeam, draft: SLOOP_DIM.draft, reach: SLOOP_M.bow * s };
  return m;
}
function loadSloop() {
  if (sloopLoad || typeof fetch !== "function") return;
  sloopLoad = fetch(SLOOP_URL).then((r) => { if (!r.ok) throw new Error("sloop.glb " + r.status); return r.arrayBuffer(); })
    .then((buf) => { sloopMesh = sloopFromPrims(parseGLB(buf)); globalThis.__oceanSloop.glbBytes = buf.byteLength; })
    .catch((e) => { console.warn("sloop not loaded:", e && e.message); });
}
const buildSloop = () => { loadSloop(); return sloopMesh; };
export function shipFromPrims(prims) {
  const order = prims.filter((p) => !p.doubleSided).concat(prims.filter((p) => p.doubleSided));
  let n = 0; for (const p of order) n += p.idx.length;
  const P = new Float32Array(n * 3), N = new Float32Array(n * 3), C = new Float32Array(n * 3);
  let o = 0, one = 0;
  for (const p of order) {
    for (let t = 0; t < p.idx.length; t++, o++) {
      const i = p.idx[t];
      P[o * 3] = (p.pos[i * 3] - SHIP_CX) * SHIP_S; P[o * 3 + 1] = (p.pos[i * 3 + 1] - SHIP_KEEL) * SHIP_S - SHIP_DRAFT; P[o * 3 + 2] = p.pos[i * 3 + 2] * SHIP_S;
      if (p.nrm) { N[o * 3] = p.nrm[i * 3]; N[o * 3 + 1] = p.nrm[i * 3 + 1]; N[o * 3 + 2] = p.nrm[i * 3 + 2]; } else N[o * 3 + 1] = 1;
      C[o * 3] = p.color[0] + SHIP_LIFT; C[o * 3 + 1] = p.color[1] + SHIP_LIFT; C[o * 3 + 2] = p.color[2] + SHIP_LIFT;
    }
    if (!p.doubleSided) one = o;
  }
  const cl = shipCloth(order, n);
  bakeAO(P, N, cl.M, 0.4);
  return { P, N, C, count: n, oneSided: one, mask: shipMask(prims), lit: true, ...cl };
}
// #60 the ship's materials by glb name (then by colour for any other): the hull, masts, deck and rails wood; the
// cannons, the anchor and the brass fittings metal; the stern windows glass; the sails, flag, ratlines and
// rigging cloth/rope.
const SHIP_CLASS = { Material: 0, "Material.001": 0, "Material.002": 0, "Material.003": 2, "Material.004": 1, "Material.005": 3, "Material.006": 1, "Material.007": 2, "Material.008": 2 };
const classOf = (p) => {
  if (p.name in SHIP_CLASS) return SHIP_CLASS[p.name];
  const [r, g, b] = p.color; const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return b > r * 1.5 && b > g * 1.2 ? 3 : mx < 0.01 || (mx - mn < 0.02 && mx > 0.6) ? 2 : 0;
};
// #59 the cloth of Material.004 split into its pieces (shared indices and coincident positions): the nine sails
// (>= 100 vertices), the flag (the piece above 26 m over the keel, less than 1 m thick in x: hoisted on the
// main topmast at z 0, flying to +z), and the ratlines (left still). The anchor is Material.007, one piece.
function pieces(p) {
  const nv = p.pos.length / 3, par = new Int32Array(nv); for (let i = 0; i < nv; i++) par[i] = i;
  const f = (i) => { while (par[i] !== i) { par[i] = par[par[i]]; i = par[i]; } return i; };
  const un = (a, b) => { a = f(a); b = f(b); if (a !== b) par[b] = a; };
  for (let t = 0; t + 2 < p.idx.length; t += 3) { un(p.idx[t], p.idx[t + 1]); un(p.idx[t], p.idx[t + 2]); }
  const key = new Map();
  for (let i = 0; i < nv; i++) { const k = `${p.pos[i * 3].toFixed(4)},${p.pos[i * 3 + 1].toFixed(4)},${p.pos[i * 3 + 2].toFixed(4)}`; if (key.has(k)) un(key.get(k), i); else key.set(k, i); }
  const out = new Int32Array(nv); for (let i = 0; i < nv; i++) out[i] = f(i);
  return out;
}
const seedOf = (k) => { const x = Math.sin(k * 12.9898 + 78.233) * 43758.5453; return (x - Math.floor(x)) * 6.2831853; };
function shipCloth(order, n) {
  const M = new Float32Array(n * 2), A = new Float32Array(n * 4), B = new Float32Array(n * 4);
  const W = (p, i) => [(p.pos[i * 3] - SHIP_CX) * SHIP_S, (p.pos[i * 3 + 1] - SHIP_KEEL) * SHIP_S - SHIP_DRAFT, p.pos[i * 3 + 2] * SHIP_S];
  let flagP = null, anchorP = null, anchorSide = -1, anchorL = 1.2, o = 0, pid = 0;
  for (const p of order) {
    const cls = classOf(p), cloth = p.name === "Material.004", anchor = p.name === "Material.007", nv = p.pos.length / 3;
    let comp = null; const info = new Map();
    if (cloth || anchor) {
      comp = pieces(p);
      for (let i = 0; i < nv; i++) {
        let g = info.get(comp[i]);
        if (!g) { g = { n: 0, mn: [1e9, 1e9, 1e9], mx: [-1e9, -1e9, -1e9], ax: [0, 0, 0], seed: seedOf(pid++) }; info.set(comp[i], g); }
        const w = W(p, i); g.n++; for (let k = 0; k < 3; k++) { g.mn[k] = Math.min(g.mn[k], w[k]); g.mx[k] = Math.max(g.mx[k], w[k]); }
      }
      // each piece's axis: its area-weighted normal, every triangle's turned to the side of the piece's thin
      // horizontal dimension (x for the square sails, z for the jib), so a double-sided sheet does not cancel
      for (let t = 0; t + 2 < p.idx.length; t += 3) {
        const g = info.get(comp[p.idx[t]]), a = W(p, p.idx[t]), b = W(p, p.idx[t + 1]), c = W(p, p.idx[t + 2]);
        const dom = g.mx[0] - g.mn[0] < g.mx[2] - g.mn[2] ? 0 : 2;
        const u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
        const nn = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]], sg = nn[dom] < 0 ? -1 : 1;
        g.ax[0] += sg * nn[0]; g.ax[2] += sg * nn[2];
      }
      for (const g of info.values()) {
        const l = Math.hypot(g.ax[0], g.ax[2]) || 1; g.ax = [g.ax[0] / l, 0, g.ax[2] / l];
        if (!(l > 1e-9)) g.ax = [1, 0, 0];
        g.t = [-g.ax[2], 0, g.ax[0]]; g.u0 = 1e9; g.u1 = -1e9; // horizontal, across the sail
        g.kind = anchor ? 3 : g.mx[1] > 26 - SHIP_DRAFT && g.mx[0] - g.mn[0] < 1 ? 2 : g.n >= 100 ? 1 : 0;
      }
      for (let i = 0; i < nv; i++) { const g = info.get(comp[i]), w = W(p, i), u = w[0] * g.t[0] + w[2] * g.t[2]; g.u0 = Math.min(g.u0, u); g.u1 = Math.max(g.u1, u); }
      for (const g of info.values()) {
        if (g.kind === 2) flagP = [(g.mn[0] + g.mx[0]) / 2, (g.mn[1] + g.mx[1]) / 2, g.mn[2]];
        if (g.kind === 3) { anchorP = [(g.mn[0] + g.mx[0]) / 2, g.mx[1], (g.mn[2] + g.mx[2]) / 2]; anchorSide = Math.sign(anchorP[2]) || -1; anchorL = (g.mx[1] - g.mn[1]) * 0.55; }
      }
    }
    for (let t = 0; t < p.idx.length; t++, o++) {
      const i = p.idx[t];
      M[o * 2] = cls; M[o * 2 + 1] = 1;
      if (!comp) continue;
      const g = info.get(comp[i]); if (!g.kind) continue;
      const w = W(p, i), h = g.mx[1] - g.mn[1];
      A[o * 4] = g.ax[0]; A[o * 4 + 1] = 0; A[o * 4 + 2] = g.ax[2]; A[o * 4 + 3] = g.kind;
      if (g.kind === 1) { B[o * 4] = (w[0] * g.t[0] + w[2] * g.t[2] - g.u0) / Math.max(1e-3, g.u1 - g.u0); B[o * 4 + 1] = (g.mx[1] - w[1]) / Math.max(1e-3, h); B[o * 4 + 2] = h; }
      else if (g.kind === 2) { B[o * 4] = (w[2] - g.mn[2]) / Math.max(1e-3, g.mx[2] - g.mn[2]); B[o * 4 + 1] = (g.mx[1] - w[1]) / Math.max(1e-3, h); B[o * 4 + 2] = g.mx[2] - g.mn[2]; }
      B[o * 4 + 3] = g.seed;
    }
  }
  return { M, A, B, flagP, anchorP, anchorSide, anchorL };
}
// #58 dry hull: a closed proxy of the hull's inside, drawn dark into the depth buffer before the water, so
// the sea (and the seabed under it) never shows inside the hull through the door, the hatches or the gun
// ports. It spans from MASK_Y0 over the keel up to MASK_TOP, 0.38 m above the still waterline: every way
// into the hull from above that line meets its top or its sides before the water, and the lower cannons
// (2.71 m over the keel) stay above it. Its outline is the hull skin itself: at each station along x and
// each level, the outermost hull triangle to port and to starboard (a 2D point-in-triangle test in x-y),
// pulled in by MASK_IN; a lone narrow station (a port's recessed frame) is widened to its neighbours. A miss between two hits in a column (a gun port) takes their mean; a miss at the
// bottom or top of a column (the bow's rake, the stern's overhang) closes the section there.
const MASK_Y0 = 0.3, MASK_TOP = 2.68, MASK_IN = 0.06, MASK_DX = 0.5, MASK_HULL = new Set(["Material", "Material.001"]);
const GALLEON_HULL = new Set(["galleon_hull"]);
const oldKeelW = (p, i) => [(p.pos[i * 3] - SHIP_CX) * SHIP_S, (p.pos[i * 3 + 1] - SHIP_KEEL) * SHIP_S, p.pos[i * 3 + 2] * SHIP_S];
// #118 names: the hull's materials; keelW(prim, vertex): body x, height over the keel, body z
export function shipMask(prims, names = MASK_HULL, keelW = oldKeelW) {
  const LV = []; for (let k = 0; k <= 10; k++) LV.push(MASK_Y0 + (MASK_TOP - MASK_Y0) * k / 10);
  const tris = [];
  let x0 = 1e9, x1 = -1e9;
  for (const p of prims) {
    if (!names.has(p.name)) continue;
    const W = (i) => keelW(p, i);
    for (let t = 0; t + 2 < p.idx.length; t += 3) {
      const a = W(p.idx[t]), b = W(p.idx[t + 1]), c = W(p.idx[t + 2]);
      tris.push([a, b, c]);
      if (Math.min(a[1], b[1], c[1]) <= MASK_TOP) { x0 = Math.min(x0, a[0], b[0], c[0]); x1 = Math.max(x1, a[0], b[0], c[0]); }
    }
  }
  if (!tris.length || !(x1 > x0)) return null;
  const XS = []; for (let x = Math.ceil(x0 / MASK_DX) * MASK_DX; x <= x1; x += MASK_DX) XS.push(x);
  const NX = XS.length, NY = LV.length;
  const zp = new Float32Array(NX * NY).fill(NaN), zn = new Float32Array(NX * NY).fill(NaN);
  for (const [a, b, c] of tris) {
    const tx0 = Math.min(a[0], b[0], c[0]), tx1 = Math.max(a[0], b[0], c[0]), ty0 = Math.min(a[1], b[1], c[1]), ty1 = Math.max(a[1], b[1], c[1]);
    const den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1]);
    if (Math.abs(den) < 1e-9) continue;
    for (let i = 0; i < NX; i++) {
      const x = XS[i]; if (x < tx0 || x > tx1) continue;
      for (let j = 0; j < NY; j++) {
        const y = LV[j]; if (y < ty0 || y > ty1) continue;
        const l0 = ((b[1] - c[1]) * (x - c[0]) + (c[0] - b[0]) * (y - c[1])) / den, l1 = ((c[1] - a[1]) * (x - c[0]) + (a[0] - c[0]) * (y - c[1])) / den, l2 = 1 - l0 - l1;
        if (l0 < -1e-6 || l1 < -1e-6 || l2 < -1e-6) continue;
        const z = l0 * a[2] + l1 * b[2] + l2 * c[2], k = i * NY + j;
        if (z >= 0 && !(zp[k] >= z)) zp[k] = z;
        if (z <= 0 && !(zn[k] <= z)) zn[k] = z;
      }
    }
  }
  // fill: a miss between hits in the column is a port (their mean); outside the column's hits, zero width
  for (const A of [zp, zn]) for (let i = 0; i < NX; i++) {
    const col = (j) => A[i * NY + j];
    for (let j = 0; j < NY; j++) {
      if (!Number.isNaN(col(j))) continue;
      let lo = j - 1; while (lo >= 0 && Number.isNaN(col(lo))) lo--;
      let hi = j + 1; while (hi < NY && Number.isNaN(col(hi))) hi++;
      A[i * NY + j] = lo >= 0 && hi < NY ? (col(lo) + col(hi)) / 2 : 0;
    }
  }
  // a lone station narrower than both neighbours (the lower ports' recessed frames) takes the narrower one
  for (const A of [zp, zn]) for (let j = 0; j < NY; j++) for (let i = 1; i + 1 < NX; i++) {
    const a = Math.abs(A[(i - 1) * NY + j]), b = Math.abs(A[i * NY + j]), c = Math.abs(A[(i + 1) * NY + j]);
    if (b < a && b < c) A[i * NY + j] = Math.sign(A[i * NY + j] || A[(i - 1) * NY + j]) * Math.min(a, c);
  }
  // Only the full body: the stations whose top section is at least 0.62 of the widest. Past them the bow's
  // rake and the stern's counter curve faster than the stations can follow, and the top would show
  // outside the hull under the counter; the hull there is only the stem or the sternpost at the waterline.
  const topW = (i) => zp[i * NY + NY - 1] - zn[i * NY + NY - 1];
  let wMax = 0; for (let i = 0; i < NX; i++) wMax = Math.max(wMax, topW(i));
  let ia = 0, ib = NX - 1; while (ia < ib && topW(ia) < wMax * 0.62) ia++; while (ib > ia && topW(ib) < wMax * 0.62) ib--;
  const pull = (z, sg) => sg * Math.max(0, sg * z - MASK_IN);
  const out = [];
  const v = (i, j, side) => [XS[i] + (i === ia ? MASK_IN * 4 : i === ib ? -MASK_IN * 4 : 0), LV[j] - SHIP_DRAFT, side > 0 ? pull(zp[i * NY + j], 1) : pull(zn[i * NY + j], -1)];
  const quad = (a, b, c, d) => { out.push(...a, ...b, ...c, ...a, ...c, ...d); };
  for (let i = ia; i < ib; i++) {
    for (let j = 0; j + 1 < NY; j++) {
      quad(v(i, j, 1), v(i + 1, j, 1), v(i + 1, j + 1, 1), v(i, j + 1, 1));
      quad(v(i, j, -1), v(i, j + 1, -1), v(i + 1, j + 1, -1), v(i + 1, j, -1));
    }
    quad(v(i, 0, -1), v(i + 1, 0, -1), v(i + 1, 0, 1), v(i, 0, 1)); // bottom
    quad(v(i, NY - 1, 1), v(i + 1, NY - 1, 1), v(i + 1, NY - 1, -1), v(i, NY - 1, -1)); // top
  }
  for (const i of [ia, ib]) for (let j = 0; j + 1 < NY; j++) quad(v(i, j, -1), v(i, j, 1), v(i, j + 1, 1), v(i, j + 1, -1)); // ends
  return { P: new Float32Array(out), count: out.length / 3 };
}
const buildShip = () => { loadShip(); return shipMesh; };
// #68 ?boatshadow=old: the boat's shadow from its rest pose (light.js's shared caster), as before #68
const BOAT_SHADOW_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("boatshadow") === "old";
export function createBuoyView(gl) { return createBoatView(gl, buildBuoyMesh); }
export function createBoatView(gl, build = BOAT_OLD ? (SLOOP_OLD ? buildMesh : buildSloop) : buildShip) {
  const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); if (!gl.getShaderParameter(o, gl.COMPILE_STATUS)) throw new Error("boat shader: " + gl.getShaderInfoLog(o)); return o; };
  const texd = (build === buildShip && !SHIP_OLD) || build === buildSloop; // #118 the galleon's textured shaders (#146 and the Grab3D sloop's); ?sloop=old, the buoy and ?ship=old keep v011's
  const vsSrc = texd ? VS_TEX : VS, fsSrc = texd ? FS_TEX : FS;
  const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vsSrc)); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, fsSrc)); gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) || "boat link failed");
  const uwCache = new Map(); // #76 the underwater uniforms' locations
  assertFragmentSamplers(gl, prog, fsSrc, "boat");
  // #68 the shadow caster: its attributes at the draw program's locations, so it shares the boat's VAO
  let shP = null;
  if (!BOAT_SHADOW_OLD) {
    const p2 = gl.createProgram(); gl.attachShader(p2, sh(gl.VERTEX_SHADER, SHADOW_VS)); gl.attachShader(p2, sh(gl.FRAGMENT_SHADER, SH_FS));
    for (const a of ["pos", "nrm", "sail", "clA", "clB"]) { const l = gl.getAttribLocation(prog, a); if (l >= 0) gl.bindAttribLocation(p2, l, a); }
    gl.linkProgram(p2);
    if (!gl.getProgramParameter(p2, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p2) || "boat shadow link failed");
    assertFragmentSamplers(gl, p2, SH_FS, "boat shadow");
    const u = (n) => gl.getUniformLocation(p2, n);
    shP = { prog: p2, mvp: u("uMVP"), sail: u("uSail"), sailT: u("uSailT"), flap: u("uFlap"), wind2: u("uWind2"), flagP: u("uFlagP"), anchorP: u("uAnchorP"), anchorA: u("uAnchorA") };
  }
  // #144 B: the boat's own shadow map, a depth texture compared in the sampler (hardware PCF). Only the main boat draws
  // one (fitShadow); the buoy's program gets a 1x1 stand-in so its sampler2DShadow always sees a compare-mode depth texture.
  let bsh = null;
  const bshTex = (size) => {
    if (bsh) return bsh;
    const t = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + BOAT_SH_UNIT); gl.bindTexture(gl.TEXTURE_2D, t);
    gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, size, size);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
    gl.bindTexture(gl.TEXTURE_2D, null); gl.activeTexture(gl.TEXTURE0);
    bsh = { tex: t, size, fb: null, on: false, vp: new Float32Array(16), texM: 0.02, zM: 100, prog: null, gpuMs: 0, cpuMs: 0, q: null };
    return bsh;
  };
  // The ship's mesh arrives with the fetch: until then draw and castShadow skip it.
  let m = null, vao = null;
  const ready = () => {
    if (vao) return true;
    m = build(); if (!m) return false;
    vao = gl.createVertexArray(); gl.bindVertexArray(vao);
    [["pos", m.P], ["nrm", m.N], ["col", m.C]].forEach(([n, d]) => { const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
      const l = gl.getAttribLocation(prog, n); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 3, gl.FLOAT, false, 0, 0); });
    if (m.S) {
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, m.S, gl.STATIC_DRAW);
      const l = gl.getAttribLocation(prog, "sail"); gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, 3, gl.FLOAT, false, 0, 0);
    }
    // #59/#60 material + AO, and the ship's cloth; a mesh without one gets a constant (attribGen below)
    for (const [name, d, k] of [["mat", m.M, 2], ["clA", m.A, 4], ["clB", m.B, 4], ["tx", m.T, 3]]) {
      const l = gl.getAttribLocation(prog, name); if (l < 0 || !d) continue;
      const b = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, b); gl.bufferData(gl.ARRAY_BUFFER, d, gl.STATIC_DRAW);
      gl.enableVertexAttribArray(l); gl.vertexAttribPointer(l, k, gl.FLOAT, false, 0, 0);
    }
    gl.bindVertexArray(null);
    if (texd && m.layers && m.layers.length) shipTex = loadShipTex(gl, m.layers, m.texSize, build === buildSloop ? "__sloopTex" : "__galleonTex");
    return true;
  };
  let shipTex = null;
  // one-sided triangles first, then the double-sided ones with their back faces lit as front faces
  const tris = () => {
    const one = m.oneSided === undefined ? m.count : m.oneSided;
    if (U.twoSide) gl.uniform1f(U.twoSide, 0);
    if (one > 0) gl.drawArrays(gl.TRIANGLES, 0, one);
    if (one < m.count) { if (U.twoSide) gl.uniform1f(U.twoSide, 1); gl.drawArrays(gl.TRIANGLES, one, m.count - one); }
  };
  let clipY = -1e9; // #108
  const U = { clipY: gl.getUniformLocation(prog, "uClipY"), twoSide: gl.getUniformLocation(prog, "uTwoSide"), vp: gl.getUniformLocation(prog, "vp"), model: gl.getUniformLocation(prog, "model"), lightDir: gl.getUniformLocation(prog, "lightDir"), sail: gl.getUniformLocation(prog, "uSail"), sailT: gl.getUniformLocation(prog, "uSailT"), flap: gl.getUniformLocation(prog, "uFlap"), light: gl.getUniformLocation(prog, "uLight"), shVP: gl.getUniformLocation(prog, "uShVP"), day: gl.getUniformLocation(prog, "uCausDay"), seaL: gl.getUniformLocation(prog, "uSeaL"), caustO: gl.getUniformLocation(prog, "uCaustO"), caustTile: gl.getUniformLocation(prog, "uCaustTile"), clar: gl.getUniformLocation(prog, "uClarK") };
  const reduce = typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;
  Object.assign(U, { lit: gl.getUniformLocation(prog, "uLit"), eye: gl.getUniformLocation(prog, "uEye"), skyHor: gl.getUniformLocation(prog, "uSkyHor"), skyZen: gl.getUniformLocation(prog, "uSkyZen"), sunC: gl.getUniformLocation(prog, "uSunC"),
    emisK: gl.getUniformLocation(prog, "uEmisK"), ambK: gl.getUniformLocation(prog, "uAmbK"), sunK: gl.getUniformLocation(prog, "uSunK"), sunUp: gl.getUniformLocation(prog, "uSunUp"),
    boatShC: gl.getUniformLocation(prog, "uBoatShC"), tintOn: gl.getUniformLocation(prog, "uTintOn"), tintC: gl.getUniformLocation(prog, "uTintC"), tintW: gl.getUniformLocation(prog, "uTintW"), boatSh: gl.getUniformLocation(prog, "uBoatSh"), boatShVP: gl.getUniformLocation(prog, "uBoatShVP"), boatShK: gl.getUniformLocation(prog, "uBoatShK"),
    wind2: gl.getUniformLocation(prog, "uWind2"), flagP: gl.getUniformLocation(prog, "uFlagP"), anchorP: gl.getUniformLocation(prog, "uAnchorP"), anchorA: gl.getUniformLocation(prog, "uAnchorA") });
  const AL = { mat: gl.getAttribLocation(prog, "mat"), clA: gl.getAttribLocation(prog, "clA"), clB: gl.getAttribLocation(prog, "clB"), tx: gl.getAttribLocation(prog, "tx") };
  Object.assign(U, { shipA: gl.getUniformLocation(prog, "uShipA"), shipS: gl.getUniformLocation(prog, "uShipS"), texOn: gl.getUniformLocation(prog, "uTexOn") });
  // Units 27 and 28 at link, so an undrawn galleon program does not leave these
  // sampler2DArrays on the default unit 0 beside a sampler2D.
  if (U.shipA || U.shipS) {
    const was = gl.getParameter(gl.CURRENT_PROGRAM);
    gl.useProgram(prog);
    if (U.shipA) gl.uniform1i(U.shipA, 27);
    if (U.shipS) gl.uniform1i(U.shipS, 28);
    gl.useProgram(was);
  }
  if (U.boatSh) { const was = gl.getParameter(gl.CURRENT_PROGRAM); gl.useProgram(prog); gl.uniform1i(U.boatSh, BOAT_SH_UNIT); gl.useProgram(was); } // #144 unit 29
  // A disabled attribute reads the generic value, which is global state: set it for meshes without the array.
  const attribGen = () => {
    if (AL.mat >= 0 && !m.M) gl.vertexAttrib2f(AL.mat, 0, 1);
    if (AL.clA >= 0 && !m.A) gl.vertexAttrib4f(AL.clA, 0, 0, 0, 0);
    if (AL.clB >= 0 && !m.B) gl.vertexAttrib4f(AL.clB, 0, 0, 0, 0);
    if (AL.tx >= 0 && !m.T) gl.vertexAttrib3f(AL.tx, 0, 0, -1);
  };
  // the motion's uniforms (U: the draw's locations or shP's), one pose for the draw and the shadow
  const motion = (L, pose) => {
    if (L.wind2) gl.uniform2f(L.wind2, pose.along, pose.cross);
    if (m.flagP && L.flagP) gl.uniform3fv(L.flagP, m.flagP);
    if (m.anchorP && L.anchorP) { gl.uniform3fv(L.anchorP, m.anchorP); gl.uniform2f(L.anchorA, anc.x, anc.z); }
    if (L.sail) gl.uniform4f(L.sail, pose.cross, pose.aw, pose.fill, pose.camber);
    if (L.sailT) gl.uniform1f(L.sailT, pose.t);
    if (L.flap) gl.uniform1f(L.flap, reduce ? 0 : 1);
  };
  let lastPose = null;
  // #59 the anchor: a pendulum from its ring in the body frame, two angles (about the body's x: athwartships,
  // about z: fore and aft). It hangs toward the gravity the tilted hull feels, its frame's angular
  // acceleration kicks it, it is damped, and the hull stops it from swinging inboard (restitution 0.3: a light
  // knock). Fixed 1/240 s steps on sim time, so the same run swings the same way.
  const anc = { x: 0, z: 0, vx: 0, vz: 0, t: null, wr: 0, wp: 0, acc: 0 };
  const anchorStep = (boat, t) => {
    if (!m.anchorP || !Number.isFinite(t)) return;
    if (anc.t === null || t < anc.t || t - anc.t > 1) { anc.t = t; anc.wr = boat.wr || 0; anc.wp = boat.wp || 0; return; }
    const dt = t - anc.t; anc.t = t; if (!(dt > 0)) return;
    const ar = ((boat.wr || 0) - anc.wr) / dt, ap = ((boat.wp || 0) - anc.wp) / dt; anc.wr = boat.wr || 0; anc.wp = boat.wp || 0;
    const p = boat.pitch || 0, r = boat.roll || 0, gx = -Math.sin(p), gz = Math.cos(p) * Math.sin(r);
    const ex = Math.asin(Math.max(-1, Math.min(1, -gz))), ez = Math.asin(Math.max(-1, Math.min(1, gx))), k = 9.81 / m.anchorL, out = -m.anchorSide;
    anc.acc += dt;
    for (let n = 0; anc.acc >= 1 / 240 && n < 480; n++) {
      const h = 1 / 240; anc.acc -= h;
      anc.vx += (-k * Math.sin(anc.x - ex) - 0.8 * anc.vx - ar) * h; anc.vz += (-k * Math.sin(anc.z - ez) - 0.8 * anc.vz - ap) * h;
      anc.x += anc.vx * h; anc.z += anc.vz * h;
      if (out * anc.x < 0) { anc.x = 0; if (out * anc.vx < 0) anc.vx = -0.3 * anc.vx; } // against the hull
      anc.z = Math.max(-0.6, Math.min(0.6, anc.z));
    }
    globalThis.__oceanAnchor = { x: anc.x, z: anc.z };
  };
  // #58 the dry-hull mask (the ship only): a depth-and-colour pass with no samplers, before the water.
  let mk = null;
  const maskReady = () => {
    if (mk) return mk.ok;
    if (!ready()) return false;
    mk = { ok: false };
    if (!m.mask) return false;
    const p2 = gl.createProgram(); gl.attachShader(p2, sh(gl.VERTEX_SHADER, MASK_VS)); gl.attachShader(p2, sh(gl.FRAGMENT_SHADER, MASK_FS)); gl.linkProgram(p2);
    if (!gl.getProgramParameter(p2, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p2) || "hull mask link failed");
    assertFragmentSamplers(gl, p2, MASK_FS, "hull mask");
    const va = gl.createVertexArray(); gl.bindVertexArray(va);
    const bf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, bf); gl.bufferData(gl.ARRAY_BUFFER, m.mask.P, gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 3, gl.FLOAT, false, 0, 0); gl.bindVertexArray(null);
    Object.assign(mk, { ok: true, prog: p2, vao: va, vp: gl.getUniformLocation(p2, "vp"), model: gl.getUniformLocation(p2, "model"), count: m.mask.count });
    return true;
  };
  return { setClip(y) { clipY = Number.isFinite(y) ? y : -1e9; },
  drawMask(boat, vp) {
    if (!maskReady()) return false;
    const blend = gl.isEnabled(gl.BLEND), cull = gl.isEnabled(gl.CULL_FACE);
    gl.disable(gl.BLEND); gl.disable(gl.CULL_FACE); gl.enable(gl.DEPTH_TEST); gl.depthMask(true);
    gl.useProgram(mk.prog); gl.bindVertexArray(mk.vao);
    gl.uniformMatrix4fv(mk.vp, false, vp); gl.uniformMatrix4fv(mk.model, false, boat.matrix());
    gl.drawArrays(gl.TRIANGLES, 0, mk.count); gl.bindVertexArray(null);
    if (blend) gl.enable(gl.BLEND); if (cull) gl.enable(gl.CULL_FACE);
    return true;
  },
  draw(boat, vp, sun, fx, eye) {
    if (!ready()) return;
    const pose = sailPose(boat, fx);
    gl.useProgram(prog); gl.bindVertexArray(vao); gl.enable(gl.DEPTH_TEST); attribGen();
    if (U.clipY) gl.uniform1f(U.clipY, clipY);
    if (U.lit) gl.uniform1f(U.lit, m.lit ? 1 : 0);
    if (m.lit) {
      const sk = globalThis.__oceanSky, hor = sk && sk.hor || [0.578, 0.723, 0.831], zen = sk && sk.zen || [0.054, 0.188, 0.462];
      const sc = sk && sk.boat ? sk.boat.lightC : sk && sk.sunC || [1, 1, 1]; // #145 the speculars by the direct light
      gl.uniform3fv(U.skyHor, hor); gl.uniform3fv(U.skyZen, zen); gl.uniform3fv(U.sunC, sc);
      if (eye) gl.uniform3f(U.eye, eye[0], eye[1], eye[2]);
      if (m.anchorP && U.anchorP) anchorStep(boat, fx && fx.t);
      motion(U, pose);
    } else {
      if (U.sail) gl.uniform4f(U.sail, pose.cross, pose.aw, pose.fill, pose.camber);
      if (U.sailT) gl.uniform1f(U.sailT, pose.t);
      if (U.flap) gl.uniform1f(U.flap, reduce ? 0 : 1);
    }
    lastPose = pose;
    { const bl = globalThis.__oceanSky && globalThis.__oceanSky.boat; // #145 (null: ?boatlight=old, the fixed light)
      if (U.ambK) gl.uniform3fv(U.ambK, bl ? bl.amb : [1, 1, 1]);
      if (U.sunK) gl.uniform3fv(U.sunK, bl ? bl.lightC : [1, 1, 1]);
      if (U.sunUp) gl.uniform1f(U.sunUp, bl ? bl.sunUp : 1);
      if (U.emisK) gl.uniform1f(U.emisK, 0.25 + 0.75 * (1 - (bl ? bl.sunUp : 1))); } // #146 the lantern: dim by day
    const light = globalThis.__lightMaps;
    // #144 A: by day the clock sun the shadow map was drawn along; the moon (art direction) by night
    const cs = !BOAT_SUN_ART && light && light.info && light.info.sun, Lw = cs && cs[1] > 0 ? cs : sun;
    gl.uniformMatrix4fv(U.vp, false, vp); gl.uniformMatrix4fv(U.model, false, boat.matrix()); gl.uniform3f(U.lightDir, Lw[0], Lw[1], Lw[2]);
    if (U.boatSh) { // #144 B
      const b = bshTex(build === buildBuoyMesh ? 1 : BOAT_SH);
      gl.activeTexture(gl.TEXTURE0 + BOAT_SH_UNIT); gl.bindTexture(gl.TEXTURE_2D, b.tex); gl.activeTexture(gl.TEXTURE0);
      gl.uniformMatrix4fv(U.boatShVP, false, b.vp); gl.uniform3f(U.boatShK, b.on ? 1 : 0, b.texM, b.zM);
      if (U.boatShC) gl.uniform1f(U.boatShC, build === buildSloop ? SLOOP_SAIL_SH : 0);
      if (U.tintOn) { const on = build === buildSloop && !SLOOP_COLOR_OLD; gl.uniform1f(U.tintOn, on ? 1 : 0); if (on) { gl.uniform4f(U.tintC, ...SLOOP_TINT.slice(0, 4)); gl.uniform4f(U.tintW, ...SLOOP_TINT.slice(4)); } }
    }
    if (light && U.light) {
      gl.activeTexture(gl.TEXTURE20); gl.bindTexture(gl.TEXTURE_2D, light.tex);
      gl.uniform1i(U.light, 20);
      gl.uniformMatrix4fv(U.shVP, false, light.info.vp);
      gl.uniform1f(U.day, light.info.day);
      gl.uniform1f(U.seaL, light.info.seaL);
      if (U.caustO) gl.uniform2f(U.caustO, light.info.origin[0], light.info.origin[1]);
      if (U.caustTile) gl.uniform1f(U.caustTile, light.info.tile);
      gl.uniform1f(U.clar, light.clar || 1);
      gl.activeTexture(gl.TEXTURE0);
    }
    if (U.texOn) { // #118 the galleon's texture arrays (units 27, 28), off until both have arrived
      const on = !!(shipTex && shipTex.ready);
      gl.uniform1f(U.texOn, on ? 1 : 0);
      gl.activeTexture(gl.TEXTURE27); gl.bindTexture(gl.TEXTURE_2D_ARRAY, on ? shipTex.a : null); gl.uniform1i(U.shipA, 27);
      gl.activeTexture(gl.TEXTURE28); gl.bindTexture(gl.TEXTURE_2D_ARRAY, on ? shipTex.s : null); gl.uniform1i(U.shipS, 28);
      gl.activeTexture(gl.TEXTURE0);
    }
    setUwUniforms(gl, prog, uwCache, globalThis.__oceanUWFull); // #76
    if (globalThis.__oceanUWFull && globalThis.__oceanRaysBind) globalThis.__oceanRaysBind(prog); // 34.33: the shafts on the hull
    tris(); gl.bindVertexArray(null);
    if (m.S && boat && Number.isFinite(boat.yaw)) globalThis.__oceanSail = { ...pose, yaw: boat.yaw, flap: reduce ? 0 : 1 };
  },
  // #144 B: the boat's fitted shadow map. An ortho box on the mesh's bounding sphere (rest pose + 1 m for the cloth and
  // the anchor) along the clock sun, its own 2048² depth target, the posed caster (the last draw's sails, flag, anchor)
  // with a slope-scaled polygon offset. Called from light.js inside its shadow pass (standard depth, the clock sun up).
  fitShadow(dir, boat) {
    if (!BOAT_SHMAP || !U.boatSh || !shP || !lastPose || !ready()) return;
    const b = bshTex(BOAT_SH); if (b.size !== BOAT_SH) return;
    if (!b.fb) {
      b.fb = gl.createFramebuffer(); gl.bindFramebuffer(gl.FRAMEBUFFER, b.fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, b.tex, 0);
      gl.drawBuffers([gl.NONE]); gl.readBuffer(gl.NONE);
      b.fbOk = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
      const p3 = gl.createProgram(); gl.attachShader(p3, sh(gl.VERTEX_SHADER, SHADOW_VS)); gl.attachShader(p3, sh(gl.FRAGMENT_SHADER, BOAT_SH_FS));
      for (const a of ["pos", "nrm", "sail", "clA", "clB"]) { const l = gl.getAttribLocation(prog, a); if (l >= 0) gl.bindAttribLocation(p3, l, a); }
      gl.linkProgram(p3);
      if (!gl.getProgramParameter(p3, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p3) || "boat shadow map link failed");
      assertFragmentSamplers(gl, p3, BOAT_SH_FS, "boat shadow map");
      const u = (n) => gl.getUniformLocation(p3, n);
      b.prog = { prog: p3, mvp: u("uMVP"), sail: u("uSail"), sailT: u("uSailT"), flap: u("uFlap"), wind2: u("uWind2"), flagP: u("uFlagP"), anchorP: u("uAnchorP"), anchorA: u("uAnchorA") };
      let lo = [1e9, 1e9, 1e9], hi = [-1e9, -1e9, -1e9];
      for (let i = 0; i < m.P.length; i += 3) for (let k = 0; k < 3; k++) { lo[k] = Math.min(lo[k], m.P[i + k]); hi[k] = Math.max(hi[k], m.P[i + k]); }
      const c = [0, 1, 2].map((k) => (lo[k] + hi[k]) / 2);
      let r = 0; for (let i = 0; i < m.P.length; i += 3) r = Math.max(r, Math.hypot(m.P[i] - c[0], m.P[i + 1] - c[1], m.P[i + 2] - c[2]));
      b.c = c; b.R = Math.max(r + 1, 12); // at least 12 m (~1.2 cm texels on the sloop): finer only aliases its thin stays
      b.timer = gl.getExtension("EXT_disjoint_timer_query_webgl2");
    }
    const t0 = performance.now();
    if (b.timer && b.q && gl.getQueryParameter(b.q, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(b.timer.GPU_DISJOINT_EXT)) b.gpuMs = gl.getQueryParameter(b.q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(b.q); b.q = null;
    }
    const q = b.timer && !b.q ? gl.createQuery() : null; if (q) gl.beginQuery(b.timer.TIME_ELAPSED_EXT, q);
    const M = boat.matrix(), c = b.c, R = b.R;
    const w = [0, 1, 2].map((k) => M[k] * c[0] + M[4 + k] * c[1] + M[8 + k] * c[2] + M[12 + k]);
    const l = Math.hypot(dir[0], dir[1], dir[2]) || 1, s = [dir[0] / l, dir[1] / l, dir[2] / l];
    const view = lookAt([w[0] + s[0] * 2 * R, w[1] + s[1] * 2 * R, w[2] + s[2] * 2 * R], w, Math.abs(s[1]) > 0.95 ? [0, 0, 1] : [0, 1, 0]);
    b.vp = mul(ortho(-R, R, -R, R, 0.95 * R, 3.05 * R), view);
    b.texM = (2 * R) / BOAT_SH; b.zM = 2.1 * R; // ortho depth -1..1 over 2.1 R: one unit of [0, 1] depth is 2.1 R metres
    const cull = gl.isEnabled(gl.CULL_FACE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, b.fb);
    gl.viewport(0, 0, BOAT_SH, BOAT_SH); gl.scissor(0, 0, BOAT_SH, BOAT_SH);
    gl.depthMask(true); gl.enable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(1.5, 2.0);
    gl.useProgram(b.prog.prog); gl.bindVertexArray(vao); attribGen();
    motion(b.prog, lastPose);
    gl.uniformMatrix4fv(b.prog.mvp, false, mul(b.vp, M));
    gl.drawArrays(gl.TRIANGLES, 0, m.count);
    gl.bindVertexArray(null);
    gl.disable(gl.POLYGON_OFFSET_FILL); gl.polygonOffset(0, 0);
    if (cull) gl.enable(gl.CULL_FACE);
    if (q) { gl.endQuery(b.timer.TIME_ELAPSED_EXT); b.q = q; }
    b.on = true; b.cpuMs = performance.now() - t0;
    globalThis.__boatShCost = { gpuMs: b.gpuMs, cpuMs: b.cpuMs, texM: b.texM, R, size: BOAT_SH, timer: !!b.timer, fbOk: b.fbOk, c: b.c };
  },
  castShadow(prog, mvpLoc, mvp) {
    if (!ready()) return;
    // #68 the posed caster: the pose the last draw used (sim time, the wind, the anchor's swing); before the
    // first draw there is none and the rest pose is cast as before
    if (shP && lastPose) {
      gl.useProgram(shP.prog); gl.bindVertexArray(vao); attribGen();
      motion(shP, lastPose);
      gl.uniformMatrix4fv(shP.mvp, false, mvp);
      gl.drawArrays(gl.TRIANGLES, 0, m.count);
      gl.bindVertexArray(null);
      gl.useProgram(prog);
      return;
    }
    gl.useProgram(prog);
    gl.bindVertexArray(vao);
    gl.uniformMatrix4fv(mvpLoc, false, mvp);
    gl.drawArrays(gl.TRIANGLES, 0, m.count);
    gl.bindVertexArray(null);
  } };
}
// #118 the galleon's texture arrays: the albedo layers (sRGB, AO in alpha) and the surface layers (linear data), from
// galleon.glb's extras.layers ("galleon/<mat>-a.webp", "-s.webp" by material), decoded without colour conversion or
// premultiplication, mipmapped, anisotropic. ready once every layer is in.
function loadShipTex(gl, layers, SZ = 2048, key = "__galleonTex") { // #146 the sloop's are 1024²
  const A = layers.filter((f) => /-a\.webp$/.test(f)), S = layers.filter((f) => /-s\.webp$/.test(f)), LV = Math.log2(SZ) + 1;
  const mk = (fmt, n) => { const t = gl.createTexture(); gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.texStorage3D(gl.TEXTURE_2D_ARRAY, LV, fmt, SZ, SZ, n); return t; };
  gl.activeTexture(gl.TEXTURE27);
  const st = { a: mk(gl.SRGB8_ALPHA8, A.length), s: mk(gl.RGBA8, S.length), ready: false, left: A.length + S.length, bytes: 0 };
  const aniso = gl.getExtension("EXT_texture_filter_anisotropic");
  const finish = () => {
    gl.activeTexture(gl.TEXTURE27);
    for (const t of [st.a, st.s]) {
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, t); gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT); gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
      if (aniso) gl.texParameterf(gl.TEXTURE_2D_ARRAY, aniso.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
    }
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.activeTexture(gl.TEXTURE0);
    st.ready = true; globalThis[key] = { ready: true, bytes: st.bytes };
  };
  const put = (tex, layer, url) => fetch(url).then((r) => { if (!r.ok) throw new Error(url + " " + r.status); return r.blob(); })
    .then((b) => { st.bytes += b.size; return createImageBitmap(b, { premultiplyAlpha: "none", colorSpaceConversion: "none" }); })
    .then((img) => {
      gl.activeTexture(gl.TEXTURE27); gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
      gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, SZ, SZ, 1, gl.RGBA, gl.UNSIGNED_BYTE, img);
      if (img.close) img.close();
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, null); gl.activeTexture(gl.TEXTURE0);
      if (--st.left === 0) finish();
    });
  const base = "assets/", v = "?v=0.13.1";
  Promise.all([...A.map((f, i) => put(st.a, i, base + f + v)), ...S.map((f, i) => put(st.s, i, base + f + v))])
    .catch((e) => console.warn("galleon textures not loaded:", e && e.message));
  return st;
}
export { FS as BOAT_FS, FS_TEX as BOAT_FS_TEX };
