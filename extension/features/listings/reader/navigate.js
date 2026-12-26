import { readTab, waitUntil, workTab, expandRow } from "./scan.js";
import { code } from "../../../core/context/store-context.js";

// Pagination and expansion are restricted to an extension-owned work tab.
export function ownedReader(ctx, tab, path, guard, browser = chrome) {
  return async (command = {}) => {
    await guard();
    const current = await browser.tabs.get(tab.id);
    if (current.active || current.windowId !== ctx.tab.windowId || current.status !== "complete")
      throw Error("工作页已被接管或正在切换，暂停操作");
    return readTab(tab.id, ctx.shop, { ...command, path }, browser);
  };
}

export async function findProduct(read, id, { spec, focus = false, scope = "all" } = {}) {
  if (!code(id)) throw Error("缺少商品编号");
  const request = cmd => read({ ...cmd, scope });
  await waitUntil(() => request({ go: "all" }));
  let lastPage = 0;
  const seen = new Set();
  while (true) {
    const result = await waitUntil(async () => {
      const data = await request();
      if (!data.selected || data.page !== lastPage + 1) return;
      if (data.pending) {
        await request({ go: "reveal", page: data.page });
        return;
      }
      return data;
    });
    const row = result.rows.find(r => r.id === id);
    if (row) {
      if (spec) {
        const expanded = await expandRow(request, result.page, row);
        if (!expanded.complete) throw Error("规格尚未完整显示，请重新补读");
      }
      if (focus && !(await request({ focusId: id, spec })).focused) throw Error("无法唯一定位目标规格，请核实编号");
      return row;
    }
    if (!result.hasNext) throw Error("在此店铺列表中未找到指定商品");
    if (!result.rows.length || result.rows.some(r => seen.has(r.id))) throw Error("分页内容重复，暂停定位");
    result.rows.forEach(r => seen.add(r.id));
    lastPage = result.page;
    await request({ go: "next", page: lastPage });
  }
}

export async function stockPages(read, spec) {
  const rows = [], seen = new Set();
  let last = 0;
  for (;;) {
    const data = await waitUntil(async () => {
      const next = await read();
      return next.kind === "stock" && next.page === last + 1 && next;
    });
    if (spec) {
      if (data.inventory.some(r => r.skuId === spec.skuId)) {
        const found = await read({ focusSku: spec.skuId, warehouse: spec.warehouse });
        if (!found.focused) throw Error("库存页无法唯一定位仓库和规格");
        return found.inventory;
      }
    }
    const signature = JSON.stringify(data.inventory.map(r => [r.skuId, r.warehouse]));
    if (seen.has(signature)) throw Error("库存列表分页重复，暂停核实");
    seen.add(signature);
    rows.push(...data.inventory);
    if (!data.hasNext) break;
    await read({ go: "next", page: data.page });
    last = data.page;
  }
  if (spec) throw Error("库存页未找到该 SKU ID");
  return rows;
}

export async function locate(ctx, db, { id, sku, stock }, guard, browser = chrome) {
  const row = code(id) && (await db.get("listings", id))?.value;
  const spec = sku && row?.skus.find(s => s.id === sku);
  if (!row || row.shop !== db.key || (sku && !spec)) throw Error("商品或规格已变化");
  if (stock && !code(spec?.skuId)) throw Error("缺少 SKU ID，请先补读详情");
  const path = stock ? "/product/stock" : "/product/manage";
  const command = stock ? { focusSku: spec.skuId, warehouse: spec.warehouse } : { focusId: id, spec };
  if (ctx.kind === (stock ? "listingStock" : "listings")) {
    await guard();
    if ((await readTab(ctx.tab.id, ctx.shop, { ...command, path }, browser)).focused) return { located: true };
  }
  const tab = await workTab(ctx, path, browser);
  try {
    const read = ownedReader(ctx, tab, path, guard, browser);
    if (stock) await stockPages(read, spec);
    else await findProduct(read, id, { spec, focus: true });
    await guard();
    await browser.tabs.update(tab.id, { active: true });
    // Seller Center may repaint a virtualized list on first activation. Verify
    // the visible row again without further navigation in a user-facing tab.
    await new Promise(resolve => setTimeout(resolve, 350));
    await waitUntil(async () => {
      const current = await browser.tabs.get(tab.id);
      if (!current.active || current.windowId !== ctx.tab.windowId || current.pendingUrl)
        throw Error("工作页已切换，暂停定位");
      const result = await readTab(tab.id, ctx.shop, { ...command, path }, browser);
      return result.focused;
    }, 2600).catch(err => {
      if (err.message === "等待商品表格超时") throw Error("后台列表已刷新，未能核实目标行，请按编号重新定位");
      throw err;
    });
    return { located: true, tabId: tab.id };
  } catch (err) {
    await tab.close();
    throw err;
  }
}
