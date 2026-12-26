import { $, element } from "../../shared/ui/ui.js";

export function initializeProductLinkPicker({ captureContext, getForm, getProducts, applyIds }) {
  const dialog = $("product-link-dialog"), list = $("product-link-list");
  let picker = null;

  function ownersById() {
    return new Map(getProducts().flatMap(product => product.productIds.map(id => [id, product])));
  }

  function selectedIds() {
    if (!picker?.links) return [];
    const { editingId, ids } = getForm(), owners = ownersById();
    return picker.links.filter(link => picker.selected.has(link.productId) && !ids.has(link.productId) &&
      (!owners.has(link.productId) || owners.get(link.productId).id === editingId)).map(link => link.productId);
  }

  function updateControls() {
    const { editable } = getForm(), status = $("product-link-status");
    $("recognize-product-ids").disabled = !editable;
    if (!picker) return;
    const count = selectedIds().length;
    $("refresh-product-links").disabled = !editable || Boolean(picker.requestId);
    $("apply-product-links").disabled = !editable || !count || Boolean(picker.requestId);
    $("apply-product-links").textContent = count ? `填入 ${count} 个 ID` : "填入所选 ID";
    status.classList.toggle("inline-error", Boolean(picker.error));
    status.textContent = picker.error || (picker.requestId ? "正在读取本店商品…" :
      `已读取 ${picker.links?.length || 0} 条商品链接，已选 ${count} 条。`);
  }

  function render() {
    updateControls();
    if (!picker) return;
    const links = picker.links || [];
    $("product-link-results").hidden = !links.length;
    const query = $("product-link-search").value.normalize("NFKC").trim().toLowerCase();
    const unbound = $("product-link-unbound").checked;
    const { editingId, ids } = getForm(), owners = ownersById();
    const matches = links.filter(link => (!unbound || (!owners.has(link.productId) && !ids.has(link.productId))) &&
      (!query || link.productId.includes(query) || link.title.normalize("NFKC").toLowerCase().includes(query)));
    $("product-link-empty").hidden = matches.length > 0;
    list.replaceChildren(...matches.map(link => {
      const owner = owners.get(link.productId);
      const inForm = ids.has(link.productId), assignedElsewhere = owner && owner.id !== editingId;
      const label = element("label", "product-link-option");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = link.productId;
      checkbox.checked = !assignedElsewhere && (inForm || picker.selected.has(link.productId));
      checkbox.disabled = Boolean(inForm || assignedElsewhere);
      label.dataset.assigned = String(checkbox.disabled);
      const thumbnail = element(link.imageUrl ? "img" : "span", "product-link-thumbnail");
      if (link.imageUrl) {
        thumbnail.alt = "";
        thumbnail.loading = "lazy";
        thumbnail.referrerPolicy = "no-referrer";
        thumbnail.src = link.imageUrl;
      }
      const copy = element("span", "product-link-copy");
      copy.append(element("span", "", link.title), element("code", "muted", link.productId),
        element("span", "muted", owner ? `已关联 · ${owner.name}` : inForm ? "已填入当前档案" : "未关联"));
      label.append(checkbox, thumbnail, copy);
      return label;
    }));
  }

  function dismiss() {
    const previous = picker;
    picker = null;
    if (previous?.requestId && previous.scope.isCurrent()) {
      void previous.scope.request("PRODUCTS", { action: "CANCEL_LINK_SCAN", payload: { id: previous.requestId } }).catch(() => {});
    }
  }

  async function scan(state) {
    if (state.requestId) return;
    state.requestId = crypto.randomUUID();
    state.links = null;
    state.error = "";
    state.selected.clear();
    render();
    try {
      const result = await state.scope.request("PRODUCTS", { action: "SCAN_LINKS", payload: { id: state.requestId, shop: state.shop } });
      if (picker !== state || !dialog.open) return;
      if (result.shop !== getForm().shop || result.shop !== state.shop) throw new Error("店铺已变化，请刷新产品资料后重新读取。");
      state.links = result.links;
    } catch (error) {
      if (picker === state && !error.stalePage) state.error = error.message;
    } finally {
      state.requestId = null;
      if (picker === state && dialog.open) render();
    }
  }

  $("recognize-product-ids").addEventListener("click", () => {
    const { editable, shop } = getForm();
    if (!editable || dialog.open) return;
    picker = { shop, scope: captureContext(), requestId: null, links: null, selected: new Set(), error: "" };
    $("product-link-search").value = "";
    $("product-link-unbound").checked = false;
    dialog.showModal();
    void scan(picker);
  });
  $("refresh-product-links").addEventListener("click", () => { if (picker && getForm().editable) void scan(picker); });
  dialog.addEventListener("close", () => { if (!dialog.open) dismiss(); });
  $("product-link-search").addEventListener("input", render);
  $("product-link-unbound").addEventListener("change", render);
  list.addEventListener("change", ({ target }) => {
    if (!picker || target.type !== "checkbox" || target.disabled) return;
    if (target.checked) picker.selected.add(target.value);
    else picker.selected.delete(target.value);
    updateControls();
  });
  $("apply-product-links").addEventListener("click", () => {
    if (!picker?.scope.isCurrent() || !getForm().editable || picker.shop !== getForm().shop) return;
    const ids = selectedIds();
    if (!ids.length) return;
    applyIds(ids);
    dialog.close();
    dismiss();
  });
  return {
    render, updateControls,
    close() { if (dialog.open) dialog.close(); dismiss(); },
  };
}
