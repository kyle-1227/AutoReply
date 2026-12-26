import { draft, dimensions } from "./drafts.js";

// Copy only listing fields. Never carry a seller's identifiers or active offers.
export function fromListing(row) {
  if (!row?.detailChecked || !row.complete || !row.skus.length) throw Error("请先核实商品详情和规格");
  const product = draft();
  const attributes = Object.entries(row.attributes || {}).filter(([key, value]) =>
    value && !/[;\n；=]/.test(key) && !/[;\n；]/.test(value)).map(([k, v]) => k + "=" + v).join("\n");
  return { ...product, localId: "NEW-" + product.id.slice(0, 12), title: row.title || "", description: row.description || "",
    category: row.category || "", brand: row.brand || "", attributes,
    referenceImages: (row.images || []).filter(url => typeof url === "string" && /^https:\/\//.test(url)).slice(0, 9),
    logistics: Object.fromEntries(Object.keys(dimensions).map(key => [key, row.logistics?.[key] || ""])),
    skus: row.skus.map(sku => ({ name: sku.name ? "规格=" + sku.name : "", seller: "", stock: "", price: "" })) };
}

export function draftReceipt(jobs, product) {
  return jobs.flatMap(task => task.action !== "draft" ? [] : task.items.filter(item =>
    item.draft?.id === product.id && item.draft.localId === product.localId && item.state === "done" &&
    item.result?.id && (item.latest?.status || item.result.status) === "草稿")
    .map(item => ({ taskId: task.id, id: item.result.id, version: item.draft.version,
      verifiedAt: item.result.verifiedAt, key: task.key })))
    .sort((a,b) => b.verifiedAt - a.verifiedAt)[0];
}
