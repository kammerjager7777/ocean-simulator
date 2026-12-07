// v0.14 #131 stage 2b: frames, box stats and frame rates of the FLIP breaker boxes in the live island sim.
// node tools/flip-live-shots.mjs <outDir> [--port 4620] [--q "island=1&islandtype=beach&swellH=2&swellT=8"]
//   [--mode shots|fps|watch] [--size 1600x900] [--t0 6] [--maxT 60]
//   shots: flip on, then (unless --off 0) the same sim times and cameras with flip off (the mesh lip).
//     [--rel -2,-1,0,0.5,1,...]  s after the box's break   [--views side,three,top]   [--flipq "flipview=particles"]
//     [--cam side=ex,ey,ez:tx,ty,tz:fov]  eye and target, metres from the crest's middle (along heading, up, along crest)
//   fps: flip on and off turn about (--reps 2; [--retry N] [--busy 15]: a rep run while other browsers used over 15 % CPU is run again), each --secs 10 of wall time from the first box's spawn, one camera.
//   diag: the box's own middle slice every --step 0.25 s of its life, with its numbers. [--page three,side,top] adds page
//     frames from cameras that follow the box's crest (on-<view>-tNN.NN.png); [--off 1] the same times and cameras with flip off.
//     A tiled stretch: [--boxes mid,edge] (default) the middle box and the low-z end box of the first stretch, a slice each
//     (slice-<which>-t..png); the side view is taken for each with the stretch cut open at that box's middle (__flip.cut).
//     [--until 3] stop this many seconds after the stretch's last break (default: its whole life).
//   seethru: (step 6) a checker on the bed seen through the lip and through open water, on and off (see the mode).
//   watch: run to sim time --until 20 and report console errors, [samplercheck] lines and __flip (works without flip).
// The page runs at ?fixdt=1/60 and is held at a sim time by pausing on the first frame whose clock reaches it.
// Serve the worktree first: python3 -m http.server 4620 --bind 127.0.0.1
import { mkdirSync, writeFileSync } from "node:fs";
const PW = process.env.PLAYWRIGHT || "/Users/michael-dev/tools/shot/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const args = process.argv.slice(2);
const out = args[0];
if (!out || out.startsWith("--")) { console.error("usage: node tools/flip-live-shots.mjs <outDir> [options]"); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf("--" + k); return i > 0 ? args[i + 1] : d; };
const opts = (k) => args.flatMap((a, i) => (a === "--" + k ? [args[i + 1]] : []));
const port = opt("port", "4620"), mode = opt("mode", "shots");
const Q = opt("q", "island=1&islandtype=beach&swellH=2&swellT=8"), FLIPQ = opt("flipq", "");
const [W, H] = opt("size", "1600x900").split("x").map(Number);
const T0 = Number(opt("t0", "6")), MAXT = Number(opt("maxT", "60"));
const REL = opt("rel", "-2,-1,-0.5,0,0.25,0.5,0.75,1,1.5,2,3,4").split(",").map(Number);
const VIEWS = opt("views", "side,three,top").split(",");
const FIXDT = Number(opt("fixdt", String(1 / 60)));   // --fixdt 0: the page's own clock (frame rates in real time)
mkdirSync(out, { recursive: true });

// (step 8 follow-up) the browser is relaunched when it has closed under us (a crash or a kill while a rep waited out contention)
const launch = () => chromium.launch({ args: ["--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal"] });
let b = await launch(), relaunches = 0;
async function liveBrowser() {
  if (b.isConnected()) return b;
  relaunches += 1; console.log(`browser closed: relaunched (${relaunches})`);
  try { await b.close(); } catch { /* already gone */ }
  b = await launch(); return b;
}
const closedErr = (e) => /closed|crashed|disconnected|Target page/i.test(String(e && e.message || e));

// the page held at a sim time: the clock's text is watched and Pause is set on the first frame at or past __holdAt
const INIT = () => {
  window.__holdAt = Infinity; window.__heldAt = -1;
  const arm = () => {
    const c = document.querySelector("#clock"), pz = document.querySelector("#pause");
    if (!c || !pz) { setTimeout(arm, 50); return; }
    new MutationObserver(() => {
      const m = /Sim time ([\d.]+)/.exec(c.textContent || "");
      if (!m) return;
      window.__simT = Number(m[1]);
      if (window.__simT >= window.__holdAt - 1e-6 && !pz.checked) { pz.checked = true; window.__heldAt = window.__simT; }
    }).observe(c, { childList: true, characterData: true, subtree: true });
  };
  arm();
};
async function open(flip, extra = "") {
  const p = await (await liveBrowser()).newPage({ viewport: { width: W, height: H } });
  const log = { errs: [], flip: [], sampler: [] };
  p.on("console", (m) => {
    const t = m.text();
    if (t.startsWith("[samplercheck]")) log.sampler.push((m.type() === "error" ? "ERROR " : "") + t);
    if (m.type() === "error") log.errs.push(t);
    else if (t.startsWith("[flip]")) { log.flip.push(t); console.log((flip ? "on  " : "off ") + t); }
  });
  p.on("pageerror", (e) => log.errs.push("pageerror " + e.message));
  await p.addInitScript(INIT);
  const url = `http://127.0.0.1:${port}/?${Q}${FIXDT > 0 ? "&fixdt=" + FIXDT.toFixed(6) : ""}${flip ? "&flip=1" + (FLIPQ ? "&" + FLIPQ : "") : ""}${extra}`;
  console.log((flip ? "on  " : "off ") + url);
  await p.goto(url, { waitUntil: "load" });
  await p.addStyleTag({ content: "body > *:not(#sea) { visibility: hidden !important; }" });
  await p.waitForFunction(() => globalThis.__oceanState && globalThis.__oceanView, null, { timeout: 300000 });
  return { p, log, flip };
}
// run to sim time T and hold there; with flip on, until every live box has reached it and its mesh has come back
async function holdAt(pg, T) {
  const { p } = pg;
  await p.evaluate((T) => { window.__heldAt = -1; window.__holdAt = T; document.querySelector("#pause").checked = false; }, T);
  await p.waitForFunction(() => window.__heldAt >= 0, null, { timeout: 900000, polling: 50 });
  if (pg.flip) {
    await p.waitForFunction(() => { const f = globalThis.__flip; if (!f || !f.on || !f.boxes) return true; return f.boxes().every((x) => x.phase === "seed" || (x.t ?? 0) >= window.__heldAt - 0.02 || x.t >= x.tFree - 0.02); }, null, { timeout: 300000, polling: 100 }).catch(() => console.log("box did not reach the hold time"));
  }
  await p.waitForTimeout(600);
  return p.evaluate(() => window.__heldAt);
}
const frames = (p, n = 3) => p.evaluate((n) => new Promise((r) => { const f = () => { n -= 1; if (n <= 0) r(); else requestAnimationFrame(f); }; requestAnimationFrame(f); }), n);

// the strongest plunging station of the break line now: where the cameras are built before any box exists
const station = (p) => p.evaluate(() => {
  const lip = globalThis.__oceanState && globalThis.__oceanState.lip;
  if (!lip || !lip.data) return null;
  const d = lip.data, R = (lip.rows || 8) * 4, n = Math.floor(d.length / R);
  let best = null;
  for (let q = 0; q < n; q += 1) {
    const o = q * R, s = d[o + 5] * d[o + 7];
    if (d[o + 7] >= 0.5 && (!best || s > best.s + 1e-6)) best = { q, s, x: d[o], z: d[o + 1], hx: d[o + 2], hz: d[o + 3], d: d[o + 4], H: d[o + 5], tau: d[o + 6], str: d[o + 7], c: d[o + 9], hb: d[o + 10] };
  }
  let plunging = 0;
  for (let q = 0; q < n; q += 1) if (d[q * R + 7] >= 0.5) plunging += 1;
  return best ? { ...best, plunging, n } : { none: true, n };
});
// a camera from a frame: C the middle of the crest (world x, z), ex the heading; offsets along heading, up, along crest
// (step 3) q3, along, topw take the whole stretch in (Ws: its width): from in front and above, along the crest from
// off its low-z end, and from straight above
const DEFCAM = (Hb, Wd, Ws = Wd) => ({
  q3: { eye: [9 * Hb, 5 * Hb, -(0.3 * Ws + 8)], tgt: [0.5 * Hb, 0, 0], fov: 50 },
  along: { eye: [1.5 * Hb, 1.3 * Hb, -(0.5 * Ws + 7)], tgt: [0.5 * Hb, 0.3 * Hb, 0], fov: 50 },
  back: { eye: [-9 * Hb, 4 * Hb, 0.3 * Ws + 8], tgt: [1.5 * Hb, 0, 0], fov: 50 },
  // side: from inside the box (no sea sheet or mesh lip there), in the trough in front of the crest, looking along it
  // side: from just outside the box's side, level with the wave, looking along the crest into the box's cut end
  side: { eye: [0.4 * Hb, 1.0, -(0.5 * Wd + 3)], tgt: [0.2 * Hb, 0.5, 0], fov: 55 },
  three: { eye: [6 * Hb, 1.5 * Hb, -(0.5 * Wd + 3.5)], tgt: [0, 0.3 * Hb, 0], fov: 45 },
  top: { eye: [1.5 * Hb, 12 * Hb, 0.01], tgt: [1.5 * Hb, 0, 0], fov: 40 },
  wide: { eye: [14 * Hb, 5 * Hb, -(0.5 * Wd + 14)], tgt: [0, 0, 0], fov: 50 },
  topw: { eye: [1.5 * Hb, 40 * Hb, 0.01], tgt: [1.5 * Hb, 0, 0], fov: 40 },
  // (step 9) The fov numbers above are passed to view.js free() as radians, which clamps them to 90 degrees: every
  // camera above has always been a 90-degree view. Kept as it is so q3 and the rest compare with steps 5 to 8.
  // The cameras below take degrees (deg: true). q3z: from beyond the box's near end (not inside it, which left the
  // box on the frame's left edge), in front and above, onto the middle of the box. barrel: straight in front of the
  // box, 12 Hb out and 1.4 Hb up, onto the landing (round 4; eyes inside the box's width or beyond its end failed) (the same pose as the live ?flipcam=barrel, flipBoxes.js).
  q3z: { eye: [11 * Hb, 2.8 * Hb, -0.44 * Wd], tgt: [2.2 * Hb, 0.55 * Hb, 0.06 * Wd], fov: 50, deg: true },   // (round 4: cK)
  barrel: { eye: [12.3 * Hb, 1.4 * Hb, -0.125 * Wd], tgt: [2.2 * Hb, 0.67 * Hb, 0], fov: 50, deg: true },   // (round 4: cJ)
  // (brief 10) barrelw: the barrel pose at 80 degrees, both ends of a 32 m box in frame (foam past the ends, #155)
  barrelw: { eye: [12.3 * Hb, 1.4 * Hb, -0.125 * Wd], tgt: [2.2 * Hb, 0.67 * Hb, 0], fov: 80, deg: true },
});
const CAMQ = {};
for (const c of opts("cam")) { const [k, v] = c.split("="); const [e, t, f] = v.split(":"); CAMQ[k] = { eye: e.split(",").map(Number), tgt: t.split(",").map(Number), fov: parseFloat(f || "45"), deg: /d$/.test(f || "") }; }
function pose(C, ex, cam) {
  const ez = [-ex[1], ex[0]];
  const at = (o) => [C[0] + o[0] * ex[0] + o[2] * ez[0], o[1], C[1] + o[0] * ex[1] + o[2] * ez[1]];
  const eye = at(cam.eye), t = at(cam.tgt);
  let d = [t[0] - eye[0], t[1] - eye[1], t[2] - eye[2]]; const l = Math.hypot(...d) || 1; d = d.map((v) => v / l);
  return { eye, yaw: Math.atan2(-d[2], d[0]), pitch: Math.asin(Math.max(-0.9999, Math.min(0.9999, d[1]))), fov: cam.deg ? cam.fov * Math.PI / 180 : cam.fov };
}
const setCam = async (p, ps) => { await p.evaluate((ps) => globalThis.__oceanViewCmd.free(true, ps), ps); await frames(p, 4); await p.waitForTimeout(250); };

// to T0, then the camera on the strongest plunging station (the same in a flip-off page: nothing here reads flip)
async function start(pg, wait = true) {
  await holdAt(pg, T0);
  let st = await station(pg.p), t = T0;
  while (wait && (!st || st.none) && t < MAXT) { t += 1; await holdAt(pg, t); st = await station(pg.p); }
  if (!st || st.none) { console.log("no plunging station by t " + t); return null; }
  const C = [st.x + st.hx * st.d, st.z + st.hz * st.d], ex = [st.hx, st.hz];
  const cams = { ...DEFCAM(st.H, 12), ...CAMQ };
  await setCam(pg.p, pose(C, ex, cams.wide));
  console.log((pg.flip ? "on  " : "off ") + "station " + JSON.stringify({ t, ...st }));
  return { st, C, ex, t };
}
// step on until a box is past seeding; → its info
async function firstBox(pg, from) {
  let t = from;
  while (t < MAXT) {
    t += 0.25; await holdAt(pg, t);
    const r = await pg.p.evaluate(() => { const f = globalThis.__flip; return f ? { on: f.on, reason: f.reason, boxes: f.on ? f.boxes() : [] } : { on: true, boxes: [] }; });
    if (!r.on) { console.log("fallback: " + r.reason); return null; }
    const bx = r.boxes.find((x) => x.phase !== "seed");
    if (bx) return bx;
  }
  console.log("no box by t " + t);
  return null;
}
const report = (pg, what) => {
  const prob = pg.log.sampler.filter((s) => /^ERROR|collision|problem/i.test(s));
  console.log(`${what}: console errors ${pg.log.errs.length}${pg.log.errs.length ? " " + pg.log.errs.slice(0, 8).join(" | ").slice(0, 1500) : ""}`);
  if (pg.log.sampler.length) console.log(`${what}: [samplercheck] lines ${pg.log.sampler.length}, problems ${prob.length}${prob.length ? " " + prob.slice(0, 6).join(" | ") : ""}`);
};
const name = (tag, view, rel) => `${out}/${tag}-${view}-r${rel >= 0 ? "+" : "-"}${Math.abs(rel).toFixed(2)}.png`;

if (mode === "shots") {
  const on = await open(true);
  const s0 = await start(on);
  const plan = [];
  let box = s0 ? await firstBox(on, s0.t) : null;
  if (box) {
    console.log("box " + JSON.stringify(box));
    const id = box.id;
    for (const rel of REL) {
      const T = Math.max(box.tBreak + rel, box.tSpawn + 0.05);
      if (T > box.tFree + 0.3) break;
      const held = await holdAt(on, T);
      const all = await on.p.evaluate(() => (__flip.on ? __flip.boxes() : null));
      if (!all) { console.log("fallback: " + await on.p.evaluate(() => __flip.reason)); break; }
      const cur = all.find((x) => x.id === id);
      if (cur) box = cur;
      console.log("row " + JSON.stringify({ rel, held, live: all.length, ...(cur ? { phase: cur.phase, age: cur.age, particles: cur.particles, fluidCells: cur.fluidCells, volume: cur.volume, oceanVolume: cur.oceanVolume, drift: cur.drift,
        volSmooth: cur.volSmooth, volCount: cur.volCount, maxSpeed: cur.maxSpeed, residual: cur.residual, dt: cur.dt, substeps: cur.substeps, gpuMs: cur.gpuMs, shift: cur.shift, nan: cur.nan, mesh: cur.mesh } : { gone: true }) }));
      // the crest's middle now: where the box's own clock puts it (kept after the box is freed)
      const xC = 4 * box.Hb + Math.min(box.travelMax, box.c * (held - box.tSpawn));
      const C = [box.O[0] + xC * box.ex[0] + 0.5 * box.width * box.ez[0], box.O[1] + xC * box.ex[1] + 0.5 * box.width * box.ez[1]];
      const cams = { ...DEFCAM(box.Hb, box.width), ...CAMQ }, shots = [];
      for (const v of VIEWS) {
        const ps = pose(C, box.ex, cams[v]);
        await setCam(on.p, ps);
        await on.p.screenshot({ path: name("on", v, rel) });
        shots.push({ v, ps });
      }
      plan.push({ rel, T: held, shots });
    }
    const hist = await on.p.evaluate((id) => (__flip.on ? { history: __flip.history(id), stats: __flip.stats(), boxes: __flip.boxes() } : null), id);
    if (hist) { writeFileSync(`${out}/history.json`, JSON.stringify(hist, null, 1)); console.log("stats " + JSON.stringify(hist.stats)); console.log("history rows " + (hist.history ? hist.history.length : 0)); for (const r of hist.history || []) console.log("hist " + JSON.stringify(r)); }
  }
  report(on, "flip on");
  await on.p.close();
  if (plan.length && opt("off", "1") !== "0") {
    const off = await open(false);
    await start(off);
    for (const m of plan) {
      const held = await holdAt(off, m.T);
      if (Math.abs(held - m.T) > 1e-3) console.log(`off: held at ${held}, on was ${m.T}`);
      for (const s of m.shots) { await setCam(off.p, s.ps); await off.p.screenshot({ path: name("off", s.v, m.rel) }); }
    }
    console.log("off: __flip is " + await off.p.evaluate(() => typeof globalThis.__flip));
    report(off, "flip off");
    await off.p.close();
  }
} else if (mode === "diag") {
  // the box in its own frame every --step 0.25 s from its spawn to its end: slice-tNN.NN.png (the middle z slice: water by
  // speed, particles, bed, the ocean target in red, the mesh's top in green, the tracker's crest in magenta) and a
  // "diag" line (the box's crest against the tracker's, columns overturned, mesh against φ); --page three,top adds page frames
  const step = Number(opt("step", "0.25")), pageViews = opt("page", "") ? opt("page", "").split(",") : [];
  const on = await open(true, "&flipdiag=1");
  const plan = [];
  const s0 = await start(on);
  let box = s0 ? await firstBox(on, s0.t) : null;
  if (box) {
    // the stretch's boxes, the planned ones too: the middle one and the two end ones are watched once they are live
    const sid = box.stretch;
    const S0 = (await on.p.evaluate(() => __flip.stretches())).find((x) => x.id === sid);
    const N = S0.boxes.length, tileOf = { mid: N >> 1, edge: 0, last: N - 1 };
    const which = opt("boxes", "mid,edge").split(",").filter((w) => w in tileOf).filter((w, i, a) => a.findIndex((v) => tileOf[v] === tileOf[w]) === i);
    console.log("stretch " + JSON.stringify(S0));
    console.log("watching " + JSON.stringify(which.map((w) => ({ which: w, id: S0.boxes[tileOf[w]].id, tile: tileOf[w], of: N }))));
    const until = Number(opt("until", "99")), camX = {}, cur = {}, seen = new Set();
    let tLast = box.tBreak;
    for (let T = (await on.p.evaluate(() => window.__heldAt)); T < Math.min(tLast + until, S0.t0 + 30); T += step) {
      const held = await holdAt(on, T);
      const tag = "t" + held.toFixed(2).padStart(5, "0"), shots = [];
      const st = await on.p.evaluate(() => (globalThis.__flip.on ? { boxes: __flip.boxes(), stretches: __flip.stretches() } : null));
      if (!st) { console.log("fallback at " + held + ": " + await on.p.evaluate(() => globalThis.__flip.reason)); break; }
      const S = st.stretches.find((x) => x.id === sid);
      if (!S) { console.log("stretch over at " + held); break; }
      for (const x of st.boxes) if (x.stretch === sid && x.phase !== "seed") { if (!seen.has(x.id)) { seen.add(x.id); console.log("box " + JSON.stringify(x)); } tLast = Math.max(tLast, x.tBreak); }
      if (S.boxes.some((x) => x.phase === "plan" || x.phase === "seed")) tLast = Math.max(tLast, held);
      const liveW = [];
      for (const w of which) {
        const id = S.boxes[tileOf[w]].id, c = st.boxes.find((x) => x.id === id);
        if (!c || !c.t) continue;
        const d = await on.p.evaluate((id) => (globalThis.__flip.on && globalThis.__flip.diag ? globalThis.__flip.diag(id) : null), id);
        if (!d) continue;
        writeFileSync(`${out}/slice-${w}-${tag}.png`, Buffer.from(d.png.split(",")[1], "base64"));
        delete d.png;
        console.log(`diag ${w} ` + JSON.stringify({ held, ...d }));
        cur[w] = c; liveW.push(w);
        console.log(`row ${w} ` + JSON.stringify({ held, id, land: c.land, thick: c.thick, live: st.boxes.length, phase: c.phase, age: c.age, particles: c.particles, fluidCells: c.fluidCells, volume: c.volume, oceanVolume: c.oceanVolume, drift: c.drift,
          volSmooth: c.volSmooth, maxSpeed: c.maxSpeed, residual: c.residual, dt: c.dt, substeps: c.substeps, gpuMs: c.gpuMs, shift: c.shift, nan: c.nan, mesh: c.mesh, lo: c.lo, hi: c.hi,
          volume0: c.volume0, inflow: c.inflow, volBudget: c.volBudget, driftBudget: c.driftBudget, lag: c.lag, lagShown: c.lagShown, weight: c.weight, sor: c.sor, spray: c.spray, foam: c.foam,
          tubeNow: c.tubeNow, tubePeak: c.tubePeak, tubeLines: c.tubeLines, tubeLinesPeak: c.tubeLinesPeak, overNow: c.overNow, overPeak: c.overPeak, dSpray: c.dSpray, dFoam: c.dFoam, dBubble: c.dBubble, residualMean: c.residualMean }));
        // the cameras follow the box's own crest (never backwards, at most 2.5 m a step)
        const xNow = d.backX + d.boxCrest;
        camX[w] = camX[w] == null ? xNow : Math.max(camX[w], Math.min(xNow, camX[w] + 2.5));
      }
      console.log("live " + JSON.stringify({ held, boxes: S.boxes.map((x) => x.phase), weights: S.boxes.map((x) => +(x.weight || 0).toFixed(2)), lag: +S.lag.toFixed(3), all: st.boxes.length }));
      const at = (bx, X) => [bx.O[0] + X * S.ex[0] + 0.5 * bx.width * S.ez[0], bx.O[1] + X * S.ex[1] + 0.5 * bx.width * S.ez[1]];
      for (const v of pageViews) {
        if (v === "side") {
          // into the stretch cut open at this box's middle, from 3 m off the cut
          for (const w of liveW) {
            const bx = cur[w], cams = { ...DEFCAM(bx.Hb, 0), ...CAMQ }, ps = pose(at(bx, camX[w]), S.ex, cams.side);
            await on.p.evaluate((id) => __flip.cut(id), bx.id);
            await setCam(on.p, ps); await on.p.screenshot({ path: `${out}/on-side-${w}-${tag}.png` });
            await on.p.evaluate(() => __flip.cut(0));
            shots.push({ name: `side-${w}`, ps });
          }
        } else if (v === "flipcam" || v === "mpose" || v === "mposez") {
          // (brief 14) the page's own ?flipcam=barrel view: fixed for the middle box, the pose flipBoxes.js gives it;
          // (brief 15) mpose: Michael's oblique view of his 4174 frames (flipBoxes.js flipcamPose kind "m")
          if (!camX[v]) camX[v] = await on.p.evaluate(([id, k]) => (globalThis.__flip.flipcamPose ? __flip.flipcamPose(id, k) : null), [S.boxes[N >> 1].id, v === "mpose" ? "m" : v === "mposez" ? "mz" : "barrel"]);
          if (!camX[v]) continue;
          const ps = camX[v];
          await setCam(on.p, ps); await on.p.screenshot({ path: `${out}/on-${v}-${tag}.png` });
          shots.push({ name: v, ps });
        } else {
          // on the middle box's place (live or not yet), at the stretch's crest
          const bx = S.boxes[N >> 1], cams = { ...DEFCAM(S.Hb, bx.width, S.width), ...CAMQ }, ps = pose(at(bx, camX.mid ?? S.xCrest), S.ex, cams[v]);
          await setCam(on.p, ps); await on.p.screenshot({ path: `${out}/on-${v}-${tag}.png` });
          shots.push({ name: v, ps });
        }
      }
      plan.push({ T: held, tag, shots });
    }
    const hist = await on.p.evaluate(() => (__flip.on ? __flip.stats() : null));
    if (hist) console.log("stats " + JSON.stringify(hist));
    // (step 3) the watched boxes' volume against their own budget, a row each 0.25 s of their life
    for (const w of which) {
      const id = S0.boxes[tileOf[w]].id;
      const rows = await on.p.evaluate((id) => (globalThis.__flip.on ? __flip.history(id) : null), id);
      if (rows) for (const r of rows) console.log(`budget ${w} ` + JSON.stringify({ id, t: r.t, phase: r.phase, V: r.volume, V0: r.volume0, inflow: r.inflow, budget: r.volBudget, driftBudget: r.driftBudget, driftOcean: r.drift, lag: r.lag, weight: r.weight, dt: r.dt, substeps: r.substeps, gpuMs: r.gpuMs, maxSpeed: r.maxSpeed, residual: r.residual, particles: r.particles, spray: r.spray, foam: r.foam }));
    }
  }
  report(on, "diag");
  await on.p.close();
  if (plan.length && pageViews.length && opt("off", "0") === "1") {
    const off = await open(false);
    await start(off);
    for (const m of plan) {
      const held = await holdAt(off, m.T);
      if (Math.abs(held - m.T) > 1e-3) console.log(`off: held at ${held}, on was ${m.T}`);
      for (const sh of m.shots) { await setCam(off.p, sh.ps); await off.p.screenshot({ path: `${out}/off-${sh.name}-${m.tag}.png` }); }
    }
    console.log("off: __flip is " + await off.p.evaluate(() => typeof globalThis.__flip));
    report(off, "flip off");
    await off.p.close();
  }
} else if (mode === "seethru") {
  // (step 6, brief: transparency) A checker on the bed (?seemark=1, view.js seeMarkFs), seen through the lip and through
  // open water, flip on and (--off 1) off, at --at 9.25,9.75 on the middle box's q3 camera (as diag's). Marker L: half
  // --half 3 m, centred --lipx 0.3 Hb shoreward of the box's crest (under the lip); marker R: the same, --refx 4 Hb
  // shoreward (open water). Per moment: L in both phases (white and black squares swapped) with the lip drawn and with it
  // hidden (on: the box's mesh, __flipHideMesh; off: the drawn lip, __hideLip), R in both phases. A pixel's contrast is
  // |Lw - Lb| / (Lw + Lb) of its luminance in the two phases (1: the checker as is, 0: nothing of it). Lip pixels: where
  // hiding the lip changes the frame; marker pixels: where the marker shows with the lip hidden (its footprint).
  const { inflateSync } = await import("node:zlib");
  const lum = (buf) => {
    let o = 8, w = 0, h = 0, ct = 6; const idat = [];
    while (o < buf.length) { const n = buf.readUInt32BE(o), t = buf.toString("ascii", o + 4, o + 8), d = buf.subarray(o + 8, o + 8 + n); if (t === "IHDR") { w = d.readUInt32BE(0); h = d.readUInt32BE(4); ct = d[9]; } if (t === "IDAT") idat.push(d); o += 12 + n; }
    const bpp = ct === 6 ? 4 : 3, raw = inflateSync(Buffer.concat(idat)), st = w * bpp, px = new Uint8Array(w * h * bpp);
    for (let y = 0; y < h; y += 1) { const f = raw[y * (st + 1)], s0 = y * (st + 1) + 1;
      for (let x = 0; x < st; x += 1) { const a = x >= bpp ? px[y * st + x - bpp] : 0, u = y ? px[(y - 1) * st + x] : 0, c = x >= bpp && y ? px[(y - 1) * st + x - bpp] : 0; let v = raw[s0 + x];
        if (f === 1) v += a; else if (f === 2) v += u; else if (f === 3) v += (a + u) >> 1; else if (f === 4) { const pp = a + u - c, pa = Math.abs(pp - a), pb = Math.abs(pp - u), pc = Math.abs(pp - c); v += pa <= pb && pa <= pc ? a : pb <= pc ? u : c; }
        px[y * st + x] = v & 255; } }
    const L = new Float32Array(w * h);
    for (let i = 0; i < w * h; i += 1) L[i] = 0.2126 * px[i * bpp] + 0.7152 * px[i * bpp + 1] + 0.0722 * px[i * bpp + 2];
    return L;
  };
  const ATS = opt("at", "9.25,9.75").split(",").map(Number), HALF = Number(opt("half", "4")), LIPX = Number(opt("lipx", "-2")), REFX = Number(opt("refx", "2.5"));   // (round 3: +0.3 Hb put the marker 4 m shoreward of the lip on screen; the eye's rays through the lip reach the bed seaward of it)
  const plan = [];
  const shoot = async (pg, m, tag, flip) => {
    const { p } = pg, hide = (v) => p.evaluate(([v, flip]) => { if (flip) globalThis.__flipHideMesh = v; else globalThis.__hideLip = v; }, [v, flip]);
    const mark = (k, ph) => p.evaluate(([k, ph, m]) => { const a = [0, 0, 0, 0, 0, 0, 0, 0]; if (k) a.splice(0, 4, ...m[k], ph); globalThis.__seeMark = a; }, [k, ph, m.m]);
    const snap = async (name) => { await frames(p, 3); await p.waitForTimeout(150); const b = await p.screenshot(name ? { path: `${out}/${name}` } : {}); return lum(b); };
    const who = flip ? "on" : "off";
    await setCam(p, m.ps);
    await hide(false); await mark("L", 1); const Lw = await snap(`${who}-q3-${tag}-L1.png`); await mark("L", 2); const Lb = await snap(`${who}-q3-${tag}-L2.png`);
    await hide(true); await mark("L", 1); const Hw = await snap(`${who}-q3-${tag}-L1-nolip.png`); await mark("L", 2); const Hb = await snap("");
    await hide(false); await mark("R", 1); const Rw = await snap(`${who}-q3-${tag}-R1.png`); await mark("R", 2); const Rb = await snap("");
    await mark(null, 0); await snap(`${who}-q3-${tag}-none.png`);
    const res = {};
    const acc = () => ({ n: 0, c: 0, vis: 0 });
    const A = { lip: acc(), beside: acc(), nolip: acc(), ref: acc() };
    const add = (a, w, b) => { const c = Math.abs(w - b) / Math.max(w + b, 1); a.n += 1; a.c += c; if (c > 0.05) a.vis += 1; };
    for (let i = 0; i < Lw.length; i += 1) {
      const foot = Math.abs(Hw[i] - Hb[i]) > 6, lipPx = Math.abs(Lw[i] - Hw[i]) > 6 || Math.abs(Lb[i] - Hb[i]) > 6;
      if (foot) { add(A.nolip, Hw[i], Hb[i]); add(lipPx ? A.lip : A.beside, Lw[i], Lb[i]); }
      if (Math.abs(Rw[i] - Rb[i]) > 6) add(A.ref, Rw[i], Rb[i]);
    }
    for (const k in A) res[k] = { px: A[k].n, contrast: +(A[k].n ? A[k].c / A[k].n : 0).toFixed(3), seenShare: +(A[k].n ? A[k].vis / A[k].n : 0).toFixed(3) };
    console.log(`seethru ${who} ` + JSON.stringify({ t: m.T, held: m.held, markers: m.m, ...res }));
  };
  const on = await open(true, "&flipdiag=1&seemark=1");
  const s0 = await start(on);
  const box = s0 ? await firstBox(on, s0.t) : null;
  if (box) {
    const sid = box.stretch, S0 = (await on.p.evaluate(() => __flip.stretches())).find((x) => x.id === sid), N = S0.boxes.length;
    for (const T of ATS) {
      const held = await holdAt(on, T);
      const st = await on.p.evaluate(() => (__flip.on ? { boxes: __flip.boxes(), stretches: __flip.stretches() } : null));
      const S = st && st.stretches.find((x) => x.id === sid);
      if (!S) { console.log("seethru: no stretch at " + held); continue; }
      const bx = S.boxes[N >> 1], live = st.boxes.find((x) => x.id === bx.id);
      let X = S.xCrest;
      if (live && live.t) { const d = await on.p.evaluate((id) => __flip.diag(id), bx.id); if (d) X = d.backX + d.boxCrest; }
      const at = (dx) => [bx.O[0] + (X + dx) * S.ex[0] + 0.5 * bx.width * S.ez[0], bx.O[1] + (X + dx) * S.ex[1] + 0.5 * bx.width * S.ez[1]];
      const cams = { ...DEFCAM(S.Hb, bx.width, S.width), ...CAMQ }, ps = pose(at(0), S.ex, cams.q3);
      const m = { T, held, ps, tag: "t" + held.toFixed(2).padStart(5, "0"), m: { L: [...at(LIPX * S.Hb), HALF], R: [...at(REFX * S.Hb), HALF] } };
      m.m.L = m.m.L.map((v) => +v.toFixed(2)); m.m.R = m.m.R.map((v) => +v.toFixed(2));
      await shoot(on, m, m.tag, true);
      plan.push(m);
    }
  }
  report(on, "seethru on");
  await on.p.close();
  if (plan.length && opt("off", "1") === "1") {
    const off = await open(false, "&seemark=1");
    await start(off);
    // off: the drawn lip stands where its strongest plunging station is (not where the box's crest is): its own q3 camera and markers
    for (const m of plan) {
      const held = await holdAt(off, m.T); if (Math.abs(held - m.T) > 1e-3) console.log(`off: held at ${held}`);
      const st = await station(off.p);
      if (!st || st.none) { console.log("seethru off: no plunging station at " + held); continue; }
      const C = [st.x + st.hx * st.d, st.z + st.hz * st.d], ex = [st.hx, st.hz], ps = pose(C, ex, { ...DEFCAM(st.H, 12), ...CAMQ }.q3);
      const at = (dx) => [+(C[0] + dx * ex[0]).toFixed(2), +(C[1] + dx * ex[1]).toFixed(2)];
      await shoot(off, { ...m, ps, m: { L: [...at(LIPX * st.H), HALF], R: [...at(REFX * st.H), HALF] } }, m.tag, false);
    }
    report(off, "seethru off");
    await off.p.close();
  }
} else if (mode === "fps") {
  const secs = Number(opt("secs", "10")), reps = Number(opt("reps", "2")), view = opt("view", "three");
  let Ts = null, ps = null;
  // (step 4) --simsecs N: stop after N s of sea time (a slow box still runs through its break), --secs is then the wall cap.
  // fps = the frames that stepped the sea (a frame that waits for the box draws nothing) a wall second; fpsMin, simRateMin:
  // the worst whole wall second. lagMax: the sea's time less the time of the box water drawn (clockLagMax: before a frame's substeps).
  const simSecs = Number(opt("simsecs", "0"));
  const measure = (p, ms) => p.evaluate(([ms, simSecs]) => new Promise((res) => {
    const t0 = performance.now(), s0 = window.__simT, h0 = window.__oceanHeld || 0; let n = 0, live = 0, over = 0, lines = 0, lag = 0, clockLag = 0, tube = 0, tubeLines = 0, dPeak = 0;
    let w0 = t0, wS = s0, wH = h0, wN = 0, fpsMin = Infinity, rateMin = Infinity;
    const secs = [];   // (step 6b) each whole wall second: sim time, its sim rate and fps, held frames, the boxes' phases, substeps, particles, diffuse
    const boxNow = () => (globalThis.__flip && globalThis.__flip.on ? globalThis.__flip.boxes().map((x) => ({ id: x.id, ph: x.phase, sub: x.substeps, gpu: x.gpuMs, p: x.particles, fc: x.fluidCells, d: x.dPeak, dt: x.dt, h: x.h })) : []);
    const f = () => {
      n += 1; wN += 1;
      if (globalThis.__flip && globalThis.__flip.on) { const bs = globalThis.__flip.boxes(); if (bs.some((x) => x.phase !== "seed")) live += 1; for (const x of bs) { over = Math.max(over, x.overNow || 0); lines = Math.max(lines, x.overLines || 0); lag = Math.max(lag, x.lagShown || 0); clockLag = Math.max(clockLag, x.lag || 0); tube = Math.max(tube, x.tubePeak || 0); tubeLines = Math.max(tubeLines, x.tubeLinesPeak || 0); dPeak = Math.max(dPeak, x.dPeak || 0); } }
      const now = performance.now(), el = now - t0, held = (window.__oceanHeld || 0) - h0;
      if (now - w0 >= 1000) { const hd = (window.__oceanHeld || 0) - wH; fpsMin = Math.min(fpsMin, (wN - hd) / ((now - w0) / 1000)); rateMin = Math.min(rateMin, (window.__simT - wS) / ((now - w0) / 1000));
        secs.push({ sim: +window.__simT.toFixed(2), rate: +((window.__simT - wS) / ((now - w0) / 1000)).toFixed(3), fps: +((wN - hd) / ((now - w0) / 1000)).toFixed(1), held: hd, boxes: boxNow() }); w0 = now; wS = window.__simT; wH = window.__oceanHeld || 0; wN = 0; }
      if (el >= ms || (simSecs > 0 && window.__simT - s0 >= simSecs)) res({ wall: el / 1000, frames: n, rafFps: n / (el / 1000), fps: (n - held) / (el / 1000), fpsMin, simAdvance: window.__simT - s0, simRateMin: rateMin, heldFrames: held, liveFrames: live, tubePeak: tube, tubeLines12: tubeLines, overturnedPeak: over, overturnedLines12: lines, lagMax: lag, clockLagMax: clockLag, diffusePeak: dPeak, secs }); else requestAnimationFrame(f);
    };
    requestAnimationFrame(f);
  }), [ms, simSecs]);
  // (step 6b) other browsers' CPU, sampled every 2 s during each measured rep (the relay's guard judges a whole run): a rep
  // over --busy 15 % at any sample is reported CONTENDED and, with --retry N, run again (at most N more times in all)
  const { execSync } = await import("node:child_process"), { userInfo } = await import("node:os");
  const me = userInfo().username, BUSY = Number(opt("busy", "15"));
  let retries = Number(opt("retry", "0"));
  // (step 8 follow-up, Michael's rule) waiting on contention is capped at --waitcap 1800 s in all; past it a contended rep is
  // no longer run again: its numbers stand, labelled CONTENDED in the summary. A rep whose browser closed is run again
  // (at most --crashretry 3 times in all) in a relaunched browser.
  const WAITCAP = Number(opt("waitcap", "1800")); let waited = 0, crashes = Number(opt("crashretry", "3"));
  const summary = [];
  const busyNow = () => { try { return Math.round(execSync("ps -axo pcpu,user,command", { encoding: "utf8" }).split("\n").filter((l) => /chrome|chromium|headless_shell/i.test(l) && !l.includes(" " + me + " ")).reduce((a, l) => a + (parseFloat(l) || 0), 0)); } catch { return -1; } };
  const oneRep = async (r, flip) => {
    const pg = await open(flip);
    const s0 = await start(pg);
    if (!s0) { await pg.p.close(); return null; }
    if (flip) {
      const box = await firstBox(pg, s0.t);
      if (!box) { report(pg, "fps on"); await pg.p.close(); return null; }
      if (Ts === null) {
        Ts = await pg.p.evaluate(() => window.__heldAt);
        const xC = 4 * box.Hb + Math.min(box.travelMax, box.c * (box.tBreak - box.tSpawn));
        const C = [box.O[0] + xC * box.ex[0] + 0.5 * box.width * box.ez[0], box.O[1] + xC * box.ex[1] + 0.5 * box.width * box.ez[1]];
        ps = pose(C, box.ex, { ...DEFCAM(box.Hb, box.width), ...CAMQ }[view]);
        console.log("fps box " + JSON.stringify({ id: box.id, dims: box.dims, cells: box.cells, particles: box.particles, h: box.h, Hb: box.Hb, tSpawn: box.tSpawn, tBreak: box.tBreak, tFree: box.tFree }));
      } else await holdAt(pg, Ts);
    } else {
      if (Ts === null) { console.log("fps: no flip-on time to match"); await pg.p.close(); return null; }
      await holdAt(pg, Ts);
    }
    await setCam(pg.p, ps);
    await pg.p.evaluate(() => { window.__holdAt = Infinity; window.__heldAt = -1; document.querySelector("#pause").checked = false; });
    let busyMax = 0; const busyT = setInterval(() => { busyMax = Math.max(busyMax, busyNow()); }, 2000); busyMax = Math.max(busyMax, busyNow());
    const m = await measure(pg.p, secs * 1000);
    clearInterval(busyT); busyMax = Math.max(busyMax, busyNow());
    m.otherCpuMax = busyMax; m.contended = busyMax > BUSY;
    m.simRate = m.simAdvance / m.wall;   // sim seconds a wall second: 1 is real time
    const secsLog = m.secs; delete m.secs;
    for (const x of secsLog || []) console.log(`fps ${flip ? "on " : "off"} rep ${r} sec ` + JSON.stringify(x));
    console.log(`fps ${flip ? "on " : "off"} rep ${r} ` + JSON.stringify(m) + (flip ? " boxes " + JSON.stringify(await pg.p.evaluate(() => (__flip.on ? __flip.boxes().map((x) => ({ id: x.id, phase: x.phase, gpuMs: x.gpuMs, substeps: x.substeps, particles: x.particles, h: x.h, hPlan: x.hPlan, dims: x.dims, cells: x.cells, size: [x.length, x.top - x.y0, x.width], sor: x.sor, lag: x.lag, lagMax: x.lagMax, weight: x.weight, tubePeak: x.tubePeak, tubeLinesPeak: x.tubeLinesPeak, overPeak: x.overPeak, residual: x.residual, residualMean: x.residualMean, dSpray: x.dSpray, dFoam: x.dFoam, dBubble: x.dBubble, dPeak: x.dPeak, spray: x.spray })) : "fallback " + __flip.reason))) : ""));
    if (flip) console.log(`fps on rep ${r} stats ` + JSON.stringify(await pg.p.evaluate(() => (__flip.on ? __flip.stats() : null))));
    await pg.p.screenshot({ path: `${out}/fps-${flip ? "on" : "off"}-${r}.png` });
    report(pg, `fps ${flip ? "on" : "off"} rep ${r}`);
    await pg.p.close();
    return m;
  };
  for (let r = 0; r < reps; r += 1) for (const flip of (opt("off", "1") === "0" ? [true] : [true, false])) {
    let m;
    try { m = await oneRep(r, flip); } catch (e) {
      if (!closedErr(e) || crashes <= 0) throw e;
      crashes -= 1; console.log(`fps ${flip ? "on " : "off"} rep ${r} BROWSER CLOSED (${String(e.message).split("\n")[0]}): relaunching and running the rep again`);
      await liveBrowser(); r -= 1; break;
    }
    if (!m) continue;
    const row = { rep: r, flip, fps: +m.fps.toFixed(2), fpsMin: +m.fpsMin.toFixed(2), simRate: +m.simRate.toFixed(3), simRateMin: +m.simRateMin.toFixed(3), tube: m.tubePeak, tubeLines12: m.tubeLines12, otherCpuMax: m.otherCpuMax, contended: m.contended };
    if (m.contended && retries > 0 && waited < WAITCAP) {
      retries -= 1; row.final = false; summary.push(row);
      for (const x of summary) if (x.rep === r) x.final = false;   // the whole rep (on and off) runs again
      let w = 0; while (busyNow() > BUSY && w < 600 && waited < WAITCAP) { await new Promise((res) => setTimeout(res, 10000)); w += 10; waited += 10; }
      console.log(`fps rep ${r} CONTENDED (other browsers up to ${m.otherCpuMax} %): run again after ${w} s of waiting, ${waited} s of ${WAITCAP} in all (the later line of this rep is the one to read)`);
      r -= 1; break;
    }
    row.final = true;
    if (m.contended) row.why = waited >= WAITCAP ? `CONTENDED, kept: the ${WAITCAP} s wait cap was used` : retries <= 0 ? "CONTENDED, kept: no retries left" : "CONTENDED, kept";
    summary.push(row);
  }
  console.log(`fps summary (waited ${waited} s of ${WAITCAP}, browser relaunches ${relaunches}):`);
  for (const x of summary) console.log(`fps summary ${x.final ? "FINAL " : "redone"} rep ${x.rep} ${x.flip ? "on " : "off"} ${x.contended ? "CONTENDED" : "quiet    "} ` + JSON.stringify(x));
} else if (mode === "levels") {
  // (step 4 addendum, point 8) The sea's level along three cross-shore lines through the first box (its middle and the middle of
  // both end zones) and one reference line 100 m along the coast, every 0.5 m from 40 m behind the crest to 45 m in front,
  // at four moments (build, break, landing, bore), flip on and off. level = the drawn height the sea's vertex stage starts
  // from (islandGpu.gridProbe: faded FFT, shore swell, the island solver's water), and with flip on that blended with the
  // box's column field by its weight, as the vertex stage does (__flip.fieldAt). NOT in it: breakerMove's push of the sheet
  // round the drawn lip (fftView.js; with flip on it is scaled by the stations' strength, which the box takes to 0).
  const probeLine = (p, o, ax, n) => p.evaluate(([o, ax, n]) => {
    const G = globalThis.__islandGpu, S = globalThis.__oceanState, a = G.probeArgs;
    const d = G.gridProbe(n, 1, [{ x: 0, y: 0, w: n, h: 1, o, ax, az: [0, 0] }], S.gpu.A, S.gpu.fft.L, S.gpu.fft.N, a.r2, a.hs, true);
    const F = globalThis.__flip && globalThis.__flip.on && globalThis.__flip.fieldAt ? globalThis.__flip.fieldAt : null, out = [];
    for (let i = 0; i < n; i += 1) { const x = o[0] + ax[0] * i, z = o[1] + ax[1] * i, e = d[i * 4], f = F ? F(x, z) : { H: 0, w: 0 }; out.push([+e.toFixed(3), +f.H.toFixed(3), +f.w.toFixed(3), +(Number.isFinite(e) ? e + (f.H - e) * f.w : NaN).toFixed(3)]); }
    return out;
  }, [o, ax, n]);
  const N = 171, DS = 0.5;
  const summarise = (tag, which, T, rows, Hb, ref) => {
    const lv = rows.map((r) => r[3]); let iC = 0;
    for (let i = 20; i < N - 20; i += 1) if (lv[i] > lv[iC] || iC === 0) iC = lv[i] > lv[iC] || iC === 0 ? i : iC;
    const mean = (a, b) => { let s = 0, n = 0; for (let i = Math.max(0, a); i <= Math.min(N - 1, b); i += 1) if (Number.isFinite(lv[i])) { s += lv[i]; n += 1; } return n ? +(s / n).toFixed(3) : null; };
    const k1 = Math.round(Hb / DS), k2 = Math.round(2 * Hb / DS);
    let stepMax = 0, stepAt = 0;
    for (let i = 1; i < N; i += 1) { const d = Math.abs(lv[i] - lv[i - 1]); if (d > stepMax) { stepMax = d; stepAt = i; } }
    console.log(`levels ${tag} ${which} ` + JSON.stringify({ T, crestAt: +(iC * DS - 40).toFixed(1), crestY: lv[iC], behind: mean(iC - k2, iC - k1), front: mean(iC + k1, iC + k2), far40to20behind: mean(0, 40), lineMean: mean(0, N - 1), ref, stepMax: +stepMax.toFixed(3), stepAt: +(stepAt * DS - 40).toFixed(1), weightMax: Math.max(...rows.map((r) => r[2])) }));
    console.log(`levelrow ${tag} ${which} ${T} ` + lv.filter((_, i) => i % 2 === 0).map((v) => (Number.isFinite(v) ? v.toFixed(2) : "x")).join(" "));
  };
  const on = await open(true);
  const s0 = await start(on);
  const box = s0 ? await firstBox(on, s0.t) : null;
  const plan = [];
  if (box) {
    console.log("box " + JSON.stringify({ id: box.id, dims: box.dims, Hb: box.Hb, width: box.width, length: box.length, tSpawn: box.tSpawn, tBreak: box.tBreak, tLand: box.tLand, tFade: box.tFade }));
    const moments = [["build", box.tBreak - 1.0], ["break", box.tBreak + 0.1], ["landing", box.tLand + 0.15], ["bore", box.tLand + 1.2]];
    for (const [nm, T] of moments) {
      const held = await holdAt(on, T);
      const cur = (await on.p.evaluate(() => (__flip.on ? __flip.boxes() : []))).find((x) => x.id === box.id) || box;
      const lines = [];
      for (const [which, Z] of [["mid", 0.5 * box.width], ["endLo", 3], ["endHi", box.width - 3], ["ref100", 0.5 * box.width + 100]]) {
        const X0 = cur.xCrest - 40, o = [box.O[0] + X0 * box.ex[0] + Z * box.ez[0], box.O[1] + X0 * box.ex[1] + Z * box.ez[1]], ax = [box.ex[0] * DS, box.ex[1] * DS];
        lines.push({ which, o, ax });
      }
      plan.push({ nm, T: held, lines });
      let ref = null;
      for (const L of lines.slice().reverse()) {
        const rows = await probeLine(on.p, L.o, L.ax, N);
        if (L.which === "ref100") { let s = 0, n = 0; for (const r of rows) if (Number.isFinite(r[0])) { s += r[0]; n += 1; } ref = n ? +(s / n).toFixed(3) : null; }
        summarise("on " + nm, L.which, held, rows, box.Hb, ref);
      }
    }
  }
  report(on, "levels on");
  await on.p.close();
  if (plan.length) {
    const off = await open(false);
    await start(off);
    for (const m of plan) {
      await holdAt(off, m.T);
      let ref = null;
      for (const L of m.lines.slice().reverse()) {
        const rows = await probeLine(off.p, L.o, L.ax, N);
        if (L.which === "ref100") { let s = 0, n = 0; for (const r of rows) if (Number.isFinite(r[0])) { s += r[0]; n += 1; } ref = n ? +(s / n).toFixed(3) : null; }
        summarise("off " + m.nm, L.which, m.T, rows, box.Hb, ref);
      }
    }
    report(off, "levels off");
    await off.p.close();
  }
} else if (mode === "sheet") {
  // (step 4 addendum) comparison sheets from a diag run's frames (--from <dir>): for each of --views q3,along,topw the flip-off
  // frame over the flip-on frame at every moment (sheet-<view>-N.png, six moments a sheet), and the slices (sheet-slice.png)
  const { readdirSync } = await import("node:fs");
  const from = opt("from", ""), files = readdirSync(from);
  const p = await b.newPage({ viewport: { width: 1920, height: 400 } });
  const make = async (nameOut, cols, rowsOf, w) => {
    const html = `<html><body style="margin:0;background:#111;color:#eee;font:14px monospace"><table cellspacing=2>` + rowsOf.map(([lab, fn]) => `<tr><td>${lab}</td>` + cols.map((c) => `<td>${fn(c) ? `<img width=${w} src="file://${from}/${fn(c)}"><br>${c}` : ""}</td>`).join("") + "</tr>").join("") + "</table></body></html>";
    writeFileSync(`${out}/${nameOut}.html`, html);
    await p.goto(`file://${out}/${nameOut}.html`, { waitUntil: "load" });
    await p.screenshot({ path: `${out}/${nameOut}.png`, fullPage: true });
    console.log("sheet " + nameOut + " " + cols.join(","));
  };
  for (const v of opt("views", "q3,along,topw").split(",")) {
    const tags = files.filter((f) => f.startsWith(`on-${v}-t`)).map((f) => f.slice(`on-${v}-`.length, -4)).sort();
    for (let i = 0, n = 1; i < tags.length; i += 6, n += 1) await make(`sheet-${v}-${n}`, tags.slice(i, i + 6), [["off", (t) => (files.includes(`off-${v}-${t}.png`) ? `off-${v}-${t}.png` : "")], ["on", (t) => `on-${v}-${t}.png`]], 310);
  }
  const sl = files.filter((f) => f.startsWith("slice-mid-t")).sort();
  for (let i = 0, n = 1; i < sl.length; i += 3, n += 1) await make(`sheet-slice-${n}`, sl.slice(i, i + 3), [["slice", (f) => f]], 620);
  await p.close();
} else if (mode === "watch") {
  const flip = /(^|&)flip=1(&|$)/.test(Q);
  const until = Number(opt("until", "20"));
  // (the query is taken as given: flip=1 in --q turns the boxes on here)
  const p = await b.newPage({ viewport: { width: W, height: H } });
  const pg = { p, log: { errs: [], flip: [], sampler: [] }, flip };
  p.on("console", (m) => { const t = m.text(); if (t.startsWith("[samplercheck]")) pg.log.sampler.push((m.type() === "error" ? "ERROR " : "") + t); if (m.type() === "error") pg.log.errs.push(t); else if (t.startsWith("[flip]")) console.log(t); });
  p.on("pageerror", (e) => pg.log.errs.push("pageerror " + e.message));
  await p.addInitScript(INIT);
  const url = `http://127.0.0.1:${port}/?${Q}&fixdt=${FIXDT.toFixed(6)}`;
  console.log(url);
  await p.goto(url, { waitUntil: "load" });
  await p.waitForFunction(() => globalThis.__oceanState && globalThis.__oceanView, null, { timeout: 300000 });
  const s0 = await start(pg, false);
  if (s0) { const cams = { ...DEFCAM(s0.st.H, 12), ...CAMQ }; await setCam(p, pose(s0.C, s0.ex, cams[opt("view", "wide")])); }
  await holdAt(pg, until);
  await p.screenshot({ path: `${out}/watch.png` });
  console.log("__flip: " + await p.evaluate(() => (typeof globalThis.__flip === "undefined" ? "undefined" : JSON.stringify(__flip.on ? { stats: __flip.stats(), boxes: __flip.boxes().map((x) => ({ id: x.id, phase: x.phase, dims: x.dims, particles: x.particles, drift: x.drift })), past: __flip.past() } : { on: false, reason: __flip.reason }))));
  // (step 4) once more over every program now, after the boxes module has set its atlas unit; every line that names uFlipH is printed whole
  await p.evaluate(() => { if (globalThis.__samplerCheckScan) globalThis.__samplerCheckScan(); }); await p.waitForTimeout(300);
  console.log("sampler lines: " + pg.log.sampler.length); for (const s of pg.log.sampler.slice(0, 40)) console.log("  " + s.slice(0, 300));
  const fl = pg.log.sampler.filter((s) => s.includes("uFlipH"));
  console.log("uFlipH lines: " + fl.length + " units " + JSON.stringify(fl.map((s) => (/uFlipH@(\d+)/.exec(s) || [])[1])));
  if (fl.length) console.log("  last: " + fl[fl.length - 1]);
  report(pg, "watch");
  await p.close();
}
await b.close();
