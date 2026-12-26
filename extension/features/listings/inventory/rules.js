export function quantity(input) {
  if (!/^\d{1,9}$/.test(String(input ?? "").trim())) throw Error("库存须为非负整数");
  return Number(input);
}
export function stockTarget(sku, mode, input) {
  if (!sku.warehouse || sku.basis !== "available") throw Error("仓库或可售库存口径未核实");
  return projectedStock(sku.stock, mode, input);
}
export function projectedStock(stock, mode, input) {
  const current = quantity(stock), value = quantity(input);
  const target = { set: value, add: current + value, subtract: current - value, replenish: Math.max(current, value) };
  if (!Object.hasOwn(target, mode)) throw Error("请选择库存规则");
  return quantity(target[mode]);
}
export function skuIdentity(s) {
  if (typeof s.skuId === "string" && /^\d{1,50}$/.test(s.skuId)) return s.skuId;
  if (s.seller && s.name && s.fullSpec && s.warehouse)
    return JSON.stringify([s.seller, s.name, s.warehouse]);
  throw Error("缺少可复核的规格身份");
}
export function identify(row, sku) {
  const id = skuIdentity(sku);
  const found = row.skus.filter(s => {
    try { return skuIdentity(s) === id; } catch { return false; }
  });
  if (found.length !== 1) throw Error("规格不存在或身份冲突");
  return found[0];
}
