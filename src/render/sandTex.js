// #116 (0.12) CC0 photo detail on the procedural sand and rock (Poly Haven: Coast Sand 04, Aerial Beach 02, Dark
// Rock; assets/CREDITS.md). Detail only: every layer is the photo over its own (local) mean, so the sand's colour,
// and the seabed LUT baked to it, stay as they were; the photo adds grain, pebbles and shell bits, its relief
// (normal map) and its crevices (AO), all faded to 1 as the pixel's footprint grows past what the texels can hold.
//
// One sampler, sandArr (a 2D array, unit SAND_UNIT), so the sea program stays at 15 samplers: its layer 6 also
// carries the reef's cluster cell table (the old clusterTex, read with texelFetch: the same bytes).
//   layer 0/1 coast sand  ratio+AO / normal+disp     (3.94 m tile)
//   layer 2/3 aerial beach ratio+AO / normal+disp    (20 m tile)
//   layer 4/5 dark rock   ratio+AO / normal+disp     (2.42 m tile)
//   layer 6   cluster cell table (RGBA8, n x n at the corner)
// ?assets=old: none of it compiled (the v011 shaders, clusterTex as it was).
const Q = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
export const ASSETS_OLD = Q.get("assets") === "old";
// Unit 25, not 26: the lip's station texture (lipView.js LIP_TEX_UNIT) is a sampler2D on 26, and the
// island sea program samples both. Two samplers of different types on one texture unit make
// glDrawElements INVALID_OPERATION ("Two textures of different types use the same sampler location"),
// so the sea, the sand, the island and the seabed were not drawn when the island was on.
export const SAND_UNIT = 25;
export const SAND_N = 2048;
export const SAND_LAYERS = 7;
export const CLUSTER_LAYER = 6;
const qn = (name, def, lo, hi) => { const v = Number(Q.get(name)); return (Q.has(name) && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def).toFixed(4); };

// Tuning (URL overrides for A/B): contrast of the sand photo (1 = the photo's own), its chroma share, the relief
// (normal map) strength, AO share; rock likewise.
export const SAND_TEX_DEFS = `#define SD_CONTRAST ${qn("sdcon", 0.35, 0, 2)}
#define SD_AERIAL ${qn("sdaer", 0.55, 0, 2)}
#define SD_CHROMA ${qn("sdchroma", 0.4, 0, 1)}
#define SD_RELIEF ${qn("sdrelief", 0.5, 0, 2)}
#define SD_AO ${qn("sdao", 0.35, 0, 1)}
#define RK_CONTRAST ${qn("rkcon", 0.9, 0, 2)}
#define RK_RELIEF ${qn("rkrelief", 1.0, 0, 2)}
#define RK_CHROMA ${qn("rkchroma", 0.5, 0, 1)}
`;

// The cluster cell table, read at cell c (vec2, whole numbers). ?assets=old keeps the v011 text exactly.
export const CLUSTER_DECL_GLSL = ASSETS_OLD ? "" : "uniform highp sampler2DArray sandArr;\nuniform float uSandOn;\n";
export const CLUSTER_READ = ASSETS_OLD ? "texture2D(clusterTex, (c + 0.5) / clusterGrid.z)" : `texelFetch(sandArr, ivec3(ivec2(c), ${CLUSTER_LAYER}), 0)`;

// sdSandMul(sp, fp, L, h, wall): the multiplier for the sand colour at sp (the sea xz in metres), fp its pixel footprint
// in metres, L the light the ripples are shaded by, h the water over it (m, 0 ashore), wall 1 on the cut-away face.
// sdRockMul likewise for the rock. Both return 1 until the images are in (uSandOn).
export const SAND_TEX_GLSL = ASSETS_OLD ? "" : SAND_TEX_DEFS + `const vec3 SD_LUM = vec3(0.2126, 0.7152, 0.0722);
vec2 sdRot(vec2 v, float a) { float c = cos(a), s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
// ratio (rgb, decoded v^2 * 4) and AO over its mean (a / 0.5)
vec4 sdRatio(vec2 uv, float L) { vec4 t = texture(sandArr, vec3(uv, L)); return vec4(t.rgb * t.rgb * 4.0, t.a * 1.9922); }
// tangent slope (x along u, y along t: the image's rows run down t, a GL map's green points up) and height about 0
vec3 sdNrm(vec2 uv, float L) { vec4 t = texture(sandArr, vec3(uv, L)); return vec3(t.r * 2.0 - 1.0, 1.0 - t.g * 2.0, t.a - 0.5); }
// Two taps of one material, turned and scaled apart and laid over each other by a slow noise and their own heights
// (the higher grains win, as on a real bed), so the tile does not repeat. Out: ratio.rgb, ao in .a; slope (sea xz) in sl.
vec4 sdPair(vec2 sp, float S, float L, float seed, out vec2 sl) {
  vec2 u1 = sdRot(sp, 0.61 + seed) / S + vec2(0.13, 0.71) + seed;
  vec2 u2 = sdRot(sp, -1.07 + seed) / (S * 1.31) + vec2(0.57, 0.29) - seed;
  vec3 n1 = sdNrm(u1, L + 1.0), n2 = sdNrm(u2, L + 1.0);
  float m = sfNoise(sp * (0.75 / S) + 2.7 + seed) + 0.35 * sfNoise(sp * (2.3 / S) + 8.1);
  float b = clamp((m - 0.675) * 5.0 + (n2.z - n1.z) * 4.0 + 0.5, 0.0, 1.0);
  vec4 r = mix(sdRatio(u1, L), sdRatio(u2, L), b);
  // back to the sea frame: u = R(a) sp / S, so a slope in uv turns by -a
  sl = mix(sdRot(n1.xy, -(0.61 + seed)), sdRot(n2.xy, 1.07 - seed), b);
  return r;
}
float sdShade(vec2 sl, vec3 L, float k) {
  vec3 n = normalize(vec3(sl.x * k, 1.0, sl.y * k));
  vec3 Ln = normalize(L);
  float flat0 = max(Ln.y, 0.25);
  return clamp(max(dot(n, Ln), 0.0) / flat0, 0.45, 1.6);
}
vec3 sdSandMul(vec2 sp, float fp, vec3 L, float h, float wall) {
  if (uSandOn < 0.5) return vec3(1.0);
  // coast sand texels are 1.9 mm: its grains carry to a ~20 cm footprint (the mips average them out before that,
  // the fade takes the last of the pattern so the 4 m tile never shows); the aerial beach (1 cm texels, 20 m tile)
  // carries the broad marks to ~1.2 m
  float kC = (1.0 - smoothstep(0.012, 0.2, fp)) * (1.0 - wall);
  float kA = (1.0 - smoothstep(0.05, 0.6, fp)) * (1.0 - wall);
  if (kC + kA < 0.002) return vec3(1.0);
  vec2 slC = vec2(0.0), slA = vec2(0.0);
  vec4 rC = kC > 0.002 ? sdPair(sp, 3.94, 0.0, 0.0, slC) : vec4(1.0);
  vec4 rA = sdPair(sp, 20.0, 2.0, 0.37, slA);
  vec3 cC = mix(vec3(dot(rC.rgb, SD_LUM)), rC.rgb, SD_CHROMA);
  vec3 cA = mix(vec3(dot(rA.rgb, SD_LUM)), rA.rgb, SD_CHROMA);
  vec3 r = (1.0 + (cC - 1.0) * SD_CONTRAST * kC) * (1.0 + (cA - 1.0) * SD_CONTRAST * SD_AERIAL * kA);
  // crevices: the AO over its mean, half strength (the sun's share has no AO)
  r *= mix(1.0, rC.a, SD_AO * kC) * mix(1.0, rA.a, SD_AO * 0.6 * kA);
  // relief: the photo's normals light the grains by the same light as the ripples; water over the bed spreads the
  // light (less relief with depth), and the shade fades with the texels
  float kR = SD_RELIEF * mix(1.0, 0.45, smoothstep(0.5, 8.0, h));
  r *= mix(1.0, sdShade(slC, L, 1.0), kR * kC) * mix(1.0, sdShade(slA, L, 1.0), kR * 0.7 * kA);
  return r;
}
// One projection of the rock: a fine pair (2.42 m) and a broad one (6.5x, the cracks and strata at the scale of the
// bench), contrast, AO; the relief only on the top projection (top 1).
vec3 sdRockPlane(vec2 p, float fp, vec3 L, float kL, float top) {
  float kR = 1.0 - smoothstep(0.012, 0.25, fp);
  float kB = 1.0 - smoothstep(0.08, 1.6, fp);
  if (kR + kB < 0.002) return vec3(1.0);
  vec2 sl1 = vec2(0.0), sl2 = vec2(0.0);
  vec4 r1 = kR > 0.002 ? sdPair(p, 2.42, 4.0, 0.21, sl1) : vec4(1.0);
  vec4 r2 = sdPair(p * 0.155, 2.42, 4.0, 0.83, sl2);
  vec3 c1 = mix(vec3(dot(r1.rgb, SD_LUM)), r1.rgb, RK_CHROMA), c2 = mix(vec3(dot(r2.rgb, SD_LUM)), r2.rgb, RK_CHROMA);
  vec3 r = (1.0 + (c1 - 1.0) * RK_CONTRAST * kR) * (1.0 + (c2 - 1.0) * RK_CONTRAST * 0.6 * kB);
  r *= mix(1.0, r1.a, 0.6 * kR) * mix(1.0, r2.a, 0.4 * kB);
  if (top > 0.5) r *= mix(1.0, sdShade(sl1, L, 1.4), kL * kR) * mix(1.0, sdShade(sl2, L, 1.0), kL * 0.8 * kB);
  return r;
}
// sp the sea xz, y the bed height there (its slope is taken from the screen derivatives of both, so any caller's
// point works: the floor pass and the sea's refracted look alike), h the water over it. Triplanar: the island's
// cliff faces take the photo on vertical planes instead of a stretched top projection.
vec3 sdRockMul(vec2 sp, float y, vec3 L, float h) {
  if (uSandOn < 0.5) return vec3(1.0);
  vec2 dSx = dFdx(sp), dSy = dFdy(sp);
  float dYx = dFdx(y), dYy = dFdy(y);
  float det = dSx.x * dSy.y - dSx.y * dSy.x;
  vec2 g = abs(det) > 1e-10 ? vec2(dYx * dSy.y - dYy * dSx.y, dSx.x * dYy - dSy.x * dYx) / det : vec2(0.0);
  float gl = length(g);
  if (gl > 6.0) g *= 6.0 / gl;
  vec3 n = normalize(vec3(-g.x, 1.0, -g.y));
  vec3 w = n * n; w *= w; w /= (w.x + w.y + w.z);
  float fp = max(length(dSx), length(dSy));
  float fpV = max(fp, max(abs(dYx), abs(dYy)));
  float kL = RK_RELIEF * mix(1.0, 0.5, smoothstep(0.5, 8.0, h));
  vec3 r = vec3(0.0);
  r += w.y > 0.02 ? w.y * sdRockPlane(sp, fp, L, kL, 1.0) : vec3(w.y);
  r += w.x > 0.02 ? w.x * sdRockPlane(vec2(sp.y, y) + 31.0, fpV, L, kL, 0.0) : vec3(w.x);
  r += w.z > 0.02 ? w.z * sdRockPlane(vec2(sp.x, y) + 57.0, fpV, L, kL, 0.0) : vec3(w.z);
  return r;
}
`;

// The array: allocated at once (so the cluster table has its layer from the first frame), the six photo layers
// filled as the WebP files arrive, then mipmapped with anisotropic filtering. Data, not colour: RGBA8, no sRGB, no
// premultiplication, no colour-space conversion (createImageBitmap options).
export function createSandArray(gl) {
  if (ASSETS_OLD || typeof WebGL2RenderingContext === "undefined" || !(gl instanceof WebGL2RenderingContext)) return null;
  const tex = gl.createTexture();
  const levels = Math.floor(Math.log2(SAND_N)) + 1;
  gl.activeTexture(gl.TEXTURE0 + SAND_UNIT);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, levels, gl.RGBA8, SAND_N, SAND_N, SAND_LAYERS);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);
  gl.activeTexture(gl.TEXTURE0);
  const S = { tex, ready: false, loaded: 0, error: null };
  const files = ["coast_sand_04-a", "coast_sand_04-n", "aerial_beach_02-a", "aerial_beach_02-n", "dark_rock-a", "dark_rock-n"];
  const load = async (name, layer) => {
    const res = await fetch(`assets/sand/${name}.webp?v=0.14.0`);
    if (!res.ok) throw new Error(`${name}: ${res.status}`);
    const bmp = await createImageBitmap(await res.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
    gl.activeTexture(gl.TEXTURE0 + SAND_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, SAND_N, SAND_N, 1, gl.RGBA, gl.UNSIGNED_BYTE, bmp);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
    gl.activeTexture(gl.TEXTURE0);
    bmp.close?.();
    S.loaded += 1;
  };
  Promise.all(files.map((f, i) => load(f, i))).then(() => {
    gl.activeTexture(gl.TEXTURE0 + SAND_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.generateMipmap(gl.TEXTURE_2D_ARRAY);
    gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    const an = gl.getExtension("EXT_texture_filter_anisotropic");
    if (an) gl.texParameterf(gl.TEXTURE_2D_ARRAY, an.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(16, gl.getParameter(an.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 1));
    gl.activeTexture(gl.TEXTURE0);
    S.ready = true;
    globalThis.__sandReady = true;
  }).catch((e) => { S.error = String(e); console.warn("sand textures:", e); });
  // the cluster cell table (n x n RGBA8) into its layer, level 0 (texelFetch reads only that level)
  S.setCells = (n, cells) => {
    const prev = gl.getParameter(gl.ACTIVE_TEXTURE);
    gl.activeTexture(gl.TEXTURE0 + SAND_UNIT);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, CLUSTER_LAYER, n, n, 1, gl.RGBA, gl.UNSIGNED_BYTE, cells);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.activeTexture(prev);
  };
  globalThis.__sandTex = S;
  return S;
}
