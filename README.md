# Ocean Simulator

**[Open Ocean Simulator](https://kammerjager7777.github.io/ocean-simulator/)** — that is the main way to try it. It runs in the browser. A WebGL2-capable browser is needed for the GPU sea.

This is a real-time, physically based ocean you can steer: wind, sea age, swell, depth, and time of day, with the surface, foam, light, and (optionally) an island all updating together. There is no game engine and no build step. The sea is computed and drawn with WebGL2 and plain JavaScript.

The published site is served from the `main` branch, which carries version 0.14.0 alpha. See [Versions](#versions) for what changed in each release and [Status](#status) for where work lives.

## Features

- A spectral ocean on a periodic tile (default 250 m across, 40 m deep) whose size, depth, wind, sea age, current, and water clarity you can change
- Wind-sea and swell as separate things: a young sea is mostly short steep chop; an old sea carries longer swell. Named presets cover calm, trade winds, groundswell, and storm
- Foam that appears where the surface folds or shoals, then fades and drifts
- A time-of-day sky, sun glitter, floor caustics, and god rays in the volume
- An underwater view, including Snell's window, when the camera goes under the surface
- An optional island — reef, beach, or rocky — with its own bathymetry, shoreline, and swash. Off by default; turn it on with `?island=1`
- A boat that rides the surface (a sailing ship by default, or an 8 m sloop). Deck, chase, orbit, and beach-walk cameras
- Photo mode (hide the UI, save a PNG, optional slow orbit, a free camera that can go under the sea), saved scenes, and copy-link URLs
- A stats strip with frame time, significant wave height (Hs), peak period and wavelength, sea state, and foam cover

## How it works

### Wave spectrum and GPU FFT

The default path is a spectral sea on the GPU (`src/physics/fftSea.js`, driven by `src/physics/gpuSurface.js`). One tile of side *L* (the Size control, 100–1000 m) is sampled on an *N*×*N* grid, *N* = 256. Each lattice wave keeps a phase, advanced by *ω* Δ*t* each step, and takes its amplitude from the spectrum so that a change in wind, depth, or size retunes the sea instead of popping a new one.

Waves longer than the tile can honestly hold (roughly a quarter of *L*) stay as explicit components (`src/physics/band.js`). They are not periodic, which also hides the tile repeat. After the inverse FFT, the card holds height, slope, and Jacobian squeeze terms used for shading, breaking, and foam.

If the GPU path cannot run, or if you pass `?physics=cpu`, the older CPU surface (`src/physics/surface.js`) is used instead. WebGL2 is required for the GPU sea; WebGL 1 can still draw the CPU path.

### Wind and sea age

The wind-sea spectrum is JONSWAP, going over to a Pierson–Moskowitz shape when the sea is fully developed (age 1). Peak frequency uses the U19.5 scaling *ω*<sub>p</sub> = 0.877 *g* / (1.026 *U*<sub>10</sub>), then stretches with sea age. At the default age 0.28, the peak enhancement is *γ* = 3.3. Fetch and duration labels on the sea-state card follow that peak.

The default scene is 12 m/s wind at age 0.28 on a 250 m, 40 m-deep tile. In deep water that calibration is within about half a percent of the JONSWAP significant height at the implied fetch (Hs ≈ 1.65 m at 12 m/s). Wind goes up to 30 m/s. In a high storm with the island off, the tile can automatically widen to 1000 m so the peak wave fits; a size you set yourself is left alone.

### Swell and chop

The spectrum is split into three bands (`src/physics/scenario.js`):

- **Swell** — long, narrower-spread waves
- **Wind sea** — the mid-frequency sea from the local wind
- **Chop** — shorter wind chop, using the Elfouhaily et al. (1997) unified spectrum, matched to Pierson–Moskowitz at the band’s lower edge so the join is smooth

The big grid cuts off at 2.4 cells per shortest wave. Shorter chop is carried by two shading patches on the same spectrum: a 56 m patch at 128 samples, then a 13.5 m patch down to about 0.25 m. In light air those patches also hold the sub-grid energy from the longer bands, so Hs does not collapse to zero.

A separate, user-steerable swell (height, period, direction, spread) can be added as long explicit waves in open water. With the island on, the shore layer already draws that swell, so it is not added twice. Choppiness is derived from local wind, current, and depth, and can be overridden by hand. A “chop card” under the wave explains the wind-sea / swell mix.

### Foam lifecycle

Breaking is diagnosed from steepness and, in the shallows, depth limits (a McCowan breaker index on a single wave, and a depth-limited Hs/*d* of about 0.55 for a random sea). Foam coverage is a texture on the foam grid, in the spirit of Tessendorf’s 2020 coverage method: it is seeded where the surface folds (the Jacobian’s minimum eigenvalue, Tessendorf 2004) or where a breaker is flagged, then fades — the scenario default is two seconds — and drifts with wind and Stokes drift. Whitecap cover is compared against the Monahan & O’Muircheartaigh (1980) relation. A lace texture (`assets/foam-lace.png`) is used for the look of the foam, not as the physics.

### Lighting and sky

Time of day is a sun path and a small set of sky palettes (dawn, noon, dusk, night) in `src/ui/v23/sky.js` and `solar.js`. The sea shader in `src/render/view.js` and `src/render/light.js` handles reflection, glitter, and roughness. Residual high-frequency slope that the grid does not resolve is taken from Cox and Munk (1954) mean-square slope. Underwater, light is focused by the live surface into a caustic net on the bed; god-ray shafts in the volume are marched from that same field so the sheets in the water land on the floor’s own lines (`src/render/godRays.js`, `shaftVol.js`).

### Island, shoreline, and swash

`?island=1` builds a shallow-water island (`src/physics/island.js`, `islandGpu.js`). Types are reef (default), beach, and rocky (`?islandtype=`). Each has its own bathymetry — a beach uses a Dean-type shoreface. Shore waves and swash are a separate layer (`shoreWaves.js`, with a baked field from `shoreBake.js`). Long waves are turned by the island bathymetry, and swash and breaking in the shallows are not left to the open-ocean FFT tile alone. Tide is an island-only control.

### Underwater optics and god rays

When the camera is under the surface, `src/render/underwater.js` draws the water volume: fog that depends on clarity (a Secchi depth, default about 22 m), Snell's window, and a little marine snow. God rays are visible in that volume and are meant to line up with the bed caustics. This is still being tuned: from above, shafts can read too strongly, and from below they can look more solid than scattered light.

Water clarity is the Secchi depth on the Clarity control (about 3–40 m).

### Photo mode, cameras, and boats

The orbit camera is the default. A dock and keys 1–5 pick Orbit, Fit, Boat deck, Boat chase, and (with the island on) a beach walk; C cycles those views, and the switch glides rather than cutting. In photo mode the chrome hides, you can save a PNG of the canvas, run a slow orbit, or fly a free camera (including under the sea).

The default boat is a glTF sailing ship (`assets/ship.glb`, loaded by `src/render/glb.js`). `?boat=sloop` (or `?boat=old`) selects the earlier 8 m sloop. Buoyancy samples the live surface so the hull heaves and tilts with the waves; the coupling is still being improved (the hull can lag the waves or hang in the air).

### UI and HUD

The left menu is grouped into View, Island, Ocean, Boat, and Info. The sea-state instruments (wind, age, chop, swell, water) sit on the sea. Layers you can toggle include the wind arrow, a buoy, a wave cross-section, ripple touch, sky and time, and the tile handles. The stats strip reports FPS, Hs, peak period and wavelength, depth, band heights, breaking, and foam cover. Keyboard shortcuts are listed under Info; Space pauses the sea.

## Architecture

```mermaid
flowchart TB
  subgraph input [Input]
    UI[Controls, presets, share URL]
  end
  subgraph physics [GPU physics]
    Spec[Spectrum: JONSWAP / PM / Elfouhaily]
    FFT[FFT lattice + explicit long waves]
    Patches[Chop and fine ripple patches]
    Foam[Jacobian, break test, foam coverage]
    Shore[Island bathymetry, shore waves, swash]
  end
  subgraph render [Render]
    Sea[Sea shader: shading, foam, glitter]
    Light[Sky, sun, caustics, god rays]
    UW[Underwater: fog, Snell's window]
    Boat[Boat mesh and probes]
  end
  UI --> Spec
  Spec --> FFT
  Spec --> Patches
  FFT --> Foam
  Patches --> Foam
  Foam --> Sea
  Shore --> Sea
  Light --> Sea
  Sea --> Canvas[WebGL2 canvas]
  UW --> Canvas
  Boat --> Canvas
```

Everything boots from `index.html`: a full-viewport canvas, the control panel, the stats strip, and three ES modules.

| Path | Role |
|---|---|
| `index.html` | Page shell, default control values, cache-buster (`?v=34.33`) |
| `src/main.js` | Frame loop: reads controls, steps physics, submits a frame |
| `src/physics/spectrum.js` | JONSWAP, Pierson–Moskowitz, Elfouhaily |
| `src/physics/scenario.js` | Default scene and the three frequency bands |
| `src/physics/fftSea.js` | GPU FFT tile, phases, inverse transform |
| `src/physics/gpuSurface.js` | GPU physics driver: patches, foam, probes |
| `src/physics/band.js` | Explicit long-wave components |
| `src/physics/chopPatch.js`, `gpuPatch.js` | Ripple patches |
| `src/physics/surface.js` | CPU physics fallback |
| `src/physics/island.js`, `islandGpu.js` | Island types and GPU island work |
| `src/physics/shoreWaves.js`, `shoreBake.js` | Shoreline, swash, open-ocean swell |
| `src/physics/boat.js` | Buoyancy and boat pose |
| `src/physics/wind.js`, `steepness.js`, `roughness.js` | Wind, chop, Cox–Munk residual slope |
| `src/physics/selfcheck.js`, `parity.js` | Internal checks |
| `src/render/view.js` | WebGL context, camera, sea shader |
| `src/render/light.js`, `godRays.js`, `shaftVol.js`, `underwater.js` | Light, shafts, underwater |
| `src/render/fftView.js`, `seabed.js`, `depth.js` | Mesh, bed, reversed-Z depth |
| `src/render/boatView.js`, `glb.js` | Boat drawing and glTF load |
| `src/ui/v23/` | HUD, sea-state instruments, sky, share links, photo mode |
| `src/ui/ui.js`, `onsea.js` | Panel wiring and on-sea widgets |
| `assets/foam-lace.png`, `assets/ship.glb` | Foam texture and the default ship |
| `tools/` | Optional Node harnesses for tests and budgets; not required to run |

## Tech stack

- Plain JavaScript ES modules and WebGL2 (GLSL ES 3.00 as shader strings). There is no framework, bundler, or npm package required to run it.
- One glTF mesh and one PNG texture. Fonts used by the HUD live under `src/ui/v23/fonts/`.
- GitHub Pages serves the site from `main` (`.nojekyll` is in the repo so paths work as static files).

## Run locally

No build step and no extra dependencies. The page uses ES modules, so it needs to be served over HTTP — opening `index.html` as a file will not work.

```bash
git clone https://github.com/kammerjager7777/ocean-simulator.git
cd ocean-simulator
python3 -m http.server 4173
```

Then open http://127.0.0.1:4173/. Any other static file server is fine.

A clone of `main` today is the last published build, not the 34.33 tree described above. To run this tree, clone with `-b v32-photo` instead.

## URL flags

These are the flags the page itself uses for a scene. A **Copy link** or saved scene writes a compact `s=` blob plus the extra flags it needs. Values you can also set directly:

| Flag | What it does |
|---|---|
| `?island=1` | Build the island. Without this flag the shallow-water island is not created |
| `?islandtype=reef` / `beach` / `rocky` | Island type. Reef is the default and is omitted from share links |
| `?cam=deck` / `chase` / `beach` / `boat` | Camera. Orbit is the default and is omitted |
| `?preset=calm` / `trade` / `groundswell` / `storm` | Named sea-state preset |
| `?wind=`, `?age=`, `?chop=`, `?cur=`, `?clarity=`, `?tide=` | Control values (units as on the instruments: m/s, age 0–1.3, Secchi m, tide m) |
| `?size=`, `?depth=` | Tile size (100–1000 m) and requested depth (m). These are read, then removed from the address so they do not go stale |
| `?swell=`, `?swellH=`, `?swellT=`, `?swelldir=`, `?swellspread=` | User swell (on/off, height m, period s, direction, spread) |
| `?lod=` | Detail distance. `1` is the default and is omitted |
| `?boat=sloop` | Use the 8 m sloop instead of the sailing ship (`old` is accepted too) |
| `?layers=all` / `none` / `wind,tod,…` | Layer visibility for a session (not written back to saved settings) |
| `?tod=` | Time of day, minutes from midnight (clamped 300–1260; default 660) |
| `?ui=0` | Hide the UI |
| `?physics=cpu` | Force the CPU physics fallback |
| `?s=` | Versioned share payload (written by Copy link) |

A number of other `?…=` flags exist only for A/B comparisons and debugging during development. They are not a supported interface.

## Physics references

Only models that appear in the code or in the calibration notes:

- JONSWAP wind-sea spectrum, with a Pierson–Moskowitz fully developed limit (age 1; *α* = 0.0081, *γ* = 1)
- Elfouhaily, T., B. Chapron, K. Katsaros, and D. Vandemark, 1997, *J. Geophys. Res.*, 102, 15781 — unified directional spectrum, used for the chop band
- Cox, C., and W. Munk, 1954 — mean-square slope from sun glitter, for unresolved roughness
- Tessendorf, J., 2004 — Jacobian eigenvalue as the onset of folding; Tessendorf, 2020, Algorithm 1 — foam coverage
- Monahan, E. C., and I. O’Muircheartaigh, 1980 — whitecap cover
- McCowan breaker index, and Thornton & Guza / Nelson depth-limited Hs/*d* ≈ 0.55, for breaking in the shallows
- Finite-depth dispersion and shoaling on the lattice and the explicit waves
- Stokes drift, as part of foam advection
- Cox–Munk is also the namesake of the residual slope in `src/physics/roughness.js`

The Hs / *T*<sub>p</sub> calibration against JONSWAP and Pierson–Moskowitz at age 0.28 and age 1 is tabulated in the 34.31 wave-size notes.

## Versions

Versioning reset in Dec 2026: 0.9.0 alpha follows 34.38. Semantic versioning from here on.

0.9.1: shoreline fixes (#87).

0.9.2: sky follow while scrubbing, glitter aimed at the sun or moon, lens sun with soft rays (#88-#90, #93), settings cleanup (#91), boat self-shadow (#92).

0.10.0: shallows that show their sand (#94), surf foam born from each breaking wave (#95, #96), waterline lace and beach swash run-up (#97), the swell wrapping into the lee (#98), a deeper beach shelf, top-down island performance.

0.11.0: back-wash that drains to the still line and a wind sea run up by its period (#101), a clear Snell window with the real sky and a lit hull under water (#99), shore foam without lattice blocks or flecks on dry sand (#100), sun follow as View > Automatic, off by default (#102), boat cameras dragging the other way (#103), detail distance to 6x (#104), a Weather card with presets, cloud okta and a continuous storm (#105), the island-off depth drawn true and capped at 300 m (#106).

0.11.1: the sea under water the colour it is from above (#107), a see-through Snell window with the sky, clouds and the ship above the water (#108), the right-hand cards and Stats in Layers, no Solo, a tidier menu (#109), shore foam as white as the whitecaps (#110), a dashed ghost while dragging the seabed depth (#111).

0.14.0: FLIP breaking waves, opt-in with `?flip=1` on an island (a particle-water box at each breaking crest: the lip, the barrel and the splash), with lace foam on its broken water by default (`?foam=0` the old look, `?foamtail=1` a long tail) (#131, #161); on the beach a 4 m default swell, a 4 m swell cap and a gentler seabed to the sandbar; and the 0.13.1 shore fixes below (#139-#141). FLIP debug views (box, particles, FLIP anywhere, slow-mo) show with `?fliptest=1` (#158).

0.13.1: the island shore holds still and the rock bench runs free, on top of 0.13.0:
- the land is a static mesh on the bed and the sea is water only, one swash read for its shape and colour; `?land=old` brings back the 0.13.0 shore (#139).
- no hexagon hole at the island centre: atan(0, 0) there went NaN (#140).
- the rock bench runs free and the cliff reflects the bores, no clamp to 0.45 of the depth (#141).

Run-up on the beach and the cliff is unchanged, by choice. The land mesh costs roughly 10-15 % FPS.

0.13.0 under it: rock impacts: bores across the bench of a rocky island, bursts of spray and mist where they hit the cliff, run-up on the face, overtopping, backwash and foam (#129); the island floor grid kept under the wet beach, coral drawn past the floor gate and a gate with hysteresis (#130); on top of 0.12.1's curling and crashing breakers, a lip that throws over into a barrel (#66, #112-#114, #119-#122, #126, #127), sand and rock photo detail (#116), procedural coral (#117), a new galleon (#118) and the 0.11.1 underwater and menu fixes.

## Status

The live site at [kammerjager7777.github.io/ocean-simulator](https://kammerjager7777.github.io/ocean-simulator/) is GitHub Pages from `main`, which carries 0.14.0 alpha (December 2026): everything described here plus the island, photo mode, sailing ship, god-ray and underwater work, the JONSWAP calibration, the 0.9-0.13 shore and surf work, and opt-in FLIP breaking waves (`?island=1&flip=1`). The section on how it works was written for build 34.33 and still holds for the core sea.

Older published snapshots are tagged (`v27.2`, `v29.1`, `v29.2`). Active work is tracked on the [project board](https://github.com/users/kammerjager7777/projects/1).
