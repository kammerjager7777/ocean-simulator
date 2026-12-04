// #57 a small binary glTF 2.0 (.glb) reader for the pirate ship: the JSON and BIN chunks, the node
// tree (matrix or TRS), mesh primitives (triangles only) with POSITION, NORMAL and indices, and each
// material's baseColorFactor and doubleSided. No skins, no animation. Plain arrays out.
// #118 also TEXCOORD_0, TEXCOORD_1 and a per-vertex _AO when present (uv0, uv1, ao), the primitive's and the
// material's extras, and the file's extras on the returned array (prims.extras). Images are not read here: the
// galleon names its texture layers in extras and the view fetches them.
const COMP = { 5120: Int8Array, 5121: Uint8Array, 5122: Int16Array, 5123: Uint16Array, 5125: Uint32Array, 5126: Float32Array };
const WIDTH = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 };
const mul4 = (a, b) => {
  const o = new Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    let s = 0;
    for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
    o[c * 4 + r] = s;
  }
  return o;
};
const trs = (n) => {
  if (Array.isArray(n.matrix) && n.matrix.length === 16) return n.matrix.slice();
  const [tx, ty, tz] = n.translation || [0, 0, 0], [qx, qy, qz, qw] = n.rotation || [0, 0, 0, 1], [sx, sy, sz] = n.scale || [1, 1, 1];
  return [
    (1 - 2 * (qy * qy + qz * qz)) * sx, 2 * (qx * qy + qz * qw) * sx, 2 * (qx * qz - qy * qw) * sx, 0,
    2 * (qx * qy - qz * qw) * sy, (1 - 2 * (qx * qx + qz * qz)) * sy, 2 * (qy * qz + qx * qw) * sy, 0,
    2 * (qx * qz + qy * qw) * sz, 2 * (qy * qz - qx * qw) * sz, (1 - 2 * (qx * qx + qy * qy)) * sz, 0,
    tx, ty, tz, 1,
  ];
};
// cofactor of the upper 3x3, column-major: the normal matrix up to a positive scale (sign kept by det)
const normalMat = (m) => {
  const a = m[0], b = m[1], c = m[2], d = m[4], e = m[5], f = m[6], g = m[8], h = m[9], i = m[10];
  const det = a * (e * i - f * h) - d * (b * i - c * h) + g * (b * f - c * e);
  const s = det < 0 ? -1 : 1;
  return [s * (e * i - f * h), s * (f * g - d * i), s * (d * h - e * g), s * (c * h - b * i), s * (a * i - c * g), s * (b * g - a * h), s * (b * f - c * e), s * (c * d - a * f), s * (a * e - b * d)];
};
export function parseGLB(buf) {
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== 0x46546c67 || dv.getUint32(4, true) !== 2) throw new Error("glb: not a glTF 2.0 binary");
  let off = 12, json = null, bin = null;
  while (off + 8 <= buf.byteLength) {
    const len = dv.getUint32(off, true), type = dv.getUint32(off + 4, true);
    if (type === 0x4e4f534a) json = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, off + 8, len)));
    else if (type === 0x004e4942) bin = { off: off + 8, len };
    off += 8 + len;
  }
  if (!json) throw new Error("glb: no JSON chunk");
  const read = (ai) => {
    const a = json.accessors[ai], view = json.bufferViews[a.bufferView], T = COMP[a.componentType], w = WIDTH[a.type];
    if (!T || !w || !bin) throw new Error("glb: unsupported accessor " + ai);
    const base = bin.off + (view.byteOffset || 0) + (a.byteOffset || 0), stride = view.byteStride || T.BYTES_PER_ELEMENT * w;
    const out = new Float64Array(a.count * w);
    const get = { 5120: "getInt8", 5121: "getUint8", 5122: "getInt16", 5123: "getUint16", 5125: "getUint32", 5126: "getFloat32" }[a.componentType];
    for (let i = 0; i < a.count; i++) for (let k = 0; k < w; k++) out[i * w + k] = dv[get](base + i * stride + k * T.BYTES_PER_ELEMENT, true);
    return out;
  };
  const prims = [];
  const visit = (ni, parent) => {
    const n = json.nodes[ni], m = mul4(parent, trs(n)), nm = normalMat(m);
    if (n.mesh !== undefined) for (const p of json.meshes[n.mesh].primitives) {
      if ((p.mode ?? 4) !== 4 || p.attributes.POSITION === undefined) continue;
      const P = read(p.attributes.POSITION), N = p.attributes.NORMAL !== undefined ? read(p.attributes.NORMAL) : null;
      const count = P.length / 3, pos = new Float32Array(count * 3), nrm = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2];
        for (let r = 0; r < 3; r++) pos[i * 3 + r] = m[r] * x + m[4 + r] * y + m[8 + r] * z + m[12 + r];
        if (N) {
          const a = N[i * 3], b = N[i * 3 + 1], c = N[i * 3 + 2];
          const u = nm[0] * a + nm[3] * b + nm[6] * c, v = nm[1] * a + nm[4] * b + nm[7] * c, w = nm[2] * a + nm[5] * b + nm[8] * c, l = Math.hypot(u, v, w) || 1;
          nrm[i * 3] = u / l; nrm[i * 3 + 1] = v / l; nrm[i * 3 + 2] = w / l;
        }
      }
      let idx;
      if (p.indices !== undefined) idx = Uint32Array.from(read(p.indices));
      else { idx = new Uint32Array(count); for (let i = 0; i < count; i++) idx[i] = i; }
      const mat = p.material !== undefined ? json.materials[p.material] : {};
      const pbr = mat.pbrMetallicRoughness || {};
      const pr = { pos, nrm: N ? nrm : null, idx, color: (pbr.baseColorFactor || [1, 1, 1, 1]).slice(), doubleSided: !!mat.doubleSided, name: mat.name || "" };
      const A = p.attributes;
      if (A.TEXCOORD_0 !== undefined) pr.uv0 = Float32Array.from(read(A.TEXCOORD_0));
      if (A.TEXCOORD_1 !== undefined) pr.uv1 = Float32Array.from(read(A.TEXCOORD_1));
      if (A._AO !== undefined) pr.ao = Float32Array.from(read(A._AO));
      if (p.extras) pr.extras = p.extras;
      if (mat.extras) pr.matExtras = mat.extras;
      prims.push(pr);
    }
    for (const c of n.children || []) visit(c, m);
  };
  const scene = json.scenes ? json.scenes[json.scene || 0] : { nodes: json.nodes.map((_, i) => i) };
  for (const ni of scene.nodes) visit(ni, [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  if (json.extras) prims.extras = json.extras;
  return prims;
}
