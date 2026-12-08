// v30.23 HUD, the Hairline layer (modern-ui-spec §6): settings column (Open / Minimised / Layers sheet; H, Esc),
// pause button (Space), stats line (S, 2 Hz), version, toast. DOM only; the look is v23.css. The old glass panel
// and strip stay hidden in the DOM because their inputs (#boat, #flags, #pause) and stat ids stay the source of truth.
import { ui, LAYERS, MENU_OLD, store, $ } from "./core.js";
import { shareSettingsFromPage, shareUrl, reshare } from "./share.js";
const hud = document.createElement("div"); hud.id = "v23-hud"; document.body.appendChild(hud);
const vg = document.createElement("div"); vg.id = "v23-vignette"; document.body.appendChild(vg);
const SVG_SET = `<svg width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true"><path class="ic" d="M-7 -4H7M-7 0H7M-7 4H7"/><circle class="dot" cx="-3" cy="-4" r="1.35"/><circle class="dot" cx="3" cy="0" r="1.35"/><circle class="dot" cx="-1" cy="4" r="1.35"/></svg>`;
const SVG_PAUSE = `<svg width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true"><path class="bars" d="M-3.2 -5.2V5.2M3.2 -5.2V5.2"/><path class="play" d="M-3.6 -5.4L6 0L-3.6 5.4Z"/></svg>`;
const CHEV = `<svg class="chev" viewBox="0 0 8 10" aria-hidden="true"><path d="M2 1.5L6 5L2 8.5"/></svg>`;
const BACK = `<svg class="chev" viewBox="0 0 8 10" aria-hidden="true" style="margin:0 6px 0 0"><path d="M6 1.5L2 5L6 8.5"/></svg>`;
// #21 (b) the camera dock: Fit is an action (it frames the slice, then the camera is the orbit again)
const CAMS = [["orbit", "Orbit"], ["fit", "Fit"], ["deck", "Boat deck"], ["chase", "Boat chase"], ["beach", "Shore"]];
// #91 the Camera radio row holds only the cameras that stay; Fit is the Fit ocean row (and the dock, and key 2)
const RADIO_CAMS = CAMS.filter(([m]) => m !== "fit");
// #51 the camera dock's glyphs, in the #hb-set / #hb-pause family (viewBox -10 -10 20 20, round strokes)
const svgCam = (d) => `<svg width="20" height="20" viewBox="-10 -10 20 20" aria-hidden="true"><path class="ic" d="${d}"/></svg>`;
const CAM_SVG = {
  orbit: svgCam("M-7.5 0a7.5 3.2 0 1 0 15 0a7.5 3.2 0 1 0 -15 0M-2 0a2 2 0 1 0 4 0a2 2 0 1 0 -4 0M5.2 -2.3V-2.3"),
  fit: svgCam("M-7 -3V-7H-3M3 -7H7V-3M7 3V7H3M-3 7H-7V3M-2.5 0H2.5M0 -2.5V2.5"),
  deck: svgCam("M-8 -3H8M-6.5 7L-1.4 -0.6H1.4L6.5 7M0 2.2V7"),
  chase: svgCam("M-7 2H7L4.6 5.6H-4.6ZM0 2V-7.2M0 -6.2L4.6 -0.4H0"),
  beach: svgCam("M-4 -1.5a4 4 0 0 1 8 0M-8 -1.5H8M-8 3.2c1.6 -1.3 2.4 -1.3 4 0s2.4 1.3 4 0s2.4 -1.3 4 0s2.4 1.3 4 0"),
};
const CAM_KEY = { orbit: "1", fit: "2", deck: "3", chase: "4", beach: "5" };
// #33: the global keys, read from the live handlers (core.js, ui.js, solar.js), and the arrows a focused
// instrument takes (solar.js, meters.js). onsea.js is not loaded, so none of its keys are here.
const KEYS = [
  ["Anywhere", [
    [["Space"], "Pause or resume the sea"],
    [["Shift", "1"], "Wind layer on / off"],
    [["Shift", "2"], "Buoy layer on / off"],
    [["Shift", "3"], "Cross-section layer on / off"],
    [["Shift", "4"], "Ripple touch layer on / off"],
    [["Shift", "5"], "Sky & time layer on / off"],
    [["Shift", "6"], "Block handles layer on / off"],
    ...(MENU_OLD ? [] : [[["Shift", "7"], "Presets card on / off"], [["Shift", "8"], "Sea state card on / off"], [["Shift", "9"], "Water card on / off"], [["Shift", "0"], "Weather card on / off"]]),
    [["U"], "Clean view on / off"],
    [["H"], "Open or minimise settings"],
    [["S"], "Show or hide the stats line (not while the free camera flies)"],
    [["9"], "Sky & time back 30 min"],
    [["0"], "Sky & time forward 30 min (with View, Automatic on, the orbit view follows the sun)"],
    [["Esc"], "Leave photo mode, close this list, then the layers sheet, then a settings group"],
  ], "A layer key in clean view leaves clean view first. Space is left to a focused button or switch."],
  ["Camera", [
    [["1"], "Orbit"],
    [["2"], "Fit ocean: frame it, then orbit"],
    [["3"], "Boat deck"],
    [["4"], "Boat chase"],
    [["5"], "Shore: stand on the sand (island on)"],
    [["C"], "Next view: Orbit, Boat deck, Boat chase, Shore"],
    [["W", "A", "S", "D"], "Shore: walk (also the arrows), Shift runs"],
    [["Esc"], "Boat deck, Boat chase, Shore: back to the orbit view"],
  ], "Drag to look round. The wheel sets the chase distance. A two-finger trackpad scroll pans the orbit view."],
  // #75 photo mode's free camera (view.js FLY): while it flies these keys are the camera's
  ["Photo mode: free camera", [
    [["W", "S"], "Fly forward / back along the view (also ↑ ↓)"],
    [["A", "D"], "Fly left / right (also ← →)"],
    [["Q", "E"], "Straight down / up"],
    [["Shift"], "Hold for slow, precise moves"],
    [["R"], "Field of view back to 45°"],
    [["Esc"], "Leave photo mode and the free camera"],
  ], "Turn it on with Free camera in the photo bar. Drag to aim, straight up and down too. The wheel sets the field of view (20–90°). It can go under the sea; 1–5 and C pick another camera."],
  ["When a control is focused", [
    [["←", "→"], "Sky & time dial: 10 min, Shift 60"],
    [["↑", "↓"], "Sea state, wind speed drum: 0.5 m/s, Shift 5"],
    [["←", "→"], "Sea state, wind from: 1°, Shift 15°"],
    [["←", "→"], "Sea state, sea age: younger / older, Shift ×5"],
    [["←", "→"], "Sea state, chop: your own value, Shift 0.5; Delete back to auto"],
    [["↑", "↓"], "Sea state, swell height: 0.1 m, Shift 0.5"],
    [["↑", "↓"], "Sea state, swell period: 0.5 s, Shift 2"],
    [["←", "→"], "Sea state, swell from: 1°, Shift 15° (also the swell arrow)"],
    [["←", "→"], "Sea state, swell spread: clean / mixed"],
    [["←", "→"], "Water, tide: 0.1 m, Shift 0.4"],
    [["↑", "↓"], "Water, clarity: 1 m, Shift 5 m"],
    [["←", "→"], "Water, current: 0.1 m/s, Shift 0.5"],
    [["←", "→"], "Detail distance: 0.1×, Shift 0.5"],
  ]],
];
const KEYS_HTML = `<div class="hk-head"><span class="l1 plate">Keyboard controls</span><span class="n4 plate hk-esc">Esc</span></div>` +
  KEYS.map(([title, rows, note]) => `<div class="hk-sec"><div class="l2 plate hk-t">${title}</div>` +
    rows.map(([ks, d]) => `<div class="hk-row"><span class="hk-k">${ks.map((k) => `<kbd class="n4">${k}</kbd>`).join("")}</span><span class="l1 hk-d">${d}</span></div>`).join("") +
    (note ? `<p class="hk-note">${note}</p>` : "") + `</div>`).join("");
// Swell-row slider shape (a16ee5e): a value at the right of the row, dragged left and right (v23.css .hrow.hsl)
const slideRowHtml = (id, name, label) => `<div class="hrow hsl" id="${id}" role="slider" tabindex="0" aria-label="${label}"><span class="nm l1"><span class="plate">${name}</span></span><span class="n4 plate val" id="${id}-v"></span></div>`;
// #52 the settings groups: the top level is these rows; each opens its own panel over the whole column
// #158 (temporary) ?flip=1 with ?fliptest=1 or any FLIP debug flag (flipanywhere, flipshowbox, flipshowpart, fliptime) adds a
// "FLIP test" group after Boat; without it GROUPS and the HUD's DOM are as before (the flags still work from the URL)
const FLIP_HUD = (() => {
  const p = new URLSearchParams(location.search);
  return p.get("flip") === "1" && (p.get("fliptest") === "1" || ["flipanywhere", "flipshowbox", "flipshowpart", "fliptime"].some((k) => p.has(k)));
})();
const GROUPS = [["view", "View"], ["island", "Island"], ["ocean", "Ocean"], ["boat", "Boat"], ...(FLIP_HUD ? [["flip", "FLIP test"]] : []), ["info", "Info"]];
const backRow = (g, name) => `<div class="hrow hg-back" id="hg-${g}-back" role="button" tabindex="0" aria-label="Back to settings"><span class="nm l1"><span class="plate">${BACK}${name}</span></span></div>`;
// #109 (0.11.1) the tidier menu: Layers is a top-level row (it opens the sheet; the Ocean group held nothing else), the
// View group in three short sections, and the Layers sheet in two: what is drawn on the water, and the cards. No Solo.
const sub = (t) => MENU_OLD ? "" : `<div class="hsub l2 plate" aria-hidden="true">${t}</div>`;
const HAS_WX = new URLSearchParams(location.search).get("weather011") !== "old";
const layerRow = ([k, n, , d]) => `<div class="hrow" id="hl-${k}" role="switch" tabindex="0"${k === "weather" && !HAS_WX ? " hidden" : ""}><span class="dg n4 tx plate">${d === null ? "S" : d}</span><span class="nm l1"><span class="plate">${n}</span></span>${MENU_OLD ? `<span class="solo n4 plate" role="button" tabindex="0" data-k="${k}" aria-pressed="false" title="Show only ${n}">Solo</span>` : ""}<span class="tg"></span></div>`;
const row = (id, name, right, extra = "") => `<div class="hrow" id="${id}" role="switch" tabindex="0" ${extra}><span class="nm l1"><span class="plate">${name}</span></span>${right}</div>`;
hud.innerHTML = `
  <button class="hb" id="hb-set" type="button" aria-label="Settings" title="Settings" aria-expanded="true">${SVG_SET}</button>
  <div id="hud-head"><div id="hud-title">Ocean Simulator</div><div id="hud-ver">v0.14.0 alpha</div></div>
  <div id="hud-rows">
    <div id="hg-top">
      ${GROUPS.map(([g, n]) => `<div class="hrow hgrp" id="hg-${g}-row" data-g="${g}" role="button" tabindex="0" aria-haspopup="true" aria-controls="hg-${g}"${g === "ocean" && !MENU_OLD ? " hidden" : ""}><span class="nm l1"><span class="plate">${n}</span></span><span class="sum n4 plate" id="hg-${g}-sum"></span>${CHEV}</div>` + (g === "view" && !MENU_OLD ? `<div class="hrow hgrp" id="hg-layers-row" role="button" tabindex="0" aria-haspopup="true" aria-controls="hud-sheet"><span class="nm l1"><span class="plate">Layers</span></span><span class="sum n4 plate" id="hg-layers-sum"></span>${CHEV}</div>` : "")).join("")}
    </div>
    <div class="hgrp-panel" id="hg-view" hidden>
      ${backRow("view", "View")}
      ${sub("Camera &amp; view")}
      <div class="hrow hcam" id="hr-cam" role="radiogroup" aria-label="Camera"><span class="nm l1"><span class="plate">Camera</span></span><span class="cms">${RADIO_CAMS.map(([m, n]) => `<span class="ity n4 plate" role="radio" tabindex="0" data-cam="${m}">${n}</span>`).join("")}</span></div>
      <div class="hrow" id="hr-invert" role="radiogroup" aria-label="Invert drag" title="Inverted: the camera turns with the pointer. Normal: the scene follows the pointer. The boat deck and chase cameras drag the other way"><span class="nm l1"><span class="plate">Invert drag</span></span><span class="ity n4 plate" role="radio" tabindex="0" data-v="1">Inverted</span><span class="ity n4 plate" role="radio" tabindex="0" data-v="0">Normal</span></div>
      <div class="hrow" id="hr-skyauto" role="radiogroup" aria-label="Automatic sun follow" title="On: while the time of day is scrubbed, the orbit view turns to follow the sun (its glitter when it is high). Off: the view stays put"><span class="nm l1"><span class="plate">Automatic</span></span><span class="ity n4 plate" role="radio" tabindex="0" data-v="0">Off</span><span class="ity n4 plate" role="radio" tabindex="0" data-v="1">On</span></div>
      <div class="hrow" id="hr-fit" role="button" tabindex="0"><span class="nm l1">Fit ocean</span></div>
      <div class="hrow" id="hr-reset" role="button" tabindex="0"><span class="nm l1">Reset view</span></div>
      ${MENU_OLD ? row("hr-clean", "Clean view", '<span class="tg"></span>') : ""}
      ${sub("Detail")}
      ${slideRowHtml("hr-lod", "Detail distance", "Detail distance: how far out full quality stays, 0.5 to 6 times")}
      ${row("hr-lod-auto", "Auto detail", '<span class="tg"></span>', 'title="Move Detail distance to keep the frame rate at about 50 or above" aria-label="Auto detail distance"')}
      ${sub("Screen")}
      ${MENU_OLD ? "" : row("hr-clean", "Clean view", '<span class="tg"></span>')}
      <div class="hrow" id="hr-photo" role="button" tabindex="0" aria-label="Photo mode: hide all the controls"><span class="nm l1"><span class="plate">Photo mode</span></span>${CHEV}</div>
    </div>
    <div class="hgrp-panel" id="hg-island" hidden>
      ${backRow("island", "Island")}
      ${row("hr-island", "Island", '<span class="tg"></span>')}
      <div class="hrow" id="hr-itype" ${new URLSearchParams(location.search).get("island") === "1" ? "" : "hidden "}role="radiogroup" aria-label="Island type"><span class="nm l1"><span class="plate">Island type</span></span><span class="ity n4 plate" role="radio" tabindex="0" data-t="reef">Reef</span><span class="ity n4 plate" role="radio" tabindex="0" data-t="beach">Beach</span><span class="ity n4 plate" role="radio" tabindex="0" data-t="rocky">Rocky</span></div>
    </div>
    <div class="hgrp-panel" id="hg-ocean" hidden>
      ${backRow("ocean", "Ocean")}
      <div class="hrow" id="hr-waves" hidden role="radiogroup" aria-label="Waves"><span class="nm l1">Waves</span><span class="n4" id="waves-read">Spectral</span></div>
      <div class="hrow waves-soon" id="hr-waves-hybrid" hidden aria-disabled="true" title="Hybrid breakers are coming soon"><span class="nm l1">Hybrid</span><span class="n4">coming soon</span></div>
      <div class="hrow" id="hr-layers" role="button" tabindex="0" aria-label="Layers"><span class="nm l1"><span class="plate">Layers</span></span><span class="cnt n4 tx plate" id="hr-cnt">4/7</span>${CHEV}</div>
      ${row("hr-flags", "Break flags", '<span class="tg"></span>', "hidden")}
    </div>
    <div class="hgrp-panel" id="hg-boat" hidden>
      ${backRow("boat", "Boat")}
      ${row("hr-boat", "Boat", '<span class="tg"></span>')}
      <div class="hrow" id="hr-btype" role="radiogroup" aria-label="Boat type"><span class="nm l1"><span class="plate">Type</span></span><span class="ity n4 plate" role="radio" tabindex="0" data-t="ship">Pirate ship</span><span class="ity n4 plate" role="radio" tabindex="0" data-t="sloop">Sloop</span></div>
    </div>${FLIP_HUD ? `
    <div class="hgrp-panel" id="hg-flip" hidden>
      ${backRow("flip", "FLIP test")}
      ${row("hr-flipbox", "Show FLIP box", '<span class="tg"></span>', 'aria-label="Show the FLIP box outline"')}
      ${row("hr-flippart", "Show FLIP particles", '<span class="tg"></span>', 'aria-label="Show the FLIP particles"')}
      ${row("hr-flipany", "FLIP anywhere (test)", '<span class="tg"></span>', 'aria-label="FLIP anywhere: a box on any breaking curl, not only one near and in view" title="A box on any breaking curl, not only one near the camera and in view (from the next curl)"')}
      ${slideRowHtml("hr-fliptime", "Slow-mo (test)", "Slow motion, temporary test: the simulation at 0.1 to 1 times real time")}
      <div class="hrow" id="hr-flipjump" role="button" tabindex="0" title="Put the free camera in front of the FLIP box's barrel"><span class="nm l1"><span class="plate">Jump to FLIP</span></span></div>
      <div class="hrow" id="hr-flipwhere" role="status" aria-live="polite"><span class="nm l1"><span class="plate" id="hr-flipwhere-t">FLIP starting</span></span></div>
    </div>` : ""}
    <div class="hgrp-panel" id="hg-info" hidden>
      ${backRow("info", "Info")}
      ${row("hr-stats", "Stats", '<span class="tg"></span>')}
      <div class="hrow" id="hr-share" role="button" tabindex="0" title="Share the current view, unsaved"><span class="nm l1"><span class="plate">Share current view</span></span></div>
      <div class="hrow" id="hr-scene" role="button" tabindex="0" aria-expanded="false" aria-controls="hr-scene-new"><span class="nm l1"><span class="plate">Save scene</span></span><span class="n4 plate" id="hr-scene-n"></span></div>
      <div class="hrow hsc-new" id="hr-scene-new" hidden><input id="hsc-name" type="text" maxlength="40" placeholder="Scene name" aria-label="Scene name" autocomplete="off" spellcheck="false"><span class="n4 plate hsc-ok" id="hsc-ok" role="button" tabindex="0">Save</span></div>
      <div id="hsc-list" role="list" aria-label="Saved scenes"></div>
      <div class="hrow" id="hr-keys" role="button" tabindex="0" aria-haspopup="dialog" aria-controls="hud-keys" aria-expanded="false"><span class="nm l1"><span class="plate">Keyboard controls</span></span>${CHEV}</div>
    </div>
    <div class="hrows-end"></div>
  </div>
  <div id="hud-sheet" class="sheet-off">
    <div class="hrow" id="hs-back" role="button" tabindex="0" aria-label="Back"><span class="nm l1"><span class="plate">${BACK}Layers</span></span><span class="l2 plate" id="hs-hide">Hide all <span class="n4">U</span></span></div>
${MENU_OLD ? `    <div class="hrow" id="hs-all" role="button" tabindex="0" hidden title="Leave solo: the layers as they were"><span class="nm l1"><span class="plate">Show all</span></span><span class="n4 plate" id="hs-solo-n"></span></div>
    ${LAYERS.map(layerRow).join("")}` : `    ${sub("On the water")}
    ${LAYERS.filter((l) => l[4] === "water").map(layerRow).join("")}
    ${sub("Cards")}
    ${LAYERS.filter((l) => l[4] === "card").map(layerRow).join("")}`}
    <div class="hrows-end"></div>
  </div>
  <button class="hb" id="hb-pause" type="button">${SVG_PAUSE}</button>
  <div id="hud-stats" class="plate"><span class="l1 mu">FPS</span> <span class="n3" id="hs-fps">--</span><span class="sep">·</span><span class="l1 mu">Foam</span> <span class="n3" id="hs-foam">--</span><span class="sep">·</span><span class="n3 ac" id="hs-f">F-</span><span id="hs-dcap" hidden><span class="sep">·</span><span class="l1 mu">Depth</span> <span class="n3" id="hs-dcap-v">--</span> <span class="l1 mu">max · limited by ocean size</span></span></div>
  <div id="hud-cam" role="toolbar" aria-label="Camera">${CAMS.map(([m, n]) => `<button class="hc" type="button" data-cam="${m}" aria-label="${n}" title="${n}" aria-keyshortcuts="${CAM_KEY[m]}" aria-pressed="false" tabindex="-1">${CAM_SVG[m]}</button>`).join("")}</div>
  <div id="photo-chrome" hidden role="toolbar" aria-label="Photo mode">
    <div class="hrow" id="pc-exit" role="button" tabindex="0" title="Leave photo mode (Esc)"><span class="nm l1"><span class="plate">${BACK}Exit</span></span><span class="n4 plate">Esc</span></div>
    <div class="hrow" id="pc-save" role="button" tabindex="0" title="Save the sea as a PNG at the drawing size"><span class="nm l1"><span class="plate">Save image</span></span></div>
    <div class="hrow" id="pc-orbit" role="switch" tabindex="0" aria-checked="false"><span class="nm l1"><span class="plate">Slow orbit</span></span><span class="tg"></span></div>
    <div class="hrow" id="pc-free" role="switch" tabindex="0" aria-checked="false" title="Free camera: W A S D fly, Q / E down / up, drag to aim, the wheel zooms, Shift slow"><span class="nm l1"><span class="plate">Free camera</span></span><span class="tg"></span></div>
    <div class="hrow" id="pc-fov" role="button" tabindex="0" hidden title="Field of view: the wheel changes it; click (or R) for 45°"><span class="nm l1"><span class="plate">FOV</span></span><span class="n4 plate" id="pc-fov-v">45°</span></div>
  </div>
  <div id="hud-scene-banner" role="region" aria-label="Shared scene" hidden><span class="nm" id="hsb-n"></span><button type="button" id="hsb-save">Save to my scenes</button><button type="button" class="x" id="hsb-x" aria-label="Dismiss">×</button></div>
  <div id="hud-toast" class="plate" role="status" aria-live="polite"><span class="l1 tx" id="ht-n"></span><span class="st" id="ht-s"></span></div>
  <div id="hud-keys" hidden role="dialog" aria-label="Keyboard controls" tabindex="-1">${KEYS_HTML}</div>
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
let panel = store.get("ocean.ui.panel", matchMedia("(max-width: 899px), (pointer: coarse)").matches ? "min" : "open") === "min" ? "min" : "open", sheet = false, group = null;
function syncPanel() {
  if (group !== (MENU_OLD ? "ocean" : null)) sheet = false; // the Layers sheet only ever opens from the Ocean group (#109: the top level)
  if (!sheet && ui.soloLayer && ui.solo) ui.soloLayer(null); // #55 leaving the Layers sheet puts the layer set back
  q("#hg-top").hidden = !!group;
  for (const [g] of GROUPS) q("#hg-" + g).hidden = group !== g;
  q("#hud-rows").classList.toggle("hidden-col", panel === "min"); q("#hud-rows").classList.toggle("rows-left", panel !== "min" && sheet);
  q("#hud-sheet").classList.toggle("sheet-off", panel === "min" || !sheet); q("#hb-set").setAttribute("aria-expanded", String(panel !== "min"));
}
const setPanel = (p) => { panel = p; store.set("ocean.ui.panel", p); if (p === "min") { sheet = false; group = null; setKeys(false); } syncPanel(); };
// #52 open a group (null: back to the group list). Focus follows, so the keyboard never lands on a hidden row.
function setGroup(g) {
  const was = group; group = g; syncPanel(); syncHud();
  const f = g ? q(`#hg-${g}-back`) : was && q(`#hg-${was}-row`);
  if (f && panel !== "min") f.focus({ preventScroll: true });
}
ui.hudGroup = setGroup;
q("#hb-set").addEventListener("click", () => setPanel(panel === "min" ? "open" : "min"));
ui.hudH = () => setPanel(panel === "min" ? "open" : "min");
ui.hudEsc = () => {
  if (ui.photo) { setPhoto(false); return true; }
  if (keysOpen) { setKeys(false); return true; }
  if (sheet) { sheet = false; syncPanel(); layersRow().focus({ preventScroll: true }); return true; }
  if (group && panel !== "min") { setGroup(null); return true; }
  // the group's row now has the focus, which view.js leaves alone: the next Esc still takes a low camera home
  if (/^(deck|chase|beach)$/.test(globalThis.__oceanCamMode || "") && hud.contains(document.activeElement)) { camPick("orbit"); return true; }
  return false;
};
// view.js asks this before Esc takes a first-person camera back to the orbit, so the HUD closes first
globalThis.__oceanHudBusy = () => !!(ui.photo || keysOpen || (panel !== "min" && (sheet || group)));
const act = (el, fn) => { el.addEventListener("click", fn); el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { fn(e); e.preventDefault(); e.stopPropagation(); } }); };
const layersRow = () => q(MENU_OLD ? "#hr-layers" : "#hg-layers-row");
act(q("#hr-layers"), () => { sheet = true; syncPanel(); });
if (!MENU_OLD) act(q("#hg-layers-row"), () => { group = null; sheet = true; syncPanel(); const b = q("#hs-back"); if (b) b.focus({ preventScroll: true }); });
for (const [g] of GROUPS) { act(q(`#hg-${g}-row`), () => setGroup(g)); act(q(`#hg-${g}-back`), () => setGroup(null)); }
// ---------- keyboard controls list (#33): opens beside the settings column; Esc or a press outside closes it ----------
let keysOpen = false;
function setKeys(open) {
  const box = q("#hud-keys"), btn = q("#hr-keys");
  if (!box || keysOpen === open) return;
  keysOpen = open; box.hidden = !open; btn.setAttribute("aria-expanded", String(open)); btn.classList.toggle("on", open);
  if (open) box.focus({ preventScroll: true });
  else if (box.contains(document.activeElement)) btn.focus({ preventScroll: true });
}
act(q("#hr-keys"), () => setKeys(!keysOpen));
// Capture, so a drag that starts on the sea (core.js stops it there) still closes the list. The row itself
// is left to its own click toggle, so a press on it never closes and reopens.
document.addEventListener("pointerdown", (e) => {
  if (!keysOpen) return;
  if (q("#hud-keys").contains(e.target) || q("#hr-keys").contains(e.target)) return;
  setKeys(false);
}, true);
act(q("#hs-back"), (e) => { sheet = false; syncPanel(); layersRow().focus({ preventScroll: true }); });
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
// #62 sharing: the system share sheet where there is one, else the clipboard and a toast. A saved scene's link
// carries &scene=<name>, which opens a banner offering to save it into the reader's own scenes.
async function shareLink(url, title) {
  if (typeof navigator.share === "function") {
    try { await navigator.share({ title, url }); return; } catch (err) { if (err && err.name === "AbortError") return; console.warn(err); }
  }
  try { await navigator.clipboard.writeText(url); ui.toast("Link copied", true); } catch (err) { console.error(err); ui.toast("Copy failed", false); }
}
const viewUrl = () => { const u = new URL(shareUrl(shareSettingsFromPage(), location.href)); u.searchParams.delete("scene"); return u.href; };
act(q("#hr-share"), () => shareLink(viewUrl(), "Ocean Simulator"));
// ---------- #54 saved scenes: the share URL (#62: without scene=), a name, a time and a small JPEG, kept in localStorage ----------
// Loading one goes to its address the way a pasted Copy link would (island and type reload anyway).
const SCENES_KEY = "ocean.ui.scenes", SCENES_MAX = 20;
const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
function scenesGet() { try { const j = JSON.parse(localStorage.getItem(SCENES_KEY) || "[]"); return Array.isArray(j) ? j.filter((x) => x && typeof x.url === "string") : []; } catch { return []; } }
function scenesPut(list) { try { localStorage.setItem(SCENES_KEY, JSON.stringify(list)); return true; } catch (err) { console.warn(err); return false; } }
let delArm = null, delTimer = 0;
function syncScenes() {
  const list = scenesGet(), box = q("#hsc-list"), n = list.length;
  q("#hr-scene-n").textContent = n ? `${n}/${SCENES_MAX}` : "";
  const sum = q("#hg-info-sum"); if (sum) sum.textContent = n ? `${n} saved` : "";
  box.innerHTML = list.map((x, i) => `<div class="hrow hsc" role="listitem" data-i="${i}"><img class="hsc-th" alt="" src="${esc(x.thumb || "")}"><span class="nm l1 hsc-nm" role="button" tabindex="0" title="Load ${esc(x.name)} (${esc((x.at || "").slice(0, 16).replace("T", " "))})"><span class="plate">${esc(x.name)}</span></span><span class="n4 plate hsc-sh" role="button" tabindex="0" aria-label="Share ${esc(x.name)}" title="Share ${esc(x.name)}">Share</span><span class="n4 plate hsc-del${delArm === x.at ? " arm" : ""}" role="button" tabindex="0" aria-label="Delete ${esc(x.name)}">${delArm === x.at ? "Delete?" : "×"}</span></div>`).join("");
}
function sceneLoad(x) {
  const src = new URL(x.url, location.href), u = new URL(location.href);
  u.search = src.search; u.hash = src.hash; location.assign(u.toString());
}
function sceneForm(open) {
  const f = q("#hr-scene-new"); f.hidden = !open; q("#hr-scene").setAttribute("aria-expanded", String(open));
  if (open) { const inp = q("#hsc-name"); inp.value = `Scene ${scenesGet().length + 1}`; inp.focus(); inp.select(); }
}
async function sceneSave() {
  const name = q("#hsc-name").value.trim().slice(0, 40) || `Scene ${scenesGet().length + 1}`;
  const url = viewUrl();
  let thumb = ""; try { thumb = (await grab(200)).toDataURL("image/jpeg", 0.72); } catch (err) { console.warn(err); }
  const list = scenesGet(); list.unshift({ name, at: new Date().toISOString(), url, thumb });
  const drop = list.length > SCENES_MAX; if (drop) list.length = SCENES_MAX;
  if (!scenesPut(list)) { ui.toast("Scene not saved", "STORAGE FULL"); return; }
  sceneForm(false); syncScenes(); ui.toast(name, drop ? "SAVED · OLDEST DROPPED" : "SAVED");
  q("#hr-scene").focus({ preventScroll: true });
}
act(q("#hr-scene"), () => sceneForm(q("#hr-scene-new").hidden));
act(q("#hsc-ok"), sceneSave);
q("#hsc-name").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { sceneSave(); e.preventDefault(); }
  else if (e.key === "Escape") { sceneForm(false); q("#hr-scene").focus({ preventScroll: true }); e.preventDefault(); }
  e.stopPropagation();
});
// one listener on the list: the name loads; the × arms a "Delete?" for 3 s and a second press deletes
const sceneAct = (e) => {
  const it = e.target.closest(".hsc"); if (!it) return;
  const list = scenesGet(), x = list[Number(it.dataset.i)]; if (!x) return;
  if (e.target.closest(".hsc-nm")) { sceneLoad(x); return; }
  if (e.target.closest(".hsc-sh")) { const u = new URL(x.url, location.href); u.searchParams.set("scene", x.name); shareLink(u.href, x.name); return; }
  if (!e.target.closest(".hsc-del")) return;
  clearTimeout(delTimer);
  if (delArm !== x.at) { delArm = x.at; delTimer = setTimeout(() => { delArm = null; syncScenes(); }, 3000); syncScenes(); }
  else { delArm = null; scenesPut(list.filter((y) => y !== x)); syncScenes(); ui.toast(x.name, "DELETED"); }
  const again = q(`#hsc-list .hsc[data-i="${it.dataset.i}"] .hsc-del`) || q("#hr-scene"); if (e.type === "keydown") again.focus({ preventScroll: true });
};
q("#hsc-list").addEventListener("click", (e) => { e.stopPropagation(); sceneAct(e); });
q("#hsc-list").addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { sceneAct(e); e.preventDefault(); e.stopPropagation(); } });
addEventListener("storage", (e) => { if (e.key === SCENES_KEY) syncScenes(); });
// #62 a link with ?scene=<name>: "Scene: <name>" and Save to my scenes (this view under that name, with a
// thumbnail, the same as Save scene). Dismissing or saving drops scene= from the address bar.
{
  const nm = (new URLSearchParams(location.search).get("scene") || "").trim().slice(0, 40);
  const ban = q("#hud-scene-banner");
  const close = () => { ban.hidden = true; const u = new URL(location.href); u.searchParams.delete("scene"); history.replaceState(history.state, "", u.href); };
  if (nm) {
    q("#hsb-n").textContent = `Scene: ${nm}`; q("#hsb-n").title = nm; ban.hidden = false;
    q("#hsb-save").addEventListener("click", async (e) => {
      e.stopPropagation(); q("#hsc-name").value = nm; await sceneSave(); close();
    });
    q("#hsb-x").addEventListener("click", (e) => { e.stopPropagation(); close(); });
    ban.addEventListener("pointerdown", (e) => e.stopPropagation());
  }
}
// The island row and the type pick reload the page: the sea size and the requested depth ride
// along as ?size= / ?depth= (main.js reads them once), so a switch never loses the request (#20).
// #71: islandNext is the island flag of the page being loaded.
//  - A preset's scene (Storm, Groundswell: a 1000 m sea, Storm's 1000 m abyss) belongs to the
//    island-off page. Turning the island on from one carries the size and depth from before the
//    scene (seastate.js sea.before), not the scene's: the island keeps its own size and shelf.
//    Turning the island off with such a preset in force leaves the scene's own fields out,
//    so the preset puts them back at load (seastate.js applyScene) rather than the island's.
//  - Any s= in the address is rewritten to the new island flag and size (share.js reshare), so
//    it cannot turn the island back off at load.
function carryDepth(u, islandNext = u.searchParams.get("island") === "1") {
  const r = globalThis.__depthRequest, size = document.getElementById("size");
  const islandNow = new URLSearchParams(location.search).get("island") === "1";
  const sc = typeof ui.seaScene === "function" ? ui.seaScene() : null;
  let sizeV = size ? Number(size.value) : null, depthV = r ? r.request : null;
  // #74 the storm tile (seastate.js) is the open sea's: carry the size from before it.
  const at = typeof ui.autoTile === "function" ? ui.autoTile() : null;
  if (at && at.active && Number.isFinite(at.before)) sizeV = at.before;
  if (sc && sc.scene) {
    if (islandNext && !islandNow && sc.before) { sizeV = sc.before.size; depthV = sc.before.depth; }
    else if (!islandNext && islandNow) { if (sc.scene.size) sizeV = null; if (sc.scene.depth) depthV = null; }
  }
  u.searchParams.delete("size"); u.searchParams.delete("depth");
  if (Number.isFinite(sizeV)) u.searchParams.set("size", String(sizeV));
  if (Number.isFinite(depthV)) u.searchParams.set("depth", String(depthV));
  reshare(u.searchParams, { island: islandNext, size: sizeV });
  return u;
}
act(q("#hr-island"), () => {
  const on = new URLSearchParams(location.search).get("island") !== "1";
  const u = carryDepth(new URL(location.href), on);
  if (on) u.searchParams.set("island", "1");
  else u.searchParams.delete("island");
  location.assign(u.toString());
});
// #91 the type row shows only on an island page (it is hidden in the markup above when ?island=1 is not set;
// turning the island on reloads, so it comes back). Reef / Beach / Rocky. The profile is baked at load (shaders, heightmap, swash), so this
// reloads like the Island row. Reef is the default and leaves the query clean.
const itypeOf = (v) => (v === "beach" || v === "rocky" ? v : "reef");
const islandTypeNow = () => itypeOf(new URLSearchParams(location.search).get("islandtype"));
for (const el of hud.querySelectorAll("#hr-itype .ity")) {
  const pick = () => {
    const t = itypeOf(el.dataset.t);
    if (t === islandTypeNow()) return;
    const u = carryDepth(new URL(location.href));
    if (t !== "reef") u.searchParams.set("islandtype", t);
    else u.searchParams.delete("islandtype");
    location.assign(u.toString());
  };
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
// #59 Pirate ship / Sloop. The boat's mesh, mass and cameras are fixed at load (physics/boat.js BOAT_OLD), so
// this reloads like the island type. The pirate ship is the default and leaves the query clean; ?boat=old
// still reads as the sloop. Share links and saved scenes carry ?boat= because they start from the address.
const boatTypeNow = () => (/^(old|sloop)$/.test(new URLSearchParams(location.search).get("boat") || "") ? "sloop" : "ship");
for (const el of hud.querySelectorAll("#hr-btype .ity")) {
  const pick = () => {
    const t = el.dataset.t === "sloop" ? "sloop" : "ship";
    if (t === boatTypeNow()) return;
    const u = carryDepth(new URL(location.href));
    if (t === "sloop") u.searchParams.set("boat", "sloop"); else u.searchParams.delete("boat");
    location.assign(u.toString());
  };
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
// #82 Invert drag: Inverted (default) / Normal. view.js reads globalThis.__oceanInvertDrag on every pointer move, so
// the choice applies at once; it is kept in localStorage (os.invertDrag), and a ?invert= in the address, which wins
// over the stored choice at load, is dropped so the next reload keeps what was picked here.
const invertNow = () => {
  if (typeof globalThis.__oceanInvertDrag === "boolean") return globalThis.__oceanInvertDrag;
  const v = new URLSearchParams(location.search).get("invert"); // as view.js resolves it, if the HUD syncs first
  return v === "0" || v === "1" ? v === "1" : store.get("os.invertDrag", "1") !== "0";
};
for (const el of hud.querySelectorAll("#hr-invert .ity")) {
  const pick = () => {
    const on = el.dataset.v === "1";
    globalThis.__oceanInvertDrag = on; store.set("os.invertDrag", on ? "1" : "0");
    if (new URLSearchParams(location.search).has("invert")) { const u = new URL(location.href); u.searchParams.delete("invert"); history.replaceState(history.state, "", u.toString()); }
    syncHud();
  };
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
// #102 Automatic (sun follow on a time scrub): Off (default) / On, live (view.js reads globalThis.__oceanSkyAuto every
// frame), kept in localStorage os.skyFollow; a ?skyfollow= in the address wins at load and is dropped on a pick.
const skyAutoNow = () => {
  if (typeof globalThis.__oceanSkyAuto === "boolean") return globalThis.__oceanSkyAuto;
  const v = new URLSearchParams(location.search).get("skyfollow");
  return v === "old" || v === "1" ? true : v === "0" ? false : store.get("os.skyFollow", "0") === "1";
};
for (const el of hud.querySelectorAll("#hr-skyauto .ity")) {
  const pick = () => {
    const on = el.dataset.v === "1";
    globalThis.__oceanSkyAuto = on; store.set("os.skyFollow", on ? "1" : "0");
    if (new URLSearchParams(location.search).has("skyfollow")) { const u = new URL(location.href); u.searchParams.delete("skyfollow"); history.replaceState(history.state, "", u.toString()); }
    syncHud();
  };
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
// ---------- Detail distance (#34): one multiplier on every camera-distance quality threshold ----------
// The renderer reads globalThis.__detailDist every frame (view.js detailDist), so a drag shows on the next
// frame. The address carries it as ?lod= (left out at 1, so a default link stays clean).
const LOD_MIN = 0.5, LOD_MAX = new URLSearchParams(location.search).get("detail011") === "old" ? 3 : 6; // #104 (0.11) 6x
const lodFit = (v) => Math.min(LOD_MAX, Math.max(LOD_MIN, Math.round(v * 10) / 10));
{
  const raw = new URLSearchParams(location.search).get("lod"), v = raw === null || raw === "" ? NaN : Number(raw);
  globalThis.__detailDist = Number.isFinite(v) ? lodFit(v) : 1;
}
// #56 Auto: the multiplier follows the frame rate. A ?lod= in the address is a manual value (Auto off for this visit).
let lodAuto = store.get("ocean.ui.lodauto", "off") === "on" && new URLSearchParams(location.search).get("lod") === null;
function syncLod() {
  const el = q("#hr-lod"), v = globalThis.__detailDist, t = lodAuto ? `Auto ${v.toFixed(1)}×` : `${v.toFixed(1)}×`;
  const out = q("#hr-lod-v"); if (out.textContent !== t) out.textContent = t;
  el.setAttribute("aria-valuemin", String(LOD_MIN)); el.setAttribute("aria-valuemax", String(LOD_MAX));
  el.setAttribute("aria-valuenow", String(v)); el.setAttribute("aria-valuetext", `${lodAuto ? "auto, " : ""}${v.toFixed(1)} times`);
  const a = q("#hr-lod-auto"); a.classList.toggle("on", lodAuto); a.setAttribute("aria-checked", String(lodAuto));
}
function lodUrl(n) {
  const u = new URL(location.href);
  if (n === 1 || n === null) u.searchParams.delete("lod"); else u.searchParams.set("lod", String(n));
  try { history.replaceState(history.state, "", u.toString()); } catch { /* a file: page */ }
}
function setLod(v) {
  const n = lodFit(v);
  if (n === globalThis.__detailDist) return;
  globalThis.__detailDist = n;
  lodUrl(n);
  syncLod();
}
function setLodAuto(on) {
  lodAuto = on; store.set("ocean.ui.lodauto", on ? "on" : "off");
  lodUrl(on ? null : globalThis.__detailDist); // Auto leaves the address clean; back to manual, the value rides as ?lod= again
  if (on) autoGrace(2000);
  syncLod();
}
// A drag or an arrow on the slider is a manual value: Auto goes off and the value stays where it was put.
const setLodManual = (v) => { if (lodAuto) setLodAuto(false); setLod(v); };
act(q("#hr-lod-auto"), () => setLodAuto(!lodAuto));
// The controller. Its own frame count (the stats line stops counting while it is hidden), read every 0.5 s and
// smoothed. Below 50 for 1.5 s: one 0.1 step down. Above 56 for 5 s: one 0.1 step up, but not back up to a value
// that just had to come down for the next 90 s. Holds while paused, hidden, and for a short grace after a camera
// or sea change and after each step, so a change never slams it to 0.5.
let autoFrames = 0, autoT = performance.now(), autoFps = 0, autoHold = performance.now() + 4000, lowN = 0, highN = 0, ceilV = Infinity, ceilUntil = 0;
const autoGrace = (ms) => { autoHold = Math.max(autoHold, performance.now() + ms); lowN = highN = 0; };
(function count() { autoFrames++; requestAnimationFrame(count); })();
function autoTick() {
  const now = performance.now(), dt = now - autoT, f = dt > 0 ? (autoFrames * 1000) / dt : 0; autoFrames = 0; autoT = now;
  autoFps = autoFps ? autoFps * 0.6 + f * 0.4 : f;
  ui.debug.lodAuto = { on: lodAuto, fps: Math.round(autoFps * 10) / 10, v: globalThis.__detailDist, hold: Math.max(0, Math.round(autoHold - now)) };
  if (!lodAuto || ui.paused || document.hidden || now < autoHold) { lowN = highN = 0; return; }
  if (autoFps < 50) { lowN++; highN = 0; } else if (autoFps > 56) { highN++; lowN = 0; } else lowN = highN = 0;
  const v = globalThis.__detailDist;
  if (lowN >= 3 && v > LOD_MIN) { globalThis.__detailDist = lodFit(v - 0.1); ceilV = v; ceilUntil = now + 90000; autoGrace(1500); syncLod(); }
  else if (highN >= 10 && v < LOD_MAX && !(v + 0.1 >= ceilV - 1e-6 && now < ceilUntil)) { globalThis.__detailDist = lodFit(v + 0.1); autoGrace(2500); syncLod(); }
}
addEventListener("oceancam", () => { autoGrace(3000); ceilUntil = 0; });
addEventListener("visibilitychange", () => autoGrace(2000));
{ const pnl = document.getElementById("panel"); if (pnl) for (const ev of ["input", "change"]) pnl.addEventListener(ev, () => { autoGrace(3000); ceilUntil = 0; }, true); } // presets and the sea inputs
function slideRow(id, get, set, { step, big, px }) {
  const el = q(id); let drag = null;
  el.addEventListener("pointerdown", (e) => { e.stopPropagation(); e.preventDefault(); el.focus({ preventScroll: true }); el.setPointerCapture(e.pointerId); drag = { x: e.clientX, v: get() }; });
  el.addEventListener("pointermove", (e) => { if (!drag) return; e.stopPropagation(); set(drag.v + Math.round((e.clientX - drag.x) / px) * step); });
  const up = (e) => { drag = null; if (e) e.stopPropagation(); };
  el.addEventListener("pointerup", up); el.addEventListener("pointercancel", up); el.addEventListener("lostpointercapture", up);
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
    if (!d) return;
    set(get() + d * (e.shiftKey ? big : step)); e.preventDefault(); e.stopPropagation();
  });
}
slideRow("#hr-lod", () => globalThis.__detailDist, setLodManual, { step: 0.1, big: 0.5, px: 12 });
syncLod();
// #158 (temporary, FLIP_HUD only) the FLIP test group: main.js __flipDbg holds the slow-mo and, once FLIP is up, its debug API
// (flipBoxes.js debug). The box and particle switches show the URL's start (?flipshowbox, ?flipshowpart) greyed until then.
if (FLIP_HUD) {
  const fq = new URLSearchParams(location.search), fdbg = () => globalThis.__flipDbg, fapi = () => (fdbg() ? fdbg().debug : null);
  const sw = (el, on) => { el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on)); };
  const ts = () => (fdbg() ? fdbg().timeScale : 1);
  let jumpMsg = "", jumpT = 0;
  // the off-screen plate (msg2): just above the camera dock, seen without opening the menu, only while an overlay is on
  const plate = document.createElement("div"); plate.id = "hud-flipnote"; plate.className = "plate"; plate.hidden = true;
  plate.setAttribute("role", "status"); plate.setAttribute("aria-live", "polite");
  plate.style.cssText = "position:absolute;left:50%;bottom:64px;transform:translateX(-50%);white-space:nowrap;pointer-events:auto";
  plate.innerHTML = `<span class="l1 tx" id="hfn-t"></span><span id="hfn-j"><span class="sep">·</span><span class="n4" id="hfn-jump" role="button" tabindex="0" style="cursor:pointer;text-decoration:underline" title="Put the free camera in front of the FLIP box's barrel">Jump</span></span>`;
  hud.appendChild(plate);
  const DIR = { behind: "behind", left: "left", right: "right", above: "up", below: "down" };
  const WHERE = { on: "FLIP box: on screen", behind: "FLIP box: behind you", left: "FLIP box: off-screen, left", right: "FLIP box: off-screen, right", above: "FLIP box: off-screen, up", below: "FLIP box: off-screen, down" };
  const syncFlip = () => {
    const d = fapi(), up = !!d;
    const box = up ? d.box : fq.get("flipshowbox") === "1", part = up ? d.part : fq.get("flipshowpart") === "1", any = up ? d.anywhere : fq.get("flipanywhere") === "1";
    for (const [id, on] of [["#hr-flipbox", box], ["#hr-flippart", part], ["#hr-flipany", any], ["#hr-flipjump", null]]) {
      const el = q(id); if (on !== null) sw(el, on);
      el.setAttribute("aria-disabled", String(!up)); el.style.opacity = up ? "" : "0.45";
    }
    const v = ts(), t = `${v.toFixed(2)}x`, el = q("#hr-fliptime"), out = q("#hr-fliptime-v");
    if (out.textContent !== t) out.textContent = t;
    el.setAttribute("aria-valuemin", "0.1"); el.setAttribute("aria-valuemax", "1"); el.setAttribute("aria-valuenow", String(v)); el.setAttribute("aria-valuetext", `${v.toFixed(2)} times real time`);
    const f = globalThis.__flip, w = up ? d.where : "none";
    const note = performance.now() < jumpT ? jumpMsg : !f ? "FLIP starting" : f.on === false ? "FLIP off: " + (f.reason || "fallback") : !up ? "FLIP starting" : box || part ? (WHERE[w] || "No FLIP box yet") : "";
    const nt = q("#hr-flipwhere-t"); if (nt.textContent !== note) nt.textContent = note;
    q("#hr-flipwhere").hidden = !note;
    const sum = (box || part ? [box ? "box" : "", part ? "dots" : ""].filter(Boolean).join(" + ") : "off") + (DIR[w] ? ` · ${DIR[w]}` : "") + (any ? " · anywhere" : "") + (v < 1 ? ` · ${v.toFixed(2)}x` : "");
    // the plate: an overlay on and the box off-screen ("Jump" goes to it), or no box yet; hidden when it is in view
    const pt = up && (box || part) ? (DIR[w] ? WHERE[w] : w === "none" ? (any ? "FLIP waiting for the next curl" : "FLIP waits for a curl in view – turn on FLIP anywhere or fly to the break") : "") : "";
    const pe = q("#hfn-t"); if (pe.textContent !== pt) pe.textContent = pt;
    q("#hfn-j").hidden = !DIR[w]; plate.hidden = !pt || hud.classList.contains("clean");
    const se = q("#hg-flip-sum"); if (se && se.textContent !== sum) se.textContent = sum;
  };
  act(q("#hr-flipbox"), () => { const d = fapi(); if (d) { d.box = !d.box; syncFlip(); } });
  act(q("#hr-flippart"), () => { const d = fapi(); if (d) { d.part = !d.part; syncFlip(); } });
  act(q("#hr-flipany"), () => { const d = fapi(); if (d) { d.anywhere = !d.anywhere; syncFlip(); } });
  act(q("#hfn-jump"), () => { const d = fapi(); if (d) d.jump(); syncFlip(); });
  act(q("#hr-flipjump"), () => { const d = fapi(); if (!d) return; if (!d.jump()) { jumpMsg = "No FLIP box yet"; jumpT = performance.now() + 2500; } syncFlip(); });
  // (the Detail distance slider's drag and keys: 0.05 a step and 12 px, Shift 0.25)
  slideRow("#hr-fliptime", ts, (v) => { if (fdbg()) fdbg().setTimeScale(Math.round(v * 20) / 20); syncFlip(); }, { step: 0.05, big: 0.25, px: 12 });
  syncFlip(); setInterval(syncFlip, 250);
}
// #21 (b) the Camera row picks the camera (view.js __oceanViewCmd.mode); Beach is there with the island only.
// #51: the dock (#hud-cam) and the keys 1-5 / C go through the same camPick, so the three always agree.
const islandOn = () => new URLSearchParams(location.search).get("island") === "1";
function camPick(m) {
  if (m === "beach" && !islandOn()) return; // never enter a hidden camera
  const cmd = globalThis.__oceanViewCmd; if (cmd && cmd.mode) cmd.mode(m); syncCam();
}
for (const el of hud.querySelectorAll("#hr-cam .ity")) {
  const pick = () => camPick(el.dataset.cam);
  el.addEventListener("click", (e) => { e.stopPropagation(); pick(); });
  el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { pick(); e.preventDefault(); e.stopPropagation(); } });
}
const dockBtns = () => [...hud.querySelectorAll("#hud-cam .hc")].filter((b) => !b.hidden);
for (const el of hud.querySelectorAll("#hud-cam .hc")) {
  // A mouse press does not keep the focus, so Esc and the beach walk (they want a free target, view.js) work next.
  el.addEventListener("click", (e) => { e.stopPropagation(); camPick(el.dataset.cam); if (e.detail) el.blur(); });
  // a toolbar: one tab stop, the arrows move along it (roving tabindex)
  el.addEventListener("keydown", (e) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0, bs = dockBtns();
    if (!d && e.key !== "Home" && e.key !== "End") return;
    const i = bs.indexOf(el), j = e.key === "Home" ? 0 : e.key === "End" ? bs.length - 1 : (i + d + bs.length) % bs.length;
    for (const b of bs) b.tabIndex = b === bs[j] ? 0 : -1;
    bs[j].focus({ preventScroll: true }); e.preventDefault(); e.stopPropagation();
  });
}
function syncCam() {
  const m = globalThis.__oceanCamMode || "orbit", isl = islandOn();
  for (const el of hud.querySelectorAll("#hr-cam .ity")) {
    const c = el.dataset.cam, on = c === m || (c === "orbit" && m === "boat");
    el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on));
    if (c === "beach") { el.hidden = !isl; el.setAttribute("aria-disabled", String(!isl)); }
  }
  const dock = hud.querySelectorAll("#hud-cam .hc");
  for (const el of dock) {
    const c = el.dataset.cam, on = c === m || (c === "orbit" && m === "boat");
    el.classList.toggle("on", on); el.setAttribute("aria-pressed", String(on));
    if (c === "beach") el.hidden = !isl;
  }
  // keep the one tab stop on the lit button unless focus is already inside the dock
  if (!hud.querySelector("#hud-cam").contains(document.activeElement)) {
    const bs = dockBtns(), lit = bs.find((b) => b.classList.contains("on")) || bs[0];
    for (const b of bs) b.tabIndex = b === lit ? 0 : -1;
  }
}
addEventListener("oceancam", () => { syncCam(); syncHud(); });
syncCam();
// #51 camera keys: bare 1-5 pick a camera, C steps through the views that stay (Fit is an action, so not in
// the cycle). Not while typing, never with a modifier (Shift+1-6 are the layers, core.js).
const CAM_BY_DIGIT = ["orbit", "fit", "deck", "chase", "beach"];
addEventListener("keydown", (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey || e.repeat) return;
  const t = e.target;
  if (t && (t.tagName === "TEXTAREA" || (t.tagName === "INPUT" && !/range|checkbox/.test(t.type)) || t.isContentEditable)) return;
  const d = /^(?:Digit|Numpad)([1-5])$/.exec(e.code);
  if (d) { camPick(CAM_BY_DIGIT[Number(d[1]) - 1]); e.preventDefault(); return; }
  if (e.code === "KeyC") {
    const cyc = ["orbit", "deck", "chase"].concat(islandOn() ? ["beach"] : []);
    const cur = globalThis.__oceanCamMode === "boat" ? "orbit" : globalThis.__oceanCamMode || "orbit";
    camPick(cyc[(cyc.indexOf(cur) + 1) % cyc.length]); e.preventDefault();
  }
});
act(q("#hr-fit"), () => { const cmd = globalThis.__oceanViewCmd; if (cmd) cmd.fit(); });
act(q("#hr-reset"), () => { const cmd = globalThis.__oceanViewCmd; if (cmd) cmd.reset(); });
for (const [k] of LAYERS) act(q("#hl-" + k), () => ui.setLayer(k, !ui.layers[k]));
// #55 Solo on each layer row; Show all (or leaving the sheet) puts the set back
for (const el of hud.querySelectorAll("#hud-sheet .solo")) act(el, (e) => { if (e) e.stopPropagation(); ui.soloLayer(ui.solo === el.dataset.k ? null : el.dataset.k); });
if (q("#hs-all")) act(q("#hs-all"), () => { ui.soloLayer(null); q("#hs-back").focus({ preventScroll: true }); });
q("#hb-pause").addEventListener("click", () => ui.togglePause());
// ---------- #53 photo mode: every piece of UI goes (body.photo, v23.css); the sea keeps running ----------
// A small chrome stays: Exit, Save image, Slow orbit. Esc leaves. The camera keys and the dock's glide still work.
// grab(): one frame after main.js has drawn (its rAF was queued first), copy the WebGL canvas into a 2D one in the
// same task, so the drawing buffer is still there without preserveDrawingBuffer. max > 0 scales the long side.
const grab = (max = 0) => new Promise((res) => requestAnimationFrame(() => {
  const src = document.getElementById("sea"), w = src.width, h = src.height, k = max ? Math.min(1, max / Math.max(w, h)) : 1;
  const c = document.createElement("canvas"); c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k));
  const g = c.getContext("2d"); g.imageSmoothingQuality = "high"; g.drawImage(src, 0, 0, c.width, c.height); res(c);
}));
ui.grab = grab;
let photoOrbit = false, photoFocus = null, orbitLast = 0;
const orbitOk = () => !ui.reduced && /^(orbit|boat)$/.test(globalThis.__oceanCamMode || "orbit");
const freeNow = () => globalThis.__oceanCamMode === "free";
function syncPhoto() {
  // #75 the free camera's switch and its field of view
  const fr = freeNow(), fv = q("#pc-fov"), cmd = globalThis.__oceanViewCmd;
  setOn(q("#pc-free"), fr); fv.hidden = !fr;
  if (fr && cmd) q("#pc-fov-v").textContent = `${Math.round(cmd.fov)}°`;
  const el = q("#pc-orbit"), ok = orbitOk();
  setOn(el, photoOrbit && ok); el.setAttribute("aria-disabled", String(!ok)); el.classList.toggle("off", !ok);
  el.title = ui.reduced ? "Off while the system asks for reduced motion" : ok ? "A slow turn round the look-at point" : "Slow orbit needs the Orbit camera (press 1)";
}
function orbitStep(t) {
  if (!ui.photo || !photoOrbit) { orbitLast = 0; return; }
  requestAnimationFrame(orbitStep);
  const dt = orbitLast ? Math.min(0.1, (t - orbitLast) / 1000) : 0; orbitLast = t;
  // about 3 minutes a turn; the sea's Pause does not stop it (the camera is not the sea)
  const cmd = globalThis.__oceanViewCmd; if (orbitOk() && cmd && cmd.yaw) cmd.yaw(dt * 0.035);
}
function setPhoto(on) {
  if (!!ui.photo === on) return;
  ui.photo = on; document.body.classList.toggle("photo", on); q("#photo-chrome").hidden = !on;
  if (on) { setKeys(false); photoFocus = document.activeElement; q("#pc-exit").focus({ preventScroll: true }); if (photoOrbit) requestAnimationFrame(orbitStep); }
  else {
    if (freeNow()) { const cmd = globalThis.__oceanViewCmd; if (cmd && cmd.free) cmd.free(false); } // #75 the free camera is photo mode's
    if (photoFocus && photoFocus.focus && document.contains(photoFocus)) photoFocus.focus({ preventScroll: true });
  }
  syncPhoto();
}
ui.setPhoto = setPhoto;
act(q("#hr-photo"), () => setPhoto(true));
act(q("#pc-exit"), () => setPhoto(false));
act(q("#pc-orbit"), () => { if (!orbitOk()) return; photoOrbit = !photoOrbit; syncPhoto(); if (photoOrbit && ui.photo) requestAnimationFrame(orbitStep); });
act(q("#pc-save"), async () => {
  try {
    const c = await grab(0), blob = await new Promise((r) => c.toBlob(r, "image/png"));
    if (!blob) throw new Error("no image");
    const a = document.createElement("a"), d = new Date(), z = (n) => String(n).padStart(2, "0");
    a.href = URL.createObjectURL(blob); a.download = `ocean-${d.getFullYear()}${z(d.getMonth() + 1)}${z(d.getDate())}-${z(d.getHours())}${z(d.getMinutes())}${z(d.getSeconds())}.png`;
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
  } catch (err) { console.warn(err); }
});
addEventListener("oceancam", () => { if (ui.photo) syncPhoto(); });
// #75 Free camera: from the pose on screen; off, back to the camera it came from. A mouse press drops the focus so the
// keys go straight to the camera (they work with the bar focused too).
act(q("#pc-free"), (e) => { const cmd = globalThis.__oceanViewCmd; if (!cmd || !cmd.free) return; cmd.free(!freeNow()); syncPhoto(); if (e && e.detail) e.currentTarget.blur(); });
act(q("#pc-fov"), () => { const cmd = globalThis.__oceanViewCmd; if (cmd && cmd.free && freeNow()) cmd.free(true, { fov: Math.PI / 4 }); syncPhoto(); });
addEventListener("oceanfov", () => { if (ui.photo) syncPhoto(); });
// ---------- sync ----------
const setOn = (el, on) => { el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on)); };
function syncHud() {
  setOn(q("#hr-boat"), ui.inputs.boat.checked); setOn(q("#hr-flags"), ui.inputs.flags.checked); setOn(q("#hr-clean"), ui.clean);
  setOn(q("#hr-island"), new URLSearchParams(location.search).get("island") === "1");
  { const t = boatTypeNow(); for (const el of hud.querySelectorAll("#hr-btype .ity")) setOn(el, el.dataset.t === t); }
  { const v = invertNow() ? "1" : "0"; for (const el of hud.querySelectorAll("#hr-invert .ity")) setOn(el, el.dataset.v === v); }
  { const v = skyAutoNow() ? "1" : "0"; for (const el of hud.querySelectorAll("#hr-skyauto .ity")) setOn(el, el.dataset.v === v); }
  { const t = islandTypeNow(); for (const el of hud.querySelectorAll("#hr-itype .ity")) { const on = el.dataset.t === t; el.classList.toggle("on", on); el.setAttribute("aria-checked", String(on)); } }
  hud.classList.toggle("clean", ui.clean); // #31: #v23-hud is not under #onsea-ui, so it carries its own clean class
  const statsOn = !document.body.classList.contains("ui-hidden-strip"); setOn(q("#hr-stats"), statsOn); hud.classList.toggle("nostats", !statsOn);
  if ("stats" in ui.layers) ui.layers.stats = statsOn; // #109 the Stats layer is the strip (S, Info > Stats)
  const n = LAYERS.filter(([k]) => ui.layers[k]).length, cnt = q("#hr-cnt"); cnt.textContent = ui.clean ? "CLEAN" : `${n}/${LAYERS.length}`; // the count is always --hud-text (§9.3; accent "CLEAN" measured 4.09:1 at dusk)
  for (const [k] of LAYERS) setOn(q("#hl-" + k), ui.layers[k]);
  if (q("#hs-all")) { const so = ui.solo; q("#hs-all").hidden = !so; q("#hs-solo-n").textContent = so ? ui.LNAME[so].toUpperCase() : "";
    for (const el of hud.querySelectorAll("#hud-sheet .solo")) { const on = el.dataset.k === so; el.classList.toggle("on", on); el.setAttribute("aria-pressed", String(on)); } }
  syncSums(n);
  const p = ui.inputs.pause.checked; hud.classList.toggle("paused", p); const pb = q("#hb-pause"); pb.setAttribute("aria-pressed", String(p)); const pl = p ? "Resume simulation" : "Pause simulation";
  pb.setAttribute("aria-label", pl); pb.title = pl; // #32: the button is the icon alone; the hover tip says what it does
}
// #52 the short live summary on each group row
const CAM_NAME = Object.fromEntries(CAMS);
function syncSums(n) {
  const put = (g, t) => { const e = q(`#hg-${g}-sum`); if (e && e.textContent !== t) e.textContent = t; };
  const m = globalThis.__oceanCamMode || "orbit";
  put("view", CAM_NAME[m === "boat" ? "orbit" : m] || "Orbit");
  put("island", islandOn() ? `On · ${{ reef: "Reef", beach: "Beach", rocky: "Rocky" }[islandTypeNow()]}` : "Off");
  put("ocean", ui.clean ? "CLEAN" : `${n}/${LAYERS.length}`);
  put("layers", ui.clean ? "CLEAN" : `${n}/${LAYERS.length}`);
  put("boat", ui.inputs.boat.checked ? (boatTypeNow() === "sloop" ? "Sloop" : "Ship") : "Off");
}
ui.syncHud = syncHud; ui.inputs.pause.addEventListener("change", syncHud);
new MutationObserver(syncHud).observe(document.body, { attributes: true, attributeFilter: ["class"] });
// #31: the title and stats plates take no pointer (the sea under them stays draggable), so CSS :hover
// can't reach them. In clean view, mark the one under the pointer with .lift and let CSS raise it.
{
  const lifts = [q("#hud-head"), q("#hud-stats")];
  const lift = (x, y) => {
    const on = hud.classList.contains("clean");
    for (const el of lifts) {
      if (!el) continue;
      const b = on && el.getBoundingClientRect();
      el.classList.toggle("lift", !!b && x >= b.left && x <= b.right && y >= b.top && y <= b.bottom);
    }
  };
  document.addEventListener("pointermove", (e) => lift(e.clientX, e.clientY), { capture: true, passive: true });
  document.documentElement.addEventListener("pointerleave", () => lift(-1, -1));
}
// ---------- toast (§6.5) ----------
let tt = 0;
ui.toast = (name, on) => {
  q("#ht-n").textContent = name; const s = q("#ht-s"); s.textContent = typeof on === "string" ? on : on ? "ON" : "OFF"; s.style.color = "var(--hud-text)"; // §9.2/9.3: accent / muted words measured < 4.5:1 at dusk; the accent tick under the toast carries the accent
  const t = q("#hud-toast"); t.classList.add("on"); clearTimeout(tt); tt = setTimeout(() => t.classList.remove("on"), 1200);
};
// ---------- stats (2 Hz) from the hidden strip's values ----------
const txt = (id) => { const e = document.getElementById(id); return e ? e.textContent : "--"; };
setInterval(() => {
  const put = (id, v) => { const e = q(id); if (e && e.textContent !== v) e.textContent = v; };
  if (!hud.classList.contains("nostats")) {
    put("#hs-fps", txt("st-fps")); const f = txt("st-foam"); put("#hs-foam", f === "--" ? "--" : `${f}%`); put("#hs-f", txt("st-sea"));
  }
  syncDepthHint(); autoTick();
}, 500);
// Island on and the depth at the most this sea size allows (main.js applyDepthCap): say so. Run on
// every re-clamp and edit (the ocean:depthcap event) as well as on the 2 Hz tick, so it never
// shows an old cap.
function syncDepthHint() {
  const dc = globalThis.__depthCap, capOn = !!(dc && dc.atCap && new URLSearchParams(location.search).get("island") === "1");
  const hint = q("#hs-dcap"); if (hint && hint.hidden === capOn) hint.hidden = !capOn;
  const v = q("#hs-dcap-v"); if (capOn && v && v.textContent !== `${dc.cap} m`) v.textContent = `${dc.cap} m`;
}
globalThis.addEventListener("ocean:depthcap", syncDepthHint);
syncDepthHint();
syncPanel(); syncHud(); syncScenes();
if (new URLSearchParams(location.search).get("notext") === "1") document.documentElement.classList.add("notext");
