import { pinControls, destination } from "../../../app/navigation/routes.js";
import { $, sendMessage } from "../../../shared/ui/ui.js";
import { query, batchLookup, fields, ids, untranslated } from "./query.js";
import { coverageSummary } from "./history.js";
import { reportFacts } from "../../orders/report.js";
import { translation, pendingText, sourceText } from "./translation-queue.js";
import { current, low } from "./record.js";
import * as ui from "./views.js";
const { btn, esc } = ui;
const pageSize = 20;
const names = {
  read: "标记已读",
  unread: "标记未读",
  start: "加入跟进",
  schedule: "调整跟进",
  reopen: "重新跟进",
  finish: "完成跟进",
  cancel: "取消跟进",
  note: "添加内部备注",
  editNote: "编辑备注",
  removeNote: "删除备注",
  unlink: "解除关联",
};
function copy(text) {
  if (!text) throw Error("未获取可复制的内容");
  return navigator.clipboard.writeText(String(text));
}
function tableLine(r) {
  return [
    ids(r).order,
    r.id,
    r.product.title,
    r.product.variant,
    r.rating,
    current(r).text,
    translation(r, "text"),
    r.reply.text,
  ]
    .map((x) =>
      String(x ?? "")
        .replace(/[\n\r\t]+/g, " ")
        .replace(/^\s*[=+@-]/, "'$&"),
    )
    .join("\t");
}
function collect(rows, k) {
  if (k === "table") return "订单号\t评价ID\t商品\t规格\t星级\t评价\t中文\t回复\n" + rows.map(tableLine).join("\n");
  const values = rows
    .map((r) => (k === "text" ? current(r).text : k === "zh" ? translation(r, "text") : ids(r)[k]))
    .filter(Boolean);
  return (["text", "zh"].includes(k) ? values : [...new Set(values)]).join("\n");
}
function modal(title, body, label, save) {
  const dialog = $("op-dialog");
  if (dialog.open) dialog.close();
  dialog.innerHTML = `<form><div class="op-head"><h2>${esc(title)}</h2>${btn("dismiss", "关闭")}</div>
    ${body}<div role="alert" class="op-error"></div>${save ? `<button type="submit" class="button primary">${esc(label)}</button>` : ""}</form>`;
  dialog.onsubmit = async (e) => {
    e.preventDefault();
    const form = e.target;
    const formData = new FormData(form);
    const data = Object.fromEntries(formData);
    if (form.querySelector(".op-choices"))
      for (const name of ui.multiFields) {
        const values = formData.getAll(name);
        data[name] = values.length ? values : undefined;
      }
    e.submitter.disabled = true;
    try {
      await save(data, form);
      if (dialog.contains(form)) dialog.close();
    } catch (err) {
      form.querySelector(".op-error").textContent = err.message;
    } finally {
      e.submitter.disabled = false;
    }
  };
  dialog.showModal();
}

export function archivePanel({ notify, show, task, handle, viewProduct, currentTab, goTab, verify }) {
  const root = $("view-archive"),
    main = $("main-content"),
    dialog = $("op-dialog"),
    entry = $("op-entry");
  let ctx,
    meta = {},
    count = 0,
    rows = [],
    catalog = new Map(),
    q = { scope: "all" },
    prefs = {},
    page = 0,
    bulk = false,
    selected = new Map();
  let result = [],
    base = [],
    seq = [],
    index = -1,
    stack = [],
    seen = 0,
    detailScroll = 0,
    menuRow = null,
    failed,
    lastAction,
    report;
  let epoch = 0,
    refreshId = 0,
    dirty = false,
    timer,
    facts,
    orderReport;
  const call = async (action, payload) => {
    const when = epoch;
    const result = await sendMessage({ type: "ARCHIVE", key: ctx?.key, action, payload });
    if (epoch !== when) throw Error("页面已切换，请在当前店铺重试");
    return result;
  };
  const guard = (fn) => async (e) => {
    try {
      await fn(e);
    } catch (err) {
      notify(err.message);
    }
  };
  const get = (id) => rows.find((r) => r.id === id);
  const refs = (list) => list.map(({ id, revision }) => ({ id, revision }));
  const savePrefs = () => call("prefs", { prefs });
  const activeRows = () => (menuRow ? [get(menuRow)].filter(Boolean) : rows.filter((r) => selected.has(r.id)));
  function currentSelection() {
    const list = menuRow ? refs(activeRows()) : [...selected].map(([id, revision]) => ({ id, revision }));
    if (!list.length) throw Error("请先选择评价");
    return list;
  }
  function state() {
    return { q, page, bulk, selection: [...selected], scroll: main.scrollTop, seq, index, seen, detailScroll };
  }
  function restore(s) {
    q = s.q;
    page = s.page;
    bulk = s.bulk;
    selected = new Map(s.selection);
    seq = s.seq;
    index = s.index;
    seen = s.seen;
    detailScroll = s.detailScroll;
    if (currentTab() === "archive") show();
    paint();
    main.scrollTop = s.scroll;
  }
  const sessionKey = () => "ops.session." + new URLSearchParams(location.search).get("tabId") + ":" + ctx.key;
  function persist() {
    if (ctx?.enabled && !root.hidden && chrome.storage?.session)
      void chrome.storage.session.set({ [sessionKey()]: { state: state(), stack } });
  }
  window.addEventListener("pagehide", persist);
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) persist();
  });
  function reset() {
    clearTimeout(timer);
    timer = null;
    dirty = false;
    facts = orderReport = null;
    ctx = null;
    meta = {};
    rows = [];
    prefs = {};
    catalog.clear();
    page = 0;
    selected.clear();
    bulk = false;
    seq = [];
    index = -1;
    stack = [];
    q = { scope: "all" };
    report = failed = lastAction = menuRow = null;
    root.replaceChildren();
    dialog.close();
    entry.hidden = true;
    $("op-count").hidden = true;
    $("op-manual").hidden = true;
    $("op-fix").hidden = true;
  }
  function openScope(scope, opts = {}, push = true) {
    if (push) {
      stack.push(state());
      if (stack.length > 20) stack.shift();
    }
    index = -1;
    seq = [];
    page = 0;
    bulk = false;
    selected.clear();
    q = { scope, ...opts };
    report = null;
    menuRow = null;
    show();
    paint();
    main.scrollTop = 0;
  }
  async function connect(force = false) {
    const run = ++epoch;
    if (force) reset();
    let info;
    try {
      info = await call("open");
    } catch (error) {
      if (run === epoch) {
        reset();
        verify(null, error.message);
        root.textContent = error.message;
      }
      return;
    }
    if (run !== epoch || !info.key) return;
    if (info.key !== ctx?.key) reset();
    ctx = info;
    verify(info);
    const saved = info.enabled && (await chrome.storage.session.get(sessionKey()))[sessionKey()];
    if (run !== epoch) return;
    const route = destination(ctx, saved);
    const panelPin = info.pin?.startsWith("panel:");
    q = { scope: route.scope || (info.enabled ? "all" : "sync") };
    if (q.scope === "order") q.order = ctx.order;
    goTab(route.tab);
    if (!info.enabled) {
      paint();
      return;
    }
    if (["listings", "products", "inventory", "publish", "jobs"].includes(route.tab)) return;
    await load();
    if (
      run === epoch &&
      saved &&
      !ctx.readOnly &&
      !panelPin && (!info.pin || info.pin === saved.state.q.scope) && route.tab === "archive" &&
      (info.kind !== "order" || saved.state.q.order === info.order)
    ) {
      stack = saved.stack;
      restore(saved.state);
      await chrome.storage.session.remove(sessionKey());
    }
  }
  async function load() {
    const expected = epoch,
      id = ++refreshId;
    if (!ctx?.enabled) return;
    const state = await call("load");
    const incremental = Number.isSafeInteger(meta.sequence);
    let all = [],
      after = "",
      since = meta.sequence;
    for (;;) {
      if (expected !== epoch || id !== refreshId) return;
      if (incremental && since >= state.meta.sequence) break;
      const chunk = (await call("rows", { after, since })).rows;
      all.push(...chunk);
      if (chunk.length < 100) break;
      after = chunk.at(-1).id;
      if (incremental) since = chunk.at(-1).sequence;
    }
    if (expected !== epoch || id !== refreshId) return;
    if (incremental) {
      const updates = new Map(all.map((r) => [r.id, r]));
      all = updates.size ? rows.filter((r) => !updates.has(r.id)).concat([...updates.values()]) : rows;
    }
    meta = state.meta;
    ctx.pin = meta.pin;
    facts = state.facts;
    count = state.count;
    rows = all;
    prefs = meta.prefs || {};
    catalog.clear();
    for (const doc of state.products) for (const pid of doc.productIds) catalog.set(pid, doc);
    const unseen = rows.filter((r) => low(r) && r.unread).length;
    $("op-count").textContent = String(unseen);
    $("op-count").hidden = !unseen;
    entry.hidden = false;
    entry.innerHTML = `<details><summary>今日动态 · 低星未读 ${unseen}</summary>${ui.dynamic(rows)}</details>${btn("taskSearch", "查询任务")}`;
    $("op-manual").hidden = false;
    updatePin();
    dirty = false;
    if (document.activeElement?.closest("#op-search")) dirty = true;
    else paint();
  }
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      load().catch(() => connect(true));
    }, 600);
  }
  const { update: updatePin, toggle: togglePin } = pinControls({
    button: $("op-fix"), active: currentTab, context: () => ctx, scope: () => q.scope,
    save: async pin => {
      await call("pin", { pin });
      meta.pin = pin;
      paint();
    },
    follow: route => route.scope === "order" ? openScope("order", { order: ctx.order }, false) : goTab(route.tab),
  });
  $("op-fix").addEventListener("click", guard(togglePin));
  chrome.runtime.onMessage.addListener((m) => {
    if (m.type === "ARCHIVE_CHANGED" && m.key === ctx?.key && currentTab() !== "listings") schedule();
    if (String(m.tabId) !== new URLSearchParams(location.search).get("tabId")) return;
    if (m.type === "ARCHIVE_CONTEXT") void connect(true).catch((e) => notify(e.message));
    if (m.type === "ARCHIVE_ACTIVE" && !ctx) void connect(true).catch(e => notify(e.message));
    if (m.type === "ARCHIVE_ACTIVE" && ctx) {
      const old = ctx;
      void call("open")
        .then((fresh) => {
          if (old !== ctx) return;
          if (
            fresh.key !== old.key ||
            fresh.kind !== old.kind ||
            fresh.order !== old.order ||
            fresh.readOnly !== old.readOnly ||
            old.enabled !== fresh.enabled ||
            old.pin !== fresh.pin
          )
            return connect(true);
          if (ctx.enabled && currentTab() !== "listings") return load();
        })
        .catch(() => {
          if (ctx === old) void connect(true).catch((e) => notify(e.message));
        });
    }
  });
  function linked(r) {
    return task()?.reviews?.find(
      (t) =>
        t.platformReview?.reviewId === r.id &&
        t.source?.shopId === ctx.shop.shopId &&
        t.source.market === ctx.shop.market,
    );
  }
  function runQuery() {
    const eligible = q.scope === "task" ? rows.filter(linked) : rows;
    const found = query(eligible, q, catalog);
    base = found.base;
    result = found.result;
    page = Math.min(page, Math.max(0, Math.ceil(result.length / pageSize) - 1));
  }
  function paint() {
    if (!ctx) return;
    const scroll = main.scrollTop;
    const ro = ctx.readOnly;
    const name = {
      all: "全部评价",
      low: "低星评价",
      up: "改善记录",
      follow: "跟进管理",
      order: "订单关联",
      sync: "数据同步",
      manual: "待人工查询",
      task: "任务查询",
    }[q.scope];
    const head = `<div class="op-head">${stack.length ? btn("back", "‹ 返回") : ""}<h2>${name}</h2>
      ${ctx.enabled && !ro ? btn("pin", meta.pin ? "取消固定" : "固定") + btn("sync", "同步") : ""}</div>
      ${ctx.returnable ? btn("original", "返回原评价页") : ""}
      ${ro ? '<p class="op-muted">同店只读查看，回复任务仍在原页运行。</p>' : ""}`;
    if (!ctx.enabled && q.scope === "order") {
      root.innerHTML = head + '<p class="op-muted">请先在本店商品评分页启用评价档案，再查询关联评价。</p>';
      return;
    }
    if (!ctx.enabled || q.scope === "sync") {
      root.innerHTML =
        (ctx.enabled ? (stack.length ? btn("back", "‹ 返回") : btn("scope", "‹ 全部评价", "all")) : "") +
        ui.syncView(ctx, meta, count);
      return;
    }
    const r = get(seq[index]);
    if (index >= 0 && r) {
      root.innerHTML = head + ui.detail(r, index, seq.length, prefs, seen, ro, linked(r));
    } else {
      runQuery();
      const total = result.length;
      const pageRows = result.slice(page * pageSize, (page + 1) * pageSize);
      const missing = base.filter(untranslated);
      const num =
        q.scope === "all" ? 0 : query(rows, { value: q.value, field: q.field, scope: "all" }, catalog).result.length;
      const coverage = meta.coverage?.[0];
      const { gaps } = coverageSummary(meta.coverage);
      const scope = q.scope === "all" ? "" : btn("global", "查全店" + (q.value ? " " + num + " 条" : ""));
      const status = `<div class="op-muted">${coverage ? "最近核查 " + (esc(coverage.from) || "可获取起点") + " 至 " + esc(coverage.to) : "尚无完整覆盖记录"}${coverage?.unknown ? " · 有未知日期" : ""}${ro ? "" : btn("sync", "查看覆盖 / 补查")}</div>`;
      root.innerHTML =
        head +
        (ctx.kind === "order" ? ui.orderFacts(ctx, facts, orderReport) : "") +
        ui.bar(ctx, q, prefs, meta, rows) +
        (scope || q.scope === "low"
          ? `<div class="op-line">${scope}${q.scope === "low" ? btn("notice", "今日到期", "due") : ""}</div>`
          : "") +
        (q.value && missing.length && !ro
          ? `<div class="op-info">筛选范围内还有 ${missing.length} 条未译 ${btn("retryQuery", "补译后重查")}</div>`
          : "") +
        (report ? `<div class="op-info">${esc(report.summary)}${btn("report", "逐行结果")}</div>` : "") +
        ui.toolbar(q, total, bulk, ro) +
        (failed?.length
          ? `<div class="op-info">${btn("retryBatch", "重试失败 " + failed.length + " 条")}${failed.map((f) => `<p>${esc(f.id)} · ${esc(f.error)}</p>`).join("")}</div>`
          : "") +
        (bulk ? ui.selectionBar(selected.size) : "") +
        (pageRows
          .map(({ row, hit }) => ui.card(row, hit, q, prefs, bulk, selected.has(row.id), linked(row), ro))
          .join("") ||
          `<div class="op-empty"><h3>${rows.length ? "当前条件没有匹配评价" : "本店暂无已同步记录"}</h3>
           <p>${q.field === "order" && !rows.some((r) => ids(r).order) ? "当前记录缺少可核实的订单号。" : "请核对搜索范围、筛选条件及同步覆盖。"}</p>${gaps.length ? `<p>尚未核查 · ${esc(gaps.slice(0, 3).join("、"))}</p>` : ""}</div>`) +
        (total > pageSize
          ? `<div class="op-pager">${page ? btn("prevPage", "上一页") : ""}${page + 1} / ${Math.ceil(total / pageSize)}${(page + 1) * pageSize < total ? btn("nextPage", "下一页") : ""}</div>`
          : "") +
        status;
    }
    main.scrollTop = scroll;
  }
  async function execute(selectedRows, action) {
    const { result: res } = await call("batch", { selected: selectedRows, action });
    failed = res.failed;
    lastAction = action;
    for (const ref of selectedRows) selected.delete(ref.id);
    await load();
    if (res.conflicts.length)
      modal(
        "部分评价已更新",
        `<p>以下 ${res.conflicts.length} 条评价已跳过，请核对最新内容后重新勾选。</p><p>${res.conflicts.map(esc).join("、")}</p>`,
      );
    if (res.failed.length || res.conflicts.length || selectedRows.length > 1)
      notify(
        `成功 ${res.changed} · 跳过 ${res.skipped} · 记录有变 ${res.conflicts.length} · 失败 ${res.failed.length} ${res.failed[0]?.error || ""}`,
      );
    else notify(res.changed ? "已保存" : "记录状态未变");
  }
  async function view(i) {
    const row = get(seq[i]);
    if (!row) return;
    const previous = row.lastSeen;
    index = i;
    seen = previous;
    paint();
    main.scrollTop = 0;
    if (!ctx.readOnly) {
      const { result: read } = await call("batch", { selected: refs([row]), action: { type: "view" } });
      if (read.changed && selected.get(row.id) === row.revision) selected.set(row.id, row.revision + 1);
      if (prefs.auto !== false && prefs.display !== "original") {
        for (const field of ["text", "extra"]) {
          if (seq[index] !== row.id) break;
          if (pendingText(row, field))
            try {
              await call("single", { id: row.id, field });
            } catch (e) {
              notify(e.message);
              break;
            }
        }
      }
      await load();
    }
  }
  function newQuery(updates) {
    Object.assign(q, updates);
    selected.clear();
    page = 0;
    paint();
    main.scrollTop = 0;
  }
  function saveFilter(id) {
    const existing = prefs.filters?.find((x) => x.id === id);
    if (q.ids || q.scope === "order") throw Error("临时编号清单无法保存为常用筛选");
    modal(
      "保存常用筛选",
      `<input required maxlength="40" name="name" placeholder="例如 近七天未读低星" value="${esc(existing?.name)}">`,
      "保存",
      async (data) => {
        const value = {
          id: id || crypto.randomUUID(),
          q: structuredClone(q),
          name: data.name.trim(),
          used: Date.now(),
        };
        if (!value.name) throw Error("请填写名称");
        if (existing) Object.assign(existing, value);
        else (prefs.filters ||= []).push(value);
        await savePrefs();
        paint();
      },
    );
  }
  function search(event) {
    event.preventDefault();
    const values = Object.fromEntries(new FormData(event.target));
    if (!values.value.trim()) values.field = "auto";
    newQuery(values);
  }
  root.addEventListener("submit", search);
  root.addEventListener("input", (e) => {
    if (e.target.name !== "value") return;
    const el = $("op-suggestions"),
      value = e.target.value.trim();
    el.hidden = !value;
    if (!value) {
      e.target.form.elements.field.value = "auto";
      return;
    }
    const { result: list } = query(rows, { value, field: e.target.form.elements.field.value }, catalog);
    const labels = new Map();
    for (const { hit } of list)
      if (hit.label) for (const name of hit.label.split("、")) labels.set(name, (labels.get(name) || 0) + 1);
    el.innerHTML =
      `<span class="op-muted">全店候选 · ${list.length} 条</span>` +
      [...labels]
        .slice(0, 5)
        .map(([k, n]) =>
          btn(
            "suggest",
            k + " " + n,
            Object.keys(fields).find((f) => fields[f] === k) || { 追评译文: "zh", 追评原文: "original" }[k] || "auto",
          ),
        )
        .join("");
  });
  root.addEventListener("paste", (e) => {
    const value = e.clipboardData?.getData("text/plain").trim();
    if (e.target.name === "value" && /[\n\t]|^\d+\s*[,，]/.test(value)) {
      e.preventDefault();
      batchSearch(value);
    }
  });
  root.addEventListener("change", (e) => {
    if (e.target.dataset.check) {
      const id = e.target.dataset.check;
      if (e.target.checked) selected.set(id, get(id).revision);
      else selected.delete(id);
      paint();
    } else if (e.target.name === "sort") newQuery({ sort: e.target.value });
  });
  function batchSearch(input = "") {
    modal(
      "批量精确查找",
      ui.select("field", ui.matchFields, q.field || "order", "编号类型") +
        `<label>表格列序号<input type="number" name="column" min="1" value="1"></label>
        <textarea required name="input" rows="7" placeholder="每行一个编号，或从 Excel 粘贴">${esc(input)}</textarea>`,
      "查找",
      ({ field, input, column }) => {
        const res = batchLookup(rows, input, field, Number(column) - 1);
        openScope("all", { ids: res.selected });
        report = {
          ...res,
          summary: `${res.report.length} 行中命中 ${res.report.filter((x) => x.state === "命中").length} 行 · ${res.selected.length} 条评价`,
        };
        paint();
      },
    );
  }
  async function act(e) {
    const image = e.target.closest?.(".op-media video");
    const button = e.target.closest?.("[data-a]");
    if (!button && !image) return;
    const a = image ? "video" : button.dataset.a,
      k = button?.dataset.k;
    const parent = (image || button).closest("[data-row]");
    if (parent) menuRow = parent.dataset.row;
    else if (!dialog.contains(button)) menuRow = null;
    const r = get(menuRow);
    const ro = ctx?.readOnly;
    const dismiss = () => {
      if (dialog.open) dialog.close();
    };
    const mark = async () => {
      if (!ro && r) await call("batch", { selected: refs([r]), action: { type: "view" } });
    };
    const openList = (scope) => openScope(scope, scope === "order" ? { order: ctx.order } : {});
    if (a === "dismiss") return dismiss();
    if (a === "enable" || a === "scan") {
      modal(
        a === "enable" ? "启用本店评价档案" : "补充同步历史",
        "<p>请确认有权限读取并保存评价。日期留空将读取全部可获取历史，含已回复评价。仅查询，不会发布回复。</p>" +
          ui.dates(),
        "确认并同步",
        async (data) => {
          await call(a, { ...data, kind: "history" });
          ctx.enabled = true;
          await load();
        },
      );
      return;
    }
    if (a === "pin") return togglePin();
    if (a === "refreshOrder") return load();
    if (a === "csv") {
      const origin = ctx;
      return modal(
        "核对订单报表",
        `<p>仅核对本店本单。需包含店铺 ID、站点和完整订单号，使用 UTF-8 CSV 或 TSV。原文件不会上传或保留。</p>
        <input required type="file" accept=".csv,.tsv" name="csv">
        <label>导出时间（报表无此列时填写，店铺当地时间）<input type="datetime-local" name="at"></label>`,
        "核对",
        async (data) => {
          if (data.csv.size > 20 * 1024 * 1024) throw Error("请选择不超过 20 MiB 的报表");
          const result = reportFacts(await data.csv.text(), origin.shop, origin.order, data.at);
          const actual = await call("open");
          if (origin !== ctx || actual.order !== origin.order) throw Error("当前订单已切换");
          if (orderReport && orderReport.at > result.at) throw Error("当前已显示更新的报表");
          orderReport = result;
          paint();
        },
      );
    }
    if (a === "health") {
      await call("health");
      notify("已确认本店的平台连接及授权");
      return;
    }
    if (a === "sync") return openList("sync");
    if (a === "daily") {
      await call("scan", { kind: "daily" });
      await load();
      return;
    }
    if (a === "resume") {
      await call("scan", { kind: "resume" });
      await load();
      return;
    }
    if (["pair", "unpair", "send", "disable", "pauseScan"].includes(a)) {
      if (
        a === "pair" &&
        !confirm("将授权范围内的本店评价原文、回复、版本、跟进及内部备注传给已配置的企业平台。确认已获授权并配对？")
      )
        return;
      if ((a === "disable" || a === "unpair") && !confirm("停止发送并移除待传队列？本店记录保留，重新配对将补传。"))
        return;
      await call(a);
      if (a === "disable") return connect(true);
      await load();
      return;
    }
    if (a === "scope") return openList(k);
    if (a === "back") return restore(stack.pop());
    if (a === "original") return call("back");
    if (a === "global")
      return openScope("all", { value: q.value, field: q.field, mode: q.mode, exclude: q.exclude, history: q.history });
    if (a === "taskSearch") return openList("task");
    if (a === "notice") return openScope(k === "up" ? "up" : k === "due" ? "follow" : "all", { notice: k });
    if (a === "star")
      return newQuery({ stars: q.stars?.includes(+k) ? q.stars.filter((s) => s !== +k) : [...(q.stars || []), +k] });
    if (a === "quick") return newQuery({ [k]: q[k] ? "" : k === "read" ? "unread" : "unsent" });
    if (a === "suggest") return newQuery({ value: $("op-search").elements.value.value, field: k });
    if (a === "reset") {
      q = { scope: q.scope, order: q.order };
      report = null;
      return newQuery({});
    }
    if (a === "removeFilter") {
      if (k === "ids") report = null;
      if (k === "range") (delete q.from, delete q.to);
      return newQuery({ [k]: undefined });
    }
    if (a === "removeValue") {
      const [name, idx] = k.split("/");
      const values = q[name].filter((_, i) => i !== +idx);
      return newQuery({ [name]: values.length ? values : undefined });
    }
    if (a === "filters")
      return modal("高级筛选", ui.filters(q, rows), "应用筛选", (data) => {
        if (data.range === "custom" && data.from && data.to && data.from > data.to)
          throw Error("起始日期不能晚于结束日期");
        if (data.range !== "custom") data.from = data.to = "";
        if (q.scope === "low" && data.improve?.includes("high")) throw Error("请切换至改善记录查看已升至四五星的评价");
        newQuery({ ...data, history: !!data.history });
      });
    if (a === "batchFind") return batchSearch();
    if (a === "report")
      return modal(
        "逐行结果",
        report.report.map((x) => `<p>${esc(x.value)} · ${x.state} ${x.count || ""}</p>`).join("") +
          btn("miss", "复制未命中项"),
      );
    if (a === "miss")
      return copy(
        report.report
          .filter((x) => x.state === "未命中")
          .map((x) => x.value)
          .join("\n"),
      );
    if (a === "save") return saveFilter();
    if (a === "saved") return modal("常用筛选", ui.presetList(prefs.filters || []));
    if (["preset", "overwrite", "rename", "move", "pinFilter", "deleteFilter"].includes(a)) {
      const list = prefs.filters,
        f = list.find((x) => x.id === k);
      if (a === "overwrite") return saveFilter(k);
      if (a === "rename")
        return modal("修改名称", `<input name="name" required value="${esc(f.name)}">`, "保存", async (d) => {
          f.name = d.name;
          await savePrefs();
          paint();
        });
      if (a === "preset") {
        dismiss();
        f.used = Date.now();
        openScope(f.q.scope, structuredClone(f.q));
      }
      if (a === "deleteFilter") list.splice(list.indexOf(f), 1);
      if (a === "pinFilter") f.pin = !f.pin;
      if (a === "move") {
        const pos = list.indexOf(f),
          before = list.slice(0, pos).findLastIndex((x) => !!x.pin === !!f.pin);
        if (before >= 0) {
          list.splice(pos, 1);
          list.splice(before, 0, f);
        }
      }
      await savePrefs();
      paint();
      if (a !== "preset") modal("常用筛选", ui.presetList(list));
      return;
    }
    if (a === "prevPage" || a === "nextPage") {
      page += a === "prevPage" ? -1 : 1;
      paint();
      main.scrollTop = 0;
      return;
    }
    if (a === "detail" || a === "series") {
      seq = result.map((x) => x.row.id).filter((id) => a === "detail" || selected.has(id));
      if (!seq.length) throw Error("请先勾选评价");
      detailScroll = main.scrollTop;
      return view(a === "detail" ? seq.indexOf(k) : 0);
    }
    if (a === "next" || a === "prev") return view(index + (a === "prev" ? -1 : 1));
    if (a === "closeDetail") {
      index = -1;
      seq = [];
      paint();
      main.scrollTop = detailScroll;
      return;
    }
    if (a === "bulk") {
      bulk = !bulk;
      selected.clear();
      paint();
      return;
    }
    if (a === "clear") {
      selected.clear();
      paint();
      return;
    }
    if (a === "checkAll" || a === "checkPage") {
      for (const { row } of a === "checkPage" ? result.slice(page * pageSize, page * pageSize + pageSize) : result)
        selected.set(row.id, row.revision);
      paint();
      return;
    }
    if (a === "actions") {
      currentSelection();
      return modal("批量管理", ui.moreActions());
    }
    if (a === "more") return modal("评价操作", ui.rowActions(r, ro));
    if (a === "apply" || a === "editNote" || a === "removeNote" || a === "unlink") {
      const type = a === "apply" ? k : a,
        list = currentSelection();
      dismiss();
      if (type === "read" || type === "unread") return execute(list, { type });
      const body = type === "removeNote" || type === "unlink" ? "<p>确认执行此操作？</p>" : ui.compose(type, r, k);
      return modal(names[type] + " · " + list.length + " 条", body, "确认", (data) =>
        execute(list, { type, noteId: k, ...data }),
      );
    }
    if (a === "date") {
      dialog.querySelector("[name=due]").value = k;
      return;
    }
    if (a === "retryBatch") return execute(failed, lastAction);
    if (a === "manual") {
      dismiss();
      await mark();
      return handle(k);
    }
    if (a === "product") {
      dismiss();
      return viewProduct(r.product.productId, r.id);
    }
    if (a === "reply") {
      modal("店铺已发布回复", `<p>${esc(r.reply.text)}</p><p>${esc(translation(r, "reply"))}</p>`);
      return mark();
    }
    if (a === "video") return mark();
    if (a === "image") {
      const v = r.versions[Number(button.closest("[data-version]")?.dataset.version) - 1] || current(r);
      modal(
        "顾客图片",
        `<img class="op-full" alt="顾客图片" referrerpolicy="no-referrer" src="${esc(v.media[+k].url)}">`,
      );
      return mark();
    }
    if (a === "onlyProduct" || a === "onlySku" || a === "sameOrder") {
      dismiss();
      return openScope(
        a === "sameOrder" ? "all" : q.scope === "low" ? "low" : "all",
        a === "sameOrder"
          ? { field: "order", value: r.order.id }
          : { product: r.product.productId, sku: a === "onlySku" ? r.product.skuId : "" },
      );
    }
    if (a === "copyMany" || a === "copyRow" || a === "copyText" || a === "copyNote" || a === "copyBoth") {
      const data =
        a === "copyMany"
          ? collect(activeRows(), k)
          : a === "copyRow"
            ? collect([r], "table")
            : a === "copyNote"
              ? r.notes.find((n) => n.id === k).text
              : a === "copyBoth"
                ? sourceText(r, k) + "\n" + translation(r, k)
                : k;
      await copy(data);
      dismiss();
      notify("已复制");
      return;
    }
    if (a === "link")
      return modal(
        "核对本店订单",
        `<p>请在本店订单页确认完整订单号、商品与规格一致。</p>
      <input required name="id" pattern="[0-9]{1,50}" value="${esc(ctx.order || r.order?.conflict || "")}" placeholder="完整订单号">
      <label><input type="checkbox" required> 已核对本店原始订单</label>`,
        "确认关联",
        (data) => execute(refs([r]), { type: "link", id: data.id, confirmed: true }),
      );
    if (a === "order" || a === "listOrder") {
      persist();
      await mark();
      const payload = { id: r.id, orderId: r.order?.id, list: a === "listOrder" };
      const response = await call("order", payload);
      if (response.copy) {
        await copy(response.copy);
        const opened = response.query ? await call("order", { ...payload, list: true, copied: true }) : response;
        notify(opened.unavailable ? "订单页暂时不可用，已复制本店订单号" : "已复制订单号，请在本店查询");
      }
      return;
    }
    if (a === "locate") {
      dismiss();
      return call("locate", { id: r.id });
    }
    if (a === "preferences")
      return modal("中文对照", ui.translationOptions(prefs), "保存", async (d) => {
        prefs.auto = !!d.auto;
        prefs.display = d.display;
        await savePrefs();
        paint();
      });
    if (a === "hideStats") {
      meta.translation = null;
      paint();
      return;
    }
    if (a === "version" || a === "single") {
      const version = a === "version" ? +k : null;
      const fields = version ? ["text", "extra"] : [k];
      return modal("本机翻译", ui.languages("auto"), "翻译", async (d) => {
        for (const field of fields)
          if (sourceText(r, field, version))
            await call("single", { id: r.id, version, field, language: d.language, force: true });
        await load();
      });
    }
    if (a === "translate" || a === "retryQuery") {
      const list = a === "retryQuery" ? base.filter(untranslated) : activeRows();
      if (!list.length) throw Error("请先选择评价");
      const missing = list.flatMap((r) => ["text", "extra"].filter((k) => pendingText(r, k))).length;
      return modal("批量翻译", ui.batchTranslation(list.length, missing), "开始翻译", async (d) => {
        const fields = d.reply ? ["text", "extra", "reply"] : ["text", "extra"];
        await call("translate", { ids: list.map((x) => x.id), fields, language: d.language, force: !!d.force });
        await load();
      });
    }
    if (a === "control") {
      if (k === "retry")
        return modal("仅重试失败项", ui.languages("auto"), "重试", (d) =>
          call("translationControl", { command: k, language: d.language }),
        );
      await call("translationControl", { command: k });
      await load();
    }
  }
  for (const node of [root, dialog, entry]) node.addEventListener("click", guard(act));
  $("op-manual").addEventListener("click", () => openScope("manual"));
  const markTask = async (item) => {
    if (
      !ctx?.enabled ||
      ctx.readOnly ||
      item?.source?.shopId !== ctx.shop.shopId ||
      item.source.market !== ctx.shop.market
    )
      return;
    const row = get(item.platformReview?.reviewId);
    if (row) await call("batch", { selected: refs([row]), action: { type: "view" } });
  };
  return {
    connect,
    activate: async () => {
      if (!ctx) return connect();
      if (dirty || ctx.enabled) return load();
      paint();
    },
    openScope,
    async resumeProduct(id) {
      if (!ctx?.enabled) return;
      const key = ctx.key;
      await load();
      if (ctx?.key !== key || currentTab() !== "archive") return;
      runQuery();
      if (!result.some(({ row }) => row.id === id)) {
        index = -1;
        seq = [];
        paint();
        notify("该评价已移出当前筛选，已返回原列表。");
      }
    },
    isOrder: () => q.scope === "order",
    openOrder() {
      if (!ctx) throw Error("请先打开已登录的店铺页面");
      openScope("order", { order: ctx.order });
    },
    updatePin,
    markTask,
  };
}
