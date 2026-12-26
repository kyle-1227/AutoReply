import { APP_VERSION, PROTOCOL_VERSION } from "../../protocol.js";

export const capabilities = Object.freeze({
  version: APP_VERSION, protocol: PROTOCOL_VERSION, bridge: 1,
  actions: Object.freeze(["reviews.read", "products.read"])
});
export const bindingKeys = ["tenant", "device", "ref", "epoch", "market", "shopId", "action"];
export const reasons = ["login", "verification", "identity", "page_changed", "window",
  "takeover", "busy", "expired", "interrupted", "incompatible", "cleanup"];
export const exact = (obj, keys) => !!obj && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(k => Object.hasOwn(obj, k));
export const label = value => typeof value === "string" && /^[\w-]{1,80}$/.test(value);
export const sameBinding = (a, b) => !!a && !!b && bindingKeys.every(k => a[k] === b[k]);
export function validBinding(b) {
  return exact(b, bindingKeys) && [b.tenant, b.device, b.ref].every(label) &&
    ["MY", "SG"].includes(b.market) && typeof b.shopId === "string" && /^\d{1,50}$/.test(b.shopId) &&
    Number.isSafeInteger(b.epoch) && b.epoch > 0 && capabilities.actions.includes(b.action);
}
export function compatible(h) {
  return exact(h, [...Object.keys(capabilities), "binding", "instance"]) && label(h.instance) &&
    h.version === capabilities.version && h.protocol === capabilities.protocol && h.bridge === capabilities.bridge &&
    JSON.stringify(h.actions) === JSON.stringify(capabilities.actions) && validBinding(h.binding);
}
export function validTask(task, binding, now = Date.now()) {
  return validBinding(binding) && exact(task, [...bindingKeys, "operator", "batch", "id", "lease", "expires", "boundary"]) &&
    Number.isInteger(task.boundary) && task.boundary >= 0 && task.boundary <= 100 &&
    sameBinding(task, binding) && [task.operator, task.batch, task.id, task.lease].every(label) &&
    Number.isSafeInteger(task.expires) && task.expires > now && task.expires <= now + 60000;
}
