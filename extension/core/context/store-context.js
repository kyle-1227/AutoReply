import { shopKey, readShopSource } from "../store/identity.js";

export const isReviewPage = url => {
  try { const u = new URL(url); return /^https:\/\/seller-(my|sg)\.tiktok\.com$/.test(u.origin) && u.pathname === "/product/rating"; }
  catch { return false; }
};

export function pageKind(href) {
  if (isReviewPage(href)) return "rating";
  try {
    const u = new URL(href);
    if (/^https:\/\/seller-(my|sg)\.tiktok\.com$/.test(u.origin)) {
      if (/^\/product\/manage\/?$/.test(u.pathname)) return "listings";
      if (/^\/product\/create\/?$/.test(u.pathname)) return "listingCreate";
      if (/^\/product\/edit\/\d{1,50}\/?$/.test(u.pathname)) return "listingEdit";
      if (/^\/product\/stock\/?$/.test(u.pathname)) return "listingStock";
      return /^\/(?:order|orders)(?:\/|$)/.test(u.pathname) ? "order" : "seller";
    }
  } catch {}
  return null;
}

// Both supported markets use UTC+8 year round. Store all instants as epoch ms.
const dayMs = 86400000;
export function day(time = Date.now(), offset = 0) {
  return time && Number.isFinite(time) ? new Date(time + offset * dayMs + 8 * 3600000).toISOString().slice(0, 10) : "";
}
export const stamp = (ms) => (ms ? new Date(ms + 28800000).toISOString().slice(0, 16).replace("T", " ") : "时间未知");
export function timestamp(value) {
  const n = Number(value);
  if (n > 0 && n < 1e14) return Math.round(n < 1e11 ? n * 1000 : n);
  return null;
}
export function code(value) {
  return typeof value === "string" && /^\d{1,50}$/.test(value.trim()) ? value.trim() : "";
}
export async function storeContext(identity, expected, browser = chrome) {
  const tab = await browser.tabs.get(identity.tabId);
  const kind = pageKind(tab?.url);
  if (tab?.status === "loading" && tab.windowId === identity.windowId)
    throw Object.assign(Error("店铺页面正在加载，请稍候"), { code: "STORE_LOADING" });
  if (!kind || tab.windowId !== identity.windowId || tab.status !== "complete")
    throw Error("请在已登录的 MY 或 SG 店铺页操作");
  const shop = await readShopSource({ tabId: tab.id, windowId: tab.windowId, url: tab.url }, { browser });
  const key = shopKey(shop);
  if (expected && expected !== key)
    throw Object.assign(Error("店铺已切换，请重新打开本店评价"), { code: "STORE_CHANGED" });
  return { shop, key, tab, kind };
}
