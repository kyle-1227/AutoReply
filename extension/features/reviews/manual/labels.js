export function manualCategoryLabel(item) {
  if (item.manualSource === "operator") return "人工标记";
  return ({ product: "商品资料不足", after_sales: "售后问题", risk: "特殊风险", general: "需人工判断" })[item.manualCategory] || "转人工原因";
}

export function hasManualDraft(item) {
  return Boolean(item.handling?.text || item.handling?.notes);
}

