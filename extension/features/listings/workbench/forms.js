import { draftReceipt } from "../publishing/copy.js";
import { button as b, check, e, heading, empty, copy, select, stamp } from "./ui.js";
import { actions, canSubmit } from "../adapters/capabilities.js";
import { phases, publishing } from "../tasks/model.js";
import { dimensions, productHeader, skuHeader, validateDraft } from "../publishing/drafts.js";

const labels = { ...dimensions, seller: "商家 SKU", price: "零售价", stock: "库存", title: "标题", description: "商品描述",
  images: "商品图片", status: "上架状态" };
export const field = (label, name, value = "", placeholder = "", type = "text") =>
  `<label class="ls-field">${e(label)}<input type="${type}" name="${name}" value="${e(value)}" placeholder="${e(placeholder)}" autocomplete="off"></label>`;
export const box = (label, name, value = "", placeholder = "", rows = 3) =>
  `<label class="ls-field">${e(label)}<textarea name="${name}" rows="${rows}" placeholder="${e(placeholder)}">${e(value)}</textarea></label>`;
const grid = str => `<div class="ls-grid">${str}</div>`;
const group = str => `<div class="wb-block">${str}</div>`;
const files = (label, kind = "images") =>
  `<label class="ls-field">${label}<input type="file" data-file="${kind}" ${kind === "images" ? 'multiple accept="image/jpeg,image/png"' : 'accept=".csv,.tsv,.txt"'}></label>`;
export function actionBar(id = "", rows = []) {
  const states = new Set(rows.map(r => r.status));
  return `<div class="wb-tools">${["stock", "price", "edit", "list", "delist"].filter(action => !states.size || action === "price" ||
    states.has(action === "list" ? "已下架" : "在售")).map(action =>
    b(action === "list" ? "listProduct" : action, { stock: "库存", price: "调价", edit: "编辑", list: "上架", delist: "下架" }[action], id)).join("")}</div>`;
}
function gallery(images) {
  return `<h3>商品图片 · ${images.length} / 9</h3>
    ${images.map((img, i) => `<div class="ls-asset"><img ${typeof img === "string" ? 'src="' + e(img) + '"' : 'data-asset="' + e(img.id) + '"'} alt="${i ? "附图" : "主图"}" referrerpolicy="no-referrer">
      <div><small>${i ? i + 1 : "主图"} · ${e(img.missing ? "缺少 " + img.name : img.name || "店铺原图")}</small><div class="wb-row">
      ${b("cover", "设主图", i, "", !i)}${b("previous", "前移", i, "", !i)}${b("nextImage", "后移", i, "", i === images.length - 1)}
      ${b("removeImage", "移除", i)}</div></div></div>`).join("")}
    ${files("添加图片 · JPG、PNG，每张不超过 10 MB")}`;
}
const dimFields = (p, prefix = "") => grid(Object.entries(dimensions).map(([key, title]) =>
  field(title, prefix + key, p?.[key], "按后台单位")).join(""));

export function stockSummary(v) {
  let count = 0, total = 0;
  v.rows.forEach((row, i) => row.skus.forEach((sku, j) => {
    total++;
    if (v.form["target" + i + "-" + j] === true) count++;
  }));
  return { count, text: `已选 ${count} 个 / 共 ${total} 个规格` };
}

export function maintenance(v) {
  const { rows, action, form: f } = v;
  const prices = action === "price";
  const rules = prices ? { set: "设置零售价", amount: "增减金额", percent: "增减百分比" } :
    { set: "设置库存", add: "增加库存", subtract: "减少库存", replenish: "补货至" };
  const spec = (row, s, i, j) => {
    const key = i + "-" + j;
    const checked = prices ? f["target" + key] !== false : f["target" + key] === true;
    return `<div class="ls-row${!prices && !checked ? " ls-unselected" : ""}">${check("target", key, s.name + " · " + (s.seller || "商家 SKU 待核实"), checked)}
      ${field(prices ? "当前零售价 " + (s.price ?? "未知") : (s.basis === "available" ? "可售库存 " : "展示库存 ") + (s.stock ?? "未知"),
        "value" + key, f["value" + key], "留空使用统一规则")}
      ${prices ? "" : `${s.skuId ? copy(s.skuId, "SKU ") : ""}<small>${e(s.inventoryProblem || s.warehouse || "仓库待核实")} · 锁定 ${e(s.locked ?? "未知")} · 总库存 ${e(s.total ?? "未知")} · ${stamp(s.stockAt)}</small>${s.skuId ? b("stockPage", "库存页核对", JSON.stringify([row.id, s.id])) : ""}`}
      ${prices && (s.promo || row.discount) ? '<small class="wb-warning">促销中 · 只修改零售价</small>' : ""}</div>`;
  };
  const scope = action === "stock" && stockSummary(v);
  let html = heading(actions[action]) + `<p>${rows.length} 款商品 · ${scope ?
    `<strong data-stock-summary aria-live="polite">${scope.text}</strong>` :
    `${rows.reduce((n, r) => n + r.skus.length, 0)} 个已读规格`}</p>`;
  if (action === "stock") html += `<div class="wb-tools">${b("restoreTargets", "仅原选择")}${b("onlyEmpty", "仅缺货")}${b("allTargets", "选择整款")}</div>
    <small>仅处理已勾选的规格。补货至只增加库存。逐行填写和导入表格使用指定目标值。</small>
    ${v.notice ? `<p class="wb-warning">${e(v.notice)}</p>` : ""}`;
  if (["price", "stock"].includes(action)) {
    html += group(grid(select("ruleMode", rules, f.mode || "set", "批量规则") +
      field(prices ? "金额 RM 或百分数" : "数量", "value", f.value, prices ? "例如 10 或 -5" : "非负整数")) +
      box("分规格粘贴 · 填写后只按表内目标执行", "table", f.table, "商品ID　SKU ID 或商家SKU　目标值", 2) + files("或选择 CSV", "table"));
    html += rows.map((row, i) => group(`<strong>${e(row.title)}</strong>${copy(row.id)}${row.skus.map((s, j) => ({ s, j }))
      .sort((a, b) => prices ? 0 : Number(f["target" + i + "-" + b.j]) - Number(f["target" + i + "-" + a.j]))
      .map(({ s, j }) => spec(row, s, i, j)).join("") ||
      empty("请先在后台展开规格或补读全店")}`)).join("");
  } else if (action === "edit") {
    html += `<p class="ls-detail">标题、图片和描述作用于整款商品。仅修改填写的字段，保留类目、品牌和原规格。</p>`;
    for (const name of ["title", "description"]) html += group(`<div class="wb-between"><b>${labels[name]}</b>` +
      select(name + "Mode", { set: "完整设置", append: "追加", prefix: "添加前缀", replace: "替换文字" }, f[name + "Mode"], "修改方式") +
      "</div>" + (f[name + "Mode"] === "replace" ? field("查找原文", name + "Find", f[name + "Find"]) : "") +
      box("新内容", name, f[name], "留空保留原值", name === "title" ? 2 : 4));
    html += group(box("已核实的类目属性", "attributes", f.attributes, "属性名称=内容，每行一项") +
      "<strong>所选规格的统一包裹信息</strong>" + dimFields(f));
    if (rows.length === 1) html += group(gallery(v.images));
    html += rows.map((r, i) => `<details class="wb-block"><summary>${e(r.title)} · 修改规格</summary>` +
      r.skus.map((s, j) => {
        if (v.limits?.[r.id] && !v.limits[r.id].includes(s.id)) return "";
        const prefix = i + "-" + j;
        return `<div class="ls-row">${e(s.name)}${field("商家 SKU", prefix + "seller", f[prefix + "seller"], s.seller)}
          ${dimFields(Object.fromEntries(Object.keys(dimensions).map(k => [k, f[prefix + k]])), prefix)}</div>`;
      }).join("") + "</details>").join("");
  }
  return html + `<div class="ls-confirm">${b("preview", scope ? `预览已选 ${scope.count} 个规格` : "预览整批修改", "", "primary", scope && !scope.count)}</div>`;
}

export function draftList(s) {
  const selected = s.drafts.filter(p => s.draftSelection.includes(p.id));
  return `<div class="wb-between"><h2>本地发品单</h2>${b("import", "批量导入")}</div>
    ${s.copies.map(p => `<div class="wb-warning"><p>未保存 · ${e(p.title || p.localId || "新商品")}</p>
      ${b("recoverDraft", "继续编辑", p.id)}${b("discardCopy", "放弃编辑", p.id)}</div>`).join("")}
    ${group(grid(select("profile", { "": "空白建单", ...Object.fromEntries(s.profiles.map(p => [p.id, p.name])) }, s.profile, "从本店资料预填") +
      b("newDraft", "新建商品", "", "primary")) + "<small>预填的名称和资料正文可修改。TK 类目、商品图与评价回复档案独立保存。</small>")}
    ${s.drafts.length ? `<div class="ls-batch"><div class="wb-between">${b("selectDrafts", "全选")}<strong>已选 ${selected.length} 款</strong>
        ${b("clearDrafts", "取消选择")}</div>${grid(select("goal", { draft: "保存 TK 草稿", submit: "提交审核" }, s.goal, "本批目标") +
      b("previewDrafts", "整批预览", "", "primary", !selected.length))}</div>` : empty("还没有发品单，可从本店商品资料开始。")}
    ${s.drafts.map(p => {
      const template = s.templates.find(t => t.category === p.category);
      const receipt = draftReceipt(s.jobs, p);
      const problems = validateDraft(p, template);
      return group(check("draftCheck", p.id, p.title || "未命名商品", s.draftSelection.includes(p.id)) +
        `<small>${e(p.localId)} · ${p.skus.length} 个规格 · ${p.images.length} 张图片</small>
        <div class="wb-between"><span class="${problems.length ? "wb-warning" : ""}">${problems.length ? problems.length + " 项待补充" : "本地预检通过"}</span>
        ${b("editDraft", "查看和编辑", p.id)}</div>
        ${!template ? "<small>后台类目必填项未核实</small>" : ""}
        ${receipt ? `<div class="wb-tools">${copy(receipt.id, "TK 草稿 ")}${b("editDraft", "继续原草稿", p.id)}
          ${b("checkDraft", "核实原草稿", receipt.taskId)}</div>` : ""}`);
    }).join("")}`;
}
export function draftForm(v, templates) {
  const f = v.form, template = templates.find(t => t.category === f.category);
  return heading("编辑发品单") + `<small>仅保存到当前店铺的本地草稿。批量预览时选择 TK 草稿或提交审核。</small>` +
    (f.referenceImages ? `<div class="wb-block"><strong>已复制为独立新品</strong>
      <small>请核对变体、价格和库存。原图仅供比对，确认使用权后从本机添加图片。</small>
      <div class="ls-reference">${f.referenceImages.map(url => '<img referrerpolicy="no-referrer" alt="原图" src="' + e(url) + '">').join("")}</div></div>` : "") +
    group(field("本地商品编号", "localId", f.localId, "唯一文本编号") + box("商品名称", "title", f.title, "最多 255 字符", 2) +
      field("TK 末级类目", "category", f.category, "按 TK 商品表单填写") +
      (templates.length ? select("template", { "": "使用已核实的类目模板", ...Object.fromEntries(templates.map(t => [t.category, t.category])) }, "", "本店属性模板") : "") +
      field("品牌", "brand", f.brand) + box("描述", "description", f.description, "", 5) +
      box("类目属性", "attributes", f.attributes, "属性名=值，每行一项") +
      (template ? `<small>后台已识别 ${e(template.fields.map(t => t.label + (t.required ? " *" : "")).join("、"))}</small>` : '<small>此类目尚无核实记录，执行前需核对后台动态必填项。</small>')) +
    group(gallery(v.images)) + group(`<strong>一口价 · ${v.skus.length} 个规格</strong>` +
      v.skus.map((s, i) => `<div class="ls-row"><div class="wb-between"><strong>规格 ${i + 1}</strong>${b("deleteSku", "移除", i, "", v.skus.length === 1)}</div>
        ${field("变体组合 · 单规格可留空", i + "name", s.name, "颜色=红;尺寸=M")}${field("商家 SKU", i + "seller", s.seller)}
        ${grid(field("零售价 RM", i + "price", s.price) + field("库存", i + "stock", s.stock))}</div>`).join("") + b("addSku", "添加规格")) +
      group("<strong>物流信息 · 按 TK 表单单位填写</strong>" + dimFields(f)) +
      (v.errors || []).map(error => `<p class="wb-warning">${e(error)}</p>`).join("") +
      `<div class="ls-confirm">${b("saveDraft", "保存本地发品单", "", "primary")}</div>`;
}

export function importForm(v) {
  return heading("批量导入发品单") + `<p>保留表头，从 Excel 粘贴或选择 UTF-8 CSV。表内的编号列使用文本格式。</p>` +
    group(copy(productHeader) + box("商品基础表", "base", v.form.base, productHeader, 5) + files("选择商品表", "base") +
      copy(skuHeader) + box("SKU 表", "specs", v.form.specs, skuHeader, 5) + files("选择 SKU 表", "specs")) +
    group(files("选择本地图片") + `<small>已选 ${v.images.length} 张。图片列用分号分隔文件名，留空时按 商品编号_序号 匹配。</small>`) +
    b("importSave", "校验并建立本地发品单", "", "primary");
}

export function taskLabel(task) {
  if (task.state === "done" && ["submit","list"].includes(task.action)) {
    const statuses = task.items.filter(i => i.result).map(i => i.latest?.status || i.result.status);
    if (statuses.some(s => ["需要关注","审核失败"].includes(s))) return "审核异常";
    if (statuses.some(s => ["已提交审核","审核中","待审核"].includes(s))) return "已受理 · 审核中";
    if (statuses.length && statuses.every(s => s === "在售")) return "已确认在售";
  }
  return phases[task.state];
}
export function preview(task, shop, running, events = []) {
  const ready = task.items.filter(i => i.state === "ready");
  const done = task.items.filter(i => i.state === "done");
  const can = canSubmit(shop, task.action, task);
  const unfinished = task.action !== "price" && task.state === "conflict" && task.items.some(i => i.state === "queued" && !i.intent);
  const display = val => Array.isArray(val) ? val.map((m, i) => (i + 1) + ". " + (m.name || m)).join("\n") : val;
  const changes = task.items.flatMap(i => i.changes);
  const estimated = task.items.reduce((n, i) => n + (i.estimates?.length || 0), 0);
  return heading(actions[task.action]) + `<strong>${e(shop.market)} · 店铺 ${e(shop.shopId)}</strong>
    <div class="wb-between"><span class="ls-total">${task.items.length} 款商品</span><span>${taskLabel(task)} · ${stamp(task.created)}</span></div>
    <small>${publishing(task.action) ? task.items.reduce((n, i) => n + i.draft.skus.length, 0) + " 个规格" : changes.length + " 项修改"} ·
    ${task.items.reduce((n, i) => n + i.skipped, 0)} 项无需修改 · ${task.items.reduce((n, i) => n + i.blocked.length, 0)} 项待核实</small>
    ${["list","delist"].includes(task.action) ? '<p class="wb-warning">操作将影响整款商品及全部规格。</p>' : ""}
    ${task.state === "ready" && task.action !== "price" ? `<small>可确认 ${ready.length} 款 · ${ready.reduce((n,i) => n + (i.draft?.skus.length || i.changes.length),0)} 项 · 已排除未核实项</small>` : ""}
    ${estimated ? `<p class="wb-warning">${estimated} 个规格仅供试算，未计入可执行数量。</p>` : ""}
    ${!can && !task.confirmation ? '<p class="wb-warning">此操作尚未通过本店实店写入验证。预览仅在本机保存，未向 TK 提交。</p>' : ""}
    ${task.items.map(i => group(`<div class="wb-between"><strong>${e(i.title)}</strong><small>${phases[i.state]}</small></div>${copy(i.draft?.localId || i.id)}
      ${i.backend ? `<p>继续原 TK 草稿 ${copy(i.backend.id)}</p>` : ""}
      ${!i.draft ? b("findRow", "定位后台", i.id) : ""}
      ${i.receipt?.id ? `<small>提交回执 ${copy(i.receipt.id)} · ${stamp(i.intent?.at)}</small>` : ""}
      ${i.draft && i.intent && !i.receipt?.id ? field("人工核对原 TK 编号后只回查", "receipt-" + i.id) : ""}
      ${i.warnings.map(w => `<p class="wb-warning">${e(w)}</p>`).join("")}
      ${i.blocked.map(w => `<p class="danger">${e(w)}</p>`).join("")}
      ${i.error ? `<p class="danger">${e(i.error)}</p>` : ""}
      ${i.draft ? `<p>${e([i.draft.category, i.draft.brand, i.draft.description, i.draft.attributes].filter(Boolean).join("\n"))}</p>
        ${i.draft.images.map((m, n) => `<div class="ls-asset"><img data-asset="${e(m.id)}" alt="商品图"><span>${n + 1}. ${e(m.name)}</span></div>`).join("")}
        ${i.draft.skus.map(s => `<p>${e(s.name)} · ${e(s.seller)} · RM ${e(s.price)} · 库存 ${e(s.stock)}</p>`).join("")}
        <small>${e(Object.entries(i.draft.logistics).filter(([, v]) => v).map(([k, v]) => labels[k] + " " + v).join(" · "))}</small>` : ""}
      ${[...i.changes, ...i.estimates || []].map(c => `<div class="ls-row"><b>${i.estimates?.includes(c) ? "仅试算 · " : ""}${e(c.sku?.name || "")} ${e(c.sku?.seller)} ${e(labels[c.field] || c.field)}</b>
         ${c.field === "stock" ? `<small>${e(c.sku.inventoryProblem || c.sku.warehouse || "仓库待核实")} · 库存变化 ${Number(c.after)-Number(c.before)} · ${stamp(c.sku.stockAt)}</small>` : ""}
        <div class="ls-diff"><span>${e(display(c.before))}</span><span>→</span><span>${e(display(c.after))}</span></div></div>`).join("")}
      ${i.latest ? `<p>最新状态 ${e(i.latest.status)} · ${stamp(i.latest.at)}</p>` : ""}
      ${i.result ? `<p>回查 ${e(i.result.status)} · ${stamp(i.result.verifiedAt)}</p>` + copy(i.result.id) +
        (i.draft ? b("catalog", "关联商品资料", i.result.id) : "") : ""}`)).join("")}
    ${events.length ? `<details class="wb-block"><summary>操作时间线 · ${events.length} 条</summary>
      ${events.map(item => `<p>${stamp(item.at)} · ${e(item.itemId)} · ${e(item.status || phases[item.state])} ${e(item.error || "")}</p>`).join("")}</details>` : ""}
    <div class="wb-tools">
      ${running === "recheck" ? `<small role="status">正在核对已提交项，请保留当前页面</small>` : ""}
      ${!running && task.action !== "price" && task.items.some(i => i.intent) ? b("recheck", "核实执行结果", task.id) : ""}
      ${task.items.some(i => i.error || i.blocked.length) ? b("copyErrors", "复制异常明细", task.id) : ""}
      ${!running && task.action === "stock" && task.state === "blocked" ? b("verifyBlocked","核实缺失项",task.id) : ""}
    </div>
    <div class="ls-confirm">
      ${task.state === "ready" ? b("confirm", "确认执行 " + ready.length + " 款", task.id, "primary", !can || !ready.length || !!running) : ""}
      ${running === task.id ? b("pause", "暂停", task.id) + b("stop", "停止剩余", task.id) :
        unfinished || ["queued", "running", "paused", "checking"].includes(task.state) ? b("resume", unfinished ? "重核未执行项并继续" : task.state === "checking" ? "只回查结果" : "继续任务", task.id, "primary", !can) : ""}
      ${done.length && ["stock", "price", "list", "delist"].includes(task.action) ? b("reverse", "预览反向修改", task.id) : ""}
      ${!publishing(task.action) && !running && !task.items.some(i => i.state === "checking") && task.items.some(i => ["failed", "conflict"].includes(i.state) || i.conflicts?.length) ? b("retry", "按最新数据重建失败项", task.id) : ""}
      ${b("back", "返回")}</div>`;
}
export function jobs(s) {
  return `<div class="wb-between"><h2>自动化任务</h2>${b("reload", "刷新")}</div>` +
    (s.jobs.map(t => {
      const done = t.items.filter(i => i.state === "done").length;
      return group(`<div class="wb-between"><strong>${actions[t.action]}</strong><span>${taskLabel(t)}</span></div>
        <small>${stamp(t.created)} · ${t.items.length} 款 · 已核实 ${done} 款</small>
        <small>待核实 ${t.items.filter(i => i.state === "checking" || i.blocked.length).length} · 冲突 ${t.items.filter(i => i.state === "conflict" || i.conflicts?.length).length} · 待执行 ${t.items.filter(i => ["queued","paused"].includes(i.state)).length}</small>
        <progress value="${done}" max="${t.items.length}"></progress>${b("job", "查看明细", t.id, "secondary")}`);
    }).join("") || empty("暂无任务。选择商品或本地发品单，预览后会在此保留记录。"));
}
