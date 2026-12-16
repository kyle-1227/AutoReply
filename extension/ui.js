export const $ = id => document.getElementById(id);

export function downloadJson(value, filename) {
  download(new Blob([JSON.stringify(value, null, 2)], { type: "application/json" }), filename);
}

export function exportProductText(product) {
  const filename = product.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 96) + "-v" + product.version + ".txt";
  download(new Blob([product.details], { type: "text/plain;charset=utf-8" }), filename);
}

function download(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url; link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function element(tag, className = "", text) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

// Keep the sprite local to the extension and let the control supply its color.
export function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("class", "glyph");
  const use = document.createElementNS(ns, "use");
  use.setAttribute("href", "icons/workbench.svg#" + name);
  svg.append(use);
  return svg;
}

export function labelButton(button, name, label) {
  if (button.dataset.icon === name && button.textContent === label) return;
  button.dataset.icon = name;
  button.replaceChildren(icon(name), label);
}

export function manualCategoryLabel(item) {
  if (item.manualSource === "operator") return "人工标记";
  return ({ product: "商品资料不足", after_sales: "售后问题", risk: "特殊风险", general: "需人工判断" })[item.manualCategory] || "转人工原因";
}

export function hasManualDraft(item) {
  return Boolean(item.handling?.text || item.handling?.notes);
}

export function actionButton(label, action, id) {
  const button = element("button", "button text-button", label);
  button.type = "button";
  button.dataset.action = action;
  if (id !== undefined) button.dataset.id = id;
  return button;
}

export async function sendMessage(message) {
  let response;
  try { response = await chrome.runtime.sendMessage(message); }
  catch { throw new Error("插件暂未响应，请在扩展管理页重新加载插件后再试。"); }
  if (!response?.ok) throw Object.assign(new Error(response?.error || "操作未完成，请重试。"), { code: response?.code });
  return response;
}
