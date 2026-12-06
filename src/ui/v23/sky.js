// v30.25 sky & time (sketch-ui-spec §7, §8.6). The time model and the colour keys; publishes, every frame,
// globalThis.__oceanSky (dome + reflection + glitter keys), __oceanSun (the light: sun by day, the full
// moon opposite it by night) and __oceanDay (the v30.22b sea tint). 11:00 is the approved look: identity.
const LAT = (20 * Math.PI) / 180, D2R = Math.PI / 180;
export const elevAt = (min) => Math.asin(Math.cos(LAT) * Math.cos(((min / 60 - 12) * 15) * D2R)); // equinox (radians)
// The geometric sun (unit vector toward it) at clock min: latitude LAT, equinox, in the
// compass ring's world frame (arrow.js: N = +X, E = +Z, S = -X, W = -Z). In local south / east /
// up terms the hour angle h gives (sin LAT cos h, -sin h, cos LAT cos h), so it rises due east,
// culminates toward the south at 90 - LAT degrees and sets due west, a great circle with no
// azimuth seam at midnight. (Issue #27: it used to be a linear 180 degree azimuth sweep around
// noon at -Z, compass W: it rose in the north, set in the south, and the linear sweep pulled the
// whole path toward the -Z side: at 09:00 45 degrees from the noon azimuth, where the real sun
// is 71, 19 from due east.) Its elevation is elevAt.
// Shadows, the dome disc, the dial and (refracted) the caustics and light shafts all use it; the
// shading light __oceanSun keeps its azimuth with the art-directed lower elevation.
export function sunVector(min) {
  const h = ((min / 60 - 12) * 15) * D2R, c = Math.cos(h);
  return [-Math.sin(LAT) * c, Math.cos(LAT) * c, -Math.sin(h)];
}
// #147 the celestial sphere at clock min: the matrix (column-major mat3) from equatorial coordinates (X toward RA 0h,
// Y toward RA 6h, Z the north celestial pole) to the world frame above. At the equinox the sun sits at RA 0h, so the
// local sidereal time is the sun's hour angle h, and a star at (RA a, Dec d) has hour angle h - a: its column X is
// sunVector itself, the pole is (cos LAT, sin LAT, 0) (Polaris at altitude LAT, due north), and the sky turns with
// the sun and the moon on the same clock.
export function celMatrix(min) {
  const h = ((min / 60 - 12) * 15) * D2R, ch = Math.cos(h), sh = Math.sin(h), sl = Math.sin(LAT), cl = Math.cos(LAT);
  return [-sl * ch, cl * ch, -sh, -sl * sh, cl * sh, ch, cl, sl, 0];
}
export const azAt = (min) => { const h = ((min / 60 - 12) * 15) * D2R; return Math.atan2(Math.sin(h), Math.cos(h) * Math.sin(LAT)); };
const hex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
const lin = (c) => c.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
// GAD §7 keys: zenith, horizon, disc, glitter tint, glitter intensity
const K = {
  dawn: { zen: "#2F4673", hor: "#F4B183", disc: "#FFD49A", glit: "#FFC27A", gi: 0.65 },
  noon: { zen: "#3F78B5", hor: "#C8DDEB", disc: "#FFF7E8", glit: "#FFF4DC", gi: 1.0 },
  dusk: { zen: "#283766", hor: "#F08A4B", disc: "#FFA24A", glit: "#FF9E5A", gi: 0.75 },
  night: { zen: "#060B18", hor: "#1A2740", disc: "#F2EEDF", glit: "#CFDAEA", gi: 0.08 },
};
// #89 the moon path: bright silver-white (it was 0.08 of the noon glitter, a faint grey trace). ?glint=old keeps the old keys.
const GLINT_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("glint") === "old";
if (!GLINT_OLD) Object.assign(K.night, { glit: "#E8EEF8", gi: 0.7 });
// #145 night: ?night=old is the 0.13.1 night (these keys, the cloud tint, the glitter, the boat's fixed light and the
// full moon); ?boatlight=old keeps only the boat's old light. ?moonphase=0..1 (0 new moon, 1 full, the default) dims the
// moon's light on the boat and its glitter, and hides the disc at 0.
const NQ = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const NIGHT_OLD = NQ.get("night") === "old";
export const BOATLIGHT_OLD = NIGHT_OLD || NQ.get("boatlight") === "old";
export const MOON_PHASE = NIGHT_OLD || NQ.get("moonphase") === null || !Number.isFinite(Number(NQ.get("moonphase"))) ? 1 : Math.min(1, Math.max(0, Number(NQ.get("moonphase"))));
// a darker blue-black night: horizon #1A2740 -> #0B1220, zenith #060B18 -> #03060E; the moon path 0.7 -> 0.25 of the noon
// glitter at full moon (times the phase below)
if (!NIGHT_OLD) Object.assign(K.night, { zen: "#03060E", hor: "#0B1220", gi: GLINT_OLD ? K.night.gi : 0.25 });
for (const k of Object.values(K)) for (const c of ["zen", "hor", "disc", "glit"]) k[c] = lin(hex(k[c]));
// #11 the storm sky (?sky=storm at load; the Storm preset switches it at run time through setStormSky): overcast,
// no sun disc, no moon, no stars, no glitter, no warm low-sun tint. The colours are view.js's storm sky
// (display sRGB #70747F horizon, #5C5E69 zenith); the clock still runs and still dims the day.
const STORM_DISP = { hor: [0.439, 0.455, 0.498], zen: [0.36, 0.37, 0.41] };
const STORM_SKY = { hor: lin(STORM_DISP.hor), zen: lin(STORM_DISP.zen), disp: STORM_DISP };
let stormSky = typeof location !== "undefined" && new URLSearchParams(location.search).get("sky") === "storm";
export const isStormSky = () => stormSky;
export function setStormSky(on) { stormSky = !!on; }
// #105 (0.11) Weather: cloud cover in okta (0-8, the dome's clouds) and a continuous storm 0-1 (the overcast grey,
// no sun, the sea's slate water, no glitter, caustics or shafts, by degrees: what the storm switch did at 1). Weather
// never touches the wind or the swell. ?weather011=old: the 0.10 sky (its clouds, the storm on or off only).
// ?wx=<preset> / ?okta= / ?wxstorm= set it at load.
export const WX_OLD = typeof location !== "undefined" && new URLSearchParams(location.search).get("weather011") === "old";
export const WX_PRESETS = {
  clear: { name: "Clear", okta: 0, storm: 0 },
  fair: { name: "Fair", okta: 3, storm: 0 },
  overcast: { name: "Overcast", okta: 8, storm: 0.5 },
  showers: { name: "Showers", okta: 6, storm: 0.3 },
  squall: { name: "Squall", okta: 7, storm: 0.75 },
  storm: { name: "Storm", okta: 8, storm: 1 },
};
const wx = { okta: 3, storm: 0 };
{
  const q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
  const p = WX_PRESETS[q.get("wx")]; if (p) { wx.okta = p.okta; wx.storm = p.storm; }
  const o = Number(q.get("okta")), k = Number(q.get("wxstorm"));
  if (q.get("okta") !== null && Number.isFinite(o)) wx.okta = Math.min(8, Math.max(0, Math.round(o)));
  if (q.get("wxstorm") !== null && Number.isFinite(k)) wx.storm = Math.min(1, Math.max(0, k));
}
// the weather in force: the Storm sea preset (and ?sky=storm) is full storm under 8 okta
export const weatherNow = () => (stormSky ? { okta: 8, storm: 1, forced: true } : { okta: wx.okta, storm: wx.storm, forced: false });
export const weatherPreset = () => { const w = weatherNow(); for (const [k, p] of Object.entries(WX_PRESETS)) if (p.okta === w.okta && Math.abs(p.storm - w.storm) < 1e-3) return k; return null; };
export function setWeather(o) {
  if (stormSky) { const w = weatherNow(); wx.okta = w.okta; wx.storm = w.storm; stormSky = false; } // an edit leaves the Storm's sky
  if (o.okta !== undefined) wx.okta = Math.min(8, Math.max(0, Math.round(o.okta)));
  if (o.storm !== undefined) wx.storm = Math.min(1, Math.max(0, Number(o.storm)));
}
const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * t);
// v30.22b sea tint, kept (approved): identity at or above the 11:00 elevation
// #145 the floor 0.55 -> 0.40 once the boat and the sky went darker (?night=old: 0.55)
const SEA_NIGHT = NIGHT_OLD ? 0.55 : 0.40;
function dayTint(m) {
  const e = elevAt(m) / D2R, e0 = elevAt(660) / D2R;
  if (Math.abs(m - 660) < 0.5 || e >= e0) return null;
  // Deep night is the approved moonlit floor (0.55, slight cool shift). It used to be the
  // same curve through golden hour, and at 18:25 (sun about -6°) that multiply is ~0.13
  // on the already-tonemapped sea while the sky dome is left at full orange.
  const legacy = () => {
    const b0 = 0.1 + 0.9 * (0.5 * sm(-8, 4, e) + 0.5 * sm(2, e0, e));
    const b = Math.max(b0, SEA_NIGHT * (1 - sm(-12, -3, e)));
    const n = 1 - sm(-7, 6, e);
    return [b * (1 - 0.08 * n), b * (1 - 0.03 * n), b * (1 + 0.06 * n)];
  };
  if (e <= -10) return legacy();
  // Direct sun falls with elevation. The sky does not: it is the light on the water
  // once the sun is low, so the sea stays dimmer than noon without going black.
  const mu = Math.max(0, Math.sin(e * D2R));
  const muN = Math.sin(Math.max(1e-3, e0 * D2R));
  const sky = 0.62 + 0.38 * sm(-2, 18, e);
  const b = Math.min(1, 0.25 * (mu / muN) + 0.75 * sky);
  const lifted = [b, b, b];
  if (e >= -6) return lifted;
  const t = sm(-10, -6, e);
  return legacy().map((v, i) => v + (lifted[i] - v) * t);
}
// #145 the light on the boat (boatView), relative to 11:00 (1 there), from the clear-sky keys (the weather does not
// change it): amb, the sky's light (the horizon and zenith keys over noon's, half desaturated, plus the moonlit and
// starlit sky at night); lightC, the direct light's colour x intensity (the sun's colour and a fade over its last
// degrees by day, the moon's x phase by night; it lights from __oceanSun, which is the moon then); sunUp, the true
// sun's elevation 0..1 (the water's bounce). null with ?boatlight=old: the boat keeps its fixed light.
const MOON_C = [0.75, 0.82, 1.0], MOON_I = 0.035;
function boatLight(m, e, key, ident) {
  if (BOATLIGHT_OLD) return null;
  if (ident) return { amb: [1, 1, 1], lightC: [1, 1, 1], sunUp: 1 };
  const noon = K.noon, Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];
  const r = key.hor.map((v, i) => 0.4 * v / noon.hor[i] + 0.6 * key.zen[i] / noon.zen[i]), y = Y(r);
  const nw = 1 - sm(-12, -4, e); // how much of the night sky there is
  const amb = r.map((v, i) => Math.min(1.25, 0.5 * (v + y) + nw * (AMB_MOON[i] * MOON_PHASE + AMB_STAR[i])));
  const sunI = sm(-0.5, 8, e), sc = key.disc.map((v, i) => Math.min(1.6, v / noon.disc[i]));
  const moonI = MOON_I * MOON_PHASE * (1 - sm(-6, 0, e));
  const lightC = sc.map((v, i) => v * sunI + MOON_C[i] * moonI);
  return { amb, lightC, sunUp: sm(-2, 4, e) };
}
const AMB_MOON = [0.008, 0.010, 0.016], AMB_STAR = [0.002, 0.0025, 0.004];
export function skyAt(m) {
  const e = elevAt(m) / D2R, morning = m < 720;
  const tw = morning ? K.dawn : K.dusk;
  let key = {};
  const blend = (a, b, t) => { for (const c of ["zen", "hor", "disc", "glit"]) key[c] = mix(a[c], b[c], t); key.gi = a.gi + (b.gi - a.gi) * t; };
  if (e <= -4) blend(K.night, tw, sm(-12, -4, e)); else if (e <= 4) blend(tw, tw, 0); else blend(tw, K.noon, sm(4, 35, e));
  const night = elevAt(m) < 0; // one shared crossing for path, dial, dome and light
  key.disc = night ? K.night.disc : key.disc;
  if (night) { key.glit = K.night.glit; key.gi = K.night.gi; }
  return { e, key, night, morning };
}
// The sun and the moon are directions on the distant sky, fixed by the sundial.
// The dome paints the disc on the view ray that matches that direction, so the
// body has no distance: zooming or shifting the eye does not slide it or change
// its angular size, and turning the camera moves it the way the sky moves.
// A previous path rewrote the direction every frame so a stylized screen point
// stayed put. That is what fought the orbit. ?sunarc=screen is the old fallback.
export const SUNARC = typeof location !== "undefined" && new URLSearchParams(location.search).get("sunarc") === "screen" ? "screen" : "world"; // v30.24: Michael picked world (default)
const EMAX = elevAt(720);

export const arcH = (m) => { const h = m / 60; return elevAt(m) >= 0 ? h : h < 12 ? h + 12 : h - 12; }; // hours on the day arc 6..18
export const isSunUp = (m) => elevAt(m) >= 0;
export function arcGeo(W, H) { return { x0: 0.035 * W, x1: 0.965 * W, yb: 0.66 * H, yt: 0.1 * H }; }
export function arcScreen(h, W, H) { const g = arcGeo(W, H), u = (h - 6) / 12; return [g.x0 + (g.x1 - g.x0) * u, g.yb - (g.yb - g.yt) * Math.max(0, Math.sin(elevAt(h * 60)) / Math.sin(EMAX))]; }
// world arc: screen px of arc hour h (6..18), or null when its azimuth is more than 100 deg off the camera's heading
export function worldArcScreen(m, W, H, V, VI) {
 const d=trueDir(m); if(!d||!VI)return null;
 const f=rayDir(W/2,H/2,V,VI), r=rayDir(W*.75,H/2,V,VI), af=Math.atan2(f[2],f[0]);
 const wrap=x=>Math.atan2(Math.sin(x),Math.cos(x)),sgn=Math.sign(wrap(Math.atan2(r[2],r[0])-af))||1;
 const rel=sgn*wrap(Math.atan2(d[2],d[0])-af);if(Math.abs(rel)>Math.PI*.58)return null;
 const g=arcGeo(W,H),hw=(g.x1-g.x0)/2,yn=elevAt(m)/EMAX;
 // A full 24 h ellipse: midnight is bottom; noon top. Its x coordinate follows
 // azimuth, not the old hour-folded day path, so there is no midnight azimuth jump.
 const horizon=elevAt(m);
 return [W/2+(rel/(Math.PI/2))*hw,g.yb-(g.yb-g.yt)*Math.abs(yn)];
}
export function rayDir(x, y, V, VI) { // screen px -> unit world view-ray direction
  const nx = (x / V.cw) * 2 - 1, ny = 1 - (y / V.ch) * 2, m = VI;
  const un = (z) => { const w = m[3] * nx + m[7] * ny + m[11] * z + m[15]; return [(m[0] * nx + m[4] * ny + m[8] * z + m[12]) / w, (m[1] * nx + m[5] * ny + m[9] * z + m[13]) / w, (m[2] * nx + m[6] * ny + m[10] * z + m[14]) / w]; };
  const a = un(-1), b = un(1), d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d) || 1; return [d[0] / l, d[1] / l, d[2] / l];
}
// warm (sunrise / sunset) weight: full from a low sun through civil twilight, gone by 24 deg
// and by the time the sky is the night key. 11:00 and midnight both stay at 0.
export const warmW = (e) => (e >= 6 ? 1 - sm(6, 24, e) : e >= -4 ? 1 : e <= -9 ? 0 : sm(-9, -4, e));
let V0 = null;
// World azimuth of the sun at clock min: atan2(z, x) of sunVector. Noon is compass south, the
// block's -X face normal (issue #27; it was -Z, which the compass ring labels W). The default
// orbit (yaw 0.75) looks toward bearing 227, so the noon sun is 47 degrees to its left (it was
// 43 to the right). The ?sunarc=screen fallback keeps the v30.23 screen-relative azimuths.
const A_NOON = Math.PI;
const azW = (min) => (SUNARC === "world" ? (([x, , z]) => Math.atan2(z, x))(sunVector(min)) : V0 ? Math.atan2(V0[2], V0[0]) - ((min-660)*Math.PI/720) : 0);
export function trueDir(min) { if (!V0) return null; if (SUNARC === "world") return sunVector(min); const e = elevAt(min), a = azW(min); return [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]; }
export function publish(m, enabled = true, VI = null) {
  if (!enabled) m = 660;
  const { e, key, night } = skyAt(m);
  const tint = dayTint(m); globalThis.__oceanDay = tint;
  const t3 = tint || [1, 1, 1];
  const noon = K.noon;
  const refl = (c, n) => c.map((v, i) => Math.min(3, v / n[i] / t3[i]));
  const ident = Math.abs(m - 660) < 0.5;
  const glit = key.glit.map((v, i) => Math.min(4, (v / noon.glit[i]) * key.gi / t3[i]));
  if (!V0 && globalThis.__oceanView) V0 = globalThis.__oceanView.sun;
  let L = null, Ldir = null; const V = globalThis.__oceanView, scr = SUNARC === "screen" && V && VI && V.cw > 0;
  if (V0) {
    const l = Math.hypot(...V0), e0 = Math.asin(V0[1] / l), a0 = Math.atan2(V0[2], V0[0]);
    const lm = night ? m + 720 : m; // full moon opposite the sun
    // the dome draws the true sky position (the light keeps the art-directed lower elevation)
    const de = elevAt(m), da = azW(m), me = elevAt(m + 720), ma = azW(m + 720);
    const pos = (e, a, min) => (SUNARC === "world" ? sunVector(min) : [Math.cos(e) * Math.cos(a), Math.sin(e), Math.cos(e) * Math.sin(a)]);
    Ldir = { sun: pos(de, da, m), moon: pos(me, ma, m + 720), sunOn: de > -0.02 ? 1 : 0, moonOn: me > -0.02 && de <= -0.02 ? 1 : 0, distant: true };
    let a = azW(lm); // the light keeps the sundial azimuth, same clock as the disc
    if (scr) { // explicit fallback: pin the disc to a screen arc. Not the default.
      const p = arcScreen(arcH(m), V.cw, V.ch), d = rayDir(p[0], p[1], V, VI); a = Math.atan2(d[2], d[0]);
      if (isSunUp(m)) Ldir.sun = d; else Ldir.moon = d;
      Ldir.screen = p; Ldir.distant = false;
    }
    const el = Math.max(0.02, e0 * elevAt(lm) / elevAt(660));
    L = [Math.cos(el) * Math.cos(a) * l, Math.sin(el) * l, Math.cos(el) * Math.sin(a) * l];
  }
  globalThis.__oceanSun = L;
  const boat = boatLight(m, e, key, ident);
  if (Ldir && MOON_PHASE <= 0) Ldir.moonOn = 0; // #145 no moon disc at new moon
  // #147 the night sky: the sidereal matrix; the moon (kept opposite the sun) shaded as if the sun stood at the phase's
  // elongation E along the equator (RA 12h - E; at full moon RA 0h, the real sun); how much its light washes out the
  // Milky Way and the faint stars (phase x up)
  const cel = celMatrix(m), E = Math.acos(1 - 2 * MOON_PHASE), ra = Math.PI - E;
  const moonL = [0, 1, 2].map((i) => cel[i] * Math.cos(ra) + cel[3 + i] * Math.sin(ra));
  const moonK = Ldir && Ldir.moonOn ? MOON_PHASE * sm(-0.05, 0.3, Ldir.moon[1]) : 0;
  const nightSky = { cel, moonL, moonK, phase: MOON_PHASE };
  if (stormSky && WX_OLD) {
    // Overcast: the storm grey, dimmed with the clock by the clear sky's own horizon brightness (1 by day, dark at
    // night). Reflection keys: the storm sky over the reflection's own clear colours (REFL_HORIZON #A9CBE0,
    // REFL_ZENITH #4F8FC4, the same units), over the sea tint the shader applies after, like refl() below.
    const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], b = Math.min(1, Y(key.hor) / Y(noon.hor));
    const RH = [0.6627, 0.7961, 0.8784], RZ = [0.3098, 0.5608, 0.7686];
    if (Ldir) { Ldir.sunOn = 0; Ldir.moonOn = 0; }
    globalThis.__oceanSky = {
      t: m, e, night, storm: 1, zen: STORM_SKY.zen.map((v) => v * b), hor: STORM_SKY.hor.map((v) => v * b), disc: STORM_SKY.hor, dirs: Ldir, stars: 0, moonDisc: STORM_SKY.hor,
      reflHor: STORM_SKY.disp.hor.map((v, i) => (v / RH[i]) * b / t3[i]), reflZen: STORM_SKY.disp.zen.map((v, i) => (v / RZ[i]) * b / t3[i]), glit: [0, 0, 0],
      sunC: [1, 1, 1], warm: [1, 1, 1, 0], arc: { noonAz: A_NOON, axis: "-X", worldFixed: SUNARC !== "screen" }, boat, nightSky,
    };
    return e;
  }
  const S = {
    t: m, e, night, zen: key.zen, hor: key.hor, disc: key.disc,
    reflHor: ident ? [1, 1, 1] : refl(key.hor, noon.hor), reflZen: ident ? [1, 1, 1] : refl(key.zen, noon.zen),
    glit: ident ? [1, 1, 1] : glit, dirs: Ldir, stars: 1 - sm(-14, -6, e), moonDisc: K.night.disc,
    // v30.24 item 11: the warm light reaching the water. sunC: the light colour relative to noon (diffuse, foam, glitter);
    // warm: the horizon sky colour relative to noon and its weight, which the sea mixes into its body and reflection.
    sunC: ident ? [1, 1, 1] : night ? [0.75, 0.82, 1.0] : key.disc.map((v, i) => Math.min(1.6, v / noon.disc[i])),
    warm: [...key.hor.map((v, i) => Math.min(3, v / noon.hor[i])), warmW(e)],
    arc: { noonAz: A_NOON, axis: "-X", worldFixed: SUNARC !== "screen" }, boat, nightSky,
  };
  if (night && !NIGHT_OLD) S.glit = S.glit.map((v) => v * MOON_PHASE); // #145 the moon path by phase
  if (WX_OLD) { globalThis.__oceanSky = S; return e; }
  // #105 blend toward the storm sky by the storm weight k (the storm ends as the 0.10 storm sky above); the clouds by okta
  const w = weatherNow(), k = w.storm;
  S.cloudCover = w.okta / 8; S.okta = w.okta; S.storm = k;
  if (k > 0) {
    const Y = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2], b = Math.min(1, Y(key.hor) / Y(noon.hor));
    const RH = [0.6627, 0.7961, 0.8784], RZ = [0.3098, 0.5608, 0.7686];
    const sRH = STORM_SKY.disp.hor.map((v, i) => (v / RH[i]) * b / t3[i]), sRZ = STORM_SKY.disp.zen.map((v, i) => (v / RZ[i]) * b / t3[i]);
    S.zen = mix(S.zen, STORM_SKY.zen.map((v) => v * b), k); S.hor = mix(S.hor, STORM_SKY.hor.map((v) => v * b), k);
    S.disc = mix(S.disc, STORM_SKY.hor, k); S.moonDisc = mix(S.moonDisc, STORM_SKY.hor, k);
    S.reflHor = mix(S.reflHor, sRH, k); S.reflZen = mix(S.reflZen, sRZ, k);
    S.sunC = mix(S.sunC, [1, 1, 1], k); S.warm = [...mix(S.warm.slice(0, 3), [1, 1, 1], k), S.warm[3] * (1 - k)];
    S.stars *= 1 - sm(0.2, 0.6, k);
    if (Ldir && k >= 0.6) { Ldir.sunOn = 0; Ldir.moonOn = 0; }
  }
  // the glitter: gone with the storm, and dimmed under a heavy cover (the sun is behind cloud more often than not)
  const gk = (1 - k) * (1 - 0.6 * sm(5, 8, w.okta));
  if (gk < 1) S.glit = S.glit.map((v) => v * gk);
  globalThis.__oceanSky = S;
  return e;
}
