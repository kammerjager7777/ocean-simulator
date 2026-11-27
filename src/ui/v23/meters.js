// Two fixed screen instruments above the time dial. They are not on the ocean,
// so a drag cannot orbit the camera, and they do not change size with the sea.
import { ui } from "./core.js";
import { skyAt } from "./sky.js";
import { SWELL_HEIGHTS } from "../../physics/shoreWaves.js";

const W = 400, H = 176, CHOP_W = 400;
// Wide chop box over two square boxes. Canvases are 2× the CSS size.
const CHOP_H = 176, BOX_W = 194, BOX_H = 176;
const chop = instrument("chop-inst", "Choppiness. Drag the wave up to sharpen, down to soften.", CHOP_H, CHOP_W);
const ageInst = instrument("age-inst", "Sea age. Drag left for a younger sea, right for an older swell.", BOX_H, BOX_W);
const curInst = instrument("cur-inst", "Current along the wind. Drag left against the wind, right with it.", BOX_H, BOX_W);
const clar = instrument("clar-inst", "Water clarity. Lower the disk for clearer water, raise it for murkier water. Secchi depth in metres.");
chop.el.style.cursor = "ns-resize";
ageInst.el.style.cursor = "ew-resize";
curInst.el.style.cursor = "ew-resize";
clar.el.style.cursor = "ns-resize";

function instrument(id, label, h = H, w = W) {
  const el = document.createElement("div");
  el.id = id;
  el.className = "sea-inst";
  el.tabIndex = 0;
  el.setAttribute("role", "slider");
  el.setAttribute("aria-label", label);
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  canvas.setAttribute("aria-hidden", "true");
  el.appendChild(canvas);
  ui.root.appendChild(el);
  return { el, ctx: canvas.getContext("2d"), h };
}
function clamp(v, a, b) { return Math.min(b, Math.max(a, v)); }
function srgb(c) {
  const f = (v) => {
    const s = v <= 0.0031308 ? 12.92 * v : 1.055 * v ** (1 / 2.4) - 0.055;
    return Math.round(clamp(s, 0, 1) * 255);
  };
  return `rgb(${f(c[0])},${f(c[1])},${f(c[2])})`;
}
function accent() {
  return srgb(skyAt(ui.todMin ?? 660).key.disc);
}
function caption(ctx, name, value, h = H, w = W) {
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
  ctx.font = "500 20px Barlow, sans-serif";
  ctx.fillStyle = (ui.theme && ui.theme.hudFace) || "#F6F8FF";
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillText(name, 18, 32);
  ctx.strokeStyle = accent();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(18, 42);
  ctx.lineTo(18 + Math.min(86, ctx.measureText(name).width), 42);
  ctx.stroke();
  ctx.font = "400 24px Geist Mono, ui-monospace, monospace";
  ctx.fillStyle = (ui.theme && ui.theme.hudFace) || "#F6F8FF";
  ctx.textAlign = "right";
  ctx.fillText(value, w - 18, 34);
}
function chopK() { return clamp(Number(ui.inputs.chop.value) / 2.5, 0, 1); }
const SEA_C = "#E8943A";
const SWELL_C = "#3EC6D4";
const ISLAND_SWELL = new URLSearchParams(location.search).get("island") === "1" && new URLSearchParams(location.search).get("shore") !== "0";
const MEAN_C = "#B0B4BC";
function fitLine(ctx, text, maxW) {
  if (ctx.measureText(text).width <= maxW) return text;
  let t = text;
  while (t.length > 1 && ctx.measureText(`${t}…`).width > maxW) t = t.slice(0, -1);
  return `${t}…`;
}
// Wind-sea on top of a longer swell. Age sets how many wind-sea crests fit
// across the card (young is short, old is one large crest) and how much swell shows.
function seaCurve(cycles, steep) {
  // Keep dx/du positive so a short young sea does not fold into a loop.
  const s = Math.min(0.12, 0.1 * steep) / Math.max(cycles, 1);
  const pts = [];
  for (let i = 0; i <= 140; i++) {
    const u = i / 140;
    const theta = -Math.PI + 2 * Math.PI * cycles * u;
    pts.push([u - s * Math.sin(theta), Math.cos(theta)]);
  }
  return pts;
}
const CHOP_AMP = 24, CHOP_MID = 82;
const WHY_Y = 122;
const chopGlow = { v: 0 }, clarGlow = { v: 0 };
function present(active, store) {
  const now = performance.now();
  if (active) { store.v = 1; store.t = now; return 1; }
  if (ui.reduced) { store.v = 0; store.t = now; return 0; }
  const dt = Math.min(0.1, Math.max(0, (now - (store.t || now)) / 1000));
  store.t = now;
  store.v *= Math.exp(-dt / 0.14);
  if (store.v < 0.04) store.v = 0;
  return store.v;
}
function drawChop() {
  const ctx = chop.ctx, k = chopK(), v = Number(ui.inputs.chop.value);
  const st = window.__steep || {};
  const age = Number.isFinite(st.age) ? st.age : 0.28;
  const swell = Number.isFinite(st.swell) ? st.swell : age;
  // With the island on the swell is a sea of its own (shoreWaves.js): its line is the swell that
  // is drawn now, flat when there is none and full height at the
  // swell's top height (SWELL_HEIGHTS[1], 2.5 m).
  const drawn = ISLAND_SWELL && Number.isFinite(st.swellHs) ? Math.min(1, Math.max(0, st.swellHs / SWELL_HEIGHTS[1])) : -1;
  caption(ctx, "CHOP", v.toFixed(1), CHOP_H, CHOP_W);
  ctx.font = "500 13px Barlow, sans-serif";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  const legend = [[SEA_C, "wind-sea"], [SWELL_C, "swell"], [MEAN_C, "mean"]];
  let lx = 132;
  for (const [color, label] of legend) {
    ctx.fillStyle = color;
    if (label === "mean") {
      ctx.fillRect(lx, 25, 12, 2);
      lx += 16;
    } else {
      ctx.beginPath();
      ctx.arc(lx + 4, 26, 3.4, 0, Math.PI * 2);
      ctx.fill();
      lx += 12;
    }
    ctx.fillStyle = "rgba(246,248,255,0.92)";
    ctx.fillText(label, lx, 26);
    lx += ctx.measureText(label).width + 12;
  }
  const x0 = 28, x1 = CHOP_W - 28;
  const place = (raw, amp) => raw.map(([x, y]) => [x0 + clamp(x, -0.02, 1.02) * (x1 - x0), CHOP_MID - y * amp]);
  const swellRaw = seaCurve(1, 0.15);
  const raw = seaCurve(1 + (1 - age), k);
  const stroke = (list, style, width, dash) => {
    if (list.length < 2) return;
    ctx.beginPath();
    ctx.moveTo(list[0][0], list[0][1]);
    for (let i = 1; i < list.length; i++) ctx.lineTo(list[i][0], list[i][1]);
    ctx.strokeStyle = style;
    ctx.lineWidth = width;
    ctx.lineJoin = "miter";
    ctx.miterLimit = 12;
    ctx.lineCap = "butt";
    ctx.setLineDash(dash || []);
    ctx.stroke();
    ctx.setLineDash([]);
  };
  const hot = present(!!chopDrag, chopGlow);
  ctx.strokeStyle = MEAN_C;
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.moveTo(x0, CHOP_MID);
  ctx.lineTo(x1, CHOP_MID);
  ctx.stroke();
  const swellAmp = drawn >= 0 ? CHOP_AMP * 0.8 * drawn : CHOP_AMP * (0.42 + 0.38 * swell);
  const seaAmp = CHOP_AMP * (0.72 + 0.28 * k);
  const swellPts = place(swellRaw, swellAmp);
  stroke(swellPts, SWELL_C, 1.6);
  const pts = place(raw, seaAmp);
  stroke(pts, SEA_C, 2.6 + hot * 0.5);
  stroke(pts.filter((_, i) => raw[i][1] > 0.86), "#FFD7A8", 2.2 + hot);
  let half = 0;
  const above = pts.filter((_, i) => raw[i][1] >= 0.5);
  if (above.length > 1) half = (above[above.length - 1][0] - above[0][0]) / 2;
  ui.debug.chopInst = {
    v, k, amp: CHOP_AMP, crest: 1, trough: -1, crestHalfWidth: half,
    crestY: CHOP_MID - CHOP_AMP, troughY: CHOP_MID + CHOP_AMP, hot,
  };
  chop.el.setAttribute("aria-valuemin", "0");
  chop.el.setAttribute("aria-valuemax", "2.5");
  chop.el.setAttribute("aria-valuenow", v.toFixed(1));
  chop.el.setAttribute("aria-valuetext", `${v.toFixed(1)} choppiness`);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, WHY_Y, CHOP_W, CHOP_H - WHY_Y);
  const why = (window.__steep && window.__steep.why) || "";
  const maxW = CHOP_W - 28;
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillStyle = (ui.theme && ui.theme.hudFace) || "#F6F8FF";
  ctx.font = "400 16px Geist Mono, ui-monospace, monospace";
  let lines = [why];
  let size = 16;
  if (ctx.measureText(why).width > maxW) {
    size = 14;
    ctx.font = "400 14px Geist Mono, ui-monospace, monospace";
    const parts = why.split(", ");
    let line1 = parts[0];
    let i = 1;
    while (i < parts.length && ctx.measureText(`${line1}, ${parts[i]}`).width <= maxW) {
      line1 = `${line1}, ${parts[i]}`;
      i += 1;
    }
    const line2 = parts.slice(i).join(", ");
    lines = line2 ? [line1, fitLine(ctx, line2, maxW)] : [fitLine(ctx, line1, maxW)];
  }
  if (lines.length === 1) ctx.fillText(lines[0], 14, (WHY_Y + CHOP_H) / 2);
  else {
    ctx.fillText(lines[0], 14, WHY_Y + 16);
    ctx.fillText(lines[1], 14, WHY_Y + 36);
  }
  ui.debug.chopWhy = { why, lines, size, maxW };
  drawAgeGlyph(present(!!ageDrag, ageGlow));
  drawCurGlyph(present(!!curDrag, curGlow));
}
function ageWord(age) { return age >= 0.72 ? "old" : age < 0.4 ? "young" : "building"; }
function curWord(cur) { return Math.abs(cur) < 0.15 ? "still" : `${cur < 0 ? "against" : "with"} ${Math.abs(cur).toFixed(1)}`; }
function glyphLabel(ctx, text, x, y, size = 20) {
  ctx.font = `500 ${size}px Barlow, sans-serif`;
  ctx.fillStyle = (ui.theme && ui.theme.hudFace) || "#F6F8FF";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(text, x, y);
}
function plate(ctx) {
  const w = ctx.canvas.width, h = ctx.canvas.height;
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, w, h);
}
function drawAgeGlyph(hot) {
  const ctx = ageInst.ctx;
  plate(ctx);
  const age = ui.inputs.age ? Number(ui.inputs.age.value) : 0.28;
  const cx = BOX_W / 2, cy = 68, r = 32;
  ctx.strokeStyle = "rgba(214,218,224,0.55)";
  ctx.lineWidth = 1.8;
  ctx.beginPath();
  ctx.arc(cx, cy, r, Math.PI * 0.8, Math.PI * 2.2, false);
  ctx.stroke();
  const a = Math.PI * 0.8 + age * Math.PI * 1.4;
  ctx.strokeStyle = hot > 0.04 ? accent() : "rgba(246,248,255,0.95)";
  ctx.lineWidth = 2.2 + hot;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(cx + Math.cos(a) * (r - 5), cy + Math.sin(a) * (r - 5));
  ctx.stroke();
  ctx.fillStyle = accent();
  ctx.beginPath();
  ctx.arc(cx, cy, 3, 0, Math.PI * 2);
  ctx.fill();
  glyphLabel(ctx, "age", cx, cy + r + 16, 18);
  glyphLabel(ctx, ageWord(age), cx, cy + r + 34, 18);
  ageInst.el.setAttribute("aria-valuemin", "0");
  ageInst.el.setAttribute("aria-valuemax", "1");
  ageInst.el.setAttribute("aria-valuenow", age.toFixed(2));
  ageInst.el.setAttribute("aria-valuetext", `sea age ${ageWord(age)}`);
}
function drawCurGlyph(hot) {
  const ctx = curInst.ctx;
  plate(ctx);
  const cur = ui.inputs.cur ? Number(ui.inputs.cur.value) : 0;
  const still = Math.abs(cur) < 0.15;
  const dir = cur < 0 ? -1 : 1;
  const n = still ? 0 : Math.min(3, 1 + Math.round(Math.abs(cur) / 1.2));
  const cy = 90, cx = BOX_W / 2;
  glyphLabel(ctx, "current", cx, cy - 34, 18);
  ctx.strokeStyle = hot > 0.04 ? accent() : "rgba(214,218,224,0.9)";
  ctx.lineWidth = 2.2 + hot * 0.6;
  ctx.lineJoin = "miter";
  ctx.lineCap = "butt";
  if (still) {
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy);
    ctx.lineTo(cx + 26, cy);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(cx, cy, 3.5, 0, Math.PI * 2);
    ctx.stroke();
  } else {
    for (let i = 0; i < n; i++) {
      const x = cx + dir * (i - (n - 1) / 2) * 22;
      ctx.beginPath();
      ctx.moveTo(x - dir * 8, cy - 10);
      ctx.lineTo(x + dir * 8, cy);
      ctx.lineTo(x - dir * 8, cy + 10);
      ctx.stroke();
    }
  }
  glyphLabel(ctx, curWord(cur), cx, cy + 30, 18);
  curInst.el.setAttribute("aria-valuemin", "-3");
  curInst.el.setAttribute("aria-valuemax", "3");
  curInst.el.setAttribute("aria-valuenow", cur.toFixed(1));
  curInst.el.setAttribute("aria-valuetext", `current ${curWord(cur)}`);
}
function chopCanvasPos(e) {
  const r = chop.el.getBoundingClientRect();
  const canvas = chop.el.querySelector("canvas");
  return {
    x: ((e.clientX - r.left) / r.width) * canvas.width,
    y: ((e.clientY - r.top) / r.height) * canvas.height,
  };
}
function chopHit(e) {
  return chopCanvasPos(e).y >= WHY_Y ? "why" : "wave";
}
const COL = { x: 156, w: 88, top: 52, bot: 162 };
function clarT(z = Number(ui.inputs.clarity.value)) { return clamp((z - 3) / 37, 0, 1); }
function drawClar() {
  const ctx = clar.ctx, z = Number(ui.inputs.clarity.value), t = clarT(z);
  caption(ctx, "CLARITY", `${Math.round(z)} m`);
  const { x, w, top, bot } = COL;
  ctx.save();
  ctx.beginPath();
  ctx.rect(x, top, w, bot - top);
  ctx.clip();
  ctx.fillStyle = "#141c18";
  ctx.fillRect(x, top, w, bot - top);
  const yDisk = top + 16 + t * (bot - top - 32);
  const veil = ctx.createLinearGradient(0, top, 0, yDisk);
  veil.addColorStop(0, `rgba(176, 214, 224, ${0.16 + 0.62 * t})`);
  veil.addColorStop(1, `rgba(46, 96, 112, ${0.04 + 0.28 * t})`);
  ctx.fillStyle = veil;
  ctx.fillRect(x, top, w, Math.max(0, yDisk - top));
  ctx.restore();
  ctx.strokeStyle = accent();
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(x, top);
  ctx.lineTo(x + w, top);
  ctx.stroke();
  const cx = x + w / 2, r = 15, fade = 1 - 0.8 * t;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, yDisk, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.globalAlpha = fade;
  for (let q = 0; q < 4; q++) {
    ctx.fillStyle = q % 2 ? "#161616" : "#F4F7FB";
    ctx.beginPath();
    ctx.moveTo(cx, yDisk);
    ctx.arc(cx, yDisk, r, q * Math.PI / 2, (q + 1) * Math.PI / 2);
    ctx.closePath();
    ctx.fill();
  }
  ctx.restore();
  const hot = present(clarDrag, clarGlow);
  ctx.strokeStyle = hot > 0.04 ? accent() : "rgba(246,248,255,0.96)";
  ctx.lineWidth = 1.7 + hot * 1.1;
  ctx.beginPath();
  ctx.arc(cx, yDisk, r, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(cx - 24, yDisk);
  ctx.lineTo(cx + 24, yDisk);
  ctx.stroke();
  ui.debug.clarInst = {
    z, t, diskY: yDisk, diskAlpha: fade, gripAlpha: 0.96,
    columnTop: top, columnBot: bot, columnH: bot - top, hot,
  };
  clar.el.setAttribute("aria-valuemin", "3");
  clar.el.setAttribute("aria-valuemax", "40");
  clar.el.setAttribute("aria-valuenow", String(Math.round(z)));
  clar.el.setAttribute("aria-valuetext", `${Math.round(z)} metres Secchi`);
}
let chopDrag = null, ageDrag = null, curDrag = null, holdChop = 0;
const ageGlow = { v: 0 }, curGlow = { v: 0 };
function followSea() { if (typeof ui.clearChopOverride === "function") ui.clearChopOverride(); }
const chopInfoBtn = document.createElement("button");
chopInfoBtn.type = "button";
chopInfoBtn.id = "chop-card-info";
chopInfoBtn.textContent = "i";
chopInfoBtn.title = "What the curves mean";
chopInfoBtn.setAttribute("aria-label", "What the chop curves mean");
chopInfoBtn.setAttribute("aria-expanded", "false");
chop.el.appendChild(chopInfoBtn);
chopInfoBtn.addEventListener("pointerdown", (e) => e.stopPropagation());
chopInfoBtn.addEventListener("click", (e) => {
  e.stopPropagation();
  e.preventDefault();
  if (typeof ui.openChopNote === "function") ui.openChopNote(chopInfoBtn);
});
chop.el.addEventListener("pointerdown", (e) => {
  if (e.target === chopInfoBtn) return;
  e.stopPropagation();
  e.preventDefault();
  chop.el.focus({ preventScroll: true });
  chop.el.setPointerCapture(e.pointerId);
  if (chopHit(e) === "why") return;
  if (performance.now() < holdChop) return;
  chopDrag = { y: e.clientY, v: Number(ui.inputs.chop.value), moved: false };
});
chop.el.addEventListener("pointermove", (e) => {
  if (!chopDrag) {
    chop.el.style.cursor = chopHit(e) === "why" ? "pointer" : "ns-resize";
    return;
  }
  e.stopPropagation();
  if (performance.now() < holdChop) return;
  if (Math.abs(e.clientY - chopDrag.y) < 4) return;
  chopDrag.moved = true;
  const v = clamp(Math.round((chopDrag.v + (chopDrag.y - e.clientY) / 64 * 2.5) * 10) / 10, 0, 2.5);
  ui.set("chop", v.toFixed(1));
});
chop.el.addEventListener("pointerup", (e) => {
  if (chopHit(e) === "why" && window.__steep && window.__steep.override) followSea();
  chopDrag = null;
  e.stopPropagation();
});
chop.el.addEventListener("pointercancel", () => { chopDrag = null; });
chop.el.addEventListener("lostpointercapture", () => { chopDrag = null; });
chop.el.addEventListener("dblclick", (e) => {
  if (chopHit(e) !== "wave") return;
  e.preventDefault();
  e.stopPropagation();
  holdChop = performance.now() + 450;
  chopDrag = null;
  followSea();
});
ageInst.el.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  e.preventDefault();
  ageInst.el.focus({ preventScroll: true });
  ageInst.el.setPointerCapture(e.pointerId);
  ageDrag = { x: e.clientX, v: Number(ui.inputs.age.value) };
});
ageInst.el.addEventListener("pointermove", (e) => {
  if (!ageDrag) return;
  e.stopPropagation();
  const v = clamp(Math.round((ageDrag.v + (e.clientX - ageDrag.x) / 160) * 100) / 100, 0, 1);
  ui.set("age", String(v));
});
const ageUp = (e) => { ageDrag = null; if (e) e.stopPropagation(); };
ageInst.el.addEventListener("pointerup", ageUp);
ageInst.el.addEventListener("pointercancel", ageUp);
ageInst.el.addEventListener("lostpointercapture", ageUp);
ageInst.el.addEventListener("keydown", (e) => {
  const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!dir) return;
  const step = e.shiftKey ? 0.1 : 0.02;
  ui.set("age", String(clamp(Math.round((Number(ui.inputs.age.value) + dir * step) * 100) / 100, 0, 1)));
  e.preventDefault();
  e.stopPropagation();
});
curInst.el.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  e.preventDefault();
  curInst.el.focus({ preventScroll: true });
  curInst.el.setPointerCapture(e.pointerId);
  curDrag = { x: e.clientX, v: Number(ui.inputs.cur.value) };
});
curInst.el.addEventListener("pointermove", (e) => {
  if (!curDrag) return;
  e.stopPropagation();
  const v = clamp(Math.round((curDrag.v + (e.clientX - curDrag.x) / 36) * 10) / 10, -3, 3);
  ui.set("cur", String(v));
});
const curUp = (e) => { curDrag = null; if (e) e.stopPropagation(); };
curInst.el.addEventListener("pointerup", curUp);
curInst.el.addEventListener("pointercancel", curUp);
curInst.el.addEventListener("lostpointercapture", curUp);
curInst.el.addEventListener("keydown", (e) => {
  const dir = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
  if (!dir) return;
  const step = e.shiftKey ? 0.5 : 0.1;
  ui.set("cur", String(clamp(Math.round((Number(ui.inputs.cur.value) + dir * step) * 10) / 10, -3, 3)));
  e.preventDefault();
  e.stopPropagation();
});

function clarityAt(clientY) {
  const r = clar.el.getBoundingClientRect();
  const y = (clientY - r.top) * (H / r.height);
  const y0 = COL.top + 16, y1 = COL.bot - 16;
  return 3 + clamp((y - y0) / (y1 - y0), 0, 1) * 37;
}
let clarDrag = false;
clar.el.addEventListener("pointerdown", (e) => {
  e.stopPropagation();
  e.preventDefault();
  clar.el.focus({ preventScroll: true });
  clar.el.setPointerCapture(e.pointerId);
  clarDrag = true;
  ui.set("clarity", Math.round(clarityAt(e.clientY) * 10) / 10);
});
clar.el.addEventListener("pointermove", (e) => {
  if (!clarDrag) return;
  e.stopPropagation();
  ui.set("clarity", Math.round(clarityAt(e.clientY) * 10) / 10);
});
const clarUp = (e) => { clarDrag = false; e.stopPropagation(); };
clar.el.addEventListener("pointerup", clarUp);
clar.el.addEventListener("pointercancel", clarUp);

ui.slider("Water clarity", () => [Number(ui.inputs.clarity.value), `${Math.round(Number(ui.inputs.clarity.value))} metres Secchi depth`], (e) => {
  if (!/Arrow(Up|Down)/.test(e.key)) return false;
  ui.set("clarity", Math.min(40, Math.max(3, Math.round(Number(ui.inputs.clarity.value) + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 5 : 1)))));
  return true;
});
ui.slider("Choppiness", () => [Number(ui.inputs.chop.value), Number(ui.inputs.chop.value).toFixed(1)], (e) => {
  if (!/Arrow(Left|Right|Up|Down)/.test(e.key)) return false;
  const up = e.key === "ArrowUp" || e.key === "ArrowRight";
  ui.set("chop", Math.min(2.5, Math.max(0, Math.round((Number(ui.inputs.chop.value) + (up ? 1 : -1) * (e.shiftKey ? 0.5 : 0.1)) * 10) / 10)).toFixed(1));
  return true;
});
ui.register({
  draw() {
    const on = !ui.clean;
    if (!on) { chopDrag = null; ageDrag = null; curDrag = null; clarDrag = false; }
    chop.el.classList.toggle("on", on);
    ageInst.el.classList.toggle("on", on);
    curInst.el.classList.toggle("on", on);
    clar.el.classList.toggle("on", on);
    if (!on) return;
    drawChop();
    drawClar();
  },
  hide() {
    chopDrag = null; ageDrag = null; curDrag = null; clarDrag = false;
  },
});
