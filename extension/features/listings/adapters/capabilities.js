export const actions = Object.freeze({ stock: "修改库存", price: "修改零售价", edit: "编辑商品",
  list: "上架", delist: "下架", draft: "保存 TK 草稿", submit: "提交审核" });

// Release evidence is a code-level allowlist, never a flag supplied by the panel,
// the seller page, a remote task, or extension storage. SG has no write pilot.
export const capabilities = Object.freeze(Object.fromEntries(Object.keys(actions).map(action => [action, Object.freeze({
  entrance: true, form: false, submission: false, readback: false,
})])));
const my01 = "7494388972436686005";
// A bounded pilot is compiled only after the operator names the exact task and
// its targets. No data from a panel, shop page or saved job grants permission.
const trials = Object.freeze([]);
export function pilotScope(task) {
  return JSON.stringify(task.items.map(i => ({
    id: i.id, draft: i.draft, backend: i.backend, changes: [...i.changes, ...i.conflicts || []].map(c => ({
      field: c.field, sku: c.sku?.skuId, warehouse: c.sku?.warehouse, before: c.before, after: c.after,
    })).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
  })));
}
export function canSubmit(shop, action, task) {
  if (!shop || shop.platform !== "tiktok_shop" || shop.market !== "MY" || shop.shopId !== my01 ||
      action === "price" || !Object.hasOwn(actions, action)) return false;
  if (task && (task.key !== JSON.stringify([shop.platform, shop.market, shop.shopId]) || task.action !== action)) return false;
  if (Object.values(capabilities[action]).every(Boolean)) return true;
  return Boolean(task && trials.some(entry => entry.action === action && entry.id === task.id &&
    entry.targets === pilotScope(task) && entry.until > Date.now()));
}
export function requireRelease(shop, action, task) {
  if (!canSubmit(shop, action, task)) throw Error(`${actions[action] || "未知操作"}尚未通过本店实店写入及回查验证，仅可预览`);
}
