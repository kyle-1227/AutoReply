import { generateReply } from "../../../core/native/native-client.js";
import { COST_TRACKING_VERSION } from "../../../protocol.js";
import { reviewContent } from "../review-context.js";
import { isActive } from "../../../core/tasks/model.js";
import { shopKey } from "../../../core/store/identity.js";
import { readReviews, highlightReview } from "../review-reader.js";

export function verificationWindow(state) {
  const list = state.reviews.filter(r => r.platformReview).sort((a, b) => (a.listPosition?.index ?? Infinity) - (b.listPosition?.index ?? Infinity));
  const pending = r => r.publishState === "checking";
  let center = list.findIndex(r => r.id === state.checkpointId && pending(r));
  if (center < 0) center = list.findIndex(pending);
  if (center < 0) return [];
  const saved = list[center].verificationIds;
  if (Array.isArray(saved) && saved.length <= 7 && saved.includes(list[center].id)) {
    const byId = new Map(list.map(item => [item.id, item]));
    return saved.map(id => byId.get(id)).filter(Boolean);
  }
  return list.slice(Math.max(0, center - 3), center + 4);
}

export function reconcileAttempts(runner, window, observations) {
  for (const item of window) {
    if (item.publishState !== "checking") continue;
    delete item.verificationIds;
    const match = observations.find(row => row.id === item.platformReview.reviewId);
    if (match?.text && match.text === item.reply) {
      item.status = "replied";
      item.completedAt = runner.now();
      delete item.publishState;
      delete item.handling;
      delete item.confirmation;
      delete item.skip;
    } else if (match?.available) {
      delete item.skip;
      if (item.confirmation) {
        if (!match.review || reviewContent(match.review) !== reviewContent(item.platformReview)) {
          runner.skipReview(item, match.review ? "changed" : "unknown");
        } else {
          item.status = "approved";
          item.publishState = "ready";
          if (runner.state.status === "completed") runner.state.status = "paused";
        }
      } else if (item.replySource === "automatic" || (!item.replySource && !item.handling && item.generationRecord?.result?.decision === "reply")) {
        item.status = "pending";
        item.publishState = "ready";
        runner.state.queueCursor = { reviewId: item.id };
        if (runner.state.status !== "running") runner.state.status = "paused";
      } else {
        item.status = "manual";
        delete item.publishState;
      }
    } else runner.skipReview(item, match?.text ? "external" : "unknown");
  }
  runner.state.checkpointId = runner.state.reviews.find(r => r.publishState === "checking")?.id;
  runner.state.error = "";
}

// AI only uses the saved review. Its cancellation and writes are independent of the browser worker.
export async function assistManual(owner, context, payload) {
  const { id, taskId, bindingRevision } = context, { requestId, version } = payload;
  const runner = owner.runner(taskId), state = runner.state;
  if (runner.assistance) throw new Error("已有人工辅助请求正在进行。");
  if (typeof requestId !== "string" || !/^[\w-]{1,100}$/.test(requestId)) throw new Error("辅助请求标识无效。");
  const work = runner.assistance = { id: payload.id, requestId, controller: new AbortController() };
  const signal = work.controller.signal, source = state.reviewSource;
  const current = () => {
    signal.throwIfAborted();
    owner.require(id, taskId, bindingRevision);
    const item = runner.getReview(payload.id);
    if (state !== runner.state || runner.assistance !== work || owner.updating || !source ||
        item.status !== "manual" || !item.platformReview || shopKey(item.source) !== shopKey(source))
      throw new Error("待人工评价或店铺已变化。");
    return item;
  };
  async function checkShop() {
    const tab = await owner.browser.tabs.get(context.tabId);
    if (!await owner.checkReadSource(taskId) || shopKey(await owner.shopAt(tab)) !== shopKey(source))
      throw new Error("请返回原店铺评价页。");
    return current();
  }
  try {
    const item = await checkShop();
    if (item.handling?.lastRequestId === requestId) return;
    if ((item.handling?.version || 0) !== version) throw new Error("草稿已变化。");
    const category = item.manualSource === "operator" ? "operator" : item.manualCategory || "general";
    const notes = item.handling?.notes || "";
    if (["after_sales", "risk"].includes(category) && !notes.trim()) throw new Error("请先核实情况并填写处理意见。");
    const health = await owner.native.request("health", {}, signal);
    if (health.manualVersion !== 2 || health.costTrackingVersion !== COST_TRACKING_VERSION)
      throw new Error("请更新配套本机组件以支持并行 AI 辅助生成。");
    if (!health.hasModelKey) throw new Error("请先配置模型账户。");
    const catalog = await owner.catalog.read(source);
    const costRoundId = await owner.costs.ensureRound(taskId, source, state.costEpoch || 0);
    await runner.enqueue(async () => {
      if (current() !== item) throw new Error("草稿已变化。");
      const handling = { text: item.reply || "", notes, version, ...item.handling, lastRequestId: requestId };
      await runner.saveManualRow(item, { ...item, handling });
    });
    current();
    const { result } = await generateReply(item, { client: owner.native, taskId, products: catalog.products, signal,
      manual: { requestId, source, categoryIds: catalog.categoryIds, costRoundId, notes, category, reason: item.manualReason || "" } });
    await checkShop();
    await runner.enqueue(async () => {
      const live = current(), draft = live.handling;
      if (draft?.version !== version || draft.lastRequestId !== requestId) throw new Error("草稿已修改，已保留人工编辑。");
      const text = result?.replyText;
      if (result?.decision !== "reply" || typeof text !== "string" || !text.trim() || text.length > 300)
        throw new Error(result?.reason || "无法生成合适的回复，原草稿已保留。");
      await runner.saveManualRow(live, { ...live, handling: { ...draft, text, aiText: text, version: version + 1 } });
    });
  } finally {
    if (runner.assistance === work) runner.assistance = null;
  }
}

// Temporarily claim the existing task without starting its automatic queue.
export async function runManual(owner, context, action, payload = {}) {
  const { id, taskId, bindingRevision } = context;
  const runner = owner.runner(taskId), { state } = runner;
  if (runner.work || state.reading || isActive(state)) throw new Error("请先暂停自动任务再处理评价。");
  const work = { manual: true, controller: new AbortController(), id: payload.id };
  const signal = work.controller.signal;
  const current = () => {
    signal.throwIfAborted();
    owner.require(id, taskId, bindingRevision);
    if (runner.work !== work || state !== runner.state) throw new Error("当前任务已变化。");
  };
  runner.work = work;
  const browser = owner.browser;
  let item;
  try {
    const tab = await browser.tabs.get(context.tabId);
    if (!await owner.checkReadSource(taskId) || !state.reviewSource || shopKey(await owner.shopAt(tab)) !== shopKey(state.reviewSource))
      throw new Error("请返回原店铺评价页，等待页面加载完成。");
    current();
    state.error = "";
    const shopId = state.reviewSource.shopId;
    if (action === "CHECK_ATTEMPTS") {
      const window = verificationWindow(state);
      if (!window.length) return;
      const ids = window.map(r => r.platformReview.reviewId);
      const check = window.filter(r => r.publishState === "checking").map(r => r.platformReview.reviewId);
      const result = await (owner.runnerOptions.verifyAttempts || readReviews)(context, { browser, signal, lookup: { shopId, ids, check, confirmedIds: window.filter(r => r.confirmation).map(r => r.platformReview.reviewId) } });
      current();
      await runner.enqueue(async () => {
        current();
        reconcileAttempts(runner, window, result);
        await runner.commit();
      });
      return;
    }
    item = runner.getReview(payload.id);
    if (item.status !== "manual" || !item.platformReview || shopKey(item.source) !== shopKey(state.reviewSource))
      throw new Error("这条待人工评价已变化。");
    const reviewId = item.platformReview.reviewId, position = runner.lookupPosition(item);
    if (action === "LOCATE_MANUAL") {
      const found = await readReviews(context, { browser, signal, lookup: { shopId, reviewId, position } });
      current();
      if (!found) throw new Error("未在当前店铺找到评价，草稿已保留。");
      const result = await browser.scripting.executeScript({ target: { tabId: context.tabId }, world: "MAIN",
        func: highlightReview, args: [context.url, shopId, reviewId] });
      current();
      if (!result.find(r => r.frameId === 0)?.result) throw new Error("目标评价已变化，请重新定位。");
      return;
    }
    throw new Error("无法识别人工操作。");
  } catch (error) {
    if (runner.work === work) {
      await runner.enqueue(async () => {
        if (runner.work !== work) return;
        state.error = error.message;
        await runner.commit();
      });
    }
    throw error;
  } finally {
    if (runner.work === work) runner.work = null;
  }
}
