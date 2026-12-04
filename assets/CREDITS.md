# Asset credits

All third-party assets here are CC0 1.0 (public domain dedication, redistribution allowed), from Poly Haven.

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
