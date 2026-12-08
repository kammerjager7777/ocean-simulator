// #116 Builds the sand / rock detail layers (assets/sand/*.webp) from the Poly Haven CC0 2k maps.
// node tools/build-sand-tex.mjs <source dir> [out dir]
//   source dir: <name>_diff_2k.jpg, <name>_nor_2k.jpg (or _nor_gl_), _disp_2k.jpg, _ao_2k.jpg for each material
// Per material two RGBA layers:
//   <name>-a.webp: RGB = sqrt(clamp(ratio, 0, 4) / 4), A = AO / mean(AO) * 0.5 (so 1.0 -> 128)
//                  ratio = linear albedo / its local mean (a broad blur, mixed with the global mean by HP), then
//                  renormalised so every channel's decoded mean is 1.000: the detail only, the sand colour stays the LUT's
//   <name>-n.webp: RGB = OpenGL tangent normal * 0.5 + 0.5, A = displacement (0..1, mean ~0.5)
// Decoding goes through sips (BMP, no colour conversion: the sources are sRGB-tagged) and cwebp writes the files.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";
import os from "node:os";

const SRC = process.argv[2] || "/tmp/v012-assets/sand";
const OUT = process.argv[3] || new URL("../assets/sand/", import.meta.url).pathname;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "sandtex-"));
const N = 2048;
// hp: share of the local mean (blur sigma in px) the ratio is taken against; the rest is the global mean.
// A broad damp blotch repeats with the tile and reads as a pattern, so most of it goes; the grains, pebbles,
// shell bits, ripple marks and cracks stay.
const MATS = [
  { name: "coast_sand_04", hp: 0.85, sigma: 70 },
  { name: "aerial_beach_02", hp: 0.55, sigma: 160 },
  { name: "dark_rock", hp: 0.6, sigma: 110 },
];

function readBmp(file) {
  const bmp = path.join(TMP, path.basename(file) + ".bmp");
  execFileSync("sips", ["-s", "format", "bmp", file, "--out", bmp], { stdio: "ignore" });
  const b = fs.readFileSync(bmp);
  const off = b.readUInt32LE(10), w = b.readInt32LE(18), hRaw = b.readInt32LE(22), bpp = b.readUInt16LE(28);
  const h = Math.abs(hRaw), bytes = bpp / 8, stride = Math.ceil((w * bytes) / 4) * 4;
  if (w !== N || h !== N) throw new Error(`${file}: ${w}x${h}`);
  const out = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    const row = hRaw > 0 ? h - 1 - y : y;
    for (let x = 0; x < w; x++) {
      const p = off + row * stride + x * bytes, o = (y * w + x) * 3;
      out[o] = b[p + 2] / 255; out[o + 1] = b[p + 1] / 255; out[o + 2] = b[p] / 255; // BGR(A)
    }
  }
  return out;
}
const toLin = (c) => (c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4));

// Wrapped box blur, 3 passes (~gaussian), one channel at a time, in place.
function blur(ch, sigma) {
  const r = Math.max(1, Math.round(Math.sqrt((12 * sigma * sigma) / 3 + 1) / 2));
  const tmp = new Float32Array(N * N);
  const pass = (src, dst, horiz) => {
    const inv = 1 / (2 * r + 1);
    for (let a = 0; a < N; a++) {
      let s = 0;
      const at = (i) => (horiz ? src[a * N + ((i + N) % N)] : src[((i + N) % N) * N + a]);
      for (let i = -r; i <= r; i++) s += at(i);
      for (let i = 0; i < N; i++) {
        if (horiz) dst[a * N + i] = s * inv; else dst[i * N + a] = s * inv;
        s += at(i + r + 1) - at(i - r);
      }
    }
  };
  for (let k = 0; k < 3; k++) { pass(ch, tmp, true); pass(tmp, ch, false); }
}

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function writePng(file, rgba) {
  const raw = Buffer.alloc(N * (N * 4 + 1));
  for (let y = 0; y < N; y++) { raw[y * (N * 4 + 1)] = 0; Buffer.from(rgba.buffer, y * N * 4, N * 4).copy(raw, y * (N * 4 + 1) + 1); }
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc32(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(N, 0); ihdr.writeUInt32BE(N, 4); ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  fs.writeFileSync(file, Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw, { level: 6 })), chunk("IEND", Buffer.alloc(0))]));
}

const find = (name, kinds) => { for (const k of kinds) { const f = path.join(SRC, `${name}_${k}_2k.jpg`); if (fs.existsSync(f)) return f; } throw new Error(`no ${kinds} for ${name}`); };
fs.mkdirSync(OUT, { recursive: true });
const report = {};
for (const m of MATS) {
  const diff = readBmp(find(m.name, ["diff"]));
  const nor = readBmp(find(m.name, ["nor_gl", "nor"]));
  const disp = readBmp(find(m.name, ["disp"]));
  const ao = readBmp(find(m.name, ["ao"]));
  const P = N * N;
  // ratio = linear / mix(global mean, local mean, hp), per channel
  const ratio = [0, 1, 2].map((c) => { const a = new Float32Array(P); for (let i = 0; i < P; i++) a[i] = toLin(diff[i * 3 + c]); return a; });
  for (const ch of ratio) {
    let mean = 0; for (let i = 0; i < P; i++) mean += ch[i]; mean /= P;
    const loc = Float32Array.from(ch); blur(loc, m.sigma);
    for (let i = 0; i < P; i++) ch[i] = ch[i] / Math.max(1e-4, mean + m.hp * (loc[i] - mean));
  }
  // renormalise so the decoded (8-bit, squared) mean is 1 per channel: two passes take out the rounding
  const enc = new Uint8Array(P * 4);
  const decMean = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    let s = 1;
    for (let it = 0; it < 3; it++) {
      let sum = 0;
      for (let i = 0; i < P; i++) { const v = Math.round(255 * Math.sqrt(Math.min(4, Math.max(0, ratio[c][i] * s)) / 4)); sum += (v / 255) ** 2 * 4; }
      const mean = sum / P; s /= mean; decMean[c] = mean;
    }
    for (let i = 0; i < P; i++) enc[i * 4 + c] = Math.round(255 * Math.sqrt(Math.min(4, Math.max(0, ratio[c][i] * s)) / 4));
    let sum = 0; for (let i = 0; i < P; i++) sum += (enc[i * 4 + c] / 255) ** 2 * 4; decMean[c] = sum / P;
  }
  let aoMean = 0; for (let i = 0; i < P; i++) aoMean += ao[i * 3]; aoMean /= P;
  for (let i = 0; i < P; i++) enc[i * 4 + 3] = Math.min(255, Math.round(128 * ao[i * 3] / aoMean));
  // normal convention: in GL (+Y up) green follows +dh/drow (rows run down); in DX it is the opposite
  let corr = 0;
  for (let y = 1; y < N - 1; y += 3) for (let x = 0; x < N; x += 3) { const dh = disp[((y + 1) * N + x) * 3] - disp[((y - 1) * N + x) * 3]; corr += dh * (nor[(y * N + x) * 3 + 1] - 0.5); }
  const flipG = corr < 0;
  const encN = new Uint8Array(P * 4);
  let dMean = 0; for (let i = 0; i < P; i++) dMean += disp[i * 3]; dMean /= P;
  for (let i = 0; i < P; i++) {
    encN[i * 4] = Math.round(nor[i * 3] * 255);
    encN[i * 4 + 1] = Math.round((flipG ? 1 - nor[i * 3 + 1] : nor[i * 3 + 1]) * 255);
    encN[i * 4 + 2] = Math.round(nor[i * 3 + 2] * 255);
    encN[i * 4 + 3] = Math.min(255, Math.max(0, Math.round((disp[i * 3] - dMean + 0.5) * 255))); // centred on 0.5
  }
  // ratio spread (for the report)
  let sd = 0; for (let i = 0; i < P; i++) { const l = 0.2126 * ratio[0][i] + 0.7152 * ratio[1][i] + 0.0722 * ratio[2][i]; sd += (l - 1) ** 2; }
  const pa = path.join(TMP, `${m.name}-a.png`), pn = path.join(TMP, `${m.name}-n.png`);
  writePng(pa, enc); writePng(pn, encN);
  if (process.env.KEEP) { fs.copyFileSync(pa, path.join(process.env.KEEP, path.basename(pa))); fs.copyFileSync(pn, path.join(process.env.KEEP, path.basename(pn))); }
  // Lossy WebP q90 (sharp YUV) for both: lossless was 36 MB for the six layers (the sand is grain noise, which does
  // not compress), q90 is ~15 MB. Measured on the normals: RMS slope error 0.03-0.08 against an RMS slope of 0.10-0.34,
  // all of it in the finest (2 mm) texels, which the shader only shows at a hand's distance. AO at alpha_q 80.
  execFileSync("cwebp", ["-quiet", "-q", "90", "-m", "6", "-sharp_yuv", "-exact", "-alpha_q", "80", pa, "-o", path.join(OUT, `${m.name}-a.webp`)]);
  execFileSync("cwebp", ["-quiet", "-q", "90", "-m", "6", "-sharp_yuv", "-exact", "-alpha_q", "100", pn, "-o", path.join(OUT, `${m.name}-n.webp`)]);
  report[m.name] = { decodedMean: decMean.map((v) => +v.toFixed(4)), lumaSD: +Math.sqrt(sd / P).toFixed(3), aoMean: +aoMean.toFixed(3), dispMean: +dMean.toFixed(3), normal: flipG ? "DirectX (flipped to GL)" : "OpenGL",
    bytes: { a: fs.statSync(path.join(OUT, `${m.name}-a.webp`)).size, n: fs.statSync(path.join(OUT, `${m.name}-n.webp`)).size } };
  console.log(m.name, JSON.stringify(report[m.name]));
}
fs.rmSync(TMP, { recursive: true, force: true });
