import { day, stamp } from "../../../core/context/store-context.js";
import { fields, idFields, replies, searchTerms } from "./query.js";
import { textFields, translation, sourceText } from "./translation-queue.js";
import { SOURCE_LANGUAGES } from "../../../translation-protocol.js";
import { current, compare, activity } from "./record.js";
import { coverageSummary } from "./history.js";

export const esc = (s) =>
  String(s ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
export const btn = (a, label, k = "", cls = "") =>
  `<button type="button" data-a="${a}" data-k="${esc(k)}" class="op-btn ${cls}">${esc(label)}</button>`;
const opt = (o, value) =>
  Object.entries(o)
    .map(
      ([key, label]) => `<option value="${esc(key)}" ${key === String(value) ? "selected" : ""}>${esc(label)}</option>`,
    )
    .join("");
export const select = (name, values, value, label) =>
  `<select name="${name}" aria-label="${label}">${opt(values, value)}</select>`;
const input = (name, value = "", type = "text", hint = "") =>
  `<input type="${type}" name="${name}" value="${esc(value)}" placeholder="${esc(hint)}">`;
const line = (...content) => `<div class="op-line">${content.join("")}</div>`;
const muted = (s) => `<span class="op-muted">${esc(s)}</span>`;
const pill = (s, cls = "") => `<span class="op-pill ${cls}">${esc(s)}</span>`;
const box = (name, title, checked = false) =>
  `<label class="op-line"><input type="checkbox" name="${name}" ${checked ? "checked" : ""}/>${title}</label>`;
const label = (name, content) => `<label class="op-label">${name}${content}</label>`;
const noteInput = (text) =>
  label(
    "内部备注",
    `<textarea name="text" maxlength="4000" rows="3" placeholder="仅限内部使用">${esc(text)}</textarea>`,
  );
export const dates = () =>
  line(label("起始日期", input("from", "", "date")), label("结束日期", input("to", "", "date")));
export const matchFields = Object.fromEntries(idFields.map((k) => [k, fields[k]]));
export const languages = (value) => select("language", SOURCE_LANGUAGES, value, "源语言");
const statuses = { open: "跟进中", done: "已完成", none: "未跟进" };
const filterOptions = {
  mode: ["多词匹配", { all: "全部包含", any: "任一包含", phrase: "完整短语" }],
  time: [
    "时间依据",
    {
      created: "评价发布",
      modified: "顾客修改",
      observed: "发现动态",
      reply: "店铺回复",
      improved: "最近升星",
      due: "下次跟进",
      done: "跟进完成",
    },
  ],
  range: [
    "日期范围",
    {
      "": "全部日期",
      1: "今天",
      yesterday: "昨天",
      3: "最近 3 天",
      7: "最近 7 天",
      15: "最近 15 天",
      30: "最近 30 天",
      90: "最近 90 天",
      custom: "自定义",
      unknown: "时间未知",
    },
  ],
  read: ["阅读状态", { "": "全部", unread: "未读", read: "已读" }],
  reply: ["公开回复", { "": "全部", sent: "所有已回复", unsent: "所有未回复", ...replies }],
  content: [
    "顾客内容",
    { "": "全部", any: "有实质内容", text: "有文字", image: "有图", video: "有视频", empty: "仅星级" },
  ],
  change: [
    "变更类型",
    {
      "": "全部",
      any: "全部变更",
      ...Object.fromEntries(["升星", "降星", "文字修改", "追评", "图片变化", "视频变化"].map((k) => [k, k])),
    },
  ],
  follow: ["跟进状态", { "": "全部", ...statuses, today: "今日到期", overdue: "已逾期" }],
  was: ["曾有星级", { "": "不限", 1: "一星", 2: "二星", 3: "三星", 4: "四星", 5: "五星" }],
  improve: ["改善类型", { "": "不限", high: "当前四五星", low: "仍为低星", multi: "多次升星", again: "升星后回落" }],
  translated: ["中文对照", { "": "不限", yes: "已译或无需翻译", no: "待补译" }],
  note: ["内部备注", { "": "不限", yes: "有备注", no: "无备注" }],
  linked: ["关联订单", { "": "不限", yes: "有关联", no: "无关联" }],
};
export const multiFields = ["reply", "follow", "content", "change", "was", "improve", "variants"];
export function filters(q, rows = []) {
  const variants = [...new Set(rows.map((r) => r.product.variant).filter(Boolean))].sort();
  const multi = (name) => {
    const [title, choices] =
      name === "variants" ? ["商品规格", Object.fromEntries(variants.map((v) => [v, v]))] : filterOptions[name];
    const values = [q[name] || []].flat();
    const entries = Object.entries(choices).filter(([key]) => key);
    if (!entries.length) return "";
    return `<details class="op-choices"><summary>${title} · ${values.length ? "已选 " + values.length : "不限"}</summary>
      <div>${entries.map(([value, caption]) => `<label><input type="checkbox" name="${name}" value="${esc(value)}" ${values.includes(value) ? "checked" : ""}> ${esc(caption)}</label>`).join("")}</div></details>`;
  };
  const pick = (name) =>
    label(filterOptions[name][0], select(name, filterOptions[name][1], q[name] ?? "", filterOptions[name][0]));
  return `<div class="op-grid">${pick("mode")}${label("排除词", input("exclude", q.exclude))}
    ${pick("time")}${pick("range")}${label("自定义起始", input("from", q.from, "date"))}${label("自定义结束", input("to", q.to, "date"))}
    ${label("商品 ID", input("product", q.product))}${label("SKU ID", input("sku", q.sku))}
    ${Object.keys(filterOptions)
      .slice(3)
      .filter((name) => !multiFields.includes(name))
      .map(pick)
      .join("")}</div>
    <div class="op-grid">${multiFields.map(multi).join("")}</div>${box("history", "同时查找历史评价内容", q.history)}`;
}
export function translationOptions(prefs) {
  return (
    label(
      "对照显示",
      select("display", { both: "原文及中文对照", original: "仅原文", first: "中文优先" }, prefs.display, "对照显示"),
    ) +
    box("auto", "打开详情时补译顾客内容", prefs.auto !== false) +
    muted("沿用待人工的本机 LibreTranslate 设置。")
  );
}
export function batchTranslation(n, missing) {
  return `<p>${n} 条评价，默认需补译 ${missing} 段顾客文字。</p>${languages("auto")}${box("reply", "加选已发布回复")}${box("force", "强制重译已有结果")}`;
}
export function compose(type, row, noteId) {
  if (type === "editNote") return noteInput(row.notes.find((x) => x.id === noteId)?.text);
  if (type === "note") return noteInput("");
  if (type === "finish") return label("处理结果（选填）", input("result")) + noteInput("");
  if (type === "cancel") return "<p>将取消所选的进行中跟进，过往记录仍可查阅。</p>";
  const f = row?.follow;
  return (
    (row || type !== "schedule" ? label("跟进事项（选填）", input("subject", f?.subject)) : "") +
    label("下次跟进日期（选填）", input("due", f?.due, "date")) +
    line(...[0, 1, 3, 7].map((n, i) => btn("date", ["今天", "明天", "3 天后", "7 天后"][i], day(Date.now(), n)))) +
    (type === "schedule"
      ? label(
          "按原日期顺延",
          select("offset", { "": "使用上方日期", 1: "顺延 1 天", 3: "顺延 3 天", 7: "顺延 7 天" }, "", "顺延"),
        )
      : "") +
    noteInput("")
  );
}
export function highlights(value, words) {
  const clean = words.filter(Boolean).map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return clean.length
    ? value
        .split(new RegExp("(" + clean.join("|") + ")", "ig"))
        .map((v, i) => (i % 2 ? "<mark>" + esc(v) + "</mark>" : esc(v)))
        .join("")
    : esc(value);
}
export function dynamic(rows) {
  const counts = { fresh: 0, changes: 0, up: 0, due: 0 };
  for (const row of rows) {
    const flags = activity(row);
    for (const k in counts) if (flags[k]) counts[k]++;
  }
  return line(
    ...Object.entries({ fresh: "新增低星", changes: "改评", up: "升星", due: "到期" }).map(([k, label]) =>
      btn("notice", label + " " + counts[k], k, counts[k] ? "accent" : ""),
    ),
  );
}
export function translationStatus(t) {
  if (!t) return "";
  const state = { done: "已完成", running: "翻译中", paused: "已暂停", cancelled: "已取消" }[t.status];
  const uncertain = t.failures.filter((f) => f.code === "TRANSLATION_LANGUAGE_UNCERTAIN").length;
  return `<div class="op-info">${line(pill(state), muted(`${t.cursor}/${t.items.length} 段 · 新译 ${t.done} · 复用 ${t.reused || 0} · 跳过 ${t.skipped} · 失败 ${t.failures.length - uncertain} · 待指定语言 ${uncertain} · 未执行 ${t.items.length - t.cursor}`))}
    ${t.error ? muted(t.error) : ""}${t.failures.length ? `<details><summary>待重试明细</summary>${t.failures.map((f) => `<p>${esc(f.id)} · ${esc(textFields[f.field])} · ${esc(f.error)}</p>`).join("")}</details>` : ""}
    ${line(
      t.status === "running" ? btn("control", "暂停", "pause") : "",
      t.status === "paused" || t.status === "cancelled" ? btn("control", "继续", "resume") : "",
      ["running", "paused"].includes(t.status) ? btn("control", "取消翻译", "cancel") : "",
      t.status === "done" && t.failures.length ? btn("control", "仅重试失败", "retry") : "",
      t.status === "done" ? btn("hideStats", "收起") : "",
    )}</div>`;
}
export function bar(ctx, q, prefs, meta, rows) {
  const scopes = { all: "全部", low: "低星", follow: "跟进", up: "改善" };
  if (ctx.order) scopes.order = "本单";
  const options = Object.entries(scopes).map(([k, v]) =>
    btn(
      "scope",
      v + (k === "low" ? " " + rows.filter((r) => r.rating <= 3 && r.rating > 0 && r.unread).length : ""),
      k,
      q.scope === k ? "selected" : "",
    ),
  );
  const chips = [];
  for (const [name, value] of Object.entries(q)) {
    if (
      !value ||
      ["stars", "scope", "sort", "value", "field", "order"].includes(name) ||
      (name === "mode" && value === "all") ||
      (name === "time" && value === "created")
    )
      continue;
    const labels = {
      history: "历史版本",
      ids: "批量编号",
      product: "商品 " + value,
      sku: "规格 " + value,
      notice: "今日动态",
      exclude: "排除 " + value,
    };
    if (multiFields.includes(name) && Array.isArray(value)) {
      value.forEach((v, i) =>
        chips.push(btn("removeValue", (filterOptions[name]?.[1][v] || v) + " ×", name + "/" + i, "chip")),
      );
    } else
      chips.push(btn("removeFilter", (labels[name] || filterOptions[name]?.[1][value] || value) + " ×", name, "chip"));
  }
  const presets = prefs.filters || [];
  return `<div class="op-segments">${options.join("")}</div>
    <form id="op-search" class="op-search">${select("field", fields, q.field || "auto", "查询字段")}
    <input type="text" autocomplete="off" aria-label="搜索内容" placeholder="订单、商品、评价…" name="value" value="${esc(q.value)}">
    <button class="op-go" type="submit">查询</button></form><div id="op-suggestions" hidden></div>
    ${line(...(q.scope === "low" ? [1, 2, 3] : [1, 2, 3, 4, 5]).map((n) => btn("star", n + " ★", n, q.stars?.includes(n) ? "selected" : "")), btn("filters", "筛选"), btn("reset", "重置"))}
    ${line(btn("quick", "未读", "read", q.read === "unread" ? "selected" : ""), btn("quick", "未回复", "reply", q.reply === "unsent" ? "selected" : ""), btn("batchFind", "批量查找"), ctx.readOnly ? "" : btn("saved", "常用筛选") + btn("save", "保存"))}
    ${chips.length ? line(...chips) : ""}
    ${!ctx.readOnly && presets.some((f) => f.pin) ? line(...presets.filter((f) => f.pin).map((f) => btn("preset", f.name, f.id, "chip"))) : ""}
    ${ctx.readOnly ? "" : translationStatus(meta.translation)}`;
}
export function toolbar(q, total, bulk, ro = false) {
  const sort = select(
    "sort",
    {
      created: "发布从新到旧",
      old: "发布从旧到新",
      observed: "最新动态",
      star: "低星优先",
      high: "高星优先",
      unread: "未读优先",
      unsent: "未回复优先",
      due: "到期优先",
      improved: "最近升星",
    },
    q.sort || { low: "observed", up: "improved", follow: "due" }[q.scope] || "created",
    "排序",
  );
  return line(muted("共 " + total + " 条"), sort, ro ? "" : btn("bulk", bulk ? "取消多选" : "批量管理", "", "accent"));
}
export function selectionBar(n) {
  return `<div class="op-selection">${line(`<strong>已选 ${n} 条</strong>`, btn("checkPage", "选本页"), btn("checkAll", "全选结果"), btn("clear", "清空"))}
    ${line(btn("apply", "已读", "read"), btn("apply", "未读", "unread"), btn("translate", "翻译"), btn("series", "连续查看"), btn("actions", "更多操作"))}</div>`;
}
export function moreActions() {
  return (
    line(
      ...Object.entries({
        start: "加入跟进",
        schedule: "调整时间",
        finish: "完成跟进",
        cancel: "取消跟进",
        note: "添加备注",
      }).map(([k, v]) => btn("apply", v, k)),
    ) +
    line(
      ...Object.entries({
        order: "复制订单号",
        product: "商品 ID",
        sku: "SKU ID",
        sellerSku: "商家 SKU",
        id: "评价 ID",
        text: "评价原文",
        zh: "中文译文",
        table: "复制表格",
      }).map(([k, v]) => btn("copyMany", v, k)),
    )
  );
}
export function presetList(items) {
  const recent = [...items]
    .filter((x) => x.used)
    .sort((a, b) => b.used - a.used)
    .slice(0, 4);
  return (
    (recent.length ? muted("最近使用") + line(...recent.map((f) => btn("preset", f.name, f.id, "chip"))) : "") +
      [...items]
        .sort((a, b) => Number(!!b.pin) - Number(!!a.pin))
        .map(
          (f) =>
            `<div class="op-block"><strong>${esc(f.name)}</strong>${line(
              btn("preset", "使用", f.id),
              btn("rename", "改名", f.id),
              btn("overwrite", "以当前条件更新", f.id),
              btn("pinFilter", f.pin ? "取消置顶" : "置顶", f.id),
              btn("move", "上移", f.id),
              btn("deleteFilter", "删除", f.id),
            )}</div>`,
        )
        .join("") || muted("设置筛选条件后，点击「保存」创建常用方案。")
  );
}
function bilingual(row, field, prefs, version) {
  const text = sourceText(row, field, version),
    zh = translation(row, field, version);
  if (!text) return "";
  const original = `<p class="op-text" dir="auto">${esc(text)}</p>`;
  const translated = zh ? `<p class="op-zh">${esc(zh)}</p>` : "";
  return `<div class="op-copy">${prefs.display === "first" && zh ? translated + "<details><summary>原文</summary>" + original + "</details>" : original + (prefs.display === "original" ? "" : translated)}</div>`;
}
function media(version) {
  return version.media.length
    ? `<div class="op-media">${version.media
        .map((m, i) =>
          m.kind === "video"
            ? `<video controls preload="none" src="${esc(m.url)}"></video>`
            : `<button data-a="image" data-k="${i}"><img alt="顾客图片 ${i + 1}" loading="lazy" referrerpolicy="no-referrer" src="${esc(m.url)}"></button>`,
        )
        .join("")}</div>`
    : "";
}
function status(r) {
  const f = r.follow;
  return line(
    pill(replies[r.reply.status]),
    f.state !== "none" ? pill(statuses[f.state]) : "",
    f.state === "open" && f.due
      ? pill((f.due < day() ? "已逾期 · " : f.due === day() ? "今日 · " : "") + f.due, "amber")
      : "",
    r.notes.length ? muted("备注 " + r.notes.length) : "",
  );
}
const starLine = (r, v) =>
  line(
    r.unread ? '<i class="op-dot" title="未读"></i>' : "",
    `<strong class="op-star">${v.rating ? "★".repeat(v.rating) + "☆".repeat(5 - v.rating) : "评分未知"}</strong>`,
    muted(stamp(r.created)),
  );
function product(r) {
  return `<strong class="op-product">${esc(r.product.title || r.product.productId)}</strong>${muted([r.product.variant, r.product.sellerSku].filter(Boolean).join(" · "))}`;
}
export function card(r, hit, q, prefs, bulk, checked, task, ro) {
  const v = current(r),
    f = r.follow;
  const change =
    r.versions.length > 1
      ? line(
          btn("detail", v.changes.join(" · "), r.id, "accent"),
          muted(r.versions.at(-2).rating + " → " + v.rating),
          r.fellAgain ? pill("升星后回落", "amber") : "",
        )
      : "";
  const match = hit?.label
    ? `<div class="op-hit">${esc(hit.label)}${hit.past ? " · " + stamp(hit.past) : ""}　${highlights(hit.value, searchTerms(q.value, q.mode))}</div>`
    : "";
  const taskAction =
    task?.status === "manual"
      ? btn("manual", "人工处理", task.id)
      : r.reply.text
        ? btn("reply", "查看回复")
        : btn("locate", "定位原评");
  return `<article class="op-card" data-row="${esc(r.id)}">
    ${bulk ? `<label class="op-check"><input type="checkbox" data-check="${esc(r.id)}" ${checked ? "checked" : ""}/>选择</label>` : ""}
    ${starLine(r, v)}${change}${product(r)}${match}
    ${bilingual(r, "text", prefs) || muted("顾客未填写文字")}
    ${v.extra ? muted("追评") + bilingual(r, "extra", prefs) : ""}
    ${!bulk ? media(v) : ""}${status(r)}
    ${f.state === "open" && f.subject ? muted(f.subject) : ""}
    ${r.notes.length ? `<div class="op-note">内部 · ${esc(r.notes.at(-1).text)}</div>` : ""}
    ${
      bulk
        ? ""
        : line(
            btn("detail", "完整详情", r.id, "solid"),
            ro ? "" : taskAction,
            ro
              ? ""
              : btn(
                  r.order?.id && !r.order.conflict ? "order" : "link",
                  r.order?.conflict ? "待核实" : r.order?.id ? "查看订单" : "核对订单",
                ),
            btn("more", "更多"),
          )
    }
    </article>`;
}
export function rowActions(r, ro) {
  const f = r.follow;
  return (
    line(
      btn("onlyProduct", "只看该商品"),
      r.product.skuId ? btn("onlySku", "只看该规格") : "",
      ro ? "" : btn("product", "商品资料"),
      btn("copyRow", "复制评价信息"),
    ) +
    (ro
      ? ""
      : line(
          btn("locate", "定位原评"),
          btn("translate", "翻译"),
          btn("apply", r.unread ? "标记已读" : "标记未读", r.unread ? "read" : "unread"),
          btn("apply", "添加备注", "note"),
          btn(
            "apply",
            f.state === "open" ? "更新跟进" : f.state === "done" ? "重新跟进" : "加入跟进",
            f.state === "open" ? "schedule" : f.state === "done" ? "reopen" : "start",
          ),
          f.state === "open" ? btn("apply", "完成跟进", "finish") + btn("apply", "取消跟进", "cancel") : "",
        ))
  );
}
export function timeline(r, ro) {
  const entries = [
    ...r.events.map((e) => ({
      at: e.at,
      html: `<strong>${esc(e.kind)}</strong>${e.reply ? `<p dir="auto">${esc(e.reply.text)}</p>` : ""}${e.follow ? muted([e.follow.subject, e.follow.due, e.follow.result].filter(Boolean).join(" · ")) : ""}`,
    })),
    ...r.versions.map((v, i) => ({
      at: v.at,
      html: `<strong>${i ? v.changes.map(esc).join(" · ") : "首次记录"}　${v.rating ?? "—"} 星</strong>
      ${muted(v.modified ? "修改 " + stamp(v.modified) : "发现时间")}
      <details data-version="${i + 1}"><summary>查看此版本</summary>${bilingual(r, "text", {}, i + 1)}${bilingual(r, "extra", {}, i + 1)}${media(v)}
      ${ro ? "" : btn("version", "翻译该版本", i + 1)}</details>`,
    })),
  ];
  return entries
    .sort((a, b) => b.at - a.at)
    .map((e) => `<div class="op-event">${muted(stamp(e.at))}<br>${e.html}</div>`)
    .join("");
}
export function detail(r, index, total, prefs, seen, ro, task) {
  const v = current(r),
    before = r.versions[seen - 1],
    o = r.order;
  const previous =
    before && before !== v && seen < r.versions.length
      ? `<div class="op-info"><b>上次查看后更新 ${r.versions.length - seen} 次</b>
    <p>${esc(compare(before, v).join(" · ") || "期间有变动，当前内容已恢复")}</p>
    ${muted("上次 " + before.rating + " 星 · " + stamp(before.at))}<p>${esc(before.text)} ${esc(before.extra)}</p></div>`
      : "";
  const notes = r.notes
    .slice()
    .reverse()
    .map(
      (n) => `<div class="op-note">${muted(stamp(n.edited || n.at) + (n.edited ? " 已编辑" : ""))}
    <p>${esc(n.text)}</p>${line(btn("copyNote", "复制", n.id), ro ? "" : btn("editNote", "编辑", n.id) + btn("removeNote", "删除", n.id))}</div>`,
    )
    .join("");
  return `<article data-row="${esc(r.id)}" class="op-detail">
    <div class="op-pager">${btn("closeDetail", "‹ 返回")}${muted(index + 1 + " / " + total)}
      ${index ? btn("prev", "上一条") : ""}${index < total - 1 ? btn("next", "下一条") : ""}</div>
    ${starLine(r, v)}${status(r)}${previous}${product(r)}
    ${line(
      ...Object.entries({ id: "评价", product: "商品", sku: "SKU", sellerSku: "商家 SKU" }).map(([key, name]) => {
        const val =
          key === "id"
            ? r.id
            : key === "product"
              ? r.product.productId
              : key === "sku"
                ? r.product.skuId
                : r.product[key];
        return val ? btn("copyText", name + " " + val, val) : "";
      }),
    )}
    ${r.improvedAt ? pill("改善历程　" + r.versions.map((x) => x.rating || "—").join(" → ")) : ""}
    ${Object.entries(textFields)
      .map(([k, title]) => {
        const raw = sourceText(r, k),
          zh = translation(r, k);
        if (!raw)
          return k === "extra"
            ? ""
            : `<h3>${title}</h3>${muted(k === "text" ? "仅星级或媒体" : "尚未获取已发布回复正文")}`;
        return `<h3>${title}</h3>${bilingual(r, k, prefs)}${line(btn("copyText", "原文", raw), zh ? btn("copyText", "译文", zh) + btn("copyBoth", "双语", k) : "", ro ? "" : btn("single", zh ? "重新翻译" : "翻译", k))}`;
      })
      .join("")}${media(v)}
    ${r.reply.time ? muted("回复于 " + stamp(r.reply.time)) : ""}
    ${task?.status === "manual" && !ro ? btn("manual", "进入人工处理", task.id, "solid") : ""}
    <h3>关联订单</h3>
    ${o?.id ? `<p>${esc(o.id)} · ${esc(o.source)} · ${stamp(o.verifiedAt)}</p>` : muted("未核实订单")}
    ${o?.conflict ? pill("来源冲突，请重新核对 · " + o.conflict, "amber") : ""}
    ${line(
      o?.id && !o.conflict
        ? (ro ? "" : btn("order", "查看订单") + btn("listOrder", "复制并查单")) +
            btn("sameOrder", "同单评价") +
            btn("copyText", "复制订单号", o.id)
        : "",
      ro ? "" : btn("link", "核对订单") + (o?.id ? btn("unlink", "解除关联") : ""),
    )}
    <h3>处理操作</h3>${rowActions(r, ro)}
    ${muted([r.follow.subject, r.follow.result].filter(Boolean).join(" · "))}
    <h3>内部备注 · ${r.notes.length}</h3>${notes || muted("暂无备注")}
    <h3>处理时间线</h3>${timeline(r, ro)}</article>`;
}
export function orderFacts(ctx, facts, report) {
  if (!ctx.order) return muted("订单查询页 · 打开详情后可查同单评价");
  return `<div class="op-info">${line(btn("copyText", "订单 " + ctx.order, ctx.order), btn("refreshOrder", "刷新"), btn("csv", "报表核对"))}
    ${
      facts
        ? `${facts.visible ? pill("页面显示 · " + facts.visible) : ""}
      <p>订单 ${esc(facts.order || "未获取")} · 物流 ${esc(facts.shipping || "未获取")} · 售后 ${esc(facts.afterSales || "未获取")}</p>
      ${muted("本店订单页 · " + stamp(facts.at))}`
        : muted("未核实页面状态，请等订单详情加载后刷新。")
    }
    ${
      report
        ? `<p>${muted("本店报表 · 导出于 " + stamp(report.at))}</p>
      <p>订单 ${esc(report.order || "未知")} · 物流 ${esc(report.shipping || "未知")} · 售后 ${esc(report.afterSales || "未知")}</p>`
        : ""
    }</div>`;
}
export function syncView(ctx, meta, count) {
  const job = meta.job;
  const full = meta.lastFullScan;
  const todayDone = meta.daily === day();
  const running = job?.status === "running";
  const progress = job?.total && job.pageSize ? ` · 第 ${job.page} / ${Math.ceil(job.total / job.pageSize)} 页` : "";
  const { merged, gaps } = coverageSummary(meta.coverage);
  return `<h2>数据同步</h2>${muted(ctx.shop.market + " · " + ctx.shop.shopId)}
    <div class="op-block"><h3>评价档案</h3>
    <p>按店铺保存评价、处理记录和译文。首次导入包含已回复的历史评价，不发送回复。每天首次打开评分页补查最近 15 天，使用独立后台标签页。</p>
    ${
      !meta.enabled
        ? `<p>仅在已获准读取并保存本店评价时启用。平台上传需另行配对。</p>${ctx.kind === "rating" ? btn("enable", "启用并同步历史", "", "solid") : muted("请先打开本店的商品评分页。")}`
        : `${line(muted("最近完成 " + stamp(meta.lastScan)), running ? "" : btn("scan", "补充历史"), todayDone ? pill("今日已补查近 15 天") : running || job?.status === "paused" ? "" : btn("daily", "补查近 15 天"))}
    ${
      job
        ? `<div class="op-info">${job.kind === "history" ? "历史" : "日常"}同步 · ${{ running: "进行中", paused: "已暂停", done: "已完成" }[job.status]}${progress} · 已核对 ${job.count} 条
    ${job.unknown ? `<p>${job.unknown} 条时间未知，日期覆盖待核实</p>` : ""}
    ${job.unverified ? muted("尚有 " + job.unverified + " 条早期跟进未核实") : ""}
    ${job.error ? `<p>${esc(job.error)}</p>` : ""}
    ${job.status === "running" ? btn("pauseScan", "暂停") : job.status === "paused" ? btn("resume", "继续同步") : ""}</div>`
        : ""
    }
    ${
      full
        ? `<h3>最近一次全量核对</h3>
      <p>${Number.isInteger(full.total) ? "后台总数 " + full.total + " · " : ""}读取 ${full.raw} · 去重后 ${full.count}</p>
      ${full.duplicates ? muted("跨页重复 " + full.duplicates + " 条，已按评价 ID 合并") : ""}
      ${full.gap ? `<p>${pill("相差 " + Math.abs(full.gap) + " 条，待核实", "amber")}</p>${muted("后台显示的总数与可读取的评价数量不一致。已保存实际读取的内容，可稍后补查。")}` : ""}`
        : ""
    }
    <details><summary>已查区间与缺口${gaps.length ? " · 待查 " + gaps.length + " 段" : ""}</summary>
      ${merged.map((c) => `<p>${esc(c.from || "可获取起点")} 至 ${esc(c.to)}</p>`).join("") || "没有完整同步记录"}
      ${gaps.map((s) => `<p>尚未核查 · ${esc(s)}</p>`).join("")}
      ${meta.coverage?.some((c) => c.unknown) ? muted("有记录未提供发布时间，无法核实所属区间。") : ""}</details>`
    }</div>
    ${
      meta.enabled
        ? `<div class="op-block"><h3>自研平台</h3>
      <p>${meta.pair ? "企业 " + esc(meta.enterprise) + " · 待上传 " + count + " 条" : "未配对 · 仅本店保存"}</p>
      ${muted("最近回执 " + stamp(meta.lastAck))}<p>${esc(meta.uploadError)}</p>
      ${line(meta.pair ? btn("health", "检查连接") + btn("send", "立即补传") + btn("unpair", "解除配对") : btn("pair", "连接平台"))}</div>
      ${line(btn("preferences", "中文对照设置"), btn("disable", "停用本店同步"))}`
        : ""
    }`;
}
