import { fields, match } from "./search.js";
import { cents } from "../pricing/rules.js";

const shortage = new Set(["out", "allOut", "low"]);
export const shortageIds = issues => [...new Set(issues.filter(i => shortage.has(i.type) && i.sku).map(i => i.sku))];

// null means a deliberate product selection. An empty set never means "all".
export function matchingSpecs(row, issues, q, requested, reasons) {
  const byId = requested.size && !requested.has(row.id);
  const byWord = reasons.some(reason => [fields.sku, fields.seller, fields.name].includes(reason));
  const stock = (q.conditions || []).filter(c => c === "out" || c === "low");
  if (!byId && !byWord && !stock.length && !q.min && !q.max) return null;
  const min = q.min ? cents(q.min) : 0, max = q.max ? cents(q.max) : Infinity;
  return row.skus.filter(sku => {
    if (byId && ![sku.skuId, sku.seller].some(id => id && requested.has(id))) return false;
    if (byWord) {
      const one = match({ ...row, skus: [sku] }, issues, q);
      if (!one?.some(label => [fields.sku, fields.seller, fields.name].includes(label))) return false;
    }
    if (stock.length && !issues.some(i => i.sku === sku.id && stock.includes(i.type === "allOut" ? "out" : i.type))) return false;
    if (q.min || q.max) {
      if (!sku.retail || sku.price == null || cents(sku.price) < min || cents(sku.price) > max) return false;
    }
    return true;
  }).map(sku => sku.id);
}

export function selectProducts(s, ids) {
  s.selected = [...new Set(ids)];
  s.picked = Object.fromEntries(s.selected.map(id => [id, s.matches[id] ?? null]));
  s.includeHidden = false;
}

export function selectedIds(s) {
  return s.selected.filter(id => s.visible.includes(id) ? targetIds(s, id)?.length !== 0 : s.includeHidden);
}
export function targetIds(s, product) {
  const picked = s.selected.includes(product) ? s.picked?.[product] : null;
  const current = s.visible.includes(product) ? s.matches?.[product] : null;
  if (picked == null) return current ?? null;
  return current == null ? picked : picked.filter(id => current.includes(id));
}
export function initialStock(rows, limits, replenish) {
  const form = { mode: replenish ? "replenish" : "set" };
  rows.forEach((r, i) => r.skus.forEach((sku, j) => {
    const ids = limits[r.id];
    form["target" + i + "-" + j] = ids == null || ids.includes(sku.id);
  }));
  return form;
}

export function selectionSummary(s) {
  const ids = selectedIds(s);
  let count = 0, pending = 0;
  for (const id of ids) {
    const row = s.data.items.find(i => i.id === id)?.value;
    const limited = targetIds(s, id);
    const skus = row?.skus.filter(sku => limited == null || limited.includes(sku.id)) || [];
    count += skus.length;
    if (!row?.complete || !skus.length || skus.some(sku => !sku.skuId)) pending++;
  }
  const excluded = s.selected.filter(id => s.visible.includes(id) && targetIds(s, id)?.length === 0);
  return { ids, count, pending, excluded, hidden: s.selected.filter(id => !s.visible.includes(id)) };
}
