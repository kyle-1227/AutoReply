import { orderTarget, orderNavigation } from "./link.js";
import { getRow, updateMeta } from "../../storage/archive.js";
import { storeContext } from "../../core/context/store-context.js";
import { waitForShopTab } from "../reviews/archive/history.js";

export async function navigateOrder({ identity, action, session, key, tab, shop, kind, meta: m, payload: p }) {
  if (action === "back") {
    if (!session) throw Error("没有来源评价");
    const original = await storeContext({ tabId: session.tabId, windowId: tab.windowId }, key);
    if (original.kind !== "rating") throw Error("原评分页已离开");
    await chrome.tabs.update(session.tabId, { active: true });
    return {};
  }
  if (action === "order") {
    const row = await getRow(key, p.id);
    if (!row) throw Error("评价记录不存在");
    const list = m.listUrl || (shop.market === "MY" ? "https://seller-my.tiktok.com/order?shop_region=MY" : "");
    const target = orderNavigation(row, shop, list);
    if (p.orderId !== target.id) throw Error("订单关联已变化，请先刷新并重新核实");
    const query = orderTarget(list, shop);
    if (p.list) {
      target.url = query && !query.id ? query.url : "";
      target.copy = true;
    }
    // Clipboard writes need the originating panel to still have focus.
    if (target.copy && !p.copied) return { copy: target.id, query: !!target.url, unavailable: !target.url };
    if (target.url) {
      const opened = await chrome.tabs.create({ url: target.url, windowId: tab.windowId, active: false });
      if (kind === "rating")
        await chrome.storage.session.set({
          ["autoreply.back." + opened.id]: { key, orderId: target.id, tabId: tab.id },
        });
      let actual;
      try {
        actual = await waitForShopTab(opened, key);
      } catch (error) {
        await chrome.storage.session.remove("autoreply.back." + opened.id);
        const failed = await chrome.tabs.get(opened.id).catch(() => null);
        if (failed && !failed.active && failed.url === target.url) {
          await chrome.tabs.remove(opened.id).catch(() => {});
        }
        if (error.code === "STORE_CHANGED") throw error;
        if (!target.copy && query && !query.id) return { copy: target.id, query: true };
        return { copy: p.copied ? null : target.id, unavailable: true };
      }
      const redirected = orderTarget(actual.tab.url, shop);
      if (actual.kind !== "order" || !redirected || (target.copy ? !!redirected.id : redirected.id !== target.id)) {
        await chrome.storage.session.remove("autoreply.back." + opened.id);
        if (actual.kind === "order" && redirected && !redirected.id) {
          if (!actual.tab.active) await chrome.tabs.remove(opened.id).catch(() => {});
          await updateMeta(key, (m) => ({ ...m, listUrl: redirected.url }));
          return { copy: target.id, query: true };
        }
        throw Error("订单页身份或编号不符，已停止跳转");
      }
      await storeContext(identity, key);
      await chrome.tabs.update(opened.id, { active: true });
    }
    return { unavailable: !target.url };
  }
}
