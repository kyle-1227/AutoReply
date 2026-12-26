import { day } from "../../../core/context/store-context.js";
import { notifications, uniqueCount } from "../../../shared/notifications/summary.js";

export const types = {
  allOut: "整款缺货", failed: "审核失败", removed: "异常下架", restricted: "违规限制", severe: "严重价格异常",
  out: "部分规格缺货", low: "低库存", unbound: "资料未关联", conflict: "关联冲突", due: "跟进到期",
};
const urgent = new Set(["allOut", "failed", "removed", "restricted", "severe"]);
const codes = { 审核失败: "failed", 异常下架: "removed", 违规限制: "restricted" };
const valid = value => value != null && value !== "";
const fields = { title: "标题", image: "主图", status: "在售状态", catalog: "资料关联", follow: "跟进", note: "内部备注" };
const skuFields = { name: "规格", seller: "商家 SKU", stock: "可售库存", price: "日常价", promo: "活动价" };
const price = (row, field) => field === "price" || field === "promo" ? row.currency + " " + row[field] : row[field];
const mediaId = value => String(value).split(/[?#]/)[0];
const timely = (item, now) => day(item.checked) === day(now) && !item.stale;
export const active = data => data.issues.filter(i => !i.closed);
export function totals(data) {
  const open = active(data);
  const daily = open.filter(i => i.urgent && timely(i, data.time) && day(i.since) < day(data.time));
  return { products: uniqueCount(open), count: open.length, unread: open.filter(i => i.unread).length, daily,
    pending: open.filter(i => !timely(i, data.time)) };
}

// Normalized observations supply explicit low / severe flags. Never infer business thresholds.
function problems(row, time) {
  const list = [];
  const add = (type, sku = "") => list.push({ type, sku, urgent: urgent.has(type) });
  const all = row.complete && row.skus.length && row.skus.every(s => s.stock === 0);
  for (const sku of row.skus) {
    if (row.live && row.status !== "在售") continue;
    if (sku.stock === 0) add(all ? "allOut" : "out", sku.id);
    else if (sku.stock > 0 && sku.low) add("low", sku.id);
    if (sku.severe) add("severe", sku.id);
  }
  if (codes[row.status]) add(codes[row.status]);
  if (row.catalog === "未关联") add("unbound");
  if (row.catalog === "关联冲突") add("conflict");
  if (row.due && row.due <= time && row.follow === "跟进中") add("due");
  return list;
}
function differences(before, after) {
  const deltas = [];
  const diff = (a, b, labels, sku = "") => {
    for (const [field, label] of Object.entries(labels)) {
      if (!valid(a[field]) || !valid(b[field]) || a[field] === b[field]) continue;
      if (field === "image" && mediaId(a.image) === mediaId(b.image)) continue;
      if (["price", "promo"].includes(field) && a.currency !== b.currency) continue;
      const caption = field === "stock" && after.live && (a.basis !== "available" || b.basis !== "available") ? "展示库存" : label;
      deltas.push({ type: field, label: caption, sku, before: price(a, field), after: price(b, field) });
    }
  };
  diff(before, after, fields);
  if (after.live) {
    for (const [field, label] of Object.entries({ description: "描述", category: "类目", brand: "品牌", attributes: "属性",
      images: "商品图片", logistics: "物流", discount: "折扣标记", due: "下次跟进", shape: "规格组合" })) {
      const format = v => v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
      const a = format(field === "images" ? before.images?.map(mediaId) : before[field]);
      const b = format(field === "images" ? after.images?.map(mediaId) : after[field]);
      if (a !== b) deltas.push({ type: field, label, before: a, after: b });
    }
  }
  for (const sku of after.skus) {
    const old = before.skus.find(x => x.id === sku.id);
    if (old) {
      diff(old, sku, skuFields, sku.id);
      if (after.live) diff(old, sku, { weight: "重量", length: "长度", width: "宽度", height: "高度", warehouse: "仓库" }, sku.id);
    }
  }
  return deltas;
}
export function observe(data, row, { initial = false, source = "店铺", at = data.time, eventTime = null } = {}) {
  const item = data.items.find(p => p.id === row.id);
  if (!item || at <= (item.observedAt || item.checked) || row.shop !== data.shop) return [];
  const previous = item.value;
  const open = active(data).filter(i => i.id === row.id);
  if (!row.live && (!row.complete || !row.status || !row.skus.length || row.skus.some(s => !valid(s.stock))
      || previous?.skus.some(s => !row.skus.find(x => s.id === x.id)))) {
    item.stale = true;
    for (const i of open) i.stale = true;
    return [];
  }
  if (source === "店铺" || initial) {
    item.checked = at;
    item.stale = false;
  }
  item.observedAt = at;
  const value = structuredClone(row);
  if (previous) {
    for (const field of Object.keys(fields)) if (!valid(value[field])) value[field] = previous[field];
    for (const sku of value.skus) {
      const old = previous.skus.find(x => x.id === sku.id);
      if (old) for (const field of Object.keys(skuFields)) {
        if (field === "promo" && value.live && value.discount === false) continue;
        if (!valid(sku[field])) sku[field] = old[field];
      }
    }
  }
  const version = (item.version ?? item.history.length) + 1;
  const changes = previous ? differences(previous, value) : [];
  const add = (i, before, after) => changes.push({ sku: i.sku, label: types[i.type], type: "issue", before, after });
  const keys = new Set(), fresh = [];
  // A collapsed row and a local note cannot prove a stock incident has ended.
  const proven = i => !row.live || (i.sku ? row.status === "在售" && row.stockChecked === at && (i.type !== "severe" || row.priceChecked === at)
    : ["conflict", "unbound", "due"].includes(i.type) || row.statusChecked === at);
  for (const problem of problems(value, at)) {
    if (!proven(problem)) continue;
    const { type, sku } = problem;
    const code = type === "allOut" ? "out" : type;
    const key = JSON.stringify([row.id, code, sku]);
    keys.add(key);
    const old = open.find(i => i.key === key);
    if (old) {
      if (source === "店铺" || ["due", "conflict", "unbound"].includes(type)) {
        old.checked = at;
        old.stale = false;
      }
      if (old.type !== type) {
        add(old, types[old.type], types[type]);
        Object.assign(old, problem, { revision: version, since: at });
        if (old.urgent) { old.unread = true; fresh.push(old); }
      }
      continue;
    }
    const prior = data.issues.findLast(i => i.key === key);
    const issue = { ...problem, key, id: row.id, shop: row.shop, revision: version, round: (prior?.round || 0) + 1,
      initial, unread: !initial, opened: at, checked: at, since: at };
    data.issues.push(issue);
    if (!initial) {
      add(issue, prior ? "已恢复" : "正常", prior ? "再次发生" : "新增");
      fresh.push(issue);
    }
  }
  for (const issue of open) {
    if (keys.has(issue.key)) continue;
    if (!proven(issue)) {
      if (source === "店铺" && issue.sku) issue.stale = true;
      continue;
    }
    issue.closed = at;
    add(issue, "待处理", "已恢复");
  }
  item.value = value;
  if (previous && !changes.length) return fresh;
  if (row.live) item.version = version;
  const recent = !initial && (!previous || changes.some(d => d.type === "issue" ? d.after === "已恢复" :
    d.type === "stock" ? d.after > d.before && d.before === 0 :
    d.type === "status" ? !codes[d.after] : !["follow", "note", "catalog"].includes(d.type)));
  item.history.push({ version, time: at, source, eventTime, changes, value, recent, initial });
  return fresh;
}
export function cycle(data, rows, options) {
  const fresh = rows.flatMap(row => observe(data, row, options));
  const urgent = notifications(fresh, data.policy);
  if (urgent.length) {
    data.notice = [...data.notice, ...urgent.map(i => ({ key: i.key, revision: i.revision }))];
    data.reveal = true;
  }
  data.notice = data.notice.filter(ref => active(data).some(i => ref.key === i.key && ref.revision === i.revision && i.urgent));
  return fresh;
}
