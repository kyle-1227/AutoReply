import { exportProductText } from "../../catalog/export.js";
import { $, labelButton } from "../../../shared/ui/ui.js";
import { findProduct } from "../../catalog/product-catalog.js";

export function manualProduct({ focused, current, getEditor, render, notify, onAction }) {
  const library = $("case-library"), merge = $("case-merge"), extra = $("case-extra");
  const show = $("manual-product-view");
  function reset() {
    setExpanded(false);
    for (const id of ["case-matched", "case-new", "case-binding", "case-merge-fields", "case-diff"]) $(id).hidden = true;
    merge.checked = false;
    extra.value = $("case-name").value = $("case-details").value = "";
    for (const id of ["manual-facts", "case-old", "case-added", "case-library"]) $(id).replaceChildren();
  }

  async function load(e, item) {
    $("manual-materials").disabled = true;
    $("manual-match").textContent = "正在核对资料…";
    try {
      const data = await e.scope.request("PRODUCTS", { action: "LIST", payload: { manualReviewId: e.id } });
      if (current(e)) applyCatalog(e, item, data);
    } catch (error) {
      if (!current(e)) return;
      $("manual-match").textContent = error.message || "暂时无法读取商品资料。";
      labelButton($("manual-materials"), "refresh", "重试读取资料");
    } finally {
      if (current(e)) $("manual-materials").disabled = false;
    }
  }
  function applyCatalog(e, item, data) {
    const target = item.platformReview.product;
    e.products = data.products;
    const product = e.product = findProduct(data.products, target);
    const exact = product?.productIds.includes(target.productId);
    $("manual-match").textContent = product ? "已匹配商品资料 · " + (exact ? "商品 ID" : "名称或别名") : "未匹配商品资料，可绑定或新增档案";
    $("manual-matched-name").textContent = product ? product.name + " · v" + product.version : "";
    $("manual-facts").textContent = product ? [product.details, product.skuNotes].filter(Boolean).join("\n") : "";
    $("case-matched").hidden = !product;
    $("case-binding").hidden = !!exact || !data.products.length || !target.productId;
    $("case-new").hidden = !!product || !target.productId;
    $("case-name").value = target.title || "";
    library.replaceChildren(...data.products.map(p => new Option(p.name + " · v" + p.version, p.id)));
    if (product) library.value = product.id;
    render();
  }
  async function save(product) {
    const e = getEditor();
    if (!e || e.busy || !current(e)) return;
    e.busy = true;
    render();
    try {
      const data = await e.scope.request("PRODUCTS", { action: "SAVE", payload: { ...product, manualReviewId: e.id } });
      if (!current(e)) return;
      reset();
      applyCatalog(e, focused(), data);
      setExpanded(true);
      notify("已更新本店商品档案，下次生成将使用最新资料。");
    } finally {
      if (current(e)) { e.busy = false; render(); }
    }
  }
  function setExpanded(expanded) {
    show.hidden = !expanded;
    $("manual-materials").setAttribute("aria-expanded", String(expanded));
    labelButton($("manual-materials"), "box", expanded ? "收起商品资料" : "查看商品资料");
  }
  $("manual-materials").addEventListener("click", onAction(async () => {
    const e = getEditor();
    if (!e || !current(e)) return;
    if (!e.products) await load(e, focused());
    if (current(e) && e.products) setExpanded(show.hidden);
  }));
  $("case-export").addEventListener("click", onAction(() => exportProductText(getEditor().product)));
  $("case-bind").addEventListener("click", onAction(() => {
    const selected = getEditor().products.find(p => p.id === library.value);
    const id = focused().platformReview.product.productId;
    if (selected && confirm("确认将商品 ID " + id + " 绑定至“" + selected.name + "”？"))
      return save({ ...selected, productIds: [...selected.productIds, id] });
  }));
  $("case-create").addEventListener("click", onAction(() => {
    const id = focused().platformReview.product.productId;
    if (confirm("确认建立本店公共档案并绑定商品 ID " + id + "？"))
      return save({ name: $("case-name").value, details: $("case-details").value, productIds: [id] });
  }));
  merge.addEventListener("change", () => {
    $("case-merge-fields").hidden = !merge.checked;
    $("case-diff").hidden = true;
  });
  extra.addEventListener("input", () => { $("case-diff").hidden = true; });
  $("case-preview").addEventListener("click", onAction(() => {
    const e = getEditor();
    if (!extra.value.trim()) throw new Error("请填写新增商品事实。");
    e.preview = { product: e.product, addition: extra.value.trim() };
    $("case-old").textContent = e.product.details;
    $("case-added").textContent = e.preview.addition;
    $("case-diff").hidden = false;
  }));
  $("case-apply").addEventListener("click", onAction(() => {
    const e = getEditor(), preview = e.preview;
    if (!merge.checked || !preview || preview.product !== e.product || preview.addition !== extra.value.trim())
      throw new Error("资料已变化，请重新预览。");
    return save({ ...e.product, details: e.product.details + "\n\n" + preview.addition });
  }));
  return { load, reset };
}
