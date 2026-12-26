import { $, element } from "../../shared/ui/ui.js";
import { recommendLinks } from "./link-matching.js";

export function initializeMatchLinks({ captureContext, getCatalog, save, create }) {
  const dialog = $("match-links-dialog"), list = $("match-links-list"), status = $("match-links-status");
  const apply = $("save-matched-links");
  let session;
  function update() {
    if (!session) return;
    const n = list.querySelectorAll("input:checked:not(:disabled)").length;
    apply.disabled = !n || !!session.saving || !!session.loading;
    apply.textContent = n ? `保存所选关联 · ${n}` : "保存所选关联";
  }
  function render(matches) {
    list.replaceChildren();
    for (const group of ["高可信匹配", "规格冲突", "候选待核对", "无匹配资料"]) {
      const section = matches.filter(m => m.group === group);
      if (!section.length) continue;
      list.append(element("strong", "", `${group} · ${section.length}`));
      for (const match of section) {
        const row = element("div", "product-link-option");
        const check = document.createElement("input");
        check.type = "checkbox";
        check.value = match.productId;
        check.setAttribute("aria-label", "关联 " + match.title);
        check.checked = !match.ambiguous;
        check.disabled = match.ambiguous;
        const copy = element("span", "product-link-copy");
        const select = document.createElement("select");
        select.setAttribute("aria-label", "选择本店档案");
        select.add(new Option("请选择已核实的资料", ""));
        for (const profile of getCatalog().products) {
          const candidate = match.candidates?.includes(profile.id);
          select.add(new Option((candidate ? "推荐 · " : "") + profile.name, profile.id));
        }
        select.value = match.ambiguous ? "" : match.profileId;
        select.onchange = () => {
          match.profileId = select.value;
          check.checked = !!select.value;
          check.disabled = !select.value;
          update();
        };
        copy.append(element("strong", "", match.title), element("code", "muted", match.productId), select);
        if (match.matchedName) copy.append(element("small", match.ambiguous ? "inline-error" : "muted",
          `${match.profileName} · 命中「${match.matchedName}」 ${Math.round(match.score * 100)}% ${match.reasons.join("、")}`));
        if (match.group === "无匹配资料") {
          const add = element("button", "button secondary", "新建本店资料");
          add.type = "button";
          add.onclick = () => {
            if (!session?.scope.isCurrent() || session.saving || getCatalog().shop !== session.shop) return;
            dialog.close(); end(); create(match);
          };
          copy.append(add);
        }
        row.append(check, copy);
        list.append(row);
      }
    }
    update();
  }
  function end() {
    const old = session;
    session = null;
    if (old?.loading && old.scope.isCurrent())
      void old.scope.request("PRODUCTS", { action: "CANCEL_LINK_SCAN", payload: { id: old.id } }).catch(() => {});
  }
  dialog.addEventListener("close", () => { if (!dialog.open) end(); });
  list.addEventListener("change", update);
  $("match-product-links").addEventListener("click", async () => {
    const catalog = getCatalog();
    if (!catalog.editable || dialog.open) return;
    const current = session = { scope: captureContext(), shop: catalog.shop, revision: catalog.revision,
      id: crypto.randomUUID(), loading: true };
    list.replaceChildren();
    status.textContent = "正在读取本店商品链接…";
    dialog.showModal();
    update();
    try {
      const loaded = await current.scope.request("LISTING", { key: current.shop, action: "load" });
      const cached = new Map(loaded.data.items.map(item => [item.id, item.value]));
      const scan = loaded.data.task, snapshotIds = scan.base || scan.ids || [];
      const complete = scan.state === "完成" && snapshotIds.length && snapshotIds.every(id => cached.has(id)) &&
        Date.now() - (scan.checked || scan.started || 0) < 300000;
      const result = complete ? { shop: current.shop, links: [...new Set([...snapshotIds, ...(loaded.data.page?.ids || [])])]
        .filter(id => cached.get(id)?.title).map(id => ({ productId: id, title: cached.get(id).title })) } :
        await current.scope.request("PRODUCTS", { action: "SCAN_LINKS", payload: { id: current.id, shop: current.shop } });
      result.links = result.links.map(link => ({ ...cached.get(link.productId), ...link }));
      if (session !== current) return;
      if (result.shop !== current.shop || getCatalog().shop !== current.shop) throw Error("店铺已切换，请重新匹配。");
      const matches = recommendLinks(catalog.products, result.links, true);
      current.matches = matches;
      const ambiguous = matches.filter(m => m.ambiguous).length;
      status.textContent = `读取 ${result.links.length} 条，推荐 ${matches.length - ambiguous} 条，待人工核对 ${ambiguous} 条。已有绑定保持不变。`;
      render(matches);
    } catch (error) {
      if (session === current) status.textContent = error.message;
    } finally {
      current.loading = false;
      if (session === current) update();
    }
  });
  apply.addEventListener("click", async () => {
    const current = session, catalog = getCatalog();
    if (!current?.scope.isCurrent() || !catalog.editable || catalog.shop !== current.shop) return;
    if (catalog.revision !== current.revision) { status.textContent = "资料已变化，请关闭后重新匹配。"; apply.disabled = true; return; }
    const ids = new Set([...list.querySelectorAll("input:checked:not(:disabled)")].map(el => el.value));
    const assignments = current.matches.filter(m => m.profileId && ids.has(m.productId))
      .map(({ profileId, productId }) => ({ profileId, productId }));
    if (!assignments.length) return;
    current.saving = true; update();
    const enabled = [...list.querySelectorAll("input:enabled,select:enabled,button:enabled")];
    for (const el of enabled) el.disabled = true;
    try {
      await save({ revision: current.revision, assignments }, current.scope);
      if (session === current) { dialog.close(); end(); }
    } catch (error) { if (session === current) status.textContent = error.message; }
    finally {
      current.saving = false;
      if (session === current) {
        for (const el of enabled) el.disabled = false;
        update();
      }
    }
  });
  return { close() { if (dialog.open) dialog.close(); end(); } };
}
