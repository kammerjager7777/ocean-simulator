// Heightmap island. Ground height is meters relative to sea level (positive is
// land). The island is centered on the slice origin. The whole shape is one
// radial profile with named parameters (islandAt), so a later island builder
// only has to change those numbers. Two types share the dry sand:
//   reef:  beach face, a reef flat at about -1.7 m, then a shouldered ramp
//          down to the floor at a gentle mean slope (foreslope).
//   beach: a steeper sand face, a concave Dean shoreface h = A x^(2/3), then
//          the same shouldered toe down to the floor, never steeper than the
//          shoreface where they meet unless the box needs it (slope-fit).
// Slope-fit: when that profile would not reach the floor inside the wall, the toe
// steepens to land a flat margin inside it (and a beach shoreface that ends past
// the wall is first compressed), at every sea size.
// The outer radius Rbank grows with the drop, so the island follows the sea
// depth as well as its size: useIsland(size, depth, type).
// 512x512 over 400 m (at 250 m) is 0.78 m cells, finer than the shoreline mesh.
// Ocean size does not scale this grid; a smaller sea crops it and a larger
// one shows more open floor.
import { VISUAL_CUT } from "../render/seabed.js";

const N = 512;
const MAP_SPAN = 400;
const CX = 0;
const CZ = 0;
const BASE_SIZE = 250;
// A 1000 m sea must not grow an 9 m dune. Below the cap, heights scale with
// the radii, so the beach slope stays 0.08. Above it the slope only gets gentler.
const PEAK_CAP = 4;
// Slope-fit: open floor left between the foot of the ramp and the wall, and the
// shortest ramp allowed when the island almost fills the box, both as a share of L.
const FIT_MARGIN = 0.04;
const FIT_MIN_RUN = 0.04;
// Largest outward reach of the lumpy outline (sandbarBed), so the floor lands inside the
// box on every lobe.
const LUMP_MAX = (() => {
  let v = 0;
  for (let i = 0; i < 7200; i += 1) {
    const th = (i / 7200) * 2 * Math.PI;
    v = Math.max(v, 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4));
  }
  return v + 1e-4;
})();

// A compressed Dean shoreface never fills more of the straight-line depth f X than
// this: q = X / x0 = 1, where its end slope is still 0.79 of the face slope.
const DEAN_FILL = 1.5 * (Math.pow(2, 2 / 3) - 1);
// The Dean depth over X, as a share of f X, is g(q) = 3 ((1 + q)^(2/3) - 1) / (2 q), q = X / x0,
// falling from 1 (q -> 0) as q grows. Solve g(q) = ratio for q >= 1.
function deanFillQ(ratio) {
  const g = (q) => (1.5 * (Math.pow(1 + q, 2 / 3) - 1)) / q;
  let lo = 0, hi = 30; // log q
  for (let i = 0; i < 80; i += 1) {
    const mid = 0.5 * (lo + hi);
    if (g(Math.exp(mid)) > ratio) lo = mid;
    else hi = mid;
  }
  return Math.exp(0.5 * (lo + hi));
}

// Shallowest physics depth on the square a flat margin inside the wall, over 720 angles
// (every lobe of the outline). This is what the box shows as its floor at the wall.
export function wallReach(I, size = I.size, depth = I.depth) {
  const inset = size / 2 - FIT_MARGIN * size;
  let lo = Infinity;
  for (let a = 0; a < 720; a += 1) {
    const th = (a * Math.PI) / 360, c = Math.cos(th), sn = Math.sin(th);
    const t = inset / Math.max(Math.abs(c), Math.abs(sn));
    lo = Math.min(lo, -sandbarBed(I.cx + c * t, I.cz + sn * t, depth, I));
  }
  return lo;
}

export const ISLAND_TYPES = Object.freeze(["reef", "beach"]);
export function islandTypeOf(v) {
  return String(v || "").toLowerCase() === "beach" ? "beach" : "reef";
}
// ?islandtype=beach. Anything else (or nothing) is the reef.
export function islandTypeFromSearch(search) {
  try { return islandTypeOf(new URLSearchParams(search || "").get("islandtype")); } catch { return "reef"; }
}
const URL_TYPE = typeof location !== "undefined" ? islandTypeFromSearch(location.search) : "reef";

// The builder knobs. Slopes are rise over run.
export const ISLAND_DEFAULTS = Object.freeze({
  // Mean slope of the outer ramp from the reef edge (or the shoreface) to the
  // floor. 0.2 is about 11 degrees; the shoulders peak at about 1.3x that.
  foreslope: 0.2,
  // Metres (at a 250 m sea, scaled with it) spent at each end of the ramp turning
  // into and out of the slope; at most a quarter of the ramp on a shallow sea.
  toeShoulder: 24,
  // Beach type. Dean's A (m^1/3) of the shoreface and the slope of the sand
  // face through the waterline. The Dean curve is shifted so its slope at the
  // waterline is beachFace: h = A ((x + x0)^(2/3) - x0^(2/3)), x0 = (2A / 3 beachFace)^3.
  // Textbook sand is A 0.10-0.15 on a 0.08 face; these values are raised so a
  // 25 m/s sea breaks on the shoreface inside a 250 m box (PROFILE.txt).
  deanA: 0.62,
  beachFace: 0.15,
  // Depth where the shoreface hands over to the toe (capped at 0.8 of the sea depth).
  shorefaceDepth: 8,
  // The drawn bank keeps the real height down to this depth, then is mapped
  // onto the 38% visual floor (islandVisMap).
  visKeep: 4,
});

// The 250 m island, scaled by L/250. Radii scale all the way. Heights scale
// until PEAK_CAP, which is why a 100 m sea gets a low sandbar that a developed
// wave can flood, and a 1000 m sea gets a wider island whose crown stops at 4 m.
export function islandAt(size, depth = 40, type = "reef", opts = {}) {
  const L = Math.max(40, Number(size) || BASE_SIZE);
  const D = Math.max(0.5, Number(depth) || 40);
  const kind = islandTypeOf(type);
  const P = { ...ISLAND_DEFAULTS, ...opts };
  const s = L / BASE_SIZE;
  const hScale = Math.min(s, PEAK_CAP / 2.2);
  const slopeK = hScale / s;
  const mapSpan = MAP_SPAN * s;
  const slope = 0.08 * slopeK;
  // From just offshore of the waterline to inland of a storm run-up.
  const cross = 3.2 / Math.max(slope, 0.02);
  const rOut = 48 * s + cross * 0.62;
  const sweSpan = Math.max(96, 2 * rOut);
  const DX = 0.35;
  let sweN = Math.ceil(sweSpan / DX);
  sweN = Math.max(160, Math.min(1600, sweN));
  const sweDx = sweSpan / sweN;
  const foreslope = Math.max(0.02, Number(P.foreslope) || 0.2);
  const peak = 2.2 * hScale;
  const yBerm = 1.4 * hScale;
  const Rbeach = 48 * s;
  const Rface = 66.75 * s;
  const yFace = -1.5 * hScale;
  const shelfSlope = 0.03 * slopeK;
  const ease = 8 * s;
  const reefWidth = Math.max(0, Number.isFinite(P.reefWidth) ? P.reefWidth : 7.25 * s);
  let deanA = Math.max(0.02, Number(P.deanA) || 0.13);
  let faceSlope, Rberm, Rt0, yT0, a0, m, deanX0 = 0, Rshelf, yShelf;
  if (kind === "beach") {
    faceSlope = Math.max(0.02, Number(P.beachFace) || 0.08) * slopeK;
    Rberm = Rbeach - yBerm / faceSlope;
    deanX0 = Math.pow((2 * deanA) / (3 * faceSlope), 3);
    const hsf = Math.max(0.2, Math.min(Number(P.shorefaceDepth) || 8, 0.8 * D));
    const xsf = Math.pow(hsf / deanA + Math.pow(deanX0, 2 / 3), 1.5) - deanX0;
    Rt0 = Rbeach + xsf;
    yT0 = -hsf;
    a0 = (2 / 3) * deanA * Math.pow(xsf + deanX0, -1 / 3);
    // Never steeper than the shoreface where they meet, so the beach stays concave to the floor.
    m = Math.min(foreslope, 0.85 * a0);
    Rshelf = Rt0;
    yShelf = yT0;
  } else {
    faceSlope = 0.08 * slopeK;
    Rberm = 30.5 * s;
    Rshelf = Rface + reefWidth;
    // The reef flat ends where the face ease has finished, at the earliest.
    Rt0 = Math.max(Rshelf, Rface + ease);
    yT0 = yFace - shelfSlope * (Rt0 - Rface);
    yShelf = yT0;
    a0 = shelfSlope;
    m = foreslope;
  }
  let drop = Math.max(yT0 + D, 0.01);
  const shoulder = Math.max(1, Number(P.toeShoulder) || 24) * s;
  // Slope-fit, at every sea size. The floor must land a flat margin inside the wall on
  // every lobe of the outline (Ravail, lump-normalised), or the box crops the island
  // mid-ramp and the depth slider does nothing at the wall. When the unfitted profile
  // already lands inside Ravail, or already reaches the floor at the wall, nothing here
  // runs, so that island is bit-identical to the unfitted one (foreslope 0.20). Otherwise the toe steepens to land at Ravail; it
  // keeps its shoulders, so it stays C1 at Rt0 and meets the floor with slope 0.
  const Ravail = (L / 2 - FIT_MARGIN * L) / (1 + LUMP_MAX);
  let needed = 0;
  let fit = "none";
  // opts.fit === false is the unfitted profile (tools/island-profile.mjs compares against it).
  if (P.fit !== false && Rt0 + drop / m > Ravail) {
    // Ravail is a circle inside the square wall, so an unfitted toe a little past it can
    // still reach the floor at the wall itself. Then it is left exactly as it is.
    const U = islandAt(size, depth, type, { ...opts, fit: false });
    if (wallReach(U, L, D) >= D - 0.005) return U;
    fit = "toe";
    const toeRoom = Math.max(FIT_MIN_RUN * L, 0.5 * shoulder);
    if (kind === "beach" && Rt0 > Ravail - toeRoom) {
      // The Dean shoreface ends past the room the toe needs, so a steeper toe never gets
      // a run. Compress the shoreface to end at Ravail - toeRoom. The dry beach and the
      // waterline face slope stay, so the shoreline does not move; the Dean curve still
      // leaves Rbeach at faceSlope (x0 tied to A), and A is raised so it reaches the
      // handoff depth sooner. A Dean curve over X with face slope f reaches at most f X
      // (the straight-line limit); past DEAN_FILL of that it would be all but straight,
      // so the handoff depth shortens there instead and the toe takes the rest.
      fit = "shoreface";
      const X = Math.max(Ravail - toeRoom - Rbeach, 0.5);
      const f = faceSlope;
      let hsf = -yT0;
      let q = 1;
      if (hsf >= DEAN_FILL * f * X) hsf = DEAN_FILL * f * X;
      else q = deanFillQ(hsf / (f * X));
      const x0 = X / q;
      deanA = 1.5 * f * Math.cbrt(x0);
      deanX0 = x0;
      Rt0 = Rbeach + X;
      yT0 = -deanA * (Math.pow(X + x0, 2 / 3) - Math.pow(x0, 2 / 3));
      a0 = (2 / 3) * deanA * Math.pow(X + x0, -1 / 3);
      m = Math.min(foreslope, 0.85 * a0);
      Rshelf = Rt0;
      yShelf = yT0;
      drop = Math.max(yT0 + D, 0.01);
    }
    const run = Math.max(Ravail - Rt0, FIT_MIN_RUN * L);
    needed = drop / run;
    m = Math.max(m, needed);
  }
  const Rbank = Rt0 + drop / m;
  const B = Math.min(0.25, Math.max(0.02, shoulder / Math.max(Rbank - Rt0, 1)));
  // Toe slopes in units of drop / span: starts at the shelf or shoreface slope, holds
  // toeM through the middle, and lands on the floor with slope 0.
  const toeA0 = Math.min((a0 * (Rbank - Rt0)) / drop, 1.6 / B);
  const toeM = (1 - (B * toeA0) / 2) / (1 - B);
  // Spurs and grooves on the toe, zero slope at both ends of it. At most 0.08 of the
  // drop, so they add under a quarter of the mean slope and never dig below the floor.
  const spur = Math.min(0.55 * peak, 0.08 * drop) * (kind === "beach" ? 0.5 : 1);
  return {
    id: "sandbar",
    type: kind,
    size: L,
    depth: D,
    scale: s,
    hScale,
    cx: CX,
    cz: CZ,
    // Beach band only, at about 0.35 m, including when the sea is 1000 m.
    // The old 360² grid stretched to 3.6 m cells and drew the film as stairs.
    span: sweSpan,
    nx: sweN,
    ny: sweN,
    sweDx,
    mapN: N,
    mapSpan,
    mapOriginX: CX - mapSpan / 2,
    mapOriginZ: CZ - mapSpan / 2,
    // Parameters (the builder knobs, resolved for this sea).
    foreslope: Math.max(foreslope, needed),
    slopeNeeded: needed,
    // "none" (unfitted, lands inside the box), "toe" (toe steepened) or "shoreface"
    // (beach shoreface compressed, then the toe steepened).
    fit,
    Ravail,
    toeShoulder: B,
    toeShoulderM: shoulder,
    reefWidth,
    deanA,
    deanX0,
    beachFace: kind === "beach" ? faceSlope : Number(P.beachFace) || 0.08,
    shorefaceDepth: kind === "beach" ? -yT0 : Number(P.shorefaceDepth) || 8,
    visKeep: Math.max(0.2, Number(P.visKeep) || 4),
    // Radii and heights.
    Rbeach,
    Rberm,
    yBerm,
    faceSlope,
    Rface,
    yFace,
    shelfSlope,
    Rshelf,
    yShelf,
    Rt0,
    yT0,
    toeSlope: m,
    toeA0,
    toeM,
    Rbank,
    spur,
    peak,
    shelf: -2 * hScale,
    // The sand-ripple lee band keeps the old 122 m bank, so the ripple turn and lee do not move.
    leeBank: 122 * s,
    dLo: 2,
    dHi: 6,
    shoreRefine: 82 * s,
    ease,
    bedFloor: -200,
  };
}

// Stockdon et al. 2006, the 2% run-up. Vertical metres above still water.
export function stockdonR2(hs, tp, slope) {
  const H = Math.max(0.05, Number(hs) || 0.05);
  const T = Math.max(2, Number(tp) || 5);
  const beta = Math.max(0.02, Math.min(0.2, Number(slope) || 0.08));
  const L0 = 9.81 * T * T / (2 * Math.PI);
  const hl = Math.sqrt(H * L0);
  const setup = 0.35 * beta * hl;
  const swash = 0.5 * Math.sqrt(H * L0 * (0.563 * beta * beta + 0.004));
  return 1.1 * (setup + swash);
}

// Frozen 250 m, 40 m reef. Live drawing uses currentIsland(), which follows the
// sea size, depth and type.
export const ISLAND = Object.freeze(islandAt(BASE_SIZE, 40, "reef"));
let live = URL_TYPE === ISLAND.type ? ISLAND : islandAt(BASE_SIZE, 40, URL_TYPE);

// The one live island. Every reader (shaders, heightmap, swash solver, buoy,
// boat, coral, ripples) goes through this, so a size, depth or type change
// rebuilds the same object for all of them. A missing argument keeps the last value.
export function useIsland(size, depth, type) {
  const L = Math.max(40, Number(size) || live.size || BASE_SIZE);
  const D = Number(depth) > 0 ? Math.max(0.5, Number(depth)) : live.depth;
  const T = type ? islandTypeOf(type) : live.type;
  if (live.size !== L || live.depth !== D || live.type !== T) live = islandAt(L, D, T);
  return live;
}

// Size only: keeps the live depth and type.
export function useIslandSize(size) {
  return useIsland(size);
}

export function currentIsland() {
  return live;
}

function hermite(s, y0, y1, m0, m1) {
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  return h00 * y0 + h10 * m0 + h01 * y1 + h11 * m1;
}

// Keep a hull in water. If the point is on land or shallower than minDepth,
// slide it out from the island centre to the nearest deep-enough contour.
export function clampToWater(x, z, depth, minDepth = 1.2, I = currentIsland()) {
  if (sandbarBed(x, z, depth, I) <= -minDepth) return [x, z];
  let dx = x - I.cx;
  let dz = z - I.cz;
  let len = Math.hypot(dx, dz);
  if (len < 1e-3) { dx = 1; dz = 0; len = 1; }
  const ux = dx / len;
  const uz = dz / len;
  let lo = len;
  let hi = Math.max(len + 1, I.Rbank * 1.12);
  for (let i = 0; i < 24; i += 1) {
    const mid = (lo + hi) * 0.5;
    const bed = sandbarBed(I.cx + ux * mid, I.cz + uz * mid, depth, I);
    if (bed > -minDepth) lo = mid;
    else hi = mid;
  }
  return [I.cx + ux * hi, I.cz + uz * hi];
}

// Still-water depth at a point. Positive offshore, 0 on dry sand. The buoy,
// the section and the handles use this when the island is on, instead of the
// open-ocean relief, so they agree with the clamp.
export function stillDepth(x, z, depth, I = currentIsland()) {
  return Math.max(0, -sandbarBed(x, z, depth, I));
}

// The toe: 0 at the start, 1 on the floor. Slope a0 at the start, m through
// the middle, 0 on the floor, each change spread over a share b of the span.
// Its area is 1 because m = (1 - b a0 / 2) / (1 - b).
export function islandToe(u, a0, m, b) {
  if (u < b) return a0 * u + ((m - a0) * u * u) / (2 * b);
  if (u > 1 - b) return 1 - (m * (1 - u) * (1 - u)) / (2 * b);
  return (b * (a0 + m)) / 2 + m * (u - b);
}

function crownFade(t) {
  const k = Math.min(1, Math.max(0, (t - 0.75) / 0.25));
  return 1 - k * k * (3 - 2 * k);
}

// The physics bed. Buoy, boat, swash solver, heightmap and still-water depth
// read this. islandBedRel in ISLAND_GLSL is the same curve, term for term.
export function sandbarBed(x, z, depth, I = currentIsland()) {
  const dx = x - I.cx, dz = z - I.cz;
  const th = Math.atan2(dz, dx);
  // Lumpy outline. The same angles are in the GLSL.
  const lump = 0.055 * Math.sin(3 * th) + 0.032 * Math.sin(5 * th + 1.7) + 0.018 * Math.sin(8 * th + 0.4);
  const r = Math.hypot(dx, dz) / Math.max(1 + lump, 0.75);
  const yFloor = -Math.max(depth, 0.5);
  if (r >= I.Rbank) return yFloor;
  const Rb = I.Rberm;
  let y;
  if (r <= Rb) {
    // Flat crown into the berm. Slope is 0 at the centre and the face slope
    // where the beach starts, so the join is not a kink.
    y = hermite(r / Math.max(Rb, 1), I.peak, I.yBerm, 0, -I.faceSlope * Rb);
  } else if (r >= I.Rt0) {
    // Out to the floor: a ramp with soft shoulders, C1 at both ends.
    const span = Math.max(I.Rbank - I.Rt0, 1);
    y = I.yT0 - Math.max(I.yT0 - yFloor, 0) * islandToe((r - I.Rt0) / span, I.toeA0, I.toeM, I.toeShoulder);
  } else if (I.type === "beach") {
    if (r <= I.Rbeach) y = I.yBerm - I.faceSlope * (r - Rb);
    else y = -I.deanA * (Math.pow(r - I.Rbeach + I.deanX0, 2 / 3) - Math.pow(I.deanX0, 2 / 3));
  } else {
    const ease = I.ease > 0 ? I.ease : 8;
    const join0 = I.Rface - ease;
    const join1 = I.Rface + ease;
    if (r <= join0) {
      y = I.yBerm - I.faceSlope * (r - Rb);
    } else if (r < join1) {
      // Ease 0.08 down to 0.03 so the face does not meet the reef flat in a corner.
      const y0 = I.yBerm - I.faceSlope * (join0 - Rb);
      const y1 = I.yFace - I.shelfSlope * (join1 - I.Rface);
      const span = Math.max(join1 - join0, 1);
      y = hermite((r - join0) / span, y0, y1, -I.faceSlope * span, -I.shelfSlope * span);
    } else {
      y = I.yFace - I.shelfSlope * (r - I.Rface);
    }
  }
  // Berm crest and low crown dunes on the dry sand. Spurs and grooves on the
  // toe, so it is not a circular slope. Heights follow the peak scale.
  const scH = I.peak;
  y += 0.16 * scH * Math.exp(-Math.pow((r - Rb) / 4, 2));
  // The dunes fade out over the outer quarter of the crown. They used to stop at Rberm, a step of up to 0.2 m.
  if (r < Rb) y += 0.1 * scH * Math.sin(0.42 * r + 2 * th) * Math.sin(0.28 * r - 3 * th) * crownFade(r / Rb);
  const uS = Math.min(1, Math.max(0, (r - I.Rt0) / Math.max(I.Rbank - I.Rt0, 1)));
  const sp = Math.sin(Math.PI * uS);
  y += I.spur * Math.sin(7 * th + 0.8) * sp * sp;
  return Math.max(y, yFloor);
}

// The visual sister. The block draws its open floor at VISUAL_CUT (38%) of the
// real column. The drawn island is the physics bed passed through one map:
// kept at real height down to K (the shallows, so the waterline does not move),
// then squeezed so that -depth lands on the drawn floor T. The map is C1 at K
// (slope 1) and monotone, so a point still on the slope draws above T. It does
// not force the bank onto T by the wall: a slope that has not reached the floor
// inside the box is still a slope there.
export function islandVisMap(y, T, depth, keep) {
  const K = Math.min(keep, 0.75 * -T);
  if (y >= -K) return y;
  const D = Math.max(depth, 0.5);
  const span = Math.max(D - K, 1e-3);
  const u = Math.min(1, Math.max(0, (-K - y) / span));
  const c = Math.min(1, Math.max(0.02, (-K - T) / span));
  const a = 1 / c - 1;
  return Math.max(-K - (span * u) / (1 + a * u), T);
}
// The drawn floor and wall-bottom vertex height for a visual bed height yv over
// the open drawn floor T: sunk 8 cm under the analytic sand on the bank (none
// on the open floor), and under the free surface at the waterline.
export function islandFloorSink(yv, T) {
  const t = Math.min(1, Math.max(0, (yv - T) / 0.4));
  let y = yv - 0.08 * t * t * (3 - 2 * t);
  if (yv < 0.2) y = Math.min(y, -0.14);
  return y;
}
export function sandbarBedVisual(x, z, depth, I, yOpenV) {
  return islandVisMap(sandbarBed(x, z, depth, I), yOpenV, depth, I.visKeep);
}
// One floor-grid / wall-bottom vertex (fftView islandFloorV), island on.
export function islandFloorVisual(x, z, depth, I, yOpenV) {
  return islandFloorSink(sandbarBedVisual(x, z, depth, I, yOpenV), yOpenV);
}

// Uniform values for ISLAND_GLSL. Every program that draws the island sets these.
export function islandUniformVecs(I, cx = I.cx, cz = I.cz) {
  return {
    uIslandC: [cx, cz],
    uIsA: [I.Rberm, I.Rface, I.ease, I.peak],
    uIsB: [I.yBerm, I.yFace, I.faceSlope, I.shelfSlope],
    uIsC: [I.type === "beach" ? 1 : 0, I.deanA, I.deanX0, I.Rbeach],
    uIsD: [I.Rt0, I.yT0, I.Rbank, I.toeA0],
    uIsE: [I.toeM, I.spur, I.visKeep, I.toeShoulder],
  };
}
export function setIslandUniforms(gl, program, I, cx, cz) {
  const v = islandUniformVecs(I, Number.isFinite(cx) ? cx : I.cx, Number.isFinite(cz) ? cz : I.cz);
  for (const [name, val] of Object.entries(v)) {
    const loc = gl.getUniformLocation(program, name);
    if (!loc) continue;
    if (val.length === 2) gl.uniform2f(loc, val[0], val[1]);
    else gl.uniform4f(loc, val[0], val[1], val[2], val[3]);
  }
}

// The island in GLSL, scalar only, so tools/island-profile.mjs can run this very
// text on the CPU against sandbarBed. Needs the uniforms in ISLAND_GLSL.
export const ISLAND_CORE_GLSL = `
float iHermite(float s, float y0, float y1, float m0, float m1) {
  float s2 = s * s;
  float s3 = s2 * s;
  return (2.0 * s3 - 3.0 * s2 + 1.0) * y0 + (s3 - 2.0 * s2 + s) * m0 + (-2.0 * s3 + 3.0 * s2) * y1 + (s3 - s2) * m1;
}
float islandToe(float u, float a0, float m, float b) {
  if (u < b) return a0 * u + (m - a0) * u * u / (2.0 * b);
  if (u > 1.0 - b) return 1.0 - m * (1.0 - u) * (1.0 - u) / (2.0 * b);
  return b * (a0 + m) * 0.5 + m * (u - b);
}
float islandBedRel(float rx, float rz, float D) {
  float th = atan(rz, rx);
  float lump = 0.055 * sin(3.0 * th) + 0.032 * sin(5.0 * th + 1.7) + 0.018 * sin(8.0 * th + 0.4);
  float r = sqrt(rx * rx + rz * rz) / max(1.0 + lump, 0.75);
  float yFloor = -max(D, 0.5);
  float Rbank = uIsD.z;
  if (r >= Rbank) return yFloor;
  float Rb = uIsA.x;
  float peak = uIsA.w;
  float yB = uIsB.x;
  float face = uIsB.z;
  float Rt0 = uIsD.x;
  float yT0 = uIsD.y;
  float y = 0.0;
  if (r <= Rb) {
    y = iHermite(r / max(Rb, 1.0), peak, yB, 0.0, -face * Rb);
  } else if (r >= Rt0) {
    float spanT = max(Rbank - Rt0, 1.0);
    y = yT0 - max(yT0 - yFloor, 0.0) * islandToe((r - Rt0) / spanT, uIsD.w, uIsE.x, uIsE.w);
  } else if (uIsC.x > 0.5) {
    float Rw = uIsC.w;
    if (r <= Rw) y = yB - face * (r - Rb);
    else y = -uIsC.y * (pow(r - Rw + uIsC.z, 2.0 / 3.0) - pow(uIsC.z, 2.0 / 3.0));
  } else {
    float Rf = uIsA.y;
    float ease = uIsA.z > 0.0 ? uIsA.z : 8.0;
    float join0 = Rf - ease;
    float join1 = Rf + ease;
    if (r <= join0) {
      y = yB - face * (r - Rb);
    } else if (r < join1) {
      float y0 = yB - face * (join0 - Rb);
      float y1 = uIsB.y - uIsB.w * (join1 - Rf);
      float spanJ = max(join1 - join0, 1.0);
      y = iHermite((r - join0) / spanJ, y0, y1, -face * spanJ, -uIsB.w * spanJ);
    } else {
      y = uIsB.y - uIsB.w * (r - Rf);
    }
  }
  float rb4 = (r - Rb) / 4.0;
  y += 0.16 * peak * exp(-rb4 * rb4);
  if (r < Rb) y += 0.1 * peak * sin(0.42 * r + 2.0 * th) * sin(0.28 * r - 3.0 * th) * (1.0 - smoothstep(0.75, 1.0, r / max(Rb, 1.0)));
  float uS = clamp((r - Rt0) / max(Rbank - Rt0, 1.0), 0.0, 1.0);
  float sp = sin(3.14159265 * uS);
  y += uIsE.y * sin(7.0 * th + 0.8) * sp * sp;
  return max(y, yFloor);
}
float islandVisMap(float y, float T, float D) {
  float K = min(uIsE.z, 0.75 * -T);
  if (y >= -K) return y;
  float span = max(max(D, 0.5) - K, 0.001);
  float u = clamp((-K - y) / span, 0.0, 1.0);
  float c = clamp((-K - T) / span, 0.02, 1.0);
  float a = 1.0 / c - 1.0;
  return max(-K - span * u / (1.0 + a * u), T);
}
float islandFloorSink(float yv, float T) {
  float y = yv - 0.08 * smoothstep(0.0, 0.4, yv - T);
  if (yv < 0.2) y = min(y, -0.14);
  return y;
}
`;
// Declarations and the physics bed, for any program (vertex or fragment).
export const ISLAND_GLSL = `
uniform vec2 uIslandC;
uniform vec4 uIsA; // Rberm, Rface, ease, peak
uniform vec4 uIsB; // yBerm, yFace, faceSlope, shelfSlope
uniform vec4 uIsC; // type (0 reef, 1 beach), Dean A, Dean x0, Rbeach (waterline)
uniform vec4 uIsD; // toe start radius, toe start height, Rbank, toe start slope (drop / span units)
uniform vec4 uIsE; // toe mid slope (drop / span units), spur height, visual keep depth, toe shoulder
${ISLAND_CORE_GLSL}
float islandBedD(vec2 xz, float D) {
  vec2 rel = xz - uIslandC;
  return islandBedRel(rel.x, rel.y, D);
}
`;
// The physics bed and its visual sister in a program with the depth uniform and
// bedRelief (BED_GLSL): islandBed, islandBedVis (the drawn bank) and islandFloorV
// (the floor grid and wall-bottom vertex height).
export const ISLAND_VIS_GLSL = `
${ISLAND_GLSL}
float islandBed(vec2 xz) { return islandBedD(xz, depth); }
float islandOpenV(vec2 xz) { return ${VISUAL_CUT.toFixed(4)} * (-depth + bedRelief(xz, depth)); }
float islandBedVis(vec2 xz) { return islandVisMap(islandBed(xz), islandOpenV(xz), depth); }
float islandFloorV(vec2 xz) {
  float T = islandOpenV(xz);
  return islandFloorSink(islandVisMap(islandBed(xz), T, depth), T);
}
`;

export function coastWeight(depthStill, I = currentIsland()) {
  if (depthStill >= I.dHi) return 0;
  if (depthStill <= I.dLo) return 1;
  const t = (depthStill - I.dLo) / (I.dHi - I.dLo);
  const s = t * t * (3 - 2 * t);
  return 1 - s;
}

function roundSandbar(depth, I = currentIsland()) {
  const n = I.mapN;
  const h = new Float32Array(n * n);
  const ox = I.mapOriginX;
  const oz = I.mapOriginZ;
  const cell = I.mapSpan / n;
  for (let j = 0; j < n; j += 1) {
    for (let i = 0; i < n; i += 1) {
      const x = ox + (i + 0.5) * cell;
      const z = oz + (j + 0.5) * cell;
      // The real bed all the way to the border. The old border was forced to
      // -depth, which on a deep sea is now a hidden cliff (the toe of a gentle
      // slope can reach past the map). Nothing samples past the map: the swash
      // grid is well inside it, coastShadow returns lit outside it, and the
      // shadow bake fades to lit over the outer 5%.
      h[j * n + i] = sandbarBed(x, z, depth, I);
    }
  }
  return h;
}

const PRESETS = {
  sandbar: roundSandbar,
};

export function islandById(id, depth, I = currentIsland()) {
  const make = PRESETS[id] || PRESETS.sandbar;
  const heights = make(depth, I);
  return {
    v: 1,
    id: PRESETS[id] ? id : "sandbar",
    meters: I.mapSpan,
    origin: [I.mapOriginX, I.mapOriginZ],
    nx: I.mapN,
    ny: I.mapN,
    heights,
  };
}

// Versioned document. height is little-endian float32, base64. Not for the URL.
export function serializeIsland(island) {
  const bytes = new Uint8Array(island.heights.buffer, island.heights.byteOffset, island.heights.byteLength);
  let raw = "";
  const step = 0x8000;
  for (let i = 0; i < bytes.length; i += step) raw += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
  return {
    v: 1,
    id: island.id,
    meters: island.meters,
    origin: [island.origin[0], island.origin[1]],
    nx: island.nx,
    ny: island.ny,
    height: btoa(raw),
  };
}

export function deserializeIsland(doc) {
  if (!doc || doc.v !== 1 || !doc.height) throw new Error("island document is not v1");
  const bin = atob(doc.height);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  const heights = new Float32Array(bytes.buffer);
  if (heights.length !== doc.nx * doc.ny) throw new Error("island heightmap size does not match");
  return {
    v: 1,
    id: doc.id || "sandbar",
    meters: doc.meters,
    origin: [doc.origin[0], doc.origin[1]],
    nx: doc.nx,
    ny: doc.ny,
    heights,
  };
}

// Past the map the analytic bed (when the profile is given), not a step to -depth.
export function sampleIsland(island, x, z, depth, I = null) {
  const [ox, oz] = island.origin;
  const fx = ((x - ox) / island.meters) * island.nx - 0.5;
  const fz = ((z - oz) / island.meters) * island.ny - 0.5;
  if (fx < -0.5 || fz < -0.5 || fx > island.nx - 0.5 || fz > island.ny - 0.5) return I ? sandbarBed(x, z, depth, I) : -depth;
  const x0 = Math.max(0, Math.min(island.nx - 1, Math.floor(fx)));
  const z0 = Math.max(0, Math.min(island.ny - 1, Math.floor(fz)));
  const x1 = Math.min(island.nx - 1, x0 + 1);
  const z1 = Math.min(island.ny - 1, z0 + 1);
  const tx = Math.min(1, Math.max(0, fx - x0));
  const tz = Math.min(1, Math.max(0, fz - z0));
  const h00 = island.heights[z0 * island.nx + x0];
  const h10 = island.heights[z0 * island.nx + x1];
  const h01 = island.heights[z1 * island.nx + x0];
  const h11 = island.heights[z1 * island.nx + x1];
  const h = (h00 * (1 - tx) + h10 * tx) * (1 - tz) + (h01 * (1 - tx) + h11 * tx) * tz;
  return h < -190 ? -depth : h;
}

// 0 = blocked, 1 = lit. A few rays so the edge is soft. Rebaked when the sun moves.
export function bakeShadow(heights, nx, ny, span, sun, depth = 40) {
  const out = new Float32Array(nx * ny);
  const cell = span / nx;
  const sx0 = sun[0];
  const sy = sun[1];
  const sz0 = sun[2];
  const horiz = Math.hypot(sx0, sz0);
  // No light above the horizon: leave the map lit. A flat night fill on the
  // land was a dark disc, and a fill of the whole grid was a dark square.
  // The caller passes the moon once the sun has set, so the dome still shades.
  if (!(sy > 0.03) || horiz < 1e-4) {
    out.fill(1);
    return out;
  }
  const base = Math.atan2(sz0, sx0);
  const rise = sy / horiz;
  const steps = 24;
  for (let j = 0; j < ny; j += 1) {
    for (let i = 0; i < nx; i += 1) {
      const h0 = heights[j * nx + i];
      let blocked = 0;
      for (let k = -1; k <= 1; k += 1) {
        const ang = base + k * 0.12;
        const dx = Math.cos(ang);
        const dz = Math.sin(ang);
        for (let s = 1; s <= steps; s += 1) {
          const dist = s * cell * 1.6;
          const ix = Math.round(i + (dx * dist) / cell);
          const iy = Math.round(j + (dz * dist) / cell);
          if (ix < 0 || iy < 0 || ix >= nx || iy >= ny) break;
          if (heights[iy * nx + ix] > h0 + dist * rise + 0.2) {
            blocked += 1;
            break;
          }
        }
      }
      let lit = 1 - blocked / 3;
      // The open floor is not in the island's shadow. A hard cutoff at the
      // stored map was the dark square around the bank.
      if (h0 <= -depth + 0.75) lit = 1;
      const u = (i + 0.5) / nx;
      const v = (j + 0.5) / ny;
      const edge = Math.min(u, 1 - u, v, 1 - v) / 0.05;
      const f = Math.min(1, Math.max(0, edge));
      out[j * nx + i] = lit * f + (1 - f);
    }
  }
  return out;
}
