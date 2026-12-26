import { catalogKey } from "../catalog/product-catalog.js";
import { readShopSource } from "../../core/store/identity.js";

const productPage = "/product/manage";

// Observe the seller center's own list requests in a temporary, inactive tab.
export async function observeProductLinks(source) {
  const origin = `https://seller-${source.market.toLowerCase()}.tiktok.com`;
  const listPath = "/api/v1/product/local/products/list";
  const originalFetch = window.fetch;
  let pending;

  function checkPage() {
    if (location.origin !== origin || location.pathname !== "/product/manage") {
      throw new Error("商品管理页已离开，请重新识别。");
    }
    let seller;
    try {
      seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}").seller_base_info?.seller;
    } catch { return false; }
    if (!seller) return false;
    if (seller.seller_id !== source.shopId || seller.region_code !== source.market) {
      throw new Error("商品管理页属于其他店铺，请确认当前登录的店铺后重试。");
    }
    return true;
  }

  async function waitFor(read, message) {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (checkPage()) {
        const value = read();
        if (value) return value;
      }
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw new Error(message);
  }

  function allTab() {
    return [...document.querySelectorAll('[role="tab"]')].find(tab => tab.getAttribute("aria-controls") &&
      /^(全部(?:商品)?|所有商品|All(?: products)?|Semua(?: produk)?)$/i.test(tab.textContent.trim()));
  }

  function picture(image) {
    for (const urls of [image?.thumb_url_list, image?.url_list]) {
      if (!Array.isArray(urls)) continue;
      for (const value of urls) {
        try {
          const url = new URL(value);
          if (url.protocol === "https:" && !url.username && !url.password) return url.href;
        } catch { /* Optional image URLs do not affect product identity. */ }
      }
    }
    return null;
  }

  async function inspect(response, request, waiter) {
    try {
      if (!checkPage() || request.searchParams.get("oec_seller_id") !== source.shopId) {
        throw new Error("商品列表来源店铺不一致，已停止读取。");
      }
      if (!response.ok) throw new Error("商品列表请求失败，请检查店铺登录状态后重试。");
      const body = await response.json();
      const data = body?.data;
      if (body?.code !== 0 || !data) throw new Error("平台未返回可读取的商品列表，请检查商品管理权限后重试。");
      const { page_number: page, page_size: size, total_product_count: total } = data;
      const products = data.products ?? (total === 0 ? [] : null);
      if (page !== waiter.page || !Number.isSafeInteger(size) || size < 1 || !Number.isSafeInteger(total) || total < 0 ||
          !Array.isArray(products) || products.length !== Math.max(0, Math.min(size, total - (page - 1) * size))) {
        throw new Error("平台返回的商品分页不完整，请重新读取。");
      }
      const links = products.map(product => {
        if (typeof product?.product_id !== "string" || !/^\d{1,50}$/.test(product.product_id) ||
            typeof product.product_name !== "string") throw new Error("商品列表缺少可验证的商品 ID 或标题。");
        return { productId: product.product_id, title: product.product_name.trim() || "未命名商品", imageUrl: picture(product.image) };
      });
      if (pending === waiter) waiter.resolve({ size, total, links });
    } catch (error) {
      if (pending === waiter) waiter.reject(error instanceof SyntaxError ? new Error("平台返回的商品列表无法解析。") : error);
    }
  }

  function wrappedFetch(input, init) {
    const result = Reflect.apply(originalFetch, this, arguments);
    if (!pending) return result;
    let url;
    try { url = new URL(typeof input === "string" || input instanceof URL ? input : input.url, location.href); }
    catch { return result; }
    const waiter = pending;
    if (url.origin === origin && url.pathname === listPath && url.searchParams.get("tab_id") === "1" &&
        url.searchParams.get("page_number") === String(waiter.page) && String(init?.method || input?.method || "GET").toUpperCase() === "GET") {
      result.then(response => {
        if (pending !== waiter) return;
        try { void inspect(response.clone(), url, waiter); }
        catch { waiter.reject(new Error("暂时无法读取商品列表响应。")); }
      }, () => { if (pending === waiter) waiter.reject(new Error("商品列表请求失败，请检查网络后重试。")); });
    }
    return result;
  }

  async function readPage(page, trigger) {
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        pending = { page, resolve, reject };
        timer = setTimeout(() => reject(new Error(`商品列表第 ${page} 页读取超时，请重试。`)), 15000);
        if (!checkPage()) throw new Error("暂时无法核验商品管理页的店铺身份。");
        trigger.click();
      });
    } finally { clearTimeout(timer); pending = null; }
  }

  try {
    let all = await waitFor(allTab, "无法识别商品管理页的「全部」商品列表。");
    // A fresh page may already have All selected. Change tabs once to make the site fetch page 1.
    if (all.getAttribute("aria-selected") === "true") {
      const other = [...all.parentElement.querySelectorAll('[role="tab"]')].find(tab => tab !== all && tab.getAttribute("aria-disabled") !== "true");
      if (!other) throw new Error("无法重新载入「全部」商品列表。");
      other.click();
      all = await waitFor(() => {
        const tab = allTab();
        return tab?.getAttribute("aria-selected") === "false" ? tab : null;
      }, "无法切换商品列表，请重新识别。");
    }
    window.fetch = wrappedFetch;
    const first = await readPage(1, all);
    const links = new Map(first.links.map(link => [link.productId, link]));
    const pageCount = Math.ceil(first.total / first.size);
    for (let page = 2; page <= pageCount; page++) {
      const next = await waitFor(() => {
        const pagination = document.querySelector('[data-tid="m4b_pagination"]');
        if (allTab()?.getAttribute("aria-selected") !== "true" ||
            Number(pagination?.querySelector('[aria-current="true"]')?.textContent) !== page - 1) return null;
        const button = pagination.querySelector(".core-pagination-item-next");
        return button && button.getAttribute("aria-disabled") !== "true" &&
          !button.classList.contains("core-pagination-item-disabled") ? button : null;
      }, `无法继续读取第 ${page} 页商品，请重试。`);
      const batch = await readPage(page, next);
      if (batch.total !== first.total || batch.size !== first.size) throw new Error("商品列表在读取期间发生变化，请重新识别。");
      for (const link of batch.links) if (!links.has(link.productId)) links.set(link.productId, link);
    }
    if (!checkPage()) throw new Error("暂时无法核验商品管理页的店铺身份。");
    return { links: [...links.values()] };
  } catch (error) { return { error: error.message }; }
  finally { if (window.fetch === wrappedFetch) window.fetch = originalFetch; }
}

async function waitForProductPage(browser, tabId, origin, signal) {
  const deadline = Date.now() + 25000;
  while (Date.now() < deadline) {
    signal?.throwIfAborted();
    const tab = await browser.tabs.get(tabId).catch(() => null);
    if (!tab) throw new Error("商品管理页已关闭，请重新识别。");
    if (tab.status === "complete" && tab.url && tab.url !== "about:blank") {
      const url = new URL(tab.url);
      if (url.origin === origin && url.pathname === productPage && !tab.discarded && !tab.frozen) return;
      throw new Error("无法打开当前店铺的商品管理页，请确认已登录且有商品管理权限。");
    }
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error("商品管理页加载超时，请重试。");
}

export async function readProductLinks(page, source, { browser = chrome, signal } = {}) {
  const expected = catalogKey(source);
  const verifyShop = async () => {
    signal?.throwIfAborted();
    const identity = await readShopSource(page, { browser });
    signal?.throwIfAborted();
    if (catalogKey(identity) !== expected) throw new Error("当前店铺已变化，请刷新资料后重新识别。");
  };
  await verifyShop();
  const origin = `https://seller-${source.market.toLowerCase()}.tiktok.com`;
  const tab = await browser.tabs.create({ windowId: page.windowId, url: `${origin}${productPage}?shop_region=${source.market}`, active: false });
  let cancel;
  try {
    await waitForProductPage(browser, tab.id, origin, signal);
    signal?.throwIfAborted();
    const cancelled = new Promise((_, reject) => {
      cancel = () => reject(signal.reason);
      signal?.addEventListener("abort", cancel, { once: true });
    });
    const injection = browser.scripting.executeScript({ target: { tabId: tab.id }, world: "MAIN", func: observeProductLinks, args: [source] });
    const results = await Promise.race([injection, cancelled]);
    const result = results.find(item => item.frameId === 0)?.result;
    if (result?.error) throw new Error(result.error);
    if (!Array.isArray(result?.links)) throw new Error("商品管理页未返回可读取的商品链接。");
    await verifyShop();
    return result.links;
  } finally {
    if (cancel) signal?.removeEventListener("abort", cancel);
    await browser.tabs.remove(tab.id).catch(() => {});
  }
}
