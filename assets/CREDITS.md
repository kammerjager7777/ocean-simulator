# Asset credits

All third-party assets here are CC0 1.0 (public domain dedication, redistribution allowed), from Poly Haven, except
the sloop (`assets/sloop.glb`, `assets/sloop/`: CC0 1.0 from Grab3D) and the night sky (`assets/sky/`), which is public
domain from NASA and the Yale Bright Star Catalogue (below).

## Sand and rock detail (`assets/sand/`, #116)

Built by `tools/build-sand-tex.mjs` from the 2k maps (diffuse, OpenGL normal, displacement, AO), re-encoded as
mean-normalised detail layers (WebP). Licence: CC0 1.0.

| File | Source | Authors | Physical size |
|---|---|---|---|
| `coast_sand_04-a.webp`, `coast_sand_04-n.webp` | Coast Sand 04, https://polyhaven.com/a/coast_sand_04 | Rob Tuytel (photography, processing), Dario Barresi (processing) | 3.94 m |
| `aerial_beach_02-a.webp`, `aerial_beach_02-n.webp` | Aerial Beach 02, https://polyhaven.com/a/aerial_beach_02 | Rob Tuytel | 20 m |
| `dark_rock-a.webp`, `dark_rock-n.webp` | Dark Rock, https://polyhaven.com/a/dark_rock | Amal Kumar | 2.42 m |

## Galleon (`assets/galleon.glb`, `assets/galleon/`, #118)

Dutch Ship Large 01, https://polyhaven.com/a/dutch_ship_large_01, by James Ray Cock, Rico Cilliers and Nicolò Zubbini.
Licence: CC0 1.0.

Built by `tools/build-galleon.mjs` from the 2k glTF. The model is placed in the ship's physics frame: bow +x, origin at
the still waterline's midpoint, keel at -2.3 m. The hull is squeezed athwartships to the physics waterline's 2.83 m
half beam, and the rig is eased back to full width aloft. The build adds procedural set sails (textured from the
model's own sails map), a lateen mizzen, a pennant and a catted anchor, and bakes per-vertex AO. The textures are
re-packed as WebP layers:

| File | Contents |
|---|---|
| `galleon/{hull,rigging,sails}-a.webp` | diffuse (sRGB) + the map's AO in alpha |
| `galleon/{hull,rigging,sails}-s.webp` | OpenGL normal x, y + roughness + metalness |

`assets/ship.glb` (the v011 pirate ship) is unchanged and is still loaded with `?ship=old` or `?assets=old`.

## Sloop (`assets/sloop.glb`, `assets/sloop/`, #146)

Pirate Sloop, Grab3D (grab3d.com), from its "Cozy Pirate & Treasure Kit", the light variant (`pirate-sloop-light.glb`).
Licence: CC0 1.0. Grab3D's disclosure: built procedurally with Blender scripts that were written with an AI coding
assistant (AI-assisted generator code); no generative AI model produced the geometry or the textures.

Built by `tools/build-sloop.mjs` from the light glb. The model is placed in the sloop's body frame at its real size (hull
12 m, 16.6 m over the bowsprit): bow +x, starboard +z, the origin at its painted waterline's midpoint (the cream boot
stripe's foot). `boatView.js` scales it with `?sloopscale` (1 by default) and sets it on the physics' still waterline.
The build splits the gaff mainsail, the jib and the spars and lines that swing with them out of the body mesh as cloth
(the shader mirrors them to leeward and bellies the sails), makes the stern lantern's flame and glass glow, adds a
pennant at the masthead and bakes per-vertex AO. The textures are re-packed as WebP layers, 1024²:

| File | Contents |
|---|---|
| `sloop/body-a.webp` | base colour (sRGB) + the metallic-roughness map's occlusion in alpha |
| `sloop/body-s.webp` | flat normal (0.5, 0.5: the light model has no normal map) + roughness + metalness |

The v31.8 procedural sloop is unchanged and is still drawn with `?sloop=old` or `?assets=old`.

## Night sky (`assets/sky/`, #147)

| File | Source | Licence |
|---|---|---|
| `mw-2048.webp` | Milky Way and stars: NASA/Goddard Space Flight Center Scientific Visualization Studio, Deep Star Maps 2020 (https://svs.gsfc.nasa.gov/4851). Gaia DR2: ESA/Gaia/DPAC. The "Milky Way background" map (no bright stars), celestial plate carree, box-downsampled to 2048x1024 and stored sqrt-encoded (linear = texel² x 0.48278) | Public domain |
| `stars.bin` | Yale Bright Star Catalogue, 5th ed. (Hoffleit & Warren 1991), via NASA/HEASARC/CDS: the 5080 stars to V 6.0, as float32 RA, Dec (radians, J2000), V, B-V, brightest first | Public domain |
| `moon-1024.webp` | Moon: NASA's Scientific Visualization Studio, CGI Moon Kit (https://svs.gsfc.nasa.gov/4720), LROC WAC colour map, resized to 1024x512 (sRGB, longitude 0 at the centre); Ernie Wright, Noah Petro | Public domain |

NASA material is used without implying NASA's endorsement. No constellation figures are used.
