export function shopKey(source) {
  if (source?.platform !== "tiktok_shop" || !["MY", "SG"].includes(source.market) || typeof source.shopId !== "string" || !source.shopId.trim()) {
    throw Object.assign(new Error("请先确认当前店铺。"), { status: 400 });
  }
  return JSON.stringify([source.platform, source.market, source.shopId]);
}

// Catalog setup needs the current shop, not a review scan or a model call.
export async function readShopSource(source, { browser = chrome } = {}) {
  const match = /^https:\/\/seller-(my|sg)\.tiktok\.com(?:\/|$)/.exec(source.url || "");
  if (!match) throw new Error("请在 TikTok Shop 马来西亚站或新加坡站的店铺页面管理商品资料。");
  const check = async () => {
    const tab = await browser.tabs.get(source.tabId);
    if (tab.url !== source.url || tab.windowId !== source.windowId || tab.status !== "complete" || tab.discarded || tab.frozen) {
      throw new Error("店铺页面已改变或正在加载，请等待页面就绪后刷新资料。");
    }
  };
  await check();
  const results = await browser.scripting.executeScript({ target: { tabId: source.tabId },
    func: expectedUrl => {
      if (location.href !== expectedUrl) return null;
      try {
        const seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}").seller_base_info?.seller;
        return { shopId: seller?.seller_id, market: seller?.region_code };
      } catch { return null; }
    }, args: [source.url] });
  await check();
  const identity = results.find(item => item.frameId === 0)?.result;
  if (typeof identity?.shopId !== "string" || !/^\d{1,50}$/.test(identity.shopId) || identity.market !== match[1].toUpperCase()) {
    throw new Error("暂时无法识别当前店铺，请确认已登录并等待页面加载后点击“刷新”重试。");
  }
  return { platform: "tiktok_shop", market: identity.market, shopId: identity.shopId };
}
