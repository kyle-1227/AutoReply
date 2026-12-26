import { createQueue } from "../../../shared/utils/queue.js";
const prefix = "autoreply.listings.demo.v1:";
const memory = new Map();
const run = createQueue();
export const shops = ["MY · 样例店 A", "SG · 样例店 B"];
export function demoKey(shop) {
  if (!shops.includes(shop)) throw Error("无效的演示店铺");
  return prefix + shop;
}
export function readDemo(shop) {
  const key = demoKey(shop);
  return run(async () => {
    const value = globalThis.chrome?.storage?.local
      ? (await chrome.storage.local.get(key))[key] : memory.get(key);
    if (value?.shop === shop && value?.schema === 1) return structuredClone(value);
  });
}
export function writeDemo(data) {
  const key = demoKey(data.shop);
  const value = structuredClone(data);
  return run(async () => {
    if (globalThis.chrome?.storage?.local) await chrome.storage.local.set({ [key]: value });
    else memory.set(key, value);
  });
}
