# NOTES-dbg: FLIP box / particles view and a temporary slow-mo slider (#158)

Branch v016-flip-debug, worktree os-wt-v016d, from e5be551. Local commits only.

## Plan
Everything below only under `?flip=1`; every switch off / 1.0 by default.

1. **`src/flip/flipBoxes.js`**
   - **Box outline (`?flipshowbox=1`).** A small GL line program (its own VAO and buffer; no texture, nothing on the sea
     shader). Each frame it is filled on the CPU from the stretches.
     - Every live box: the cuboid from the floor `y0` to the lid `y0 + ny h`, at the box's shifted x range
       (`shift h .. (shift + nx) h`, z `0 .. W`), plus its footprint on the sea plane (y 0).
     - Planned boxes: the footprint only, in a second colour.
     - Drawn twice: a faint pass without depth test (so lines under the water still show), then a bright pass with
       depth test. Amber for live, cyan for planned.
   - **Particles (`?flipshowpart=1`).** A new path beside `flipview` (which stays as it is):
     - a tiny WGSL gather kernel copies an even stride sample of `partA` (at most `?flipshowpartcap=` 120000) into a
       small buffer;
     - that buffer is read back every `?flipshowpartevery=` 2nd snap, one read in flight;
     - it goes into its own GL buffer and is drawn with partProg (same colours) after the spray.
     - partProg gets a `uSz` uniform (min and max point size); flipview keeps 1.5 / 14. The new view uses a
       larger minimum (`?flipshowpartpx=` 2.5).
     - Dots are drawn over the picture (depth test off: most particles are under the sheet). `?flipshowpartdepth=1`
       depth-tests them instead.
     - Nothing is read while the switch is off.
   - **Live API.** `api.debug.box` / `api.debug.part` get/set, and `__flip.debug` for the tools.
   - **Slow-mo in `advance`.** It reads `globalThis.__oceanTimeScale`.
2. **`src/main.js`**
   - `?fliptime=` (only with `?flip=1`, clamped 0.1..1) gives `timeScale`. The single dt source becomes
     `dt = (fixDt > 0 ? fixDt : max(0, min(cap, wall))) * timeScale`. At 1 this is today's expression exactly (x * 1).
   - `seaDt` = `dt` (today it re-applies the same cap to an already capped dt, so it is identical).
   - ~~Rows after the old panel's Pause row~~: that panel is hidden (v23.css `#panel, #strip { display: none }`), so
     the controls moved to the v23 HUD (log 3).
   - The page without `?flip=1` adds nothing.
3. Part 5 if cheap: a "Jump to FLIP" button (the `flipcam=barrel` pose factored into a function) and an off-screen label.

## Wall-clock audit (for slow-mo)
Every reader of `dt` / `simTime` follows the scaled clock:
- `surface.step(simTime, dt)` (FFT sea; the wind's gusts are `gustFactor(simTime)`);
- the swash solver (`seaDt = dt`);
- `boat.step(dt)` and `updateShipFx(dt)`; the ripples (`simTime`);
- shoreWaves (`simTime`), the break and lip trackers (the sea's state);
- FLIP (`f.simTime`). Its plan's `frameDt` low-pass sees the smaller sea step, which only changes the logged cost
  estimate: the one box's size (`flipone`, default) does not read it.

Wall time left as it is, since none of it is sim state:
- camera moves (view.js free / boat / glide / ease);
- UI timers (core.js `ui.dt`, buoy drag, arrow / solar / seastate sampling, hud auto-quality fps);
- `breakers.update` `now` (a 250 ms recompute throttle);
- shoreWaves bake mix (300 ms), the sun lens fade, sky cloud drift `uT`, underwater shaft / particulate animation
  `t`, the ripple bed's 8 s ease after a slider move;
- FLIP's `busy()` 4 s guard;
- `?perf` / light timing.

Clouds and underwater motes keep drifting at real speed under slow-mo; they are visual only.

## Decisions (conservative default; alternative behind a switch)
1. **Slow-mo substeps (`?fliptimeacc=`, default 0.75).**
   - FLIP_ALPHA is 0.95, so each substep adds 5 % PIC damping.
   - At 0.1x a frame owes ~0.004 s, and the old rule (step whenever over CATCH 0.002 s) would take about 5x as many
     substeps per sim second as at 1x: a more viscous wave in slow-mo.
   - Under slow-mo (and not paused), a stretch now waits until it owes 0.75 of its CFL step. The box then trails the
     sea by under one CFL step (about 0.01-0.02 s sim).
   - At 1x the rule is CATCH, exactly as before.
   - `?fliptimeacc=0` takes a step every frame (lag ~0).
2. **Particles drawn over everything (depth test off).** Most particles are under the drawn sheet, so depth-tested
   dots would show only the spray. `?flipshowpartdepth=1` depth-tests them.
3. **`?fixdt` is scaled by slow-mo too**, so the tools' fixed-step runs can be taken in slow-mo. At 1 it is fixdt
   exactly.
4. **Box outline drawn twice.** A 40 % pass through everything (under-water edges show), then a full pass with depth
   test.

## Log
1. Plan written; parts 1-4 and part 5 (Jump to FLIP, off-screen note) built.
   - flipBoxes.js:
     - DBG switches, `debug` API (also `__flip.debug`), line program, GPU gather + readback (`showRead`);
     - `uSz` on partProg (`flipview` keeps 1.5 / 14);
     - `barrelCam()` factored out of the flipcam=barrel spawn code (same expressions), `jumpCam()`;
     - the slow-mo accumulator in `advance`.
   - main.js:
     - `timeScale` at the dt source; `seaDt = dt`;
     - `flipDebugPanel()`: rows after Pause.
   - `node --check` clean on both.
2. **Runtime checks blocked.** The first headless Chrome run (flip-live-shots `--mode watch`, port 4693) was refused by
   the session's permission classifier, so no browser gate has been run yet. Nothing has been measured; see DONE-dbg.md.
3. **The old `#panel` is hidden; controls moved to the v23 HUD** (owner's first run, msg1).
   - f9bd7b7 loaded with 0 console errors with flipshowbox=1&flipshowpart=1 and FLIP ran, but the rows were in the old
     `#panel`, which v23.css hides. Michael could not see them.
   - hud.js, behind `?flip=1` only:
     - a "FLIP test" group (a GROUPS entry after Boat) with its `#hg-flip` panel and back row, so the generic group
       wiring gives open/close, Esc, focus and aria;
     - rows:
       - "Show FLIP box" (`#hr-flipbox`) and "Show FLIP particles" (`#hr-flippart`): `row()` switches, role=switch,
         aria-checked;
       - "Slow-mo (test)" (`#hr-fliptime`): `slideRowHtml` + `slideRow`, the Detail distance slider's drag and keys;
         0.05 a step, Shift 0.25, 12 px a step; "1.00x";
       - "Jump to FLIP" (`#hr-flipjump`, role=button);
       - a status row (`#hr-flipwhere`, role=status): "FLIP starting", "FLIP off: <reason>", "FLIP box: on screen /
         off-screen, left / ...", "No FLIP box yet";
     - the group row's summary: off / box / dots / box + dots, plus " · 0.25x" under slow-mo;
     - before FLIP is up, the box, particle and jump rows show the URL's start state, greyed (aria-disabled). The
       slider works from load;
     - synced every 250 ms.
   - Without `?flip=1`, GROUPS is the same array, and the template's insertion is an empty string at the end of the
     Boat panel's closing line, so the HUD markup is unchanged.
   - main.js: the old `#panel` rows (`flipDebugPanel`) are removed. `globalThis.__flipDbg` (`timeScale`,
     `setTimeScale`, `debug`) is set at load with `?flip=1`. The flipBoxes `debug` API is unchanged.
   - `node --check` clean on main.js, hud.js and flipBoxes.js. The browser gates and frames are run by the owner
     (servers: 4693 this tree, 4694 `_ab_before`); `_ab_before` stays until told.
4. **Round 2 polish (msg2; the owner's runs of db02803).**
   - Results: 0 console errors, fps and sim rate fine, slow-mo 0.25x at 20 fps with sim rate 0.25. The box and dots
     sit on the curl, but from the default orbit camera the box is not in view.
   - **Outline (flipBoxes.js).** Each edge is now a screen-space quad (6 vertices; the vertex stage widens it in
     pixels and cuts an end that is behind the eye back to the near side).
     - It is `?flipshowboxpx=` 3 CSS px wide, scaled from CSS px to the drawing's own pixels (viewport width over
       canvas clientWidth), so it is 3 px on a retina screen too.
     - Brighter colours: amber (1, 0.78, 0) live, cyan (0, 0.95, 1) planned.
     - Passes:
       - the faint pass through everything, kept (alpha 0.45);
       - a dark halo 2 px wider at 0.55, depth-tested, so amber reads on white foam;
       - the line itself, depth-tested.
     - No texture or sampler.
   - **Where the box is.** `debug.where` now works with either overlay on (box or particles), not only the box.
   - **Off-screen plate (hud.js, `?flip=1` only, made in JS).** `#hud-flipnote`, a HUD `plate` just above the camera
     dock (bottom 64 px, centred).
     - It shows while an overlay is on and the box is off screen: "FLIP box: off-screen, left · Jump", where Jump
       calls the existing jump.
     - With no box yet it says "FLIP waiting for a curl".
     - It is hidden when the box is in view, with both overlays off, before FLIP is up, and in clean view.
   - The "FLIP test" row's summary gets the direction too (e.g. "box · left").
   - Item 3 (a wider Jump pose) skipped as told: the barrel pose is unchanged.
   - `node --check` clean.
5. **Round 3: why Michael "can't see the FLIP waves" (owner's runs of e4e473c).**
   - Finding: `pickSpawn` only takes an armed crest that is within 250 m of the eye and inside the current camera's
     view (|ndc| <= 1.15). It returns nothing at all without a camera (`__oceanView` vp / eye).
   - From the default orbit camera no box ever spawns. The owner proved it: same run, camera left alone, 0 boxes and
     `crossedWithoutBox` for every crest; with the camera on the break a box spawns.
   - The proof tools always park the camera on the strongest station first, which Michael's page never does, so the
     overlays had nothing to show unless he flew to a breaking crest.
   - **`?flipanywhere=1` (off by default; `__flip.debug.anywhere`, live).** pickSpawn skips:
     - the 250 m test;
     - the view test;
     - the no-camera early return (the priority then uses a distance of 100).
   - Everything else in spawn planning is unchanged: budget, LEAD, armed, the largest-breaker rule, the stretch layout
     and its window nearest the camera. Without a camera, layout's `camZ` was already 0, the picked station's own
     place. A change applies to the next crest picked.
   - HUD "FLIP test" group: a switch row "FLIP anywhere (test)" (`#hr-flipany`, the same `row()` style), showing the
     URL state at load (greyed until FLIP is up); " · anywhere" in the group's summary.
   - Off-screen plate with an overlay on and no box yet:
     - anywhere off: "FLIP waits for a curl in view – turn on FLIP anywhere or fly to the break";
     - anywhere on: "FLIP waiting for the next curl".
   - `node --check` clean.
6. The owner's final gates are in DONE-dbg.md:
   - 0 console errors;
   - sim rate 0.99 at 1.0 with both views on;
   - about 10 fps with FLIP on, flagged under 12 (the same as the e5be551 baseline);
   - about 20 fps at fliptime 0.25;
   - flipanywhere proved from the default orbit camera.

   Jump to FLIP can miss once the box has moved. `_ab_before` deleted (never tracked).
