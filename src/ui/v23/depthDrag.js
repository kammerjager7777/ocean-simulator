// Seabed-depth handle math, kept free of the DOM so tools/depth-handle.mjs can test it.
// Same contract as the size handle: frozen screen axis at grab, 1:1 metres per pixel
// along it, target snaps instantly, the displayed depth eases (critically damped,
// DEPTH_TAU), and the sim only rebuilds on pointerup or after DEPTH_SETTLE ms still.
import { bedY, bedRelief, openBedY, VISUAL_CUT } from "../../render/seabed.js";
import { islandAt, sandbarBed, islandFloorVisual, maxShelfDepth, snapOpenDepth, SHELF_MIN, SHELF_MAX, OPEN_MAX } from "../../physics/island.js";

export const DEPTH_MIN = SHELF_MIN;
// #11: the island-off top (the abyss); the island keeps SHELF_MAX / maxShelfDepth (depthMax).
export const DEPTH_MAX = OPEN_MAX;
// The depth input steps in whole metres (index.html), so Shift does not go finer.
export const DEPTH_STEP = 1;
export const DEPTH_TAU = 0.1;
export const DEPTH_SETTLE = 180;
// Below this the column is too short on screen to drag with any control; the axis
// keeps its direction but the drag travels at least this many pixels per metre.
const MIN_PX_PER_M = 3;
// paintDoubleArrow draws both heads on any shaft at least this long (the 6 px head inset);
// under 14 px they are scaled down to fit.
export const ARROW_HEADS_MIN = 6;

// max: the top of the range for this sea (depthMax), DEPTH_MAX when not given.
// v32-realism fix 3: half metres under 2 m (0.5, 1, 1.5), as clampShelfDepth.
// #11: past SHELF_MAX it snaps to the deep stops (snapOpenDepth: 100, 150, 200, 250, 500, 1000, 2000, 4000).
export function snapDepth(v, step = DEPTH_STEP, max = DEPTH_MAX) {
  const q = v > SHELF_MAX ? snapOpenDepth(v) : v < 2 ? Math.round(v * 2) / 2 : Math.round(v / step) * step;
  return Math.max(DEPTH_MIN, Math.min(max, DEPTH_MAX, q));
}

// The top of the depth range: with the island on, the deepest shelf the type's own outer
// slope reaches inside this sea (maxShelfDepth); DEPTH_MAX with it off.
export function depthMax(size, islandOn, type) {
  return islandOn ? Math.min(SHELF_MAX, maxShelfDepth(size, type)) : DEPTH_MAX;
}

// The handle's value text: "41 m", and at a cap the sea size set, why it stopped there.
export function depthLabel(v, size, islandOn, type) {
  const cap = depthMax(size, islandOn, type);
  return islandOn && cap < SHELF_MAX && v >= cap ? `${cap} m max · ${Math.round(size)} m ocean` : `${v} m`;
}

// Frozen at pointerdown: the screen direction from the still-water surface (y = 0)
// at this corner toward the bed as drawn there (drawnBed, the wall's sand line), and
// metres per pixel that map that visible column onto the real column ref (metres of
// water there). Dragging from the surface to the sand line changes the depth by the
// real column, not by its 38% drawing. A dry or very shallow corner uses a 10 m real
// column drawn at VISUAL_CUT instead.
// #11: the axis maps the drawn column onto at most SHELF_MAX of "drag metres" (dragU): metres on the
// shelf, log past it. #47: an island-off column is drawn at seabed.js cutOf(D) of its depth (the true depth
// from 100 to 250 m, 250 m past that), so drawnBed is that floor and the axis still spans the drawn column.
export function depthAxis(proj, x, z, ref, drawnBed) {
  const shallow = !(ref >= 2) || !(drawnBed < -0.5);
  const R = shallow ? 10 : Math.min(ref, SHELF_MAX);
  const yv = shallow ? -VISUAL_CUT * 10 : drawnBed;
  const a = proj(x, 0, z), b = proj(x, yv, z);
  let ux = 0, uy = 1, pxPerM = MIN_PX_PER_M;
  if (a && b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (l >= 2) { ux = dx / l; uy = dy / l; pxPerM = Math.max(l / R, MIN_PX_PER_M); }
  }
  return { screen: [ux, uy], mPerPx: 1 / pxPerM };
}

// Toward the bed along the frozen axis deepens, toward the surface shallows.
// Drag space: metres up to SHELF_MAX, then 40 per doubling (80 -> 160 -> 320 ...: 4000 m is ~306).
const DEEP_U = 40;
export const dragU = (d) => (d <= SHELF_MAX ? d : SHELF_MAX + DEEP_U * Math.log2(d / SHELF_MAX));
export const fromDragU = (u) => (u <= SHELF_MAX ? u : SHELF_MAX * 2 ** ((u - SHELF_MAX) / DEEP_U));
export function depthFromPixel(axis, grabDepth, grabX, grabY, x, y) {
  const along = (x - grabX) * axis.screen[0] + (y - grabY) * axis.screen[1];
  return fromDragU(dragU(grabDepth) + along * axis.mPerPx);
}

// The bed at a corner, at set depth D: real is the physics bed (sandbarBed, or the
// relief bed with the island off), drawn is the wall-bottom / floor-rim vertex the
// block renders there (islandFloorVisual, or openBedY with the island off: #47 cutOf(D) of the column). During a
// drag D is the eased shown depth, so this builds its own island instead of moving the
// live one the sim reads.
let cache = null;
export function bedFor(S, D, islandOn, type) {
  if (!islandOn) return cornerBed(S, D, null);
  if (!cache || cache.S !== S || cache.D !== D || cache.type !== type) cache = { S, D, type, I: islandAt(S, D, type) };
  return cornerBed(S, D, cache.I);
}
// The same pair for a given island I (null: island off).
export function cornerBed(S, D, I) {
  if (!I) return (x, z) => ({ real: bedY(x, z, S, D), drawn: openBedY(x, z, S, D) });
  return (x, z) => ({
    real: sandbarBed(x, z, D, I),
    drawn: islandFloorVisual(x, z, D, I, VISUAL_CUT * (-D + bedRelief(x, z, S, D))),
  });
}

// The arrow at a corner: from the still-water surface down to the sand line drawn on
// that wall face (drawnBed), labelled with the real water column there (realBed), not
// the slider. Null on a dry corner.
export function depthArrow(proj, x, z, realBed, drawnBed) {
  if (!(realBed < -0.05) || !(drawnBed < -0.05)) return null;
  return { reached: Math.max(0, -realBed), a: proj(x, 0, z), b: proj(x, drawnBed, z) };
}
