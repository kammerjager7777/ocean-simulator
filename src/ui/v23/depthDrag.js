// Seabed-depth handle math, kept free of the DOM so tools/depth-handle.mjs can test it.
// Same contract as the size handle: frozen screen axis at grab, 1:1 metres per pixel
// along it, target snaps instantly, the displayed depth eases (critically damped,
// DEPTH_TAU), and the sim only rebuilds on pointerup or after DEPTH_SETTLE ms still.
import { bedY } from "../../render/seabed.js";
import { islandAt, sandbarBed } from "../../physics/island.js";

export const DEPTH_MIN = 2;
export const DEPTH_MAX = 80;
// The depth input steps in whole metres (index.html), so Shift does not go finer.
export const DEPTH_STEP = 1;
export const DEPTH_TAU = 0.1;
export const DEPTH_SETTLE = 180;
// Below this the column is too short on screen to drag with any control; the axis
// keeps its direction but the drag travels at least this many pixels per metre.
const MIN_PX_PER_M = 3;

export function snapDepth(v, step = DEPTH_STEP) {
  return Math.max(DEPTH_MIN, Math.min(DEPTH_MAX, Math.round(v / step) * step));
}

// Frozen at pointerdown: the screen direction from the still-water surface (y = 0)
// at this corner toward the bed, and metres per pixel from that column's own
// projected length. ref is the column measured once (the reached depth there);
// a dry or very shallow corner uses a 10 m reference instead.
export function depthAxis(proj, x, z, ref) {
  const R = ref >= 2 ? ref : 10;
  const a = proj(x, 0, z), b = proj(x, -R, z);
  let ux = 0, uy = 1, pxPerM = MIN_PX_PER_M;
  if (a && b) {
    const dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
    if (l >= 2) { ux = dx / l; uy = dy / l; pxPerM = Math.max(l / R, MIN_PX_PER_M); }
  }
  return { screen: [ux, uy], mPerPx: 1 / pxPerM };
}

// Toward the bed along the frozen axis deepens, toward the surface shallows.
export function depthFromPixel(axis, grabDepth, grabX, grabY, x, y) {
  const along = (x - grabX) * axis.screen[0] + (y - grabY) * axis.screen[1];
  return grabDepth + along * axis.mPerPx;
}

// The bed the overlay draws at a set depth D. During a drag D is the eased shown
// depth, so this builds its own island instead of moving the live one the sim reads.
let cache = null;
export function bedFor(S, D, islandOn, type) {
  if (!islandOn) return (x, z) => bedY(x, z, S, D);
  if (!cache || cache.S !== S || cache.D !== D || cache.type !== type) cache = { S, D, type, I: islandAt(S, D, type) };
  const I = cache.I;
  return (x, z) => sandbarBed(x, z, D, I);
}

// The arrow is the real water column at the corner: still-water surface to the bed
// actually reached there, not the slider. Null on a dry corner.
export function depthArrow(proj, x, z, bed) {
  if (!(bed < -0.05)) return null;
  return { reached: -bed, a: proj(x, 0, z), b: proj(x, bed, z) };
}
