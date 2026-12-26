/** The caller must verify release evidence and work-tab ownership before injection.
 * Only named controls on the seller form are writable. No imported selectors or code. */
export async function nativeForm(shop, plan) {
  const all = (root, selector) => [...root.querySelectorAll(selector)].filter(e => e.getClientRects().length);
  const text = el => (el?.innerText || el?.textContent || "").trim();
  const one = (els, name) => {
    if (els.length !== 1) throw Error("无法唯一识别" + name);
    return els[0];
  };
  function guard(allowedDialog) {
    let seller;
    try { seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info").textContent).seller_base_info.seller; } catch {}
    if (location.origin !== "https://seller-" + shop.market.toLowerCase() + ".tiktok.com" ||
        location.pathname !== plan.path || seller?.seller_id !== shop.shopId || seller?.region_code !== shop.market)
      throw Error("店铺或表单身份不一致");
    if (all(document, '[role=dialog],iframe[src*="captcha"],[id*="captcha"],[class*="captcha"],[aria-busy=true]').some(node => node !== allowedDialog))
      throw Error("请先处理页面验证、加载或弹窗");
  }
  const button = (scope, label) => one(all(scope, 'button,[role=button],[role=menuitem]').filter(el => text(el) === label &&
    !el.disabled && el.getAttribute("aria-disabled") !== "true"), label);
  const labelOf = e => ([...(e.closest("[data-b-form-item]")?.querySelectorAll("span") || [])].map(text)
    .find(t => /^(商品名称|商品描述|描述|类目|品牌|包裹重量|长度|宽度|高度)$/.test(t)) ||
    text(e.closest("[data-b-form-item]")?.querySelector('[class*="_formLabel_"]')) || e.getAttribute("aria-label") || text(e.labels?.[0]) ||
    text(e.closest('[class*="form-item"]')?.querySelector("label"))).replace(/[\s*:：]/g, "");
  const field = (label, scope = document) => one(all(scope, "input,textarea,select,[contenteditable=true]")
    .filter(el => labelOf(el) === label.replace(/\s/g, "") || label === "描述" && labelOf(el) === "商品描述"), label);
  const read = e => e.isContentEditable ? e.innerText : e.value;
  const wait = async probe => {
    for (let i = 0; i < 32; i++) {
      guard();
      if (probe()) return;
      await new Promise(resolve => setTimeout(resolve, 250));
    }
    throw Error("表单未按预期更新");
  };
  function set(el, value) {
    guard();
    if (el.disabled || el.readOnly || el.type === "checkbox" || el.type === "radio" || el.type === "file")
      throw Error("字段不可安全编辑");
    if (el.isContentEditable) {
      if (el.querySelector("img,video,a,table,ul,ol,strong,em,span")) throw Error("富文本描述需人工核对");
      el.textContent = value;
    } else {
      const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")?.set;
      if (!setter) throw Error("输入控件已变化");
      setter.call(el, String(value));
    }
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.blur();
    if (String(read(el)) !== String(value) || el.validity?.valid === false) throw Error("表单校验失败，请检查精度或允许范围");
  }
  function control(c) {
    const names = { stock: "库存", price: "零售价", title: "商品名称", description: "描述", seller: "商家SKU",
      brand: "品牌", weight: "包裹重量", length: "长度", height: "高度", width: "宽度" };
    const name = c.field.startsWith("attribute:") ? c.field.slice(10) : names[c.field];
    if (!name) throw Error("不支持的字段");
    if (!c.sku) return field(name);
    const row = one(all(document, "table tbody tr").filter(tr => {
      if (c.sku.single) return [...tr.closest("table").querySelectorAll("th")].some(th => text(th).includes("零售价"));
      if (c.sku.skuId) return tr.dataset.skuId === c.sku.skuId ||
        (shop.market === "MY" && [...tr.querySelectorAll('input[id^=skus]')].some(input => input.id === "skus" + c.sku.skuId));
      const values = [...tr.cells].map(cell => cell.querySelector("input")?.value || text(cell));
      return values.includes(c.sku.name) && (c.newSku || (values.includes(c.sku.seller) && tr.dataset.warehouse === c.sku.warehouse));
    }), "规格 " + c.sku.name);
    const headers = all(row.closest("table"), "thead th").map(th => text(th).replace(/[\s*:：]/g, ""));
    const column = headers.indexOf(name);
    if (column < 0 || headers.lastIndexOf(name) !== column || !row.cells[column]) throw Error("未核实" + name + "列");
    return one(all(row.cells[column], "input"), name);
  }
  const slots = () => all(document, '[data-section=images] [data-image-id]');
  async function upload(media) {
    const inputs = [...document.querySelectorAll('[data-section=images] input[type=file]')];
    const input = one(inputs, "图片上传入口");
    const previous = slots().length;
    const transfer = new DataTransfer();
    const bytes = Uint8Array.from(atob(media.content), c => c.charCodeAt(0));
    transfer.items.add(new File([bytes], media.name, { type: media.type }));
    guard();
    input.files = transfer.files;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await wait(() => slots().length === previous + 1 && slots().every(s => s.dataset.imageId &&
      s.querySelector("img")?.naturalWidth > 0 && !s.querySelector('[role=alert],[aria-busy=true]')));
    return slots().at(-1).dataset.imageId;
  }
  try {
    guard();
    if (plan.action === "list" || plan.action === "delist") {
      const row = one(all(document, "tbody tr").filter(tr =>
        tr.querySelector('a[href*="/product/edit/"]')?.pathname === "/product/edit/" + plan.id), "商品");
      if (![...row.cells].some(cell => text(cell).split("\n")[0].trim() === plan.status)) throw Error("上下架状态变化");
      const name = plan.action === "list" ? "上架" : "下架";
      if (!plan.submit) {
        const trigger = one(all(row, "svg.arco-icon-more"), "更多操作");
        trigger.dispatchEvent(new MouseEvent("click", { bubbles: true }));
        await wait(() => all(document, '[role=menuitem]').some(el => text(el) === name));
        return { ready: true };
      }
      const menu = one(all(document, '[role=menu]'), "商品菜单");
      const owner = menu.id && all(row, "[aria-controls],[aria-owns]").some(el =>
        [el.getAttribute("aria-controls"), el.getAttribute("aria-owns")].includes(menu.id));
      if (menu.dataset.productId !== plan.id && !row.contains(menu) && !owner) throw Error("菜单与商品无法精确对应");
      button(menu, name).click();
      await new Promise(resolve => setTimeout(resolve, 450));
      const dialogs = all(document, "[role=dialog]");
      if (dialogs.length) {
        const dialog = one(dialogs, "确认弹窗");
        guard(dialog);
        if (!text(dialog).includes(name) || !text(dialog).match(/\d{5,50}/g)?.includes(plan.id))
          throw Error("确认弹窗未明确商品和操作，请回查结果");
        one(all(dialog, 'button,[role=button]').filter(el => !el.disabled && el.getAttribute("aria-disabled") !== "true" &&
          ["确认" + name, "确认", "确定"].includes(text(el))), "确认操作").click();
      }
      return { id: plan.id };
    }
    if (plan.create && !plan.submit && !plan.continuation) {
      const category = document.querySelector("#product-cascader-select-view") || field("类目");
      if (category.tagName === "SELECT") {
        const option = one([...category.options].filter(o => !o.disabled && text(o) === plan.category), "商品类目");
        set(category, option.value);
      } else if (category.readOnly || category.closest('[role="combobox"]') || category.getAttribute("aria-controls")) {
        if (read(category) !== plan.category) {
          category.click();
          const owner = category.closest('[aria-controls],[aria-owns]');
          const menu = () => document.getElementById(owner?.getAttribute("aria-controls") || owner?.getAttribute("aria-owns") || "");
          await wait(() => menu()?.getClientRects().length);
          const options = all(menu(), '[role="option"],[role="treeitem"],[role="menuitem"]');
          const choice = one(options.filter(opt => text(opt) === plan.category && !opt.hasAttribute("aria-expanded") &&
            opt.getAttribute("aria-disabled") !== "true" && !opt.disabled), "完整商品类目");
          guard();
          choice.click();
        }
      } else {
        set(category, plan.category);
        await wait(() => category.dataset.categoryReady === "true");
      }
      if (plan.axes.length) {
        for (const [label, values] of plan.axes) {
          button(document, "添加变体").click();
          await wait(() => all(document, "[data-variant]").some(v => !read(field("变体名称", v))));
          const group = one(all(document, "[data-variant]").filter(v => !read(field("变体名称", v))), "变体");
          set(field("变体名称", group), label);
          for (let i = 0; i < values.length; i++) {
            if (i) button(group, "添加选项").click();
            set(all(group, "input").filter(e => labelOf(e) === "选项")[i], values[i]);
          }
        }
      }
    }
    if (plan.create) {
      const category = document.querySelector("#product-cascader-select-view") || field("类目");
      const selected = category.tagName === "SELECT" ? text(category.selectedOptions[0]) : read(category);
      if (selected !== plan.category) throw Error("类目已变化");
    }
    const expected = [];
    for (const c of plan.changes) {
      const input = control(c);
      if (!plan.submit && c.before != null && String(read(input)) !== String(c.before)) throw Error("原值变化，重新预览");
      expected.push([c, input]);
    }
    if (!plan.submit) for (const [change] of expected) set(control(change), change.after);
    let order = plan.order;
    if (!plan.submit && plan.images) {
      const current = slots();
      if (current.some(s => !s.dataset.imageId) || new Set(current.map(s => s.dataset.imageId)).size !== current.length)
        throw Error("原图身份待核实");
      const kept = plan.images.filter(img => typeof img === "string").map(url =>
        one(current.filter(slot => slot.querySelector("img")?.src === url), "原图片").dataset.imageId);
      const remove = current.filter(s => !kept.includes(s.dataset.imageId));
      const excess = Math.max(0, current.length + plan.images.length - kept.length - 9);
      if (excess >= current.length && current.length) throw Error("请保留至少一张原图，再分次替换");
      for (const slot of remove.slice(0, excess)) {
        guard();
        button(slot, "移除图片").click();
        await wait(() => !slots().some(s => s.dataset.imageId === slot.dataset.imageId));
      }
      order = [];
      for (const image of plan.images) {
        const id = typeof image === "string" ? one(current.filter(s => s.querySelector("img")?.src === image), "原图片").dataset.imageId :
          await upload(image);
        order.push(id);
      }
      for (const old of slots()) if (!order.includes(old.dataset.imageId)) {
        guard();
        button(old, "移除图片").click();
        await wait(() => !slots().some(s => s.dataset.imageId === old.dataset.imageId));
      }
      for (const [i, id] of order.entries()) {
        let pos = slots().findIndex(s => s.dataset.imageId === id);
        while (pos > i) {
          guard();
          button(slots()[pos], "前移").click();
          pos--;
          await wait(() => slots()[pos]?.dataset.imageId === id);
        }
      }
    }
    if (order && JSON.stringify(slots().map(s => s.dataset.imageId)) !== JSON.stringify(order)) throw Error("图片顺序待核实");
    for (const [change] of expected) if (String(read(control(change))) !== String(change.after)) throw Error("页面字段已改变");
    if (all(document, '[aria-invalid=true],input:invalid,textarea:invalid,select:invalid,[role=alert]').length)
      throw Error("请核对必填项、资质及其他后台限制");
    const target = plan.create && plan.action === "draft" ?
      one(all(document, 'button,[role=button]').filter(el => ["另存为草稿","保存为草稿","保存草稿"].includes(text(el)) &&
        !el.disabled && el.getAttribute("aria-disabled") !== "true"), "保存草稿") :
      button(document, plan.create ? "提交审核" : "更新");
    if (plan.create) {
      for (const el of all(document, '[aria-required="true"],[required]')) {
        if (el.disabled || el.type === "hidden") continue;
        if ((el.type === "checkbox" && !el.checked) || el.type !== "file" && !String(read(el) ?? text(el)).trim())
          throw Error("请核对后台动态必填字段");
      }
    }
    if (!plan.submit) return { ready: true, order };
    guard();
    target.click();
    if (!plan.create) return { id: plan.id };
    let id;
    await wait(() => {
      const candidates = all(document, "[data-published-product-id],[data-saved-draft-id]").map(el =>
        el.dataset.publishedProductId || el.dataset.savedDraftId);
      for (const notice of all(document, '[role="status"],[role="alert"]')) {
        if (!(plan.action === "draft" ? /草稿已保存|保存草稿成功/ : /已提交审核|提交审核成功/).test(text(notice))) continue;
        for (const link of all(notice, 'a[href*="/product/edit/"]')) {
          const id = /^\/product\/edit\/(\d{1,50})\/?$/.exec(link.pathname)?.[1];
          if (id && link.origin === location.origin) candidates.push(id);
        }
      }
      const direct = document.querySelector("[data-published-product-id]")?.dataset.publishedProductId;
      if (direct) candidates.push(direct);
      const ids = [...new Set(candidates.filter(value => /^\d{1,50}$/.test(value)))];
      if (ids.length === 1 && (!plan.continuation || ids[0] === plan.existingId)) id = ids[0];
      return id;
    });
    return { id };
  } catch (error) { return { error: error.message }; }
}
