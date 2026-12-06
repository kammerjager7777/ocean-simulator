// #76 the view from under the water: what the photo free camera (#75) sees once its eye is below the local,
// waved surface. Nothing here runs, and no shader branch it adds is taken, while the eye is in the air
// (uUW.x = 0), so the above-water look is the 34.31 one.
//
// The water is the same water the sea already draws: the wall's Beer-Lambert absorption aW and backscatter bb
// (view.js seafloorShade, with the Clarity / Secchi slider through waterFromZsd), Kd = 1.15 aW + bb per
// channel (about 0.41 / 0.076 / 0.029 per metre at the default 22.3 m Secchi: a Jerlov type I-II ocean, reds
// gone in a few metres, blue last), and the horizontal radiance just under the surface the cut wall shows
// (its topC). From that:
//
//   - fog: what lies L metres from the eye keeps exp(-c L) of itself (c = UW_C x Kd per channel, the
//     beam attenuation: 2.2 x by default, so about 0.17 / m in green, a 20 m look is ~3% of the object)
//     and takes the water's own path radiance for the rest (uwInf: the light left at that depth, brighter
//     looking up, dark looking down, a forward-scatter glow toward the refracted sun);
//   - the surface seen from below (uwSurface, in the sea shader): Snell's window. The ray is refracted out
//     through the live normal (the big grid's normal plus the chop patch), so inside the ~97 degree cone it
//     shows the sky and the sun, and outside it total internal reflection shows the darker water below;
//   - the floor seen directly (uwFloor): the sand lit by the sunlight left at its drawn depth and the floor
//     caustic, then the fog;
//   - a backdrop (the water beyond anything drawn), drawn instead of the sky where the ray starts in water;
//   - marine snow: GPU points in a 16 m box that wraps round the eye (no buffer, no texture);
//   - the waterline (uwSplit): with the eye within 10 cm of the local surface plane the split is the plane's
//     own horizon, one clean line on the screen with a thin meniscus; deeper every ray starts in the water.
//     A ray up from the water that misses the drawn mesh (near plane, edge) meets the flat plane: the window.
//
// No new sea sampler: the programs here sample nothing, the sea shader only adds uniforms.
const Q = () => (typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams());
const num = (name, def, lo, hi) => { const q = Q().get(name); const v = Number(q); return q !== null && q !== "" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def; };
export const UW_KNOBS = Object.freeze({
  c: num("uwc", 2.2, 0.5, 6),          // beam attenuation per Kd
  expo: num("uwexpo", 0.86, 0.1, 4),   // as PHYS_EXPO
  lev: num("uwlev", 0.75, 0.05, 4),    // the water's path radiance against the cut wall's top colour
  snow: Math.round(num("uwsnow", 2400, 0, 20000)),
  sky: num("uwsky", 1.0, 0.1, 4),
  lens: 0.1,                           // the waterline: the eye straddles the surface within this (m)
  horizon: 20,                         // and the split sits on the surface's horizon seen at this distance (m)
  adapt: num("uwadapt", 0.6, 0, 1),        // #78 addendum: share of the depth's dimming (exp(-Kd.g z)) the exposure takes back
  adaptMax: num("uwadaptmax", 12, 1, 100), // and at most this much
  bedRelief: num("uwbedrelief", 3.0, 0, 20), // pass 2: the bed's slope, x this, in its light from above (the dunes are ~1-3 deg)
  bedAo: num("uwbedao", 0.5, 0, 1),         // pass 2: the reef heads' contact shade on the bed, under the water
  deepG: num("uwdeepg", 0.35, 0, 1),         // pass 2: the water's light keeps at least this green / blue at depth
  nadir: num("uwnadir", 0.055, 0, 0.3),   // #78 addendum: the path radiance straight down, against 0.30 at the horizon (was 0.012)
  downk: num("uwdownk", 5.0, 0.5, 20),     // and how fast it falls below the horizon (was 9)
  dbg: Math.round(num("uwdbg", 0, 0, 1)), // 1: the surface from below paints foam weight red, a TIR facet inside the window green
  // #99 (0.11): ?uw011=old is the 0.10 underwater look (veil floor, 2.2 Kd beam, two-colour window, hard window edge)
  v011: Q().get("uw011") !== "old",
  win: num("uwwin", 2.0, 0.3, 4),        // #99 the window's sky against the 0.10 level (pass 2: 2.0, whiter at the tone map)
  hull: num("uwhull", 1.6, 0.3, 8),
  // #107 (0.11.1): the water's own light under the surface is the sea's colour seen from above (the same Rinf, deep-water
  // plunge tint, low-sun warmth and storm slate as the sea's body), scaled (4.5) so the water seen level at 1.5 m
  // is the colour of the sea seen from 2 m above it (hue 208 vs 211, measured).
  // ?uwcol=old: the 0.11 teal (the cut wall's top colour)
  col: Q().get("uwcol") !== "old",
  // #107 pass 2: 3.6 with the bed's returned light in it (refitted to the same match: default dE 3.1, clarity 40 2.2)
  colK: num("uwcolk", Q().get("uwp2") !== "old" && Q().get("uwsee") !== "old" && Q().get("uw011") !== "old" && Q().get("uwcolbed") !== "old" ? 3.6 : 4.5, 0.2, 10),
  colSky: num("uwcolsky", 0.012, 0, 0.5), // and the share of the sky's light the sea's colour from above carries (its Fresnel sheen)
  // #108 (0.11.1): Snell's window shows the scene above the water: the sky dome (its gradient, clouds and sun) and the
  // boat above the surface, drawn each frame into a cube round the point of the surface over the eye (UW_KNOBS.envN per
  // face) and read along each pixel's refracted ray. ?uwsee=old: the 0.11 window (the dome's look-alike, no boat).
  see: Q().get("uwsee") !== "old" && Q().get("uw011") !== "old",
  envN: Math.round(num("uwenv", 1024, 64, 2048)),
  seeK: num("uwseek", 1.0, 0.2, 4),       // the window's sky against the sky seen from the air (1: the same on screen)
  // #108 pass 2 (0.11.1): ?uwp2=old is the first pass window (no island in it; the water's path light added over it)
  p2: Q().get("uwp2") !== "old" && Q().get("uwsee") !== "old" && Q().get("uw011") !== "old",
  isle: Q().get("uwisle") !== "old",      // the island above the water in the window's cube (?uwisle=old: sky and boat only)
  winTr: Q().get("uwwintr") !== "old",
  hullP: Q().get("uwhullp") !== "old",
  colBed: Q().get("uwcolbed") !== "old",  // #107 pass 2: the bed's returned light in the water's own (?uwcolbed=old: Rinf alone)
  colLow: Q().get("uwcollow") !== "old",  // #107 pass 2: the water's light in the colour of the light that went in (?uwcollow=old: noon's)    // the hull lit as rho x what reaches it (no 1.6 gain, no +0.25 sun spread) (?uwhullp=old: first pass)    // the window's sky as transmitted only: (1 - F) x exp(-c L) (?uwwintr=old: + the path light)
  cbb: num("uwcbb", 1.0, 0, 20),         // #99 pass 2 the share of backscatter in the image contrast's loss (c ~ a + cbb bb)      // #99 pass 2 the hull's lit wood: radiance = rho E (was 5x: the hull matched the water)
});
// Shared GLSL: uniforms and functions only (no sampler, no in / out), so it goes into the sea shader (ES 1
// style, translated) and the programs below alike.
export const UW_GLSL = `
uniform vec4 uUW;      // x: 1 when the eye is in or at the water, y: the local surface height at the eye, z: c / Kd, w: exposure
uniform vec3 uUWKd;    // diffuse attenuation per channel (1/m)
uniform vec3 uUWTop;   // the water's horizontal radiance just under the surface (linear)
uniform vec4 uUWSun;   // xyz: the sun in air, w: daylight 0..1
uniform vec3 uUWEye;
uniform vec3 uUWHor; uniform vec3 uUWZen; // the sky seen out through the window (linear)
uniform vec3 uUWTint;  // dayTint
uniform vec3 uUWBed;   // x: the drawn floor's height under the eye, y: the floor's gain (SF_GAIN), z: the drawn block's half side (m)
#define UW_DBG ${UW_KNOBS.dbg}
#define UW011 ${UW_KNOBS.v011 ? 1 : 0}
#define UW_SEE ${UW_KNOBS.see ? 1 : 0}
#define UW_WINTR ${UW_KNOBS.p2 && UW_KNOBS.winTr ? 1 : 0}
#define UW_HULLP ${UW_KNOBS.p2 && UW_KNOBS.hullP ? 1 : 0}
#if UW_SEE && defined(UW_ENV)
uniform samplerCube uUWEnv; // #108 the scene above the water (display-encoded), on texture unit UW_ENV_UNIT
uniform float uUWEnvOn;
#endif
uniform vec3 uUWC;     // #99 beam attenuation per channel (1/m): absorption + scattering, red ~0.4 in clear water
uniform vec3 uUWCld;   // #99 the dome's clouds for the window: xy drift, z cover (0..1)
uniform vec4 uUWHull;  // #99 pass 2: the hull for the TIR mirror: x, z, cos yaw, sin yaw (bow along (cos, -sin))
uniform vec4 uUWHull2; // x: half length, y: half beam, z: draft, w: 1 when there is a boat
#define UW_GD0 ${(0.30 - UW_KNOBS.nadir).toFixed(4)}
#define UW_GDK ${UW_KNOBS.downk.toFixed(4)}
#define UW_GDN ${UW_KNOBS.nadir.toFixed(4)}
#define UW_BED_RELIEF ${UW_KNOBS.bedRelief.toFixed(4)}
#define UW_BED_AO ${UW_KNOBS.bedAo.toFixed(4)}
#define UW_DEEP_G ${UW_KNOBS.deepG.toFixed(4)}
float uwCiW = 0.0;     // #99 the incidence's change across the pixel (the sea fragment sets it before uwSurface)
float uwWin = 0.0;     // #108 pass 2: how much of the pixel is Snell's window (uwSurface sets it; uwFog then adds no path light there)
float uwDbgT;          // uwdbg=1: how much of the pixel is a TIR facet inside the window
// 34.33: the god-ray shafts fade out along each view ray as it nears the drawn block's edge (from 30% of the way to
// it), so the floor and the surface meet the backdrop past them (which has no shafts) without a dark band where the
// meshes end; a fraction of the way, not metres, so near the horizon the fade still spans many pixels.
float uwEdgeK(vec3 p) {
  vec2 d = p.xz - uUWEye.xz;
  vec2 f = (sign(d) * uUWBed.z - uUWEye.xz) / max(abs(d), vec2(1e-3)) * sign(d);
  return 1.0 - smoothstep(0.3, 1.0, 1.0 / max(min(f.x, f.y), 1e-3));
}
// The waterline split, as the ray's dir.y: a ray below it starts in the water. With the eye more than UW_LENS under
// (over) the local surface plane, every ray starts in (out of) the water; within it the split is where the plane
// is seen UW_HORIZON metres off (on the water's own horizon, dz = 0: dir.y 0), sweeping to all-water / all-air
// as the eye goes through the lens.
float uwSplit() {
  float dz = uUW.y - uUWEye.y;
  return dz / max(${UW_KNOBS.horizon.toFixed(1)} * (1.0 - abs(dz) / ${UW_KNOBS.lens.toFixed(3)}), 1e-4);
}
float uwWaterPx(vec3 dir) { return step(dir.y, uwSplit()); }
// The refracted sun under the water, toward the sun (up).
vec3 uwSunDown() {
  vec3 Ls = normalize(uUWSun.xyz);
  vec3 r = refract(-Ls, vec3(0.0, 1.0, 0.0), 1.0 / 1.333);
  return r.y < -0.02 ? -r : vec3(0.0, 1.0, 0.0);
}
// #99 beam attenuation per channel
vec3 uwCK() {
#if UW011
  return uUWC;
#else
  return uUWKd * uUW.z;
#endif
}
// The water's path radiance seen along dir from depth y (what an endless path of it looks like).
vec3 uwInf(vec3 dir, float y) {
  float z = max(uUW.y - y, 0.0);
  vec3 lev = uUWTop * exp(-uUWKd * z);
  // Pass 2: with the Kd table alone, green is ~2% of blue by 80 m (navy, red 0, green ~0). Scattering (and Raman) keeps
  // some green in the deep light: green holds at least UW_DEEP_G of blue's level, relative to their ratio at the top.
  lev.g = max(lev.g, UW_DEEP_G * lev.b * uUWTop.g / max(uUWTop.b, 1e-4));
  float up = dir.y;
  // 34.32 polish: the light comes from above. Looking up is the bright direction (2.3 x the horizontal top colour
  // straight up, as before); the horizon is a third of that; looking down falls to near black, and the down path
  // is the light that came the long way through the water, so it is bluer as well as darker (exp(-Kd 4 m) at
  // straight down: reds 0.2, greens 0.74, blues 0.89 of the level, then x 0.03).
  // 34.32 fix: below the horizon the path radiance falls off fast (0.30 at the horizon, ~0.13 at 6 degrees down,
  // ~0.03 at 17, 0.012 floor), so looking down is clearly darker than looking toward the surface; and the down
  // filter takes blue no further than green (blue-green, not royal blue).
  float dn = clamp(-up, 0.0, 1.0);
#if UW011
  // #99 pass 2: the horizontal light brighter (0.45, was 0.30: the side view from 2 m read dark) and a gentler fall
  // below it (half the steepness): near the surface the water all round is lit
  float gU = 0.45 + 1.85 * up * smoothstep(0.0, 1.0, up);
#else
  float gU = 0.30 + 2.0 * up * smoothstep(0.0, 1.0, up);
#endif
  // #78 addendum: straight down was 0.012 (25x under the horizon: black, so from near the surface nothing but the shafts
  // and the unlit reef heads showed). The upwelling of clear water is a few times under the horizontal radiance, not 25:
  // 0.30 at the horizon to 0.055 straight down, still clearly the dark direction. It is the veil that hides a deep floor.
#if UW011
  float gD = (0.45 - UW_GDN) * exp(-0.5 * UW_GDK * dn) + UW_GDN; // continuous with gU at the horizon
#else
  float gD = UW_GD0 * exp(-UW_GDK * dn) + UW_GDN;
#endif
  vec3 g = up >= 0.0 ? vec3(gU) : gD * exp(-max(uUWKd, vec3(uUWKd.g)) * 4.0 * dn);
  float cs = dot(dir, uwSunDown());
  // #78: Henyey-Greenstein g 0.87 (was 0.75), as the god-ray march: 0.019 at 90 degrees, ~20 toward the sun (held at 6
  // below), on the same 0.1792 (1 - g^2) scale as before.
  float ph = 0.04357 / pow(1.7569 - 1.74 * cs, 1.5);
#if UW011
  // #99 the up-looking glow is capped (3, was 6) so a near object against the window stays darker than the window
  return lev * (g + clamp(uUWSun.w, 0.0, 1.0) * 0.5 * min(ph, 3.0) * mix(1.0, 0.3, dn));
#else
  return lev * (g + clamp(uUWSun.w, 0.0, 1.0) * 0.5 * min(ph, 6.0) * mix(1.0, 0.3, dn));
#endif
}
#if UW_HULLP
// #108 pass 2: the water in front of something that hides the window (the hull seen from below or the side). uwInf's
// up-looking brightness is the window itself (sky and sun seen through the water), not light scattered into the path;
// with the window behind the hull the path holds only the scattered light: the horizontal level (0.45) and the sun's
// forward glow, as any other direction does. So the veil over a hull seen looking up is not the window's brightness.
vec3 uwFogOcc(vec3 lin, vec3 p) {
  vec3 d = p - uUWEye; float L = length(d);
  vec3 dir = d / max(L, 1e-4);
  vec3 cB = uwCK();
  vec3 T = exp(-mix(cB, max(cB, vec3(cB.g)), clamp(-dir.y * 3.0, 0.0, 1.0)) * L);
  float yS = uUWEye.y + dir.y * min(L, 4.0);
  vec3 P = dir.y > 0.0 ? uwInf(dir, yS) - uUWTop * exp(-uUWKd * max(uUW.y - yS, 0.0)) * 1.85 * dir.y * smoothstep(0.0, 1.0, dir.y) : uwInf(dir, yS);
  return lin * T + P * (1.0 - T);
}
#endif
// What lies at p, of linear colour lin, seen from the eye through the water.
vec3 uwFog(vec3 lin, vec3 p) {
  vec3 d = p - uUWEye; float L = length(d);
  vec3 dir = d / max(L, 1e-4);
  // looking down, blue is lost as fast as green (the deep's blue-green), so the far floor fades into the dark
  // down path instead of keeping a royal-blue tint through 20 m of water.
  vec3 cB = uwCK();
  vec3 T = exp(-mix(cB, max(cB, vec3(cB.g)), clamp(-dir.y * 3.0, 0.0, 1.0)) * L);
  float yS = uUWEye.y + dir.y * min(L, 4.0);       // the path radiance is mostly the first few metres'
#if UW_WINTR
  // #108 pass 2: through the window the sky is seen by what the water passes of it, exp(-c L) per channel; the light
  // the water scatters into that short upward path is a few percent of the window's (the side-scattered share of
  // b L ~ 0.05 at 3 m), not the horizontal equilibrium radiance uwInf is (that made the window brighter than the sky
  // and green-cyan: measured sRGB (73, 173, 214) under a (62, 114, 171) sky at 3 m)
  return lin * T + uwInf(dir, yS) * (1.0 - T) * (1.0 - uwWin);
#else
  return lin * T + uwInf(dir, yS) * (1.0 - T);
#endif
}
// The sky outside, seen through Snell's window along t (in the air, upward).
#if UW011
// #99 the dome's own sky: its gradient (pow 0.55) and its drifting clouds (the same fbm on t.xz / (0.35 + y), sky.js
// SKY_FS), brighter overall (UW_WIN) so the window is the brightest thing under the water
float uwH(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float uwVn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(uwH(i), uwH(i + vec2(1.0, 0.0)), f.x), mix(uwH(i + vec2(0.0, 1.0)), uwH(i + vec2(1.0, 1.0)), f.x), f.y); }
float uwFbm(vec2 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += a * uwVn(p); p = mat2(1.6, 1.2, -1.2, 1.6) * p + 3.1; a *= 0.5; } return s; }
vec3 uwSky(vec3 t) {
  float y = clamp(t.y, 0.0, 1.0);
  vec3 s = mix(uUWHor, uUWZen, pow(y, 0.55));
  vec2 cp = t.xz / (0.35 + y) * 1.6 - uUWCld.xy;
  float n = uwFbm(cp + 0.25 * vec2(uwFbm(cp * 0.7 + 5.0), uwFbm(cp * 0.7 + 9.0)));
  float th = mix(0.52, 0.2, uUWCld.z);
  float cov = smoothstep(th, th + 0.28, n);
  float sd = max(dot(t, normalize(uUWSun.xyz)), 0.0), day = clamp(uUWSun.w, 0.0, 1.0);
  vec3 lit = mix(uUWHor * 1.08 + 0.05 * day, vec3(0.92, 0.94, 0.97) * (0.3 + 0.7 * day), 0.35) * (1.0 + 0.6 * pow(sd, 6.0));
  s = mix(s, lit, cov * mix(0.32, 0.6, uUWCld.z));
  return ${UW_KNOBS.win.toFixed(3)} * s + day * (1.0 - 0.8 * cov) * (vec3(1.0, 0.97, 0.9) * (40.0 * pow(sd, 1500.0) + 0.5 * pow(sd, 40.0)));
}
#else
vec3 uwSky(vec3 t) {
  vec3 s = mix(uUWHor, uUWZen, sqrt(clamp(t.y, 0.0, 1.0)));
  float sd = max(dot(t, normalize(uUWSun.xyz)), 0.0);
  return s + clamp(uUWSun.w, 0.0, 1.0) * (vec3(1.0, 0.97, 0.9) * (40.0 * pow(sd, 1500.0) + 0.5 * pow(sd, 40.0)));
}
#endif
// #108 the window's sky along t: the cube of the scene above the water where it is drawn (the program defines UW_ENV),
// taken back through uwOut's tint, shoulder and exposure so it shows on screen as the dome and the boat show from the
// air (the window keeps their contrast), with the refracted sun's glare on top; else the dome's look-alike.
vec3 uwSkyWin(vec3 t) {
#if UW_SEE && defined(UW_ENV)
  if (uUWEnvOn > 0.5) {
    vec3 y = min(pow(texture(uUWEnv, t).rgb, vec3(2.2)) / max(uUWTint, vec3(0.05)), vec3(0.97));
    vec3 e = y / (1.0 - 0.35 * y) / max(uUW.w, 1e-3);
    float sd = max(dot(t, normalize(uUWSun.xyz)), 0.0), day = clamp(uUWSun.w, 0.0, 1.0);
    // the glare only where the dome's own sun shows (white in the cube: not behind cloud, the boat or the horizon)
    vec3 sc = texture(uUWEnv, normalize(uUWSun.xyz)).rgb;
    float vis = smoothstep(0.85, 0.98, min(sc.r, min(sc.g, sc.b)));
    return ${UW_KNOBS.seeK.toFixed(3)} * e + day * vis * vec3(1.0, 0.97, 0.9) * (40.0 * pow(sd, 1500.0) + 0.5 * pow(sd, 40.0));
  }
#endif
  return uwSky(t);
}
// The surface seen from below at p, normal n (up). Linear, before the fog.
vec3 uwBed(vec3 rho, vec3 p, vec3 caus, float gain);
vec3 uwSurface(vec3 n, vec3 p) {
  vec3 I = normalize(p - uUWEye);
  if (dot(I, n) < 0.02) n = normalize(n + I * (0.02 - dot(I, n)));
  vec3 r = reflect(I, -n);
  // what the mirror shows: the water below, and in the shallows the sand (at the floor's height under the eye)
  vec3 refl = uwInf(r, p.y);
  if (r.y < -0.02) {
    float tb = max(p.y - uUWBed.x, 0.0) / -r.y;
    vec3 q = p + r * tb;
    vec3 T = exp(-uwCK() * tb);
    refl = uwBed(vec3(0.42, 0.40, 0.33), q, vec3(1.0), uUWBed.y) * T + refl * (1.0 - T);
  }
  // 34.32 polish: faint moving wave texture on the mirror (the facets that lean toward the light above are lighter),
  // so the water outside the window is not flat patches.
  float sl = n.x * 0.6 + n.z * 0.8;
#if UW011
  // #99 pass 2: a gentler swing (it made whole facets flip light and dark: the marble), and option C: the hull
  // (an ellipsoid of the hull's length, beam and draft) seen in the mirror, a dark shape fogged by the way to it
  refl *= clamp(1.0 + 0.9 * sl + 0.5 * (1.0 - n.y), 0.85, 1.15);
  if (uUWHull2.w > 0.5 && r.y < 0.0) {
    vec2 dq = p.xz - uUWHull.xy;
    vec2 fw = vec2(uUWHull.z, -uUWHull.w), sd = vec2(uUWHull.w, uUWHull.z);
    vec3 o3 = vec3(dot(dq, fw) / uUWHull2.x, p.y / uUWHull2.z, dot(dq, sd) / uUWHull2.y);
    vec3 d3 = vec3(dot(r.xz, fw) / uUWHull2.x, r.y / uUWHull2.z, dot(r.xz, sd) / uUWHull2.y);
    float qa = dot(d3, d3), qb = dot(o3, d3), qc = dot(o3, o3) - 1.0, disc = qb * qb - qa * qc;
    if (disc > 0.0) {
      float th = (-qb - sqrt(disc)) / qa;
      if (th > 0.0) {
        vec3 hp = p + r * th;
        vec3 hullC = vec3(0.07, 0.08, 0.075) * (0.9 * uwInf(vec3(0.0, 1.0, 0.0), hp.y) * 0.5 + 0.5 * uwInf(-r, hp.y)) * ${UW_KNOBS.hull.toFixed(3)};
        vec3 Th = exp(-uwCK() * th);
        refl = mix(refl, hullC * Th + uwInf(r, p.y) * (1.0 - Th), smoothstep(0.0, 0.2, disc));
      }
    }
  }
#else
  refl *= clamp(1.0 + 2.2 * sl + 1.5 * (1.0 - n.y), 0.65, 1.45);
#endif
  // 34.32 fix: a steep facet inside the flat surface's window (I.y past the critical cosine) that still reflects
  // totally is not a dark hole: it mirrors the bright window round it, so it reads as soft whitish light.
  // 34.33: fully, and as bright as the window's own sky (it was 0.75 x the horizon, darker than the sky round it).
#if UW011
  float inW = 0.0; // #99 no flat whitish patches: the softened edge below does that job
#else
  float inW = smoothstep(0.69, 0.80, I.y);
#endif
  vec3 skyW = mix(uUWHor, uUWZen, 0.5);
  refl = mix(refl, mix(skyW, vec3(dot(skyW, vec3(0.333))), 0.4) * (0.3 + 0.7 * clamp(uUWSun.w, 0.0, 1.0)), inW);
  // Snell's window, soft: the refracted ray by hand, with k clamped at the critical angle (the ray grazes the
  // horizon there instead of vanishing), the window's weight a small smoothstep on cos(incidence) about the
  // critical cosine (0.661), and a bright, slightly bloomed ring of the compressed horizon sky on the edge.
  const float ETA = 1.333, COSC = 0.6614;
  float ci = dot(I, n);
  float k = 1.0 - ETA * ETA * (1.0 - ci * ci);
  float cT = sqrt(max(k, 0.0));
  vec3 t = normalize(ETA * I + (cT - ETA * ci) * n + vec3(0.0, 1e-3, 0.0));
#if UW011
  // #99 the edge widened by how fast the incidence changes across the pixel, and at least +-3 degrees' worth: a big
  // swell facet near the critical angle blends instead of flipping whole (the marbled swirl)
  float ew = 0.045 + 1.5 * uwCiW; // uwCiW: fwidth of the incidence, set by the sea's fragment shader (0 elsewhere)
  // pass 2: the window's weight from the normal pulled 40% toward flat: big swell facets ripple its edge rather than
  // flipping whole facets between window and mirror (the refraction itself keeps the full normal)
  float ciW = dot(I, normalize(mix(n, vec3(0.0, 1.0, 0.0), 0.4)));
#if UW_WINTR
  // #108 pass 2: the soft edge moved out past the critical angle: inside it the window is whole, so what sits just over
  // the horizon (the island, a few degrees up at most, squeezed into the window's last few degrees) is seen, not half
  // mixed into the mirror; past it the clamped ray shows the horizon itself (the compressed ring, from the cube)
  float win = smoothstep(COSC - 1.6 * ew, COSC + 0.012, ciW);
#else
  float win = smoothstep(COSC - ew, COSC + ew, ciW);
#endif
#else
  float win = smoothstep(COSC - 0.012, COSC + 0.02, ci);
#endif
  float F = 0.02 + 0.98 * pow(1.0 - clamp(cT, 0.0, 1.0), 5.0);
  float wT = win * (1.0 - F);
  float rq = (ci - COSC - 0.03) / 0.035; float ring = exp(-rq * rq);
#if UW_WINTR
  // #108 pass 2: the window facet passes (1 - F) of the sky (F ~ 2% looking straight up) and mirrors F of the water
  uwWin = win;
  vec3 c = mix(refl, (1.0 - F) * uwSkyWin(t) + F * refl, win);
#else
  vec3 c = mix(refl, uwSkyWin(t), clamp(wT * 1.15, 0.0, 1.0));
#endif
  uwDbgT = inW * (1.0 - clamp(wT * 1.15, 0.0, 1.0));
#if UW_WINTR
  return c; // the edge's light is the horizon the clamped ray reads (no ring added)
#endif
  return c + ring * 0.45 * mix(uUWHor, vec3(dot(uUWHor, vec3(0.333))), 0.4) * (0.3 + 0.7 * clamp(uUWSun.w, 0.0, 1.0));
}
// A cheap waved normal for the surface where no mesh is drawn (the backdrop): a few moving procedural waves along
// the wind's rough direction, steepness like the live sea's, no texture. dist fades it toward flat far off.
vec3 uwWaveN(vec2 xz, float t, float dist) {
  vec2 g = vec2(0.0);
  vec4 K = vec4(0.62, 1.07, 1.83, 3.1), A = vec4(0.085, 0.06, 0.04, 0.025);
  vec2 d0 = vec2(0.8, 0.6), d1 = vec2(0.45, 0.89), d2 = vec2(0.97, -0.24), d3 = vec2(-0.3, 0.95);
  float w0 = sqrt(9.81 * K.x), w1 = sqrt(9.81 * K.y), w2 = sqrt(9.81 * K.z), w3 = sqrt(9.81 * K.w);
  g += d0 * A.x * cos(K.x * dot(d0, xz) - w0 * t);
  g += d1 * A.y * cos(K.y * dot(d1, xz) - w1 * t + 1.3);
  g += d2 * A.z * cos(K.z * dot(d2, xz) - w2 * t + 4.1);
  g += d3 * A.w * cos(K.w * dot(d3, xz) - w3 * t + 2.2);
  g *= 1.6 * (1.0 - smoothstep(25.0, 140.0, dist));
  return normalize(vec3(-g.x, 1.0, -g.y));
}
// A bed (or a reef head) of reflectance rho at p seen from under the water, before the fog: the sun left at its depth
// (caus: the caustic and the shadow), and the water's own light from above. gain: the floor's SF_GAIN.
vec3 uwBed(vec3 rho, vec3 p, vec3 caus, float gain) {
  float z = max(uUW.y - p.y, 0.0);
  float mu = max(uwSunDown().y, 0.25);
  float day = clamp(uUWSun.w, 0.0, 1.0);
  // 34.32 fix: the bed is lit at the water's own level, not the air's (it was royal blue and brighter than the
  // water above): the sun x 0.15, the water's light from above x 0.45 of before.
  vec3 sun = gain * 0.24 * day * mu * exp(-uUWKd * z / mu) * caus;
  return rho * (sun + 0.72 * uwInf(vec3(0.0, 1.0, 0.0), p.y));
}
// Foam (or spray) seen from below at p: the daylight diffused through it, soft and whitish, before the fog.
vec3 uwFoam(vec3 p) {
  float day = clamp(uUWSun.w, 0.0, 1.0);
  // 34.33: foam under daylight is lit by the sun and the whole sky, so from below it is brighter than the window's
  // sky behind it, not half of it (the dark blotches inside the window in 34.32 were the foam patches).
  vec3 skyW = mix(uUWHor, uUWZen, 0.5);
  return vec3(0.92, 0.96, 1.0) * (dot(skyW, vec3(0.333)) * (0.15 + 1.15 * day) + 1.2 * uwInf(vec3(0.0, 1.0, 0.0), p.y));
}
vec3 uwOut(vec3 lin) {
  vec3 e = lin * uUW.w;
  e = e / (1.0 + 0.35 * e);
  return pow(max(e, 0.0), vec3(1.0 / 2.2)) * uUWTint;
}
`;

// Per frame, from the clarity and the clock: the uniforms above. waterFromZsd is view.js's.
// o (#107): { H: the water's depth under the eye (m), warm: __oceanSky.warm, storm: 0..1, slate: [linear slate, dim] }
export function uwParams(clarity, waterFromZsd, sunAir, sunC, day, tint, skyHorM, skyZenM, o) {
  const w = waterFromZsd(clarity);
  const aW = [0.35 + w.t * 0.03, 0.06 + w.t * 0.05, 0.02 + w.t * 0.12].map((v) => v * w.sa);
  const bbK = 0.0035 + 0.012 * w.t;
  const bb = [0.0005 + bbK * 0.75, 0.0011 + bbK * 1.75, 0.0024 + bbK * 0.9].map((v) => v * w.sb);
  const Kd = aW.map((a, i) => 1.15 * a + bb[i]);
  const sc = sunC || [1, 1, 1];
  // the wall's topC: 0.54 x 0.33 bb / (1.15 a + bb) x the sun's colour (20%) x 2.2 x (3.2, 3.0, 1.9)
  // #99 pass 2: the water's own light bluer and brighter (it read teal-grey and dark from 2 m): clear-water radiance
  // peaks in the blue
  const tk = UW_KNOBS.v011 ? [3.2, 2.8, 2.7] : [3.2, 3.0, 1.9], levK = UW_KNOBS.v011 ? 1.7 : 1;
  let top = Kd.map((k, i) => levK * UW_KNOBS.lev * 0.54 * 0.33 * bb[i] / k * (0.8 + 0.2 * sc[i]) * 2.2 * tk[i] * Math.max(0.03, day));
  if (UW_KNOBS.col && UW_KNOBS.v011) top = uwBodyAbove(Kd, bb, sc, { ...(o || {}), horM: skyHorM, zenM: skyZenM, sunY: sunAir ? sunAir[1] / (Math.hypot(sunAir[0], sunAir[1], sunAir[2]) || 1) : null }).map((v) => UW_KNOBS.colK * v);
  const hor = [0.6627, 0.7961, 0.8784].map((v, i) => UW_KNOBS.sky * 1.15 * v * (skyHorM ? skyHorM[i] : 1));
  const zen = [0.3098, 0.5608, 0.7686].map((v, i) => UW_KNOBS.sky * 1.15 * v * (skyZenM ? skyZenM[i] : 1));
  // #99 beam attenuation c = a + b per channel: absorption plus a little scattering, no more than the 0.10 2.2 Kd
  // (red ~0.42 /m in clear water, was ~0.9; green and blue as before)
  // pass 2: most scattering is to small angles and keeps the image, so the contrast falls with ~a + 2.5 bb: a dark hull
  // keeps ~16% (green) to 37% (blue) of its contrast at 20 m in the default water (green 0.093 /m, blue 0.049)
  const C = aW.map((a, i) => Math.min(UW_KNOBS.c * Kd[i], a + 0.01 + UW_KNOBS.cbb * bb[i]));
  return { Kd, C, top, hor, zen, sun: [sunAir[0], sunAir[1], sunAir[2], day], tint: tint || [1, 1, 1] };
}

// #107 the sea's body as the sea shader draws it from above over deep water (view.js PHYS_SEA: Rinf, the plunge tint
// past 6-22 m of depth, the sun's colour, the low sun's warm dim body, the storm's slate and overcast upwelling), linear
// and before the exposure (the same PHYS_EXPO the underwater exposure starts from) and dayTint (uwOut applies it too).
export function uwBodyAbove(Kd, bb, sc, o) {
  const H = Number.isFinite(o.H) ? o.H : 1000, pl = Math.min(1, Math.max(0, (H - 6) / 16)), plunge = pl * pl * (3 - 2 * pl);
  const PT = [0.38, 0.55, 0.95];
  let b = Kd.map((k, i) => 0.54 * 0.33 * bb[i] / k * (1 + plunge * (PT[i] - 1)) * (0.8 + 0.2 * sc[i]));
  if (UW_KNOBS.p2 && UW_KNOBS.colBed) {
    // #107 pass 2: the light the bed sends back up is in the water's light too (the sea seen from above carries it: R =
    // Rinf + (rho - Rinf) exp(-2 Kd H), view.js): in clear water over a 60 m floor blue keeps 16% of the sand's
    // return (Kd 0.015), so clear water is the brighter blue it is from above (the first pass took Rinf alone, which
    // falls with the clarity: clarity 40 was darker under the water than the default)
    const rho = [0.312, 0.504, 0.408]; // SAND_ALBEDO x SAND_K
    b = b.map((v, i) => { const Rc = 0.33 * bb[i] / Kd[i] * (1 + plunge * (PT[i] - 1)); return v + 0.54 * (rho[i] - Rc) * Math.exp(-2 * Kd[i] * H) * (0.8 + 0.2 * sc[i]); });
  }
  if (UW_KNOBS.p2 && UW_KNOBS.colLow && o.sunY != null) {
    // #107 pass 2: the light in the water is the light that went in: the sun (its colour, on the surface by its height)
    // and the sky (35% horizon, 65% zenith; a fifth of noon's light), relative to noon, its colour only (dayTint does
    // the dimming). At 11:00 it is 1; with the sun low the water's own light takes the warm sun and the sky.
    const hM0 = o.horM || [1, 1, 1], zM0 = o.zenM || [1, 1, 1], sinE = Math.max(0, o.sunY);
    const E = sc.map((v, i) => (v * sinE / 0.425 + 0.25 * (0.35 * hM0[i] + 0.65 * zM0[i])) / 1.25);
    const lumE = Math.max(1e-4, 0.2126 * E[0] + 0.7152 * E[1] + 0.0722 * E[2]);
    b = b.map((v, i) => v * (E[i] / lumE) / (0.8 + 0.2 * sc[i]));
  }
  const w = o.warm, low = w ? Math.min(1, Math.max(0, w[3] || 0)) : 0;
  if (low > 0) { const HS = [0.578, 0.723, 0.831], LW = [0.72, 0.5, 0.32]; b = b.map((v, i) => v + low * (v * LW[i] + w[i] * HS[i] * 0.06 - v)); }
  // the sky's light in it, as the sea's own sky reflection (skyLin, seen at ~40 degrees: sqrt(r.y) 0.77) at UW_KNOBS.colSky
  const hM = o.horM || [1, 1, 1], zM = o.zenM || [1, 1, 1], SH = [0.36, 0.70, 0.68], SZ = [0.05, 0.35, 0.37];
  let sky = SH.map((v, i) => v * hM[i] + 0.77 * (SZ[i] * zM[i] - v * hM[i]));
  if (low > 0) { const HS = [0.578, 0.723, 0.831], ZW = [0.06, 0.16, 0.32]; sky = sky.map((v, i) => { const h = w[i] * HS[i]; return v + low * (h + 0.77 * (zM[i] * ZW[i] - h) - v); }); }
  b = b.map((v, i) => v + UW_KNOBS.colSky * sky[i]);
  const st = Math.min(1, Math.max(0, +o.storm || 0));
  if (st > 0 && o.slate) {
    const [sl, dim] = o.slate, lum = (a) => 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2], k = dim * lum(b) / lum(sl);
    b = b.map((v, i) => (v + st * (sl[i] * k - v)) * (1 - 0.5 * st)); // (the sea from above keeps 0.25 of its upwelling, but its grey sheen lifts it)
  }
  return b;
}

// #108 the env cube's texture unit (no other pass uses it), and a program that reads the cube: its sampler is set to the
// unit once at link time (a samplerCube left on unit 0 next to a sampler2D there is a draw error).
export const UW_ENV_UNIT = 27;
export const UW_ENV_DEF = UW_KNOBS.see ? "#define UW_ENV 1\n" : "";
export function uwEnvSampler(gl, program) {
  if (!program || !UW_KNOBS.see) return;
  const l = gl.getUniformLocation(program, "uUWEnv"); if (!l) return;
  const was = gl.getParameter(gl.CURRENT_PROGRAM); gl.useProgram(program); gl.uniform1i(l, UW_ENV_UNIT); gl.useProgram(was);
}
// The cube itself: allocated on first use. render(o, faces) binds each face in turn and calls draw(vp) for it (face 3, -y,
// is only cleared: a refracted ray always goes up); side faces are scissored to their upper half (and a margin).
const CUBE_FACES = [[[1, 0, 0], [0, -1, 0]], [[-1, 0, 0], [0, -1, 0]], [[0, 1, 0], [0, 0, 1]], [[0, -1, 0], [0, 0, -1]], [[0, 0, 1], [0, -1, 0]], [[0, 0, -1], [0, -1, 0]]];
export function createUwEnv(gl, depthFormat) {
  const N = UW_KNOBS.envN;
  let tex = null, fb = null, rb = null;
  return {
    N,
    render(o, mkVP, draw) {
      if (!tex) {
        tex = gl.createTexture(); gl.activeTexture(gl.TEXTURE0 + UW_ENV_UNIT); gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex);
        for (let i = 0; i < 6; i++) gl.texImage2D(gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, 0, gl.RGBA8, N, N, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_CUBE_MAP, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.activeTexture(gl.TEXTURE0);
        rb = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, rb); gl.renderbufferStorage(gl.RENDERBUFFER, depthFormat, N, N); gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        fb = gl.createFramebuffer();
      }
      const vpWas = gl.getParameter(gl.VIEWPORT), ccWas = gl.getParameter(gl.COLOR_CLEAR_VALUE), scWas = gl.isEnabled(gl.SCISSOR_TEST), boxWas = gl.getParameter(gl.SCISSOR_BOX);
      gl.activeTexture(gl.TEXTURE0 + UW_ENV_UNIT); gl.bindTexture(gl.TEXTURE_CUBE_MAP, null); gl.activeTexture(gl.TEXTURE0); // not bound while drawn into
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb); gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, rb);
      gl.viewport(0, 0, N, N); gl.clearColor(0, 0, 0, 1);
      for (let i = 0; i < 6; i++) {
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_CUBE_MAP_POSITIVE_X + i, tex, 0);
        gl.disable(gl.SCISSOR_TEST); gl.depthMask(true); gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);
        if (i === 3) continue;
        const [f, up] = CUBE_FACES[i];
        if (i !== 2) { gl.enable(gl.SCISSOR_TEST); gl.scissor(0, 0, N, (N >> 1) + 8); } // side faces: world up is screen down
        draw(mkVP([o[0], o[1], o[2]], [o[0] + f[0], o[1] + f[1], o[2] + f[2]], up));
      }
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(vpWas[0], vpWas[1], vpWas[2], vpWas[3]); gl.clearColor(ccWas[0], ccWas[1], ccWas[2], ccWas[3]);
      if (scWas) { gl.enable(gl.SCISSOR_TEST); gl.scissor(boxWas[0], boxWas[1], boxWas[2], boxWas[3]); } else gl.disable(gl.SCISSOR_TEST);
      gl.activeTexture(gl.TEXTURE0 + UW_ENV_UNIT); gl.bindTexture(gl.TEXTURE_CUBE_MAP, tex); gl.activeTexture(gl.TEXTURE0);
      return true;
    },
  };
}

export function setUwUniforms(gl, program, cache, u) {
  let L = cache.get(program);
  if (!L) { L = {}; for (const n of ["uUW", "uUWKd", "uUWTop", "uUWSun", "uUWEye", "uUWHor", "uUWZen", "uUWTint", "uUWBed", "uUWC", "uUWCld", "uUWHull", "uUWHull2", "uUWEnv", "uUWEnvOn"]) L[n] = gl.getUniformLocation(program, n); cache.set(program, L); }
  if (!L.uUW) return;
  if (L.uUWEnv) { gl.uniform1i(L.uUWEnv, UW_ENV_UNIT); gl.uniform1f(L.uUWEnvOn, u && u.on && u.envOn ? 1 : 0); }
  if (!u || !u.on) { gl.uniform4f(L.uUW, 0, 0, UW_KNOBS.c, UW_KNOBS.expo); return; }
  const p = u.p;
  // #78 addendum: the eye adapts with depth (a diver's eye, a camera's exposure), part of the way: the scene still
  // dims, as exp(-(1 - adapt) Kd z) instead of exp(-Kd z), so a deep floor can be seen once the path to it is short.
  const zE = Math.max((u.h ?? 0) - (u.eye ? u.eye[1] : 0), 0);
  const ad = Math.min(UW_KNOBS.adaptMax, Math.exp(UW_KNOBS.adapt * p.Kd[1] * zE));
  gl.uniform4f(L.uUW, 1, u.h, UW_KNOBS.c, UW_KNOBS.expo * ad);
  gl.uniform3fv(L.uUWKd, p.Kd); gl.uniform3fv(L.uUWTop, p.top); gl.uniform4fv(L.uUWSun, p.sun);
  if (L.uUWBed) gl.uniform3f(L.uUWBed, u.floorY ?? -40, u.gain ?? 1, u.half ?? 125);
  if (L.uUWC) gl.uniform3fv(L.uUWC, p.C || p.Kd.map((k) => k * UW_KNOBS.c));
  if (L.uUWHull2) { // #99 pass 2 the hull for the mirror (u.boat: x, z, yaw, length, sloop)
    const b = u.boat;
    if (b && UW_KNOBS.v011) { gl.uniform4f(L.uUWHull, b.x, b.z, Math.cos(b.yaw || 0), Math.sin(b.yaw || 0)); const sd = b.isSloop && globalThis.__oceanSloop; gl.uniform4f(L.uUWHull2, sd ? sd.half : b.isSloop ? 4 : 10.25, sd ? sd.halfBeam : b.isSloop ? 1.4 : 3.6, sd ? sd.draft : b.isSloop ? 1.1 : 2.3, 1); } // #146 the Grab3D sloop: its own waterline and draft
    else gl.uniform4f(L.uUWHull2, 1, 1, 1, 0);
  }
  if (L.uUWCld) { // the dome's drift (v23hooks.js drawSkyDome) and cover (#105 Weather, 0 when it is not there)
    const s = globalThis.__oceanSky, w = (s && s.wind) || [0.004, 0.0015], T = (typeof performance !== "undefined" ? performance.now() : 0) / 1000;
    gl.uniform3f(L.uUWCld, w[0] * T, w[1] * T, Math.min(1, Math.max(0, (s && s.cloudCover) || 0)));
  }
  gl.uniform3fv(L.uUWEye, u.eye); gl.uniform3fv(L.uUWHor, p.hor); gl.uniform3fv(L.uUWZen, p.zen); gl.uniform3fv(L.uUWTint, p.tint);
}

const SCREEN_VS = `#version 300 es
uniform mat4 uInvVP;
out vec3 vDir;
void main() {
  vec2 q = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2)) * 2.0 - 1.0;
  gl_Position = vec4(q, 0.0, 1.0);
  vec4 a = uInvVP * vec4(q, 0.5, 1.0);
  vDir = a.xyz / a.w;
}`;
// mode 0: the backdrop (the water past everything drawn, where a ray starts in water); 1: the waterline's meniscus.
const SCREEN_FS = `#version 300 es
precision highp float;
${UW_ENV_DEF}${UW_GLSL}
uniform float uMode; uniform float uPixA; uniform float uT;
in vec3 vDir;
out vec4 o;
void main() {
  vec3 dir = normalize(vDir - uUWEye);
  if (uMode < 0.5) {
    if (uwWaterPx(dir) < 0.5) discard;
    // A ray up from under the plane meets the surface's underside: Snell's window and its mirror (flat), through the
    // water on the way. Only a ray that never reaches it (into the deep) is the water's own endless path.
    float dz = uUW.y - uUWEye.y;
    vec3 lin;
    if (dir.y > 1e-4 && dz > 0.0) { vec3 p = uUWEye + dir * (dz / dir.y); lin = uwFog(uwSurface(uwWaveN(p.xz, uT, dz / dir.y), p), p); }
    else lin = uwInf(dir, uUWEye.y + dir.y * 4.0);
    o = vec4(uwOut(lin), 1.0);
    return;
  }
  // the meniscus: on the split itself, a band a few pixels wide (dir.y is the angle there, near the horizon)
  float s = dir.y - uwSplit();
  float px = uPixA;
  float a = 1.0 - smoothstep(0.6 * px, 3.5 * px, abs(s));
  if (a < 0.004) discard;
  vec3 c = s < 0.0 ? vec3(0.02, 0.07, 0.08) : vec3(0.75, 0.86, 0.88);
  float k = s < 0.0 ? 0.6 : 0.35;
  o = vec4(c * uUWTint, a * k);
}`;
// Marine snow: point i of N, a fixed spot in a B-metre box drifting slowly (sinking, swaying), wrapped round the
// eye so the box follows it. Lit by the light left at its depth, with forward scatter toward the sun; fogged.
const SNOW_VS = `#version 300 es
${UW_GLSL}
uniform mat4 uVP; uniform float uT; uniform float uPx; uniform float uB;
out vec3 vC; out float vA; out float vSoft;
float h1(float n) { return fract(sin(n * 12.9898) * 43758.5453); }
void main() {
  float i = float(gl_VertexID);
  vec3 b = vec3(h1(i + 0.13), h1(i + 7.71), h1(i + 3.37)) * uB;
  float ph = h1(i + 5.5) * 6.2832;
  vec3 drift = vec3(0.05 * sin(0.23 * uT + ph), -0.018 - 0.02 * h1(i + 9.1), 0.05 * cos(0.19 * uT + 1.7 * ph)) * uT;
  vec3 p = uUWEye + mod(b + drift - uUWEye + 0.5 * uB, uB) - 0.5 * uB;
  vec4 c = uVP * vec4(p, 1.0);
  gl_Position = c;
  float d = length(p - uUWEye);
  float under = step(p.y, uUW.y - 0.05);
  float r = mix(0.005, 0.016, h1(i + 2.2) * h1(i + 4.4));        // grain radius, m
  float sz = 2.0 * r * uPx / max(d, 0.05);
  // 34.32 polish: a shallow depth of field. Grains nearer than ~1.5 m blur into larger, softer discs (the same light
  // spread over the bigger disc, so they do not flare); far ones stay the grain's own size, at least a pixel.
  float coc = 1.6 * uPx * 0.004 * max(1.5 - d, 0.0) / max(d, 0.1);
  float szB = min(sz + coc, 22.0);
  gl_PointSize = max(szB, 1.0) * under;
  vSoft = clamp(coc / max(szB, 1.0), 0.0, 1.0);
  float fadeEdge = 1.0 - smoothstep(0.38 * uB, 0.5 * uB, d);     // no pop at the box's wrap
  vec3 dir = (p - uUWEye) / max(d, 1e-3);
  float z = max(uUW.y - p.y, 0.0);
  float cs = dot(-dir, -uwSunDown());
  float phs = 0.0784 / pow(1.5625 - 1.5 * cs, 1.5);
  vec3 lit = uUWTop * exp(-uUWKd * z) * (1.2 + 3.0 * clamp(uUWSun.w, 0.0, 1.0) * min(phs, 6.0)) * 2.5;
  vec3 T = exp(-uwCK() * d);
  vC = lit;
  vA = fadeEdge * under * min(1.0, sz * sz) * dot(T, vec3(0.2, 0.5, 0.3)) * 1.15 * mix(1.0, 0.45, vSoft) * (1.0 + 0.6 * (1.0 - smoothstep(0.5, 3.0, d)));
  if (under < 0.5) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}`;
const SNOW_FS = `#version 300 es
precision highp float;
${UW_GLSL}
in vec3 vC; in float vA; in float vSoft;
out vec4 o;
void main() {
  vec2 q = gl_PointCoord * 2.0 - 1.0;
  float a = (1.0 - smoothstep(mix(0.35, 0.0, vSoft), 1.0, dot(q, q))) * vA;
  if (a < 0.003) discard;
  o = vec4(uwOut(vC), a);
}`;

function compile(gl, type, src) {
  const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
  if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) console.error("underwater shader compile error: " + gl.getShaderInfoLog(s));
  return s;
}
function link(gl, vs, fs) {
  const p = gl.createProgram(); gl.attachShader(p, compile(gl, gl.VERTEX_SHADER, vs)); gl.attachShader(p, compile(gl, gl.FRAGMENT_SHADER, fs)); gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) console.error("underwater program link error: " + gl.getProgramInfoLog(p));
  return p;
}

export function createUnderwater(gl) {
  const screen = link(gl, SCREEN_VS, SCREEN_FS), snow = link(gl, SNOW_VS, SNOW_FS);
  uwEnvSampler(gl, screen);
  const vao = gl.createVertexArray();
  const cache = new Map();
  const SL = { inv: gl.getUniformLocation(screen, "uInvVP"), mode: gl.getUniformLocation(screen, "uMode"), pixA: gl.getUniformLocation(screen, "uPixA"), t: gl.getUniformLocation(screen, "uT") };
  const NL = { vp: gl.getUniformLocation(snow, "uVP"), t: gl.getUniformLocation(snow, "uT"), px: gl.getUniformLocation(snow, "uPx"), b: gl.getUniformLocation(snow, "uB") };
  const t0 = performance.now();
  // mode 0 backdrop (after the sky, before the scene), 1 the meniscus (last). u: { on, h, eye, p }, inv: inverse view-projection.
  function screenPass(mode, u, inv, pixA) {
    gl.useProgram(screen); gl.bindVertexArray(vao);
    setUwUniforms(gl, screen, cache, u);
    gl.uniformMatrix4fv(SL.inv, false, inv); gl.uniform1f(SL.mode, mode); gl.uniform1f(SL.pixA, pixA); gl.uniform1f(SL.t, ((performance.now() - t0) / 1000) % 4000);
    const dt = gl.isEnabled(gl.DEPTH_TEST), bl = gl.isEnabled(gl.BLEND);
    gl.disable(gl.DEPTH_TEST); gl.depthMask(false);
    if (mode > 0) { gl.enable(gl.BLEND); gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE); } else gl.disable(gl.BLEND);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.depthMask(true); if (dt) gl.enable(gl.DEPTH_TEST); if (bl) gl.enable(gl.BLEND); else gl.disable(gl.BLEND);
  }
  function drawSnow(u, vp, pxScale) {
    if (!UW_KNOBS.snow || u.eye[1] > u.h) return;
    gl.useProgram(snow); gl.bindVertexArray(vao);
    setUwUniforms(gl, snow, cache, u);
    gl.uniformMatrix4fv(NL.vp, false, vp); gl.uniform1f(NL.t, ((performance.now() - t0) / 1000) % 4000);
    gl.uniform1f(NL.px, pxScale); gl.uniform1f(NL.b, 16);
    const bl = gl.isEnabled(gl.BLEND);
    gl.enable(gl.DEPTH_TEST); gl.depthMask(false); gl.enable(gl.BLEND);
    gl.blendFuncSeparate(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA, gl.ZERO, gl.ONE);
    gl.drawArrays(gl.POINTS, 0, UW_KNOBS.snow);
    gl.depthMask(true); if (!bl) gl.disable(gl.BLEND);
  }
  return {
    backdrop: (u, inv) => screenPass(0, u, inv, 0),
    meniscus: (u, inv, pixA) => screenPass(1, u, inv, pixA),
    snow: drawSnow,
    set: (program, u) => setUwUniforms(gl, program, cache, u),
  };
}
