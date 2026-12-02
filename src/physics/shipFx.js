// #67 (34.34) the ship's marks on the water: heave rings, white water at the waterline and the bow, and the
// wake when it moves. All of it is drawn with what the sea already has, no new texture:
//  - heave rings: ripple sources (ripples.js, tag "ship", so the ship does not float on its own rings),
//    started where a waterline point's speed relative to the water is high (a slam, a fast heave);
//  - white water: up to 64 emitters a frame round the waterline (more at the bow, and the more the hull works
//    against the water), and under way at the bow wave's shoulders and behind the stern. gpuSurface lays them
//    into the sea's foam cover K after each cover step (globalThis.__oceanShipFoamK), so from there they are
//    the sea's own foam: they drift, soften into lace and fade, and a ship under way leaves them behind;
//  - the Kelvin wake: the bow's track (16 points, newest first) with its speed, for SHIP_WAKE_GLSL in the
//    water's vertex height and normal. At rest the track empties and the wake is gone.
import { addRipple } from "./ripples.js";
const G = 9.81;
const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const WAKE_K = Number(Q.get("wakeamp") ?? 1); // tuning: the wake's height x this
// The hull's waterline in the body frame (from assets/ship.glb at the still waterline, boatView's transform):
// x from -11.3 (stern) to 11.4 (bow), the half beam at x. The bow is the bluff, the stern rounded.
const WL = [[-11.3, 0], [-10, 0.6], [-9, 1.5], [-8, 2.1], [-7, 2.45], [-3, 2.83], [3, 2.83], [4, 2.6], [5, 2.3], [6, 1.95], [8, 1.7], [10, 1.5], [11, 0.9], [11.4, 0]];
const halfBeam = (x) => { for (let i = 1; i < WL.length; i++) if (x <= WL[i][0]) { const [x0, h0] = WL[i - 1], [x1, h1] = WL[i]; return h0 + (h1 - h0) * (x - x0) / (x1 - x0); } return 0; };
// the outline: 26 points round it (body x, z, outward normal x, z)
const RIM = [];
{
  const N = 13;
  for (let s = -1; s <= 1; s += 2) for (let i = 0; i < N; i++) {
    const x = -11.0 + (22.2 * i) / (N - 1), hb = halfBeam(x) + 0.35, dx = 0.4;
    const slope = (halfBeam(x + dx) - halfBeam(x - dx)) / (2 * dx);
    let nx = -slope, nz = 1; const l = Math.hypot(nx, nz); nx /= l; nz /= l;
    RIM.push([x, s * hb, nx, s * nz]);
  }
  RIM.push([11.7, 0, 1, 0], [-11.5, 0, -1, 0]); // the stem and the stern
}
const EM = { pts: new Float32Array(64 * 4), res: new Float32Array(64), n: 0 };
const track = []; // { x, z, t, U } oldest last; track[0] is the bow now
const wk = new Float32Array(16 * 4), wkA = new Float32Array(16);
let lastRing = -1, rings = [], rnd = 1;
const rand = () => { rnd = (rnd * 16807) % 2147483647; return rnd / 2147483647; };
function toWorld(b, x, z) { const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw); return [b.x + x * cy + z * sy, b.z - x * sy + z * cy]; }
function dirWorld(b, x, z) { const cy = Math.cos(b.yaw), sy = Math.sin(b.yaw); return [x * cy + z * sy, -x * sy + z * cy]; }
// Per frame, after boat.step. t: sim time; on: the boat is shown and the sea runs.
export function updateShipFx(b, t, dt, on) {
  if (!on || !b || !b.hull) { track.length = 0; globalThis.__oceanShipFoamK = null; globalThis.__oceanShipWake = null; return; }
  if (!(dt > 0)) { publish(t); return; } // paused: the cover does not step either
  const U = Math.hypot(b.vx || 0, b.vz || 0) * (b.course ? 1 : 0);
  // how hard the hull works against the water: the largest |relative vertical speed| of the wet points, by end
  let bow = 0, mid = 0, stern = 0, port = 0, stbd = 0;
  for (let i = 0; i < b.hull.length; i++) {
    const p = b.hull[i]; const v = p.d > 0 ? Math.abs(p.vr) : 0; const k = Math.floor(i / 3), j = i % 3;
    if (k === 3) bow = Math.max(bow, v); else if (k === 0) stern = Math.max(stern, v); else mid = Math.max(mid, v);
    if (j === 0) port = Math.max(port, v); if (j === 2) stbd = Math.max(stbd, v);
  }
  // heave rings: at most 4 of the ship's alive, one every >= 1.2 s, from the end that slams hardest
  rings = rings.filter((r) => t - r < 14);
  const work = Math.max(bow, mid, stern);
  if (work > 0.25 && t - lastRing > 1.2 && rings.length < 4) {
    const amp = Math.min(1, (work - 0.15) / 1.6);
    const at = bow >= stern && bow >= mid ? [11.2, 0] : stern >= mid ? [-11.0, 0] : [0, (port > stbd ? -1 : 1) * 3.2];
    const w = toWorld(b, at[0], at[1]); addRipple(w[0], w[1], t, amp, "ship"); lastRing = t; rings.push(t);
  }
  // white water: a fresh set of emitters each frame, jittered so the band breaks up as real foam does
  {
    let n = 0; const sp = Math.min(1, U / 5), heave = Math.min(1, work / 1.2);
    const put = (bx, bz, r, f, res) => { if (n >= 64) return; const w = toWorld(b, bx, bz); EM.pts.set([w[0], w[1], r, Math.min(0.9, f)], n * 4); EM.res[n] = Math.min(0.9, res); n++; };
    for (const r of RIM) {
      if (rand() < 0.35) continue;
      const isBow = r[0] > 6, isStern = r[0] < -8;
      const loc = isBow ? bow : isStern ? stern : (r[1] < 0 ? port : stbd);
      const k = 0.35 + 0.65 * rand(), off = 0.15 + 0.8 * rand();
      const f = (0.1 + 0.55 * Math.min(1, loc / 1.2) + (isBow ? 0.2 + 0.5 * sp : 0.1 * sp) + 0.15 * heave) * k;
      const res = (0.3 + 0.35 * Math.min(1, loc / 1.2) + (isBow ? 0.15 + 0.3 * sp : 0.15 * sp)) * k;
      put(r[0] + r[2] * off, r[1] + r[3] * off, (isBow ? 1.5 : 1.1) * (0.8 + 0.5 * rand()) * (1 + 0.5 * sp), f, res);
    }
    if (U > 0.4) {
      for (const sd of [-1, 1]) for (let k = 0; k < 2; k++) { // the bow wave breaking at the shoulders
        const x = 6 + 5 * rand(), hb = halfBeam(x) + 0.5 + (0.6 + 1.6 * rand()) * sp;
        put(x, sd * hb, 1.4 + 1.2 * sp * rand(), (0.35 + 0.5 * sp) * (0.6 + 0.4 * rand()), 0.5 + 0.35 * sp);
      }
      for (let k = 0; k < 3; k++) put(-11.6 - 1.8 * rand(), (rand() - 0.5) * 4.2, 1.8 + 1.4 * sp, (0.3 + 0.45 * sp) * (0.6 + 0.4 * rand()), 0.55 + 0.35 * sp); // the stern's churn
    }
    EM.n = n;
  }
  // the bow's track for the wake
  const bowW = toWorld(b, 11.4, 0);
  if (U > 0.3) {
    if (!track.length || Math.hypot(bowW[0] - track[1 % track.length].x, bowW[1] - track[1 % track.length].z) > 8 || track.length < 2) {
      track.unshift({ x: bowW[0], z: bowW[1], t, U });
      if (track.length > 16) track.length = 16;
    } else { track[0].x = bowW[0]; track[0].z = bowW[1]; track[0].t = t; track[0].U = U; }
  } else if (track.length) {
    // at rest the newest point stays where the bow stopped; the wake fades with the points' age
    for (let i = track.length - 1; i >= 0; i--) if (t - track[i].t > 45) track.splice(i, 1);
  }
  publish(t);
}
function publish(t) {
  globalThis.__oceanShipFoamK = EM.n ? EM : null;
  // the wake: (x, z, distance behind the bow along the track, speed) and an amplitude (fades 25 s after)
  if (track.length >= 2) {
    let s = 0;
    for (let i = 0; i < 16; i++) {
      if (i < track.length) {
        const p = track[i]; if (i) s += Math.hypot(p.x - track[i - 1].x, p.z - track[i - 1].z);
        wk.set([p.x, p.z, s, Math.max(0.5, p.U)], i * 4);
        wkA[i] = WAKE_K * Math.min(0.8, 0.04 * p.U * p.U) * Math.exp(-Math.max(0, t - p.t - 0.5) / 25);
      } else { wk.set([0, 0, 0, 0], i * 4); wkA[i] = 0; }
    }
    globalThis.__oceanShipWake = { pack: wk, amp: wkA, n: track.length };
  } else globalThis.__oceanShipWake = null;
}
export function shipWakeUniforms() { const w = globalThis.__oceanShipWake; return w ? w : null; }
// The Kelvin wake, in the track's own frame: s behind the bow along the track, y off it. The transverse waves
// (k = g / U^2) fill the 19.47 degree wedge, the diverging waves (k 1.5x, crests at 55 degrees to the track)
// gather at its cusp lines. Height and slope (h, dh/dx, dh/dz), like ripple().
export const SHIP_WAKE_GLSL = `
uniform vec4 uWk[16];
uniform float uWkA[16];
uniform float uWkN;
vec3 shipWake(vec2 xz) {
  vec3 o = vec3(0.0);
  if (uWkN < 1.5) return o;
  float bd = 1e9, s = 0.0, y = 0.0, U = 1.0, A = 0.0; vec2 dir = vec2(1.0, 0.0), nrm = vec2(0.0, 1.0);
  for (int i = 0; i < 15; i += 1) {
    if (float(i + 1) >= uWkN) break;
    vec4 a = uWk[i], b = uWk[i + 1];
    vec2 sg = b.xy - a.xy; float l = length(sg); if (l < 1e-3) continue;
    vec2 d = sg / l, r = xz - a.xy; float tt = dot(r, d);
    if (tt < 0.0 && i > 0) continue; tt = clamp(tt, 0.0, l);
    vec2 pp = r - d * tt; float dist = length(pp), al = a.z + tt;
    if (dist > 0.62 * al + 4.0 || dist >= bd) continue;
    float f = tt / l; bd = dist; s = al; y = dist; U = mix(a.w, b.w, f); A = mix(uWkA[i], uWkA[i + 1], f); dir = d;
    nrm = dist > 1e-3 ? pp / dist : vec2(-d.y, d.x);
  }
  if (bd > 1e8 || A < 1e-4 || s < 0.5) return o;
  float kT = 9.81 / max(U * U, 0.25), kD = 1.5 * kT;
  float q = y / (0.3639 * s + 1.5);
  float near = smoothstep(0.0, 10.0, s) * exp(-s / 160.0);
  float eD = (q < 0.92 ? exp(-((q - 0.92) * (q - 0.92)) / 0.04) : exp(-((q - 0.92) * (q - 0.92)) / 0.012)) + 0.25 * (1.0 - smoothstep(0.5, 1.0, q));
  float eT = (1.0 - smoothstep(0.55, 1.0, q)) * inversesqrt(1.0 + s / 25.0);
  float pD = kD * (0.577 * y - 0.816 * s), pT = kT * s;
  float aD = 0.65 * A * near * eD, aT = 0.45 * A * near * eT;
  o.x = aD * cos(pD) + aT * cos(pT);
  float dhds = aD * kD * 0.816 * sin(pD) - aT * kT * sin(pT);
  float dhdy = -aD * kD * 0.577 * sin(pD);
  o.yz = dhds * dir + dhdy * nrm;
  return o;
}
`;
