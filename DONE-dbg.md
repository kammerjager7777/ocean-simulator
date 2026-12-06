# DONE-dbg: FLIP box / particles view, slow-mo slider, and flipanywhere (#158)

Branch `v016-flip-debug`, worktree `os-wt-v016d`, from e5be551.
Code: f9bd7b7 (views + slow-mo), db02803 (v23 HUD group), e4e473c (thicker outline + off-screen plate), a000c0b (`?flipanywhere=1`).
This note is a follow-up commit on top of a000c0b. Local only: no push, no merge to main.
Issue #158, board project 1, left in Doing.

## What is in the page
All of it only with `?flip=1`. With FLIP off, and with the new switches at their defaults, the page matches e5be551 (no-flip: same 90 requests, same 856 elements except transient `faded`/`ui-idle` classes on `#panel`/`#strip`/`body`).

### Controls (v23 HUD, left column)
A new top-level group **FLIP test** appears between Boat and Info.
- **Show FLIP box** (`#hr-flipbox`) — live switch, start from `?flipshowbox=1`
- **Show FLIP particles** (`#hr-flippart`) — live switch, start from `?flipshowpart=1`
- **FLIP anywhere (test)** (`#hr-flipany`) — live switch, start from `?flipanywhere=1`, off by default
- **Slow-mo (test)** (`#hr-fliptime`) — slider 0.1–1.0, step 0.05 (Shift 0.25), readout `1.00x`, start from `?fliptime=`
- **Jump to FLIP** (`#hr-flipjump`) — barrel pose of the live box
- Status row: on screen / off-screen direction / waiting hint
- Group summary: off / box / dots / box + dots, plus `· 0.25x` and `· anywhere` when used

An always-visible plate `#hud-flipnote` sits just above the bottom camera dock when an overlay is on and the box is off-screen, with a Jump control. With no box yet and anywhere off it says: "FLIP waits for a curl in view – turn on FLIP anywhere or fly to the break".

### URL switches (all require `?flip=1`)
| switch | default | what it does |
|---|---|---|
| `flipshowbox=1` | off | amber (live) / cyan (planned) wireframe of each box, floor to lid, 3 CSS px with a dark halo |
| `flipshowpart=1` | off | FLIP particles as dots over the normal picture (cap `flipshowpartcap=120000`, every `flipshowpartevery=` 2nd snap). Colour: speed blue→white, landed yellow, spray white. `flipshowpartdepth=1` depth-tests them (default is over the sheet). `flipshowpartpx=` min size 2.5 |
| `fliptime=0.25` | 1.0 | scales the single dt source for the whole scene (FFT, tracker, swash, boat, FLIP). Range 0.1–1. `fliptimeacc=` (0.75) is how much of a CFL step a stretch waits for under slow-mo; 0 = step every frame. At 1.0, dt is identical to e5be551 |
| `flipanywhere=1` | off | spawn a box on any breaking curl, not only within 250 m and in the camera frustum |

## Why `flipanywhere` exists
`pickSpawn` only took an armed crest within 250 m of the eye and inside the view (`|ndc| <= 1.15`). From Michael's default orbit camera no box ever spawned (proved: camera left alone, 0 boxes, `crossedWithoutBox` for every crest; with the camera on the break a box spawns). The proof tools always parked the camera on the strongest station first, which hid this. With `flipanywhere=1` a box appears from the default orbit by about 5.3 s (gold patch on the island, visible in `default-any-beforejump.png`).

## Gates (owner-run; Opus's session cannot launch Chrome)
Quiet GPU unless noted. Another FLIP job (t110) was on the mini at times; fps reps below were 0% other-browser CPU (quiet).

**Console:** 0 errors in: box on, particles on, both on, slow-mo 0.25, slow-mo 0.1, flipanywhere on, samplercheck on/off, no-flip page.

**Samplercheck:** 0 ERROR lines with both overlays on and with FLIP off (sea program stays on its usual units; no new sampler on the sea shader). `uFlipH` stays on the existing binding.

**Picture, switches off:** no-flip DOM structure and request set match e5be551. Defaults (both views off, fliptime 1) keep the same look; fps of the new tree at defaults matches the e5be551 baseline within run noise (see below).

**fps / sim rate** (2 quiet reps, `--fixdt 0`, 10 s, barrel view; measured on db02803, before the outline/anywhere commits, which are off by default and do not change the solver):

| run | fps (flag under 12) | fpsMin | simRate | simRateMin |
|---|---|---|---|---|
| e5be551 baseline, FLIP on | 10.39 / 9.59 | 4.92 / 4.93 | 0.994 / 0.998 | 0.905 / 0.877 |
| new tree, defaults | 10.29 / 9.79 | 4.93 / 5.00 | 0.993 / 0.991 | 0.896 / 0.918 |
| both views on, fliptime 1 | 9.59 / 10.30 | 4.89 / 4.90 | 0.986 / 0.998 | 0.881 / 0.832 |
| both views on, fliptime 0.25 | 20.27 / 20.04 | 15.00 / 14.42 | 0.250 / 0.250 | 0.236 / 0.239 |
| fliptime 0.1 | 23.36 / 23.52 | 22.82 / 22.80 | 0.100 / 0.100 | 0.095 / 0.095 |

Sim-rate gate (≥ 0.95) applies at 1.0 only: pass (0.99). fps with FLIP on is about 10 (flag: under 12, same as today's baseline). At 0.25x, real fps is about 20. Slow-mo lagMax 0.038–0.042 s at 0.25, 0.032 s at 0.1; `overBudget` 0, `lagged` 0.

## Frames
Under `/workspace/ocean-tools/v016-flip-debug/frames/` and `/Users/stanstephens/flipdbg-out/`:
- `box-on-q3-r+0.75.png` / `part-on-*` / `both-on-*` and barrel counterparts: box outline sits on the curl; particles fill the box in blue/white/yellow; both together. Contact sheets `sheet-q3.jpg`, `sheet-barrel.jpg`.
- `hud-1-open.png`, `hud-open-anywhere.png`: the FLIP test group.
- `default-noany-t14.png`: default orbit, box overlay on, anywhere off: no box, plate hint visible.
- `default-any-beforejump.png`: default orbit, anywhere + box + particles: gold patch of the box is visible on the island.
- `jump-at-9.25.png`: Jump at sim 9.25 (bore). The camera left orbit but the box was reported off-screen left — Jump can miss the current box once it has moved. Use `?flipcam=barrel` (still the reliable pose) or fly to the gold patch. Not a blocker for the overlays.

## Not done / known
- Jump-to-FLIP can miss (aimed left of the box at 9.25 in the default-orbit + anywhere run). The URL `flipcam=barrel` pose from the proof tool is unchanged and still the one to use when the camera is already near the curl.
- `_ab_before/` (an e5be551 tree used only for the comparison server) is deleted in this commit's tree and was never tracked.
- No push, no merge, no install in this commit (the owner installs the test build separately).
