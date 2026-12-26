import { stockTarget, projectedStock, identify } from "../inventory/rules.js";
import { priceTarget, cents, amount } from "../pricing/rules.js";
import { editChanges } from "../editor/rules.js";
import { validateDraft } from "../publishing/drafts.js";
import { actions } from "../adapters/capabilities.js";
import { code } from "../../../core/context/store-context.js";

export const publishing = action => ["draft", "submit"].includes(action);
export const lifecycle = action => ["list", "delist"].includes(action);
export const phases = { ready: "待确认", queued: "待执行", running: "执行中", checking: "结果待核实", done: "已核实", partial: "部分已核实",
  failed: "明确失败", skipped: "无需修改", paused: "已暂停", cancelled: "已取消", blocked: "待补充", conflict: "原值已变化" };
const newItem = id => ({ id, state: "ready", changes: [], blocked: [], skipped: 0, warnings: [] });

function previewRow(row, action, rule, key) {
  const item = { ...newItem(row.id), title: row.title, before: row, estimates: [] };
  try {
    if (row.shop !== key || !code(row.id)) throw Error("商品身份与当前店铺不符");
    if (lifecycle(action)) {
      const status = action === "list" ? "在售" : "已下架";
      if (row.status === status) item.skipped++;
      else if (row.status !== (action === "list" ? "已下架" : "在售")) throw Error("当前状态不支持该操作");
      else item.changes.push({ field: "status", before: row.status, after: status });
    } else {
      if (row.status !== "在售") throw Error("仅支持在售商品，下架后更新行为尚未核实");
      if (action === "edit") item.changes = editChanges(row, rule);
      else {
        if (!row.skus.length) throw Error("请先补读规格");
        for (const sku of row.skus) {
          const target = rule.targets?.find(t => t.product === row.id && t.id === sku.id);
          if (rule.targets && !target) continue;
          try {
            const individual = target?.value != null && target.value !== "";
            const mode = individual ? "set" : rule.mode, input = individual ? target.value : rule.value;
            if (action === "stock" && !row.complete) throw Error("可售库存不完整");
            if (action === "stock" && (!sku.warehouse || sku.basis !== "available")) {
              const after = projectedStock(sku.stock, mode, input);
              item.estimates.push({ field: "stock", before: sku.stock, after, sku });
              throw Error("仅按展示库存试算，仓库或可售口径待核实");
            }
            const after = action === "stock" ? stockTarget(sku, mode, input) : priceTarget(sku, mode, input);
            const before = action === "stock" ? sku.stock : amount(cents(sku.price));
            if (before === after) { item.skipped++; continue; }
            if (after === 0) item.warnings.push(sku.name + " 库存将清零");
            if (action === "price" && (sku.promo != null || row.discount))
              item.warnings.push(`${sku.name} 促销中，当前促销价 ${sku.promo || "待核实"}，仅改零售价`);
            const change = { field: action, before, after, sku };
            try { identify(row, sku); }
            catch (error) { item.estimates.push(change); throw error; }
            item.changes.push(change);
          } catch (e) { item.blocked.push((sku.seller || sku.name || "规格") + " · " + e.message); }
        }
        if (action === "stock" && item.changes.length && row.skus.every(s =>
          (item.changes.find(c => c.sku.id === s.id)?.after ?? s.stock) === 0)) item.warnings.push("整款商品将缺货");
      }
    }
  } catch (e) { item.blocked.push(e.message); }
  if (!item.changes.length) item.state = item.blocked.length ? "blocked" : "skipped";
  return item;
}

export function makeTask({ key, action, rows, rule = {}, templates = [], source = "local", original, parentId }) {
  if (!Object.hasOwn(actions, action) || !key || !rows?.length) throw Error("请选择商品和操作");
  const ids = new Set();
  const items = rows.map(row => {
    if (!row.id || ids.has(row.id)) throw Error("任务对象缺失或重复");
    ids.add(row.id);
    if (!publishing(action)) return previewRow(row, action, rule, key);
    const item = { ...newItem(row.id), title: row.title, draft: row };
    const template = templates.find(t => t.category === row.category);
    item.blocked = validateDraft(row, template);
    if (!template) item.warnings.push("本地预检不含后台类目必填项，提交前须核实");
    if (row.backend) {
      if (!code(row.backend.id) || row.backend.key !== key) item.blocked.push("后台草稿身份不符");
      else item.backend = row.backend;
    }
    if (rows.filter(p => p.localId === row.localId).length > 1) item.blocked.push("本地商品编号重复");
    if (rows.some(p => p !== row && p.title.trim() === row.title.trim())) item.warnings.push("本批有相同标题，请防止重复发品");
    if (item.blocked.length) item.state = "blocked";
    return item;
  });
  const revision = { action, rows, rule };
  return structuredClone({ type: "ListingTaskV1", key, id: crypto.randomUUID(), action, source, parentId,
    original: structuredClone(original || revision), revision, items, state: items.some(i => i.state === "ready") || action === "price" ? "ready" :
      items.some(i => i.state === "blocked") ? "blocked" : "skipped", created: Date.now() });
}
export function confirmTask(task, key, now = Date.now()) {
  if (task.key !== key || task.state !== "ready" || task.confirmation || !task.items.some(i => i.state === "ready"))
    throw Error("确认版本已失效或没有可执行商品");
  const confirmed = structuredClone(task);
  confirmed.confirmation = { key, at: now, id: crypto.randomUUID() };
  confirmed.state = "queued";
  for (const item of confirmed.items) if (item.state === "ready") item.state = "queued";
  return confirmed;
}

export function compareItem(item, row, action, after = false) {
  if (publishing(action)) throw Error("新品需使用关联编号回查");
  if (!row || row.shop !== item.before.shop || row.id !== item.id) throw Error("店铺或商品已变化");
  if (action === "list" && after && ["审核中", "待审核", "已提交审核"].includes(row.status)) return true;
  if (!lifecycle(action) && row.status !== item.before.status) throw Error("在售状态已变化");
  if (!after && action === "price" && !!row.discount !== !!item.before.discount) throw Error("折扣状态已变化");
  for (const c of item.changes) {
    // The backend replaces uploaded files with its own URLs. Verify every
    // returned image ID in order, including the images retained from before.
    if (after && c.field === "images") {
      const ids = item.imageOrder;
      if (!Array.isArray(ids) || !ids.length || ids.length !== c.after.length || ids.some(id => !id) ||
          new Set(ids).size !== ids.length || JSON.stringify(ids) !== JSON.stringify(row.imageIds))
        throw Error("图片身份或顺序尚未核实");
      continue;
    }
    const object = c.sku ? identify(row, c.sku) : row;
    if (c.sku && (object.name !== c.sku.name || object.warehouse !== c.sku.warehouse ||
        (!after && object.seller !== c.sku.seller))) throw Error("规格或仓库已变化");
    if (c.field === "stock" && (object.basis !== "available" || !row.complete || !object.warehouse)) throw Error("库存口径不一致");
    if (c.field === "price" && (!object.retail || object.currency !== "MYR" || (!after && object.promo !== c.sku.promo)))
      throw Error("零售价或促销状态已变化");
    const observed = c.field.startsWith("attribute:") ? object.attributes?.[c.field.slice(10)] : object[c.field];
    const expected = after ? c.after : c.before;
    if (c.field === "price" ? cents(observed) !== cents(expected) : JSON.stringify(observed) !== JSON.stringify(expected))
      throw Error((c.sku?.name || item.title) + (after ? " 回查不一致" : " 原值已变化，请重新预览"));
  }
  return true;
}
