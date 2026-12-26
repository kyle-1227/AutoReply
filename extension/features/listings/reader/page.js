/** Injected in the isolated world. Passive reads never click, change filters or expand rows.
 * Only our separate scan tab may use the three read-only navigation commands. */
export function readListingPage(shop, command = {}) {
  const origin = "https://seller-" + shop.market.toLowerCase() + ".tiktok.com";
  const path = location.pathname.replace(/\/$/, "");
  const many = (el, selector) => [...(el?.querySelectorAll(selector) || [])];
  const text = el => (el?.innerText ?? el?.textContent ?? "").trim();
  const visible = el => !!el?.getClientRects().length;
  const clean = s => s.replace(/[\s*:：]/g, "");
  const val = el => (el?.value ?? text(el)).trim();
  const lines = el => text(el).split(/\n+/).map(s => s.trim()).filter(Boolean);
  const fail = error => ({ error });
  let seller;
  try { seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}").seller_base_info?.seller; } catch {}
  const region = new URL(location.href).searchParams.get("shop_region");
  if (location.origin !== origin || seller?.seller_id !== shop.shopId || seller?.region_code !== shop.market ||
      (region && region !== shop.market) || (command.path && path !== command.path)) return fail("页面或店铺身份发生变化");
  if (many(document, 'iframe[src*="captcha"],[id*="captcha"],[class*="captcha"],[role="dialog"]').some(visible))
    return fail("请先处理后台验证或弹窗");
  const key = JSON.stringify([shop.platform, shop.market, shop.shopId]);
  const idOf = str => {
    const ids = [...str.matchAll(/(?:^|\s)(?:(?:商品|Product)\s*)?ID\s*[:：]\s*(\d{1,50})(?!\d)/gi)]
      .filter(m => !/SKU\s*$/i.test(str.slice(0, m.index)));
    return ids.length === 1 ? ids[0][1] : undefined;
  };
  const number = str => /^\d{1,9}$/.test(str?.replace(/,/g, "")) ? Number(str.replace(/,/g, "")) : null;
  const money = str => {
    const m = /^(?:(RM|MYR|S\$|SGD)\s*)?(\d+(?:,\d{3})*(?:\.\d{1,2})?)$/.exec(str || "");
    return m && (!m[1] || (shop.market === "MY") === /^RM|MYR/.test(m[1])) ? m[2].replace(/,/g, "") : null;
  };
  const picture = img => {
    try {
      const url = new URL(img.currentSrc || img.src);
      if (url.protocol === "https:" && !url.username && !url.password) return url.href;
    } catch {}
  };
  const status = el => lines(el).find(s => /^(在售|已下架|异常下架|审核中|待审核|已提交审核|审核失败|需要关注|违规限制|草稿|已删除|已冻结|已售罄)$/.test(s));
  const cells = tr => [...tr.cells];
  const labelFor = table => many(table, "thead th").map(th => clean(text(th)));
  function skuFromRow(tr, headings, pos, edit) {
    const parts = cells(tr);
    const cell = regex => parts[headings.findIndex(s => regex.test(s))];
    const field = regex => { const c = cell(regex); return val(c?.querySelector("input") || c); };
    const listing = tr.matches('tr[class*="_skuRow_"]') && parts.length === 8;
    const spec = listing ? parts[2] : cell(/^(规格|规格名称|变体|Spesifikasi|Variation|SKU)$/i) || parts[0];
    const name = lines(spec)[0] || "";
    const sellerCode = field(/^商家SKU$/i) || /商家\s*SKU\s*[:：]?\s*([^\n]+)/i.exec(text(spec))?.[1]?.trim() || "";
    const skuId = tr.dataset.skuId || /SKU\s*ID\s*[:：]?\s*(\d{1,50})(?!\d)/i.exec(text(tr))?.[1];
    const warehouse = field(/^仓库$/) || tr.dataset.warehouse;
    const price = money(listing ? val(parts[6].querySelector("input")) : field(/^(零售价|零售价\(RM\)|Retailprice)$/i));
    const stock = number(listing ? val(parts[5].querySelector("input")) : field(/^(库存|可用|可售库存|Stock)$/i));
    const basis = headings.some(h => /^(可用|可售库存)$/.test(h)) || tr.dataset.basis === "available" ? "available" : "展示库存";
    const sku = { id: skuId || JSON.stringify([sellerCode, name, warehouse || "", pos]), skuId, name, seller: sellerCode, position: pos,
      fullSpec: !!name && !name.includes("…"), stock, basis, warehouse, price, retail: price != null,
      currency: shop.market === "MY" ? "MYR" : "SGD", promo: money(field(/^促销价$/)), total: number(field(/^总库存$/)),
      locked: number(field(/^已锁定$/)), low: /低库存/.test(text(tr)), severe: /严重价格异常/.test(text(tr)) };
    if (edit) {
      const candidates = [...new Set(many(tr, "input[id^=skus]").map(input => /^skus(\d{1,50})$/.exec(input.id)?.[1]).filter(Boolean))];
      if (!skuId && candidates.length === 1 && shop.market === "MY") {
        sku.skuId = sku.id = candidates[0];
        sku.identitySource = "edit";
      }
      for (const [k, label] of Object.entries({ weight: "重量", length: "长度", width: "宽度", height: "高度" }))
        sku[k] = field(new RegExp("^(包裹)?" + label));
    }
    return sku;
  }
  function highlight(node) {
    if (!node) return false;
    node.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const cells = node.cells?.length ? [...node.cells] : [node];
    for (const cell of cells) {
      const lit = { boxShadow: "inset 0 3px #168060, inset 0 -3px #168060", backgroundColor: "#d9f7e8" };
      cell.animate?.([lit, { ...lit, offset: .72 }, { boxShadow: "none", backgroundColor: "transparent" }], { duration: 8500 });
    }
    return true;
  }
  const tables = many(document, "table").filter(visible);
  const edit = /^\/product\/edit\/(\d{1,50})$/.exec(path);
  if (edit || path === "/product/create") {
    const controls = many(document, "input:not([type=hidden]),textarea,[contenteditable=true],[role=combobox]").filter(visible);
    const formLabel = el => many(el.closest("[data-b-form-item]"), "span").map(text)
      .find(t => /^(商品名称|商品描述|描述|类目|品牌|包裹重量|长度|宽度|高度)$/.test(t));
    const label = el => formLabel(el) || text(el.closest("[data-b-form-item]")?.querySelector('[class*="_formLabel_"]')) || el.getAttribute("aria-label") || text(el.labels?.[0]) ||
      text(el.closest('[class*="form-item"],[data-tid="m4b_form_item"]')?.querySelector('label,[class*="label"]')) || el.placeholder || "";
    const find = re => controls.find(el => re.test(clean(label(el))));
    const titleControl = find(/^(商品名称|商品标题|Productname|请输入商品名称)$/i);
    const category = val(document.querySelector("#product-cascader-select-view") || find(/^类目$/));
    const body = document.querySelector('.syl-editor [contenteditable="true"],.syl-editor[contenteditable="true"]') ||
      find(/^(商品描述|描述)$/) || (many(document, '[contenteditable="true"]').filter(visible).length === 1 ?
      many(document, '[contenteditable="true"]').find(visible) : null);
    const table = tables.find(t => labelFor(t).some(s => /^零售价/.test(s)) && labelFor(t).includes("库存"));
    const skus = many(table, "tbody tr").filter(tr => visible(tr) && tr.querySelector("input")).map((tr, i) => skuFromRow(tr, labelFor(table), i, true));
    const logistics = {};
    for (const [k, name] of Object.entries({weight:"包裹重量", length:"长度", width:"宽度", height:"高度"})) {
      const ctrl = find(new RegExp("^" + name + "$"));
      if (ctrl && !ctrl.closest("table")) logistics[k] = val(ctrl);
    }
    const fields = [];
    const attrScope = '[data-section=attributes],[class*="attribute"],[id*="attribute"],div.p-16.rounded-8.bg-neutral-surface-2 [data-b-form-item]';
    // Seller Center collapses optional category attributes. The labels and
    // selected values remain in the form even when the group has no layout.
    const containers = many(document, "div.p-16.rounded-8.bg-neutral-surface-2 [data-b-form-item]");
    const content = el => el?.textContent?.trim() || "";
    for (const entry of [...containers, ...controls.filter(el => el.closest(attrScope) && !containers.includes(el.closest("[data-b-form-item]")))]) {
      const container = entry.closest("[data-b-form-item]");
      const el = entry === container ? container.querySelector('input:not([type=hidden],[type=password],[type=file]),textarea,select,[role=combobox]') : entry;
      const marker = container?.querySelector('[class*="_formLabel_"]');
      const labelText = (content(marker) || (el && label(el)) || "").replace("*", "").trim();
      if (entry.closest("table") || !labelText || fields.some(f => f.label === labelText) ||
         /^(商品名称|类目|品牌|商品描述|描述|包裹重量|长度|宽度|高度)$/.test(labelText)) continue;
      const options = many(container, '[class*="select-view-value"],[class*="select-selection-item"],[aria-selected=true]')
        .filter(node => !node.closest('[class*="placeholder" i],[role=listbox]') && !node.querySelector('[class*="placeholder" i]'))
        .map(content).filter(s => s && !/^(请选择|请输入|Please select|Select)$/i.test(s));
      const inputValue = el && !el.matches('input[type=search],input[type=hidden],input[type=password],input[type=file],[role=combobox]') ?
        (el.value || "").trim() : "";
      const value = options.length ? [...new Set(options)].join("、") : inputValue;
      fields.push({ label: labelText, value, required: !!el?.required ||
        el?.getAttribute("aria-required") === "true" || content(marker).includes("*") || !!container?.querySelector('[class*="required"]') });
    }
    const images = many(document, '[data-section=images] img,[class*="product-image"] img,[class*="image-upload"] img,[class*="_commonImage_"] img').filter(visible).map(picture).filter(Boolean);
    const template = { category, fields: fields.map(({ label, required }) => ({ label, required })), maxTitle: titleControl?.maxLength > 0 ? titleControl.maxLength : 255 };
    if (!edit) {
      if (!titleControl || !document.querySelector("#product-cascader-select-view") && !find(/^类目$/))
        return fail("等待新建页的商品名称和类目控件加载");
      return { kind: "create", template, rows: [] };
    }
    if (!titleControl || !val(titleControl)) return fail("暂未核实商品名称，等待编辑表单加载");
    return { kind: "edit", template, rows: [{ shop: key, id: edit[1], title: val(titleControl), category, brand: val(find(/^品牌$/)),
      status: status(document.querySelector("main") || document.body), description: val(body), detail: true,
      attributes: fields.length ? Object.fromEntries(fields.map(f => [f.label, f.value])) : undefined, images: images.length ? images : undefined,
      imageIds: many(document, "[data-section=images] [data-image-id]").map(el => el.dataset.imageId),
      logistics: Object.keys(logistics).length ? logistics : undefined,
      image: images[0], skus, count: skus.length || undefined, complete: skus.length > 0, video: !!document.querySelector("video") }] };
  }
  if (path === "/product/stock") {
    const targetRows = [];
    const rows = new Map(), inventory = [];
    const stockLabels = tables.map(labelFor).find(l => l.includes("可用") && l.includes("总库存") && l.includes("已锁定"));
    for (const t of tables.filter(t => labelFor(t).includes("可用") || (!labelFor(t).length && stockLabels && t.querySelector("tr.core-table-tr")))) {
      const labels = labelFor(t).length ? labelFor(t) : stockLabels;
      for (const tr of many(t, "tbody tr").filter(visible)) {
        const id = tr.dataset.productId || /商品\s*ID[:：]\s*(\d{1,50})/.exec(text(tr))?.[1];
        const item = skuFromRow(tr, labels, inventory.length);
        if (command.focusSku && item.skuId === command.focusSku && (!command.warehouse || command.warehouse === item.warehouse)) targetRows.push(tr);
        if (!id) {
          if (item.skuId && [item.stock, item.total, item.locked].every(n => n != null)) {
            const { skuId, stock, total, locked, warehouse } = item;
            inventory.push({ skuId, stock, total, locked, warehouse, low: item.low });
          }
          continue;
        }
        const row = rows.get(id) || { shop: key, id, title: lines(tr.cells[0])[0], skus: [], complete: false };
        if (item.skuId && item.stock != null) inventory.push({ productId: id, skuId: item.skuId, stock: item.stock,
          warehouse: item.warehouse, total: item.total, locked: item.locked, low: item.low });
        row.skus.push(item);
        rows.set(id, row);
      }
    }
    if (!rows.size && !inventory.length) return fail("库存表尚未加载或缺少规格编号，请在管理商品页补读");
    const pager = document.querySelector('.p-pagination,[data-tid="m4b_pagination"],.core-pagination,.arco-pagination');
    const page = number(text(pager?.querySelector('[aria-current=true],[aria-current=page],.p-pagination-item-active,.core-pagination-item-active,.arco-pagination-item-active'))) || 1;
    const next = pager?.querySelector('.p-pagination-item-next,.core-pagination-item-next,.arco-pagination-item-next,[aria-label="下一页"]');
    const hasNext = !!next && !next.disabled && next.getAttribute("aria-disabled") !== "true" && !/disabled/.test(next.className);
    if (command.go === "next") {
      if (!hasNext || command.page !== page) return fail("库存分页已改变");
      next.click();
      return { navigating: true };
    }
    return { kind: "stock", inventory, rows: [...rows.values()], page, hasNext, focused: targetRows.length === 1 && highlight(targetRows[0]) };
  }
  if (path !== "/product/manage") return fail("当前页不支持商品读取");
  const tabs = many(document, '[role="tab"]').filter(visible);
  const all = tabs.find(el => /^(全部(商品)?|所有商品|All(?: products)?|Semua(?: produk)?)(\s*\(?\d+\)?)?$/i.test(text(el)));
  const target = command.scope === "live" ? tabs.find(el => /^(在售|Live)(\s*\(?\d+\)?)?$/i.test(text(el))) : all;
  const selected = target?.getAttribute("aria-selected") === "true";
  if (command.go === "all") {
    if (!target) return fail("未识别目标商品页签");
    if (!selected) target.click();
    return { navigating: !selected };
  }
  const pager = document.querySelector('.p-pagination,[data-tid="m4b_pagination"],.core-pagination,.arco-pagination');
  const page = number(text(pager?.querySelector('li.p-pagination-item-active,[aria-current="true"],[aria-current="page"],.core-pagination-item-active,.arco-pagination-item-active'))) || 1;
  const totalText = text(pager?.parentElement) || text(document.body);
  const total = number(/(?:总行数|共|Total)\s*[:：]?\s*([\d,]+)/i.exec(totalText)?.[1]);
  const next = pager?.querySelector('.p-pagination-item-next,.core-pagination-item-next,.arco-pagination-item-next,[aria-label="下一页"]');
  const hasNext = !!next && !next.disabled && next.getAttribute("aria-disabled") !== "true" && !/disabled/.test(next.className);
  if (command.go && (!selected || page !== command.page)) return fail("分页或全部商品页签已改变");
  if (command.go === "next") {
    if (!hasNext) return fail("未识别下一页");
    next.click();
    return { navigating: true };
  }
  const rows = [], ids = new Set(), checkedIds = [], focus = [];
  const trs = many(document, "tbody tr").filter(visible);
  const placeholders = trs.filter(tr => tr.matches("tr.p-table-tr:not(.p-table-expand-content)") &&
    tr.cells.length === 1 && tr.cells[0].tagName === "TD" && !tr.closest('tr.p-table-expand-content'));
  if (command.go === "reveal" && placeholders.length) {
    placeholders[0].scrollIntoView({ block: "center", behavior: "instant" });
    return { navigating: true };
  }
  for (const tr of trs) {
    const parts = cells(tr), first = parts.find(c => idOf(text(c)) && !c.querySelector("table"));
    const id = idOf(text(first));
    if (!id || tr.closest("tr.p-table-expand-content") || tr.parentElement.closest("tr")) continue;
    if (ids.has(id)) return fail("商品编号重复，请刷新页面");
    const link = tr.querySelector('a[href*="/product/edit/"]');
    if (link && (link.origin !== origin || !new RegExp("^/product/edit/" + id + "/?$").test(link.pathname))) return fail("编辑入口与商品编号不符");
    const start = parts.indexOf(first);
    const [info, performance, state, inventory, retail] = parts.slice(start);
    const title = text(info).split(/(?:商品\s*)?\bID\s*[:：]/i)[0].trim();
    if (!title || !inventory || !retail) continue;
    // Limit selection to the leading cells. A checked setting or nested SKU
    // control later in the row does not mean the product was selected.
    const checks = parts.slice(0, start + 1).flatMap(cell => many(cell, 'input[type=checkbox], [role=checkbox]'))
      .filter(c => c.closest("tr") === tr && !c.querySelector('input[type=checkbox]'));
    const check = checks[0];
    if ((checks.length === 1 && !check.disabled && !check.indeterminate &&
        !check.closest('[aria-disabled="true"],[aria-checked="mixed"]') &&
        (check.checked || check.getAttribute("aria-checked") === "true")) ||
        (!checks.length && tr.getAttribute("aria-selected") === "true")) checkedIds.push(id);
    const nextRow = tr.nextElementSibling;
    const container = nextRow?.matches("tr.p-table-expand-content") ? nextRow : tr;
    if (command.go === "expand" && command.id === id) {
      const btn = many(container, 'div[class*="_toggle_"],button,a,span').find(el => visible(el) && /^展开/.test(text(el)));
      if (btn) btn.click();
      return { navigating: !!btn };
    }
    const nested = nextRow?.matches("tr.p-table-expand-content") && nextRow.querySelector("table");
    const slots = nested ? many(nested, "tbody tr").filter(visible) : [];
    const skus = slots.map((s, i) => s.cells.length > 1 && s.querySelector("input") ? skuFromRow(s, labelFor(nested), i) : null).filter(Boolean);
    const count = number(/(\d+)\s*(?:个)?\s*(?:库存单位|SKU)/i.exec(text(container) + " " + text(tr))?.[1]);
    if (command.go === "revealSku" && command.id === id) {
      const slot = slots[command.index] || slots.at(-1) || container;
      slot.scrollIntoView({ block: "center", behavior: "instant" });
      return { navigating: true };
    }
    if (command.focusId === id) {
      if (!command.spec) focus.push(tr);
      else {
        const wanted = command.spec;
        for (const sku of skus) {
          const same = sku.skuId && wanted.skuId ? sku.skuId === wanted.skuId :
            wanted.seller && wanted.fullSpec && sku.fullSpec && sku.seller === wanted.seller && sku.name === wanted.name;
          if (same && (!wanted.warehouse || !sku.warehouse || wanted.warehouse === sku.warehouse)) focus.push(slots[sku.position]);
        }
      }
    }
    const discount = /已使用折扣|促销价/.test(text(tr));
    const stat = text(performance);
    const price = money(lines(retail)[0]);
    const data = { shop: key, id, title, image: picture(info.querySelector("img")), status: status(state),
      statusTime: lines(state).slice(1).join(" "), count, stockLabel: text(inventory), priceLabel: text(retail), discount,
      sales: /(?:售出|已售)[:：]?\s*([\d,]+)/.exec(stat)?.[1] || lines(performance)[0], views: /(?:浏览次数|浏览量|浏览)[:：]?\s*([\d,]+)/.exec(stat)?.[1],
      revenue: /销售额[:：]?\s*([^\n]+)/.exec(stat)?.[1], canEdit: !!link, skus, complete: !!skus.length && skus.length === count };
    if (!discount && price) data.displayPrice = price;
    ids.add(id); rows.push(data);
  }
  const empty = !rows.length && !hasNext && !placeholders.length && /暂无商品|未找到商品|No products/i.test(text(document.body));
  if (!rows.length && !empty) return fail("商品表格正在加载或结构已变化");
  return { kind: "list", rows, checkedIds, focused: focus.length === 1 && highlight(focus[0]), page, total: empty && total == null ? 0 : total, hasNext, selected, pending: placeholders.length,
    problem: placeholders.length ? "部分商品尚未加载" : "", tab: text(tabs.find(t => t.getAttribute("aria-selected") === "true")) };
}
