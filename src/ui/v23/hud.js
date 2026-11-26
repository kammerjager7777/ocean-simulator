// v30.23 HUD, the Hairline layer (modern-ui-spec §6): settings column (Open / Minimised / Layers sheet; H, Esc),
// pause button (Space), stats line (S, 2 Hz), version, toast. DOM only; the look is v23.css. The old glass panel
// and strip stay hidden in the DOM because their inputs (#boat, #flags, #pause) and stat ids stay the source of truth.
import { ui, LAYERS, store, $ } from "./core.js";
import { shareSettingsFromPage, shareUrl } from "./share.js";
import { SHORE_ON, SWELL_LIMITS } from "../../physics/shoreWaves.js";
const hud = document.createElement("div"); hud.id = "v23-hud"; document.body.appendChild(hud);
const vg = document.createElement("div"); vg.id = "v23-vignette"; document.body.appendChild(vg);
const SVG_SET = `<svg width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true"><path class="ic" d="M-7 -4H7M-7 0H7M-7 4H7"/><circle class="dot" cx="-3" cy="-4" r="1.35"/><circle class="dot" cx="3" cy="0" r="1.35"/><circle class="dot" cx="-1" cy="4" r="1.35"/></svg>`;
const SVG_PAUSE = `<svg width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true"><path class="bars" d="M-3.2 -5.2V5.2M3.2 -5.2V5.2"/><path class="play" d="M-3.6 -5.4L6 0L-3.6 5.4Z"/></svg>`;
const CHEV = `<svg class="chev" viewBox="0 0 8 10" aria-hidden="true"><path d="M2 1.5L6 5L2 8.5"/></svg>`;
const BACK = `<svg class="chev" viewBox="0 0 8 10" aria-hidden="true" style="margin:0 6px 0 0"><path d="M6 1.5L2 5L6 8.5"/></svg>`;
// A row with a value at its right, dragged left and right (and stepped with the arrow keys), like the age and current boxes.
const slideRowHtml = (id, name, label) => `<div class="hrow hsl" id="${id}" role="slider" tabindex="0" aria-label="${label}"><span class="nm l1"><span class="plate">${name}</span></span><span class="n4 plate val" id="${id}-v"></span></div>`;
// The swell (island only): on / off, then its height, period and the direction it travels toward.
const SWELL_ROWS = SHORE_ON ? `
    ${'<div class="hrow" id="hr-swell" role="switch" tabindex="0"><span class="nm l1"><span class="plate">Swell</span></span><span class="tg"></span></div>'}
    ${slideRowHtml("hr-swh", "Swell height", "Swell height, metres")}
    ${slideRowHtml("hr-swt", "Swell period", "Swell period, seconds")}
    ${slideRowHtml("hr-swd", "Swell toward", "Swell direction, the way it travels, degrees")}` : "";
const row = (id, name, right, extra = "") => `<div class="hrow" id="${id}" role="switch" tabindex="0" ${extra}><span class="nm l1"><span class="plate">${name}</span></span>${right}</div>`;
hud.innerHTML = `
  <button class="hb" id="hb-set" type="button" aria-label="Settings" title="Settings" aria-expanded="true">${SVG_SET}</button>
  <div id="hud-head"><div id="hud-title">Ocean Simulator</div><div id="hud-ver">V32 (dev)</div></div>
  <div id="hud-rows">
    ${row("hr-boat", "Boat", '<span class="tg"></span>')}
    ${row("hr-flags", "Break flags", '<span class="tg"></span>')}
    <div class="hrow" id="hr-layers" role="button" tabindex="0" aria-label="Layers"><span class="nm l1"><span class="plate">Layers</span></span><span class="cnt n4 tx plate" id="hr-cnt">4/7</span>${CHEV}</div>
    ${row("hr-clean", "Clean view", '<span class="tg"></span>')}
    ${row("hr-stats", "Stats", '<span class="tg"></span>')}
    ${row("hr-island", "Island", '<span class="tg"></span>')}
    <div class="hrow" id="hr-itype" role="radiogroup" aria-label="Island type"><span class="nm l1"><span class="plate">Island type</span></span><span class="ity n4 plate" role="radio" tabindex="0" data-t="reef">Reef</span><span class="ity n4 plate" role="radio" tabindex="0" data-t="beach">Beach</span></div>${SWELL_ROWS}
    <div class="hrow" id="hr-waves" role="radiogroup" aria-label="Waves"><span class="nm l1">Waves</span><span class="n4" id="waves-read">Spectral</span></div>
    <div class="hrow waves-soon" id="hr-waves-hybrid" aria-disabled="true" title="Hybrid breakers are coming soon"><span class="nm l1">Hybrid</span><span class="n4">coming soon</span></div>
    <div class="hrow" id="hr-share" role="button" tabindex="0"><span class="nm l1">Copy link</span></div>
    <div class="hrow" id="hr-fit" role="button" tabindex="0"><span class="nm l1">Fit ocean</span></div>
    <div class="hrow" id="hr-reset" role="button" tabindex="0"><span class="nm l1">Reset view</span></div>
    <div class="hrows-end"></div>
  </div>
  <div id="hud-sheet" class="sheet-off">
    <div class="hrow" id="hs-back" role="button" tabindex="0" aria-label="Back"><span class="nm l1"><span class="plate">${BACK}Layers</span></span><span class="l2 plate" id="hs-hide">Hide all <span class="n4">U</span></span></div>
    ${LAYERS.map(([k, n, , d]) => `<div class="hrow" id="hl-${k}" role="switch" tabindex="0"><span class="dg n4 tx plate">${d}</span><span class="nm l1"><span class="plate">${n}</span></span><span class="tg"></span></div>`).join("")}
    <div class="hrows-end"></div>
  </div>
  <button class="hb" id="hb-pause" type="button">${SVG_PAUSE}</button>
  <div id="hud-pl"><span class="l1 plate" id="hud-pause-l">Pause</span><span class="n4 plate">Space</span></div>
  <div id="hud-stats" class="plate"><span class="l1 mu">FPS</span> <span class="n3" id="hs-fps">--</span><span class="sep">·</span><span class="l1 mu">Foam</span> <span class="n3" id="hs-foam">--</span><span class="sep">·</span><span class="n3 ac" id="hs-f">F-</span></div>
  <div id="hud-toast" class="plate" role="status" aria-live="polite"><span class="l1 tx" id="ht-n"></span><span class="st" id="ht-s"></span></div>
  <div id="chop-note" hidden role="note">
    <p>Real seas mix two kinds of waves. <span class="k sea">Wind-sea</span> (orange) is short, steep chop from the wind right here. <span class="k swell">Swell</span> (cyan) is long, smooth waves from storms far away. Young seas are mostly wind-sea; old seas are mostly swell. The mix sets the chop number.</p>
    <p>Sea age and the current are the two boxes under the wave.</p>
    <p><span class="k sea">Thick curve</span> — wind-sea, the chop from the local wind.</p>
    <p><span class="k swell">Thin curve</span> — swell, older long waves.</p>
    <p><span class="k mean">Straight line</span> — mean water level.</p>
    <p>Drag the wave to override. Click the wave to follow the sea again.</p>
  </div>`;
const q = (s) => hud.querySelector(s);
// ---------- panel state: open | min, plus the Layers sheet ----------
let panel = store.get("ocean.ui.panel", matchMedia("(max-width: 899px), (pointer: coarse)").matches ? "min" : "open") === "min" ? "min" : "open", sheet = false;
function syncPanel() {
  q("#hud-rows").classList.toggle("hidden-col", panel === "min"); q("#hud-rows").classList.toggle("rows-left", panel !== "min" && sheet);
  q("#hud-sheet").classList.toggle("sheet-off", panel === "min" || !sheet); q("#hb-set").setAttribute("aria-expanded", String(panel !== "min"));
}
const setPanel = (p) => { panel = p; store.set("ocean.ui.panel", p); if (p === "min") sheet = false; syncPanel(); };
q("#hb-set").addEventListener("click", () => setPanel(panel === "min" ? "open" : "min"));
ui.hudH = () => setPanel(panel === "min" ? "open" : "min");
ui.hudEsc = () => { if (sheet) { sheet = false; syncPanel(); return true; } return false; };
const act = (el, fn) => { el.addEventListener("click", fn); el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { fn(); e.preventDefault(); e.stopPropagation(); } }); };
act(q("#hr-layers"), () => { sheet = true; syncPanel(); });
act(q("#hs-back"), (e) => { sheet = false; syncPanel(); });
q("#hs-hide").addEventListener("click", (e) => { e.stopPropagation(); ui.setClean(!ui.clean); });
const flip = (inp) => { inp.checked = !inp.checked; inp.dispatchEvent(new Event("change", { bubbles: true })); syncHud(); };
act(q("#hr-boat"), () => flip(ui.inputs.boat)); act(q("#hr-flags"), () => flip(ui.inputs.flags));
act(q("#hr-clean"), () => ui.setClean(!ui.clean));
act(q("#hr-stats"), () => { window.__ui && window.__ui.setStripHidden(!document.body.classList.contains("ui-hidden-strip")); syncHud(); });
const chopNote = q("#chop-note");
let chopNotePinned = false;
function chopCardInfo() { return document.querySelector("#chop-card-info"); }
function placeChopNote(anchor) {
  const b = (anchor || chopCardInfo()).getBoundingClientRect();
  const w = chopNote.offsetWidth || 280;
  const h = chopNote.offsetHeight || 0;
  const left = Math.min(window.innerWidth - w - 12, Math.max(12, b.left - w + b.width));
  let top = b.bottom + 8;
  if (top + h > window.innerHeight - 12) top = Math.max(12, window.innerHeight - 12 - h);
  chopNote.style.left = `${Math.round(left)}px`;
  chopNote.style.top = `${Math.round(top)}px`;
}
function setChopNote(open, anchor) {
  chopNote.hidden = !open;
  const cardInfo = anchor || chopCardInfo();
  if (cardInfo) {
    cardInfo.classList.toggle("on", open);
    cardInfo.setAttribute("aria-expanded", String(open));
  }
  if (open && cardInfo) placeChopNote(cardInfo);
}
ui.openChopNote = (anchor) => {
  chopNotePinned = true;
  setChopNote(true, anchor || chopCardInfo());
};
document.addEventListener("pointerdown", (e) => {
  if (!chopNotePinned) return;
  if (e.target.id === "chop-card-info" || chopNote.contains(e.target)) return;
  chopNotePinned = false;
  setChopNote(false);
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !chopNote.hidden) { chopNotePinned = false; setChopNote(false); }
});
window.addEventListener("resize", () => { if (!chopNote.hidden) placeChopNote(chopCardInfo()); });
act(q("#hr-share"), async () => {
  const url = shareUrl(shareSettingsFromPage(), location.href);
  try {
    await navigator.clipboard.writeText(url);
    ui.toast("Link copied", true);
  } catch (err) {
    console.error(err);
    ui.toast("Copy failed", false);
  }
});
act(q("#hr-island"), () => {
  const u = new URL(location.href);
  if (u.searchParams.get("island") === "1") u.searchParams.delete("island");
  else u.searchParams.set("island", "1");
  location.assign(u.toString());
});
// Reef / Beach. The profile is baked at load (shaders, heightmap, swash), so this
// reloads like the Island row. Reef is the default and leaves the query clean.
const islandTypeNow = () => (new URLSearchParams(location.search).get("islandtype") === "beach" ? "beach" : "reef");
for (const el of hud.querySelectorAll("#hr-itype .ity")) {
  const pick = () => {
    const t = el.dataset.t === "beach" ? "beach" : "reef";
    if (t === islandTypeNow()) return;
    const u = new URL(location.href);
    if (t === "beach") u.searchParams.set("islandtype", "beach");
    else u.searchParams.delete("islandtype");
    location.assign(u.toString());
  };
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
// ---------- swell rows: the hidden #swell, #swelldir, #swellT, #swellH inputs are the truth (main.js reads them) ----------
const swIn = { on: $("#swell"), dir: $("#swelldir"), period: $("#swellT"), height: $("#swellH") };
function syncSwell() {
  if (!SHORE_ON || !q("#hr-swell") || !swIn.on) return;
  const on = swIn.on.checked;
  setOn(q("#hr-swell"), on);
  const put = (id, text, now, lo, hi) => { const el = q(id); el.classList.toggle("off", !on); el.setAttribute("aria-valuemin", String(lo)); el.setAttribute("aria-valuemax", String(hi)); el.setAttribute("aria-valuenow", String(now)); el.setAttribute("aria-valuetext", text); const v = q(id + "-v"); if (v.textContent !== text) v.textContent = text; };
  const h = Number(swIn.height.value), t = Number(swIn.period.value), d = Number(swIn.dir.value);
  put("#hr-swh", `${h.toFixed(1)} m`, h, SWELL_LIMITS.height[0], SWELL_LIMITS.height[1]);
  put("#hr-swt", `${t.toFixed(1)} s`, t, SWELL_LIMITS.period[0], SWELL_LIMITS.period[1]);
  put("#hr-swd", `${String(Math.round(d)).padStart(3, "0")}°`, d, 0, 359);
}
// The page's address carries the swell, so Copy link and a reload keep it.
function swellToUrl() {
  const u = new URL(location.href), p = u.searchParams;
  if (swIn.on.checked) { p.set("swell", "1"); p.set("swelldir", String(Math.round(Number(swIn.dir.value)))); p.set("swellT", String(Number(swIn.period.value))); p.set("swellH", String(Number(swIn.height.value))); }
  else for (const k of ["swell", "swelldir", "swellT", "swellH"]) p.delete(k);
  try { history.replaceState(history.state, "", u.toString()); } catch { /* a file: page */ }
}
function setSwell(input, v) {
  if (input === swIn.on) input.checked = !!v; else input.value = String(v);
  input.dispatchEvent(new Event("input", { bubbles: true })); input.dispatchEvent(new Event("change", { bubbles: true }));
  swellToUrl(); syncSwell();
}
function slideRow(id, input, { step, big, px, lo, hi, wrap = 0 }) {
  const el = q(id); let drag = null;
  const fit = (v) => { v = Math.round(v / step) * step; if (wrap) return ((v % wrap) + wrap) % wrap; return Math.min(hi, Math.max(lo, v)); };
  const put = (v) => { const n = Number(fit(v).toFixed(3)); if (n !== Number(input.value)) setSwell(input, n); };
  el.addEventListener("pointerdown", (e) => { e.stopPropagation(); e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId); drag = { x: e.clientX, v: Number(input.value) }; });
  el.addEventListener("pointermove", (e) => { if (!drag) return; e.stopPropagation(); put(drag.v + Math.round((e.clientX - drag.x) / px) * step); });
  const up = (e) => { drag = null; if (e) e.stopPropagation(); };
  el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up); el.addEventListener("lostpointercapture", up);
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!d) return;
    put(Number(input.value) + d * (e.shiftKey ? big : step)); e.preventDefault(); e.stopPropagation();
  });
}
if (SHORE_ON && q("#hr-swell") && swIn.on) {
  act(q("#hr-swell"), () => setSwell(swIn.on, !swIn.on.checked));
  slideRow("#hr-swh", swIn.height, { step: 0.1, big: 0.5, px: 12, lo: SWELL_LIMITS.height[0], hi: SWELL_LIMITS.height[1] });
  slideRow("#hr-swt", swIn.period, { step: 0.5, big: 2, px: 12, lo: SWELL_LIMITS.period[0], hi: SWELL_LIMITS.period[1] });
  slideRow("#hr-swd", swIn.dir, { step: 5, big: 45, px: 6, lo: 0, hi: 359, wrap: 360 });
}
act(q("#hr-fit"), () => { const cmd = globalThis.__oceanViewCmd; if (cmd) cmd.fit(); });
act(q("#hr-reset"), () => { const cmd = globalThis.__oceanViewCmd; if (cmd) cmd.reset(); });
for (const [k] of LAYERS) act(q("#hl-" + k), () => ui.setLayer(k, !ui.layers[k]));
q("#hb-pause").addEventListener("click", () => ui.togglePause());
// ---------- sync ----------
const setOn = (el, on) => { el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on)); };
function syncHud() {
  setOn(q("#hr-boat"), ui.inputs.boat.checked); setOn(q("#hr-flags"), ui.inputs.flags.checked); setOn(q("#hr-clean"), ui.clean);
  setOn(q("#hr-island"), new URLSearchParams(location.search).get("island") === "1");
  { const t = islandTypeNow(); for (const el of hud.querySelectorAll("#hr-itype .ity")) { const on = el.dataset.t === t; el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on)); } }
  const statsOn = !document.body.classList.contains("ui-hidden-strip"); setOn(q("#hr-stats"), statsOn); hud.classList.toggle("nostats", !statsOn);
  const n = LAYERS.filter(([k]) => ui.layers[k]).length, cnt = q("#hr-cnt"); cnt.textContent = ui.clean ? "CLEAN" : `${n}/${LAYERS.length}`; // the count is always --hud-text (§9.3; accent "CLEAN" measured 4.09:1 at dusk)
  for (const [k] of LAYERS) setOn(q("#hl-" + k), ui.layers[k]);
  syncSwell();
  const p = ui.inputs.pause.checked; hud.classList.toggle("paused", p); const pb = q("#hb-pause"); pb.setAttribute("aria-pressed", String(p)); pb.setAttribute("aria-label", p ? "Resume simulation" : "Pause simulation");
  q("#hud-pause-l").textContent = p ? "Paused" : "Pause";
}
ui.syncHud = syncHud; ui.inputs.pause.addEventListener("change", syncHud);
new MutationObserver(syncHud).observe(document.body, { attributes: true, attributeFilter: ["class"] });
// ---------- toast (§6.5) ----------
let tt = 0;
ui.toast = (name, on) => {
  q("#ht-n").textContent = name; const s = q("#ht-s"); s.textContent = on ? "ON" : "OFF"; s.style.color = "var(--hud-text)"; // §9.2/9.3: accent / muted words measured < 4.5:1 at dusk; the accent tick under the toast carries the accent
  const t = q("#hud-toast"); t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 1200);
};
// ---------- stats (2 Hz) from the hidden strip's values ----------
const txt = (id) => { const e = document.getElementById(id); return e ? e.textContent : "--"; };
setInterval(() => {
  const put = (id, v) => { const e = q(id); if (e && e.textContent !== v) e.textContent = v; };
  if (!hud.classList.contains("nostats")) {
    put("#hs-fps", txt("st-fps")); const f = txt("st-foam"); put("#hs-foam", f === "--" ? "--" : `${f}%`); put("#hs-f", txt("st-sea"));
  }
}, 500);
syncPanel(); syncHud();
if (new URLSearchParams(location.search).get("notext") === "1") document.documentElement.classList.add("notext");
