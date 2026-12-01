// Wind-sea spectra. S(omega) is variance density in m^2 / (rad/s).
//
// #74 the peak. Pierson-Moskowitz fitted omega_p = 0.877 g / U with U the wind at 19.5 m, not the
// 10 m wind the app's wind control means. U19.5 = 1.026 U10 (the usual neutral log profile), so
// omega_p = 0.877 g / (1.026 U10). Fully developed (age 1) then has Tp = 2 pi U19.5 / (0.877 g) and
// Hs = 0.209 U19.5^2 / g (0.21 in the usual rounding); with U10 in that formula both came out
// 2.5% (Tp) and 5% (Hs) low.
import { peakScale } from "./steepness.js";

export const U195_PER_U10 = 1.026;
export function peakAngularFrequency(windSpeed, gravity) {
  const u = Math.max(windSpeed, 0.4);
  return (0.877 * gravity) / (U195_PER_U10 * u);
}

// #74 JONSWAP (Hasselmann et al. 1973): PM's shape times the peak enhancement
// gamma^exp(-(omega - omega_p)^2 / (2 sigma^2 omega_p^2)), sigma 0.07 below the peak and 0.09 above,
// with its own level alpha. alpha 0.0081 and gamma 1 is Pierson-Moskowitz exactly.
export const PM_ALPHA = 0.0081;
export function jonswap(omega, omegaPeak, gravity, alpha = PM_ALPHA, gamma = 1) {
  const w = Math.max(omega, 0.05);
  const ratio = omegaPeak / w;
  let s = ((alpha * gravity * gravity) / w ** 5) * Math.exp(-1.25 * ratio ** 4);
  if (gamma > 1) {
    const sigma = w <= omegaPeak ? 0.07 : 0.09;
    const d = (w - omegaPeak) / (sigma * omegaPeak);
    s *= gamma ** Math.exp(-0.5 * d * d);
  }
  return s;
}
export function piersonMoskowitz(omega, omegaPeak, gravity) {
  return jonswap(omega, omegaPeak, gravity);
}

// #74 the shape of a sea of this age. Age sets the peak (steepness.js peakScale: omega_p is
// 1 + 0.7 (1 - age) times the fully developed one), and the fetch that grows that peak under
// JONSWAP's law, Tp = 0.286 (U/g) X^(1/3), X = g F / U^2 (seastate.js seaFetchKm), also sets the
// height that fetch grows, Hs = 0.0016 U sqrt(F/g) = 0.0016 sqrt(X) U^2 / g. Shifting a PM spectrum
// to the young peak alone (34.30) gave Hs ~ peakScale^-2 of fully developed, 20-25% under that
// growth law at the default age (0.28). Here:
//   gamma = 1 + 2.3 min(1, (1 - age) / 0.72): JONSWAP's mean 3.3 at the default age and younger,
//           1 (PM) at fully developed;
//   alpha:  the level that makes the drawn wind sea (the swell, wind-sea and chop bands from
//           0.72 omega_p up, the swell band at its age weight, swellEnergy) carry
//           Hs = max(JONSWAP's growth at that fetch, the shifted PM's), as a fraction of the fully
//           developed PM Hs; scale free (the same for every wind). The max hands over to PM near
//           age 0.92, and at age 1 alpha is 0.0081 and gamma 1: Pierson-Moskowitz.
// Age omitted (self-checks): Pierson-Moskowitz.
const OLD_SPECTRUM = typeof location !== "undefined" && new URLSearchParams(location.search).get("spectrum") === "pm";
const shapeMemo = new Map();
export function seaShape(age) {
  if (!Number.isFinite(age) || OLD_SPECTRUM) return { alpha: PM_ALPHA, gamma: 1, target: null };
  const a = Math.min(1, Math.max(0, age));
  const key = Math.round(a * 1e4);
  const hit = shapeMemo.get(key);
  if (hit) return hit;
  const gamma = 1 + 2.3 * Math.min(1, (1 - a) / 0.72);
  const ps = peakScale(a);
  // Hs over the fully developed PM Hs (both with U19.5): JONSWAP's growth at the fetch this peak
  // implies is 0.0016 (2 pi 1.026 / (0.877 0.286 ps))^1.5 / 0.2093 / 1.026^2 = 0.946 ps^-1.5.
  const gTpU = (2 * Math.PI * U195_PER_U10) / 0.877 / ps;
  const hsJ = 0.0016 * (gTpU / 0.286) ** 1.5;
  const hsPM = 4 * Math.sqrt(PM_ALPHA / 5) / 0.877 ** 2 * U195_PER_U10 ** 2;
  const target = Math.max(hsJ / hsPM, ps ** -2);
  // m0 per unit alpha in x = omega / omega_p (g = omega_p = 1): the whole spectrum, less the part of
  // the swell band its age weight leaves out.
  const sw = swellWeight(a);
  let whole = 0, swellPart = 0;
  const n = 4000, x0 = 0.3, x1 = 12;
  for (let i = 0; i <= n; i += 1) {
    const x = x0 + ((x1 - x0) * i) / n;
    const wt = (i === 0 || i === n ? 1 : i % 2 ? 4 : 2) * ((x1 - x0) / n) / 3;
    const s = jonswap(x, 1, 1, 1, gamma);
    whole += wt * s;
    if (x >= 0.72 && x <= 0.95) swellPart += wt * s;
  }
  whole += 1 / (4 * x1 ** 4); // the tail past x1 (x^-5)
  const m0 = whole - (1 - sw) * swellPart;
  // target m0 = target^2 alpha_PM / 5 (omega_p = ps, so ps^4 against the fully developed peak)
  const alpha = (PM_ALPHA * target * target * ps ** 4) / (5 * m0);
  const out = { alpha: a >= 1 ? PM_ALPHA : alpha, gamma: a >= 1 ? 1 : gamma, target };
  shapeMemo.set(key, out);
  return out;
}
function swellWeight(age) {
  const g = 0.12 + 0.88 * Math.min(1, Math.max(0, age));
  return g * g;
}

// Finite-depth dispersion: ω² = g k tanh(k h), solved by Newton on f(k) = g k tanh(kh) − ω²,
// f'(k) = g (tanh(kh) + kh sech²(kh)), sech² = 1 − tanh². Eckart's seed k∞ / √tanh(k∞ h),
// k∞ = ω²/g, then three steps reach float precision at any depth. WAVENUMBER_GLSL below
// is the same method for the shaders; keep the two in step.
export function wavenumber(omega, depth, gravity) {
  if (!(omega > 0) || !(gravity > 0)) return 0;
  const w2 = omega * omega;
  const kInf = w2 / gravity;
  if (!(depth > 0)) return kInf;
  let k = kInf / Math.sqrt(Math.max(Math.tanh(kInf * depth), 1e-30));
  for (let i = 0; i < 3; i += 1) {
    const kh = k * depth;
    const t = Math.tanh(kh);
    const df = Math.max(gravity * (t + kh * (1 - t * t)), 1e-30);
    k = Math.max(k - (gravity * k * t - w2) / df, 0);
  }
  return k;
}
// The same Newton solve as wavenumber() above, in GLSL. Float only and no extensions, so
// WebGL1 shaders can include it too; tanh is written with exp because GLSL ES 1.00 has none.
export const WAVENUMBER_GLSL = `
float wnTanh(float x) { return 1.0 - 2.0 / (exp(2.0 * min(x, 40.0)) + 1.0); }
float waveNumber(float omega, float h, float gravity) {
  if (omega <= 0.0 || gravity <= 0.0) return 0.0;
  float w2 = omega * omega;
  float kInf = w2 / gravity;
  if (h <= 0.0) return kInf;
  float k = kInf / sqrt(max(wnTanh(kInf * h), 1e-30));
  for (int i = 0; i < 3; i++) {
    float kh = k * h;
    float t = wnTanh(kh);
    float df = max(gravity * (t + kh * (1.0 - t * t)), 1e-30);
    k = max(k - (gravity * k * t - w2) / df, 0.0);
  }
  return k;
}
`;

// Elfouhaily et al. 1997 (J. Geophys. Res. 102, 15781), the unified directional spectrum
// fitted to measured long and short wind waves, including Cox and Munk's slopes. Used
// here as an omnidirectional spectrum; each band keeps its own direction spread.
// Curvature spectrum B(k) = k^3 S(k) = Bl + Bh:
//   long-wave part  Bl = 1/2 alpha_p (c_p / c) F_p, F_p = L_PM J_p exp(-Omega/sqrt(10) (sqrt(k/k_p) - 1))
//   short-wave part Bh = 1/2 alpha_m (c_m / c) F_m, F_m = L_PM J_p exp(-1/4 (k/k_m - 1)^2)
// Standard parameters: fully developed Omega = U10/c_p = 0.84, k_p = g Omega^2 / U10^2,
// alpha_p = 6e-3 sqrt(Omega), gamma = 1.7, sigma = 0.08 (1 + 4 Omega^-3), k_m = 370 rad/m,
// c_m = 0.23 m/s, alpha_m = 0.01 (1 + ln(u*/c_m)) below c_m, 0.01 (1 + 3 ln(u*/c_m)) above,
// u* from the paper's roughness length z0 = 3.7e-5 (U10^2/g) (U10/c_p)^0.9.
// c(k) = sqrt(g/k (1 + (k/k_m)^2)) is the paper's own phase speed, capillarity included,
// because the fit is defined with it. It only matters near k_m (1.7 cm waves); at our
// shortest modelled wave (0.25 m) it differs from gravity-only by 0.2%. The waves
// themselves still move by gravity and finite-depth dispersion (see chopPatch.js).
export const ELFOUHAILY = { omega: 0.84, km: 370, cm: 0.23 };

export function elfouhailyParams(windSpeed, gravity) {
  const U = Math.max(windSpeed, 0.4);
  const { omega: Om, km, cm } = ELFOUHAILY;
  const kp = (gravity * Om * Om) / (U * U);
  const cp = Math.sqrt((gravity / kp) * (1 + (kp / km) ** 2));
  const alphaP = 6e-3 * Math.sqrt(Om);
  const gamma = Om <= 1 ? 1.7 : 1.7 + 6 * Math.log10(Om);
  const sigma = 0.08 * (1 + 4 * Om ** -3);
  const z0 = 3.7e-5 * ((U * U) / gravity) * (U / cp) ** 0.9;
  const uStar = (0.41 * U) / Math.log(10 / z0);
  const alphaM = uStar < cm ? 0.01 * (1 + Math.log(uStar / cm)) : 0.01 * (1 + 3 * Math.log(uStar / cm));
  return { U, Om, km, cm, kp, cp, alphaP, gamma, sigma, uStar, alphaM, gravity };
}

// The two curvature parts at wavenumber k (deep water).
export function elfouhailyParts(k, p) {
  const c = Math.sqrt((p.gravity / k) * (1 + (k / p.km) ** 2));
  const r = Math.sqrt(k / p.kp);
  const lpm = Math.exp(-1.25 * (p.kp / k) ** 2);
  const jp = p.gamma ** Math.exp(-((r - 1) ** 2) / (2 * p.sigma * p.sigma));
  const bl = 0.5 * p.alphaP * (p.cp / c) * lpm * jp * Math.exp((-p.Om / Math.sqrt(10)) * (r - 1));
  const bh = 0.5 * p.alphaM * (p.cm / c) * lpm * jp * Math.exp(-0.25 * (k / p.km - 1) ** 2);
  return { bl, bh };
}

// Frequency spectrum S(omega) in m^2/(rad/s), like piersonMoskowitz: the spectrum is taken
// as defined in deep water (k0 = omega^2/g, dk0/domega = 2 omega/g), and each band's
// shoaling turns it into finite depth exactly as it does for PM. longScale multiplies
// the long-wave part only (see spectrumFor).
export function elfouhaily(omega, p, longScale = 1) {
  const w = Math.max(omega, 0.05);
  const k = (w * w) / p.gravity;
  const { bl, bh } = elfouhailyParts(k, p);
  return ((longScale * bl + bh) / (k * k * k)) * ((2 * w) / p.gravity);
}

// A band's spectrum for one wind sample, as a function of omega. spec.spectrum picks the
// model ("pm" by default). For Elfouhaily, spec.matchBelow = "pm" sets the level of the
// long-wave part from Pierson-Moskowitz at the band's own lower edge (omegaMin x the PM
// peak), so the band hands over from a PM band below without a step in energy. That
// scale is one constant for the whole band (no splice inside the band) and the short-wave
// part keeps its standard level. The band reads only its own spec and wind sample.
function swellEnergy(spec, age) {
  if (spec.id !== "swell" || !Number.isFinite(age)) return 1;
  return swellWeight(age);
}

// #11 older swell: a sea age past 1 (fully developed, up to 1.3) leaves the wind sea at Pierson-Moskowitz and
// only moves the swell band's peak lower (x 1 / (1 + 0.6 (age - 1)): 18 s -> ~21 s at 25 m/s, age 1.3) at the
// same energy (PM m0 goes as omega_p^-4, so the density is scaled by s^-4): a longer, older swell, not a bigger sea.
export function swellAgeStretch(spec, age) {
  if (!spec || spec.id !== "swell" || !(age > 1)) return 1;
  return 1 + 0.6 * (Math.min(age, 1.3) - 1);
}
export function spectrumFor(spec, windSpeed, gravity, age) {
  // Age omitted: the historical fully developed peak (self-checks).
  const st = swellAgeStretch(spec, age);
  const omegaPeak = (peakAngularFrequency(windSpeed, gravity) * peakScale(age)) / st;
  const swell = swellEnergy(spec, age) / st ** 4;
  // #74 the wind sea's own spectrum at this age (JONSWAP; PM at age 1 and with age omitted).
  const { alpha, gamma } = seaShape(age);
  const base = (w) => jonswap(w, omegaPeak, gravity, alpha, gamma);
  if (spec.spectrum !== "elfouhaily") {
    return { model: "pm", omegaPeak, alpha, gamma, longScale: swell, base, density: (w) => swell * base(w) };
  }
  const p = elfouhailyParams(windSpeed, gravity);
  let longScale = 1;
  if (spec.matchBelow === "pm") {
    const wb = spec.omegaMin * omegaPeak;
    const kb = (wb * wb) / gravity;
    const { bl, bh } = elfouhailyParts(kb, p);
    const want = (base(wb) * (gravity / (2 * wb))) * kb * kb * kb;
    longScale = Math.max(0, (want - bh) / bl);
  }
  return { model: "elfouhaily", omegaPeak, alpha, gamma, params: p, longScale, base, density: (w) => swell * elfouhaily(w, p, longScale) };
}
