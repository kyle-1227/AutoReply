import { readListingPage } from "./page.js";
import { storeContext } from "../../../core/context/store-context.js";
import { ingest } from "./repository.js";

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
export function route(shop, path) {
  if (!/^\/product\/(manage|create|stock|edit\/\d{1,50})$/.test(path)) throw Error("商品路径不受支持");
  return "https://seller-" + shop.market.toLowerCase() + ".tiktok.com" + path + "?shop_region=" + shop.market;
}
export async function readTab(tabId, shop, command = {}, browser = chrome) {
  const [reply] = await browser.scripting.executeScript({ target: { tabId }, func: readListingPage, args: [shop, command] });
  if (!reply?.result || reply.result.error) throw Error(reply?.result?.error || "未取得商品数据");
  return reply.result;
}

export async function waitUntil(probe, timeout = 18000) {
  const end = Date.now() + timeout;
  let message;
  while (Date.now() < end) {
    try {
      const value = await probe();
      if (value) return value;
    } catch (err) {
      if (/身份|验证|店铺|已关闭|取消|暂停|已切换/.test(err.message)) throw err;
      message = err.message;
    }
    await sleep(240);
  }
  throw Error(message || "等待商品表格超时");
}

export async function workTab(ctx, path, browser = chrome) {
  const target = new URL(route(ctx.shop, path));
  const tab = await browser.tabs.create({ windowId: ctx.tab.windowId, url: target.href, active: false });
  async function close() {
    const current = await browser.tabs.get(tab.id).catch(() => null);
    if (!current?.url || current.active || current.windowId !== tab.windowId || current.pendingUrl) return;
    const url = new URL(current.url);
    if (url.origin === target.origin && url.pathname === target.pathname && url.search === target.search)
      await browser.tabs.remove(tab.id).catch(() => {});
  }
  try {
    await waitUntil(async () => {
      const current = await browser.tabs.get(tab.id);
      if (!current || current.active) throw Error("工作标签页已关闭或被接管");
      if (current.status !== "complete" || current.url === "about:blank") return;
      const verified = await storeContext({ tabId: tab.id, windowId: tab.windowId }, ctx.key, browser);
      if (new URL(verified.tab.url).pathname !== path) throw Error("工作页身份不符");
      return true;
    }, 30000);
    return { id: tab.id, close };
  } catch (error) { await close(); throw error; }
}

export function checkpoint(last, result) {
  if (!result.selected || result.page !== last.page + 1 || !Number.isSafeInteger(result.total) || result.total < 0 ||
    (last.page && result.total !== last.total)) throw Error("总行数或分页已变化，请重新补读");
  const ids = last.ids.concat(result.rows.map(r => r.id));
  if (new Set(ids).size !== ids.length || ids.length > result.total || (ids.length < result.total && !result.hasNext) ||
      (ids.length === result.total && result.hasNext) || (!result.rows.length && result.total))
    throw Error("商品分页不完整或重复，请重新补读");
  return { ...last, page: result.page, ids, total: result.total, checked: Date.now(),
    state: ids.length === result.total ? "完成" : "补读中" };
}

// A SKU placeholder has no business identity. Count only rendered rows,
// preserve their original positions and stop if a position changes identity.
export async function expandRow(request, page, row) {
  if (!row.skus.length) await request({ go: "expand", page, id: row.id });
  if (!row.count && !row.skus.length) return row;
  const seen = new Map();
  let latest = row;
  const collect = value => {
    if (!value || value.id !== row.id || value.count !== row.count) throw Error("规格数量已变化，请重新核对");
    for (const sku of value.skus) {
      const old = seen.get(sku.position);
      if (old && (sku.id !== old.id || sku.name !== old.name || sku.seller !== old.seller))
        throw Error("规格顺序已变化，请重新补读");
      seen.set(sku.position, sku);
    }
    latest = value;
  };
  collect(row);
  for (let i = 0; i < row.count; i++) {
    if (seen.get(i)?.stock != null && seen.get(i)?.price != null) continue;
    await request({ go: "revealSku", page, id: row.id, index: i });
    for (let attempt = 0; attempt < 5; attempt++) {
      await sleep(220);
      const result = await request();
      if (result.page !== page || !result.selected) throw Error("当前商品分页已变化");
      collect(result.rows.find(r => r.id === row.id));
      if (seen.get(i)?.stock != null && seen.get(i)?.price != null) break;
    }
  }
  const skus = [...seen.values()].sort((a,b) => a.position - b.position);
  return { ...latest, skus, complete: skus.length === row.count && skus.every(s => s.stock != null) };
}

// On resume recheck previously committed page identities before advancing. Never
// mark unseen products as removed, even if a new scan returns a smaller total.
export async function scanAll({ ctx, db, profiles, verify, resume, stopped, browser = chrome }) {
  const previous = await db.get("listing_sync_state", "scan");
  let saved = resume && previous?.ids ? { ...previous, state: "补读中", error: "" } :
    { state: "补读中", ids: [], page: 0, started: Date.now() };
  const save = () => db.put("listing_sync_state", "scan", saved);
  await save();
  let tab, scope = "all";
  try {
    tab = await workTab(ctx, "/product/manage", browser);
    const request = async command => {
      if (stopped()) throw Error("已暂停补读");
      const current = await browser.tabs.get(tab.id);
      if (current.active || current.windowId !== ctx.tab.windowId) throw Error("工作标签已被接管，补读暂停");
      return readTab(tab.id, ctx.shop, { path: "/product/manage", scope, ...command }, browser);
    };
    for (scope of ["all", "live"]) {
      await waitUntil(() => request({ go: "all" }));
      const prior = scope === "all" && saved.base ? { total:saved.base.length, ids:saved.base, page:Infinity } : saved;
      let progress = { state: "补读中", ids: [], page: 0, scope, base: saved.base, started: saved.started };
      do {
        await verify();
        const page = progress.page + 1;
        const getPage = async () => {
          const next = await request();
          if (next.selected && next.page === page && next.pending) {
            await request({ go: "reveal", page });
            return false;
          }
          return next.selected && next.page === page && next.total != null && next;
        };
        const first = await waitUntil(async () => {
          const result = await getPage();
          if (!result || (scope === "live" && result.rows.some(r => r.status !== "在售"))) return false;
          if (!result.hasNext && progress.ids.length + result.rows.length !== result.total) return false;
          return result;
        }, 45000);
        const next = checkpoint(progress, first);
        if (page <= prior.page) {
          if (next.total !== prior.total || !next.ids.every((id, i) => prior.ids[i] === id) ||
              (page === prior.page && next.ids.length !== prior.ids.length)) throw Error("断点前的商品已变化，请重新补读");
        } else {
          const rows = [];
          for (const row of first.rows) {
            rows.push(scope === "live" && !row.complete ? await expandRow(request, page, row) : row);
          }
          const latest = await waitUntil(getPage, 15000);
          if (!latest || latest.total !== next.total || latest.rows.map(r => r.id).join() !== rows.map(r => r.id).join())
            throw Error("补读中商品列表已变化，请重试");
          await verify();
          if (stopped()) throw Error("已暂停补读");
          const finished = next.state === "完成";
          const transition = scope === "all" && finished && rows.length;
          const snapshot = transition ? { base: next.ids, scope: "live", page: 0, ids: [], state: "补读中", started: next.started } : next;
          if (scope === "live") snapshot.incomplete = [...(saved.incomplete || []), ...rows.filter(r =>
            !r.complete || r.skus.some(s => s.price == null)).map(r => r.id)];
          if (scope === "live" && next.ids.some(id => !next.base.includes(id))) throw Error("在售商品已变化，请重新补读");
          await ingest(db, rows, profiles, { scan: snapshot });
          saved = snapshot;
        }
        progress = next;
        if (progress.state === "完成") break;
        await request({ go: "next", page });
      } while (!stopped());
      if (stopped() || saved.state === "完成") break;
    }
    if (saved.state !== "完成") throw Error("已暂停补读");
  } catch (error) {
    saved = { ...saved, state: "已暂停", error: error.message };
    await save();
  } finally { await tab?.close(); }
}
