// Runs in the page. Only read the seller's rendered rows. Pagination is
// reserved for a separate, extension-created tab, never the publishing tab.
export async function inspectRatings(shop, targetPage, navigate = false, directOnly = false, preferredSize = 0) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const start = location.href;
  function check() {
    const seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}")
      .seller_base_info?.seller;
    if (
      location.href !== start ||
      location.origin !== "https://seller-" + shop.market.toLowerCase() + ".tiktok.com" ||
      location.pathname !== "/product/rating" ||
      seller?.seller_id !== shop.shopId ||
      seller.region_code !== shop.market
    )
      throw Error("店铺或评分页面已改变");
  }
  const rows = () => Array.from(document.querySelector('[data-tid="rating-list"]')?.children || []);
  const info = (node) => {
    for (let f = node[Object.keys(node).find((k) => k.startsWith("__reactFiber$"))]; f; f = f.return) {
      if (f.memoizedProps?.itemInfo?.main_review_id === f.key && f.key) return f.memoizedProps.itemInfo;
    }
  };
  const pager = () => document.querySelector('[data-tid="m4b_pagination"]');
  function pagination() {
    const n = pager();
    if (!n) return {};
    for (let f = n[Object.keys(n).find((k) => k.startsWith("__reactFiber$"))]; f; f = f.return) {
      const p = f.memoizedProps;
      if (Number.isSafeInteger(p?.total) && p.total >= 0 && Number.isInteger(p.pageSize) && p.pageSize > 0)
        return { total: p.total, pageSize: p.pageSize };
    }
    return {};
  }
  const page = () => Number(pager()?.querySelector("[aria-current=true],[aria-current=page]")?.textContent || 1);
  const next = () => pager()?.querySelector('[aria-label="下一个"],[aria-label="Next"]');
  const enabled = (b) =>
    b &&
    !b.disabled &&
    b.getAttribute("aria-disabled") !== "true" &&
    !b.classList.contains("core-pagination-item-disabled");
  const nonempty = () => rows().length && rows().every((n) => info(n));
  const ready = async (fn) => {
    for (let i = 0; i < 60; i++) {
      check();
      if (fn()) return;
      await wait(200);
    }
    throw Error("未能确认评价页已完整加载，请重试");
  };
  const checked = () => document.querySelector('[data-id^="product.rating.filter_"].pulse-toggle-button-checked');
  check();
  if (navigate && checked()) {
    const reset = document.querySelector('[data-id="product.rating.filter_reset"]');
    if (!reset) throw Error("请先恢复全部评价筛选");
    reset.click();
    await wait(1000);
    await ready(() => !checked());
  }
  if (navigate) {
    await ready(
      () => nonempty() || document.querySelector('[data-tid="rating-list"] [class*="empty"],[data-tid="empty-state"]'),
    );
    // Only change the page size in a dedicated sync/locate tab. Fewer boundaries
    // also reduce overlap when several reviews share a publication timestamp.
    const initial = pagination();
    const select = pager()?.querySelector('[data-tid="m4b_select"] .core-select-view');
    if (
      preferredSize &&
      select &&
      initial.total > initial.pageSize &&
      initial.pageSize !== preferredSize &&
      page() === 1
    ) {
      const before = info(rows()[0]);
      select.click();
      await wait(550);
      check();
      const option = [...document.querySelectorAll("[role=option],li.core-select-option,[class*=select-option]")].find(
        (el) => el.textContent.trim().startsWith(preferredSize + "/") && el.getBoundingClientRect().height > 0,
      );
      if (option) {
        option.click();
        await ready(
          () =>
            pagination().pageSize === preferredSize &&
            page() === 1 &&
            nonempty() &&
            (rows().length > initial.pageSize || info(rows()[0]) !== before),
        );
      } else select.click();
    }
    if (page() !== targetPage) {
      const prev = page(),
        before = info(rows()[0])?.main_review_id;
      const direct = [...(pager()?.querySelectorAll('li,button,[role="button"]') || [])].find(
        (el) => el.textContent.trim() === String(targetPage),
      );
      if (directOnly && !enabled(direct)) return { unavailable: true };
      const button = direct || (targetPage > prev && next());
      if (!enabled(button)) throw Error("分页已变化，无法恢复本次同步");
      await wait(750);
      check();
      button.click();
      await ready(() => page() !== prev && nonempty() && info(rows()[0]).main_review_id !== before);
      if (page() !== targetPage) return { advancing: true, page: page() };
    }
  }
  check();
  const data = rows().map((node) => {
    const r = info(node);
    if (!r || typeof r.main_review_id !== "string" || typeof r.product_info?.product_id !== "string") return null;
    const p = r.product_info;
    const valid = (u) => typeof u === "string" && u.startsWith("https://");
    const images = (r.review_images || [])
      .filter((x) => !x.video_id && !x.video_url && !x.mime_type?.startsWith("video/"))
      .map((x) => x.url_list?.find(valid))
      .filter(Boolean);
    const videos = (r.review_videos || [])
      .map((v) => {
        const urls = (v.video_infos || []).flatMap((i) => [i.main_url, i.backup_url]).filter(valid);
        return {
          kind: "video",
          url: urls[0],
          assetId: v.id,
          variants: urls.map((u) => new URL(u).pathname.split("/").filter(Boolean).at(-1)),
        };
      })
      .filter((v) => v.url);
    return {
      reviewId: r.main_review_id,
      orderId: r.order_id,
      product: {
        productId: p.product_id,
        skuId: p.sku_id,
        title: p.product_name,
        variant: p.sku_specification,
        sellerSku: p.seller_sku,
      },
      orderUrl: node.querySelector('a[href*="/order/detail"]')?.href,
      page: page(),
      rating: r.star_level,
      text: r.review_text,
      extra: r.follow_review?.review_text ?? r.follow_review_text,
      createdAt: r.review_time,
      modifiedAt: r.last_modify_time,
      platformReply: { count: r.reply_count, text: r.reply_text, time: r.reply_time, removed: r.is_reply_removed },
      imageOmitted: !!((r.has_imgs && !images.length) || r.review_images?.length > images.length),
      videoOmitted: !!((r.has_video && !videos.length) || r.review_videos?.length > videos.length),
      attachments: [...images.map((url) => ({ kind: "image", url })), ...videos],
    };
  });
  if (data.some((x) => !x) || new Set(data.map((r) => r.reviewId)).size !== data.length)
    throw Error("评价字段缺少或重复，请刷新后继续");
  if (navigate && pager() && !next()) throw Error("无法识别下一页，未将本次标记为完成");
  const paging = pagination();
  if (paging.pageSize)
    data.forEach((row, index) => {
      row.pageSize = paging.pageSize;
      row.position = (row.page - 1) * paging.pageSize + index;
    });
  return {
    ...paging,
    data,
    page: page(),
    more: !!enabled(next()),
    filtered: !!checked(),
    loadedAt: performance.timeOrigin,
    orderList: [...document.links].find((a) => a.origin === location.origin && a.pathname === "/order")?.href,
  };
}

export async function inspectTab(tab, shop, targetPage = 0, directOnly = false, preferredSize = 0) {
  const [result] = await chrome.scripting.executeScript({
    target: { tabId: tab.id },
    world: "MAIN",
    func: inspectRatings,
    args: [shop, targetPage, targetPage > 0, directOnly, preferredSize],
  });
  if (!result?.result) throw Error("评价页读取失败，请确认登录和页面状态");
  return result.result;
}
