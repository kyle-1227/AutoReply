import { manualCategoryLabel, hasManualDraft } from "../manual/labels.js";
import { $, element, actionButton, icon } from "../../../shared/ui/ui.js";
import { renderMedia, mediaKey } from "../../../shared/ui/media.js";
import { CATEGORY_SOURCE_NAMES, categoryName } from "../../catalog/categories.js";
import { pendingReviews } from "./review-queue.js";
import { canUndoSkip } from "../../../core/tasks/model.js";
import { FAILURE_REASONS } from "../review-context.js";

const reviewLabels = { pending: "待处理", failed: "生成失败", generated: "已生成 · 待确认", replied: "模拟已回复", manual: "待人工", skipped: "已跳过" };
const skipReasons = { operator_no_reply: "运营决定无需回复", external: "已在店铺处理", unknown: "未确认上次发布结果，已防止重发",
  checking: "等待自动核对发布结果", changed: "评价内容已变化", duplicate: "已拦截重复发布", rejected: "平台拒绝本条回复", media_unavailable: "没有可用的评价信息", not_found: "未在本次未回复列表找到该评价", already_replied: "店铺已回复该评价",
  not_allowed: "平台当前不允许回复", no_button: "未识别到唯一的回复按钮" };
const groupLabels = { ...reviewLabels, pending: "接下来" };

let currentPreviewKey = "";
let renderedListKey = "";
let inboxKey = "";

function stars(rating) {
  return rating ? "★".repeat(rating) + "☆".repeat(5 - rating) : "";
}

const currentCard = $("current-card");
const expand = $("expand-current");
function setExpanded(expanded) {
  currentCard.classList.toggle("expanded", expanded);
  expand.setAttribute("aria-expanded", String(expanded));
  expand.title = expanded ? "收起全文" : "展开全文";
  expand.setAttribute("aria-label", expand.title);
}
expand.addEventListener("click", () => setExpanded(!currentCard.classList.contains("expanded")));
function updateDisclosure() {
  if (!currentCard.clientWidth || currentCard.classList.contains("expanded")) return;
  expand.hidden = ![...currentCard.querySelectorAll(".review-text, .review-product, .reply-box p")]
    .some(node => node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1);
}
new ResizeObserver(updateDisclosure).observe(currentCard);

// Render snapshots without owning or mutating task state.
export function renderReviews(state, pauseRequested = false) {
  const filter = $("review-filter").value;
  $("filter-label").textContent = filter === "all" ? "筛选" : $("review-filter").selectedOptions[0].textContent;
  renderCurrent(state, pauseRequested, filter);
  renderInbox(state.reviews);
  renderLists(state, filter);
}

function renderReply(container, text, manual = false) {
  container.hidden = !text;
  const label = manual ? "人工确认正文" : "生成回复";
  if (!text || (container.lastElementChild?.textContent === text && container.firstElementChild?.textContent === label)) return;
  const copy = element("p", "", text);
  container.replaceChildren(element("span", "field-caption", label), copy);
}

function renderCurrent(state, pauseRequested, filter) {
  const current = state.reviews.find(review => review.id === state.currentId);
  $("current-card").hidden = !current || pauseRequested || (filter !== "all" && filter !== (current?.confirmation ? "approved" : "pending"));
  if ($("current-card").hidden) $("current-media").querySelectorAll("video").forEach(video => video.pause());
  if (!current) {
    if (currentPreviewKey) renderMedia($("current-media"), []);
    currentPreviewKey = "";
    return;
  }
  if (currentCard.dataset.reviewId !== current.id) {
    currentCard.dataset.reviewId = current.id;
    setExpanded(false);
  }
  $("current-status").textContent = current.publishState === "dispatching" ? "正在发布"
    : current.confirmation ? "人工已确认 · 待发布"
    : current.publishState ? "发布核验中" : state.callState?.status === "retry_wait" ? "等待重试" : "正在生成";
  $("current-rating").textContent = stars(current.platformReview?.rating);
  const withdraw = $("current-withdraw");
  withdraw.hidden = !current.confirmation || current.publishState === "dispatching";
  withdraw.dataset.id = current.id;
  withdraw.dataset.version = current.confirmation?.version ?? "";
  $("current-text").textContent = reviewText(current);
  $("current-product").textContent = [current.platformReview?.product.title, current.platformReview?.product.variant].filter(Boolean).join(" · ");
  $("current-product").hidden = !current.platformReview;
  renderReply($("current-reply-box"), current.reply, Boolean(current.confirmation));
  $("current-media-button").hidden = current.attachments.length <= 3;
  if (!$("current-media-button").hidden) $("current-media-button").textContent = "+" + (current.attachments.length - 3);
  $("current-media-button").dataset.id = current.id;
  const key = `${current.id}:${mediaKey(current.attachments)}`;
  if (key !== currentPreviewKey) {
    renderMedia($("current-media"), current.attachments.slice(0, 3));
    currentPreviewKey = key;
  }
  requestAnimationFrame(updateDisclosure);
}

function productDescription(review) {
  const input = review.platformReview;
  return input ? [input.rating === null ? "评分未知" : `${input.rating} 星`, input.product.title, input.product.variant].filter(Boolean).join(" · ") : "";
}

function reviewText(review) {
  if (review.text) return review.text;
  if (review.attachments.length) return "仅图片或视频评价";
  return review.platformReview?.rating ? "仅评分评价" : "无文字评价";
}

function statusBadge(review) {
  const { status } = review;
  const label = status === "approved" ? "人工已确认 · 待发布" : status === "replied" && review.platformReview ? "已发布"
    : review.publishState === "uncertain" ? "发布待核对" : reviewLabels[status];
  const badge = element("span", "badge", label);
  badge.dataset.status = status;
  return badge;
}

function routingDescription(routing) {
  return [`首选模型：${routing.primaryModel}`, `回退模型：${routing.fallbackModel || "未调用"}`,
    `视频输入：${routing.videoOmitted ? "回退时已省略，未识别" : "已提供给视频模型"}`,
    ...routing.attempts.map(attempt => `${attempt.stage === "video" ? "视频模型" : "Haiku 回退"}：${attempt.outcome === "failed" ? FAILURE_REASONS[attempt.reasonCode] || "调用失败" : attempt.outcome === "manual" ? "转人工" : "生成成功"}${attempt.httpStatus ? `（HTTP ${attempt.httpStatus}）` : ""}${attempt.requestId ? `\n请求 ID：${attempt.requestId}` : ""}`)].join("\n");
}

function reviewCard(review, reading) {
  const card = element("article", "review-card");
  card.dataset.reviewId = review.id;
  if (review.platformReview) {
    card.append(element("p", "review-product", productDescription(review)));
    const identity = element("details", "review-provenance");
    identity.append(element("summary", "", "评价与商品编号"),
      element("p", "", `店铺 ID：${review.source.shopId}\n评价 ID：${review.platformReview.reviewId}\n商品 ID：${review.platformReview.product.productId}\nSKU ID：${review.platformReview.product.skuId ?? "未知"}`));
    card.append(identity);
  }
  const text = element("p", "review-text", reviewText(review));
  text.dir = "auto";
  card.append(text);
  const actions = element("div", "card-actions");
  if (review.attachments.length) {
    actions.append(actionButton(`${review.attachments.length} 个附件 · 查看素材`, "media", review.id));
  }
  if (["pending", "failed"].includes(review.status)) {
    const buttons = element("div");
    if (review.status === "failed") {
      const retry = actionButton("重试", "retry", review.id);
      retry.disabled = reading;
      buttons.append(retry);
    }
    buttons.append(actionButton("转人工", "manual", review.id), actionButton("移除", "remove", review.id));
    actions.append(buttons);
  }
  if (review.status === "approved") {
    const withdraw = actionButton("撤回到待人工", "withdraw", review.id);
    withdraw.dataset.version = review.confirmation.version;
    actions.append(withdraw);
  }
  if (canUndoSkip(review)) actions.append(actionButton("撤销跳过", "undo-skip", review.id));
  if (review.status === "manual") actions.append(actionButton("立即处理", "handle", review.id));
  if (actions.childElementCount) card.append(actions);
  if (review.reply) {
    const reply = element("div", "reply-box");
    renderReply(reply, review.reply, Boolean(review.confirmation || (review.replySource && review.replySource !== "automatic")));
    card.append(reply);
  }
  if (review.generationRecord) {
    const record = review.generationRecord, provenance = element("details", "review-provenance");
    provenance.append(element("summary", "", record.product ? "商品资料回复" : "通用回复"), element("p", "", `模型：${record.model}\n规则版本：${record.promptVersion || "旧版"}\n商品资料：${record.product ? `${record.product.name || record.product.id} / ${record.product.version}` : "无，通用回复"}`));
    if (Object.hasOwn(record, "categoryId")) provenance.append(element("p", "", `类目规则：${categoryName(record.categoryId)}\n类目来源：${CATEGORY_SOURCE_NAMES[record.categorySource] || "未记录"}`));
    if (record.routing) provenance.append(element("p", "", routingDescription(record.routing)));
    card.append(provenance);
  }
  if (review.failureRecord) {
    const failure = element("details", "review-provenance failure-details");
    failure.append(element("summary", "", "失败详情"), element("p", "", routingDescription(review.failureRecord.routing)));
    card.append(failure);
  }
  if (review.status === "manual") {
    const reason = element("div", "manual-reason");
    reason.append(element("strong", "", "标记原因"), element("span", "", review.manualReason));
    card.append(reason);
  }
  if (review.status === "skipped" && review.skip) {
    const { reason, stage, at } = review.skip;
    const decision = ["operator_no_reply", "external", "unknown", "checking"].includes(reason)
      ? "" : (stage === "before_publish" ? "发布前跳过 · " : "生成前跳过 · ");
    card.append(element("p", "review-product", `${decision}${skipReasons[reason] || "评价暂不可处理"} · ${new Date(at).toLocaleString()}`));
  }
  return card;
}

function queueItem(review, number, open, reading) {
  const item = element("details", "queue-item");
  item.dataset.reviewId = review.id;
  item.dataset.status = review.status;
  item.open = Boolean(open);
  const summary = element("summary", "review-summary");
  const snippet = element("span", "review-snippet", reviewText(review));
  snippet.dir = "auto";
  summary.append(element("span", "review-number", String(number).padStart(3, "0")));
  if (!review.text && review.platformReview?.rating) summary.append(element("span", "rating-stars", stars(review.platformReview.rating)));
  summary.append(snippet);
  if (review.status !== "pending") summary.append(statusBadge(review));
  const chevron = icon("right");
  chevron.classList.add("queue-chevron");
  if (review.attachments.length) {
    const count = element("span", "attachment-summary");
    count.setAttribute("aria-label", `${review.attachments.length} 个附件`);
    const image = element("img", "icon");
    image.src = "icons/image.svg";
    image.alt = "";
    count.append(image, document.createTextNode(review.attachments.length));
    summary.append(count);
  }
  summary.append(chevron);
  item.append(summary);
  const showDetails = () => item.append(reviewCard(review, reading));
  if (open) {
    showDetails();
    item.querySelectorAll("details").forEach((detail, index) => { detail.open = !!open[index]; });
  } else item.addEventListener("toggle", showDetails, { once: true });
  return item;
}

function renderInbox(reviews) {
  const rows = [];
  reviews.forEach((item, index) => {
    if (item.status !== "manual") return;
    rows.push([item.id, String(index + 1).padStart(3, "0"), stars(item.platformReview?.rating), manualCategoryLabel(item),
      item.platformReview?.product.title || "未关联商品", reviewText(item), item.manualReason, hasManualDraft(item)]);
  });
  const key = JSON.stringify(rows);
  if (key === inboxKey) return;
  inboxKey = key;
  const focused = $("manual-list").contains(document.activeElement) && document.activeElement.dataset.id;
  $("manual-list").replaceChildren(...rows.map(([id, number, rating, category, title, text, reason, draft]) => {
    const card = element("article", "inbox-row"), head = element("div", "card-heading");
    head.append(element("span", "review-number", number), element("span", "rating-stars", rating), element("span", "category", category));
    const button = actionButton(draft ? "继续处理" : "立即处理", "handle", id);
    button.append(icon("right"));
    const actions = element("div", "inbox-actions");
    const why = element("span", "reason", reason);
    why.title = reason;
    actions.append(why, button);
    const copy = element("p", "case-preview", text);
    copy.dir = "auto";
    card.append(head, element("h3", "review-product", title), copy);
    if (draft) {
      const saved = element("span", "saved", "已保存草稿");
      saved.prepend(icon("check"));
      actions.insertBefore(saved, button);
      card.append(why);
    }
    card.append(actions);
    return card;
  }));
  if (focused) [...$("manual-list").querySelectorAll("button")].find(node => node.dataset.id === focused)?.focus({ preventScroll: true });
  $("manual-empty").hidden = rows.length > 0;
}

function renderLists(state, filter) {
  const { reviews } = state;
  // Draft keystrokes change the detail editor only. Avoid rebuilding the whole queue.
  const key = JSON.stringify([filter, reviews, state.queueCursor, state.reading, state.mode],
    (key, value) => key === "handling" ? undefined : value);
  if (key === renderedListKey) return; // Keep focus and disclosure state on unchanged snapshots.
  renderedListKey = key;
  const expanded = new Map([...$("review-list").querySelectorAll(".queue-item[open]")].map(item => [
    item.dataset.reviewId, [...item.querySelectorAll("details")].map(detail => detail.open),
  ]));
  const focused = document.activeElement;
  const focusedReview = focused?.closest("details[data-review-id]")?.dataset.reviewId;
  const groups = { pending: [], failed: [], generated: [], replied: [], manual: [], skipped: [] };
  const numbers = new Map();
  if (["all", "pending", "approved"].includes(filter)) groups.pending = pendingReviews(state)
    .filter(review => filter === "all" || review.status === filter);
  reviews.forEach((review, index) => {
    numbers.set(review.id, index + 1);
    if (review.status !== "pending") groups[review.status]?.push(review);
  });
  const sections = [];
  for (const [status, baseLabel] of Object.entries(groupLabels)) {
    const label = filter === "approved" ? "人工待发布" : status === "replied" && state.mode === "llm" ? "已发布" : baseLabel;
    if (filter !== "all" && filter !== status && !(filter === "approved" && status === "pending")) continue;
    const items = groups[status];
    if (filter === "all" && status !== "pending" && !items.length) continue;
    const section = element("section", "queue-group");
    section.dataset.reviewGroup = status;
    const heading = element("h3", "group-heading", label);
    heading.id = `group-${status}`;
    heading.append(element("span", "group-count", items.length));
    section.setAttribute("aria-labelledby", heading.id);
    const header = element("div", "group-header");
    header.append(heading);
    if (status === "failed" && items.length) {
      const retry = actionButton("重试全部失败", "retry-all");
      retry.disabled = Boolean(state.reading);
      header.append(retry);
    }
    section.append(header);
    if (items.length) section.append(...items.map(review => queueItem(review, numbers.get(review.id), expanded.get(review.id), state.reading)));
    else section.append(element("p", "queue-empty", `暂无${status === "pending" && filter !== "approved" ? "待处理" : label}评价`));
    sections.push(section);
  }
  const main = $("main-content");
  const position = main.scrollTop;
  $("review-list").replaceChildren(...sections);
  if (!$("view-tasks").hidden && position) main.scrollTop = position;
  if (focusedReview) {
    const row = [...$("review-list").querySelectorAll("details[data-review-id]")].find(item => item.dataset.reviewId === focusedReview);
    const target = focused.dataset.action ? [...(row?.querySelectorAll("button") || [])].find(button => button.dataset.action === focused.dataset.action) : row?.firstElementChild;
    target?.focus({ preventScroll: true });
  }
}
