import { shopKey } from "./identity.js";

export const aliasPrefix = "autoreply.shop-alias.v1:";
export const aliasKey = shop => aliasPrefix + shopKey(shop);
export const cleanAlias = value => String(value ?? "").trim().replace(/\s+/g, " ").slice(0, 40);

export async function readAlias(shop, storage = chrome.storage.local) {
  const key = aliasKey(shop);
  return cleanAlias((await storage.get(key))[key]);
}

export async function saveAlias(shop, value, storage = chrome.storage.local) {
  const key = aliasKey(shop), alias = cleanAlias(value);
  if (alias) await storage.set({ [key]: alias });
  else await storage.remove(key);
  return alias;
}
