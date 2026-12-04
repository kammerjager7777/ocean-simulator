// The right-hand cards are one column, anchored at the bottom: the Sky & time dial, and over it
// the sea-state stack (#42). A layer
// toggle pops a card out, then the cards above it slide down into the gap.
// Turning it back on opens the gap first, then the card pops in.
import { ui } from "./core.js";

const BASE = 58;
const POP_OUT = 180;
const SLIDE = 250;
const POP_IN = 200;
const reduced = matchMedia("(prefers-reduced-motion: reduce)");

const slots = [
  { key: "solar", ids: ["solar-dial"], h: 156, gap: 12, layer: "tod" },
  // #42: the sea-state stack (seastate.js) is one column above the dial; its height is its own
  { key: "sea", ids: ["sea-stack"], h: 0, gap: 0, layer: null },
].map((s) => ({
  ...s,
  els: s.ids.map((id) => document.getElementById(id)).filter(Boolean),
  want: false,
  present: false,
  phase: "gone",
  bottom: BASE,
  settled: true,
  gen: 0,
  timer: 0,
})).filter((s) => s.els.length);

for (const s of slots) for (const el of s.els) el.classList.add("slot");

function wanted(s) {
  if (ui.clean) return false;
  if (!s.layer) return true;
  return !!ui.layers[s.layer];
}

function layout() {
  let y = BASE;
  for (const s of slots) {
    if (!s.present) continue;
    s.bottom = y;
    y += s.h + s.gap;
  }
}

function paint(s) {
  for (const el of s.els) {
    el.style.bottom = `${s.bottom}px`;
    el.classList.toggle("slot-hold", s.phase === "hold");
    el.classList.toggle("slot-gone", s.phase === "gone");
    el.classList.toggle("slot-pop-out", s.phase === "pop-out");
    el.classList.toggle("slot-pop-in", s.phase === "pop-in");
    const hidden = s.phase === "gone" || s.phase === "hold";
    el.setAttribute("aria-hidden", hidden ? "true" : "false");
  }
}

function paintAll() {
  layout();
  for (const s of slots) paint(s);
}

function later(s, gen, ms, fn) {
  s.timer = setTimeout(() => { if (s.gen === gen) fn(); }, ms);
}

function finishShown(s) {
  s.present = true;
  s.phase = "shown";
  s.settled = true;
  paint(s);
}

function finishGone(s) {
  s.present = false;
  s.phase = "gone";
  s.settled = true;
  paintAll();
}

function show(s, gen) {
  if (s.present && (s.phase === "pop-out" || s.phase === "shown" || s.phase === "pop-in")) {
    finishShown(s);
    return;
  }
  s.present = true;
  s.phase = "hold";
  s.settled = false;
  paintAll();
  later(s, gen, reduced.matches ? 0 : SLIDE, () => {
    if (!s.want) { hide(s, gen); return; }
    s.phase = "pop-in";
    paint(s);
    later(s, gen, reduced.matches ? 0 : POP_IN, () => {
      if (!s.want) { hide(s, gen); return; }
      finishShown(s);
    });
  });
}

function hide(s, gen) {
  if (!s.present || s.phase === "hold" || s.phase === "gone") {
    finishGone(s);
    return;
  }
  s.phase = "pop-out";
  s.present = true;
  s.settled = false;
  paint(s);
  later(s, gen, reduced.matches ? 0 : POP_OUT, () => {
    if (s.want) { show(s, gen); return; }
    finishGone(s);
  });
}

function sync() {
  let changed = false;
  for (const s of slots) {
    const want = wanted(s);
    // An in-flight pop keeps its timer. Restarting every frame cleared that
    // timer before the pop could finish, so the column never slid.
    if (want === s.want) continue;
    s.want = want;
    s.gen += 1;
    clearTimeout(s.timer);
    changed = true;
    if (reduced.matches) {
      s.present = want;
      s.phase = want ? "shown" : "gone";
      s.settled = true;
      continue;
    }
    if (want) show(s, s.gen);
    else hide(s, s.gen);
  }
  if (changed && reduced.matches) paintAll();
}

for (const s of slots) {
  s.want = wanted(s);
  s.present = s.want;
  s.phase = s.want ? "shown" : "gone";
}
paintAll();

// #109 each card of the sea-state stack is a layer of its own (core.js LAYERS, "card"): off, it leaves the column and
// the cards over it close up (the column is anchored at its foot)
const CARDS = [["presets", ".ss-presets"], ["sea", ".ss-sea"], ["water", ".ss-water"], ["weather", ".ss-weather"]];
const cardOn = {};
function syncCards() {
  for (const [k, sel] of CARDS) {
    if (!(k in ui.layers)) continue;
    const on = !!ui.layers[k];
    if (cardOn[k] === on) continue;
    const el = document.querySelector("#sea-stack " + sel); if (!el) continue;
    cardOn[k] = on; el.classList.toggle("ly-off", !on); el.setAttribute("aria-hidden", on ? "false" : "true");
  }
}

ui.register({ update() { syncCards(); sync(); } });
