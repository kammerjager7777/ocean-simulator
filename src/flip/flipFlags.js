// (brief 15/19, #160) How a box's water is drawn, read once from the address, for flipBoxes.js, fftView.js and view.js.
// ?flipfullmesh=
//   0: the sea's sheet takes the box's heightfield everywhere and the box's mesh adds only what stands clear of it (the
//      lip and its roof), with the barrel's shade (flipsh 1) and the sheet's cavity colour (flipsheetcav on). The old path.
//   1: the box's mesh draws all of the box's water, the sheet none of it (brief 15; every triangle, the costly one).
//   2: the mesh draws only where the sheet cannot: the columns of a steep face or an overturn, widened by about one and a
//      half sheet cells (flipBoxes.js meshMask); the sheet draws the rest, with its ripples. The mesh, drawn a little
//      behind, gives way to the sheet where both are (brief 19).
// With 1 or 2 the barrel's shade and the sheet's cavity colour default off (flipsh=0, flipsheetcav=0): the box's water
// takes the sea's own colour; either given in the address still wins.
const Q = typeof globalThis.location !== "undefined" ? new URLSearchParams(globalThis.location.search) : new URLSearchParams("");
// (brief 19, round 19c: mode 2 at the old defaults' fps within the reps' spread, simRate 1.00) 2 by default
export const FULLMESH_DEFAULT = 2;
export const FLIP_FULLMESH_MODE = (() => { const v = Number(Q.get("flipfullmesh") ?? FULLMESH_DEFAULT); return v === 1 || v === 2 ? v : 0; })();
// ?flipmeshsteep=s (mode 2): a block of the box's columns is steep where its heights over the 3 x 3 blocks round it span
// more than s x their width (0.5: the breaking face, not the swell's own slope)
export const FLIP_MESH_STEEP = (() => { const v = Number(Q.get("flipmeshsteep") ?? 0.5); return Number.isFinite(v) && v > 0 ? v : 0.5; })();
