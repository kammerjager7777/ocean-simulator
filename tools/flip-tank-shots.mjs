// v0.14 #131 stage 2a: frames and stats of the FLIP test tank.
// node tools/flip-tank-shots.mjs <outDir> [--view surface|particles|both|slice] [--cam side|three|front]
//   [--times 0,1,2,...] [--port 4620] [--size 2000x460] [--eye x,y,z --target x,y,z --fov deg] [--q "flipdx=0.2&..."]
//   [--also particles,slice]   extra views shot at every time from the same run
// Serve the worktree first: python3 -m http.server 4620 --bind 127.0.0.1
import { mkdirSync } from "node:fs";
const PW = process.env.PLAYWRIGHT || "/Users/michael-dev/tools/shot/node_modules/playwright/index.mjs";
const { chromium } = await import(PW);
const args = process.argv.slice(2);
const out = args[0];
if (!out) { console.error("usage: node tools/flip-tank-shots.mjs <outDir> [options]"); process.exit(2); }
const opt = (k, d) => { const i = args.indexOf("--" + k); return i > 0 ? args[i + 1] : d; };
const view = opt("view", "surface"), cam = opt("cam", "side"), port = opt("port", "4620");
const [W, H] = opt("size", "2000x460").split("x").map(Number);
const DEF = [0, 1, 2, 3, 4, 5, 5.2, 5.4, 5.6, 5.8, 6, 6.2, 6.4, 6.6, 6.8, 7, 7.5, 8, 9, 10];
const times = opt("times", "") ? opt("times", "").split(",").map(Number) : DEF;
const also = opt("also", "") ? opt("also", "").split(",") : [];
const tag = opt("tag", `${view}-${cam}`);
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ args: ["--enable-unsafe-webgpu", "--enable-gpu", "--ignore-gpu-blocklist", "--use-angle=metal"] });
const p = await b.newPage({ viewport: { width: W, height: H } });
const errs = [];
p.on("console", (m) => { if (m.type() === "error") errs.push(m.text()); else if (m.text().startsWith("[flip]")) console.log(m.text()); });
p.on("pageerror", (e) => errs.push("pageerror " + e.message));
// --plain "<query>": load the ordinary page (no flip) for 10 s, shoot it, report console errors and that __flip is absent
if (opt("plain", null) !== null) {
  await p.goto(`http://127.0.0.1:${port}/?${opt("plain", "")}`, { waitUntil: "load" });
  await p.waitForTimeout(10000);
  const info = await p.evaluate(() => ({ flip: typeof globalThis.__flip, webgpuCanvas: !!document.querySelector("#flip-canvas"), seaCanvas: !!document.querySelector("#sea"), view: typeof globalThis.__oceanView }));
  console.log("plain page:", JSON.stringify(info));
  await p.screenshot({ path: `${out}/plain.png` });
  console.log("console errors:", errs.length, errs.slice(0, 8).join(" | "));
  await b.close();
  process.exit(0);
}
const extra = opt("q", "");
await p.goto(`http://127.0.0.1:${port}/?flip=tank&flippause=1&flipview=${view}&flipcam=${cam}${extra ? "&" + extra : ""}`, { waitUntil: "load" });
await p.waitForFunction(() => globalThis.__flip, null, { timeout: 120000 });
const on = await p.evaluate(() => ({ on: __flip.on, reason: __flip.reason }));
console.log(JSON.stringify(on));
if (on.on) {
  if (opt("eye", "")) await p.evaluate((c) => __flip.cam(c), { eye: opt("eye").split(",").map(Number), target: opt("target").split(",").map(Number), fov: Number(opt("fov", "30")) });
  for (const t of times) {
    const t0 = Date.now();
    const s = await p.evaluate((t) => __flip.stepTo(t), t);
    if (!(await p.evaluate(() => __flip.on))) { console.log("fallback:", await p.evaluate(() => __flip.reason)); break; }
    s.wallMs = Date.now() - t0;
    s.drift = +(100 * (s.fluidVolume - s.volume0) / s.volume0).toFixed(3);
    console.log(JSON.stringify(s));
    const name = (v) => `${out}/${tag === `${view}-${cam}` ? `${v}-${cam}` : tag + "-" + v}-t${t.toFixed(2).padStart(5, "0")}.png`;
    await p.screenshot({ path: name(view) });
    for (const v of also) { await p.evaluate((v) => __flip.view(v), v); await p.screenshot({ path: name(v) }); }
    if (also.length) await p.evaluate((v) => __flip.view(v), view);
  }
}
console.log("console errors:", errs.length, errs.slice(0, 8).join(" | "));
await b.close();
