// Runs the shore-wave bake (shoreBake.js) off the main thread. One message in (the sea and
// island it is for), one out (the tiles, transferred). Nothing here reads the page.
import { bakeShore } from "./shoreBake.js";

self.onmessage = (e) => {
  try {
    const r = bakeShore(e.data);
    self.postMessage(r, r.swellA0 ? [r.tiles.buffer, r.swellA0.buffer] : [r.tiles.buffer]);
  } catch (err) {
    self.postMessage({ key: e.data && e.data.key, error: String((err && err.stack) || err) });
  }
};
