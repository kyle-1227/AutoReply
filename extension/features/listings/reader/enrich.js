import { workTab, waitUntil } from "./scan.js";
import { ownedReader, stockPages } from "./navigate.js";
import { code } from "../../../core/context/store-context.js";
import { ingest } from "./repository.js";

export function needsDetails(row) {
  return !row.complete || !row.detailChecked || Date.now() - row.detailChecked > 300000 ||
    !row.category || !row.images?.length || row.pendingShape || !row.skus.length ||
    row.skus.some(s => !code(s.skuId) || s.stock == null || !s.name || !s.retail || s.price == null);
}

// A displayed quantity alone cannot establish warehouse or available quantity.
export function joinInventory(row, inventory, at = Date.now()) {
  return { ...row, skus: row.skus.map(s => {
    const found = inventory.filter(r => code(s.skuId) && r.skuId === s.skuId);
    const source = found[0];
    const reason = !code(s.skuId) ? "缺少 SKU ID" : !found.length ? "库存页未找到 SKU" :
      found.length !== 1 ? "SKU 对应多个库存行" : source.productId && source.productId !== row.id ? "商品 ID 不一致" :
      s.warehouse && source.warehouse && source.warehouse !== s.warehouse ? "仓库不一致" :
      !Number.isSafeInteger(source.stock) || s.stock !== source.stock ? "编辑页与可用库存不一致" :
      !source.warehouse ? "库存页未显示仓库" : "";
    const quantities = !reason || reason === "库存页未显示仓库" ?
      { total: source.total, locked: source.locked, low: source.low ?? s.low } : {};
    return { ...s, ...quantities, basis: reason ? "展示库存" : "available",
      warehouse: reason ? undefined : source.warehouse, inventoryProblem: reason,
      inventoryObserved: at, inventoryChecked: reason ? 0 : at };
  }) };
}

export async function readDetails(ctx, id, guard, browser = chrome) {
  if (!code(id)) throw Error("商品编号无效");
  const path = "/product/edit/" + id;
  const tab = await workTab(ctx, path, browser);
  try {
    const read = ownedReader(ctx, tab, path, guard, browser);
    let last, since;
    return await waitUntil(async () => {
      const data = await read(), row = data.rows[0];
      if (row?.id !== id || !row.category || !row.skus?.length) return;
      const signature = JSON.stringify([row.title, row.skus, row.description, row.images, row.attributes, row.logistics]);
      if (signature !== last) { last = signature; since = Date.now(); return; }
      return Date.now() - since >= (row.images && row.description && row.attributes ? 720 : 2400) && data;
    });
  } finally { await tab.close(); }
}

export async function readInventory(ctx, guard, browser = chrome) {
  const path = "/product/stock", tab = await workTab(ctx, path, browser);
  try { return await stockPages(ownedReader(ctx, tab, path, guard, browser)); }
  finally { await tab.close(); }
}

export async function enrich({ ctx, db, profiles, payload, guard, stopped, browser = chrome }) {
  const save = () => db.put("listing_sync_state", "enrich", progress);
  const previous = await db.get("listing_sync_state", "enrich");
  const known = new Map((await db.all("listings")).map(item => [item.id, item.value]));
  if (payload.resume && !previous?.pending?.length) throw Error("没有待继续的补读");
  if (!payload.resume && previous?.pending.length && payload.replaceStarted !== previous.started)
    throw Error("另有未完成的补读，请刷新后继续");
  const ids = payload.retry ? previous?.failed?.map(f => f.id) : payload.ids;
  const progress = payload.resume ? previous : {
    gaps: payload.retry ? previous?.gaps : !!payload.gaps,
    stock: payload.retry ? previous?.stock : !!payload.stock,
    pending: [...new Set(ids || [])], done: [], failed: [], started: Date.now(),
  };
  if (!progress.pending.length || progress.pending.some(id => !code(id) || !known.has(id))) throw Error("未找到本店待补读商品");
  const check = async () => {
    if (stopped()) throw Error("补读已暂停");
    await guard();
  };
  progress.state = "补读中";
  delete progress.error;
  await save();
  try {
    let inventory;
    if (progress.stock) {
      await check();
      inventory = await readInventory(ctx, check, browser);
      await check();
      await db.put("listing_sync_state", "inventory", { at: Date.now(), rows: inventory });
    }
    while (progress.pending.length) {
      const id = progress.pending[0];
      await check();
      try {
        const { rows: [row], template } = await readDetails(ctx, id, check, browser);
        await check();
        if (row.shop !== db.key || row.id !== id) throw Error("店铺或商品身份发生变化");
        const value = inventory ? joinInventory(row, inventory) : row;
        await ingest(db, [value], profiles);
        if (template?.category && template.fields.length)
          await db.put("listing_sync_state", ["template", template.category], { ...template, at: Date.now() });
        const saved = (await db.get("listings", id)).value;
        if (!saved.complete) throw Error("规格数量或编号与上次读取不一致");
        const unresolved = value.skus.filter(s => s.inventoryProblem);
        if (unresolved.length) throw Error([...new Set(unresolved.map(s => s.inventoryProblem))].join("、"));
        if (progress.gaps && needsDetails(saved)) throw Error("编辑页仍缺少图片、规格编号或零售价等信息");
        progress.done.push(id);
      } catch (error) {
        if (stopped() || /店铺|身份|验证|登录|接管|正在切换|暂停|弹窗|窗口|已关闭|切店|页签/.test(error.message)) throw error;
        progress.failed.push({ id, message: error.message });
      }
      progress.pending.shift();
      await save();
    }
    progress.state = "完成";
  } catch (error) {
    progress.state = "已暂停";
    progress.error = error.message;
    throw error;
  } finally { await save(); }
  return progress;
}
