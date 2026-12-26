import { button as b, check, e, empty, select, time } from "./ui.js";
import { active, totals, types } from "./observations.js";
import { fields, filters, match } from "./search.js";
import { recents } from "../details/history.js";
import { uniqueCount } from "../../../shared/notifications/summary.js";
import { card } from "../cards/card.js";

function section(s, name, label, count, content, emptyGroup) {
  const prefs = s.data.prefs;
  if (emptyGroup && !prefs.empty && !uncertain(s)) return "";
  const folded = name === "priority" && s.data.reveal ? false : (prefs[name] ?? (name === "recent" || emptyGroup));
  return `<div class="wb-group ${name}"><button data-do="fold" data-value="${name}" aria-expanded="${!folded}">
    <span>${label}</span><span>${count} <span class="wb-fold-mark" aria-hidden="true"></span></span></button>
    <div class="wb-fold-content" aria-hidden="${folded}" ${folded ? "inert" : ""}>
      <div class="wb-fold-clip"><div class="wb-group-body">${content || empty(uncertain(s) ? "已核实范围内暂无记录" : "暂无记录")}</div></div>
    </div></div>`;
}

// Keep the content mounted so both opening and closing can animate in place.
export function toggleGroup(button, open = button.getAttribute("aria-expanded") !== "true") {
  const content = button.parentElement.querySelector(".wb-fold-content");
  button.setAttribute("aria-expanded", String(open));
  content.setAttribute("aria-hidden", String(!open));
  content.inert = !open;
  return open;
}
const uncertain = s => !!s.data.pageState || s.data.items.some(i => i.stale) || s.data.task.state !== "完成" || !!s.data.task.incomplete?.length;
function group(s, urgent) {
  const items = active(s.data).filter(i => i.urgent === urgent);
  const { daily, pending } = totals(s.data);
  const later = pending.filter(i => i.urgent === urgent);
  const categories = [...new Set(items.map(i => i.type))].map(type => {
    const rows = items.filter(i => i.type === type);
    return `<button data-do="category" data-value="${type}" class="wb-category">
      <span>${types[type]}${rows.some(i => i.unread) ? '<i aria-label="有未读"></i>' : ""}</span>
      <span>${uniqueCount(rows)} 款 · ${rows.length} 项 ›</span></button>`;
  }).join("");
  return section(s, urgent ? "priority" : "daily", urgent ? "优先处理" : "日常待办",
    items.length ? uniqueCount(items) + " 款 · " + items.length + " 项" : uncertain(s) ? "覆盖不全" : "0 项",
    categories + (urgent && daily.length ? b("list", "今日复核 · 持续紧急 " + uniqueCount(daily) + " 款", "verified", "warn") : "") +
    (later.length ? `<small>${later.length} 项待复核 · 上次 ${time(Math.max(...later.map(i => i.checked)))}</small>` : ""), !items.length);
}
function recent(s) {
  const groups = recents(s.data);
  const length = groups.reduce((n, g) => n + g.events.length, 0);
  return section(s, "recent", "最近变化", groups.length + " 款 · " + length + " 条",
    groups.map(({ item, events }) => `<button data-do="changes" data-value="${item.id}" class="wb-recent">
      <strong>${e(item.value.title)}</strong><span>${events.length} 条 ›</span>
      <small>${time(events.at(-1).time)} · ${e([...new Set(events.flatMap(ev => ev.changes.map(d => d.label)))].join("、"))}</small>
      </button>`).join("") + (s.data.items.length ? b("history", "查历史记录", s.data.items[0].id) : ""), !length);
}
export function summary(s) {
  const data = s.data, { products, count, unread } = totals(data), sync = data.sync;
  const stat = (label, n, unit, key) => `<button data-do="list" data-value="${key}">
    <span>${label}</span><strong>${n}</strong> ${unit}</button>`;
  return `<div class="wb-between"><h2>本店待处理</h2>${b("settings", "显示设置")}</div>
    ${data.notice.length ? `<div class="wb-banner">${b("list", "新发现 " + data.notice.length + " 项紧急异常 ›", "notice")}${b("dismiss", "关闭")}</div>` : ""}
    <div class="wb-ledger">
      <div class="wb-stats">${stat("待处理商品", products, "款", "products")}${stat("异常事项", count, "项", "all")}${stat("未读事项", unread, "项", "unread")}</div>
      ${group(s, true)}${group(s, false)}${recent(s)}
    </div>
    <div class="wb-status">
      <button data-do="status">${e(data.pageState || "当前页已核实")} · ${uncertain(s) ? "部分覆盖" : "全部覆盖"} · ${time(data.pageCheck)} ›</button>
      <button data-do="status" class="${sync.state === "已确认" ? "" : "wb-warning"}">平台${e(sync.state)}${sync.queue.length ? " · 待传 " + sync.queue.length : ""} ›</button>
    </div>`;
}
export function pageRows(data, page) {
  const rows = data.items.filter(({ value }) => (!page.status || value.status === page.status)
    && (!page.text || value.title.includes(page.text) || value.id === page.text));
  if (page.reverse) rows.reverse();
  const total = Math.max(1, Math.ceil(rows.length / page.size));
  const number = Math.min(total, page.number);
  const visible = rows.slice((number - 1) * page.size, number * page.size);
  const items = data.pageState === "仅已读取部分" ? visible.slice(0, 1) : data.pageState ? [] : visible;
  return { items, total, number };
}
export function listing(s) {
  const data = s.data, page = pageRows(data, s.page);
  const source = s.saved ? data.items : page.items;
  const open = active(data);
  const hits = source.map(item => ({ item, reasons: match(item.value, open.filter(i => i.id === item.id), s.query) })).filter(x => x.reasons);
  s.visible = hits.map(x => x.item.id);
  const q = s.query;
  return `<div class="wb-between"><h2>${s.saved ? "本店已保存" : "当前页商品"} <small>${hits.length} 款</small></h2>
    ${b("scope", s.saved ? "返回当前页" : "查本店已保存")}</div>
    ${s.saved ? `<p>已保存 ${data.items.length} 款 · ${uncertain(s) ? "未覆盖全店" : "已核实全店"}</p>` :
      `<div class="wb-between wb-paging">${b("page", "‹ 上页", -1, "", page.number <= 1)}
      <small>第 ${page.number} / ${page.total} 页 · 每页 ${s.page.size} 款</small>${b("page", "下页 ›", 1, "", page.number >= page.total)}</div>`}
    ${!s.saved && data.pageState ? `<p class="wb-warning">${e(data.pageState)} · 最近核实 ${time(data.pageCheck)} ${b("reread", "重读当前页")}</p>` : ""}
    <form data-query class="wb-search">
      ${select("field", fields, q.field, "搜索字段")}<input aria-label="搜索商品" name="text" type="search" value="${e(q.text)}" placeholder="搜索名称、ID、SKU">
      <button type="submit">搜索</button>${b("filters", "筛选" + (q.conditions.length || ""))}</form>
    <div class="wb-row">${Object.keys(filters).filter(k => s.filtering || q.conditions.includes(k)).map(k =>
      b("condition", filters[k] + (q.conditions.includes(k) ? " ×" : ""), k, q.conditions.includes(k) ? "chip chosen" : "chip")).join("")}
      ${q.text || q.conditions.length || q.field !== "auto" ? b("clear", "重置") : ""}</div>
    ${s.selected.length ? `<div class="ls-batch"><div class="wb-between"><span>已选 ${s.selected.length} 款</span>${b("selected", "连续查看")}${b("release", "取消选择")}</div></div>` : ""}
    ${hits.map(({ item, reasons }) => card(s, item, reasons)).join("") || empty(!source.length ? data.pageState || "当前筛选无商品" : "当前范围未找到匹配商品")}
    ${!hits.length && !s.saved ? b("scope", "扩大至本店已保存", "", "secondary") : ""}
    <div class="wb-row">${b("history", "查询变化记录", data.items[0].id)}${b("status", "数据状态")}</div>`;
}
export function settings(s) {
  const prefs = s.data.prefs;
  return `<div class="wb-block"><strong>本店显示偏好</strong>
    ${check("compact","", "紧凑卡片", prefs.compact)}${check("empty", "", "显示已核实为空的分类", prefs.empty)}
    ${b("defaults","恢复首页默认")}</div>`;
}
