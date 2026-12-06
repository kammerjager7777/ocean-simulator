import "./render/samplerCheck.js"; // dev: ?samplercheck=1 logs sampler units and flags different types on one unit
import { GRAVITY_NOTE } from "./physics/gravity.js";
import { scenario } from "./physics/scenario.js";
import { createWind } from "./physics/wind.js";
import { createSurface } from "./physics/surface.js";
import { createView } from "./render/view.js";
import { createIslandGpu } from "./physics/islandGpu.js";
import { createShoreWaves, SHORE_ON, swellFromSea, swellDerived, swellUser, resolveSwell } from "./physics/shoreWaves.js";
import { createBreakers, CURL_ON } from "./physics/breakers.js";
import { createLipTracker, LIP_ON } from "./physics/breakLip.js";
import { createRockTracker, ROCK_ON } from "./physics/breakRock.js";
import { useIsland, islandR2, sandbarBed, SHELF_DEFAULT, SHELF_MAX, OPEN_MAX, maxShelfDepth, depthRequest, islandTypeFromSearch, setIslandTide, clampTide } from "./physics/island.js";
import { parseShare, applyShareToInputs, islandRedirect } from "./ui/v23/share.js";
import { sunVector } from "./ui/v23/sky.js";
import { seaSteepness, whySteepness } from "./physics/steepness.js";
import { ui } from "./ui/v23/core.js";
import { createGpuSurface, gpuPhysicsProblem } from "./physics/gpuSurface.js";
import { createBoat } from "./physics/boat.js";
import { createPerf } from "./perf.js";
import { rippleHeight, prune as pruneRipples } from "./physics/ripples.js";
import { updateShipFx } from "./physics/shipFx.js";

// v0.14 #131 stage 2a: ?flip=tank runs the Narrow Band FLIP test tank alone on its own WebGPU canvas. Nothing
// below runs then (no WebGL context, no ocean); without it nothing of src/flip/ is loaded.
if (typeof location !== "undefined" && new URLSearchParams(location.search).get("flip") === "tank") {
  (await import("./flip/flipTank.js")).runFlipTank();
  await new Promise(() => {});
}

// ?chopSpectrum=pm (or =elfouhaily) picks the chop band's spectrum for A/B comparison.
// It only changes that band's scenario setting; nothing else reads it.
if (typeof location !== "undefined") {
  const next = islandRedirect(location.href);
  if (next && next !== location.href) location.replace(next);
}
const shareBoot = typeof location !== "undefined" ? parseShare(location.search) : null;
const chopSpectrum = typeof location !== "undefined" ? new URLSearchParams(location.search).get("chopSpectrum") : null;
if (chopSpectrum === "pm" || chopSpectrum === "elfouhaily") {
  for (const band of scenario.bands) if (band.id === "chop") band.spectrum = chopSpectrum;
}
const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
const wind = createWind({ direction: Math.PI / 2, speed: 12, gust: "continuous" });
globalThis.__waves = shareBoot && shareBoot.waves === "hybrid" ? "hybrid" : "spectral";
if (shareBoot) {
  applyShareToInputs(shareBoot);
  wind.speed = shareBoot.wind;
  wind.direction = (shareBoot.dir * Math.PI) / 180;
  scenario.size = shareBoot.size;
  scenario.seaAge = shareBoot.age;
}
// ?size= and ?depth= carry the sea size and the requested depth across the reloads an island
// on/off or type switch makes (hud.js), and a share link's depth (share.js). ?size= wins over
// the share's. Both leave the address once read, so a later edit never meets a stale one.
const SIZE_Q = Number(params.get("size")), DEPTH_Q = params.get("depth") !== null ? Number(params.get("depth")) : NaN;
if (params.has("size") && Number.isFinite(SIZE_Q)) {
  const el = document.querySelector("#size");
  el.value = String(Math.min(1000, Math.max(100, SIZE_Q)));
  scenario.size = Number(el.value);
  const lv = document.querySelector("#size-val"); if (lv) lv.textContent = `${el.value} m`;
}
if (typeof history !== "undefined" && (params.has("size") || params.has("depth"))) {
  const u = new URL(location.href); u.searchParams.delete("size"); u.searchParams.delete("depth");
  try { history.replaceState(history.state, "", u.href); } catch { /* sandboxed */ }
}
// ?fixtest=1: developer fixture only. The first step is already flat (no wind-12 startup).
const FIXTEST = typeof location !== "undefined" && new URLSearchParams(location.search).get("fixtest") === "1";
if (FIXTEST) { wind.speed = 0; scenario.choppiness = 0; }
const canvas = document.querySelector("#sea");
const view = createView(canvas);
// Physics on the graphics card by default (gpuSurface.js); ?physics=cpu runs the v26 CPU
// physics (surface.js). If the card cannot run it, say so and use the CPU.
let physicsMode = params.get("physics") === "cpu" ? "cpu" : "gpu";
let physicsNote = "";
let surface = null;
if (physicsMode === "gpu") {
  const problem = gpuPhysicsProblem(view.gl);
  if (!problem) {
    try {
      surface = createGpuSurface(view.gl, scenario, wind);
    } catch (error) {
      physicsNote = String(error.message || error);
    }
  } else physicsNote = "GPU physics unavailable: " + problem;
  if (!surface) {
    physicsMode = "cpu";
    physicsNote += "; running the CPU physics instead.";
    console.error(physicsNote);
  }
}
if (!surface) surface = createSurface(scenario, wind);
if (typeof window !== "undefined") window.__surface = surface;
if (typeof window !== "undefined") { window.__physics = { mode: physicsMode, note: physicsNote }; window.__surface = surface; window.__wind = wind; }
const perf = params.get("perf") === "1" ? createPerf(view.gl, physicsMode) : null;

const dir = document.querySelector("#dir");
const spd = document.querySelector("#spd");
const gust = document.querySelector("#gust");
const depthInput = document.querySelector("#depth");
const chopInput = document.querySelector("#chop");
if (FIXTEST) { spd.value = "0"; chopInput.value = "0"; wind.speed = 0; scenario.choppiness = 0; }
const sizeInput = document.querySelector("#size");
const flags = document.querySelector("#flags");
const pause = document.querySelector("#pause");
const boatOn = document.querySelector("#boat");
// v30.4 water clarity slider (1 clear tropical .. 0 murky coastal); ?clarity= sets its start
const clarityIn = document.querySelector("#clarity");
// v30.23: #clarity holds the Secchi depth Zsd in metres (3..40; default 1.7 / 0.076225 = 22.30 m, the v30.8 K).
// ?clarity= in 0..1 is the legacy slider (1 clear .. 0 murky) and maps through the v30.8 K; > 1 is read as Zsd metres.
if (clarityIn && params.get("clarity") !== null && Number.isFinite(Number(params.get("clarity")))) { const c = Number(params.get("clarity")); clarityIn.value = String(c <= 1 ? 1.7 / (0.076225 + 0.0785 * (1 - Math.max(0, c))) : Math.min(40, Math.max(3, c))); }
const clarityVal = document.querySelector("#clarity-val");
const clarityLabel = () => { if (clarityVal) { const c = Number(clarityIn.value); clarityVal.textContent = c >= 30 ? "clear tropical" : c >= 15 ? "open ocean" : c >= 6 ? "coastal" : "murky"; } };
if (clarityIn) { clarityIn.addEventListener("input", clarityLabel); clarityLabel(); }
// #42 the tide (Water card): metres above still water, island only (island.js islandTideBed). ?tide= sets its start.
const tideIn = document.querySelector("#tide");
if (tideIn && params.get("tide") !== null && Number.isFinite(Number(params.get("tide")))) tideIn.value = String(clampTide(params.get("tide")));
const boat = createBoat();
document.querySelector("#gravity").textContent = GRAVITY_NOTE;
// The swell (shoreWaves.js): a long-period sea beside the wind sea, island only. The sea age (the
// chop card) sets how much of it there is and how long it is, the wind how high it can be, and it
// runs a little off the wind (swellFromSea), except for any field the Swell box or the compass's
// swell arrow has taken over (swellUser, #39).
function swellNow(windDir) {
  if (!SHORE_ON) return null;
  return resolveSwell(swellFromSea(scenario.seaAge, wind.speed, windDir), swellUser);
}
// #65: with the shore layer off (the island off, or ?shore=0) the same swell goes into the open-ocean
// sea as its own explicit waves (gpuSurface.js, shoreWaves.js openSwellComponents). With the shore
// layer on it is not added there: the layer already draws it over the whole island map.
// #70: its derived bearing is fixed (from SSW 200, swellDerived), not the wind's plus 25 degrees.
function swellOpen(windDir) {
  if (SHORE_ON) return null;
  return resolveSwell(swellDerived(scenario.seaAge, wind.speed, windDir, false), swellUser);
}

// With the island on, the depth control is the open-shelf depth and starts at SHELF_DEFAULT
// (60 m, island.js). The open ocean keeps its 40 m, so the island-off page does not change.
// The deepest shelf is what the type's own outer slope (35 degrees on the reef, 1:50 on the
// beach) can reach inside this sea (maxShelfDepth), so a small sea never gets a forced
// near-vertical scarp. The range input's max carries it.
// #20: the depth asked for is kept (depthReq). The live depth, the one the physics, the slider,
// the handle and the HUD use, is min(request, cap) in 2..80: a smaller sea drops it, a bigger
// one (or a type with more room, after its reload) brings it back up to the request. Only an
// edit (the slider, the handle's drag, keys and set, a ?depth= load) changes the request.
// __depthCap is what the HUD and the depth handle read; __depthRequest is the handle's way in.
const ISLAND_TYPE = islandTypeFromSearch(location.search);
const ISLAND_PAGE = params.get("island") === "1";
const depthReq = depthRequest(Number.isFinite(DEPTH_Q) ? DEPTH_Q : ISLAND_PAGE ? SHELF_DEFAULT : scenario.depth);
let depth = depthReq.live(Number(sizeInput.value), ISLAND_TYPE, ISLAND_PAGE);
depthInput.max = String(ISLAND_PAGE ? SHELF_MAX : OPEN_MAX); depthInput.value = String(depth);
function depthCapNow() {
  return ISLAND_PAGE ? maxShelfDepth(Number(sizeInput.value), ISLAND_TYPE) : OPEN_MAX; // #11: the abyss with the island off
}
let capping = false; // our own re-dispatch of #depth: not an edit, so the request stays
function applyDepthCap(notify = false) {
  const cap = depthCapNow();
  const was = depthInput.value;
  const live = depthReq.live(Number(sizeInput.value), ISLAND_TYPE, ISLAND_PAGE);
  // Raise the max before the value (a range input clamps its value to its max), lower it after.
  if (Number(depthInput.max) < cap) depthInput.max = String(cap);
  if (depthInput.value !== String(live)) depthInput.value = String(live);
  if (depthInput.max !== String(cap)) depthInput.max = String(cap);
  depth = Number(depthInput.value);
  label("#depth-val", `${depthInput.value} m`);
  globalThis.__depthCap = { cap, size: Number(sizeInput.value), type: ISLAND_TYPE, request: depthReq.request, live: depth, limited: cap < SHELF_MAX, atCap: cap < SHELF_MAX && depth >= cap };
  const changed = depthInput.value !== was;
  if (changed && notify) {
    // Tell the depth input's other listeners (onsea.js, the panel) as a set would.
    capping = true;
    try {
      depthInput.dispatchEvent(new Event("input", { bubbles: true }));
      depthInput.dispatchEvent(new Event("change", { bubbles: true }));
    } finally { capping = false; }
  }
  // Every re-clamp and edit lands here: the HUD hint and the handle's aria text follow it now,
  // not on their next timer tick or keypress.
  if (typeof globalThis.dispatchEvent === "function") globalThis.dispatchEvent(new Event("ocean:depthcap"));
  return changed;
}
globalThis.__depthRequest = {
  get request() { return depthReq.request; },
  get live() { return depth; },
  set(v) { depthReq.edit(v); applyDepthCap(true); return depth; },
};
let last = performance.now();
// Sim time is the sum of the steps taken, not the wall clock, so pausing holds one
// moment: the same sea, redrawn, while flags or the camera change.
let simTime = 0;
let state = null;
let islandProbe = null; const islandProbePts = new Float32Array(40); // the drawn surface under the boat and buoy (islandGpu.probe)
let rippledT = null; let pts0 = null; // v30.23 ripple heights already added to the readback of this time

function label(id, text) {
  document.querySelector(id).textContent = text;
}

dir.addEventListener("input", () => {
  wind.direction = (Number(dir.value) * Math.PI) / 180;
  label("#dir-val", `${dir.value}°`);
});
spd.addEventListener("input", () => {
  wind.speed = Number(spd.value);
  label("#spd-val", `${Number(spd.value).toFixed(1)} m/s`);
});
gust.addEventListener("change", () => {
  wind.gust = gust.value;
});
// #91 the menu has no gust or break-flag control: ?gust=gusty|continuous and ?flags=1 set them on a normal load
// (default continuous, flags off), through the same change handlers the hidden inputs always had.
{
  const g = params.get("gust");
  if (g === "gusty" || g === "continuous") { gust.value = g; gust.dispatchEvent(new Event("change", { bubbles: true })); }
  if (params.get("flags") === "1") { flags.checked = true; flags.dispatchEvent(new Event("change", { bubbles: true })); }
}
depthInput.addEventListener("input", () => {
  if (!capping) depthReq.edit(Number(depthInput.value)); // a slider move or ui.set: the new request
  depth = Number(depthInput.value);
  label("#depth-val", `${depthInput.value} m`);
  applyDepthCap();
});
applyDepthCap();
const ageInput = document.querySelector("#age");
const curInput = document.querySelector("#cur");
let chopOverride = params.has("chop") || !!(shareBoot && shareBoot.override);
function setCurrentAlong(signed) {
  scenario.current = Math.abs(signed);
  scenario.currentDir = wind.direction + (signed < 0 ? Math.PI : 0);
}
function applySteepness() {
  if (ageInput) scenario.seaAge = Number(ageInput.value);
  if (curInput) setCurrentAlong(Number(curInput.value));
  const st = seaSteepness({
    windMs: wind.speed,
    age: scenario.seaAge,
    currentMs: scenario.current,
    currentDir: scenario.currentDir,
    windDir: wind.direction,
    depthM: depth,
  });
  scenario.label = st.kind;
  if (!chopOverride) {
    const v = st.chop.toFixed(1);
    scenario.choppiness = st.chop;
    scenario.steepnessS = st.S;
    if (chopInput.value !== v) chopInput.value = v;
    label("#chop-val", v);
  } else {
    scenario.choppiness = Number(chopInput.value);
    scenario.steepnessS = scenario.choppiness / 2.5;
  }
  scenario.steepnessWhy = whySteepness(st, chopOverride);
  window.__steep = { ...st, override: chopOverride, S: scenario.steepnessS, why: scenario.steepnessWhy, chop: scenario.choppiness };
}
chopInput.addEventListener("input", () => {
  chopOverride = true;
  scenario.choppiness = Number(chopInput.value);
  scenario.steepnessS = scenario.choppiness / 2.5;
  label("#chop-val", Number(chopInput.value).toFixed(1));
});
ui.clearChopOverride = () => {
  chopOverride = false;
  applySteepness();
};
if (ageInput) ageInput.addEventListener("input", () => { scenario.seaAge = Number(ageInput.value); });
if (curInput) curInput.addEventListener("input", () => { setCurrentAlong(Number(curInput.value)); });
sizeInput.addEventListener("input", () => {
  scenario.size = Number(sizeInput.value);
  label("#size-val", `${sizeInput.value} m`);
  // A smaller sea can lower the cap under the depth (it drops there), a bigger one raise it
  // back toward the request (it springs back); either way the request is kept.
  applyDepthCap(true);
});

function readout(state) {
  const heading = Math.round(((Math.atan2(state.travelZ, state.travelX) * 180) / Math.PI + 360) % 360);
  label("#readout", `${state.breakingCount} samples breaking now; ${state.foamCount} carry foam from breaks in the last ${Number(state.foamWindow).toFixed(1)} s. Waves travel toward ${heading}°. Foam sits on the front of each breaking wave and stays where it was laid, fading out over ${Number(state.foamWindow).toFixed(1)} s.`);
}
// GPU counts arrive a moment after their step: the panel takes them when they land.
if (surface.kind === "gpu") surface.onCounts = (s) => { if (s === state) readout(s); };

// v28 perf (Mac, 120 Hz): a step's fence signals only once Chrome's GPU process has run that frame,
// 2-3 display frames later at 120 Hz, so a backlog limit of 2 steps held frames on a card that was
// keeping up. 6 steps (50 ms at 120 Hz, 100 ms at 60 Hz) still stops a slow card's queue growing.
const MAX_BACKLOG = Number(params.get("maxbacklog") || 6);
const noDraw = params.get("nodraw") === "1";
// ?fixdt=<s> (headless measurement): fixed physics step, so sim time hits exact sample times
const fixDt = Number(params.get("fixdt") || 0);
// ?island=1 only. The shallow-water island is not built otherwise, and the
// sea shader keeps uIsland at 0 so the open ocean is the V31.9 surface.
function islandGlProblem(gl) {
  if (!gl) return "no WebGL2 context";
  if (typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)) return "not WebGL2";
  if (!gl.getExtension("EXT_color_buffer_float")) return "no float color buffer";
  return "";
}
const islandOn = params.get("island") === "1";
let islandGpu = null;
if (islandOn && view.gl && !islandGlProblem(view.gl)) {
  try { islandGpu = createIslandGpu(view.gl, depth, scenario.size); }
  catch (err) { console.error(err); }
}
// The shore-wave layer: baked crest phase and amplitude over the island's bed (off with ?shore=0).
const shoreWaves = islandGpu && SHORE_ON ? createShoreWaves() : null;
// 0.12 #66/#112: where the shore layer's waves break on the island, and how (breakers.js). ?curl=old: not at all.
const breakers = shoreWaves && CURL_ON ? createBreakers() : null;
// #113: each plunging wave's crest and how far through its break it is, a frame at a time (breakLip.js)
const lipTracker = breakers && LIP_ON ? createLipTracker() : null;
// 0.13 #129: the surging stretches' bores and where they hit a cliff (breakRock.js), into the lip tracker's rows 4-6
const rockTracker = lipTracker && ROCK_ON ? createRockTracker() : null;
// v0.14 #131 stage 2b: ?flip=1 puts Narrow Band FLIP boxes on the plunging crests (flip/flipBoxes.js, WebGPU). Loaded
// only then; on any failure it logs "[flip] fallback: ..." and the mesh curl stays as it is.
let flipBoxes = null;
// #158 (temporary, ?flip=1 only) slow-mo: the whole scene's sim time runs at timeScale of the wall's (sea, tracker, swash, boat,
// wind, FLIP alike), set once at the single dt source in frame(). ?fliptime= sets the start (0.1..1); the panel's slider changes it.
const FLIP_PAGE = params.get("flip") === "1";
let timeScale = 1;
if (FLIP_PAGE && params.get("fliptime") !== null && Number.isFinite(Number(params.get("fliptime")))) timeScale = Math.min(1, Math.max(0.1, Number(params.get("fliptime"))));
if (FLIP_PAGE) globalThis.__oceanTimeScale = timeScale;
const flipDbg = FLIP_PAGE ? flipDebugPanel() : null;
if (params.get("flip") === "1") {
  if (islandGpu && lipTracker) import("./flip/flipBoxes.js").then((m) => m.createFlipBoxes({ gl: view.gl, islandGpu })).then((b) => { flipBoxes = b; if (b && flipDbg) flipDbg.flipUp(b); }, (e) => { console.info("[flip] fallback: " + (e && e.message || e)); globalThis.__flip = { on: false, reason: String(e && e.message || e) }; });
  else { console.info("[flip] fallback: needs island=1 with the breaker layer on"); globalThis.__flip = { on: false, reason: "needs island=1 with the breaker layer on" }; }
}
function frame(now) {
  // Next frame first: an exception in this one must not stop the loop (v27.1; a stopped
  // loop is why a ?perf=1 run could end without its __perf line).
  requestAnimationFrame(frame);
  // Never negative. `last` starts as performance.now() at module load, and the first frame's
  // timestamp is the start of that frame, which on a slow start is earlier (measured -0.37 s).
  // One backwards step of that size is what blew the island's shallow-water solver up to
  // 1e24 m columns (drawn on the reef since A0 as spikes into the sky).
  // (#158: x timeScale, 1 unless ?flip=1's slow-mo slider is down; the wall step is capped first, then scaled)
  const dt = (fixDt > 0 ? fixDt : Math.max(0, Math.min(globalThis.__flipDtCap || 0.05, (now - last) / 1000))) * timeScale;
  applySteepness();
  // Before any reader asks for the island this frame (island.js useIsland rebuilds it on a new tide).
  if (islandOn) setIslandTide(tideIn ? Number(tideIn.value) : 0);
  // (#131 step 3: the sea's clock never waits for a FLIP box; the boxes follow it, flipBoxes.js advance)
  // (#131 step 4: a frame whose FLIP box work is still on the GPU waits for it, as for the card: the next step takes the wall time, up to
  // the cap, so a slow GPU lowers the frame rate and not the sea's speed. Such a frame draws nothing: the GPU is the box's.)
  const flipWait = !!(flipBoxes && flipBoxes.busy && state && !pause.checked && flipBoxes.busy());
  const waitCard = (surface.backlog && state && !pause.checked && surface.backlog() > MAX_BACKLOG) || flipWait;
  if (!waitCard) last = now;
  const t0 = performance.now();
  if (perf) perf.beginPhysics();
  // v27.1: never queue more than MAX_BACKLOG steps ahead of the card. A GPU slower than the
  // display would otherwise build an ever longer command queue (counts seconds late, and
  // the browser stalls the page when it finally blocks). Waiting a frame keeps last's time,
  // so the next step takes it (dt still capped at 0.05 s).
  const held = waitCard;
  if (held) {
    // wait for the card; 'last' is not advanced, so this frame's time goes to the next step
  } else if (!state || !pause.checked) {
    simTime += dt;
    state = surface.step(simTime, dt, depth, swellOpen(wind.direction));
  } else if (surface.refresh) {
    // Paused: the sea holds; the panel picks up counts the card has finished since.
    surface.refresh(state);
  }
  if (perf) perf.endPhysics();
  const t1 = performance.now();
  // ?nodraw=1 (headless capture): step the physics without drawing; draw only while paused
  // or on the frame a capture harness holds at (window.__holdTargets). The physics never
  // reads the drawing, and each step takes a fixed dt, so the state at a sim time is the
  // same as when every frame is drawn.
  const capT = window.__holdTargets;
  // v30b spray/foam drift: the view needs the sim time and the wind (drawing only).
  if (state) state.fx = { t: simTime, speed: wind.speed, dir: wind.direction };
  // v30.4 boat: buoyancy from the GPU height probe (a step or two old), drawn at true 8 m scale
  if (state && surface.setProbe) {
    const on = !boatOn || boatOn.checked;
    // v30.23: the boat bobs on the ripple-touch / buoy-wake rings too (added once to each new readback)
    const pdat = state.probe && state.probe.data;
    // Island on: the boat (texels 0-15) and the buoy (16-19) float on the surface that is drawn
    // there (faded FFT + shore waves, the solver's surface on the reef), from the island's own
    // probe, not on the raw FFT height. The ripple rings are added to the boat's, as below.
    // #67 (34.34): the ship's own heave rings and wake ("ship") are left out of its own heights: they are
    // the waves its motion radiates, which the buoyancy's damping already stands for.
    let probeT = state.probe ? state.probe.time : -1;
    if (pdat && islandProbe && islandProbe.ready) {
      for (let k = 0; k < 20; k += 1) pdat[k * 4] = islandProbe.data[k * 4] + (k < 16 && pts0 ? rippleHeight(pts0[k * 2], pts0[k * 2 + 1], simTime, "ship") : 0);
      rippledT = state.probe.time; if (Number.isFinite(islandProbe.time) && islandProbe.time >= 0) probeT = islandProbe.time;
    }
    // 34.34: keyed on the readback's time: the two reused readback arrays (v30.22g) were both in the old
    // WeakSet after the first two reads, so the rings had stopped reaching the boat.
    if (pdat && rippledT !== state.probe.time && pts0) { rippledT = state.probe.time; for (let k = 0; k < 16; k++) pdat[k * 4] += rippleHeight(pts0[k * 2], pts0[k * 2 + 1], simTime, "ship"); }
    if (!pause.checked) pruneRipples(simTime);
    // #77: the readback's own sim time goes with it, so the boat extrapolates the sea to now
    if (on && !held && !pause.checked) boat.step(dt, state.probe && state.probe.data, wind, probeT, simTime);
    // #67: the ship's heave rings, waterline / bow foam and wake (shipFx.js); the sloop keeps none of it
    updateShipFx(boat.hull && !boat.isSloop ? boat : null, simTime, on && !held && !pause.checked ? dt : 0, on && !!boat.hull && !boat.isSloop);
    if (islandOn) useIsland(scenario.size, depth);
    boat.place(scenario.size, depth, islandOn);
    pts0 = on ? boat.probePoints() : null;
    // #11 boat camera: slot 12 (unused by the hull's 12 points) probes the drawn sea under the eye.
    const eyeXZ = globalThis.__oceanEyeXZ;
    // #75 the free camera probes the sea under its eye with the boat off too (the other 15 points at the origin, unread).
    if (!pts0 && eyeXZ && globalThis.__oceanCamMode === "free") pts0 = new Float32Array(32);
    if (pts0 && eyeXZ) { pts0[24] = eyeXZ[0]; pts0[25] = eyeXZ[1]; }
    surface.setProbe(pts0);
    state.boat = on ? boat : null;
    state.clarity = clarityIn ? Number(clarityIn.value) : 22.3024; // Secchi depth, m
  }
  {
    // Geometric sun by day (sky.js sunVector). At night that vector is below the horizon and the
    // bake would flatten the island, so the moon (opposite the sun) casts it. Set with the island
    // off too (issue #26): the floor caustic and the light shafts refract it (view.js causSunDir).
    const todMin = globalThis.__oceanTodMin;
    let sun = Number.isFinite(todMin) ? sunVector(todMin) : globalThis.__oceanSun;
    if (sun && sun[1] <= 0.03 && Number.isFinite(todMin)) sun = sunVector(todMin + 720);
    if (sun) globalThis.__oceanShadeSun = sun;
  }
  if (islandGpu && state) {
    if (islandGpu.sync) islandGpu.sync(depth, scenario.size);
    // This frame's shore-wave components, before the solver steps: it is handed the same sea.
    const shoreU = shoreWaves ? shoreWaves.update({
      size: islandGpu.profile.size, depth: islandGpu.depth, type: islandGpu.profile.type, dir: state.fx ? state.fx.dir : Math.PI / 2,
      windSpeed: wind.speed, age: scenario.seaAge, bands: state.bands,
      ampScale: state.gpu && state.gpu.fft && state.gpu.fft.ampScale > 0 ? state.gpu.fft.ampScale : 1,
      simTime, upload: (tiles, n) => islandGpu.setShore(tiles, n), swell: swellNow(state.fx ? state.fx.dir : Math.PI / 2), tide: islandGpu.profile.tide || 0,
    }) : null;
    islandGpu.setShoreWaves(shoreU);
    if (breakers) {
      const v = shoreU && shoreWaves.stats.variance;
      state.breakers = shoreU ? breakers.update({ bake: shoreWaves.bake, I: islandGpu.profile, swellHs: shoreU.swellHs, windHs: v ? 4 * Math.sqrt(v[0] + v[1] + v[2]) : 0, now: performance.now() }) : null;
      if (lipTracker) state.lip = lipTracker.update({ B: state.breakers, bake: shoreWaves.bake, shoreU, I: islandGpu.profile });
      if (rockTracker) state.rock = rockTracker.update({ B: state.breakers, bake: shoreWaves.bake, shoreU, I: islandGpu.profile, lip: state.lip, time: simTime });
    }
    // the chop card's swell line shows the swell that is drawn (metres, significant)
    if (window.__steep) window.__steep.swellHs = shoreU ? shoreU.swellHs : 0;
    const sun = globalThis.__oceanShadeSun;
    if (sun) {
      const prev = islandGpu._sun;
      if (!prev || Math.hypot(sun[0] - prev[0], sun[1] - prev[1], sun[2] - prev[2]) > 0.05) {
        islandGpu.updateShadow(sun);
        islandGpu._sun = [sun[0], sun[1], sun[2]];
      }
    }
    // Stockdon (2006) forcing, once: deep-water Hs of the swell and wind sea (no chop, shoaling or
    // cap) and the wind sea's peak period, both from the live retuned bands (gpuSurface.js).
    // With the swell on, its height is added (energies add) and the period is the two seas' mean
    // by energy: a long swell runs further up the sand than the wind sea alone.
    const H0w = state.stockdonH0 > 0 ? state.stockdonH0 : 0.4;
    const Tpw = state.windSeaTp > 0 ? state.windSeaTp : 5;
    const swHs = shoreU && shoreU.swellHs > 0 ? shoreU.swellHs : 0;
    const H0 = swHs > 0 ? Math.hypot(H0w, swHs) : H0w;
    const Tp = swHs > 0 ? (H0w * H0w * Tpw + swHs * swHs * shoreU.swellT) / (H0 * H0) : Tpw;
    if (state.gpu && state.gpu.A && !held && !pause.checked) {
      // Advance the same simulation step as the sea, in CFL-stable SSP-RK2 pieces (CFL 0.25).
      // cMax is the swash solver's own: still depth below dHi (6 m) plus the 0.45 D crest cap
      // and 3 m/s of flow, about 12.2 m/s. At dx ≈ 0.89 m a 0.018 s step is the limit, so a
      // 60 fps frame needs one; a long capture frame (dt capped at 0.05 s) needs three.
      // (#158) the frame's dt, already capped (and scaled by slow-mo): at timeScale 1 the same value the old
      // fixDt > 0 ? fixDt : max(0, min(cap, dt)) gave, since dt is that expression already
      const seaDt = dt;
      const cMax = islandGpu.cMax;
      const dtCfl = 0.25 * islandGpu.dx / cMax;
      const nCfl = Math.max(1, Math.ceil(seaDt / Math.max(dtCfl, 1e-4)));
      const asked = Number(params.get("swashsteps"));
      const nSub = Number.isFinite(asked) && asked > 0 ? Math.max(nCfl, Math.round(asked)) : nCfl;
      const sub = seaDt / nSub;
      globalThis.__swashCfl = { seaDt, dtCfl, nSub, sub, dx: islandGpu.dx, cMax };
      const dir = state.fx ? state.fx.dir : Math.PI / 2;
      for (let s = 0; s < nSub && sub > 0; s += 1) islandGpu.step(sub, state.gpu.A, state.gpu.fft.L, Math.cos(dir), Math.sin(dir), state.fx ? state.fx.speed : 12, H0, Tp, Tpw);
    }
    const shore = islandGpu.profile || useIsland(scenario.size, depth);
    const r2 = islandR2(shore, H0, Tp);
    globalThis.__swashCap = { r2, hs: H0, tp: Tp, dx: islandGpu.dx, n: islandGpu.nx, slope: shore.faceSlope };
    state.island = {
      shore: shoreU, shoreRow: islandGpu.shoreRow,
      on: 1, tex: islandGpu.texture(),
      cx: shore.cx, cz: shore.cz,
      ox: shore.mapOriginX, oz: shore.mapOriginZ,
      mapSpan: shore.mapSpan, mapN: shore.mapN, atlasH: islandGpu.atlasH || (shore.mapN + islandGpu.ny), atlasW: islandGpu.atlasW || shore.mapN, r2,
      dLo: shore.dLo, dHi: shore.dHi,
      sweN: islandGpu.nx, sweSpan: shore.span,
      sweOx: shore.cx - shore.span / 2, sweOz: shore.cz - shore.span / 2,
      hs: H0,
      Rbeach: shore.Rbeach, Rbank: shore.Rbank, peak: shore.peak,
    };
    globalThis.__islandGpu = islandGpu; islandGpu.probeArgs = { r2, hs: H0 };   // (probeArgs: for the flip tool's levels measure)
    if (state.gpu && state.gpu.A && state.gpu.fft) {
      islandProbePts.fill(0);
      if (pts0) islandProbePts.set(pts0.subarray(0, 32));
      const up = surface.uiPts;
      if (up) islandProbePts.set(up.subarray(0, 8), 32);
      islandProbe = islandGpu.probe(islandProbePts, state.gpu.A, state.gpu.fft.L, state.gpu.fft.N, r2, H0, simTime);
      // #131: the FLIP boxes: spawn, seed and drive them from this frame's sea, and take the lip off the stations they cover
      if (flipBoxes) flipBoxes.update({ lip: state.lip, simTime, paused: pause.checked, oceanTex: state.gpu.A, L: state.gpu.fft.L, N: state.gpu.fft.N, r2, hs: H0, I: islandGpu.profile, depth: islandGpu.depth });
      // The cross-section (key 3) plots the drawn height too: texels 20..83 of the surface's
      // probe readback (the FFT height along the line) are replaced by the island's section, the
      // same packing (4 heights a texel, + 1000 where breaking), the faded FFT + shore waves and the
      // solver's water as the sea draws them (islandGpu.section).
      const secLine = surface.uiSec;
      const isec = secLine && state.gpu.G ? islandGpu.section(secLine, state.gpu.A, state.gpu.G, state.gpu.fft.L, state.gpu.fft.N, r2, H0) : null;
      const pdS = state.probe && state.probe.data;
      if (isec && isec.ready && pdS && pdS.length >= 84 * 4) pdS.set(isec.data, 20 * 4);
      // __shoreParity(): the drawn height at 200 points round the island, the GPU's (the probe
      // shader) against the CPU's (shoreWaves.etaAt, islandGpu.drawnHeight). Worst differences, m.
      if (!globalThis.__shoreParity) globalThis.__shoreParity = () => {
        const g = globalThis.__oceanState.gpu, P = islandGpu.profile, st = globalThis.__oceanState.island;
        let worstEta = 0, worstY = 0, n = 0, layer = 0, swe = 0, seed = 12345;
        const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
        for (let set = 0; set < 10; set += 1) {
          const pts = new Float32Array(40);
          for (let k = 0; k < 20; k += 1) { const r = (0.9 * P.Rbeach + rnd() * (Math.min(1.25 * P.Rbank, 0.75 * P.size) - 0.9 * P.Rbeach)), a = rnd() * 2 * Math.PI; pts[k * 2] = P.cx + r * Math.cos(a); pts[k * 2 + 1] = P.cz + r * Math.sin(a); }
          const d = islandGpu.probeNow(pts, g.A, g.fft.L, g.fft.N, st.r2, st.hs);
          for (let k = 0; k < 20; k += 1) {
            const x = pts[k * 2], z = pts[k * 2 + 1], D = Math.max(0, -sandbarBed(x, z, islandGpu.depth, P));
            const eta = shoreWaves ? shoreWaves.etaAt(x, z, d[k * 4 + 2], D, P) : d[k * 4 + 2];
            const y = islandGpu.drawnHeight(x, z, eta, d[k * 4 + 3], st.r2, st.hs);
            worstEta = Math.max(worstEta, Math.abs(eta - d[k * 4 + 1])); worstY = Math.max(worstY, Math.abs(y - d[k * 4]));
            if (Math.abs(d[k * 4 + 1] - d[k * 4 + 2]) > 1e-4) layer += 1;
            if (d[k * 4 + 3] >= 0) swe += 1;
            n += 1;
          }
        }
        return { points: n, inShoreLayer: layer, onSolverGrid: swe, worstEta, worstY };
      };
    }
    if (params.get("shorestat") === "1" && (!islandGpu._mt || performance.now() > islandGpu._mt)) {
      islandGpu._mt = performance.now() + 2500;
      const g = state.gpu;
      if (g && g.A && g.fft) {
        try {
          const m = islandGpu.measures(g.A, g.fft.L, g.fft.N, Math.cos(state.fx ? state.fx.dir : 0), Math.sin(state.fx ? state.fx.dir : 0));
          globalThis.__shore = { runup: m.runup, r2Sim: m.r2Sim, r2Stockdon: m.r2, inland: m.inland, wetMax: m.wetMax, hs: H0, t: simTime, dx: islandGpu.dx, n: islandGpu.nx, az: m.az, leeInlandM: m.leeInlandM, windwardInlandM: m.windwardInlandM };
        } catch (err) { console.error(err); }
      }
    }
  }
  if ((!noDraw || pause.checked || (capT && capT.length && simTime >= capT[0] - 1e-6)) && !flipWait) view.draw(state, flags.checked);
  const fine = state.chopPatch && state.chopPatch.modes
    ? ` · Fine chop on its own ${state.chopPatch.size} m patch (${state.chopPatch.longest.toFixed(1)} to ${state.chopPatch.shortest.toFixed(1)} m waves): ${state.chopPatch.significantHeight.toFixed(2)} m`
    : "";
  const finer = state.finePatch && state.finePatch.modes
    ? ` · Finer chop on its own ${state.finePatch.size} m patch (${state.finePatch.longest.toFixed(2)} to ${state.finePatch.shortest.toFixed(2)} m waves): ${state.finePatch.significantHeight.toFixed(2)} m`
    : "";
  label("#bands", state.bands.map((band) => `${band.label}${band.spectrum === "elfouhaily" ? " (Elfouhaily)" : ""}: ${band.significantHeight.toFixed(2)} m`).join(" · ") + fine + finer);
  readout(state);
  label("#clock", `Sim time ${simTime.toFixed(2)} s${pause.checked ? " (paused)" : ""}`);
  label("#camera", `Camera height ${view.cameraHeight().toFixed(1)} m above the sea`);
  // v29.2 glass UI: the stats strip reads the latest state and held-frame count (read-only).
  window.__oceanState = state; if (held) window.__oceanHeld = (window.__oceanHeld || 0) + 1;
  if (perf) perf.record(now, t1 - t0, performance.now() - t0, { held: !!waitCard, simTime, lags: surface.takeLags ? surface.takeLags() : [], passTimes: surface.passTimes });
}

if (physicsNote) {
  const note = document.createElement("p");
  note.id = "physics-note";
  note.textContent = physicsNote;
  note.style.cssText = "color:#a33;font-weight:600";
  document.querySelector("#readout").before(note);
}

// ?parity=1: CPU-vs-GPU parity test on this page's context (tests only; see parity.js).
if (params.get("parity") === "1") {
  import("./physics/parity.js").then(({ runParity }) => runParity(view.gl, {
    speeds: (params.get("speeds") || "0,5,10,17.5,25").split(",").map(Number),
    seconds: Number(params.get("seconds") || 6),
    gust: params.get("gust") || "continuous",
  })).then((result) => {
    window.__parity = result;
    document.querySelector("#readout").textContent = result.summary;
  }, (error) => {
    window.__parity = { ok: false, error: String(error && error.stack || error) };
    document.querySelector("#readout").textContent = "parity failed: " + error;
  });
} else {
  requestAnimationFrame(frame);
}

// ?wind=17.5 sets the wind slider before the first step (for ?perf=1 runs from a shell).
if (params.get("wind") !== null && Number.isFinite(Number(params.get("wind")))) {
  const el = document.querySelector("#spd");
  el.value = String(Number(params.get("wind")));
  el.dispatchEvent(new Event("input", { bubbles: true }));
}
if (params.get("age") !== null && ageInput && Number.isFinite(Number(params.get("age")))) ageInput.value = String(Number(params.get("age")));
if (params.get("cur") !== null && curInput && Number.isFinite(Number(params.get("cur")))) curInput.value = String(Number(params.get("cur")));
if (params.get("chop") !== null && Number.isFinite(Number(params.get("chop")))) {
  chopOverride = true;
  chopInput.value = String(Number(params.get("chop")));
}

// #158 (temporary, ?flip=1 only) the FLIP debug rows in the settings panel, after the Pause row, made here so the page without
// ?flip=1 has the same DOM: "Slow-mo (test)" at load; "Show FLIP box", "Show FLIP particles", "Jump to FLIP" once FLIP is up.
function flipDebugPanel() {
  const pauseRow = document.querySelector('label.srow[for="pause"]');
  if (!pauseRow) return null;
  let anchor = pauseRow;
  const put = (el) => { anchor.after(el); anchor = el; };
  const wrap = document.createElement("div"); wrap.id = "flipdbg"; wrap.style.cssText = "display:flex;flex-direction:column;gap:8px";
  wrap.innerHTML = `<div class="srow"><label class="lbl" for="fliptime">Slow-mo (test)</label><span id="fliptime-val" class="val mono">1.00x</span></div>` +
    `<input id="fliptime" type="range" min="0.1" max="1" step="0.05" aria-label="Slow motion (temporary test), fraction of real time">`;
  put(wrap);
  const tIn = wrap.querySelector("#fliptime"), tVal = wrap.querySelector("#fliptime-val");
  const showT = () => { tVal.textContent = `${timeScale.toFixed(2)}x`; tIn.style.setProperty("--p", ((Number(tIn.value) - 0.1) / 0.9) * 100 + "%"); };
  tIn.value = String(timeScale); showT();
  tIn.addEventListener("input", () => {
    const v = Number(tIn.value);
    timeScale = Number.isFinite(v) ? Math.min(1, Math.max(0.1, v)) : 1;
    globalThis.__oceanTimeScale = timeScale; showT();
  });
  return {
    flipUp(fb) {
      const dbg = fb && fb.debug;
      if (!dbg) return;
      const row = (id, text, get, set) => {
        const l = document.createElement("label"); l.className = "srow"; l.htmlFor = id;
        l.innerHTML = `<span class="lbl">${text}</span><input id="${id}" class="sw" type="checkbox" role="switch">`;
        const cb = l.querySelector("input"); cb.checked = get();
        cb.addEventListener("change", () => set(cb.checked));
        anchor.after(l); anchor = l; return cb;
      };
      row("flipshowbox", "Show FLIP box", () => dbg.box, (v) => { dbg.box = v; });
      row("flipshowpart", "Show FLIP particles", () => dbg.part, (v) => { dbg.part = v; });
      const jr = document.createElement("div"); jr.className = "srow";
      jr.innerHTML = `<span id="flipwhere" class="val mono"></span><button id="flipjump" type="button" style="border:0;background:transparent;color:var(--accent);font:500 11px/14px var(--ui);letter-spacing:0.10em;text-transform:uppercase;cursor:pointer;padding:0">Jump to FLIP</button>`;
      anchor.after(jr); anchor = jr;
      const where = jr.querySelector("#flipwhere"), btn = jr.querySelector("#flipjump");
      btn.addEventListener("click", (e) => { e.stopPropagation(); if (!dbg.jump()) where.textContent = "no FLIP box yet"; });
      const WORDS = { none: "", on: "", behind: "FLIP box: behind you", left: "FLIP box: off-screen, left", right: "FLIP box: off-screen, right", above: "FLIP box: off-screen, up", below: "FLIP box: off-screen, down" };
      setInterval(() => { const t = WORDS[dbg.where] ?? ""; if (where.textContent !== t && !(t === "" && where.textContent === "no FLIP box yet" && dbg.where === "none")) where.textContent = t; }, 250);
    },
  };
}
