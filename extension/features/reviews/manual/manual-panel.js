import { manualCategoryLabel, hasManualDraft } from "../manual/labels.js";
import { $, labelButton } from "../../../shared/ui/ui.js";
import { renderMedia } from "../../../shared/ui/media.js";
import { isActive } from "../../../core/tasks/model.js";
import { manualProduct } from "./manual-product.js";
import { manualTranslation } from "./manual-translation.js";

export function manualPanel({ command, captureContext, notify, onAction, getState }) {
  const notes = $("handling-notes"), text = $("handling-reply"), status = $("manual-status");
  let editor = null;
  function showStatus(message, kind = "") {
    status.textContent = message;
    status.dataset.kind = kind;
  }
  const list = () => getState().reviews.filter(r => r.status === "manual");
  const focused = () => list().find(r => r.id === editor?.id);
  const current = e => editor === e && e.scope.isCurrent();
  const materials = manualProduct({ focused, current, getEditor: () => editor, render, notify, onAction });
  const translation = manualTranslation({ getEditor: () => editor, focused, current, flush, reply: text });
  function close() {
    materials.reset();
    editor = null;
    translation.reset();
    $("manual-inbox").hidden = false;
    $("manual-detail").hidden = true;
    renderMedia($("manual-media"), []);
    notes.value = text.value = "";
  }
  function render() {
    if (!editor) return;
    const item = focused();
    if (!item) { close(); return; }
    const locked = Boolean(editor.busy);
    // A panel reopened while assistance was running can receive the saved result later.
    if (!editor.dirty && !editor.busy && !editor.requestId && item.handling?.version > editor.version) {
      editor.version = item.handling.version;
      text.value = item.handling.text;
      notes.value = item.handling.notes;
      showStatus("已载入最新草稿。");
    }
    $("manual-original").textContent = item.text || "仅图片、视频或评分";
    $("manual-index").textContent = (list().indexOf(item) + 1) + " / " + list().length;
    $("manual-length").textContent = text.value.length + " / 300";
    for (const field of [notes, text, $("manual-save"), $("manual-skip"), $("manual-external")]) field.disabled = locked;
    $("manual-locate").disabled = locked || !item.platformReview;
    $("manual-publish").disabled = locked || !!editor.requestId || !item.platformReview || !text.value.trim() || item.publishState === "uncertain";
    $("manual-back").disabled = !!editor.busy;
    $("manual-assist").disabled = !!locked || !!editor.requestId || !item.platformReview;
    labelButton($("manual-assist"), "ai", editor.requestId ? "正在生成…" : notes.value.trim() ? "AI 辅助生成回复" : "重新生成");
    $("manual-cancel").hidden = !editor.requestId;
    $("manual-hint").textContent = ["after_sales", "risk"].includes(item.manualCategory)
      ? "请先核实情况并填写处理意见。AI 只协助措辞，发布前仍需确认。"
      : "处理意见只用于本条评价。AI 生成草稿后由你确认发布。";
    $("manual-assist").title = $("manual-hint").textContent;
    notes.placeholder = ["after_sales", "risk"].includes(item.manualCategory)
      ? "请先核实情况，再填写处理意见" : "补充已核实的情况，仅供本条评价使用";
    translation.render();
    for (const field of $("manual-product-view").querySelectorAll("button, input, textarea, select"))
      field.disabled = !!locked && field.id !== "case-export";
  }
  async function open(id) {
    if (editor) {
      const previous = editor;
      if (previous.busy || previous.id === id) return;
      await flush();
      if (!current(previous) || previous.busy) return;
    }
    const item = list().find(r => r.id === id);
    if (!item) return close();
    materials.reset();
    translation.reset();
    const e = editor = { id, scope: captureContext(), version: item.handling?.version || 0, writes: Promise.resolve() };
    const review = item.platformReview;
    $("manual-inbox").hidden = true;
    $("manual-detail").hidden = false;
    $("manual-detail").dataset.reviewId = id;
    $("manual-number").textContent = "评价 " + String(getState().reviews.indexOf(item) + 1).padStart(3, "0");
    $("manual-rating").textContent = review?.rating ? "★".repeat(review.rating) + "☆".repeat(5 - review.rating) : "评分未知";
    $("manual-product").textContent = review?.product.title || "未关联商品";
    $("manual-ids").textContent = review ? "商品 ID  " + review.product.productId + "\nSKU ID  " +
      (review.product.skuId || "未知") + "\n评价 ID  " + review.reviewId : "本地评价，无法公开发布";
    $("manual-identity").open = false;
    $("manual-match").textContent = review ? "正在核对资料…" : "本地评价 · 查看详情";
    $("manual-materials").disabled = !review;
    $("manual-product-view").hidden = true;
    $("manual-facts").textContent = "";
    $("manual-original").textContent = item.text || "仅图片、视频或评分";
    renderMedia($("manual-media"), item.attachments);
    $("manual-category").textContent = manualCategoryLabel(item);
    $("manual-why").textContent = item.manualReason;
    notes.value = item.handling?.notes || "";
    text.value = item.handling?.text ?? item.reply ?? "";
    if (item.publishState === "uncertain") showStatus("历史提交结果不明，已限制重发。", "error");
    else if (hasManualDraft(item)) showStatus("草稿已保存", "saved");
    else showStatus("");
    render();
    if (!$("view-manual").hidden) {
      $("main-content").scrollTop = 0;
      $("manual-back").focus({ preventScroll: true });
    }
    if (review) await materials.load(e, item);
  }

  // Send each revision immediately so closing the side panel cannot discard a queued edit.
  function save() {
    const e = editor;
    if (!e || !current(e)) return;
    // A real edit also cancels a pending assist on the coordinator. Invalidate
    // any local request still waiting for its prerequisite draft to finish.
    delete e.requestId;
    const version = e.version++;
    e.dirty = true;
    const fields = { id: e.id, notes: notes.value, text: text.value, version };
    showStatus("正在保存…");
    render();
    e.writes = command("MANUAL_DRAFT", fields).then(() => {
      if (current(e) && e.version === version + 1) { e.dirty = false; showStatus("草稿已保存", "saved"); }
    }).catch(error => {
      if (current(e) && e.version === version + 1) {
        e.version = focused()?.handling?.version || 0;
        showStatus("未保存，请重试。" + error.message, "error");
      }
      throw error;
    });
    e.writes.catch(() => {});
    return e.writes;
  }
  for (const input of [notes, text]) input.addEventListener("input", save);
  async function flush() {
    const e = editor;
    if (!e) return;
    let pending;
    do {
      pending = e.writes;
      await pending;
    } while (current(e) && pending !== e.writes);
  }
  $("manual-back").addEventListener("click", onAction(async () => {
    const e = editor;
    await flush();
    if (!e || !current(e) || e.busy) return;
    close();
    $("main-content").scrollTop = 0;
  }));
  $("manual-assist").addEventListener("click", onAction(async () => {
    const e = editor;
    if (!e || e.busy || e.requestId || !current(e)) return;
    const requestId = e.requestId = crypto.randomUUID();
    const active = () => current(e) && e.requestId === requestId;
    render();
    try {
      await flush();
      e.scope.check();
      if (!active()) return;
      render();
      showStatus("正在生成待确认草稿…");
      const result = await command("ASSIST_MANUAL", { id: e.id, requestId, version: e.version });
      if (!active()) return;
      const draft = result.reviews.find(r => r.id === e.id)?.handling;
      if (e.dirty || !draft || draft.lastRequestId !== requestId || draft.version !== e.version + 1) {
        showStatus("已保留现有草稿。");
        return;
      }
      text.value = draft.text;
      e.version = draft.version;
      showStatus("AI 草稿已保存，请核对后确认发布。", "saved");
    } catch (error) {
      if (active() && !e.dirty) showStatus(error.message, "error");
    } finally {
      if (active()) { delete e.requestId; render(); }
    }
  }));
  $("manual-cancel").addEventListener("click", onAction(async () => {
    const e = editor;
    if (!e?.requestId || !current(e)) return;
    const requestId = e.requestId;
    delete e.requestId;
    showStatus("已取消辅助生成，原草稿已保留。");
    render();
    await command("CANCEL_ASSIST", { id: e.id, requestId });
  }));
  $("manual-save").addEventListener("click", onAction(save));
  async function act(action, reason) {
    const e = editor;
    if (!e || e.busy || !current(e) || (action === "QUEUE_MANUAL" && e.requestId)) return;
    const finalText = text.value;
    const index = list().indexOf(focused());
    const pauseForLocate = action === "LOCATE_MANUAL" && (isActive(getState()) || getState().reading);
    if (pauseForLocate && !confirm("定位这条评价需要暂停当前任务，是否暂停并定位？")) return;
    if (action === "QUEUE_MANUAL" && !confirm("确认将以下正文加入队尾，轮到时自动公开发布？\n\n" + finalText)) return;
    e.busy = true;
    render();
    try {
      await flush();
      e.scope.check();
      if (!current(e)) return;
      if (action === "QUEUE_MANUAL" && !focused()?.handling) await save();
      if (!current(e)) return;
      const result = await command(action, { id: e.id, version: e.version, text: finalText, reason, pauseForLocate });
      if (action === "LOCATE_MANUAL") return notify("已定位目标评价。");
      const queued = result.status === "paused" ? "人工定稿已加入队尾，点击「继续」后发布。" :
        ["idle", "ended"].includes(result.status) ? "人工定稿已加入队尾，点击「开始」后发布。" : "人工定稿已加入发布队尾。";
      notify(action === "QUEUE_MANUAL" ? queued + (result.error || "") : "已记录处理决定。");
      if (e.scope.isCurrent() && !editor && list().length) await open(list()[index % list().length].id);
    } finally { if (current(e)) { e.busy = false; render(); } }
  }
  $("manual-locate").addEventListener("click", onAction(() => act("LOCATE_MANUAL")));
  $("manual-publish").addEventListener("click", onAction(() => act("QUEUE_MANUAL")));
  $("manual-external").addEventListener("click", onAction(() => act("RESOLVE_MANUAL", "external")));
  $("manual-skip").addEventListener("click", onAction(() => act("RESOLVE_MANUAL", "operator_no_reply")));
  return {
    open, close, flush, render,
    origin: () => editor && focused() && { id: editor.id, documentId: editor.product?.id, productId: focused().platformReview?.product.productId },
    async refreshProduct(id) {
      if (editor?.id !== id || !focused()) return false;
      await materials.load(editor, focused());
      return editor?.id === id;
    },
  };
}
