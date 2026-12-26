import { matchingSpecs, selectionSummary, shortageIds } from "./scope.js";
import { summary, settings } from "./home.js";
import { fields, filters, match } from "./search.js";
import { active } from "./observations.js";
import { card } from "../cards/card.js";
import { matching, list, problem } from "../details/issues.js";
import { product } from "../details/product.js";
import { history, comparison } from "../details/history.js";
import { button as b, e, heading, empty, stamp, select, copy } from "./ui.js";
import { actionBar, field, box } from "./forms.js";
import { cents } from "../pricing/rules.js";

export function filterProducts(items, issues, q) {
  const words = q.ids?.trim().split(/[\n,\t，]+/).map(v => v.trim()).filter(Boolean) || [];
  const requested = new Set(words), matched = new Set(), hits = [], ambiguous = new Set();
  const word = q.text?.trim(), field = q.field || "auto";
  // A seller SKU may be reused across listings. A code must identify exactly
  // one product or one specification before it can define a batch selection.
  if (requested.size || word) {
    const seen = new Set();
    let named = 0;
    for (const { value: r } of items) {
      const register = pairs => {
        if (word && pairs.some(([key, id]) => id === word && (field === "auto" || key === field))) named++;
        for (const id of new Set(pairs.map(([, id]) => id))) {
          if (!requested.has(id)) continue;
          if (seen.has(id)) ambiguous.add(id);
          seen.add(id);
        }
      };
      register([["id", r.id]]);
      for (const sku of r.skus) register([["sku", sku.skuId || sku.id], ["seller", sku.seller]]);
    }
    for (const id of ambiguous) requested.delete(id);
    if (named > 1) ambiguous.add(word);
    if (named > 1 || words.length && !requested.size)
      return { hits, ambiguous: [...ambiguous], missed: [], repeated: words.length - new Set(words).size };
  }
  const min = q.min ? cents(q.min) : 0, max = q.max ? cents(q.max) : Infinity;
  if (min > max) throw Error("价格下限高于上限");
  for (const item of items) {
    const r = item.value;
    const found = [r.id, ...r.skus.flatMap(s => [s.skuId, s.seller])].filter(id => requested.has(id));
    found.forEach(id => matched.add(id));
    if (requested.size && !found.length) continue;
    if (q.status && q.status !== r.status || q.category && !r.category?.includes(q.category)) continue;
    if (q.binding && (q.binding === "linked" ? !r.profileId : r.catalog !== q.binding)) continue;
    const own = issues.filter(i => i.id === item.id);
    const reasons = match(r, own, q);
    if (!reasons) continue;
    const specs = matchingSpecs(r, own, q, requested, reasons);
    if (specs == null || specs.length) hits.push({ item, reasons, specs });
  }
  if (q.sort === "title") hits.sort((a,b) => a.item.value.title.localeCompare(b.item.value.title));
  if (q.sort === "new") hits.sort((a,b) => b.item.checked - a.item.checked);
  return { hits, ambiguous: [...ambiguous], missed: [...requested].filter(k => !matched.has(k)), repeated: words.length - new Set(words).size };
}
function selection(s) {
  if (!s.selected.length) return "";
  const { ids, count, pending, hidden, excluded } = selectionSummary(s);
  const products = ids.map(id => s.data.items.find(i => i.id === id)?.value).filter(Boolean);
  return `<div class="ls-batch"><div class="wb-between"><b>已选 ${ids.length} 款 · ${!count && pending ? "规格待补读" : count + " SKU"}</b>
    ${pending ? `<small>${pending} 款待核实</small>` : ""}${b("release", "取消选择")}</div>
    ${excluded.length ? `<small>有 ${excluded.length} 款的已选规格不在结果内，已排除。可重新选择筛选结果。</small>` : ""}
    ${hidden.length ? `<details class="ls-hidden"><summary>筛选外 ${hidden.length} 款 · ${s.includeHidden ? "已纳入" : "未纳入"}</summary>
      ${hidden.map(id => `<p>${e(s.data.items.find(i => i.id === id)?.value.title)} · ${e(id)}</p>`).join("")}
      ${b("hidden", s.includeHidden ? "仅当前结果" : "同时处理以上商品")}</details>` : ""}
    ${products.length ? `<div class="wb-tools">${b("selected", "连续查看")}${b("readSelected", "补读所选")}${b("catalog", "关联档案")}</div>
      ${actionBar("", products)}` : ""}</div>`;
}
function scanBar(s) {
  const t = s.data.task, running = s.running === "scan", progress = s.data.enrichment;
  return `<div class="wb-between"><small>${s.data.items.length} 款已保存 · ${running ? "补读中" : t.state === "补读中" ? "上次中断" : e(t.state)}</small>
    ${running ? b("pause", "暂停补读", "scan") :
      (["已暂停", "补读中"].includes(t.state) ? b("continue", "继续补读") : "") + b("scan", "补读全店", "", "secondary")}</div>
    ${progress ? `<details class="ls-progress"${progress.error || progress.pending.length || progress.failed.length ? " open" : ""}>
      <summary>补读明细 · 完成 ${progress.done.length} · 待处理 ${progress.pending.length} · 失败 ${progress.failed.length}</summary>
      ${progress.error ? `<p class="wb-warning">${e(progress.error)}</p>` : ""}
      ${progress.pending.length && !s.running ? b("continueRead", "继续补读") : ""}
      ${progress.failed.length && !progress.pending.length && !s.running ? b("retryRead", "重读失败项") : ""}
      ${progress.failed.map(row => `<p>${copy(row.id)} ${e(row.message)}</p>`).join("")}</details>` : ""}
    ${t.incomplete?.length ? `<p class="wb-warning">${t.incomplete.length} 款规格或零售价仍待核实 ${b("status", "查看范围")}</p>` : ""}
    ${t.error ? `<p class="wb-warning">${e(t.error)}</p>` : ""}`;
}
function stockSection(s) {
  const { inventory, items, page } = s.data;
  if (!inventory) return "";
  const ids = new Map();
  for (const item of items) for (const sku of item.value.skus) {
    if (sku.skuId) ids.set(sku.skuId, ids.has(sku.skuId) ? null : item);
  }
  const rows = inventory.rows.filter(r => !s.query.text || r.skuId === s.query.text.trim());
  return `<details class="wb-block" ${page?.kind === "stock" ? "open" : ""}><summary>库存页快照 · ${rows.length} 个规格</summary>
    <small>${stamp(inventory.at)} · 按 SKU ID 精确查找，未核实的编号单独显示。</small>
    ${rows.map(r => `<div class="ls-row">${copy(r.skuId, "SKU ")}<span>总库存 ${e(r.total)} · 可用 ${e(r.stock)} · 已锁定 ${e(r.locked)}</span>
      ${ids.get(r.skuId) ? b("detail", ids.get(r.skuId).value.title, ids.get(r.skuId).id) : "<small>待核实所属商品</small>"}</div>`).join("")}</details>`;
}
function search(s) {
  const data = s.data, q = s.query;
  const items = s.saved ? data.items : (data.page?.ids || []).map(id => data.items.find(i => i.id === id)).filter(Boolean);
  const { hits, missed, repeated, ambiguous } = filterProducts(items, active(data), q);
  s.dirtySearch = false;
  s.visible = hits.map(x => x.item.id);
  s.matches = Object.fromEntries(hits.map(h => [h.item.id, h.specs]));
  return `<div class="wb-between"><h2>${s.saved ? "本店已保存" : "当前页商品"} · ${hits.length} 款</h2>
    ${b("scope", s.saved ? "切至当前页" : "查本店已保存")}</div>
    ${!s.saved && data.page?.editing ? `<p class="wb-warning">当前编辑页可能含未保存的修改。下方仅显示上次核实的商品。
      ${b("refreshDetail", "独立读取后台详情", data.page.editing)}</p>` : ""}
    ${!s.saved && data.pageState ? `<p class="wb-warning">${e(data.pageState)} ${b("reload", "重新读取")}</p>` : ""}
    <form data-search><div class="wb-search">${select("field", fields, q.field, "搜索字段")}
      <input name="text" type="search" aria-label="搜索商品" placeholder="名称、ID、SKU" value="${e(q.text)}">
      <button type="submit">搜索</button>${b("filters", "筛选")}</div>
      ${s.filtering ? `<div class="ls-row"><div class="ls-grid">${select("status", { "": "所有状态", ...Object.fromEntries(data.items.map(i => [i.value.status, i.value.status])) }, q.status, "商品状态")}
        ${select("binding", { "": "所有关联", linked: "已关联", 未关联: "未关联", 关联冲突: "关联冲突" }, q.binding, "档案关联")}
        ${field("最低零售价", "min", q.min)}${field("最高零售价", "max", q.max)}
        ${field("类目", "category", q.category)}${select("sort", { "": "页面顺序", title: "标题", new: "最近核实" }, q.sort, "排序")}</div>
        ${box("批量查编号 · 商品 ID、SKU ID 或商家 SKU", "ids", q.ids, "支持从 Excel 粘贴", 2)}</div>` : ""}
      <div class="wb-row">${Object.keys(filters).filter(k => s.filtering || q.conditions.includes(k)).map(k =>
        b("condition", filters[k] + (q.conditions.includes(k) ? " ×" : ""), k, q.conditions.includes(k) ? "chip chosen" : "chip")).join("")}</div>
    </form>
    ${ambiguous.length ? `<p class="wb-warning">编号不唯一，已排除 ${e(ambiguous.join("、"))}。请改用唯一 SKU ID 或商品 ID。</p>` : ""}
    ${missed.length || repeated ? `<small>重复 ${repeated} 条 · 未命中 ${e(missed.join("、") || "无")}</small>` : ""}
    ${stockSection(s)}
    <div class="wb-tools ls-tools">${data.page?.kind === "list" ? b("importChecked", "导入后台已选") : ""}
      ${b("fillGaps", "补齐缺失")}${b("matchMissing", "匹配未关联")}</div>
    <div class="wb-between">${b("selectAll", "选择筛选结果", "", "", !hits.length)}${b("clear", "重置筛选")}${b("reload", "刷新")}</div>
    ${selection(s)}
    ${hits.map(({item, reasons}) => card(s, item, reasons)).join("") || empty(s.saved ? "当前条件下没有商品" : "在管理商品页查看，或补读全店")}`;
}

function binding(s, v) {
  const rows = v.rows;
  const options = Object.fromEntries(s.profiles.map(p => [p.id, p.name +
    (rows.some(r => [p.name, ...p.aliases].some(n => n && r.title.toLowerCase().includes(n.toLowerCase()))) ? " · 标题相似" : "")]));
  const chosen = s.profiles.find(p => p.id === v.profile);
  return heading("核对本店商品资料") + `<small>关联将作用于整款商品的全部规格。</small>` +
    rows.map(r => `<p>${e(r.title)} · ${e(r.catalog)}</p>${copy(r.id)}`).join("") +
    select("catalogProfile", { "": "新建本地档案", ...options }, v.profile, "选择档案") +
    (chosen ? `<div class="wb-block"><strong>${e(chosen.name)}</strong><p>${e(chosen.details)}</p></div>` :
      field("内部名称", "name", v.form.name) + box("回复使用的商品资料 · 保存前请核实", "details", v.form.details, "请输入已核实的商品事实", 5)) +
    `<div class="ls-confirm ls-binding-confirm">${b("saveBinding", `确认关联 ${rows.length} 款`, "", "primary")}${b("products", "完整编辑本店资料")}</div>`;
}
export function goods(s, name) {
  const data = s.data, v = s.view, item = data.items.find(i => i.id === v.id), row = item?.value;
  switch (v.name) {
    case "settings": return heading("显示设置") + settings(s);
    case "list": {
      const html = list(s), issues = matching(s);
      s.matches = Object.fromEntries(s.visible.map(id => {
        const specs = shortageIds(issues.filter(i => i.id === id));
        return [id, specs.length ? specs : null];
      }));
      return (v.cards ? selection(s) : "") + html;
    }
    case "problem": return problem(s, item);
    case "changes": return comparison(s, item);
    case "history": return history(s, item);
    case "detail": return product(s, item) + actionBar(row.id, [row]) +
      row.skus.map(sku => {
        const matches = data.inventory?.rows.filter(r => r.skuId === sku.skuId);
        if (matches?.length !== 1 || data.items.filter(p => p.value.skus.some(r => r.skuId === sku.skuId)).length !== 1) return "";
        const stock = matches[0];
        return `<div class="ls-row"><strong>${e(sku.name)} · 库存页核对</strong>
          <p>总库存 ${e(stock.total)} · 可用 ${e(stock.stock)} · 已锁定 ${e(stock.locked)}</p>
          <small>${stamp(data.inventory.at)} · ${e(stock.warehouse || "仓库待核实")}</small></div>`;
      }).join("") +
      `<div class="wb-block"><h3>后台实况</h3><p>${e([row.category, row.brand, row.statusTime, row.priceLabel,
        row.stockLabel && "展示库存 " + row.stockLabel, row.sales && "售出 " + row.sales, row.views && "浏览 " + row.views,
        row.revenue && "销售额 " + row.revenue, row.description, ...Object.entries(row.attributes || {}).map(p => p.join(" · "))].filter(Boolean).join("\n"))}</p>
        <small>最近核实 ${stamp(item.checked)} · 表现 ${stamp(row.metricsChecked)} · 规格 ${stamp(row.skuChecked)}</small>
        <div class="wb-row">${b("findRow", "定位后台", row.id)}${b("copyProduct", "复制为新品", row.id)}${b("refreshDetail", "补读详情", row.id)}${b("locate", "打开编辑页", row.id)}${b("buyer", "买家页", row.id)}</div></div>`;
    case "follow": case "note": return heading("跟进与内部备注") + `<strong>${e(row.title)}</strong>` +
      select("follow", { 未跟进: "未跟进", 跟进中: "跟进中", 已完成: "已完成" }, v.form.follow, "跟进状态") +
      field("下次跟进 · 本机时间", "due", v.form.due, "", "datetime-local") + box("内部备注", "note", v.form.note, "", 5) +
      b("saveFollow", "保存到本店", "", "primary");
    case "catalog": return binding(s, v);
    case "status": return heading("数据状态") + scanBar(s) + `<div class="wb-block">
      <p>最近完整读取 · ${data.task.state === "完成" ? stamp(data.task.checked) : "尚未完成"}</p>
      <p>商品 ${data.task.base?.length ?? data.task.ids?.length ?? 0} 款 · 已核实展示库存 ${data.items.filter(i => i.value.complete).length} 款</p>
      <p>已读编辑页 ${data.items.filter(i => i.value.detailChecked).length} 款 · 后台类目模板 ${s.templates.length} 份</p>
      ${(data.task.incomplete || []).map(id => b("detail", "待核实 " + id, id)).join("")}
      <small>仅在本机保存。商品平台通道尚未启用，未上传。</small></div>${b("reload", "重读当前页")}`;
    default: return (name === "listings" ? summary(s) : "") + scanBar(s) + search(s);
  }
}
