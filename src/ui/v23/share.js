// Short versioned scene link. The heightmap stays out of the URL; only a preset id.
// Old links (wind, island, cam..., no s=) are left alone.

const PRESET = "sandbar";

export function parseShare(search) {
  const q = new URLSearchParams(search);
  const raw = q.get("s");
  if (!raw) return null;
  const p = raw.split(".");
  if (p[0] !== "1" || p.length < 11) return null;
  const num = (i) => Number(p[i]);
  return {
    wind: num(1) / 10,
    dir: num(2),
    size: num(3),
    age: num(4) / 100,
    cur: (num(5) - 30) / 10,
    override: num(6) === 1,
    chop: num(7) / 10,
    clarity: num(8) / 10,
    island: num(9) === 1,
    preset: p[10] || PRESET,
    waves: p[11] === "h" ? "hybrid" : "spectral",
  };
}

export function encodeShare(s) {
  const n = (v, d = 0) => String(Math.round(v));
  return [
    "1",
    n(s.wind * 10),
    n(s.dir),
    n(s.size),
    n(s.age * 100),
    n(s.cur * 10 + 30),
    s.override ? "1" : "0",
    n(s.chop * 10),
    n(s.clarity * 10),
    s.island ? "1" : "0",
    s.preset || PRESET,
    s.waves === "hybrid" ? "h" : "s",
  ].join(".");
}

// If the share says the island is on, the shader is only built when island=1
// is its own query. Add it and reload once.
// #71: it never takes an island=1 away. An s= that says the island is off beside an explicit
// island=1 is the Island row's own reload (hud.js) on a page that had a share in its address:
// removing the flag turned the island off again a moment after it appeared. The flag wins.
export function islandRedirect(href) {
  const u = new URL(href);
  const s = parseShare(u.search);
  if (!s) return null;
  const has = u.searchParams.get("island") === "1";
  if (s.island && !has) {
    u.searchParams.set("island", "1");
    return u.href;
  }
  return null;
}
// #71: a reload the HUD makes (the Island row, the island and boat types) keeps any s= in the
// address. Its island bit and sea size are rewritten to the new page's, so the share never
// disagrees with the explicit flags. size null leaves the share's own size.
export function reshare(params, { island, size = null }) {
  const raw = params.get("s");
  if (!raw || !parseShare("?s=" + encodeURIComponent(raw))) return;
  const p = raw.split(".");
  p[9] = island ? "1" : "0";
  if (Number.isFinite(size) && size > 0) p[3] = String(Math.round(size));
  params.set("s", p.join("."));
}

export function shareSettingsFromPage() {
  const q = (id) => document.getElementById(id);
  const steep = globalThis.__steep || {};
  return {
    wind: Number(q("spd").value),
    dir: Number(q("dir").value),
    // #74 the storm tile (seastate.js) is not a size the user chose: share the one from before it
    size: globalThis.__autoTile && globalThis.__autoTile.active ? globalThis.__autoTile.before : Number(q("size").value),
    age: Number(q("age").value),
    cur: Number(q("cur").value),
    override: !!steep.override,
    chop: Number(q("chop").value),
    clarity: Number(q("clarity").value),
    island: new URLSearchParams(location.search).get("island") === "1",
    islandType: ((t) => (t === "beach" || t === "rocky" ? t : "reef"))(new URLSearchParams(location.search).get("islandtype")),
    depth: globalThis.__depthRequest ? globalThis.__depthRequest.request : Number(q("depth").value),
    preset: PRESET,
    waves: globalThis.__waves === "hybrid" ? "hybrid" : "spectral",
    lod: Number.isFinite(globalThis.__detailDist) ? globalThis.__detailDist : 1,
    // #39: the swell fields the user has taken over (null: follows the sea age). Island on or off (#65).
    swell: globalThis.__swellUser ? { ...globalThis.__swellUser } : null,
    // #42: the tide (island only) and the named preset still in force (null: Custom)
    tide: q("tide") ? Number(q("tide").value) : 0,
    seaPreset: globalThis.__seaPreset || null,
    // #21 (b) the camera mode (view.js): orbit is left out of the link, and so is the Storm preset's own boat camera
    cam: globalThis.__oceanCamMode || "orbit",
  };
}

// The swell rides beside s= as ?swell=, ?swellH=, ?swellT=, ?swelldir= (shoreWaves.js,
// swellUserFromSearch reads them). Only the fields the user has set are written.
export function writeSwellParams(params, user) {
  for (const k of ["swell", "swellH", "swellT", "swelldir", "swellspread"]) params.delete(k);
  if (!user) return;
  const r = (v, n) => String(Number(Number(v).toFixed(n)));
  if (user.height !== null && user.height !== undefined) {
    if (user.height > 0) { params.set("swell", "1"); params.set("swellH", r(user.height, 2)); }
    else params.set("swell", "0");
  }
  if (user.period !== null && user.period !== undefined) params.set("swellT", r(user.period, 2));
  if (user.dir !== null && user.dir !== undefined) params.set("swelldir", String(Math.round(user.dir)));
  // #42 Spread, 0 Clean .. 1 Mixed (left out while it follows the wind sea)
  if (user.spread !== null && user.spread !== undefined) params.set("swellspread", r(user.spread, 2));
}

// #42: the tide (?tide=, metres, left out at 0) and the named preset (?preset=calm|trade|groundswell|storm,
// left out once the sea has been edited away from it: Custom). Both beside s=.
export const PRESET_NAMES = Object.freeze(["calm", "trade", "groundswell", "storm"]);
export function writeSeaParams(params, { tide = 0, preset = null } = {}) {
  params.delete("tide");
  params.delete("preset");
  const t = Math.round((Number(tide) || 0) * 10) / 10;
  if (t !== 0) params.set("tide", t.toFixed(1));
  if (preset && PRESET_NAMES.includes(preset)) params.set("preset", preset);
}

export function shareUrl(settings, href) {
  const u = new URL(href);
  u.searchParams.set("s", encodeShare(settings));
  if (settings.island) u.searchParams.set("island", "1");
  else u.searchParams.delete("island");
  // The island type rides beside s= as its own flag (reef, the default, is left out).
  if (settings.islandType === "beach" || settings.islandType === "rocky") u.searchParams.set("islandtype", settings.islandType);
  else if (settings.islandType === "reef") u.searchParams.delete("islandtype");
  // The requested depth rides beside s= too (main.js reads ?depth=); s= carries the size.
  u.searchParams.delete("size");
  if (Number.isFinite(settings.depth)) u.searchParams.set("depth", String(settings.depth));
  else u.searchParams.delete("depth");
  // #34 Detail distance rides as ?lod= (hud.js); 1, the default, is left out.
  if (Number.isFinite(settings.lod) && settings.lod !== 1) u.searchParams.set("lod", String(settings.lod));
  else u.searchParams.delete("lod");
  if (settings.swell !== undefined) writeSwellParams(u.searchParams, settings.island ? settings.swell : null);
  if (settings.tide !== undefined || settings.seaPreset !== undefined) writeSeaParams(u.searchParams, { tide: settings.island ? settings.tide : 0, preset: settings.seaPreset });
  if (settings.cam !== undefined) {
    if (/^(boat|deck|chase|beach)$/.test(settings.cam) && (settings.cam !== "beach" || settings.island) && !(settings.cam === "boat" && settings.seaPreset === "storm")) u.searchParams.set("cam", settings.cam);
    else u.searchParams.delete("cam");
  }
  return u.href;
}

export function applyShareToInputs(share) {
  if (!share) return;
  const set = (id, v) => {
    const el = document.getElementById(id);
    if (el) el.value = String(v);
  };
  set("spd", share.wind);
  set("dir", share.dir);
  set("size", share.size);
  set("age", share.age);
  set("cur", share.cur);
  set("clarity", share.clarity);
  if (share.override) set("chop", share.chop);
}
