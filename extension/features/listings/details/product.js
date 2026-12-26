import { card } from "../cards/card.js";
import { button as b, e, heading, stamp, copy, empty, select } from "../workbench/ui.js";
export function product(s, item) {
  const v = s.view, row = item.value;
  if (v.name === "detail") {
    const index = v.ids.indexOf(item.id);
    return heading("商品详情", b("step", "上一款", -1, "", index <= 0) + b("step", "下一款", 1, "", index >= v.ids.length - 1))
      + card(s, item, [], true) + `<div class="wb-tools">
        ${b("catalog", "商品资料", row.id)}${b("issues", "异常明细", row.id)}${b("follow", "跟进", row.id)}
        ${b("note", "内部备注", row.id)}${b("related", "评价与订单", row.id)}${b("changes", "上次查看对比", row.id)}</div>`;
  }
  const name = { catalog: "商品资料", note: "内部备注", follow: "商品跟进", related: "关联评价与订单", locate: "定位原商品" }[v.name];
  const head = heading(name) + `<h3>${e(row.title)}</h3>${copy(row.id, "ID ")}`;
  if (v.name === "locate") return head + empty("演示模式无法打开真实商品，可复制样例编号核对。");
  if (v.name === "related") return head + (item === s.data.items[0] ?
    `<div class="wb-block"><strong>模拟订单</strong>${copy("0001903202648248132")}<p>关联评价 · 4 星</p><p>杯子轻便，颜色很喜欢。</p></div>` :
    empty("暂无已核实的关联记录"));
  if (!row.complete) return head + empty("页面信息不完整，需先核实商品");
  if (v.name === "catalog") {
    const unbound = ["未关联", "关联冲突"].includes(row.catalog);
    return head + `<div class="wb-block"><p>${e(row.catalog)}</p>
      ${unbound ? `<p>选择同店演示档案，核对后再关联。</p>
        ${select("candidate", { "": "请选择档案", "杯具 / 轻量随行杯": "轻量随行杯 · 450 ml", "户外水壶": "户外水壶 · 800 ml" }, v.candidate, "候选档案")}
        ${b("bind", "确认关联此商品", item.id, "primary", !v.candidate)}`
      : `<p>已按商品 ID 关联 · ${e(row.aliases.join("、"))}</p><p>演示档案仅供核对。返回正式模式可编辑本店资料。</p>`}</div>`;
  }
  if (v.name === "follow") return head + `<div class="wb-block">
    <strong>${e(row.follow)}</strong><p>${row.due ? "下次跟进 " + stamp(row.due) : "尚未安排"}</p>
    ${b("schedule", row.follow === "跟进中" ? "改至明日" : "明日跟进", item.id, "primary")}
    ${row.follow === "跟进中" ? b("done", "完成跟进", item.id) : ""}<small>完成跟进不会清除库存或销售状态异常。</small></div>`;
  return head + `<div class="wb-block"><label>仅保存在此演示店铺<textarea rows="4" maxlength="400" data-field="note">${e(v.note ?? (row.note === "暂无" ? "" : row.note))}</textarea></label>
    ${b("saveNote", "保存备注", item.id, "primary")}</div>`;
}
