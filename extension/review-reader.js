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
export async function observeReviewPage(operationId, lookup = null, checkButtons = []) {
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
    // Accept the verified review_videos shape; unknown media must not be silently dropped.
    if (Object.entries(item).some(([name, value]) => /video/i.test(name) && !["has_video", "review_videos"].includes(name) &&
        value && (!Array.isArray(value) || value.length))) {
      fail("发现尚未核实的视频评价字段，已停止读取，请先适配视频样本。");
    }
    if (item.review_images !== undefined && !Array.isArray(item.review_images)) fail("买家图片字段格式已变化。");
    if (item.review_videos !== undefined && !Array.isArray(item.review_videos)) fail("买家视频字段格式已变化。");
    const images = item.review_images || [];
    const videos = item.review_videos || [];
    if (images.some(image => Object.entries(image || {}).some(([name, value]) => /video/i.test(name) && value) ||
        typeof image?.mime_type === "string" && image.mime_type.startsWith("video/"))) fail("发现尚未核实的视频附件，已停止读取。");
    if (item.has_imgs && !images.length) fail("评价含有未能读取的图片，已停止读取。");
    if (item.has_video && !videos.length) fail("评价含有未能读取的视频，已停止读取。");
    const videoAttachments = videos.map(video => {
      const url = Array.isArray(video?.video_infos) && video.video_infos.flatMap(info => [info?.main_url, info?.backup_url])
        .find(value => typeof value === "string" && value.startsWith("https://"));
      if (!url) fail("评价视频缺少可用的 HTTPS 地址，已停止读取。");
      return { kind: "video", url };
    });
    return {
      reviewId: item.main_review_id,
      product: {
        productId: item.product_info?.product_id, skuId: item.product_info?.sku_id ?? null,
        title: item.product_info?.product_name ?? null, variant: item.product_info?.sku_specification ?? null,
      },
      rating: item.star_level ?? null, text: item.review_text,
      attachments: [...images.map(image => ({ kind: "image", url: image.url_list?.find(url => typeof url === "string" && url.startsWith("https://")) ?? null })),
        ...videoAttachments],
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

  function waitForRows(batch, page) {
    return renderReady(() => {
      if (!checked(filter()) || (batch.total > 0 && currentPage() !== page)) return false;
      const visible = rows();
      return visible.length === batch.reviews.length &&
        visible.every((row, index) => rowInfo(row)?.main_review_id === batch.reviews[index].reviewId);
    });
  }

  function hasReplyButton(row) {
    return [...row.querySelectorAll('div,button,a,[role=button]')].filter(node =>
      node.isConnected && node.getClientRects().length && /^(回复|回覆|reply)$/i.test(node.textContent.trim()) &&
      typeof fiberOf(node)?.memoizedProps?.onClick === "function").length === 1;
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
      if (seller) {
        if (seller.seller_id !== lookup.shopId || seller.region_code !== market) fail("评价来源店铺已改变。");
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
    const recheck = new Set(checkButtons), missingButtons = [];
    let page = 1, pageSize = 0, rawCount = 0;
    while (true) {
      await waitForRows(batch, page);
      if (batch.source.shopId !== source.shopId) fail("读取期间店铺发生变化，已停止读取。");
      const match = lookup && findInBatch(batch);
      if (match) return match;
      const pager = pagination();
      pageSize = pageSizeOf(pager) || (batch.total === 0 ? 50 : 0);
      if (!pageSize) fail("无法识别每页评价数量。");
      if (recheck.size) {
        const absentButtons = () => rows().filter(row => recheck.has(rowInfo(row)?.main_review_id) && !hasReplyButton(row));
        if (absentButtons().length) {
          await waitForPage(400);
          await waitForRows(batch, page);
          for (const row of absentButtons()) missingButtons.push(rowInfo(row).main_review_id);
        }
      }
      rawCount += batch.reviews.length;
      for (const review of batch.reviews) {
        if (seen.has(review.reviewId)) continue;
        seen.add(review.reviewId);
        reviews.push(review);
        reviewPages.push(page);
        recheck.delete(review.reviewId);
      }
      const next = nextPage(pager);
      if (!enabled(next)) {
        if (page < Math.ceil(batch.total / pageSize)) fail(`分页提前结束：已读取第 ${page} 页，平台总数 ${batch.total} 条，请重试。`);
        // Some real pages are sparse or overlap even while total stays fixed.
        // Retain coverage for diagnostics while processing the distinct IDs we received.
        const list = { source, reviews, reviewPages, pagination: { page, pageSize, total: batch.total,
          readCount: reviews.length, rawCount, complete: reviews.length === batch.total } };
        if (missingButtons.length) list.missingButtons = missingButtons;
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

export async function readReviews(source, { browser = chrome, signal, lookup = null, includeReview = false, checkButtons = [] } = {}) {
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
    const injected = browser.scripting.executeScript({ target: { tabId: source.tabId }, world: "MAIN", func: observeReviewPage,
      args: [operationId, target, checkButtons] });
    const results = await Promise.race([injected, cancelled]);
    signal?.throwIfAborted();
    await check();
    const batch = results.find(item => item.frameId === 0)?.result;
    if (batch?.error) throw Object.assign(new Error(batch.error), { code: "PAGE_READ_FAILED" });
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
