import { counts, processedCount, MANUAL_REASON, isActive, isFinished, emptyTask } from "../../core/tasks/model.js";
import { addFiles, releaseFile, releaseAllFiles, renderMedia } from "../../shared/ui/media.js";
import { initializeProducts } from "../../features/catalog/products.js";
import { $, icon, labelButton, sendMessage } from "../../shared/ui/ui.js";
import { createQueue } from "../../shared/utils/queue.js";
import { isReviewPage } from "../../core/context/store-context.js";
import { manualPanel } from "../../features/reviews/manual/manual-panel.js";
import { renderReviews } from "../../features/reviews/reply/review-list.js";
import { formatCost } from "../../storage/cost-store.js";
import { shopKey } from "../../core/store/identity.js";
import { COST_TRACKING_VERSION } from "../../protocol.js";
import { initializeUpdates } from "./updates.js";
import { CATEGORY_RULES_VERSION } from "../../features/catalog/categories.js";
import { archivePanel } from "../../features/reviews/archive/panel.js";
import { sections, primaryTab } from "../navigation/routes.js";
import { createWorkbench } from "../../features/listings/workbench/panel.js";
import { shopAliasControl } from "./shop-alias.js";

const tabs = Object.values(sections).flat();
const productTabs = ["products", "categories"];
const enqueueDraft = createQueue();
const enqueueSnapshot = createQueue();
const pageMedia = new Map();
const runLabels = { idle: "未开始", running: "运行中", paused: "已暂停", recovering: "页面恢复中", completed: "本轮已完成", ended: "已结束" };

let state = null;
let context = null;
let productEditor = null;
let panelPort = null;
let initialized = false;
let activeTab = "tasks";
let verified = null, origin = null;
let business = "reviews";
const scrollPositions = new Map();
let draftAttachments = [];
let draftWrites = Promise.resolve();
let controlBusy = false;
let pauseRequested = false;
let toastTimer;
let manualReviewId = null;
let mediaReviewId = null;
let readBusy = false;
let savingKey = false;
let suspending = false;
let latestBindingRevision = 0;
let switchingPage = false;
document.querySelectorAll("[data-icon]").forEach(node => node.prepend(icon(node.dataset.icon)));
document.addEventListener("click", event => {
  const menu = event.target.closest(".menu:popover-open");
  if (menu && event.target.closest("button")) menu.hidePopover();
}, true);

const workbench = createWorkbench({
  root: $("view-listings"), main: $("main-content"), notify,
  request, goTab: name => {
    if (name !== "matchLinks") return switchTab(name);
    switchTab("products");
    return productEditor?.matchSaved();
  }, current: () => activeTab,
  reviews: product => archive.openScope("all", { product }),
  openCatalog: () => switchTab("products", true),
  mode: showing => {
    document.body.classList.toggle("in-demo", showing);
    for (const name of sections.listings.slice(1)) $("tab-" + name).disabled = showing;
    $("business").disabled = showing;
    $("source-details").hidePopover();
  },
});
const manual = manualPanel({ command, captureContext, notify, onAction, getState: () => state });
const archive = archivePanel({
  currentTab: () => activeTab, goTab: name => switchTab(name),
  notify, task: () => state, show: () => switchTab("archive"),
  handle: async id => { switchTab("manual"); await manual.open(id); },
  verify(info, message) {
    const switched = verified && verified.key !== info?.key;
    if (switched) {
      manual.close();
      forgetOrigin();
      scrollPositions.clear();
      productEditor?.setContext();
    }
    verified = info;
    workbench.context(info && { ...info, sourceRef: JSON.stringify([context?.source?.windowId, context?.source?.tabId, context?.source?.url]) }, message);
    if (!info && !context?.bound) switchTab("guide");
  },
  viewProduct: (productId, id) => editLinked({ productId, id }),
});

function forgetOrigin() {
  origin = null;
  $("catalog-origin").hidden = true;
}
async function editLinked(target) {
  if (!target || !productEditor || productEditor.busy()) return;
  const scope = captureContext();
  const entry = { ...target, tab: activeTab, scope, key: verified?.key, scroll: $("main-content").scrollTop };
  if (entry.tab === "manual") await manual.flush();
  if (activeTab !== entry.tab || entry.key !== verified?.key || !scope.isCurrent()) return;
  origin = entry;
  switchTab("products");
  $("catalog-origin").hidden = false;
  await productEditor.openLinked(entry, () => origin === entry && activeTab === "products" && scope.isCurrent());
}
async function finishLinked() {
  const entry = origin;
  if (!entry || productEditor?.busy()) return;
  forgetOrigin();
  if (entry.key !== verified?.key || !entry.scope.isCurrent()) return;
  switchTab(entry.tab);
  try {
    if (entry.tab === "manual") {
      if (!await manual.refreshProduct(entry.id)) notify("这条评价已移出待人工列表。");
    } else await archive.resumeProduct(entry.id);
  } catch (error) { notify(error.message); }
  if (entry.scope.isCurrent() && activeTab === entry.tab) $("main-content").scrollTop = entry.scroll;
}
$("case-edit").addEventListener("click", onAction(() => editLinked(manual.origin())));
$("catalog-origin").addEventListener("click", onAction(finishLinked));

function notify(message) {
  clearTimeout(toastTimer);
  $("toast").textContent = message;
  $("toast").hidden = false;
  toastTimer = setTimeout(() => { $("toast").hidden = true; }, 4500);
}

function onAction(callback) {
  return async event => {
    try { await callback(event); }
    catch (error) { if (!error.stalePage) notify(error.message); }
  };
}

function loadDraft(draft = {}) {
  $("review-text").value = draft.text || "";
  $("manual-check").checked = Boolean(draft.manual);
  $("manual-reason").value = draft.reason || "";
  updateManualField();
}

const changesBinding = command => command === "END" || command === "READ_REVIEWS";

function applySnapshot(next, restoreDraft = false) {
  if (!next || (context?.contextId && next.contextId !== context.contextId)) return Promise.resolve();
  latestBindingRevision = Math.max(latestBindingRevision, next.bindingRevision || 0);
  if (context && next.bindingRevision > context.bindingRevision) {
    switchingPage = true;
    renderAccess();
  }
  return enqueueSnapshot(async () => {
    if ((next.bindingRevision || 0) < latestBindingRevision) return;
    if (next.busy && !next.state) {
      context = { ...context, ...next };
      renderAccess();
      return;
    }
    const changedPage = context && context.bindingRevision !== next.bindingRevision;
    if (changedPage) {
      await Promise.allSettled([draftWrites, productEditor?.flushDrafts()]);
      const fresh = await sendMessage({ type: "HELLO", refresh: true });
      next = fresh.snapshot.busy && !fresh.snapshot.state ? { ...next, busy: fresh.snapshot.busy } : fresh.snapshot;
      if (next.contextId !== context.contextId || next.bindingRevision < latestBindingRevision) return;
      latestBindingRevision = next.bindingRevision;
    }
    const changedTask = context?.taskId && context.taskId !== next.taskId;
    const changedShop = JSON.stringify(state?.reviewSource) !== JSON.stringify(next.state.reviewSource);
    if (!changedTask && context?.costs && (next.costs?.revision < context.costs.revision || (next.costs?.epoch || 0) < (state?.costEpoch || 0))) next = { ...next, costs: context.costs };
    if (!changedTask && state && next.state.revision < state.revision) {
      if (context && next.costs && next.costs !== context.costs && next.costs.revision >= (context.costs?.revision ?? -1)) {
        context.costs = next.costs;
        renderCosts();
      }
      return;
    }
    if (changedTask) pageMedia.set(context.taskId, { draftAttachments, attachments: state.reviews.flatMap(item => item.attachments), expiresAt: context.expiresAt });
    if (changedPage || changedTask || changedShop) {
      manual.close();
      forgetOrigin();
      workbench.context(null);
      scrollPositions.clear();
      $("main-content").scrollTop = 0;
      document.querySelectorAll(".menu:popover-open").forEach(menu => menu.hidePopover());
    }
    context = next;
    state = next.state;
    if (initialized && chrome.runtime.id && (changedPage || changedShop || changedTask)) void archive.connect(true).catch(e => notify(e.message));
    switchingPage = false;
    if (changedPage) {
      controlBusy = false; pauseRequested = false; readBusy = false;
      clearTimeout(toastTimer);
      $("toast").hidden = true;
      $("form-error").hidden = true;
    }
    if (next.expired) {
      state = emptyTask();
      loadDraft(); productEditor?.restoreDraft();
      releaseAllFiles();
      draftAttachments = [];
      renderDraftMedia();
    }
    if (restoreDraft || changedTask || changedPage) {
      loadDraft(next.draft);
      productEditor?.setContext(next.productDraft);
    }
    productEditor?.setLocked(next.catalogLocked);
    if (changedTask) {
      const attached = new Set(state.reviews.flatMap(item => item.attachments.map(file => file.id)));
      draftAttachments = (pageMedia.get(next.taskId)?.draftAttachments || []).filter(file => !attached.has(file.id));
      renderDraftMedia();
      for (const id of ["manual-dialog", "media-dialog"]) $(id).close();
    }
    for (const [id, media] of pageMedia) {
      if (id === next.taskId || !media.expiresAt || media.expiresAt > Date.now()) continue;
      [...media.attachments, ...media.draftAttachments].forEach(file => releaseFile(file.id));
      pageMedia.delete(id);
    }
    render();
    if ((changedShop || changedTask || changedPage) && productTabs.includes(activeTab)) void productEditor?.refresh();
  });
}

function captureContext() {
  if (!context?.contextId) throw new Error("面板正在准备，请稍后重试。");
  const expectedShop = verified?.key;
  const identity = { contextId: context.contextId, taskId: context.taskId, bindingRevision: context.bindingRevision };
  const isCurrent = () => context?.contextId === identity.contextId && context.taskId === identity.taskId && latestBindingRevision === identity.bindingRevision;
  const check = () => {
    if (!isCurrent()) throw Object.assign(new Error("页面已切换，已忽略原页面的操作。"), { stalePage: true });
  };
  return { isCurrent, check, request: async (type, fields = {}) => {
    const draft = type === "COMMAND" && ["DRAFT", "PRODUCT_DRAFT"].includes(fields.command);
    try {
      if (!draft) check();
      if (type === "PRODUCTS" && expectedShop && verified?.key !== expectedShop)
        throw Error("店铺已切换，请重新打开本店资料。");
      const response = await sendMessage({ type, ...identity, ...fields, ...(type === "PRODUCTS" ? { expectedShop } : {}) });
      if (type === "PRODUCTS" && expectedShop && verified?.key !== expectedShop)
        throw Object.assign(Error("已忽略原店铺的资料读取结果。"), { stalePage: true });
      if (!draft && !changesBinding(fields.command)) check();
      return response;
    } catch (error) { if (!draft) check(); throw error; }
  } };
}

function request(type, fields = {}) { return captureContext().request(type, fields); }

async function command(name, payload) {
  const scope = captureContext();
  const response = await scope.request("COMMAND", { command: name, payload });
  const next = response.snapshot;
  await applySnapshot(next, name === "IMPORT_LEGACY");
  if (changesBinding(name)) {
    if (context?.taskId !== next.taskId || context.bindingRevision !== next.bindingRevision || context.valid === false) {
      throw Object.assign(new Error("页面已切换，已忽略原页面的操作。"), { stalePage: true });
    }
  } else scope.check();
  return next.state;
}

function switchTab(name, focus = false) {
  const main = $("main-content");
  if (name !== "guide" && !tabs.includes(primaryTab(name))) return;
  if (name === "archive" && focus && archive.isOrder() && business === "reviews") {
    archive.openScope("all", {}, false);
    return;
  }
  const changed = name !== activeTab;
  if (changed && sections.listings.includes(activeTab)) workbench.leave();
  if (changed && productTabs.includes(activeTab) && !productTabs.includes(name)) forgetOrigin();
  if (changed) {
    $(`view-${activeTab}`).querySelectorAll("video").forEach(video => video.pause());
    scrollPositions.set(activeTab, main.scrollTop);
    $("toast").hidden = true;
  }
  activeTab = name;
  business = name === "guide" ? "guide" : sections.listings.includes(primaryTab(name)) ? "listings"
    : name === "archive" && archive.isOrder() ? "orders" : "reviews";
  $("business").value = business;
  document.body.dataset.business = business;
  if (["listings", "inventory", "publish", "jobs"].includes(name)) workbench.show(name);
  archive.updatePin();
  if (name === "archive" && focus) void archive.activate().catch(e => notify(e.message));
  for (const tab of tabs) {
    const selected = tab === primaryTab(name);
    document.getElementById("tab-" + tab).hidden = !(sections[business] || ["archive"]).includes(tab);
    $(`tab-${tab}`).setAttribute("aria-selected", String(selected));
    $(`tab-${tab}`).tabIndex = selected ? 0 : -1;
  }
  renderAccess();
  if (name === "products" && (changed || !origin)) productEditor?.openList();
  if (focus) {
    const target = name === "guide" ? "business" : name === "categories" ? "categories-back" : name === "add" ? "review-text" : `tab-${name}`;
    $(target).focus({ preventScroll: true });
  }
  if (changed && name !== "products") main.scrollTop = scrollPositions.get(name) || 0;
}

// Reading and publishing always use distinct buttons and commands.
function renderTaskActions(blocked, unavailable, reviewPage, totals) {
  const running = isActive(state) || state?.reading;
  const away = Boolean(context?.sourceAway);
  const runnable = state && state.status !== "completed" &&
    (totals.pending || (state.mode === "llm" && state.status === "paused"));
  const readFirst = !running && !runnable;
  document.querySelector(".control-dock").hidden = blocked || activeTab !== "tasks";
  $("return-rating").hidden = !away;
  $("return-inline").hidden = activeTab === "tasks";
  $("pause-inline").hidden = activeTab === "tasks" || !running || away;
  $("pause-inline").disabled = controlBusy || pauseRequested;
  $("run-button").hidden = away || readFirst;
  $("read-reviews").hidden = away || !readFirst;
  $("read-reviews").disabled = blocked || unavailable || !context?.pageReady || readBusy || controlBusy || running || !reviewPage;
  labelButton($("read-reviews"), "read", readBusy ? "正在读取…" : "读取未回复");
  $("read-reviews").title = reviewPage ? "读取全部评分的未回复评价，不提交店铺回复" : "请在 TikTok Shop 马来西亚站或新加坡站商品评分页打开插件";
  $("reread").hidden = away || readFirst || running || !reviewPage;
  $("reread").disabled = $("read-reviews").disabled;
  $("end-button").hidden = !context?.bound || state?.reading;
  $("end-button").disabled = controlBusy;
  $("clear-button").hidden = !state?.reviews.length || running;
  $("task-menu").querySelector("[data-go]").hidden = running || !!state?.reviews.length;
  $("task-menu").querySelector("[data-command]").hidden = state?.mode === "llm" || running;
  $("task-more").hidden = !document.querySelector("#task-menu button:not([hidden]):not(:disabled)");
  if ($("task-more").hidden && $("task-menu").matches(":popover-open")) $("task-menu").hidePopover();
}

function renderComponent() {
  const info = context?.component;
  const outdated = info?.status === "ready" &&
    (info.costTrackingVersion !== COST_TRACKING_VERSION || info.categoryRulesVersion !== CATEGORY_RULES_VERSION);
  $("component-status").textContent = [info?.componentVersion && "v" + info.componentVersion, info?.message].filter(Boolean).join(" · ");
  $("component-notice").hidden = !info || info.status === "checking" || (info.status === "ready" && !outdated);
  $("component-message").textContent = outdated ? "请更新本机组件，以使用最新的费用和商品类目规则。" : info?.message || "";
  $("component-action").textContent = info?.status === "missing-key" && info.canSaveKey ? "模型账户" : "版本更新";
  $("settings-button").classList.toggle("needs-action", !$("component-notice").hidden);
}

const shopAliases = shopAliasControl({ changed: () => renderSourceTitle(), notify: message => notify(message) });

function renderSourceTitle() {
  if (!context?.source) return;
  const shop = verified?.shop || state?.reviewSource;
  const alias = shopAliases.present(shop || null);
  const identity = shop ? `${shop.market} · 店铺 ${shop.shopId}` : "";
  const label = shop ? (alias ? `${shop.market} · ${alias}` : identity) : productTabs.includes(activeTab) && productEditor?.shopLabel();
  $("source-title").textContent = label || context.source.title || "当前页面";
  $("source-page").textContent = [identity, alias, context.source.title].filter(Boolean).join("\n");
}

function renderAccess(totals = state && counts(state)) {
  const blocked = Boolean(context?.busy || context?.valid === false);
  const unavailable = !initialized || switchingPage || context?.updating || suspending;
  const reviewPage = isReviewPage(context?.source?.url);
  document.querySelectorAll("[data-initializing]").forEach(node => { node.inert = unavailable; });
  $("context-notice").hidden = !blocked;
  if (blocked) $("toast").hidden = true;
  $("source-card").hidden = blocked || !context?.source;
  $("source-away").hidden = blocked || !context?.sourceAway;
  $("return-rating").disabled = !initialized || switchingPage;
  for (const id of ["suspend-button", "open-account"]) $(id).disabled = blocked || unavailable;
  $("save-account").disabled = savingKey || !context?.component?.canSaveKey || (state?.mode === "llm" && isActive(state));
  $("save-account").textContent = savingKey ? "正在保存…" : "保存 API Key";
  $("cancel-account").disabled = savingKey;
  $("account-key").disabled = savingKey;
  $("account-status").textContent = context?.component?.canSaveKey
    ? state?.mode === "llm" && isActive(state) ? "请先暂停生成任务，再更新 API Key。"
      : context.component.status === "ready" ? "当前电脑已配置 API Key。填写新 Key 可替换。" : "当前电脑尚未配置 API Key。"
    : context?.component?.status === "ready" || context?.component?.status === "missing-key"
      ? "请先更新本机组件，以支持在插件内保存 API Key。" : context?.component?.message || "正在检查本机组件…";
  document.querySelector(".tabs").hidden = blocked || !sections[business];
  $("business").disabled = blocked || unavailable || workbench.active();
  for (const name of [...tabs, "guide", "add", "categories"]) $(`view-${name}`).hidden = (blocked && !(name==="archive" && context?.busy)) || name !== activeTab;
  renderTaskActions(blocked, unavailable, reviewPage, totals);
  $("component-notice").hidden ||= blocked;
  if (blocked) {
    $("context-notice-title").textContent = context.busy?.sameShop ? "本店任务已在其他页面打开"
      : context.busy ? "此窗口正在使用" : context.expired ? "记录已自动清理" : "来源页面已改变";
    $("context-notice-text").textContent = context.busy?.sameShop
      ? "请回到原任务所在窗口的评价页查看进度或继续任务。"
      : context.busy
      ? "任务仍绑定原评价页。请返回已有任务，或在新窗口开始其他任务。"
      : context.expired ? "本轮记录已超过保存时间。请在目标网页重新打开插件。"
      : "原任务已结束，记录已保存。请在目标网页点击工具栏的 AutoReply 图标重新打开。";
    $("context-return").hidden = !context.busy || (context.busy.sameShop && context.busy.windowId !== context.source?.windowId);
    $("context-return").textContent = context.busy?.sourceAway ? "返回评价页" : "返回任务页";
  } else if (context?.source) {
    $("source-label").textContent = context.bound ? "固定处理的页面" : "准备使用的页面";
    renderSourceTitle();
    $("source-title").title = `${context.bound ? "固定处理" : "准备使用"}：${context.source.title}\n${context.source.url}`;
    $("source-url").textContent = context.source.url;
    $("source-url").title = context.source.url;
  }
}

function renderRecovery() {
  $("import-legacy").hidden = !context.legacyAvailable || context.bound || state.reviews.length > 0;
  $("retention-status").hidden = !context.expiresAt || !isFinished(state);
  $("retention-status").textContent = context.expiresAt ? `本轮记录于 ${new Date(context.expiresAt).toLocaleString()} 自动清理` : "";
}

function renderCosts() {
  const demo = state?.mode !== "llm";
  const real = !demo && state.reviewSource;
  const costs = context?.costs;
  const legacy = ["ready", "missing-key"].includes(context?.component?.status) && context.component.costTrackingVersion !== COST_TRACKING_VERSION;
  const available = real && costs?.enabledAt && costs.taskId === context.taskId && (costs.epoch || 0) === (state.costEpoch || 0) && costs.shop === shopKey(state.reviewSource);
  for (const [name, summary, since] of [["task", costs?.task, costs?.startedAt], ["shop", costs?.total, costs?.enabledAt]]) {
    $(`${name}-cost`).textContent = !real ? "—" : legacy ? "需更新组件" : available ? formatCost(summary) : "—";
    const time = since ? new Date(since).toLocaleString("zh-CN", { hour12: false }) : "";
    $(`${name}-cost-help`).textContent = !real ? demo ? "演示任务不调用模型 API；读取店铺评价后显示费用。" : "尚未识别店铺；读取当前店铺评价后显示费用。" : legacy
      ? "当前本机组件不支持费用记录，请同步更新组件；旧调用不会按零费用统计。" : !available
      ? "连接支持费用记录的本机组件后开始统计，不导入旧任务费用。"
      : `记录自 ${time}。单位美元，包含实际请求、重试和模型转人工；待确认项尚未计入金额。${name === "task" ? "清空评价后本次任务重新计费，旧请求归旧轮次。" : "按平台、站点和店铺在当前浏览器个人资料内长期累计，清空评价不会清零。"}`;
  }
}

function taskLabels(running, failed) {
  if (context.sourceAway) return ["等待返回", "等待返回", "等待返回原评价页"];
  if (pauseRequested) return ["正在暂停", "正在暂停…", "正在暂停"];
  if (running) {
    let status = runLabels[state.status];
    if (state.reading) status = "读取中";
    else if (state.reviews.some(review => review.id === state.currentId && review.publishState)) status = "发布中";
    else if (state.callState?.status === "retry_wait") status = "重试等待中";
    else if (state.status === "running" && state.callState?.stage === "haiku") status = "Haiku 回退中";
    return [status, "立即暂停", "立即暂停当前处理"];
  }
  if (state.status === "completed") {
    if (failed) return ["本轮结束 · 有失败", "本轮结束 · 有失败"];
    return [runLabels.completed, "本轮已完成"];
  }
  const approvalsOnly = state.reviews.some(r => r.status === "approved") && !state.reviews.some(r => r.status === "pending");
  const operation = approvalsOnly ? "发布定稿" : state.mode === "llm" ? "生成并发布" : "演示";
  return [runLabels[state.status], `${state.status === "paused" ? "继续" : "开始"}${operation}`];
}

function render() {
  renderCosts();
  if (!state) return;
  const totals = counts(state);
  renderComponent();
  const running = isActive(state) || state.reading;
  const [status, action, accessibleAction = action] = taskLabels(running, totals.failed);
  const displayStatus = pauseRequested || context.sourceAway ? "paused" : running ? "running" : state.status;
  $("count-pending").textContent = totals.waiting;
  $("count-approved").textContent = totals.approved;
  $("count-replied").textContent = totals.replied;
  const replyLabel = state.mode === "llm" ? "已发布" : "模拟已回复";
  $("result-count-label").textContent = replyLabel;
  $("replied-filter").textContent = replyLabel;
  $("read-summary").textContent = state.reviewSource
    ? `已读取 ${state.pagination?.readCount ?? state.pagination?.total ?? 0} 条` : totals.total ? `已添加 ${totals.total} 条` : "尚未读取";
  document.querySelectorAll('[data-command="SAMPLES"]').forEach(button => { button.hidden = state.mode === "llm"; });
  $("count-manual").textContent = totals.manual;
  $("count-skipped").textContent = totals.skipped;
  $("count-failed").textContent = totals.failed;
  for (const metric of document.querySelectorAll(".stat-value")) metric.classList.toggle("zero", metric.textContent === "0");
  $("empty-guide").textContent = isReviewPage(context.source?.url) ? "读取店铺的未回复评价后，可在这里查看处理进度。" : "请在 TikTok Shop 马来西亚站或新加坡站的商品评分页打开插件。";
  $("add-note").textContent = state.mode === "llm" ? "店铺任务仅支持添加文字，真实评价附件请从店铺读取。" : "添加的评价仅用于演示，不会在店铺发布。";
  $("failed-filter").hidden = !totals.failed;
  if (!totals.failed && $("review-filter").value === "failed") $("review-filter").value = "all";
  $("manual-tab-count").textContent = totals.manual;
  $("manual-tab-count").hidden = !totals.manual;
  $("manual-page-count").textContent = `${totals.manual} 条`;
  $("run-status").textContent = status;
  $("run-status").dataset.status = displayStatus;
  $("run-status").dataset.warning = Boolean(totals.failed);
  $("task-empty").hidden = totals.total > 0;
  $("task-content").hidden = totals.total === 0;
  const processed = processedCount(totals);
  $("progress-value").textContent = `${processed}/${totals.total}`;
  $("manual-summary").hidden = state.status !== "completed" || !totals.manual;
  $("manual-summary").textContent = `本轮自动处理已完成，仍有 ${totals.manual} 条待人工评价。`;
  $("clear-all").hidden = running || (!totals.manual && !totals.approved && !state.reviews.some(r => r.publishState === "checking"));
  $("clear-all").disabled = running;
  manual.render();
  $("clear-button").disabled = running;
  $("error-banner").hidden = !state.error && !state.endReason;
  $("error-banner").textContent = state.error || state.endReason;
  labelButton($("run-button"), running ? "pause" : "play", action);
  $("run-button").disabled = controlBusy || (readBusy && !running) || switchingPage || context.sourceAway || (!running && context.bound && !context.pageReady) ||
    (!running && state.mode === "llm" && (!context.pageReady || !isReviewPage(context.source?.url))) ||
    (!running && !totals.pending && !(state.mode === "llm" && state.status === "paused")) || state.status === "completed";
  $("run-button").setAttribute("aria-label", accessibleAction);
  renderReviews(state, pauseRequested);
  renderRecovery();
  renderAccess(totals);
}

function saveDraft() {
  const draft = {
    text: $("review-text").value,
    manual: $("manual-check").checked,
    reason: $("manual-reason").value,
  };
  const scope = captureContext();
  draftWrites = enqueueDraft(() => scope.request("COMMAND", { command: "DRAFT", payload: draft }));
  draftWrites.catch(() => {
    if (!scope.isCurrent()) return;
    $("form-error").hidden = false;
    $("form-error").textContent = "文字草稿未能保存在本机，请重试或检查可用存储空间。";
  });
}

function renderDraftMedia() {
  $("attachment-count").textContent = `${draftAttachments.length} 个附件`;
  renderMedia($("draft-media"), draftAttachments, id => {
    draftAttachments = draftAttachments.filter(item => item.id !== id);
    releaseFile(id);
    renderDraftMedia();
  });
}

function receiveFiles(files) {
  const added = addFiles(files);
  draftAttachments.push(...added.attachments);
  renderDraftMedia();
  $("form-error").hidden = true;
  if (added.rejected.length) notify(`已跳过 ${added.rejected.length} 个文件，请选择图片或视频。`);
}

function updateManualField() {
  $("manual-reason-field").hidden = !$("manual-check").checked;
  $("add-button").textContent = $("manual-check").checked ? "加入待人工清单" : "加入待处理列表";
}

function showMedia(id, index = 0) {
  const review = state.reviews.find(item => item.id === id);
  if (!review) return;
  mediaReviewId = id;
  $("reselect-button").hidden = Boolean(review.platformReview);
  renderMedia($("dialog-media"), review.attachments);
  $("media-dialog").showModal();
  $("dialog-media").children[index]?.scrollIntoView({ block: "nearest" });
}

$("business").addEventListener("change", onAction(() => {
  const chosen = $("business").value;
  $("business").value = business;
  if (chosen === "orders") archive.openOrder();
  else switchTab(sections[chosen][0], true);
}));
document.querySelector(".tabs").addEventListener("click", event => {
  const button = event.target.closest("[data-tab]");
  if (button) switchTab(button.dataset.tab, true);
});
initializeUpdates({ componentVersion: () => context?.component?.componentVersion });
$("component-action").addEventListener("click", () => {
  const info = context?.component;
  $(info?.status === "missing-key" && info.canSaveKey ? "open-account" : "open-updates").click();
});
$("open-account").addEventListener("click", () => {
  $("account-error").hidden = true;
  $("account-dialog").showModal();
});
$("account-form").addEventListener("submit", async event => {
  event.preventDefault();
  if (savingKey) return;
  const input = $("account-key");
  const apiKey = input.value.trim();
  if (!apiKey) {
    $("account-error").textContent = "请填写 API Key。";
    $("account-error").hidden = false;
    input.focus();
    return;
  }
  savingKey = true;
  renderAccess();
  try {
    const result = await request("CREDENTIALS", { payload: { apiKey } });
    context.component = result.component;
    $("account-dialog").close();
    notify("API Key 已加密保存在当前电脑。");
  } catch (error) {
    if (!error.stalePage) { $("account-error").textContent = error.message; $("account-error").hidden = false; }
  } finally {
    input.value = "";
    savingKey = false;
    render();
  }
});
$("account-dialog").addEventListener("close", () => { $("account-key").value = ""; });
$("account-dialog").addEventListener("cancel", event => { if (savingKey) event.preventDefault(); });
$("suspend-button").addEventListener("click", onAction(async () => {
  if (suspending) return;
  const scope = captureContext();
  suspending = true;
  renderAccess();
  try {
    await draftWrites;
    await manual.flush();
    await productEditor?.prepareToClose();
    await scope.request("SUSPEND");
  } finally { suspending = false; renderAccess(); }
}));
const suspendControl = document.querySelector(".suspend-control");
$("suspend-button").addEventListener("keydown", event => {
  if (event.key === "Escape") suspendControl.classList.add("tooltip-dismissed");
});
suspendControl.addEventListener("mouseleave", () => suspendControl.classList.remove("tooltip-dismissed"));
$("suspend-button").addEventListener("blur", () => suspendControl.classList.remove("tooltip-dismissed"));
document.querySelector(".tabs").addEventListener("keydown", event => {
  const keys = ["ArrowLeft", "ArrowRight", "Home", "End"];
  if (!keys.includes(event.key)) return;
  event.preventDefault();
  const tabs = sections[business].filter(name => !document.getElementById("tab-" + name).disabled);
  const current = tabs.indexOf(primaryTab(activeTab));
  const index = event.key === "Home" ? 0 : event.key === "End" ? tabs.length-1 :
    (current + (event.key === "ArrowRight" ? 1 : -1) + tabs.length) % tabs.length;
  switchTab(tabs[index], true);
});

document.addEventListener("click", onAction(async event => {
  const button = event.target.closest("button");
  if (!button || button.disabled) return;
  if (button.dataset.go) switchTab(button.dataset.go, true);
  if (button.dataset.cancel) $(button.dataset.cancel).click();
  if (button.dataset.close) $(button.dataset.close).close();
  if (button.dataset.command) {
    button.disabled = true;
    try {
      await command(button.dataset.command);
      switchTab("tasks");
      notify("已添加 3 条演示评价，其中 1 条已标记待人工。");
    } finally { button.disabled = false; }
  }
  if (button.dataset.action === "handle") {
    switchTab("manual");
    await manual.open(button.dataset.id);
    void archive.markTask(state.reviews.find(item => item.id === button.dataset.id)).catch(e => notify(e.message));
  }
  if (button.dataset.action === "withdraw") {
    await command("WITHDRAW_MANUAL", { id: button.dataset.id, version: Number(button.dataset.version) });
    notify("已撤回到待人工，原定稿和处理意见已保留。");
  }
  if (button.dataset.action === "undo-skip") {
    await command("UNDO_SKIP", { id: button.dataset.id });
    notify("已恢复至待处理队列。");
  }
  if (button.dataset.action === "media") showMedia(button.dataset.id);
  if (button.dataset.action === "preview-media") {
    showMedia(button.closest("[data-review-id]").dataset.reviewId, [...button.parentElement.children].indexOf(button));
  }
  if (["retry", "retry-all"].includes(button.dataset.action)) {
    button.disabled = true;
    try {
      await command("RETRY_FAILED", button.dataset.action === "retry-all" ? { all: true } : { id: button.dataset.id });
      notify("已将选中的失败评价加入处理队列。");
    } finally { button.disabled = false; }
  }
  if (button.dataset.action === "manual") {
    manualReviewId = button.dataset.id;
    $("dialog-reason").value = "";
    $("manual-dialog").showModal();
  }
  if (button.dataset.action === "remove") {
    const review = state.reviews.find(item => item.id === button.dataset.id);
    await command("REMOVE", { id: review.id });
    review.attachments.forEach(item => releaseFile(item.id));
    notify("已移除这条评价。");
  }
}));

async function controlTask(action) {
  if (controlBusy || !state) return;
  controlBusy = true;
  const scope = captureContext();
  pauseRequested = action !== "START";
  render();
  try {
    await command(action);
    if (action === "END") notify("任务已结束，此窗口可以开始其他任务。记录已保留。");
  }
  finally { if (scope.isCurrent()) { controlBusy = false; pauseRequested = false; render(); } }
}
$("run-button").addEventListener("click", onAction(() => controlTask(isActive(state) || state.reading ? "PAUSE" : "START")));
$("pause-inline").addEventListener("click", onAction(() => {
  if (isActive(state) || state?.reading) return controlTask("PAUSE");
}));
$("reread").addEventListener("click", () => $("read-reviews").click());
$("read-reviews").addEventListener("click", onAction(async () => {
  if (readBusy) return;
  const scope = captureContext();
  readBusy = true;
  render();
  try {
    await command("READ_REVIEWS");
    switchTab("tasks");
    notify(`已读取 ${state.pagination.readCount ?? state.pagination.total} 条未回复评价。开始任务后，符合规则的回复将公开发布。`);
  } finally { if (scope.isCurrent()) { readBusy = false; render(); } }
}));
$("end-button").addEventListener("click", onAction(() => controlTask("END")));

$("context-return").addEventListener("click", onAction(async () => {
  await request("RETURN_SOURCE", { taskId: context.busy.taskId });
}));
for (const id of ["return-rating", "return-inline"]) $(id).addEventListener("click", onAction(() => request("RETURN_SOURCE")));

$("import-legacy").addEventListener("click", onAction(async () => {
  await command("IMPORT_LEGACY");
  notify("旧版记录已恢复，确认来源页后可继续演示。");
}));

$("review-filter").addEventListener("change", () => renderReviews(state, pauseRequested));
$("review-text").addEventListener("input", saveDraft);
$("manual-reason").addEventListener("input", saveDraft);
$("manual-check").addEventListener("change", () => { updateManualField(); saveDraft(); });
$("drop-zone").addEventListener("click", () => $("file-input").click());
$("file-input").addEventListener("change", event => { receiveFiles(event.target.files); event.target.value = ""; });

// Prevent dropped files from navigating the extension away from the current task.
document.addEventListener("dragover", event => event.preventDefault());
document.addEventListener("drop", event => event.preventDefault());
$("drop-zone").addEventListener("dragenter", () => $("drop-zone").classList.add("drag-over"));
$("drop-zone").addEventListener("dragleave", event => {
  if (!$("drop-zone").contains(event.relatedTarget)) $("drop-zone").classList.remove("drag-over");
});
$("drop-zone").addEventListener("drop", event => {
  event.preventDefault();
  $("drop-zone").classList.remove("drag-over");
  receiveFiles(event.dataTransfer.files);
});

$("review-form").addEventListener("submit", onAction(async event => {
  event.preventDefault();
  if ($("add-button").disabled) return;
  const text = $("review-text").value.trim();
  if (!text && !draftAttachments.length) {
    $("form-error").textContent = "请填写评价文字，或添加至少一个图片／视频附件。";
    $("form-error").hidden = false;
    $("review-text").focus();
    return;
  }
  $("add-button").disabled = true;
  $("review-form").inert = true;
  try {
    const manual = $("manual-check").checked;
    await command("ADD", {
      text,
      attachments: draftAttachments,
      manualReason: manual ? $("manual-reason").value.trim() || MANUAL_REASON : "",
    });
    draftAttachments = []; // Files remain available to the task preview for this session.
    $("review-form").reset();
    $("form-error").hidden = true;
    updateManualField();
    renderDraftMedia();
    saveDraft();
    switchTab(manual ? "manual" : "tasks", true);
    notify(manual ? "已加入待人工清单。" : "已加入待处理列表。");
  } finally { $("review-form").inert = false; $("add-button").disabled = false; }
}));

$("manual-dialog-form").addEventListener("submit", onAction(async event => {
  event.preventDefault();
  await command("MANUAL", { id: manualReviewId, reason: $("dialog-reason").value });
  $("manual-dialog").close();
  notify("已标记待人工。");
}));

$("media-dialog").addEventListener("close", () => {
  $("dialog-media").querySelectorAll("video").forEach(video => video.pause());
});
$("reselect-button").addEventListener("click", () => $("reselect-input").click());
$("reselect-input").addEventListener("change", onAction(async event => {
  const added = addFiles(event.target.files);
  event.target.value = "";
  if (!added.attachments.length) {
    if (added.rejected.length) notify("请选择图片或视频文件。");
    return;
  }
  const review = state.reviews.find(item => item.id === mediaReviewId);
  try {
    await command("ATTACHMENTS", { id: mediaReviewId, attachments: added.attachments });
  } catch (error) {
    if (!error.stalePage) added.attachments.forEach(item => releaseFile(item.id));
    throw error;
  }
  review.attachments.forEach(item => releaseFile(item.id));
  renderMedia($("dialog-media"), added.attachments);
  if (added.rejected.length) notify(`已跳过 ${added.rejected.length} 个非图片／视频文件。`);
}));

async function clearTask(all) {
  const retained = state.reviews.filter(r => r.confirmation || r.status === "manual" || r.publishState === "checking");
  const approved = retained.filter(r => r.confirmation && r.publishState !== "checking").length;
  const drafts = retained.filter(r => r.status === "manual" && (r.handling?.text || r.handling?.notes)).length;
  if (!confirm(all ? `确认全部清空？将删除 ${retained.length} 条未解决记录，含 ${drafts} 份人工草稿、${approved} 条待发布定稿。此操作无法撤销。`
    : `清空本轮队列并重置本次费用？将保留 ${retained.length} 条未解决记录（含 ${approved} 条人工定稿），以及长期跳过和防重发标记。`)) return;
  await manual.flush();
  const attachments = state.reviews.filter(r => all || !retained.includes(r)).flatMap(r => r.attachments);
  await command("CLEAR", { all });
  attachments.forEach(item => releaseFile(item.id));
  notify(all ? "任务记录已全部清空。" : "本轮队列已清空。");
}
$("clear-button").addEventListener("click", onAction(() => clearTask(false)));
$("clear-all").addEventListener("click", onAction(() => clearTask(true)));

chrome.runtime.onMessage.addListener(message => {
  if (message.type === "STATE_CHANGED" && context?.contextId === message.snapshot?.contextId) {
    void applySnapshot(message.snapshot).catch(error => { if (!error.stalePage) notify(error.message); });
  }
});
window.addEventListener("pagehide", releaseAllFiles);

async function initialize() {
  const response = await sendMessage({ type: "HELLO" });
  await applySnapshot(response.snapshot, true);
  if (context?.contextId) {
    connectPanel();
    productEditor = initializeProducts({ notify, finishLinked, captureContext, initialDraft: context.productDraft, renderSourceTitle, showPage: name => switchTab(name, true) });
    productEditor.setLocked(context.catalogLocked);
  }
  initialized = true;
  if (chrome.runtime.id) void archive.connect().catch(e => notify(e.message));
  document.querySelectorAll("[data-initializing]").forEach(node => { node.inert = false; });
  renderAccess();
}

function connectPanel() {
  if (panelPort || !context?.contextId || context.valid === false) return;
  try {
    panelPort = chrome.runtime.connect({ name: `panel:${context.contextId}` });
    panelPort.onMessage.addListener(async message => {
      if (message.type !== "UPDATE_FLUSH") return;
      let ok = true;
      try { await draftWrites; await manual.flush(); await productEditor?.prepareToClose(); } catch { ok = false; }
      panelPort?.postMessage({ type: "UPDATE_UI_READY", jobId: message.jobId, ok });
    });
    panelPort.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      panelPort = null;
      setTimeout(connectPanel, 1000);
    });
  } catch { /* Reloading the extension invalidates this document; its records remain saved. */ }
}

initialize().catch(error => {
  $("error-banner").textContent = error.message;
  $("error-banner").hidden = false;
});
