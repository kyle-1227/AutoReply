import { validateReview, validateReviewBatch } from "./review-context.js";

export const isReviewPage = url => {
  try { const u = new URL(url); return /^https:\/\/seller-(my|sg)\.tiktok\.com$/.test(u.origin) && u.pathname === "/product/rating"; }
  catch { return false; }
};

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

/** Runs only in the bound page's MAIN world. No extension data or secrets enter it. */
export async function observeReviewPage(operationId, lookup = null) {
  const key = Symbol.for("autoreply.review-reader");
  if (window[key]) return { error: "此页面正在读取评价，请稍后重试。" };
  const originalUrl = location.href;
  if (lookup && originalUrl !== lookup.url) return { error: "评价来源页已改变。" };
  const originalFetch = window.fetch;
  let waiter = null, stopped = false;
  const pendingCancellations = new Set();
  const fail = message => { throw new Error(message); };
  const checked = node => node?.classList.contains("pulse-toggle-button-checked");
  const filter = () => document.querySelector('[data-id="product.rating.filter_awaiting_reply"]');
  const cancel = () => {
    stopped = true;
    waiter?.reject(new Error("评价读取已停止。"));
    for (const stop of pendingCancellations) stop();
  };
  window[key] = { operationId, cancel };

  const market = new URL(originalUrl).hostname.split(".")[0].slice(7).toUpperCase();

  function parseReview(item) {
    const images = Array.isArray(item.review_images) ? item.review_images : [];
    const videos = Array.isArray(item.review_videos) ? item.review_videos : [];
    const https = url => {
      try { return typeof url === "string" && new URL(url).protocol === "https:" && url.startsWith("https://"); }
      catch { return false; }
    };
    const attachments = [];
    for (const image of images) {
      if (image?.mime_type?.startsWith?.("video/") || image?.video_id || image?.video_url) continue;
      const url = Array.isArray(image?.url_list) && image.url_list.find(https);
      if (url) attachments.push({ kind: "image", url });
    }
    const imageOmitted = !!((item.has_imgs && !images.length) || images.length > attachments.length ||
      (item.review_images != null && !Array.isArray(item.review_images)));
    let videoOmitted = !!((item.has_video && !videos.length) || (item.review_videos != null && !Array.isArray(item.review_videos)) ||
      Object.entries(item).some(([key, value]) => /video/i.test(key) && !["has_video", "review_videos"].includes(key) &&
        value && (!Array.isArray(value) || value.length)));
    for (const video of videos) {
      const url = Array.isArray(video?.video_infos) && video.video_infos.flatMap(info => [info?.main_url, info?.backup_url]).find(https);
      if (url) attachments.push({ kind: "video", url });
      else videoOmitted = true;
    }
    return {
      reviewId: item.main_review_id,
      product: {
        productId: item.product_info?.product_id, skuId: item.product_info?.sku_id ?? null,
        title: item.product_info?.product_name ?? null, variant: item.product_info?.sku_specification ?? null,
      },
      rating: item.star_level ?? null, text: item.review_text ?? "",
      attachments, ...(imageOmitted ? { imageOmitted } : {}), ...(videoOmitted ? { videoOmitted } : {}),
      platformReply: { count: item.reply_count, canReply: item.can_reply },
      modifiedAt: item.last_modify_time ?? null,
    };
  }

  async function inspect(response, requestUrl) {
    const active = waiter;
    if (!active || stopped) return;
    try {
      if (!response.ok) fail("店铺评价请求失败，请检查登录或网络后重试。");
      const payload = await response.json();
      if (waiter !== active || stopped) return;
      const list = payload.data?.list ?? (payload.data?.total === 0 ? [] : null);
      if (payload.code !== 0 || !Array.isArray(list) ||
          !Number.isInteger(payload.data.total) || payload.data.total < 0) fail("店铺未返回完整评价列表，请检查登录或页面加载状态。");
      const shopId = requestUrl.searchParams.get("oec_seller_id");
      if (!shopId) fail("评价数据缺少店铺 ID，已停止读取。");
      const reviews = list.map(parseReview);
      active.resolve({ source: { platform: "tiktok_shop", market, shopId }, reviews, total: payload.data.total });
    } catch (error) { active.reject(error instanceof SyntaxError ? new Error("店铺返回了无法解析的评价数据，请检查页面状态。") : error); }
  }

  function wrappedFetch(...args) {
    // Preserve the site's original fetch behavior, including unrelated failures.
    const result = Reflect.apply(originalFetch, this, args);
    let url;
    try { url = new URL(typeof args[0] === "string" || args[0] instanceof URL ? args[0] : args[0].url, location.href); }
    catch { return result; }
    if (url.origin === location.origin && url.pathname === "/api/v1/review/biz_backend/list") {
      const active = waiter;
      result.then(response => { if (active && waiter === active && !stopped) void inspect(response.clone(), url); }, () => {
        if (active && waiter === active && !stopped) active.reject(new Error("评价列表请求失败，请检查网络后重试。"));
      });
    }
    return result;
  }

  function query(trigger) {
    if (stopped || location.href !== originalUrl) fail("来源页面已改变或读取已停止。");
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => waiter.reject(new Error("评价列表读取超时，请重试。")), 15000);
      waiter = { resolve: value => { clearTimeout(timeout); waiter = null; resolve(value); },
        reject: error => { clearTimeout(timeout); waiter = null; reject(error); } };
      try { trigger(); } catch (error) { waiter.reject(error); }
    });
  }

  function renderReady(test) {
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => finish(new Error("评价分页未恢复，请重试。")), 8000);
      const observer = new MutationObserver(check);
      const stop = () => finish(new Error("评价读取已停止。"));
      pendingCancellations.add(stop);
      function finish(error) { clearTimeout(timeout); observer.disconnect(); pendingCancellations.delete(stop); error ? reject(error) : resolve(); }
      function check() {
        if (stopped || location.href !== originalUrl) return finish(new Error("评价读取已停止或来源页面已改变。"));
        if (test()) finish();
      }
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
      check();
    });
  }

  function waitForPage(delay = 2000) {
    return new Promise((resolve, reject) => {
      const stop = () => finish(new Error("评价读取已停止。"));
      const timeout = setTimeout(() => finish(), delay);
      function finish(error) { clearTimeout(timeout); pendingCancellations.delete(stop); error ? reject(error) : resolve(); }
      pendingCancellations.add(stop);
      if (stopped) stop();
    });
  }

  const pagination = () => document.querySelector('[data-tid="m4b_pagination"]');
  const currentPage = () => Number(document.querySelector('[data-tid="m4b_pagination"] [aria-current="true"]')?.textContent);
  const pageSizeOf = pager => Number(pager?.querySelector("input")?.value.match(/^\d+/)?.[0]);
  const nextPage = pager => pager?.querySelector('[aria-label="下一个"], [aria-label="Next"]');
  const enabled = button => button && button.getAttribute("aria-disabled") !== "true" && !button.classList.contains("core-pagination-item-disabled");

  const rows = () => [...(document.querySelector('[data-tid="rating-list"]')?.children || [])];
  const fiberOf = node => node[Object.keys(node).find(name => name.startsWith("__reactFiber$"))];
  function rowInfo(row) {
    for (let fiber = fiberOf(row); fiber; fiber = fiber.return) {
      const item = fiber.memoizedProps?.itemInfo;
      if (item?.main_review_id && fiber.key === item.main_review_id) return item;
    }
  }

  function waitForRows(batch, page, awaiting = true) {
    return renderReady(() => {
      if ((awaiting && !checked(filter())) || (batch.total > 0 && currentPage() !== page)) return false;
      const visible = rows();
      return visible.length === batch.reviews.length &&
        visible.every((row, index) => rowInfo(row)?.main_review_id === batch.reviews[index].reviewId);
    });
  }

  function visibleReview() {
    let item;
    for (const row of rows()) {
      const info = rowInfo(row);
      if (info?.main_review_id !== lookup.reviewId) continue;
      if (item) fail("当前页有重复的评价编号，请核对店铺页面。");
      item = info;
    }
    return item && parseReview(item);
  }

  function findInBatch(batch) {
    if (batch.source.shopId !== lookup.shopId) fail("评价来源店铺已改变。");
    const review = batch.reviews.find(item => item.reviewId === lookup.reviewId);
    return review && { found: true, source: batch.source, review };
  }

  // Use only the main shop reply attached to this exact review. Unknown shapes
  // must never be interpreted as evidence of a successful submission.
  async function checkpoint() {
    const wanted = new Set(lookup.ids), found = new Map();
    const collect = () => {
      const seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}").seller_base_info?.seller;
      if (seller?.seller_id !== lookup.shopId || seller.region_code !== market || location.href !== originalUrl)
        fail("当前店铺已变化，核对已暂停。");
      const visible = rows().map(rowInfo);
      if ((!visible.length && !document.querySelector('[data-tid="rating-list"]')) ||
          visible.some(item => !item?.main_review_id || !Number.isInteger(item.reply_count) || typeof item.can_reply !== "boolean") ||
          new Set(visible.map(row => row.main_review_id)).size !== visible.length)
        fail("评价页面尚未恢复，核对已暂停。");
      for (const item of visible) {
        const id = item.main_review_id;
        if (!wanted.has(id)) continue;
        if (item.is_reply_removed) continue;
        const text = item.reply_text;
        if (item.reply_count > 0 && typeof text === "string" && text.trim()) found.set(id, { id, text });
        else if (item.reply_count === 0 && item.can_reply === true && !text)
          found.set(id, { id, available: true, ...(lookup.confirmedIds?.includes(id) ? { review: parseReview(item) } : {}) });
      }
    };
    collect();
    const start = currentPage();
    const needMore = () => lookup.check.some(id => !found.has(id));
    const read = async (node, page) => {
      const batch = await query(() => node.click());
      if (batch.source.shopId !== lookup.shopId) fail("店铺已变化。");
      await waitForRows(batch, page, false);
      collect();
    };
    if (needMore() && start === 1 && checked(filter())) {
      await read(filter(), 1);
      await renderReady(() => !checked(filter()));
    }
    for (const page of [start + 1, start - 1]) {
      if (!needMore() || !enabled(pageButton(page))) continue;
      await waitForPage();
      const button = pageButton(page);
      if (!enabled(button)) fail("评价分页已改变。");
      await read(button, page);
    }
    return { observations: [...found.values()] };
  }

  function nearbyDirection() {
    const visible = new Set(rows().map(row => rowInfo(row)?.main_review_id));
    const before = lookup.position?.before?.some(id => visible.has(id));
    const after = lookup.position?.after?.some(id => visible.has(id));
    if (before && !after) return 1;
    if (after && !before) return -1;
    return 0;
  }

  function pageButton(page) {
    const pager = pagination(), current = currentPage();
    if (!pager || !Number.isInteger(page) || page < 1 || page === current) return null;
    if (page === current + 1) return nextPage(pager);
    return [...pager.querySelectorAll('li, button, [role="button"]')].find(node => node.textContent.trim() === String(page));
  }

  async function readPage(page) {
    const from = currentPage();
    await waitForPage();
    const button = pageButton(page);
    if (currentPage() !== from || !checked(filter()) || !enabled(button)) fail("评价分页已改变，请重新定位评价。");
    const batch = await query(() => button.click());
    await waitForRows(batch, page);
    return batch;
  }

  async function locateNearby() {
    const start = currentPage(), pager = pagination();
    if (!pager || !Number.isInteger(start) || start < 1) return;
    const position = lookup.position;
    const hint = position?.pageSize === pageSizeOf(pager) ? position?.page : null;
    const direction = nearbyDirection();
    const adjacent = start + (direction || (hint > 0 && hint < start ? -1 : 1));
    let page = !direction && enabled(pageButton(hint)) ? hint : adjacent;
    // A page can still show just-published rows. One more step after the first
    // request can locate the shifted boundary, including a fresh read of start.
    for (let attempt = 0; attempt < 2 && enabled(pageButton(page)); attempt++) {
      const batch = await readPage(page);
      const hit = findInBatch(batch);
      if (hit) return hit;
      if (page === 1) return { firstPage: batch };
      const step = nearbyDirection();
      page = step ? page + step : adjacent;
    }
    // Only a complete scan can establish absence. Keep the active awaiting
    // filter and use the page control instead of toggling the filter twice.
    if (enabled(pageButton(1))) return { firstPage: await readPage(1) };
  }

  try {
    if (!filter()) fail("请打开 TikTok Shop 马来西亚站或新加坡站的商品评分页面。");
    window.fetch = wrappedFetch;
    const otherFilters = [...document.querySelectorAll('[data-id^="product.rating.filter_"]')]
      .some(node => checked(node) && node !== filter());
    const inputs = [...document.querySelectorAll('input[placeholder]')]
      .some(node => /搜索订单|日期范围|^自$|^至$/.test(node.placeholder) && node.value.trim());
    let batch;
    if (lookup) {
      const identity = document.getElementById?.("atlas_inject_workbench-base-info")?.textContent;
      const seller = identity && JSON.parse(identity).seller_base_info?.seller;
      if (lookup.ids && !seller) fail("店铺身份尚未恢复，核对已暂停。");
      if (seller) {
        if (seller.seller_id !== lookup.shopId || seller.region_code !== market) fail("评价来源店铺已改变。");
        if (lookup.ids) return await checkpoint();
        const review = visibleReview();
        if (review) return { found: true, source: { platform: "tiktok_shop", market, shopId: lookup.shopId }, review };
        if (checked(filter()) && !otherFilters && !inputs) {
          const nearby = await locateNearby();
          if (nearby?.found) return nearby;
          batch = nearby?.firstPage;
        }
      }
    }
    if (!batch) {
      if (otherFilters || inputs) {
        const reset = document.querySelector('[data-id="product.rating.filter_reset"]');
        if (!reset) fail("无法清除评价筛选条件，已停止读取。");
        await query(() => reset.click());
        await renderReady(() => !checked(filter()));
      }
      if (checked(filter())) {
        await query(() => filter().click());
        await renderReady(() => !checked(filter()));
      }
      batch = await query(() => filter().click());
    }
    const source = batch.source;
    const reviews = [], reviewPages = [], seen = new Set();
    let page = 1, pageSize = 0, rawCount = 0;
    while (true) {
      await waitForRows(batch, page);
      if (batch.source.shopId !== source.shopId) fail("读取期间店铺发生变化，已停止读取。");
      const match = lookup && findInBatch(batch);
      if (match) return match;
      const pager = pagination();
      pageSize = pageSizeOf(pager) || (batch.total === 0 ? 50 : 0);
      if (!pageSize) fail("无法识别每页评价数量。");
      rawCount += batch.reviews.length;
      for (const review of batch.reviews) {
        if (seen.has(review.reviewId)) continue;
        seen.add(review.reviewId);
        reviews.push(review);
        reviewPages.push(page);
      }
      const next = nextPage(pager);
      if (!enabled(next)) {
        if (page < Math.ceil(batch.total / pageSize)) fail(`分页提前结束：已读取第 ${page} 页，平台总数 ${batch.total} 条，请重试。`);
        // Some real pages are sparse or overlap even while total stays fixed.
        // Retain coverage for diagnostics while processing the distinct IDs we received.
        const list = { source, reviews, reviewPages, pagination: { page, pageSize, total: batch.total,
          readCount: reviews.length, rawCount, complete: reviews.length === batch.total } };
        return lookup ? { found: false, source, scannedList: list } : list;
      }
      if (page >= Math.ceil(batch.total / pageSize)) fail("评价分页未正常结束，请检查评价页。");
      await waitForPage();
      batch = await query(() => next.click());
      page++;
    }
  } catch (error) { return { error: error.message }; }
  finally {
    stopped = true;
    if (window.fetch === wrappedFetch) window.fetch = originalFetch;
    if (window[key]?.operationId === operationId) delete window[key];
  }
}

export function highlightReview(url, shopId, reviewId) {
  const seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}").seller_base_info?.seller;
  if (location.href !== url || seller?.seller_id !== shopId || location.hostname !== "seller-" + seller.region_code?.toLowerCase() + ".tiktok.com") return false;
  const matches = [...(document.querySelector('[data-tid="rating-list"]')?.children || [])].filter(row => {
    for (let fiber = row[Object.keys(row).find(k => k.startsWith("__reactFiber$"))]; fiber; fiber = fiber.return) {
      if (fiber.key === reviewId && fiber.memoizedProps?.itemInfo?.main_review_id === reviewId) return true;
    }
    return false;
  });
  if (matches.length !== 1) return false;
  const [row] = matches;
  row.scrollIntoView({ block: "center", behavior: "instant" });
  row.animate([{ backgroundColor: "#fff0bd" }, { backgroundColor: "transparent" }], { duration: 2800 });
  return true;
}

export async function readReviews(source, { browser = chrome, signal, lookup = null, includeReview = false } = {}) {
  if (!isReviewPage(source.url)) throw new Error("请在 TikTok Shop 马来西亚站或新加坡站的商品评分页面读取评价。");
  if (lookup?.url && lookup.url !== source.url) throw new Error("评价来源页已改变。");
  const check = async () => {
    const tab = await browser.tabs.get(source.tabId);
    if (tab.url !== source.url || tab.windowId !== source.windowId || tab.status === "loading" || tab.discarded || tab.frozen) throw new Error("来源页面已改变或正在加载，请稍后重试。");
  };
  await check();
  signal?.throwIfAborted();
  const operationId = crypto.randomUUID();
  let abort;
  const cancelled = new Promise((_, reject) => {
    abort = () => {
      reject(signal.reason);
      void browser.scripting.executeScript({ target: { tabId: source.tabId }, world: "MAIN",
        func: id => { const active = window[Symbol.for("autoreply.review-reader")]; if (active?.operationId === id) active.cancel(); },
        args: [operationId] }).catch(() => {});
    };
    signal?.addEventListener("abort", abort, { once: true });
    if (signal?.aborted) abort();
  });
  try {
    const target = lookup && { url: source.url, shopId: lookup.shopId, reviewId: lookup.reviewId };
    if (target && lookup.position) target.position = lookup.position;
    if (lookup?.ids) Object.assign(target, { ids: lookup.ids.slice(0, 7), check: lookup.check, confirmedIds: lookup.confirmedIds });
    const injected = browser.scripting.executeScript({ target: { tabId: source.tabId }, world: "MAIN", func: observeReviewPage,
      args: [operationId, target] });
    const results = await Promise.race([injected, cancelled]);
    signal?.throwIfAborted();
    await check();
    const batch = results.find(item => item.frameId === 0)?.result;
    if (batch?.error) throw Object.assign(new Error(batch.error), { code: "PAGE_READ_FAILED" });
    if (lookup?.ids) {
      if (!Array.isArray(batch?.observations)) throw new Error("无法核对店铺评价。");
      return batch.observations;
    }
    if (lookup) {
      if (typeof batch?.found !== "boolean" || batch.source?.shopId !== lookup.shopId || batch.source.platform !== "tiktok_shop" ||
          new URL(source.url).hostname !== `seller-${batch.source.market?.toLowerCase()}.tiktok.com` ||
          (batch.found && (batch.review?.reviewId !== lookup.reviewId || !batch.review.product?.productId))) {
        throw Object.assign(new Error("未能核对目标评价和所属店铺。"), { code: "PAGE_READ_FAILED" });
      }
      if (!includeReview) return batch.found;
      if (batch.found) return { source: batch.source, reviews: [validateReview(batch.review)] };
      return { source: batch.source, reviews: [], scannedList: validateReviewBatch(batch.scannedList) };
    }
    return validateReviewBatch(batch);
  } finally { signal?.removeEventListener("abort", abort); }
}
