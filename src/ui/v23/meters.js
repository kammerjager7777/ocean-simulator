// #42: the chop, age, current and clarity cards are gone (their controls are rows of the SEA STATE
// and WATER cards, seastate.js). These two hidden keyboard sliders stay, so the keys work as before.
import { ui } from "./core.js";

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
