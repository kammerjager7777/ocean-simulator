// v33 real scale (issue #21 phase 1): reversed-Z depth for the main view.
// The orbit camera can now sit a few metres from the boat while the far plane is ~2 km
// out, so the scene renders into an offscreen MSAA target with a 32-bit float depth
// buffer, EXT_clip_control's zero-to-one clip depth, depth cleared to 0 and GREATER as
// the test (near = 1, far = 0). The light pass keeps its own standard depth (its
// shadow map encodes gl_FragCoord.z): standardDepth() / reversedDepth() switch the
// global state around it. ?revz=0 keeps the old path (24-bit default buffer, LESS).
const state = new WeakMap();

// Decided before the context exists: with reversed-Z the canvas itself carries no
// MSAA (the offscreen target does, and resolves into it).
export function revzWanted() {
  if (typeof location !== "undefined" && new URLSearchParams(location.search).get("revz") === "0") return false;
  try {
    const c = document.createElement("canvas");
    const g = c.getContext("webgl2");
    const ok = !!(g && g.getExtension("EXT_clip_control"));
    const lose = g && g.getExtension("WEBGL_lose_context");
    if (lose) lose.loseContext();
    return ok;
  } catch {
    return false;
  }
}

export function enableRevz(gl) {
  const ext = gl.getExtension("EXT_clip_control");
  if (!ext) return null;
  const s = { ext, fb: null, color: null, depth: null, w: 0, h: 0, samples: Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 4) };
  const rawBind = gl.bindFramebuffer.bind(gl);
  s.rawBind = rawBind;
  // Every pass that "returns to the screen" binds null: send it to the offscreen target.
  // Reads of null stay on the real default buffer (only the ?gldebug probes read it).
  gl.bindFramebuffer = (target, fb) => rawBind(target, fb === null && target !== gl.READ_FRAMEBUFFER && s.fb ? s.fb : fb);
  state.set(gl, s);
  reversedDepth(gl);
  return s;
}

export function revzOf(gl) {
  return state.get(gl) || null;
}

export function reversedDepth(gl) {
  const s = state.get(gl); if (!s) return;
  s.ext.clipControlEXT(s.ext.LOWER_LEFT_EXT, s.ext.ZERO_TO_ONE_EXT);
  gl.depthFunc(gl.GREATER);
  gl.clearDepth(0);
}

export function standardDepth(gl) {
  const s = state.get(gl); if (!s) return;
  s.ext.clipControlEXT(s.ext.LOWER_LEFT_EXT, s.ext.NEGATIVE_ONE_TO_ONE_EXT);
  gl.depthFunc(gl.LESS);
  gl.clearDepth(1);
}

// glPolygonOffset pushes "away" with positive values only in standard depth.
export function polyOffset(gl, factor, units) {
  const r = state.get(gl) ? -1 : 1;
  gl.polygonOffset(factor * r, units * r);
}

// The depth format for any other target drawn with the main view matrix.
export function sceneDepthFormat(gl) {
  return state.get(gl) ? gl.DEPTH_COMPONENT32F : gl.DEPTH_COMPONENT24;
}

// (Re)allocate the offscreen target at the drawing-buffer size and bind it.
export function bindMain(gl, w, h) {
  const s = state.get(gl); if (!s) return false;
  if (!s.fb || s.w !== w || s.h !== h) {
    if (s.fb) { gl.deleteFramebuffer(s.fb); gl.deleteRenderbuffer(s.color); gl.deleteRenderbuffer(s.depth); }
    const rbWas = gl.getParameter(gl.RENDERBUFFER_BINDING);
    s.color = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, s.color);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s.samples, gl.RGBA8, w, h);
    s.depth = gl.createRenderbuffer(); gl.bindRenderbuffer(gl.RENDERBUFFER, s.depth);
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, s.samples, gl.DEPTH_COMPONENT32F, w, h);
    gl.bindRenderbuffer(gl.RENDERBUFFER, rbWas);
    s.fb = gl.createFramebuffer();
    s.rawBind(gl.FRAMEBUFFER, s.fb);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, s.color);
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, s.depth);
    const st = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    s.w = w; s.h = h;
    if (st !== gl.FRAMEBUFFER_COMPLETE) {
      console.warn("revz: offscreen target incomplete (" + st + "), drawing to the canvas");
      s.fb = null;
    }
  }
  s.rawBind(gl.FRAMEBUFFER, s.fb);
  return !!s.fb;
}

// Resolve the MSAA target into the canvas.
export function presentMain(gl) {
  const s = state.get(gl); if (!s || !s.fb) return;
  const sc = gl.isEnabled(gl.SCISSOR_TEST); if (sc) gl.disable(gl.SCISSOR_TEST);
  s.rawBind(gl.READ_FRAMEBUFFER, s.fb);
  s.rawBind(gl.DRAW_FRAMEBUFFER, null);
  gl.blitFramebuffer(0, 0, s.w, s.h, 0, 0, s.w, s.h, gl.COLOR_BUFFER_BIT, gl.NEAREST);
  s.rawBind(gl.FRAMEBUFFER, s.fb);
  if (sc) gl.enable(gl.SCISSOR_TEST);
}

// Projection with the clip depth the context uses. Reversed: near -> 1, far -> 0.
export function perspectiveFor(gl, fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  if (state.get(gl)) {
    const k = near / (far - near);
    return new Float32Array([
      f / aspect, 0, 0, 0,
      0, f, 0, 0,
      0, 0, k, -1,
      0, 0, far * k, 0,
    ]);
  }
  const nf = 1 / (near - far);
  return new Float32Array([
    f / aspect, 0, 0, 0,
    0, f, 0, 0,
    0, 0, (far + near) * nf, -1,
    0, 0, (2 * far * near) * nf, 0,
  ]);
}
