import { compare } from "../../../shared/history/versions.js";
import { day } from "../../../core/context/store-context.js";
import { button as b, heading, select, e, empty, stamp } from "../workbench/ui.js";
export function recents(data) {
  return data.items.flatMap(item => {
    const events = item.history.filter(event => event.recent && event.version > (data.seen[item.id] || 0));
    return events.length ? [{ item, events }] : [];
  }).sort((a, b) => b.events.at(-1).time - a.events.at(-1).time);
}
const typeOf = d => ["price", "promo"].includes(d.type) ? "price" : ["note","follow","catalog"].includes(d.type) ? "local" : d.type;
function deltas(list, row) {
  return list.map(d => {
    const sku = row.skus.find(s => s.id === d.sku);
    const turns = d.times?.length;
    const same = d.before === d.after && d.type === "price";
    return `<div class="wb-change"><b>${sku ? e(sku.name) + " · " : ""}${e(d.label)}</b>
      <div>${e(d.before)} → ${e(d.after)}</div>${turns ? `<small>${same ? "当前与上次同价，期间调价" : "期间变化"} ${turns} 次 · ${d.times.map(t => stamp(t).slice(5)).join("、")}</small>` : ""}</div>`;
  }).join("");
}
export function comparison(s, item) {
  const { from, to, seen } = s.view;
  const list = compare(item.history, from, to);
  const event = item.history[to - 1];
  if (!event) return heading("变化对比") + empty("尚无有效观测记录");
  return heading("上次查看对比") + `<h3>${e(event.value.title)}</h3>
    <p>${seen ? "上次查看" : "首次查看 · 首次有效记录"} v${from} → v${to}</p>
    <small>${stamp(item.history[from - 1].time)} 至 ${stamp(event.time)}</small>
    ${deltas(list, event.value) || empty(from === to ? "本次没有新增变化" : "没有可比较的差异")}
    ${item.history.length > to ? '<p class="wb-warning">已有新版本，下次打开时查看。</p>' : ""}
    ${b("history", "完整时间线", item.id, "secondary")}`;
}
const ranges = { all: "全部日期", today: "今日", yesterday: "昨日", three: "近 3 天", seven: "近 7 天", custom: "自定义", since: "上次查看以来" };
const types = { all: "所有变化", price: "价格", stock: "库存", issue: "关联异常", status: "状态", title: "标题", image: "主图", name: "规格", seller: "商家 SKU", local: "本地操作" };
export function history(s, item) {
  const v = s.view, row = item.value;
  const versions = Object.fromEntries(item.history.map(h => [h.version, "v" + h.version + " · " + stamp(h.time).slice(5)]));
  const events = item.history.filter(h => {
    const date = day(h.time);
    if (v.range === "custom" && ((v.start && date < v.start) || (v.end && date > v.end))) return false;
    if (v.range === "since" && h.version <= (s.data.seen[item.id] || 0)) return false;
    if (v.range === "yesterday" && date !== day(s.data.time, -1)) return false;
    if (["today", "three", "seven"].includes(v.range) && date < day(s.data.time, { today: 0, three: -2, seven: -6 }[v.range])) return false;
    if (v.source && v.source !== h.source) return false;
    return (!v.sku && v.type === "all") || h.changes.some(d => (!v.sku || d.sku === v.sku) && (v.type === "all" || v.type === typeOf(d)));
  });
  return heading("完整时间线") + `<div class="wb-row">
    ${select("historyId", Object.fromEntries(s.data.items.map(p => [p.id, p.value.title])), item.id, "选择商品")}
    ${select("range", ranges, v.range, "时间范围")}
    ${select("type", types, v.type, "变化类型")}
    ${select("source", { "": "全部来源", 店铺: "店铺", 运营: "运营" }, v.source, "来源")}
    ${select("sku", { "": "全部 SKU", ...Object.fromEntries(row.skus.map(s => [s.id, s.seller])) }, v.sku, "选择规格")}
    ${v.range === "custom" ? ["start", "end"].map(k => `<input aria-label="${k === "start" ? "开始" : "结束"}日期" type="date" data-field="${k}" value="${e(v[k])}">`).join("") : ""}
    </div>
    ${item.history.length > 1 ? `<details class="wb-block" ${v.compare ? "open" : ""}><summary>历史版本对比</summary><div class="wb-row">
    ${select("from", versions, v.from, "较早版本")} → ${select("to", versions, v.to, "较晚版本")}</div>
    ${v.from < v.to ? deltas(compare(item.history, v.from, v.to), row) : empty("请选择一前一后两个版本")}</details>` : ""}
    ${events.reverse().map(event => `<article class="wb-event"><b>v${event.version} · ${e(event.source)} · ${stamp(event.eventTime || event.time)}</b>
      <small>${event.eventTime ? "事件时间" : "发现时间"}</small>
      ${deltas(event.changes, row) || `<p>${event.initial ? "首次核实" : "首次发现"} · ${e(event.value.title)} · ${event.value.skus.length} SKU</p>`}</article>`).join("") || empty("当前范围暂无记录")}`;
}
