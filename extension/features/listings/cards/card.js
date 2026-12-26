import { artwork } from "./images.js";
import { button as b, copy, e, check, time } from "../workbench/ui.js";
import { primary } from "../workbench/search.js";
import { active, types } from "../workbench/observations.js";

export function skus(item, issues, only = false, state) {
  const row = item.value;
  const flagged = s => issues.some(i => i.sku === s.id);
  const list = [...row.skus].sort((a, b) => Number(flagged(b)) - Number(flagged(a))).filter(s => !only || flagged(s));
  return `<div class="wb-skus"><div class="wb-row">
    <strong>${only ? "异常规格" : "商品规格"} · ${list.length}</strong>
    ${issues.some(i => i.sku) ? b(only ? "expand" : "spec", only ? "全部规格" : "只看异常", row.id) : ""}</div>
    ${list.map(s => {
      const problems = issues.filter(i => i.sku === s.id);
      const ref = JSON.stringify([row.id, s.id]);
      const chosen = state?.picked?.[row.id] ?? state?.matches?.[row.id];
      return `<div class="wb-sku"><div class="wb-row">
        ${row.live && state?.view?.name !== "detail" ? check("pickSku", ref, "", state.selected.includes(row.id) &&
          (!chosen || chosen.includes(s.id)) && (!state.matches?.[row.id] || state.matches[row.id].includes(s.id))) : ""}<strong>${e(s.name)}</strong>${copy(s.seller)}
        ${problems.map(i => b("problem", types[i.type], i.key, "warn")).join("")}</div>
        ${!row.live || s.skuId ? copy(s.skuId || s.id, "SKU ") : "<small>平台规格编号待核实</small>"}
        <div class="wb-between"><span>${row.live && s.basis !== "available" ? "展示库存" : "可售库存"} ${e(s.stock ?? "未知")}</span>
        <span>${e(s.currency)} ${e(s.price ?? "未知")}</span></div>
        ${row.live ? `<div class="wb-tools">${b("findSku", "定位规格", ref)}
          ${b("stockPage", "查库存", ref, "", !s.skuId)}${row.status === "在售" ? b("singleStock", "改库存", ref) : ""}</div>` : ""}
        ${row.live ? `<small>${e([s.warehouse, s.total != null ? "总库存 " + s.total : "", s.locked != null ? "锁定 " + s.locked : "", s.promo ? "促销 " + s.promo : ""].filter(Boolean).join(" · "))}</small>` : ""}</div>`;
    }).join("")}
    <small>${e(row.follow)} · 最近核实 ${time(item.checked)}</small></div>`;
}
function price(row) {
  const values = row.skus.filter(s => s.price != null);
  if (!values.length) return e(row.priceLabel || "价格未知");
  return [...new Set(values.map(s => s.currency))].map(currency => {
    const prices = values.filter(s => s.currency === currency).map(s => s.price);
    const min = Math.min(...prices), max = Math.max(...prices);
    return e(currency) + " " + min.toFixed(2) + (min === max ? "" : " – " + max.toFixed(2));
  }).join(" / ");
}
export function card(s, item, reasons = [], detail = false) {
  const row = item.value, id = row.id, issues = active(s.data).filter(i => i.id === id);
  const unread = issues.filter(i => i.unread).length;
  const first = issues.find(i => i.urgent) || issues.find(i => i.type === "due") || issues[0];
  const [action, label] = primary(row, issues);
  const expanded = s.expanded[id] ?? (detail ? "all" : "closed");
  const showSkus = expanded !== "closed";
  const actions = { issues: "异常明细", catalog: "商品资料", changes: "上次查看对比", history: "完整时间线",
    follow: "跟进", note: "内部备注", related: "评价与订单", locate: "定位原商品" };
  if (row.live) Object.assign(actions, { ...(row.status === "在售" ? { maintain: "维护商品" } : {}), findRow: "定位后台", copyProduct: "复制为新品", buyer: "买家页", locate: "打开编辑页", refreshDetail: "补读详情" });
  const image = row.live && /^https:\/\//.test(row.image) ? `<img class="wb-thumb" src="${e(row.image)}" alt="" loading="lazy" referrerpolicy="no-referrer">` : artwork(row.live ? "" : row.image);
  return `<article class="wb-card ${detail ? "wb-full" : ""}" data-product="${id}">
    ${reasons.length ? `<small>命中 ${e(reasons.join("、"))}</small>` : ""}
    <div class="wb-product">
      ${detail ? image : `<button class="wb-image" data-do="detail" data-value="${id}" aria-label="查看商品详情">${image}</button>`}
      <div class="wb-grow">
        <div class="wb-row">${detail ? "" : check("choose", id, "", s.selected.includes(id))}
        ${detail ? `<h3>${e(row.title)}</h3>` : `<button class="wb-name" data-do="detail" data-value="${id}" title="${e(row.title)}">${e(row.title)}</button>`}</div>
        ${copy(id, "ID ")}
        <div class="wb-row wb-price"><strong>${price(row)}</strong><span>${e(row.status)}${row.discount ? " · 促销" : ""}</span>${b(showSkus ? "collapse" : "expand", (row.count || row.skus.length || "查") + " SKU " + (showSkus ? "⌃" : "⌄"), id)}</div>
      </div>
    </div>
    <div class="wb-row wb-tags"><span>${e(row.catalog)}</span>
      ${first ? b("issues", types[first.type] + (issues.length > 1 ? "等 " + issues.length + " 项" : ""), id, first.urgent ? "danger" : "warn") : ""}
      ${unread ? b("unread", unread + " 未读", id, "dot") : ""}</div>
    ${row.live && s.matches?.[id] ? `<small>命中 ${s.matches[id].length} 个规格</small>` : ""}
    ${item.stale || !row.complete ? '<p class="wb-warning">仅部分字段可用 · 库存待核实</p>' : ""}
    ${showSkus ? skus(item, issues, expanded === "bad", s) : ""}
    <div class="wb-actions">${b(detail ? "history" : "detail", detail ? "时间线" : "详情", id)}${b(action, label, id, "primary")}${b("more", "更多 ···", id)}</div>
    ${s.more === id ? `<div class="wb-tools">${Object.entries(actions).map(([k, v]) => b(k, v, id)).join("")}</div>` : ""}
  </article>`;
}
