// #42 the sea-state stack, right-hand column over the Sky & time dial (stack.js places it):
//   PRESETS   Calm / Trade winds / Groundswell / Storm, and Custom once anything is edited
//   SEA STATE WIND SEA (orange): speed drum with its Beaufort badge, the bearing it comes from, the
//             sea age, the chop (worked out; a grab to override, AUTO to hand it back)
//             SWELL (cyan, island only): height and period drums, the bearing it comes from, the
//             Spread (Clean .. Mixed), the Follows-wind lock and Relock; an (i) with the summary
//   WATER     Tide (island only), Clarity (the Secchi reticle), Current
//   Later     + Second swell, + Gusts (not yet; #91 kept in the DOM but hidden)
// Every value is still held where it was (the hidden #spd, #dir, #age, #chop, #cur, #clarity inputs,
// the new #tide, and swellUser for the swell), so main.js, the share link and the keys are unchanged.
// "from" bearings are where the waves come from, as the compass arrows stand (arrow.js).
import { ui } from "./core.js";
import { sample, release, cancel, velocity } from "./coast.js";
import { bfLevel, BF } from "./arrow.js";
import { swellView, setSwellUser, setSwellUserMany, relockSwell } from "./swell.js";
import { writeSwellParams, writeSeaParams, PRESET_NAMES, parseShare } from "./share.js";
import { isStormSky, setStormSky, WX_OLD, WX_PRESETS, weatherNow, weatherPreset, setWeather } from "./sky.js";
import { SWELL_LIMITS, swellUser } from "../../physics/shoreWaves.js";
import { GRAVITY } from "../../physics/gravity.js";
import { peakAngularFrequency, wavenumber } from "../../physics/spectrum.js";
import { peakScale } from "../../physics/steepness.js";

const ISLAND = ui.P.get("island") === "1";
// #74 the wind drum's end-stop: 30 m/s, a violent storm (Beaufort 11; #spd max in index.html).
export const WIND_MAX = 30;
const WIND_C = "#E8943A", SWELL_C = "#3EC6D4";
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const wrap = (deg) => ((Math.round(deg) % 360) + 360) % 360;
const num = (name) => Number(ui.inputs[name] ? ui.inputs[name].value : 0);
const tideEl = document.getElementById("tide");
const tideNow = () => (tideEl ? Number(tideEl.value) : 0);
const POINTS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW"];
// The compass ring's own names: 0 is N, 90 is E (arrow.js).
export const pointOf = (deg) => POINTS[Math.round(wrap(deg) / 22.5) % 16];
const from3 = (deg) => `${pointOf(deg)} ${String(wrap(deg)).padStart(3, "0")}°`;
const windFrom = () => wrap(num("dir") + 180);

// Hours of this wind it takes to grow this sea, from the sea age's own peak period
// (steepness.js peakScale: the peak frequency is 1 + 0.7 (1 - age) times Pierson-Moskowitz's) and
// JONSWAP's duration-limited growth (SPM 1984: g Tp / U = 0.286 X^(1/3), t = 68.8 X^(2/3) U / g,
// X = g F / U^2). An old sea at 9 m/s is about 11 h of wind, a young one about 4 h. Null without wind.
// #11: past 1 (fully developed) the age only makes the swell older and longer (spectrum.js), so the hours stay
// at their fully developed value. seaFetchKm is the fetch the same growth law needs for this peak:
// X = g F / U^2 = (g Tp / U / 0.286)^3 (about 1000 km at 25 m/s, fully developed).
// #74 the peak is PM's with the 19.5 m wind (U19.5 = 1.026 U10, spectrum.js), so g Tp / U10 is
// 2 pi 1.026 / 0.877 = 7.35 fully developed (7.16 before): the fetch is the one that grows the drawn peak.
const GTPU_PM = (2 * Math.PI * 1.026) / 0.877;
export const AGE_MAX = 1.3;
export function seaFetchKm(age, U) {
  if (!(U >= 0.5)) return null;
  const gTpU = GTPU_PM / (1 + 0.7 * (1 - clamp(age, 0, 1)));
  return ((gTpU / 0.286) ** 3 * U * U) / GRAVITY / 1000;
}
const kmText = (km) => (km === null ? "–" : km < 10 ? `${km.toFixed(1)} km` : `${Math.round(km / (km < 100 ? 1 : 10)) * (km < 100 ? 1 : 10)} km`);
export function seaAgeHours(age, U) {
  if (!(U >= 0.5)) return null;
  const gTpU = GTPU_PM / (1 + 0.7 * (1 - clamp(age, 0, 1))); // PM: g Tp / U10 = 2 pi 1.026 / 0.877
  const x23 = (gTpU / 0.286) ** 2;
  return (68.8 * x23 * U) / GRAVITY / 3600;
}
function hoursText(h) {
  if (h === null) return "–";
  if (h < 1) return `${Math.max(5, Math.round((h * 60) / 5) * 5)} min`;
  if (h < 2) return `${h.toFixed(1)} h`;
  return `${Math.round(h)} h`;
}

// ---------- presets (wind from, swell from: where they come from) ----------
export const PRESETS = {
  calm: { name: "Calm", spd: 3, from: 90, age: 0.9, tide: 0.3, swell: { height: 0.4, period: 14, from: 150, spread: 0.1 } },
  trade: { name: "Trade winds", spd: 9, from: 90, age: 0.42, tide: 0.4, swell: { height: 1.5, period: 11, from: 150, spread: 0.3 } },
  // #65 with the island off the 16 s swell (400 m in deep water, about 285 m over the open ocean's 40 m) is drawn in
  // the open sea, on the 1000 m sea like the Storm's peak, so three or four crests fit instead of one (island off only).
  groundswell: { name: "Groundswell", spd: 4.5, from: 60, age: 0.85, tide: 0, swell: { height: 2, period: 16, from: 200, spread: 0.05 }, scene: { size: 1000 } },
  // #11 a real storm: 25 m/s over a fully developed sea (Hs ~13 m, an 18 s / 520 m peak), on the 1000 m sea so
  // the peak wave fits, over the abyss (1000 m) with the island off, seen from the boat. scene: the size, the
  // depth (both island off only; the island keeps its own size and shelf) and the camera. A preset without one puts back what
  // was there before the Storm (applyPreset).
  // #49 clarity: the storm's stirred-up, rain-fed water, a Secchi depth of 6 m (the Murky/Coastal edge), set through
  // the Clarity control so the meter shows it; the clarity from before comes back when the Storm is left.
  storm: { name: "Storm", spd: 25, from: 135, age: 1, tide: 0.7, swell: { height: 2.5, period: 16, from: 160, spread: 0.45 }, scene: { size: 1000, depth: 1000, cam: "boat", sky: "storm", clarity: 6 } },
};

// ---------- DOM ----------
const I = {
  wind: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M1.5 4.2h6.2a1.6 1.6 0 1 0 0-1.4"/><path d="M1.5 6.5h7.4a1.6 1.6 0 1 1 0 1.5"/><path d="M1.5 9.2h4.4"/></svg>',
  clock: '<svg class="ss-ico" viewBox="0 0 12 12"><circle cx="6" cy="6" r="4.3"/><path d="M6 6 L6 3.4"/><path d="M6 6 L8.1 6.9"/></svg>',
  chop: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M1 7.5 C2.2 7.5 2.5 3.8 4 5.5 C5.5 7.2 5.8 4.2 7.5 5.8 C9.2 7.4 9.6 4.2 11 4.2"/></svg>',
  spread: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M6 10 V3"/><path d="M6 10 L2.4 4.2"/><path d="M6 10 L9.6 4.2"/></svg>',
  tide: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M1.5 8.4 h9"/><path d="M2 8.4 C3 6.2 4.2 5 6 5 S9 6.2 10 8.4"/><path d="M1.5 3.6 h9" opacity="0.4"/></svg>',
  clar: '<svg class="ss-ico" viewBox="0 0 12 12"><circle cx="6" cy="6" r="2"/><path d="M6 1.6 v1.6M6 8.8 v1.6M1.6 6 h1.6M8.8 6 h1.6"/></svg>',
  cur: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M1.5 4.2 h7.2 l-1.6-1.6"/><path d="M10.5 7.8 h-7.2 l1.6 1.6"/></svg>',
  cloud: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M3.4 9.2h5.4a2 2 0 0 0 .2-4 2.9 2.9 0 0 0-5.5-.6A2.3 2.3 0 0 0 3.4 9.2z"/></svg>',
  storm: '<svg class="ss-ico" viewBox="0 0 12 12"><path d="M3.4 7.4h5.4a2 2 0 0 0 .2-4 2.9 2.9 0 0 0-5.5-.6A2.3 2.3 0 0 0 3.4 7.4z"/><path d="M6.3 8.2 5.2 10.2h1.6L5.8 11.6"/></svg>',
  lock: '<svg viewBox="0 0 12 12"><path d="M3.6 5.5V3.8a2.4 2.4 0 0 1 4.8 0V5.5"/><rect x="2.2" y="5.5" width="7.6" height="5.2" rx="1.2"/></svg>',
  open: '<svg viewBox="0 0 12 12"><path d="M3.6 5.5V4.2a2.4 2.4 0 0 1 4.6-.8"/><rect x="2.2" y="5.5" width="7.6" height="5.2" rx="1.2"/></svg>',
};
const track = (id, label, cls = "") => `<div class="ss-track ${cls}" id="${id}" role="slider" tabindex="0" aria-label="${label}"><div class="ss-fill"></div><div class="ss-thumb"></div></div>`;
const stack = document.createElement("div");
stack.id = "sea-stack";
stack.setAttribute("aria-label", "Sea state");
stack.innerHTML = `
<section class="ss-card ss-presets" aria-label="Presets">
  <div class="ss-phead"><span class="ss-kicker">Presets</span><span class="ss-custom" id="ss-custom" title="Any edit to the sea makes it your own (Custom)">Custom</span></div>
  <div class="ss-prow" role="group" aria-label="Sea presets">
    <button type="button" class="ss-preset" data-p="calm">Calm</button>
    <button type="button" class="ss-preset" data-p="trade">Trade<span class="sub">winds</span></button>
    <button type="button" class="ss-preset" data-p="groundswell">Ground<span class="sub">swell</span></button>
    <button type="button" class="ss-preset" data-p="storm">Storm</button>
  </div>
</section>
<section class="ss-card ss-sea" aria-label="Sea state">
  <div class="ss-title"><span>Sea state</span><button type="button" class="ss-info" id="ss-info" aria-label="About the sea state: summary and how to use it" aria-expanded="false" title="Summary and help">i</button></div>
  <div class="ss-sec" id="ss-wind" data-sec="wind">
    <div class="ss-shead"><span class="ss-rule wind"></span><span class="ss-name wind">Wind sea</span><span class="ss-sp"></span>${I.wind.replace('class="ss-ico"', 'class="ss-ico wind"')}</div>
    <div class="ss-windrow">
      <div class="ss-wheel" id="ss-spd" role="slider" tabindex="0" aria-label="Wind speed. Drag or flick up and down, or use the arrow keys."><canvas width="176" height="92"></canvas><span class="ss-bf" id="ss-bf" title="Beaufort force">F5</span></div>
      <div class="ss-wmeta">
        <div class="ss-from" id="ss-wdir" role="slider" tabindex="0" aria-label="Wind direction, where the wind comes from. Left and right arrows, or drag the orange arrow on the compass.">from E 090°</div>
        <div class="ss-bfname" id="ss-bfname">Fresh breeze</div>
      </div>
    </div>
    <div class="ss-row" id="ss-agerow" title="Sea age: how long this wind has been blowing. Young is short steep chop, old is long and smooth. The tick is fully developed; past it the swell gets older and longer.">${I.clock}<span class="ss-lab">Sea age</span>${track("ss-age", "Sea age, young to old", "age")}<span class="ss-val" id="ss-age-v">6 h</span></div>
    <div class="ss-row ss-choprow" title="Choppiness, worked out from the wind, the age and the current. Drag the grip to set your own; AUTO hands it back.">${I.chop}<span class="ss-lab">Chop</span>
      <div class="ss-chopbar" id="ss-chop" role="slider" tabindex="0" aria-label="Choppiness. Worked out from the sea; drag or use the arrow keys to override, Delete for auto."><div class="ss-fill"></div><div class="ss-grab"><i></i><i></i><i></i></div></div>
      <span class="ss-val"><span id="ss-chop-v">1.4</span><button type="button" class="ss-auto" id="ss-auto" tabindex="-1">auto</button></span></div>
  </div>
  <div class="ss-div" id="ss-div"></div>
  <div class="ss-sec" id="ss-swell" data-sec="swell">
    <div class="ss-shead"><span class="ss-rule swell"></span><span class="ss-name swell">Swell</span><span class="ss-sp"></span>
      ${ISLAND
        ? `<span class="ss-lock" id="ss-locked" title="The swell follows the wind sea: its height, period and bearing come from the wind and the sea age">${I.lock}Follows wind</span>`
        : `<span class="ss-lock" id="ss-locked" title="The swell's height and period follow the wind sea and its age. It is a sea of its own, so its bearing does not turn with the wind: from SSW 200° unless you set one.">${I.lock}Follows sea</span>`}
      <button type="button" class="ss-relock" id="ss-relock" hidden title="${ISLAND ? "Unlocked: you set the swell. Relock ties it back to the wind sea." : "Unlocked: you set the swell. Relock ties its height and period back to the wind sea and its bearing to SSW 200°."}">${I.open}Relock</button></div>
    <div class="ss-drums">
      <div class="ss-drum"><div class="ss-dlab">Height</div><div class="ss-dwheel" id="ss-swh" role="slider" tabindex="0" aria-label="Swell height. Drag or flick up and down, or use the arrow keys."><canvas width="164" height="76"></canvas></div></div>
      <div class="ss-drum"><div class="ss-dlab">Period</div><div class="ss-dwheel" id="ss-swt" role="slider" tabindex="0" aria-label="Swell period. Drag or flick up and down, or use the arrow keys."><canvas width="164" height="76"></canvas></div></div>
    </div>
    <div class="ss-swdir" id="ss-swdir" role="slider" tabindex="0" aria-label="Swell direction, where it comes from. Left and right arrows, or drag the cyan arrow on the compass."><span class="ss-dot"></span><span id="ss-swdir-v">from SSE 150°</span></div>
    <div class="ss-spread" title="Spread: Clean is one lined-up swell, Mixed is a wider, crossed and lumpier swell">${I.spread.replace('class="ss-ico"', 'class="ss-ico swell"')}<span class="ss-end">Clean</span>${track("ss-spr", "Swell spread, clean to mixed", "spr")}<span class="ss-end r">Mixed</span></div>
  </div>
</section>
<section class="ss-card ss-water" aria-label="Water">
  <div class="ss-title"><span>Water</span></div>
  <div class="ss-wrow ss-tiderow" id="ss-tiderow" title="Tide: the water level at the island. High covers more of the reef and beach, low leaves more dry.">${I.tide}<span class="ss-lab">Tide</span><span class="ss-tb"><span class="ss-end">Low</span>${track("ss-tide", "Tide, low to high", "tide")}<span class="ss-end r">High</span></span><span class="ss-val" id="ss-tide-v">0.0 m</span></div>
  <div class="ss-wrow" title="Clarity: how far you can see a white disk down (Secchi depth). Drag the reticle down for clearer water, up for murkier.">${I.clar}<span class="ss-lab">Clarity</span><span class="ss-ret" id="ss-clar" role="slider" tabindex="0" aria-label="Water clarity, Secchi depth in metres. Drag down for clearer, up for murkier, or use the arrow keys."><svg viewBox="0 0 16 16"><rect x="1" y="1" width="14" height="14" rx="2" fill="#1a1d22" stroke="rgba(246,248,255,0.25)" stroke-width="0.8"/><circle class="disk" cx="8" cy="8" r="3.2" fill="#F4F7FB"/><circle cx="8" cy="8" r="3.2" fill="none" stroke="rgba(246,248,255,0.7)" stroke-width="0.9"/><path d="M8 3.2 v2.2M8 10.6 v2.2M3.2 8 h2.2M10.6 8 h2.2" stroke="rgba(246,248,255,0.7)" stroke-width="0.9" fill="none"/></svg></span><span class="ss-val" id="ss-clar-v">22 m</span></div>
  <div class="ss-wrow ss-currow" title="Current along the wind: right runs with the wind, left against it (steeper waves).">${I.cur}<span class="ss-lab">Current</span>${track("ss-cur", "Current along the wind, metres per second; negative is against the wind", "cur")}<span class="ss-val" id="ss-cur-v">still</span></div>
</section>
${WX_OLD ? "" : `<section class="ss-card ss-weather" aria-label="Weather">
  <div class="ss-title"><span>Weather</span><span class="ss-wxnote" title="Weather sets the sky and the light only, never the wind or the swell">sky only</span></div>
  <div class="ss-prow ss-wxrow" role="group" aria-label="Weather presets">${Object.entries(WX_PRESETS).map(([k, p]) => `<button type="button" class="ss-preset" data-w="${k}">${p.name}</button>`).join("")}</div>
  <div class="ss-wrow" title="Cloud cover in okta: eighths of the sky under cloud, 0 clear to 8 overcast">${I.cloud}<span class="ss-lab">Clouds</span>${track("ss-okta", "Cloud cover, 0 to 8 okta", "okta")}<span class="ss-val" id="ss-okta-v">3 okta</span></div>
  <div class="ss-wrow" title="Storm light: from the clear sky's sun to the grey storm sky (no sun, no glitter, slate water)">${I.storm}<span class="ss-lab">Storm</span>${track("ss-wxs", "Storm light, none to full", "wxs")}<span class="ss-val" id="ss-wxs-v">none</span></div>
</section>`}
<div class="ss-later" aria-hidden="true" hidden>
  <div class="ss-laterrow"><span>+ Second swell</span><span class="tag">Later</span></div>
  <div class="ss-laterrow"><span>+ Gusts</span><span class="tag">Later</span></div>
</div>`;
ui.root.appendChild(stack);
const $s = (sel) => stack.querySelector(sel);
// #65: the Swell box shows with the island off too (the open sea draws the swell then, gpuSurface.js).
if (!ISLAND) $s("#ss-tiderow").hidden = true;
for (const el of stack.querySelectorAll("button, [role=slider], .ss-card")) el.addEventListener("pointerdown", (e) => e.stopPropagation());

// The (i) popover: the live summary, the arrows' legend and the short instructions (#chop-note's look).
// #48: the legend said the arrows "show where waves come from", which reads as an arrow pointing upwind; they stand
// there and point downwind, the way the waves (and now the clouds) go.
const note = document.createElement("div");
note.id = "sea-note";
note.hidden = true;
note.setAttribute("role", "note");
note.innerHTML = `<div class="sn-sum" id="sn-sum"></div>
  <p>Arrows on the compass stand where the waves come from and <b>point the way they travel</b>: <span class="k sea">orange</span> the wind sea, <span class="k swell">cyan</span> the swell. Hover a section to light its arrow.</p>
  <p><b>Presets</b> set wind, sea age, swell${ISLAND ? " and tide" : ""} in one go; any edit makes the sea Custom.</p>
  <p><b>Swell</b> follows the wind sea while locked${ISLAND ? "" : " (height and period; its bearing stays from SSW 200°, it does not turn with the wind)"}. Touching height, period, bearing or spread unlocks it; <b>Relock</b> ties it back.</p>
  <p><b>Chop</b> is worked out from the sea (AUTO). Drag its grip to set your own; AUTO or a double-click hands it back.</p>
  ${ISLAND ? "<p><b>Tide</b> raises or lowers the water at the island: high covers the reef, low leaves more dry.</p>" : ""}`;
document.body.appendChild(note);
const infoBtn = $s("#ss-info");
function placeNote() {
  const b = infoBtn.getBoundingClientRect(), w = note.offsetWidth || 280, h = note.offsetHeight || 0;
  const left = Math.max(12, Math.min(innerWidth - w - 12, b.left - w - 10));
  const top = Math.max(12, Math.min(innerHeight - h - 12, b.top - 8));
  note.style.left = `${Math.round(left)}px`;
  note.style.top = `${Math.round(top)}px`;
}
function setNote(open) {
  note.hidden = !open;
  infoBtn.classList.toggle("on", open);
  infoBtn.setAttribute("aria-expanded", String(open));
  if (open) { summary(); placeNote(); }
}
infoBtn.addEventListener("click", (e) => { e.stopPropagation(); setNote(note.hidden); });
document.addEventListener("pointerdown", (e) => { if (!note.hidden && !note.contains(e.target) && e.target !== infoBtn) setNote(false); }, true);
addEventListener("keydown", (e) => { if (e.key === "Escape" && !note.hidden) setNote(false); });
addEventListener("resize", () => { if (!note.hidden) placeNote(); });
ui.openSeaNote = setNote;

// ---------- the summary (honest numbers: the drawn sea) ----------
// #74 the wind sea's Hs: the bands on the grid and as explicit long waves, and the short waves the
// grid cannot hold, which the two ripple patches carry (the whole sea at 1-2 m/s). ?subgrid=old: the
// bands alone, as 34.30 (which read 0.0 m at 1 m/s).
const SUBGRID_OLD = ui.P.get("subgrid") === "old";
export function seaHs() {
  const st = globalThis.__oceanState;
  if (!st || !st.bands) return null;
  let v = 0;
  for (const b of st.bands) v += (b.significantHeight || 0) ** 2;
  if (!SUBGRID_OLD) for (const p of [st.chopPatch, st.finePatch]) if (p && p.modes) v += (p.significantHeight || 0) ** 2;
  return Math.sqrt(v);
}
ui.seaHs = seaHs;
// #74 the drawn sea's Hs as the summary's "Combined" reads it: the wind sea and the swell together.
export function seaHsCombined() {
  const hs = seaHs();
  if (hs === null) return null;
  const sw = swellView();
  return Math.hypot(hs, sw && sw.on ? sw.height : 0);
}
ui.seaHsCombined = seaHsCombined;
function summary() {
  const hs = seaHs(), sw = swellView();
  const swH = sw && sw.on ? sw.height : 0;
  const f = (v) => (v === null ? "–" : v < 0.95 ? v.toFixed(2) : v.toFixed(1)); // #74 light air reads in cm, not 0.0
  const lines = [`<p>Sea ${f(hs)} m from ${pointOf(windFrom())}</p>`];
  lines.push(sw.on ? `<p>Swell ${f(swH)} m / ${Math.round(sw.period)} s from ${pointOf(sw.fromDeg)}</p>` : "<p>Swell off</p>");
  { const a = num("age"), U = num("spd"), h = seaAgeHours(a, U); lines.push(`<p>${ageWord(a)[0].toUpperCase()}${ageWord(a).slice(1)}: ${hoursText(h)} of wind over ${kmText(seaFetchKm(a, U))}</p>`); }
  lines.push(`<p class="comb">Combined ${hs === null ? "–" : f(Math.hypot(hs, swH))} m</p>`);
  const html = lines.join("");
  const el = note.querySelector("#sn-sum");
  if (el.innerHTML !== html) el.innerHTML = html;
  ui.debug.seaSummary = { sea: hs, swell: swH, combined: hs === null ? null : Math.hypot(hs, swH), seaFrom: windFrom(), swellFrom: sw ? sw.fromDeg : null };
}

// ---------- drums (wind speed, swell height, swell period) ----------
function drum(id, o) {
  const el = $s(`#${id}`), canvas = el.querySelector("canvas"), ctx = canvas.getContext("2d");
  const st = { el, ctx, live: o.get(), drag: null, glow: 0, key: "" };
  const snap = (v) => Number((Math.round(clamp(v, o.lo, o.hi) / o.step) * o.step).toFixed(2));
  const publish = (v) => { st.live = clamp(v, o.lo, o.hi); o.set(snap(st.live)); };
  el.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    el.focus({ preventScroll: true });
    el.setPointerCapture(e.pointerId);
    cancel(o.coastKey);
    st.live = o.get();
    st.drag = { y: e.clientY, v: st.live, moved: false };
    sample(o.coastKey, st.live, performance.now());
  });
  el.addEventListener("pointermove", (e) => {
    if (!st.drag) return;
    if (!st.drag.moved && Math.abs(e.clientY - st.drag.y) < 3) return;
    st.drag.moved = true;
    publish(st.drag.v + (st.drag.y - e.clientY) * o.perPx);
    sample(o.coastKey, st.live, performance.now());
  });
  const end = () => {
    if (st.drag && st.drag.moved) release(o.coastKey, { min: o.lo, max: o.hi, tau: 0.3, ...o.coast, on: publish });
    st.drag = null;
  };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", () => { st.drag = null; cancel(o.coastKey); });
  el.addEventListener("lostpointercapture", () => { st.drag = null; });
  el.addEventListener("wheel", (e) => {
    e.preventDefault();
    e.stopPropagation();
    cancel(o.coastKey);
    publish(snap(o.get() + (e.deltaY < 0 ? -o.step : o.step)));
  }, { passive: false });
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    cancel(o.coastKey);
    publish(snap(o.get() + d * (e.shiftKey ? o.big : o.step)));
    e.preventDefault();
    e.stopPropagation();
  });
  if (o.dblclick) el.addEventListener("dblclick", (e) => { e.preventDefault(); cancel(o.coastKey); st.drag = null; o.dblclick(); });
  st.draw = (dim = 1) => {
    const value = o.get();
    const moving = !!st.drag || velocity(o.coastKey) !== 0;
    if (!moving) st.live = value;
    st.glow = moving ? 1 : ui.reduced ? 0 : st.glow * Math.exp(-(ui.dt || 0.016) / 0.14);
    if (st.glow < 0.02) st.glow = 0;
    const key = `${value}|${st.live.toFixed(3)}|${st.glow.toFixed(2)}|${dim}|${ui.themeTod}`;
    if (key === st.key) return;
    st.key = key;
    const W = canvas.width, H = canvas.height, s = 2, mid = H / 2, row = o.row * s;
    ctx.clearRect(0, 0, W, H);
    ctx.globalAlpha = dim;
    // the two rules the chosen value sits between
    const rw = o.ruleW * s;
    ctx.strokeStyle = "rgba(246,248,255,0.32)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(o.cx * s - rw / 2, mid - row / 2); ctx.lineTo(o.cx * s + rw / 2, mid - row / 2);
    ctx.moveTo(o.cx * s - rw / 2, mid + row / 2); ctx.lineTo(o.cx * s + rw / 2, mid + row / 2);
    ctx.stroke();
    ctx.textBaseline = "middle";
    ctx.textAlign = "center";
    const base = Math.round(st.live / o.step);
    for (let k = base - 3; k <= base + 3; k++) {
      const v = k * o.step;
      if (v < o.lo - 1e-6 || v > o.hi + 1e-6 || Math.abs(v - value) < o.step * 0.6) continue;
      const dy = (st.live - v) * (row / o.step);
      if (Math.abs(dy) > H / 2) continue;
      const near = 1 - Math.min(1, Math.abs(dy) / (H / 2));
      ctx.globalAlpha = dim * (0.12 + 0.36 * near * near);
      ctx.font = `400 ${o.small * s}px Geist Mono, ui-monospace, monospace`;
      ctx.fillStyle = "#F6F8FF";
      ctx.fillText(o.fmt(v), o.cx * s, mid + dy);
    }
    const txt = o.fmt(value), dy = (st.live - value) * (row / o.step);
    ctx.globalAlpha = dim;
    ctx.font = `400 ${o.big_px * s}px Geist Mono, ui-monospace, monospace`;
    const nw = ctx.measureText(txt).width;
    ctx.font = `500 ${o.unit_px * s}px Barlow, sans-serif`;
    const uw = ctx.measureText(o.unit).width, gap = 3 * s;
    const left = o.cx * s - (nw + gap + uw) / 2;
    ctx.textAlign = "left";
    ctx.font = `400 ${o.big_px * s}px Geist Mono, ui-monospace, monospace`;
    ctx.fillStyle = st.glow > 0.08 ? o.hot : "#F6F8FF";
    ctx.fillText(txt, left, mid + dy + s);
    ctx.font = `500 ${o.unit_px * s}px Barlow, sans-serif`;
    ctx.fillStyle = "#F6F8FF";
    ctx.fillText(o.unit, left + nw + gap, mid + dy + s * 1.5);
    ctx.globalAlpha = 1;
    // fade the drum's top and bottom into the card
    // (transparent canvas: the section's hover tint shows through; the fade erases)
    ctx.globalCompositeOperation = "destination-out";
    const fade = (y0, y1) => { const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, "rgba(0,0,0,0.85)"); g.addColorStop(1, "rgba(0,0,0,0)"); ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0)); };
    fade(0, 5 * s); fade(H, H - 5 * s);
    ctx.globalCompositeOperation = "source-over";
    el.setAttribute("aria-valuemin", String(o.lo));
    el.setAttribute("aria-valuemax", String(o.hi));
    el.setAttribute("aria-valuenow", String(value));
    el.setAttribute("aria-valuetext", o.text(value));
  };
  return st;
}
const fmt1 = (v) => (Math.abs(v * 10 - Math.round(v * 10)) < 1e-6 ? v.toFixed(1) : v.toFixed(2));
const spdDrum = drum("ss-spd", {
  get: () => num("spd"), set: (v) => ui.set("spd", v), lo: 0, hi: WIND_MAX, step: 0.5, big: 5, perPx: 0.045, coastKey: "spd",
  coast: { maxAbs: 14, ignore: 3, stop: 0.35 }, fmt: (v) => v.toFixed(1), unit: "m/s", text: (v) => `${v.toFixed(1)} metres per second`,
  cx: 38, ruleW: 68, row: 15, small: 9, big_px: 15, unit_px: 9, hot: WIND_C,
});
const swF = {
  height: { lo: SWELL_LIMITS.height[0], hi: SWELL_LIMITS.height[1], step: 0.1, big: 0.5, perPx: 0.0125, coast: { maxAbs: 1.4, ignore: 0.3, stop: 0.035 }, unit: "m" },
  period: { lo: SWELL_LIMITS.period[0], hi: SWELL_LIMITS.period[1], step: 0.5, big: 2, perPx: 0.05, coast: { maxAbs: 5.6, ignore: 1.2, stop: 0.14 }, unit: "s" },
};
const swDrums = {
  height: drum("ss-swh", { ...swF.height, get: () => swellView().height, set: (v) => setSwellUser("height", v), coastKey: "sw-height", fmt: fmt1, text: (v) => (v > 0.005 ? `${fmt1(v)} metres` : "off"), cx: 41, ruleW: 60, row: 13, small: 8, big_px: 15, unit_px: 9, hot: SWELL_C, dblclick: () => setSwellUser("height", null) }),
  period: drum("ss-swt", { ...swF.period, get: () => swellView().period, set: (v) => setSwellUser("period", v), coastKey: "sw-period", fmt: fmt1, text: (v) => `${fmt1(v)} seconds`, cx: 41, ruleW: 60, row: 13, small: 8, big_px: 15, unit_px: 9, hot: SWELL_C, dblclick: () => setSwellUser("period", null) }),
};

// ---------- sliders (age, spread, tide, current): click or drag along, arrow keys ----------
function slider(id, o) {
  const el = $s(`#${id}`), fill = el.querySelector(".ss-fill"), thumb = el.querySelector(".ss-thumb");
  let drag = false;
  const at = (x) => { const r = el.getBoundingClientRect(); return o.lo + clamp((x - r.left) / Math.max(1, r.width), 0, 1) * (o.hi - o.lo); };
  const snap = (v) => Number((Math.round(clamp(v, o.lo, o.hi) / o.step) * o.step).toFixed(3));
  el.addEventListener("pointerdown", (e) => { e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId); drag = true; o.set(snap(at(e.clientX))); });
  el.addEventListener("pointermove", (e) => { if (drag) o.set(snap(at(e.clientX))); });
  const end = () => { drag = false; };
  el.addEventListener("pointerup", end);
  el.addEventListener("pointercancel", end);
  el.addEventListener("lostpointercapture", end);
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!d) return;
    o.set(snap(o.get() + d * (e.shiftKey ? o.big : o.step)));
    e.preventDefault();
    e.stopPropagation();
  });
  let last = "";
  return {
    draw() {
      const v = o.get(), t = (v - o.lo) / (o.hi - o.lo);
      const z = o.zero !== undefined ? (o.zero - o.lo) / (o.hi - o.lo) : 0;
      const key = `${v}`;
      if (key === last) return;
      last = key;
      fill.style.left = `${Math.min(t, z) * 100}%`;
      fill.style.width = `${Math.abs(t - z) * 100}%`;
      thumb.style.left = `${t * 100}%`;
      el.setAttribute("aria-valuemin", String(o.lo));
      el.setAttribute("aria-valuemax", String(o.hi));
      el.setAttribute("aria-valuenow", String(v));
      el.setAttribute("aria-valuetext", o.text(v));
    },
  };
}
const ageWord = (v) => (v > 1.001 ? "old swell" : v >= 0.995 ? "fully developed" : v >= 0.72 ? "old" : v < 0.4 ? "young" : "building");
const ageS = slider("ss-age", { lo: 0, hi: AGE_MAX, step: 0.02, big: 0.1, get: () => num("age"), set: (v) => ui.set("age", String(v)), text: (v) => `sea age ${ageWord(v)}, ${hoursText(seaAgeHours(v, num("spd")))} of wind over ${kmText(seaFetchKm(v, num("spd")))}` });
const sprS = slider("ss-spr", { lo: 0, hi: 1, step: 0.05, big: 0.2, get: () => swellView().spread, set: (v) => setSwellUser("spread", v), text: (v) => `${v < 0.34 ? "clean" : v > 0.66 ? "mixed" : "some spread"}, ${Math.round((swellView().spreadRad * 180) / Math.PI)} degrees each side` });
const tideS = ISLAND ? slider("ss-tide", { lo: -0.8, hi: 0.8, step: 0.1, big: 0.4, get: () => tideNow(), set: (v) => ui.set("tide", v.toFixed(1)), text: (v) => `${tideText(v)} above still water` }) : null;
const curS = slider("ss-cur", { lo: -3, hi: 3, step: 0.1, big: 0.5, zero: 0, get: () => num("cur"), set: (v) => ui.set("cur", String(Math.round(v * 10) / 10)), text: (v) => curWords(v) });
ui.inputs.tide = tideEl;
function tideText(v) { const r = Math.round(v * 10) / 10; return r === 0 ? "0.0 m" : `${r > 0 ? "+" : "−"}${Math.abs(r).toFixed(1)} m`; }
function curText(v) { return Math.abs(v) < 0.15 ? "still" : `${v < 0 ? "−" : "+"}${Math.abs(v).toFixed(1)} m/s`; }
function curWords(v) { return Math.abs(v) < 0.15 ? "still" : `${Math.abs(v).toFixed(1)} metres per second ${v < 0 ? "against" : "with"} the wind`; }

// ---------- direction readouts (keys and wheel; the compass arrows are the drag) ----------
function dirCtl(id, get, set) {
  const el = $s(`#${id}`);
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!d) return;
    set(wrap(get() + d * (e.shiftKey ? 15 : 1)));
    e.preventDefault();
    e.stopPropagation();
  });
  el.addEventListener("wheel", (e) => { e.preventDefault(); e.stopPropagation(); set(wrap(get() + (e.deltaY < 0 ? 5 : -5))); }, { passive: false });
}
dirCtl("ss-wdir", windFrom, (from) => { cancel("dir"); ui.set("dir", wrap(from + 180)); });
dirCtl("ss-swdir", () => swellView().fromDeg, (from) => { cancel("swelldir"); setSwellUser("dir", wrap(from + 180)); });

// ---------- chop: worked out, with a grip to override ----------
const chopEl = $s("#ss-chop"), autoBtn = $s("#ss-auto");
let chopDrag = false;
const chopAt = (x) => { const r = chopEl.getBoundingClientRect(); return Math.round(clamp((x - r.left) / Math.max(1, r.width), 0, 1) * 25) / 10; };
const toAuto = () => { if (typeof ui.clearChopOverride === "function") ui.clearChopOverride(); };
chopEl.addEventListener("pointerdown", (e) => { e.preventDefault(); chopEl.focus({ preventScroll: true }); chopEl.setPointerCapture(e.pointerId); chopDrag = { x: e.clientX, moved: false }; });
chopEl.addEventListener("pointermove", (e) => {
  if (!chopDrag) return;
  if (!chopDrag.moved && Math.abs(e.clientX - chopDrag.x) < 3) return;
  chopDrag.moved = true;
  ui.set("chop", chopAt(e.clientX).toFixed(1));
});
chopEl.addEventListener("pointerup", (e) => { if (chopDrag && !chopDrag.moved && e.detail < 2) ui.set("chop", chopAt(e.clientX).toFixed(1)); chopDrag = false; });
chopEl.addEventListener("pointercancel", () => { chopDrag = false; });
chopEl.addEventListener("dblclick", (e) => { e.preventDefault(); chopDrag = false; toAuto(); });
chopEl.addEventListener("keydown", (e) => {
  if (e.key === "Delete" || e.key === "Backspace" || e.key === "a" || e.key === "A") { toAuto(); e.preventDefault(); e.stopPropagation(); return; }
  const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!d) return;
  ui.set("chop", clamp(Math.round((num("chop") + d * (e.shiftKey ? 0.5 : 0.1)) * 10) / 10, 0, 2.5).toFixed(1));
  e.preventDefault();
  e.stopPropagation();
});
autoBtn.addEventListener("click", (e) => { e.stopPropagation(); if (globalThis.__steep && globalThis.__steep.override) toAuto(); });

// ---------- clarity: the Secchi reticle, dragged down for clearer water ----------
// #105 Weather: the sky only (sky.js setWeather); the address carries it as ?wx= (a preset) or ?okta= / ?wxstorm=
const wxUrl = () => {
  const u = new URL(location.href), w = weatherNow(), p = weatherPreset();
  for (const k of ["wx", "okta", "wxstorm"]) u.searchParams.delete(k);
  if (!w.forced && p !== "fair") { if (p) u.searchParams.set("wx", p); else { u.searchParams.set("okta", String(w.okta)); u.searchParams.set("wxstorm", String(w.storm)); } }
  history.replaceState(history.state, "", u.toString());
};
const wxSet = (o) => { setWeather(o); wxUrl(); };
const oktaS = WX_OLD ? null : slider("ss-okta", { lo: 0, hi: 8, step: 1, big: 2, get: () => weatherNow().okta, set: (v) => wxSet({ okta: v }), text: (v) => `${v} okta` });
const wxsS = WX_OLD ? null : slider("ss-wxs", { lo: 0, hi: 1, step: 0.05, big: 0.25, get: () => weatherNow().storm, set: (v) => wxSet({ storm: v }), text: (v) => (v <= 0 ? "none" : `${Math.round(v * 100)} percent`) });
if (!WX_OLD) for (const b of stack.querySelectorAll(".ss-wxrow .ss-preset")) b.addEventListener("click", () => { const p = WX_PRESETS[b.dataset.w]; wxSet({ okta: p.okta, storm: p.storm }); });
const clarEl = $s("#ss-clar");
let clarDrag = null;
const setClar = (v) => ui.set("clarity", Math.round(clamp(v, 3, 40) * 10) / 10);
clarEl.addEventListener("pointerdown", (e) => { e.preventDefault(); clarEl.focus({ preventScroll: true }); clarEl.setPointerCapture(e.pointerId); clarDrag = { y: e.clientY, x: e.clientX, v: num("clarity") }; });
clarEl.addEventListener("pointermove", (e) => { if (clarDrag) setClar(clarDrag.v + (e.clientY - clarDrag.y) * 0.4 + (e.clientX - clarDrag.x) * 0.2); });
const clarEnd = () => { clarDrag = null; };
clarEl.addEventListener("pointerup", clarEnd);
clarEl.addEventListener("pointercancel", clarEnd);
clarEl.addEventListener("wheel", (e) => { e.preventDefault(); e.stopPropagation(); setClar(Math.round(num("clarity")) + (e.deltaY > 0 ? 1 : -1)); }, { passive: false });
clarEl.addEventListener("keydown", (e) => {
  if (!/Arrow(Up|Down|Left|Right)/.test(e.key)) return;
  const d = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : -1;
  setClar(Math.round(num("clarity")) + d * (e.shiftKey ? 5 : 1));
  e.preventDefault();
  e.stopPropagation();
});

// ---------- swell lock ----------
$s("#ss-relock").addEventListener("click", (e) => { e.stopPropagation(); for (const k of ["sw-height", "sw-period", "swelldir"]) cancel(k); relockSwell(); });

// ---------- presets and Custom ----------
// The values a preset left, read back each frame: once any differs (an edit by any route: the card,
// the compass, the keys), the sea is Custom.
function snapshot() {
  return JSON.stringify([num("spd"), num("dir"), num("age"), !!(globalThis.__steep && globalThis.__steep.override), swellUser.height, swellUser.period, swellUser.dir, swellUser.spread, ISLAND ? tideNow() : 0]);
}
const sea = { preset: null, snap: null, custom: false, before: null };
const autoTile = { armed: false, active: false, before: null, since: -1, first: true }; // #74 the storm tile (below)
function writeAddress() {
  try {
    const u = new URL(location.href);
    writeSwellParams(u.searchParams, swellUser);
    writeSeaParams(u.searchParams, { tide: ISLAND ? tideNow() : 0, preset: sea.preset });
    // #46 ?sky=storm is only the standalone override: the sky outside the Storm preset (sea.before.sky while the
    // Storm scene is on). ?preset=storm already brings the storm sky at load, and writing sky=storm for it made a
    // reload of a Storm address start with the storm sky "from before", so leaving Storm kept it.
    if (sea.before ? sea.before.sky : isStormSky()) u.searchParams.set("sky", "storm"); else if (u.searchParams.get("sky") === "storm") u.searchParams.delete("sky");
    history.replaceState(history.state, "", u.toString());
  } catch { /* a file: page */ }
}
// #11 the scene a preset can carry (Storm): the sea size, the depth (island off) and the camera. The size,
// the depth request and the camera's mode before it are kept (sea.before) and put back by a preset without
// one (the overview camera: Reset view). At load an address ?size=, ?depth=, ?clarity= or camera wins over the preset.
// #49 the clarity (Secchi depth) from before is kept too; clarSet is the value the scene put in, so a clarity the
// user dragged during the Storm (that does not make the sea Custom) is left as they set it.
function sceneNow() { return { size: autoTile.active ? autoTile.before : num("size"), depth: globalThis.__depthRequest ? globalThis.__depthRequest.request : num("depth"), sky: isStormSky(), clarity: num("clarity"), clarSet: null }; }
function setCam(mode, tries = 0) {
  const V = globalThis.__oceanViewCmd;
  if (!V) { if (tries < 120) requestAnimationFrame(() => setCam(mode, tries + 1)); return; }
  if (mode === "boat") {
    // Behind the boat on the way the waves go, looking up into them a little off the wind (dir is where the
    // wind blows to: the travel heading (cos, sin) in x, z).
    const d = (num("dir") * Math.PI) / 180;
    V.boat(true, { yaw: Math.atan2(Math.cos(d), Math.sin(d)) + 0.5 });
  } else { V.boat(false); V.reset(); }
}
function applyScene(sc, load) {
  const P = ui.P, keepSize = load && P.has("size"), keepDepth = load && P.has("depth"), keepClar = load && P.has("clarity");
  const keepCam = load && ["cam", "camdist", "campitch", "camyaw", "camtarget"].some((k) => P.has(k));
  if (sc) {
    if (!sea.before) sea.before = sceneNow();
    // The island page keeps its own size (a 1000 m sea is a four times bigger island) and its shelf.
    if (sc.size && !ISLAND && !keepSize) ui.set("size", String(sc.size));
    if (sc.depth && !ISLAND && !keepDepth && globalThis.__depthRequest) globalThis.__depthRequest.set(sc.depth);
    if (sc.cam && !keepCam) setCam(sc.cam);
    if (sc.sky) setStormSky(sc.sky === "storm"); // the storm sky; the clock is left as it is
    if (sc.clarity && !keepClar) { ui.set("clarity", String(sc.clarity)); sea.before.clarSet = num("clarity"); }
  } else if (sea.before) {
    const b = sea.before;
    sea.before = null;
    ui.set("size", String(b.size));
    if (globalThis.__depthRequest) globalThis.__depthRequest.set(b.depth);
    setCam("overview");
    setStormSky(b.sky); // the sky from before the Storm (on if the page was already ?sky=storm)
    if (b.clarSet !== null && num("clarity") === b.clarSet) ui.set("clarity", String(b.clarity));
  }
}
export function applyPreset(name, load = false) {
  const p = PRESETS[name];
  if (!p) return false;
  for (const k of ["spd", "dir", "sw-height", "sw-period", "swelldir"]) cancel(k);
  toAuto();
  ui.set("spd", p.spd);
  ui.set("dir", wrap(p.from + 180));
  ui.set("age", String(p.age));
  if (ISLAND && tideEl) ui.set("tide", p.tide.toFixed(1));
  setSwellUserMany({ height: p.swell.height, period: p.swell.period, dir: wrap(p.swell.from + 180), spread: p.swell.spread }, false);
  applyScene(p.scene || null, load);
  sea.preset = name;
  sea.custom = false;
  globalThis.__seaPreset = name;
  sea.snap = snapshot();
  writeAddress();
  return true;
}
for (const b of stack.querySelectorAll(".ss-preset")) b.addEventListener("click", (e) => { e.stopPropagation(); applyPreset(b.dataset.p); });
{ // ?preset= at load (after main.js has read the rest of the address)
  const want = (ui.P.get("preset") || "").toLowerCase();
  // #46 an address 34.19 wrote for the Storm preset carries sky=storm beside preset=storm: that sky is the
  // preset's, not one from before it, so the sky before the Storm is the clear one.
  if (want === "storm" && ui.P.get("sky") === "storm") setStormSky(false);
  if (PRESET_NAMES.includes(want)) applyPreset(want, true);
  else sea.snap = snapshot();
}
// The tide and the spread ride in the address as they change (the swell's own fields already do).
if (tideEl) tideEl.addEventListener("input", () => { if (!sea.preset) writeAddress(); });
function watchCustom() {
  const now = snapshot();
  if (now === sea.snap) return;
  sea.snap = now;
  sea.custom = true;
  // #46 an edit away from a preset that carries a scene (Storm) leaves its scene too: the size, depth, camera
  // and sky from before it come back, as they do for another preset.
  if (sea.preset) { sea.preset = null; globalThis.__seaPreset = null; applyScene(null); }
  writeAddress();
}
ui.applySeaPreset = applyPreset;

// #74 the storm tile. With the island off, a wind sea whose peak no longer fits a train of crests on
// the sea's tile (peak wavelength at this depth over 0.8 of the size: about 16 m/s fully developed
// at 40 m on the 250 m sea, 24 m/s at the default age) brings the 1000 m sea, as the Storm and
// Groundswell presets do, by the same live size change (no reload); only the size, not Storm's depth,
// sky, camera or clarity. Once the peak is back under 0.65 of the size from before, that size comes
// back. It stays out of the way of:
//  - the island (a 1000 m sea is a four times bigger island): off on the island page;
//  - a size the user chose: an address ?size= or a share whose size is not the default 250, or a
//    size change by hand while it is on, turns it off for the page;
//  - a preset's scene (Storm, Groundswell): while one is in force it does nothing, and the size from
//    before it (sea.before, sceneNow) is the size from before the storm tile;
//  - #71's reloads: hud.js carries the size from before (ui.autoTile) when the Island row turns
//    the island on, and a share link carries it too (share.js), so neither starts a 1000 m island.
// A change waits 0.6 s of a steady need (the drum coasts through speeds); the first look at load
// does not wait. ?autotile=0 turns it off.
const AUTO_SIZE = 1000, AUTO_IN = 0.8, AUTO_OUT = 0.65;
{
  const P = ui.P, share = parseShare(location.search);
  const chosen = (P.has("size") && Number(P.get("size")) !== 250) || (share && share.size !== 250);
  autoTile.armed = !ISLAND && P.get("autotile") !== "0" && !chosen;
}
globalThis.__autoTile = autoTile;
ui.autoTile = () => ({ active: autoTile.active, before: autoTile.before, armed: autoTile.armed });
function peakFits() {
  const U = num("spd"), age = num("age");
  if (!(U > 0.5)) return Infinity;
  const w = peakAngularFrequency(U, GRAVITY) * peakScale(Math.min(age, 1));
  const cap = globalThis.__depthCap, depth = cap && Number.isFinite(cap.live) ? cap.live : num("depth");
  return (2 * Math.PI) / Math.max(wavenumber(w, depth, GRAVITY), 1e-6); // the peak wavelength here, m
}
function autoTileTick() {
  if (!autoTile.armed) return;
  const scene = sea.preset && PRESETS[sea.preset] ? PRESETS[sea.preset].scene : null;
  if (autoTile.active && num("size") !== AUTO_SIZE) { // the size was changed by hand: leave it to the user
    autoTile.active = false; autoTile.before = null; autoTile.armed = false; return;
  }
  if (scene && scene.size) { // a preset's own sea is in force (its sea.before holds the size from before)
    if (autoTile.active) { autoTile.active = false; autoTile.before = null; }
    autoTile.since = -1;
    return;
  }
  const base = autoTile.active ? autoTile.before : num("size");
  const lp = peakFits();
  const want = autoTile.active ? !(lp < AUTO_OUT * base) : base < AUTO_SIZE && lp > AUTO_IN * base;
  if (want === autoTile.active) { autoTile.since = -1; autoTile.first = false; return; }
  const now = performance.now();
  if (autoTile.since < 0) autoTile.since = now;
  if (!autoTile.first && now - autoTile.since < 600) return;
  autoTile.first = false; autoTile.since = -1;
  if (want) { autoTile.before = num("size"); autoTile.active = true; ui.set("size", String(AUTO_SIZE)); }
  else { const b = autoTile.before; autoTile.active = false; autoTile.before = null; ui.set("size", String(b)); }
  ui.debug.autoTile = { active: autoTile.active, before: autoTile.before, peak: lp };
}
setInterval(autoTileTick, 200);
setTimeout(autoTileTick, 0);
// #71 for the HUD's reloads (hud.js carryDepth): the scene of the preset in force, and the size and
// depth from before it (null without one).
ui.seaScene = () => ({ scene: sea.preset && PRESETS[sea.preset] ? PRESETS[sea.preset].scene || null : null, before: sea.before ? { ...sea.before } : null });

// ---------- hover cross-highlight (arrow.js lights the arrow) ----------
for (const id of ["ss-wind", "ss-swell"]) {
  const sec = $s(`#${id}`);
  sec.addEventListener("pointerenter", () => { ui.seaHover = sec.dataset.sec; });
  sec.addEventListener("pointerleave", () => { if (ui.seaHover === sec.dataset.sec) ui.seaHover = null; });
  sec.addEventListener("focusin", () => { ui.seaHover = sec.dataset.sec; });
  sec.addEventListener("focusout", () => { if (ui.seaHover === sec.dataset.sec) ui.seaHover = null; });
}

// ---------- per frame ----------
const txt = (sel, s) => { const el = $s(sel); if (el.textContent !== s) el.textContent = s; };
const tog = (el, c, on) => { if (el.classList.contains(c) !== on) el.classList.toggle(c, on); };
function fitStack() {
  // At 1280 x 800 it fits as drawn. On a shorter window it is scaled down to fit between the top
  // buttons and the dial rather than run under either.
  const bottom = parseFloat(stack.style.bottom) || 58;
  const room = innerHeight - bottom - 70, h = stack.offsetHeight;
  const k = h > room && room > 120 ? room / h : 1;
  const t = k < 1 ? `scale(${k.toFixed(3)})` : "";
  if (stack.style.transform !== t) stack.style.transform = t;
}
ui.register({
  draw() {
    const on = !ui.clean;
    tog(stack, "on", on);
    if (!on) { ui.seaHover = null; return; }
    watchCustom();
    // presets
    for (const b of stack.querySelectorAll(".ss-preset")) tog(b, "on", b.dataset.p === sea.preset);
    tog($s("#ss-custom"), "on", !sea.preset && sea.custom);
    // wind sea
    const spd = num("spd"), force = Math.min(12, Math.floor(bfLevel(spd)));
    spdDrum.draw();
    txt("#ss-bf", `F${force}`);
    txt("#ss-bfname", BF[force]);
    txt("#ss-wdir", `from ${from3(windFrom())}`);
    $s("#ss-wdir").setAttribute("aria-valuenow", String(windFrom()));
    $s("#ss-wdir").setAttribute("aria-valuetext", `from ${pointOf(windFrom())}, ${windFrom()} degrees`);
    ageS.draw();
    { const a = num("age"); txt("#ss-age-v", a > 1.001 ? "old" : hoursText(seaAgeHours(a, spd))); }
    const chop = num("chop"), over = !!(globalThis.__steep && globalThis.__steep.override);
    txt("#ss-chop-v", chop.toFixed(1));
    const cp = `${(clamp(chop / 2.5, 0, 1) * 100).toFixed(1)}%`;
    if (chopEl.style.getPropertyValue("--v") !== cp) chopEl.style.setProperty("--v", cp);
    tog(chopEl, "over", over);
    txt("#ss-auto", over ? "↺ auto" : "auto");
    tog(autoBtn, "over", over);
    autoBtn.tabIndex = over ? 0 : -1;
    autoBtn.title = over ? "Your chop. Click to hand it back to the sea (auto)." : "Worked out from the sea";
    chopEl.setAttribute("aria-valuenow", chop.toFixed(1));
    chopEl.setAttribute("aria-valuetext", `${chop.toFixed(1)}, ${over ? "set by you" : "auto"}`);
    // swell
    {
      const v = swellView();
      swDrums.height.draw(1);
      swDrums.period.draw(v.on ? 1 : 0.45);
      txt("#ss-swdir-v", v.on ? `from ${from3(v.fromDeg)}` : `off · from ${from3(v.fromDeg)}`);
      $s("#ss-swdir").setAttribute("aria-valuenow", String(v.fromDeg));
      $s("#ss-swdir").setAttribute("aria-valuetext", `swell from ${pointOf(v.fromDeg)}, ${v.fromDeg} degrees`);
      sprS.draw();
      $s("#ss-locked").hidden = !v.locked;
      $s("#ss-relock").hidden = v.locked;
      tog($s("#ss-swell"), "off", !v.on);
    }
    // water
    if (tideS) { tideS.draw(); txt("#ss-tide-v", tideText(tideNow())); }
    const clar = num("clarity");
    txt("#ss-clar-v", `${Math.round(clar)} m`);
    const disk = $s("#ss-clar .disk"), op = (1 - 0.8 * clamp((clar - 3) / 37, 0, 1)).toFixed(2);
    if (disk.getAttribute("opacity") !== op) disk.setAttribute("opacity", op);
    clarEl.setAttribute("aria-valuenow", String(Math.round(clar)));
    clarEl.setAttribute("aria-valuetext", `${Math.round(clar)} metres Secchi depth`);
    curS.draw();
    txt("#ss-cur-v", curText(num("cur")));
    if (oktaS) {
      const w = weatherNow(), p = weatherPreset();
      oktaS.draw(); wxsS.draw();
      txt("#ss-okta-v", `${w.okta} okta`); txt("#ss-wxs-v", w.storm <= 0 ? "none" : `${Math.round(w.storm * 100)}%`);
      for (const b of stack.querySelectorAll(".ss-wxrow .ss-preset")) tog(b, "on", b.dataset.w === p);
    }
    // cross-highlight from the arrows
    tog($s("#ss-wind"), "hl", ui.arrowHover === "wind" || ui.seaHover === "wind");
    tog($s("#ss-swell"), "hl", ui.arrowHover === "swell" || ui.seaHover === "swell");
    if (!note.hidden) summary();
    fitStack();
    ui.debug.seaStack = { preset: sea.preset, stormSky: isStormSky(), custom: sea.custom, locked: swellView().locked, tide: tideNow(), spread: swellView().spread, chop, chopAuto: !over, ageHours: seaAgeHours(num("age"), spd), windFrom: windFrom(), force };
  },
  hide() { stack.classList.remove("on"); ui.seaHover = null; },
});
