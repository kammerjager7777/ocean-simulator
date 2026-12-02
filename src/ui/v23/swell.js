// #39 / #42: the swell's page state. The Swell section of the SEA STATE card (seastate.js) and the
// compass's cyan arrow (arrow.js) both read and set it through here.
// Until a field is touched the swell follows the sea age and wind (swellFromSea; the card's
// "Follows wind" lock is on; #70 with the island off only its height and period do, the bearing
// is fixed from SSW 200, swellDerived); once one is, that field is the user's (swellUser), rides in the address,
// and the age no longer moves it. Relock (or a double-click on a drum) hands them all back.
import { ui } from "./core.js";
import { writeSwellParams } from "./share.js";
import { SWELL_SPREAD_DEFAULT, swellDerived, swellUser, resolveSwell, swellLocked } from "../../physics/shoreWaves.js";

export const SWELL_C = "#3EC6D4";
function wrap(deg) { return ((Math.round(deg) % 360) + 360) % 360; }

// The swell as drawn now: the user's fields over the sea's. dirDeg is toward, like the wind's
// control; fromDeg is where it comes from (the compass arrow's bearing). spread: 0 Clean .. 1 Mixed.
export function swellView() {
  const age = ui.inputs.age ? Number(ui.inputs.age.value) : 0.28;
  const spd = Number(ui.inputs.spd.value), wdir = Number(ui.inputs.dir.value);
  // #70: swellDerived, so the card and the compass show the bearing main.js draws (fixed with the island off).
  const s = resolveSwell(swellDerived(age, spd, (wdir * Math.PI) / 180), swellUser);
  const dirDeg = wrap((s.dir * 180) / Math.PI);
  return { on: s.on, height: s.height, period: s.period, dirDeg, fromDeg: wrap(dirDeg + 180), spread: swellUser.spread !== null && swellUser.spread !== undefined ? swellUser.spread : SWELL_SPREAD_DEFAULT, spreadRad: s.spread, locked: swellLocked(swellUser), user: swellUser };
}
function writeAddress() {
  try {
    const u = new URL(location.href);
    writeSwellParams(u.searchParams, swellUser);
    history.replaceState(history.state, "", u.toString());
  } catch { /* a file: page */ }
}
// Take a field over (or hand it back with null) and keep the address in step, so a reload and
// Copy link carry it.
export function setSwellUser(field, v) {
  const next = v === null ? null : Number(v);
  if (swellUser[field] === next) return;
  swellUser[field] = next;
  writeAddress();
}
// Several fields at once, one address write (a preset, Relock). write: false leaves the address to
// the caller (a preset writes it once with its other fields).
export function setSwellUserMany(fields, write = true) {
  for (const [k, v] of Object.entries(fields)) swellUser[k] = v === null ? null : Number(v);
  if (write) writeAddress();
}
// Relock: every field back to the wind sea.
export function relockSwell() { setSwellUserMany({ height: null, period: null, dir: null, spread: null }); }
