import { escapeText as e } from "../../../shared/ui/text.js";
import { stamp } from "../../../core/context/store-context.js";
export { e, stamp };
export const time = value => value ? stamp(value).slice(5) : "尚未核实";
export const button = (action, title, value = "", style = "", disabled = false) =>
  `<button type="button" class="wb-btn ${style}" data-do="${action}" data-value="${e(value)}" ${disabled ? "disabled" : ""}>${e(title)}</button>`;
export const select = (name, options, current, label) =>
  `<select aria-label="${label}" data-field="${name}">${Object.entries(options).map(([id, text]) =>
    `<option value="${e(id)}" ${String(current) === id ? "selected" : ""}>${e(text)}</option>`).join("")}</select>`;
export const check = (name, id, title, selected) => `<label class="wb-check"><input type="checkbox" data-field="${name}" value="${e(id)}" ${selected ? "checked" : ""}>${e(title)}</label>`;
export const copy = (id, label = "") => `<button type="button" class="wb-copy" title="复制 ${e(id)}" data-do="copy" data-value="${e(id)}">${e(label + id)}<span aria-hidden="true"> ⧉</span></button>`;
export const empty = text => `<div class="wb-empty">${e(text)}</div>`;
export function heading(label, extra = "") {
  return `<div class="wb-row wb-title">${button("back", "‹ 返回")}<h2>${e(label)}</h2>${extra}</div>`;
}
