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
