// #39: the Swell box, top of the right-hand stack (island only). Two drums in one card, like the
// wind card's speed drum: height on the left, period on the right. Drag or flick each up and down,
// or step it with the arrow keys. Its direction is the cyan arrow on the compass (arrow.js).
// Until a field is touched it shows the swell the sea age and wind make (swellFromSea); once it
// is, that field is the user's (swellUser), rides in the address, and the age no longer moves it.
// Double-click a drum to hand it back to the sea.
import { ui } from "./core.js";
import { skyAt } from "./sky.js";
import { sample, release, cancel, velocity } from "./coast.js";
import { writeSwellParams } from "./share.js";
import { SHORE_ON, SWELL_LIMITS, swellFromSea, swellUser, resolveSwell } from "../../physics/shoreWaves.js";

export const SWELL_C = "#3EC6D4";
const CARD_W = 400, CARD_H = 176;
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function wrap(deg) { return ((Math.round(deg) % 360) + 360) % 360; }

// The swell as drawn now: the user's fields over the sea's. dirDeg is toward, like the wind's.
export function swellView() {
  const age = ui.inputs.age ? Number(ui.inputs.age.value) : 0.28;
  const spd = Number(ui.inputs.spd.value), wdir = Number(ui.inputs.dir.value);
  const s = resolveSwell(swellFromSea(age, spd, (wdir * Math.PI) / 180), swellUser);
  return { on: SHORE_ON && s.on, height: s.height, period: s.period, dirDeg: wrap((s.dir * 180) / Math.PI), user: swellUser };
}
// Take a field over (or hand it back with null) and keep the address in step, so a reload and
// Copy link carry it.
export function setSwellUser(field, v) {
  const next = v === null ? null : Number(v);
  if (swellUser[field] === next) return;
  swellUser[field] = next;
  try {
    const u = new URL(location.href);
    writeSwellParams(u.searchParams, swellUser);
    history.replaceState(history.state, "", u.toString());
  } catch { /* a file: page */ }
}

const FIELDS = {
  height: { step: 0.1, big: 0.5, lo: SWELL_LIMITS.height[0], hi: SWELL_LIMITS.height[1], perPx: 0.0125, unit: "m", name: "height", coast: { maxAbs: 1.4, ignore: 0.3, stop: 0.035 } },
  period: { step: 0.5, big: 2, lo: SWELL_LIMITS.period[0], hi: SWELL_LIMITS.period[1], perPx: 0.05, unit: "s", name: "period", coast: { maxAbs: 5.6, ignore: 1.2, stop: 0.14 } },
};
const snap = (f, v) => Number((Math.round(clamp(v, f.lo, f.hi) / f.step) * f.step).toFixed(2));
const fmt = (v) => (Math.abs(v * 10 - Math.round(v * 10)) < 1e-6 ? v.toFixed(1) : v.toFixed(2));

let el = null, ctx = null;
const half = {};
if (SHORE_ON) {
  el = document.createElement("div");
  el.id = "swell-inst";
  el.className = "sea-inst";
  const canvas = document.createElement("canvas");
  canvas.width = CARD_W;
  canvas.height = CARD_H;
  canvas.setAttribute("aria-hidden", "true");
  el.appendChild(canvas);
  ctx = canvas.getContext("2d");
  for (const key of ["height", "period"]) {
    const f = FIELDS[key];
    const h = document.createElement("div");
    h.className = `sw-half sw-${key}`;
    h.tabIndex = 0;
    h.setAttribute("role", "slider");
    h.setAttribute("aria-label", key === "height"
      ? "Swell height. Drag or flick up and down, or use the arrow keys. Double-click to follow the sea age."
      : "Swell period. Drag or flick up and down, or use the arrow keys. Double-click to follow the sea age.");
    el.appendChild(h);
    const st = { el: h, f, key, drag: null, live: 0, glow: 0 };
    half[key] = st;
    const publish = (v) => { st.live = clamp(v, f.lo, f.hi); setSwellUser(key, snap(f, st.live)); };
    st.publish = publish;
    h.addEventListener("pointerdown", (e) => {
      e.stopPropagation();
      e.preventDefault();
      h.focus({ preventScroll: true });
      h.setPointerCapture(e.pointerId);
      cancel(`sw-${key}`);
      st.live = swellView()[key];
      st.drag = { y: e.clientY, v: st.live };
      sample(`sw-${key}`, st.live, performance.now());
    });
    h.addEventListener("pointermove", (e) => {
      if (!st.drag) return;
      e.stopPropagation();
      if (!st.drag.moved && Math.abs(e.clientY - st.drag.y) < 3) return;
      st.drag.moved = true;
      publish(st.drag.v + (st.drag.y - e.clientY) * f.perPx);
      sample(`sw-${key}`, st.live, performance.now());
    });
    const end = (e) => {
      if (st.drag && st.drag.moved) release(`sw-${key}`, { min: f.lo, max: f.hi, tau: 0.3, ...f.coast, on: publish });
      st.drag = null;
      if (e) e.stopPropagation();
    };
    h.addEventListener("pointerup", end);
    h.addEventListener("pointercancel", () => { st.drag = null; cancel(`sw-${key}`); });
    h.addEventListener("lostpointercapture", () => { st.drag = null; });
    h.addEventListener("wheel", (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancel(`sw-${key}`);
      publish(snap(f, swellView()[key] + (e.deltaY < 0 ? -f.step : f.step)));
    }, { passive: false });
    h.addEventListener("keydown", (e) => {
      const d = e.key === "ArrowUp" || e.key === "ArrowRight" ? 1 : e.key === "ArrowDown" || e.key === "ArrowLeft" ? -1 : 0;
      if (!d) return;
      cancel(`sw-${key}`);
      publish(snap(f, swellView()[key] + d * (e.shiftKey ? f.big : f.step)));
      e.preventDefault();
      e.stopPropagation();
    });
    h.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      cancel(`sw-${key}`);
      st.drag = null;
      setSwellUser(key, null);
    });
  }
  ui.root.appendChild(el);
}

function srgb(c) {
  const g = (v) => {
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(clamp(s, 0, 1) * 255);
  };
  return `rgb(${g(c[0])},${g(c[1])},${g(c[2])})`;
}
function accent() { return srgb(skyAt(ui.todMin ?? 660).key.disc); }
function faceInk() { return (ui.theme && ui.theme.hudFace) || "#F6F8FF"; }

function drum(st, value, cx, dim) {
  const { f } = st;
  if (!st.drag && velocity(`sw-${st.key}`) === 0) st.live = value;
  if (st.drag || velocity(`sw-${st.key}`)) st.glow = 1;
  else st.glow = ui.reduced ? 0 : st.glow * Math.exp(-(ui.dt || 0.016) / 0.14);
  const mid = 126, row = 32;
  ctx.globalAlpha = dim;
  ctx.font = "500 17px Barlow, sans-serif";
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = faceInk();
  const own = swellUser[st.key] !== null;
  const sub = own ? f.name : `${f.name} · sea`;
  ctx.fillText(sub, cx, 72);
  ctx.strokeStyle = "rgba(246,248,255,0.35)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx - 74, mid - 18);
  ctx.lineTo(cx + 74, mid - 18);
  ctx.moveTo(cx - 74, mid + 18);
  ctx.lineTo(cx + 74, mid + 18);
  ctx.stroke();
  ctx.textBaseline = "middle";
  const base = Math.round(st.live / f.step);
  for (let k = base - 3; k <= base + 3; k++) {
    const s = k * f.step;
    if (s < f.lo - 1e-6 || s > f.hi + 1e-6) continue;
    if (Math.abs(s - value) < f.step * 0.6) continue;
    const dy = (st.live - s) * (row / f.step);
    if (Math.abs(dy) > 48) continue;
    const near = 1 - Math.min(1, Math.abs(dy) / 48);
    ctx.globalAlpha = dim * (0.14 + 0.42 * near * near);
    ctx.font = "400 15px Geist Mono, ui-monospace, monospace";
    ctx.fillStyle = faceInk();
    ctx.fillText(s.toFixed(1), cx, mid + dy);
  }
  const num = fmt(value);
  const dy = (st.live - value) * (row / f.step);
  ctx.globalAlpha = dim;
  ctx.font = "400 30px Geist Mono, ui-monospace, monospace";
  const nw = ctx.measureText(num).width;
  ctx.font = "500 18px Barlow, sans-serif";
  const uw = ctx.measureText(f.unit).width;
  const left = cx - (nw + 8 + uw) / 2;
  ctx.textAlign = "left";
  ctx.font = "400 30px Geist Mono, ui-monospace, monospace";
  ctx.fillStyle = st.glow > 0.08 ? accent() : faceInk();
  ctx.fillText(num, left, mid + dy);
  ctx.font = "500 18px Barlow, sans-serif";
  ctx.fillStyle = faceInk();
  ctx.fillText(f.unit, left + nw + 8, mid + dy);
  ctx.globalAlpha = 1;
}

function draw() {
  const v = swellView();
  ctx.clearRect(0, 0, CARD_W, CARD_H);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, CARD_W, CARD_H);
  ctx.font = "500 20px Barlow, sans-serif";
  ctx.fillStyle = faceInk();
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText("SWELL", 18, 32);
  ctx.strokeStyle = accent();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(18, 42);
  ctx.lineTo(18 + ctx.measureText("SWELL").width, 42);
  ctx.stroke();
  // Right of the name: the heading it runs toward, with a cyan dot for the compass arrow.
  const head = v.on ? `${String(v.dirDeg).padStart(3, "0")}°` : "off";
  ctx.font = "400 22px Geist Mono, ui-monospace, monospace";
  ctx.textAlign = "right";
  ctx.fillText(head, CARD_W - 18, 34);
  const hw = ctx.measureText(head).width;
  ctx.fillStyle = SWELL_C;
  ctx.globalAlpha = v.on ? 1 : 0.5;
  ctx.beginPath();
  ctx.arc(CARD_W - 18 - hw - 12, 27, 4.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.strokeStyle = "rgba(246,248,255,0.28)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(CARD_W / 2, 56);
  ctx.lineTo(CARD_W / 2, 164);
  ctx.stroke();
  drum(half.height, v.height, CARD_W / 4, 1);
  drum(half.period, v.period, (CARD_W * 3) / 4, v.on ? 1 : 0.45);
  for (const key of ["height", "period"]) {
    const st = half[key], val = v[key];
    st.el.setAttribute("aria-valuemin", String(st.f.lo));
    st.el.setAttribute("aria-valuemax", String(st.f.hi));
    st.el.setAttribute("aria-valuenow", fmt(val));
    st.el.setAttribute("aria-valuetext", key === "height"
      ? (val > 0.005 ? `${fmt(val)} metres` : "off")
      : `${fmt(val)} seconds`);
  }
  ui.debug.swellInst = { ...v, user: { ...swellUser }, liveH: half.height.live, liveT: half.period.live };
}

if (SHORE_ON) {
  ui.register({
    draw() {
      const on = !ui.clean;
      el.classList.toggle("on", on);
      if (!on) {
        for (const st of Object.values(half)) { st.drag = null; cancel(`sw-${st.key}`); }
        return;
      }
      draw();
    },
    hide() { el.classList.remove("on"); for (const st of Object.values(half)) st.drag = null; },
  });
}
