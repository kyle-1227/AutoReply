import { active, totals, types } from "../workbench/observations.js";
import { button as b, heading, stamp, e, empty, check, copy } from "../workbench/ui.js";
import { reference } from "../../../shared/read-state/versions.js";
import { card } from "../cards/card.js";

const names = { unread: "未读事项", products: "待处理商品", all: "异常事项", notice: "新增紧急异常", verified: "今日复核", urgent: "紧急异常" };
export function matching(s) {
  const { id, filter } = s.view;
  const { daily } = totals(s.data);
  return active(s.data).filter(i => {
    if (id && id !== i.id) return false;
    if (filter === "unread") return i.unread;
    if (filter === "urgent") return i.urgent;
    if (filter === "notice") return s.data.notice.some(r => r.key === i.key && r.revision === i.revision);
    if (filter === "verified") return daily.includes(i);
    return !types[filter] || filter === i.type;
  });
}
export function list(s) {
  const v = s.view;
  const rows = matching(s);
  const products = [...new Set(rows.map(i => i.id))];
  s.visible = products;
  const items = products.map(id => s.data.items.find(p => p.id === id));
  let html = heading(names[v.filter] || types[v.filter], b("toggleList", v.cards ? "按事项" : "按商品")) +
    `<small>${products.length} 款商品 · ${rows.length} 项异常 · 此页不改变已读状态</small>`;
  if (!rows.length) return html + empty("暂无符合条件的事项");
  if (!s.matches && v.cards && s.selected.length) html += b("selected", "连续查看所选") + b("release", "取消选择");
  if (v.cards) return html + items.map(item => card(s, item) +
    `<div class="wb-row">${[...new Set(rows.filter(i => i.id === item.id).map(i => i.type))].map(type =>
      b("typeDetails", types[type], item.id + "/" + type, "secondary")).join("")}</div>`).join("");
  s.issueRefs = rows.map(reference);
  html += `<div class="wb-tools">
    ${b("markAll", "所筛事项已读")}${b("mark", "所选已读", "read", "", !v.selection.length)}
    ${b("mark", "所选未读", "unread", "", !v.selection.length)}</div>`;
  for (const { value: row } of items) {
    const own = rows.filter(i => i.id === row.id);
    html += `<article class="wb-block"><h3>${e(row.title)}</h3>${copy(row.id)}
      ${own.map(i => {
        const sku = row.skus.find(sku => sku.id === i.sku);
        return `<div class="wb-row">
          ${check("issue", i.key, (i.unread ? "未读 · " : "") + (sku ? sku.name + " · " : "") + types[i.type], v.selection.some(r => r.key === i.key && r.revision === i.revision))}
          ${b("problem", "明细 ›", i.key)}${row.live && sku && ["out","allOut","low"].includes(i.type) ? b("replenish", "一键补货", JSON.stringify([row.id, sku.id])) : ""}</div>`;
      }).join("")}
      ${[...new Set(own.map(i => i.type))].filter(type => own.filter(i => i.type === type).length > 1)
        .map(type => b("typeDetails", "查看本款全部" + types[type], row.id + "/" + type, "secondary")).join("")}</article>`;
  }
  return html;
}
export function problem(s, item) {
  const v = s.view;
  const rows = active(s.data).filter(i => v.refs.some(ref => ref.key === i.key && ref.revision === i.revision));
  if (!rows.length) return heading("异常明细") + empty("该版本异常已变化，请返回重新核实");
  const row = item.value;
  const html = heading("异常明细") + `<h3>${e(row.title)}</h3>${copy(row.id)}` +
    rows.map(i => {
      const sku = row.skus.find(s => s.id === i.sku);
      return `<div class="wb-block"><strong>${types[i.type]} · 第 ${i.round} 次${i.initial ? " · 初始记录" : ""}</strong>
        ${sku ? `<p>${e(sku.name)} · ${e(sku.seller)} · 库存 ${sku.stock ?? "未知"}</p>${row.live && !sku.skuId ? "SKU ID 待核实" : copy(sku.skuId || sku.id, "SKU ")}` : ""}
        <small>发现 ${stamp(i.opened)}<br>核实 ${stamp(i.checked)}</small>
        ${row.live && sku && ["out","allOut","low"].includes(i.type) ? `<div class="wb-tools">${b("replenish", "一键补货", JSON.stringify([row.id, sku.id]), "primary")}${b("stockPage", "核实库存", JSON.stringify([row.id, sku.id]), "", !sku.skuId)}</div>` : ""}
        ${row.live && ["unbound","conflict"].includes(i.type) ? b("catalog", "核对资料", row.id) : ""}
        ${i.stale ? "<p>数据待核实</p>" : ""}</div>`;
    }).join("");
  return html + `<div class="wb-row">${b("toggleRead", rows.some(i => i.unread) && v.presented ? "标为已读" : "标为未读")}
    ${b("history", "变化记录", item.id)}${b("follow", "跟进", item.id)}${b("detail", "商品详情", item.id)}</div>`;
}
