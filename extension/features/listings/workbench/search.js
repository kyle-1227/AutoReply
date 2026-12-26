import { normalize } from "../../../shared/search/terms.js";

export const fields = { auto: "自动识别", id: "商品 ID", sku: "SKU ID", seller: "商家 SKU", title: "标题", name: "规格", catalog: "档案名称", alias: "别名" };
export const filters = { any: "有异常", unread: "有未读", out: "缺货", low: "低库存", unbound: "未关联", follow: "跟进中", due: "跟进到期" };
const groups = [["any", "unread"], ["out", "low"], ["unbound"], ["follow", "due"]];
export function match(row, issues, { field = "auto", text = "", conditions = [] }) {
  const flags = { any: issues.length, unread: issues.some(i => i.unread),
    out: issues.some(i => ["allOut", "out"].includes(i.type)), low: issues.some(i => i.type === "low"),
    unbound: row.catalog === "未关联", follow: row.follow === "跟进中", due: issues.some(i => i.type === "due") };
  for (const group of groups) {
    const chosen = group.filter(k => conditions.includes(k));
    if (chosen.length && !chosen.some(k => flags[k])) return null;
  }
  const word = text.trim();
  if (!word) return [];
  const values = { id: [row.id], sku: row.skus.map(s => s.skuId || s.id), seller: row.skus.map(s => s.seller),
    title: [row.title], name: row.skus.map(s => s.name), catalog: [row.catalog], alias: row.aliases || [] };
  const exact = ["id", "sku", "seller"];
  const ids = exact.filter(k => values[k].includes(word));
  const keys = field !== "auto" ? [field] : ids.length || /^\d+$/.test(word) ? exact : ["title", "name", "catalog", "alias"];
  const found = keys.filter(k => exact.includes(k) ? ids.includes(k) : values[k].some(v => normalize(v).includes(normalize(word))));
  return found.length ? found.map(k => fields[k]) : null;
}
export function primary(row, issues) {
  if (issues.some(i => i.urgent)) return ["issues", "查看异常"];
  if (issues.some(i => i.type === "due")) return ["follow", "处理跟进"];
  if (issues.some(i => i.sku)) return ["spec", "查看规格"];
  if (issues.some(i => i.type === "conflict")) return ["catalog", "核实关联"];
  if (issues.some(i => i.type === "unbound")) return ["catalog", "关联资料"];
  return issues.length ? ["issues", "查看异常"] : ["catalog", "查看资料"];
}

// Only apply the latest simulated page read. Selection stays attached to its original IDs.
export function pageReader() {
  let request = 0;
  return async (read, apply) => {
    const revision = ++request;
    const result = await read();
    if (revision !== request) return false;
    apply(result);
    return true;
  };
}
