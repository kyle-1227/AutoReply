import { day, timestamp, storeContext } from "../../../core/context/store-context.js";
import { readMeta, updateMeta, ingest, pageRows } from "../../../storage/archive.js";
import { shopKey } from "../../../core/store/identity.js";
import { inspectTab } from "./page.js";
import { highlightReview } from "../review-reader.js";

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const ratingUrl = (shop) =>
  "https://seller-" + shop.market.toLowerCase() + ".tiktok.com/product/rating?shop_region=" + shop.market;

export function inPeriod(row, job, followed = new Set()) {
  const date = day(timestamp(row.createdAt));
  if (!date) return !(job.from || job.to) || followed.has(row.reviewId);
  return ((!job.from || date >= job.from) && (!job.to || date <= job.to)) || followed.has(row.reviewId);
}
export function makeJob({ kind, from = "", to = "" }, now = Date.now()) {
  if (kind === "daily") {
    from = day(now, -14);
    to = day(now);
  }
  if (
    !["history", "daily"].includes(kind) ||
    (from && to && from > to) ||
    [from, to].some(
      (d) =>
        d &&
        (!/^\d{4}-\d\d-\d\d$/.test(d) ||
          !Number.isFinite(Date.parse(d)) ||
          new Date(d).toISOString().slice(0, 10) !== d ||
          d > day(now)),
    )
  )
    throw Error("请选择正确的日期范围，不能晚于今天");
  return { id: crypto.randomUUID(), kind, from, to, status: "running", page: 1, count: 0, unknown: 0, started: now };
}
export function scanProgress(job, batch, eligible) {
  if (job.pageSize && batch.pageSize && job.pageSize !== batch.pageSize)
    throw Error("分页大小已变化，请重新补充同步以免跳过评价");
  const seen = new Set(job.seen);
  let count = job.count;
  for (const r of eligible)
    if (!seen.has(r.reviewId)) {
      seen.add(r.reviewId);
      count++;
    }
  const raw = (job.raw ?? job.count) + eligible.length;
  const full = job.kind === "history" && !job.from && !job.to;
  const total = full ? (batch.total ?? job.total) : undefined;
  const gap = !batch.more && Number.isInteger(total) ? total - count : undefined;
  return {
    ...job,
    pageSize: batch.pageSize || job.pageSize,
    total,
    gap,
    raw,
    count,
    duplicates: raw - count,
    seen: [...seen],
  };
}

export function coverageSummary(ranges = [], today = day()) {
  const merged = [];
  for (const r of [...ranges].sort((a, b) => a.from.localeCompare(b.from))) {
    const prev = merged.at(-1);
    if (prev && r.from <= day(Date.parse(prev.to), 1)) {
      if (r.to > prev.to) prev.to = r.to;
    } else merged.push({ from: r.from, to: r.to });
  }
  const gaps = [];
  merged.forEach((r, i) => {
    if (!i && r.from) gaps.push(r.from + " 以前");
    const end = merged[i + 1] ? day(Date.parse(merged[i + 1].from), -1) : today;
    if (r.to < end) gaps.push(day(Date.parse(r.to), 1) + " 至 " + end);
  });
  return { merged, gaps };
}
export async function waitForShopTab(tab, key) {
  let error;
  // BitBrowser can finish rendering the rows before the tab finishes loading.
  // Keep the same identity checks for each attempt, including on slow loads.
  const interval = 500;
  const timeout = 45000;
  for (let elapsed = 0; elapsed <= timeout; elapsed += interval) {
    try {
      return await storeContext({ tabId: tab.id, windowId: tab.windowId }, key);
    } catch (e) {
      if (e.code === "STORE_CHANGED") throw e;
      error = e;
      if (elapsed < timeout) await wait(interval);
    }
  }
  if (error?.code === "STORE_LOADING") throw Error("店铺后台页加载超时，已保留同步进度，请检查网络后继续");
  throw error;
}

export class History {
  constructor(notify) {
    this.notify = notify;
    this.running = new Map();
    this.workerTabs = new Set();
  }
  async start(context, params) {
    const { key, shop } = context;
    if (this.running.has(key)) return;
    const run = crypto.randomUUID();
    this.running.set(key, run);
    let job;
    try {
      const meta = await readMeta(key);
      if (!meta.enabled) throw Error("请先确认本店数据使用范围");
      if (params.kind === "daily" && (meta.daily === day() || meta.job?.status === "paused" || !meta.baseline))
        return this.running.delete(key);
      if (params.kind === "resume") {
        if (!meta.job || meta.job.status === "done") throw Error("暂无可继续任务");
        job = { ...meta.job, status: "running", error: "", id: crypto.randomUUID() };
      } else job = makeJob(params);
      await updateMeta(key, (m) => ({ ...m, job }));
      this.run(context, job)
        .catch((e) =>
          updateMeta(key, (m) =>
            m.job?.id !== job.id ? m : { ...m, job: { ...m.job, status: "paused", error: e.message } },
          ),
        )
        .finally(() => {
          if (this.running.get(key) === run) this.running.delete(key);
          this.notify(shopKey(shop));
        });
    } catch (error) {
      this.running.delete(key);
      throw error;
    }
  }
  async pause(key) {
    const run = this.running.get(key);
    await updateMeta(key, (m) => ({ ...m, job: m.job?.status === "running" ? { ...m.job, status: "paused" } : m.job }));
    if (this.running.get(key) === run) this.running.delete(key);
  }
  async run(ctx, job) {
    const { key, shop } = ctx,
      followed = new Map();
    if (job.kind === "daily") {
      let after = "";
      while (true) {
        const rows = await pageRows(key, after);
        if (!rows.length) break;
        for (const r of rows)
          if (r.follow.state === "open" && day(r.created) < job.from)
            followed.set(r.id, r.position ?? (r.page - 1) * (r.pageSize || 10));
        after = rows.at(-1).id;
      }
    }
    const tab = await chrome.tabs.create({ active: false, windowId: ctx.tab.windowId, url: ratingUrl(shop) });
    this.workerTabs.add(tab.id);
    try {
      await waitForShopTab(tab, key);
      let last = 0;
      for (;;) {
        const meta = await readMeta(key);
        if (!meta.enabled || meta.job?.id !== job.id || meta.job.status !== "running") return;
        const current = await chrome.tabs.get(tab.id);
        if (current.active || current.url !== ratingUrl(shop))
          throw Error("同步页已切换为前台或已离开，请在原页继续同步");
        const size = job.pageSize || (job.page === 1 && job.kind === "history" ? 50 : 0);
        const batch = await inspectTab(tab, shop, job.page, false, size);
        if (batch.advancing) {
          if (batch.page <= last || batch.page > job.page) throw Error("无法继续分页");
          last = batch.page;
          continue;
        }
        if (batch.filtered || batch.page !== job.page) throw Error("评价筛选或分页发生变化");
        await storeContext({ tabId: tab.id, windowId: tab.windowId }, key);
        const eligible = batch.data.filter((r) => inPeriod(r, job, followed));
        for (const r of eligible) followed.delete(r.reviewId);
        const dates = batch.data.map((r) => day(timestamp(r.createdAt)));
        // The seller list is newest first. Do not stop at a pinned older row.
        const older = job.from && dates.length && dates.every((d) => d && d < job.from);
        const done = !batch.more || (older && job.kind === "daily");
        job = {
          ...scanProgress(job, batch, eligible),
          page: job.page + (done ? 0 : 1),
          unknown: job.unknown + dates.filter((x) => !x).length,
        };
        await ingest(key, eligible, { job, baseline: job.kind === "history" });
        if (batch.orderList) await updateMeta(key, (m) => ({ ...m, listUrl: batch.orderList }));
        this.notify(key);
        if (done) break;
      }
      // Older follow-ups may only be checked by exact review ID at a reachable
      // location. A missing direct page must not turn a daily check into a full scan.
      const targets = [...new Set([...followed.values()].map((pos) => Math.floor(pos / (job.pageSize || 10)) + 1))]
        .filter((p) => Number.isInteger(p) && p > job.page)
        .sort((a, b) => a - b);
      for (const target of targets) {
        const m = await readMeta(key);
        if (!m.enabled || m.job?.id !== job.id || m.job.status !== "running") return;
        const actual = await storeContext({ tabId: tab.id, windowId: tab.windowId }, key);
        if (actual.tab.active || actual.tab.url !== ratingUrl(shop)) throw Error("同步页已改变");
        const batch = await inspectTab(tab, shop, target, true);
        if (batch.unavailable || batch.filtered || batch.page !== target) continue;
        const matches = batch.data.filter((r) => followed.has(r.reviewId));
        await storeContext({ tabId: tab.id, windowId: tab.windowId }, key);
        await ingest(key, matches, { job });
        for (const r of matches) followed.delete(r.reviewId);
      }
      await updateMeta(key, (m) => {
        if (m.job?.id !== job.id || m.job.status !== "running") return m;
        const completed = Date.now();
        delete job.seen;
        const coverage = {
          from: job.from,
          to: job.to || day(completed),
          unknown: job.unknown,
          count: job.count,
          completed,
        };
        return {
          ...m,
          ...(job.kind === "history" && !job.from && !job.to
            ? {
                lastFullScan: {
                  total: job.total,
                  count: job.count,
                  raw: job.raw,
                  duplicates: job.duplicates,
                  gap: job.gap,
                  completed,
                },
              }
            : {}),
          job: { ...job, status: "done", completed, unverified: followed.size },
          lastScan: completed,
          coverage: [coverage, ...(m.coverage || [])].slice(0, 100),
          ...(job.kind === "daily" ? { daily: job.to } : { baseline: true }),
        };
      });
    } finally {
      // Never close a tab that the operator subsequently navigated elsewhere.
      const opened = await chrome.tabs.get(tab.id).catch(() => null);
      if (opened && !opened.active && opened.url === ratingUrl(shop)) await chrome.tabs.remove(tab.id).catch(() => {});
      this.workerTabs.delete(tab.id);
    }
  }
  async locate(ctx, row) {
    const { shop, key } = ctx;
    const highlight = async (tab) => {
      const [hit] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        world: "MAIN",
        func: highlightReview,
        args: [tab.url, shop.shopId, row.id],
      });
      return hit?.result;
    };
    if (ctx.kind === "rating" && (await highlight(ctx.tab))) return true;
    const tab = await chrome.tabs.create({ active: false, windowId: ctx.tab.windowId, url: ratingUrl(shop) });
    this.workerTabs.add(tab.id);
    try {
      const actual = await waitForShopTab(tab, key);
      const wanted = row.page || 1;
      let batch = await inspectTab(tab, shop, wanted, false, row.pageSize || 10);
      while (batch.advancing) batch = await inspectTab(tab, shop, wanted);
      if (await highlight(actual.tab)) {
        await chrome.tabs.update(tab.id, { active: true });
        return true;
      }
      throw Error("记录位置已变化，可复制评价或订单编号手动查询");
    } finally {
      this.workerTabs.delete(tab.id);
      const end = await chrome.tabs.get(tab.id).catch(() => null);
      if (end && !end.active && end.url === ratingUrl(shop)) await chrome.tabs.remove(tab.id).catch(() => {});
    }
  }
}
