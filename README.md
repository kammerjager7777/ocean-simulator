# Ocean Simulator

[Open Ocean Simulator](https://kammerjager7777.github.io/ocean-simulator/)

A real-time ocean in the browser (WebGL2). Run locally: `python3 -m http.server 4173` and open http://127.0.0.1:4173/.

Finished versions are tagged (v27.2, ...). Work in progress lives on a branch (v28) and merges into main once it passes review and tests.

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
