import { exportProductText } from "./export.js";
import { $, element, icon, labelButton, downloadJson } from "../../shared/ui/ui.js";
import { createQueue } from "../../shared/utils/queue.js";
import { CATEGORIES, CATEGORY_SOURCE_NAMES, categoryName, resolveCategory } from "./categories.js";
import { initializeProductLinkPicker } from "./product-link-picker.js";
import { initializeMatchLinks } from "./match-links-panel.js";

export function initializeProducts({ notify, captureContext, initialDraft = {}, renderSourceTitle, showPage, finishLinked }) {
  const form = $("product-form"), enqueueDraft = createQueue();
  let products = [], editingId = null, editingVersion = 0, busy = false, refreshing = false, locked = true, shop = null;
  let draftWrites = Promise.resolve(), refreshId = 0, operationId = 0;
  let refreshPromise = null, refreshAgain = false, contextLocked = null;
  let selectedCategories = [], revision = 0, categoryRevision = null, categoryOptionsKey = null;
  const fields = { name: "product-name", categoryId: "product-category", aliases: "product-aliases", skuNotes: "product-notes", details: "product-details", productIds: "product-platform-id" };
  const search = $("product-search");
  let previewId = null, editorRevision = 0, listScroll = 0;
  const selectedProduct = () => products.find(item => item.id === (previewId || editingId));
  const asText = value => Array.isArray(value) ? value.join("\n") : value || "";
  const currentProductIds = () => new Set($("product-platform-id").value.split(/[\n,，]/).map(id => id.trim()).filter(Boolean));
  const matchLinks = initializeMatchLinks({
    create(link) {
      if (busy || refreshing || locked || hasChanges()) return notify("请先保存当前资料草稿");
      openEditor(null);
      $("product-name").value = link.title;
      $("product-platform-id").value = link.productId;
      saveDraft();
    },
    captureContext,
    getCatalog: () => ({ shop, products, revision, editable: Boolean(shop) && !locked && !busy && !refreshing }),
    async save(payload, scope) {
      await persist("BIND_MATCHES", payload, scope);
      notify(`已保存 ${payload.assignments.length} 个商品链接关联。`);
    }
  });
  const linkPicker = initializeProductLinkPicker({
    captureContext,
    getProducts: () => products,
    getForm: () => ({ editingId, shop, ids: currentProductIds(), editable: Boolean(shop) && !busy && !refreshing && !locked }),
    applyIds(ids) {
      $("product-platform-id").value = [...new Set([...currentProductIds(), ...ids])].join("\n");
      saveDraft();
      notify(`已填入 ${ids.length} 个商品 ID，保存资料后生效。`);
    },
  });
  function values() { return Object.fromEntries(Object.entries(fields).map(([key, id]) => [key, $(id).value])); }
  function hasChanges() {
    const product = products.find(item => item.id === editingId);
    return Object.entries(values()).some(([field, value]) => value !== asText(product?.[field]));
  }
  function updateResume() {
    $("resume-product").hidden = !hasChanges();
    $("resume-product").title = $("product-name").value || "未命名草稿";
  }
  function saveDraft() {
    updateResume();
    const scope = captureContext(), payload = { ...values(), editingId, editingVersion };
    draftWrites = enqueueDraft(() => scope.request("COMMAND", { command: "PRODUCT_DRAFT", payload }));
    draftWrites.catch(() => { if (scope.isCurrent()) showError("草稿保存失败，请重试。"); });
  }
  function showError(message = "") {
    $("product-error").textContent = message;
    $("product-error").hidden = !message;
    if (message && !$("view-products").hidden) $("product-error").scrollIntoView({ block: "nearest" });
  }
  function failed(error) { if (!error.stalePage) showError(error.message); }
  function controls() {
    $("refresh-products").disabled = busy || refreshing;
    labelButton($("refresh-products"), "refresh", refreshing ? "刷新中…" : "刷新");
    $("refresh-products").setAttribute("aria-busy", String(refreshing));
    $("open-categories").disabled = busy || refreshing || !shop;
    $("categories-back").disabled = $("products-back").disabled = busy;
    $("new-product").disabled = busy || refreshing || locked || !shop;
    $("match-product-links").disabled = busy || refreshing || locked || !shop;
    $("catalog-more").disabled = busy || refreshing || locked || !shop;
    $("resume-product").disabled = busy || refreshing || !shop;
    $("product-more").hidden = !selectedProduct() || locked;
    $("delete-product").hidden = !!previewId;
    $("delete-product").disabled = busy || refreshing || locked;
    $("export-product").disabled = busy || refreshing || locked;
    for (const button of $("product-list").querySelectorAll("button")) button.disabled = busy || refreshing;
    $("product-backup").disabled = busy || locked || !shop;
    for (const node of document.querySelectorAll("#product-form input, #product-form textarea, #product-form select, #product-form button, #legacy-products button, #category-form input, #category-form button")) node.disabled = busy || locked;
    $("skip-categories").disabled = busy;
    for (const node of $("product-transfer").querySelectorAll("button")) node.disabled = busy || locked || !shop;
    linkPicker.updateControls();
  }
  function categoryPreview() {
    const used = resolveCategory({ categoryId: $("product-category").value }, selectedCategories);
    $("product-category").title = `使用规则：${categoryName(used.id)}（${CATEGORY_SOURCE_NAMES[used.source]}）`;
  }
  function renderCategorySelect() {
    const key = JSON.stringify(selectedCategories), select = $("product-category"), value = select.value;
    if (key !== categoryOptionsKey) {
      categoryOptionsKey = key;
      const defaultOption = element("option", "", "未指定（按店铺规则）"); defaultOption.value = "";
      const options = [defaultOption];
      for (const preferred of [true, false]) {
        const items = CATEGORIES.filter(item => selectedCategories.includes(item.id) === preferred);
        if (!items.length) continue;
        const group = element("optgroup"); group.label = preferred ? "店铺已选" : "其他类目";
        group.append(...items.map(item => { const option = element("option", "", item.name); option.value = item.id; return option; }));
        options.push(group);
      }
      select.replaceChildren(...options); select.value = value;
    }
    categoryPreview();
  }
  function restoreDraft(draft = {}) {
    matchLinks.close();
    linkPicker.close();
    editorRevision++;
    editingId = draft.editingId || null; editingVersion = draft.editingVersion || 0;
    for (const [key, id] of Object.entries(fields)) $(id).value = asText(draft[key]);
    categoryPreview();
    $("save-product").textContent = editingId ? "保存修改" : "保存商品资料";
    $("reset-product").textContent = editingId ? "取消编辑" : "清空表单";
    updateResume();
    showError();
  }

  function renderList() {
    const normalize = value => value.normalize("NFKC").toLowerCase().trim();
    const term = normalize(search.value);
    const matches = products.filter(item => !term || [item.name, ...item.aliases, ...item.productIds].some(value => normalize(value).includes(term)));
    $("products-empty").textContent = term ? "没有匹配的商品" : "暂无商品资料";
    $("products-empty").hidden = matches.length > 0;
    $("product-list").replaceChildren(...matches.map(product => {
      const row = element("button", "product-row");
      row.type = "button";
      row.dataset.id = product.id;
      row.disabled = busy || refreshing;
      const copy = element("span", "product-copy");
      const info = element("span", "product-meta");
      const count = product.productIds.length;
      info.append(element("span", "", categoryName(resolveCategory(product, selectedCategories).id)),
        element("span", count ? "bound" : "", count ? `已绑定 ${count} 个 ID` : "未绑定 ID"));
      copy.append(element("strong", "", product.name), info);
      row.append(copy, icon("right"));
      return row;
    }));
  }

  // A locked catalog remains browsable without loading saved material into the draft.
  function renderPreview(product) {
    $("products-title").textContent = product.name;
    const rows = [
      ["主要类目", categoryName(resolveCategory(product, selectedCategories).id)],
      ["名称与别名", product.aliases], ["规格说明", product.skuNotes],
      ["商品 ID", product.productIds], ["商品公共资料", product.details],
    ];
    $("product-readonly").replaceChildren(...rows.flatMap(([label, value]) => [element("dt", "", label), element("dd", "", asText(value) || "未设置")]));
  }

  function shopLabel() {
    if (!shop) return "";
    try {
      const [platform, market, shopId] = JSON.parse(shop);
      return platform === "tiktok_shop" && market && shopId ? `${market} · 店铺 ${shopId}` : "";
    } catch { return ""; }
  }

  function showList() {
    previewId = null;
    $("product-readonly").replaceChildren();
    editorRevision++;
    $("product-editor").hidden = true;
    if ($("product-actions").matches(":popover-open")) $("product-actions").hidePopover();
    $("catalog-list").hidden = false;
    updateResume();
    if (!$("view-products").hidden) $("main-content").scrollTop = listScroll;
  }

  function openEditor(product, resume = false) {
    if (busy || refreshing || !shop || (locked && !product && !resume)) return;
    listScroll = $("main-content").scrollTop;
    previewId = locked && product ? product.id : null;
    if (previewId) renderPreview(product);
    else {
      const sameDraft = product && product.id === editingId && hasChanges();
      if (!resume && !sameDraft) {
        const discard = hasChanges();
        if (discard && !confirm("切换商品将丢弃尚未保存的修改，确认继续？")) return;
        restoreDraft(product ? { ...product, editingId: product.id, editingVersion: product.version } : {});
        if (discard) saveDraft();
      }
      $("products-title").textContent = editingId ? "编辑商品资料" : "新增商品资料";
    }
    $("catalog-list").hidden = true;
    $("product-editor").hidden = false;
    $("product-readonly").hidden = !previewId;
    form.hidden = !!previewId;
    controls();
    $("main-content").scrollTop = 0;
    $(locked ? "products-back" : "product-name").focus({ preventScroll: true });
  }

  function render() {
    renderCategorySelect();
    $("shop-category-summary").textContent = selectedCategories.length;
    $("shop-category-summary").title = selectedCategories.map(categoryName).join("、") || "未设置时使用全品类基础规则";
    $("product-count").textContent = products.length;
    renderList();
    if (previewId) {
      const product = selectedProduct();
      if (product) renderPreview(product);
      else showList();
    }
    updateResume();
    controls();
    linkPicker.render();
  }
  function applyCatalog(data) {
    if (shop && shop !== data.shop) {
      search.value = "";
      listScroll = 0;
      restoreDraft();
      showList();
    }
    shop = data.shop; products = data.products; locked = !!(contextLocked || data.locked);
    renderSourceTitle();
    selectedCategories = data.categoryIds || []; revision = data.revision || 0;
    $("products-status").textContent = data.message || (locked ? "任务运行中，商品资料仅可查看" : "");
    render();
    $("legacy-products").replaceChildren(...(data.legacyProducts || []).map(item => {
      const button = element("button", "button secondary", `导入旧资料：${item.name}`);
      button.type = "button"; button.disabled = locked || busy;
      button.addEventListener("click", async () => {
        try { await persist("IMPORT_LEGACY_PRODUCT", { id: item.id }); }
        catch (error) { failed(error); }
      });
      return button;
    }));
  }
  function refresh(scope = captureContext(), invalidated = false) {
    if (refreshPromise) { refreshAgain ||= invalidated; return refreshPromise; }
    const expected = ++refreshId;
    refreshing = true; controls();
    const promise = (async () => {
      try {
        do {
          refreshAgain = false;
          const data = await scope.request("PRODUCTS", { action: "LIST" });
          if (expected !== refreshId) return;
          applyCatalog(data);
        } while (refreshAgain);
        return true;
      } catch (error) {
        if (expected !== refreshId || error.stalePage) return;
        locked = true; controls(); $("products-status").textContent = error.message;
      } finally {
        if (expected === refreshId) { refreshPromise = null; refreshing = false; controls(); }
      }
    })();
    return refreshPromise = promise;
  }
  async function persist(action, payload, scope = captureContext()) {
    const expected = ++operationId;
    const catalogRequest = ++refreshId;
    refreshPromise = null; refreshing = false;
    busy = true; controls();
    try {
      const data = await scope.request("PRODUCTS", { action, payload });
      scope.check();
      if (catalogRequest === refreshId) applyCatalog(data);
    }
    finally { if (expected === operationId) { busy = false; controls(); } }
  }
  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (busy || locked) return;
    try {
      await persist("SAVE", { ...values(), id: editingId, version: editingVersion });
      restoreDraft(); saveDraft(); showList(); await finishLinked(); notify("商品资料已保存。");
    } catch (error) { failed(error); }
  });
  $("reset-product").addEventListener("click", () => {
    if (hasChanges() && !confirm("放弃尚未保存的修改？")) return;
    const editing = Boolean(editingId);
    restoreDraft(); saveDraft();
    if (editing) { showList(); void finishLinked(); }
  });
  $("export-products").addEventListener("click", async () => {
    try {
      const { backup } = await captureContext().request("PRODUCTS", { action: "EXPORT" });
      downloadJson(backup, `AutoReply-${backup.source.shopId}-products.json`);
    } catch (error) { failed(error); }
  });
  $("import-products").addEventListener("click", () => $("product-backup").click());
  $("product-backup").addEventListener("change", async event => {
    const file = event.target.files[0]; event.target.value = "";
    if (!file || locked || busy) return;
    const scope = captureContext();
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("资料备份不能超过 10 MB。");
      let backup;
      try { backup = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer())); }
      catch { throw new Error("备份不是有效的 UTF-8 JSON 文件。"); }
      await persist("IMPORT_BACKUP", backup, scope);
      showError(); notify("本店资料已导入。");
    } catch (error) { failed(error); }
  });
  search.addEventListener("input", renderList);
  $("products-back").addEventListener("click", () => {
    showList();
    search.focus({ preventScroll: true });
    void finishLinked();
  });
  $("new-product").addEventListener("click", () => openEditor(null));
  $("resume-product").addEventListener("click", () => openEditor(null, true));
  $("product-list").addEventListener("click", event => {
    const button = event.target.closest("button[data-id]");
    const product = products.find(item => item.id === button?.dataset.id);
    if (product) openEditor(product);
  });
  $("export-product").addEventListener("click", () => {
    const product = selectedProduct();
    if (product) exportProductText(product);
  });
  $("delete-product").addEventListener("click", async () => {
    const product = selectedProduct();
    if (!product || locked || busy || previewId) return;
    if (!confirm(`删除“${product.name}”的资料和当前编辑草稿？`)) return;
    try {
      await persist("DELETE", { id: product.id, version: editingVersion });
      restoreDraft(); saveDraft(); showList(); await finishLinked();
    } catch (error) { failed(error); }
  });
  $("import-txt").addEventListener("click", () => $("product-file").click());
  // TXT is plain product material: its name supplies a default title, never hidden instructions.
  $("product-file").addEventListener("change", async event => {
    const file = event.target.files[0]; event.target.value = "";
    if (!file || locked || busy) return;
    const scope = captureContext();
    try {
      showError();
      if (!/\.txt$/i.test(file.name) || file.size > 400000) throw new Error("请选择不超过 400 KB 的 UTF-8 TXT 文件。");
      const target = editorRevision;
      const bytes = await file.arrayBuffer();
      scope.check();
      if (target !== editorRevision || locked || busy) return;
      let text;
      try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { throw new Error("文件编码无法识别，请另存为 UTF-8 TXT 后重新导入。"); }
      if (!text.trim()) throw new Error("资料文件为空。");
      $("product-details").value = text;
      if (!$("product-name").value.trim()) $("product-name").value = file.name.replace(/\.txt$/i, "");
      saveDraft();
    } catch (error) { failed(error); }
  });
  form.addEventListener("input", event => { if (event.target.type !== "file") saveDraft(); });
  $("product-category").addEventListener("change", categoryPreview);
  $("category-options").append(...CATEGORIES.map(item => {
    const label = element("label"), input = element("input"); input.type = "checkbox"; input.name = "category"; input.value = item.id;
    label.append(input, element("span", "", item.name)); return label;
  }));
  $("open-categories").addEventListener("click", async () => {
    if (busy || refreshing || !shop) return;
    try {
      const scope = captureContext(); await draftWrites;
      if (!await refresh(scope)) return;
      scope.check(); categoryRevision = revision;
      $("category-error").hidden = true;
      for (const input of $("category-options").querySelectorAll("input")) input.checked = selectedCategories.includes(input.value);
      showPage("categories");
    } catch (error) { failed(error); }
  });
  $("category-form").addEventListener("submit", async event => {
    event.preventDefault(); if (busy || locked || !shop) return;
    try {
      await persist("SAVE_CATEGORIES", { categoryIds: [...$("category-options").querySelectorAll("input:checked")].map(input => input.value), revision: categoryRevision });
      showPage("products"); notify("店铺类目已保存。");
    } catch (error) {
      if (!error.stalePage) { $("category-error").textContent = error.message; $("category-error").hidden = false; }
    }
  });
  for (const id of ["categories-back", "skip-categories"]) $(id).addEventListener("click", () => { if (!busy) showPage("products"); });
  $("refresh-products").addEventListener("click", async () => {
    if (busy || refreshing) return;
    try {
      if (await refresh()) notify(products.length ? "已刷新本店资料。" : "当前环境暂无本店资料；如其他电脑已保存，请先完成 BitBrowser 环境同步。");
    } catch (error) { failed(error); }
  });
  chrome.runtime.onMessage.addListener(message => {
    if (message.type === "PRODUCTS_CHANGED" && (!message.shops || message.shops.includes(shop)) &&
        (!$("view-products").hidden || !$("view-categories").hidden)) void refresh(captureContext(), true);
  });
  renderCategorySelect(); restoreDraft(initialDraft); controls();
  return {
    restoreDraft, refresh, shopLabel, flushDrafts: () => draftWrites,
    async matchSaved() { if (await refresh()) $("match-product-links").click(); },
    openList() { showList(); void refresh(); },
    async openLinked({ productId, documentId }, current) {
      if (!await refresh() || !current()) return;
      const product = products.find(p => documentId ? p.id === documentId : p.productIds.includes(productId));
      if (product) openEditor(product);
      else {
        search.value = productId || "";
        render();
        notify("未找到已绑定的档案，请核对商品 ID。");
      }
    },
    busy: () => busy,
    setLocked(value) {
      contextLocked = typeof value === "boolean" ? value : null;
      if (contextLocked === null || locked === contextLocked) return;
      locked = contextLocked; controls();
      if (shop) $("products-status").textContent = locked ? "任务运行中，商品资料仅可查看" : "";
    },
    setContext(draft = {}) {
      refreshId++; operationId++;
      refreshPromise = null; refreshAgain = false; contextLocked = null;
      products = []; shop = null; selectedCategories = []; revision = 0; categoryRevision = null; locked = true; busy = false; refreshing = false;
      renderCategorySelect();
      search.value = "";
      listScroll = 0;
      $("products-status").textContent = "正在识别当前店铺…";
      restoreDraft(draft); showList(); render();
      $("legacy-products").replaceChildren();
      if (!$("view-categories").hidden) showPage("products");
    },
    async prepareToClose() {
      if (busy) throw new Error("资料正在保存，请稍后挂起。");
      linkPicker.close();
      await draftWrites;
    },
  };
}
