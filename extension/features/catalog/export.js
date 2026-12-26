import { download } from "../../shared/ui/ui.js";

export function exportProductText(product) {
  const filename = product.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, "_").slice(0, 96) + "-v" + product.version + ".txt";
  download(new Blob([product.details], { type: "text/plain;charset=utf-8" }), filename);
}
