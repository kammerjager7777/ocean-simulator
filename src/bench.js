// #149 ?bench=1: an FPS benchmark for a real machine (Michael's M4 Pro in Chrome). Imported by main.js only when
// the flag is on; nothing here runs otherwise. ?perf=1 (perf.js) is a separate timer and is left as it was.
//   - 10 s warm-up (fixed), then ?benchsec=N s of recording (default 30, clamped 5..300).
//   - The camera and the sea are locked for the run (globalThis.__oceanBenchLock, read by view.js, plus a
//     transparent shield over the page and a capture-phase key blocker), so the default view stays put.
//   - The tab going hidden (visibilitychange) or losing focus (blur) throws the samples away; the run waits for
//     the tab to be visible and focused again and starts over from the warm-up. The overlay counts the restarts.
//   - A small status plate while it runs, then an in-theme results card (v23 tokens) with a Copy button, and
//     window.__bench (a progress object while running, the full result with done: true at the end).
// Metrics, over the record window only, held frames (the backlog cap skipped the step) and paused frames left out:
//   frame ms     rAF to rAF, the interval that ends at each recorded frame
//   avg fps      1000 * frames / sum(frame ms)  (= 1000 / mean frame ms)
//   min fps      1000 / max frame ms
//   1% low       1000 / p99 frame ms (the 1st percentile of instantaneous fps)
//   p50/p95/p99  frame-ms percentiles, ceil rank (as perf.js stats())
//   sim rate     dt_sim / dt_wall: the sim time main.js stepped (simTime, its step capped at 0.05 s) over the wall
//                time since the last recorded frame. Average = window sum(dt_sim) / sum(dt_wall); minimum = per frame.
export const WARMUP_S = 10;
export const BENCH_MIN_S = 5, BENCH_MAX_S = 300, BENCH_DEFAULT_S = 30;

export function benchSeconds(raw) {
  const n = Number(raw);
  if (raw === null || raw === undefined || raw === "" || !Number.isFinite(n)) return BENCH_DEFAULT_S;
  return Math.min(BENCH_MAX_S, Math.max(BENCH_MIN_S, Math.round(n)));
}

// Ceil-rank percentile, the same rule as perf.js stats().
export function pct(sorted, q) {
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(q * sorted.length) - 1))];
}

export function summarise(frameMs, simRates, sumSim, sumWall) {
  if (!frameMs.length) return null;
  const sorted = Float64Array.from(frameMs).sort();
  let total = 0;
  for (const v of frameMs) total += v;
  const r = (v, d = 2) => (v === null || !Number.isFinite(v) ? null : Math.round(v * 10 ** d) / 10 ** d);
  const p50 = pct(sorted, 0.5), p95 = pct(sorted, 0.95), p99 = pct(sorted, 0.99), max = sorted[sorted.length - 1];
  let minRate = Infinity;
  for (const v of simRates) if (v < minRate) minRate = v;
  return {
    frames: frameMs.length,
    recordMs: r(total, 1),
    avgFps: r((1000 * frameMs.length) / total, 1),
    minFps: r(1000 / max, 1),
    low1Fps: r(1000 / p99, 1),
    frameMs: { mean: r(total / frameMs.length), p50: r(p50), p95: r(p95), p99: r(p99), max: r(max) },
    simRate: { avg: sumWall > 0 ? r(sumSim / sumWall, 3) : null, min: simRates.length ? r(minRate, 3) : null },
  };
}

function gpuInfo(gl) {
  try {
    const ext = gl && gl.getExtension && gl.getExtension("WEBGL_debug_renderer_info");
    if (!ext) return { renderer: "unavailable", vendor: "unavailable" };
    return { renderer: String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) || "unavailable"), vendor: String(gl.getParameter(ext.UNMASKED_VENDOR_WEBGL) || "unavailable") };
  } catch { return { renderer: "unavailable", vendor: "unavailable" }; }
}

const CSS = `
#bench-shield { position: fixed; inset: 0; z-index: 2147483000; background: transparent; cursor: progress; touch-action: none; }
#bench-status, #bench-card { font-family: var(--sans, "Barlow", "Helvetica Neue", Arial, sans-serif); color: #F7FAFD; }
#bench-status { position: fixed; top: 14px; left: 50%; transform: translateX(-50%); z-index: 2147483001; display: flex; align-items: stretch;
  background: rgba(5,17,29,.94); border: 1px solid rgba(255,255,255,.22); border-radius: 18px; overflow: hidden; pointer-events: none; }
#bench-status .el, #bench-card .el { width: 10px; background: var(--accent, #BFE3F7); flex: none; }
#bench-status .tx { padding: 7px 14px 7px 10px; display: flex; flex-direction: column; gap: 2px; min-width: 190px; }
#bench-status .cap, #bench-card .cap { font: 500 9px/11px var(--sans, sans-serif); letter-spacing: 1.5px; text-transform: uppercase; color: var(--accent, #BFE3F7); }
#bench-status .big { font: 600 15px/17px var(--sans, sans-serif); letter-spacing: .4px; font-variant-numeric: tabular-nums; }
#bench-status .bar { height: 3px; border-radius: 2px; background: rgba(255,255,255,.14); overflow: hidden; }
#bench-status .bar > i { display: block; height: 100%; width: 0; background: var(--accent, #BFE3F7); }
#bench-status .note, #bench-card .note { font: 500 10px/12px var(--sans, sans-serif); color: #FFB37A; }
#bench-card { position: fixed; top: 50%; left: 50%; transform: translate(-50%, -50%); z-index: 2147483002; display: flex; width: min(560px, calc(100vw - 32px));
  max-height: calc(100vh - 32px); background: rgba(5,17,29,.96); border: 1px solid rgba(255,255,255,.22); border-radius: 24px; overflow: hidden; box-shadow: 0 12px 40px rgba(0,0,0,.45); }
#bench-card .el { width: 16px; border-radius: 24px 0 0 24px; }
#bench-card .body { flex: 1; padding: 14px 18px 16px 14px; overflow: auto; }
#bench-card .head { display: flex; align-items: baseline; justify-content: space-between; gap: 12px; border-bottom: 2px solid var(--accent, #BFE3F7); padding-bottom: 6px; margin-bottom: 10px; }
#bench-card h2 { margin: 0; font: 600 15px/18px var(--sans, sans-serif); letter-spacing: 2px; text-transform: uppercase; }
#bench-card .tiles { display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 10px; }
#bench-card .tile { background: rgba(255,255,255,.06); border-radius: 12px; padding: 8px 10px; }
#bench-card .tile .n { font: 600 22px/25px var(--sans, sans-serif); font-variant-numeric: tabular-nums; }
#bench-card .tile .u { font: 500 10px/12px var(--sans, sans-serif); color: #C9D3DD; margin-left: 3px; }
#bench-card dl { display: grid; grid-template-columns: max-content 1fr; gap: 4px 14px; margin: 0 0 12px; font: 400 11px/14px var(--mono, ui-monospace, monospace); font-variant-numeric: tabular-nums; }
#bench-card dt { font: 500 9px/14px var(--sans, sans-serif); letter-spacing: 1.5px; text-transform: uppercase; color: var(--accent, #BFE3F7); }
#bench-card dd { margin: 0; color: #F0F5FA; word-break: break-word; }
#bench-card .foot { display: flex; gap: 8px; align-items: center; }
#bench-card button { font: 600 10px/12px var(--sans, sans-serif); letter-spacing: 1.5px; text-transform: uppercase; color: #0C1724; background: var(--accent, #BFE3F7);
  border: 0; border-radius: 12px; padding: 7px 16px; cursor: pointer; }
#bench-card button.ghost { color: #F7FAFD; background: rgba(255,255,255,.1); }
#bench-card button:focus-visible { outline: 1px solid #F5F7FB; outline-offset: 2px; }
#bench-card .copied { font: 500 10px/12px var(--sans, sans-serif); color: #C9D3DD; }
#bench-card .small { font: 400 10px/13px var(--sans, sans-serif); color: #C9D3DD; margin: 0 0 10px; }
`;

const BLOCK = ["keydown", "keyup", "keypress", "wheel", "pointerdown", "pointermove", "pointerup", "mousedown", "mouseup", "click", "dblclick", "contextmenu", "touchstart", "touchmove", "input", "change"];

export function createBench({ gl, canvas, query, seconds, version, physicsMode, island }) {
  const RECORD_S = seconds;
  const style = document.createElement("style");
  style.id = "bench-style";
  style.textContent = CSS;
  document.head.appendChild(style);
  const shield = document.createElement("div");
  shield.id = "bench-shield";
  const status = document.createElement("div");
  status.id = "bench-status";
  status.setAttribute("role", "status");
  status.innerHTML = `<div class="el"></div><div class="tx"><span class="cap">Benchmark</span><span class="big">Starting</span><span class="bar"><i></i></span><span class="note" hidden></span></div>`;
  document.body.append(shield, status);
  const sBig = status.querySelector(".big"), sBar = status.querySelector(".bar > i"), sNote = status.querySelector(".note");

  // The lock: view.js's camera handlers read the flag (its key handler is on window ahead of this one); the
  // shield takes every pointer and wheel; this capture blocker stops keys and the rest before the page sees them.
  globalThis.__oceanBenchLock = true;
  const inOverlay = (e) => { const t = e.target; return !!(t && t.closest && t.closest("#bench-card")); };
  const block = (e) => {
    if (inOverlay(e)) return;
    e.stopImmediatePropagation();
    if (e.cancelable && e.type !== "input" && e.type !== "change") e.preventDefault();
  };
  for (const t of BLOCK) addEventListener(t, block, { capture: true, passive: false });
  const unlock = () => {
    globalThis.__oceanBenchLock = false;
    for (const t of BLOCK) removeEventListener(t, block, { capture: true });
    shield.remove();
  };

  let phase = "warmup"; // warmup | record | waiting (hidden / unfocused) | done
  let phaseStart = null; // the first frame's rAF time of this phase
  let prevNow = null, prevSim = null, prevSimNow = null;
  let frameMs = [], simRates = [], sumSim = 0, sumWall = 0, held = 0, paused = 0;
  let restarts = 0;
  const restartLog = [];
  let hiddenNow = typeof document !== "undefined" && document.hidden;
  let focusLost = false;
  let lastReason = null;
  const lodStart = { v: null };

  const progress = () => {
    window.__bench = { done: false, completed: false, phase, warmupSeconds: WARMUP_S, recordSeconds: RECORD_S, restarts, restartReasons: restartLog.slice(), lastRestart: lastReason, elapsed: phaseStart === null || !Number.isFinite(lastNow) ? 0 : Math.max(0, (lastNow - phaseStart) / 1000), frames: frameMs.length };
  };
  let lastNow = NaN;

  function resetSamples() {
    frameMs = []; simRates = []; sumSim = 0; sumWall = 0; held = 0; paused = 0;
    prevNow = null; prevSim = null; prevSimNow = null; phaseStart = null;
  }
  function restart(reason) {
    if (phase === "done") return;
    // Nothing to throw away while it is already waiting; count one restart per interruption.
    if (phase !== "waiting") {
      restarts += 1;
      lastReason = reason;
      restartLog.push(reason);
    }
    resetSamples();
    phase = "waiting";
    showStatus();
    progress();
  }
  function maybeResume() {
    if (phase !== "waiting" || hiddenNow || focusLost) return;
    resetSamples();
    phase = "warmup";
    showStatus();
    progress();
  }
  const onVis = () => {
    hiddenNow = document.hidden;
    if (hiddenNow) restart("the tab was hidden");
    else maybeResume();
  };
  const onBlur = () => { focusLost = true; restart("the tab lost focus"); };
  const onFocus = () => { focusLost = false; maybeResume(); };
  document.addEventListener("visibilitychange", onVis);
  addEventListener("blur", onBlur);
  addEventListener("focus", onFocus);
  if (hiddenNow) { phase = "waiting"; }

  function showStatus(now) {
    const restartNote = restarts ? `Restarted because ${lastReason} (restart ${restarts})` : "";
    sNote.hidden = !restartNote;
    sNote.textContent = restartNote;
    if (phase === "waiting") {
      sBig.textContent = hiddenNow ? "Waiting for the tab" : "Waiting for focus";
      sBar.style.width = "0";
      return;
    }
    const el = phaseStart === null || now === undefined ? 0 : (now - phaseStart) / 1000;
    if (phase === "warmup") {
      sBig.textContent = `Warming up ${Math.min(WARMUP_S, Math.floor(el))}/${WARMUP_S} s`;
      sBar.style.width = `${Math.min(100, (100 * el) / WARMUP_S)}%`;
    } else if (phase === "record") {
      sBig.textContent = `Recording ${Math.min(RECORD_S, Math.floor(el))}/${RECORD_S} s`;
      sBar.style.width = `${Math.min(100, (100 * el) / RECORD_S)}%`;
    }
  }
  progress();
  let statusAt = 0;

  function record(now, extra = {}) {
    if (phase === "done" || phase === "waiting") return;
    lastNow = now;
    if (phaseStart === null) phaseStart = now;
    const el = (now - phaseStart) / 1000;
    if (phase === "warmup") {
      if (el >= WARMUP_S) {
        phase = "record";
        phaseStart = now;
        prevNow = now;
        prevSim = extra.simTime;
        prevSimNow = now;
        lodStart.v = globalThis.__detailDist;
      }
    } else {
      if (extra.held || extra.paused) {
        if (extra.held) held += 1; else paused += 1;
      } else if (prevNow !== null) {
        const wall = now - prevNow;
        if (wall > 0) frameMs.push(wall);
        // sim rate: the sim time stepped since the last stepped frame over the wall time since it, so a held
        // frame's time (which the next step takes) is not counted against one interval
        const simWall = now - prevSimNow;
        const sim = Number.isFinite(extra.simTime) && Number.isFinite(prevSim) ? extra.simTime - prevSim : NaN;
        if (simWall > 0 && Number.isFinite(sim)) { simRates.push((1000 * sim) / simWall); sumSim += sim; sumWall += simWall / 1000; }
      }
      // rAF to rAF: the next frame interval starts at this frame either way
      if (!extra.held && !extra.paused) { prevSim = extra.simTime; prevSimNow = now; }
      prevNow = now;
      if (el >= RECORD_S) { finish(); return; }
    }
    if (now - statusAt > 200) { statusAt = now; showStatus(now); progress(); }
  }

  function finish() {
    phase = "done";
    const s = summarise(frameMs, simRates, sumSim, sumWall);
    const dpr = window.devicePixelRatio || 1;
    const r = canvas.getBoundingClientRect();
    const cssW = Math.round(r.width), cssH = Math.round(r.height);
    const lodAuto = globalThis.__oceanUI23 && globalThis.__oceanUI23.debug && globalThis.__oceanUI23.debug.lodAuto;
    const result = {
      done: true,
      completed: !!s,
      version,
      warmupSeconds: WARMUP_S,
      recordSeconds: RECORD_S,
      restarts,
      restartReasons: restartLog.slice(),
      ...(s || { frames: 0 }),
      heldFrames: held,
      pausedFrames: paused,
      devicePixelRatio: dpr,
      canvas: { width: canvas.width, height: canvas.height, cssWidth: cssW, cssHeight: cssH },
      gpu: gpuInfo(gl),
      physics: physicsMode,
      query: query || "",
      preset: globalThis.__seaPreset || null,
      island: island || null,
      detail: { auto: lodAuto ? !!lodAuto.on : null, start: lodStart.v ?? null, end: globalThis.__detailDist ?? null },
      userAgent: navigator.userAgent,
      methods: {
        avgFps: "1000 * frames / sum(frame ms) = 1000 / mean frame ms",
        minFps: "1000 / max frame ms",
        low1Fps: "1000 / p99 frame ms (1st percentile of instantaneous fps)",
        percentiles: "ceil rank, rAF-to-rAF frame ms, record window only, held and paused frames left out",
        simRate: "avg = sum(sim dt) / sum(wall dt) over the window; min = per frame sim dt / wall dt",
      },
    };
    result.text = toText(result);
    window.__bench = result;
    console.log("__bench " + JSON.stringify({ ...result, text: undefined, methods: undefined }));
    status.remove();
    unlock();
    showCard(result);
  }

  function showCard(R) {
    const card = document.createElement("div");
    card.id = "bench-card";
    card.setAttribute("role", "dialog");
    card.setAttribute("aria-label", "Benchmark results");
    const esc = (v) => String(v).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
    const f = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "n/a" : v.toFixed(d));
    const fm = R.frameMs || {};
    const sr = R.simRate || {};
    const res = `${R.canvas.width}×${R.canvas.height}` + (R.canvas.cssWidth !== R.canvas.width || R.canvas.cssHeight !== R.canvas.height ? ` (CSS ${R.canvas.cssWidth}×${R.canvas.cssHeight})` : "");
    const rows = [
      ["Frame time", `p50 ${f(fm.p50, 2)} · p95 ${f(fm.p95, 2)} · p99 ${f(fm.p99, 2)} ms (max ${f(fm.max, 2)})`],
      ["Sim rate", `avg ${f(sr.avg, 3)} · min ${f(sr.min, 3)} (1.0 = real time)`],
      ["Frames", `${R.frames || 0} in ${f((R.recordMs || 0) / 1000, 1)} s · held ${R.heldFrames} · paused ${R.pausedFrames}`],
      ["Display", `DPR ${R.devicePixelRatio} · ${res}`],
      ["GPU", `${R.gpu.renderer}`],
      ["GPU vendor", `${R.gpu.vendor}`],
      ["Detail", R.detail.auto === null ? `${R.detail.end ?? "n/a"}` : `${R.detail.auto ? "Auto" : "manual"} ${R.detail.start ?? "n/a"} → ${R.detail.end ?? "n/a"}`],
      ["Version", R.version],
      ["Flags", R.query || "(none)"],
      ["Preset", [R.preset ? `sea ${R.preset}` : null, R.island ? `island ${R.island}` : null].filter(Boolean).join(" · ") || "none"],
      ["Physics", R.physics],
      ["Restarts", R.restarts ? `${R.restarts} (${R.restartReasons.join("; ")})` : "0"],
    ];
    card.innerHTML = `<div class="el"></div><div class="body">
      <div class="head"><h2>Benchmark</h2><span class="cap">${esc(R.warmupSeconds)} s warm-up · ${esc(R.recordSeconds)} s recorded</span></div>
      ${R.restarts ? `<p class="note">Restarted because ${esc(R.restartReasons[R.restartReasons.length - 1])} (${R.restarts} restart${R.restarts > 1 ? "s" : ""})</p>` : ""}
      ${R.completed ? "" : `<p class="note">No frames were recorded.</p>`}
      <div class="tiles">
        <div class="tile"><div class="cap">Average</div><span class="n">${f(R.avgFps)}</span><span class="u">fps</span></div>
        <div class="tile"><div class="cap">Minimum</div><span class="n">${f(R.minFps)}</span><span class="u">fps</span></div>
        <div class="tile"><div class="cap">1% low</div><span class="n">${f(R.low1Fps)}</span><span class="u">fps</span></div>
      </div>
      <p class="small">Average = 1000 × frames ÷ recorded ms. Minimum = 1000 ÷ the longest frame. 1% low = 1000 ÷ the 99th-percentile frame time (the 1st percentile of instantaneous fps).</p>
      <dl>${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
      <div class="foot"><button type="button" class="copy">Copy results</button><button type="button" class="ghost close">Close</button><span class="copied" aria-live="polite"></span></div>
    </div>`;
    document.body.appendChild(card);
    const msg = card.querySelector(".copied");
    card.querySelector(".copy").addEventListener("click", async () => {
      const ok = await copyText(R.text);
      msg.textContent = ok ? "Copied" : "Copy failed: select the text in window.__bench.text";
      window.__bench.copied = ok;
    });
    card.querySelector(".close").addEventListener("click", () => card.remove());
  }

  return { record, get phase() { return phase; } };
}

export function toText(R) {
  const f = (v, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "n/a" : v.toFixed(d));
  const fm = R.frameMs || {};
  const sr = R.simRate || {};
  return [
    `Ocean Simulator benchmark (${R.version})`,
    `Average fps     ${f(R.avgFps)}  (1000 * frames / recorded ms)`,
    `Minimum fps     ${f(R.minFps)}  (1000 / max frame ms)`,
    `1% low fps      ${f(R.low1Fps)}  (1000 / p99 frame ms)`,
    `Frame time ms   p50 ${f(fm.p50, 2)}  p95 ${f(fm.p95, 2)}  p99 ${f(fm.p99, 2)}  max ${f(fm.max, 2)}  mean ${f(fm.mean, 2)}`,
    `Sim rate        avg ${f(sr.avg, 3)}  min ${f(sr.min, 3)}  (1.0 = real time)`,
    `Frames          ${R.frames || 0} over ${f((R.recordMs || 0) / 1000, 2)} s recorded, after ${R.warmupSeconds} s warm-up; held ${R.heldFrames}, paused ${R.pausedFrames}`,
    `Display         devicePixelRatio ${R.devicePixelRatio}; canvas ${R.canvas.width}x${R.canvas.height}${R.canvas.cssWidth !== R.canvas.width || R.canvas.cssHeight !== R.canvas.height ? ` (CSS ${R.canvas.cssWidth}x${R.canvas.cssHeight})` : ""}`,
    `GPU             ${R.gpu.renderer}`,
    `GPU vendor      ${R.gpu.vendor}`,
    `Detail          ${R.detail.auto === null ? "n/a" : R.detail.auto ? "Auto" : "manual"} ${R.detail.start ?? "n/a"} -> ${R.detail.end ?? "n/a"}`,
    `Physics         ${R.physics}`,
    `Flags           ${R.query || "(none)"}`,
    `Preset          ${[R.preset ? `sea ${R.preset}` : null, R.island ? `island ${R.island}` : null].filter(Boolean).join(", ") || "none"}`,
    `Restarts        ${R.restarts}${R.restarts ? ` (${R.restartReasons.join("; ")})` : ""}`,
    `Browser         ${R.userAgent}`,
    `Completed       ${R.completed ? "yes" : "no"}`,
  ].join("\n");
}

async function copyText(text) {
  try {
    if (navigator.clipboard && navigator.clipboard.writeText) { await navigator.clipboard.writeText(text); return true; }
  } catch { /* denied: fall back */ }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.cssText = "position:fixed;left:-9999px;top:0;opacity:0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    ta.remove();
    return ok;
  } catch { return false; }
}
