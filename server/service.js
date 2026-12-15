import { digest } from "./context.js";
import { generateReply } from "./reply-generator.js";
import { validateReview, readFailureRecord } from "../extension/review-context.js";
import { productDocument, shopKey } from "../extension/product-catalog.js";
import { RETENTION_MS, isActive, isFinished } from "../extension/model.js";
import { categoryIds as normalizeCategories } from "../extension/categories.js";
import { errorStatus } from "./llm-call.js";

export const LEASE_MS = 90000;
const fail = (message, status = 409) => { throw Object.assign(new Error(message), { status }); };

function generationError(error, retryAt) {
  // Provider errors may echo buyer data; expose only fixed classifications.
  const failureRecord = error.code === "VIDEO_FALLBACK_FAILED" ? readFailureRecord(error.failureRecord) : null;
  const status = errorStatus(error);
  const code = failureRecord ? "VIDEO_FALLBACK_FAILED" : ["KEY_MISSING", "OUTPUT_INVALID", "INPUT_INVALID", "COST_STORAGE_FAILED", "MODEL_REFUSED"].includes(error.code) ? error.code : "GENERATION_FAILED";
  const messages = {
    KEY_MISSING: "生成服务未配置模型 Key。",
    OUTPUT_INVALID: "模型输出未通过校验，请检查后继续。",
    MODEL_REFUSED: "模型明确拒绝处理，任务已暂停，请人工核查。",
    VIDEO_FALLBACK_FAILED: "视频模型与 Haiku 回退均失败，请稍后重试这条评价。",
    COST_STORAGE_FAILED: "费用记录无法保存，任务已暂停，未发起新的模型请求。请重新连接组件后继续。",
    401: "模型 Key 无效，请负责人通过安装向导更新模型账户。",
    402: "模型账户额度或支付受限，请检查 OpenRouter 账户。",
    403: "模型访问受限，请核对账户权限和数据策略后继续。",
    404: "所选模型端点不可用，请负责人检查模型端点。",
    429: "模型服务限流，请等待后继续。",
  };
  return {
    code,
    message: messages[code] || messages[status] || "模型调用失败，请检查生成服务和网络后继续。",
    status,
    retryAt: retryAt || null,
    ...(failureRecord ? { failureRecord } : {}),
  };
}

// Temporary processing only. Product libraries belong to browser profiles.
export class ReplyService {
  constructor({ settings, generate = generateReply, now = Date.now }) {
    Object.assign(this, { settings, generate, now });
    this.runs = new Map();
  }

  control(id, { source, generation, status, costRoundId = null, categoryIds }) {
    this.cleanup();
    const shop = shopKey(source), previous = this.runs.get(id);
    if (this.runs.get("manual:" + id)?.work && this.runs.get("manual:" + id).shop !== shop) fail("任务不属于当前店铺。");
    const selected = normalizeCategories(categoryIds === undefined ? previous?.categoryIds : categoryIds);
    if (costRoundId !== null && (typeof costRoundId !== "string" || !/^[\w-]{1,100}$/.test(costRoundId))) fail("费用轮次无效。", 400);
    if (!Number.isSafeInteger(generation) || generation < 0 || !["running", "recovering", "paused", "completed", "ended"].includes(status)) fail("任务控制参数无效。", 400);
    if (previous && previous.shop !== shop) fail("任务不属于当前店铺。");
    if (previous && generation === previous.generation && JSON.stringify(selected) !== JSON.stringify(previous.categoryIds)) fail("店铺类目已改变，请暂停后重新开始。");
    if (previous && (previous.generation > generation || (previous.generation === generation && status === "running" && previous.status !== "running"))) {
      fail("任务执行已失效，请暂停后重新开始。");
    }
    if (previous && (generation > previous.generation || status !== "running")) this.cancelCalls(previous);
    const expiresAt = isFinished({ status }) ? previous?.expiresAt || this.now() + RETENTION_MS : null;
    const run = previous || { operations: new Map() };
    Object.assign(run, { shop, generation, status, heartbeat: this.now(), expiresAt, costRoundId, categoryIds: selected });
    this.runs.set(id, run);
    return { status, generation, expiresAt };
  }

  requireRun(id, generation) {
    const run = this.runs.get(id);
    if (!run || run.generation !== generation) fail("任务执行已失效，请重新开始。");
    return run;
  }

  heartbeat(id, generation) {
    this.cleanup();
    const run = this.requireRun(id, generation);
    if (!isActive(run)) fail("本机任务已暂停，请重新开始。");
    run.heartbeat = this.now();
    return { status: run.status };
  }

  submitManual(id, { requestId, source, costRoundId, categoryIds, review, product = null, notes, category, reason }) {
    this.cleanup();
    const shop = shopKey(source), key = "manual:" + id;
    if (![requestId, costRoundId].every(value => typeof value === "string" && /^[\w-]{1,100}$/.test(value)) ||
        typeof notes !== "string" || notes.length > 4000 || typeof reason !== "string" ||
        !["after_sales", "product", "risk", "general", "operator"].includes(category)) fail("人工辅助参数无效。", 400);
    if (["after_sales", "risk"].includes(category) && !notes.trim()) fail("请先核实情况，填写处理意见。", 400);
    if (this.runs.has(id) && this.runs.get(id).shop !== shop) fail("任务不属于当前店铺。");
    const run = this.runs.get(key) || { operations: new Map(), shop };
    if (run.shop !== shop) fail("任务不属于当前店铺。");
    const selected = normalizeCategories(categoryIds);
    const assistance = { notes, category, reason };
    review = structuredClone(validateReview(review));
    product = product === null ? null : productDocument(product);
    const operationId = digest(["manual", id, requestId]);
    const fingerprint = digest([shop, costRoundId, review, product, selected, assistance]);
    if (run.operations.has(operationId)) {
      if (run.operations.get(operationId).fingerprint !== fingerprint) fail("本次辅助请求的内容已改变。");
      return this.operation(operationId, id);
    }
    if (run.work) fail("正在为当前任务生成草稿。");
    Object.assign(run, { heartbeat: this.now(), status: "running", costRoundId, categoryIds: selected });
    this.runs.set(key, run);
    return this.begin(id, run, operationId, fingerprint, review, product, assistance);
  }

  cancelManual(id, requestId) {
    const run = this.runs.get("manual:" + id);
    if (run?.work?.id !== digest(["manual", id, requestId])) return { cancelled: false };
    this.cancelCalls(run);
    run.status = "paused";
    return { cancelled: true };
  }

  submit(id, { generation, review, product = null, retryId }) {
    this.cleanup();
    const run = this.requireRun(id, generation);
    if (run.status !== "running") fail("任务未运行，不能生成回复。");
    review = structuredClone(validateReview(review));
    product = product === null ? null : productDocument(product);
    if (retryId !== undefined && (typeof retryId !== "string" || !/^[\w-]{1,100}$/.test(retryId))) fail("重试标识无效。", 400);
    const operationId = digest([id, generation, review.reviewId, retryId]), fingerprint = digest([review, product, run.categoryIds]);
    const previous = run.operations.get(operationId);
    if (previous) {
      if (previous.fingerprint !== fingerprint) fail("同一操作的评价或商品资料内容发生变化，请重新开始。");
      return this.operation(operationId, id);
    }
    if (run.work) fail("该任务已有正在生成的评价。");
    return this.begin(id, run, operationId, fingerprint, review, product);
  }

  begin(id, run, operationId, fingerprint, review, product, assistance = null) {
    run.operations.set(operationId, { fingerprint, status: "pending", data: null });
    const work = { id: operationId, controller: new AbortController(), callState: null, categoryIds: [...run.categoryIds],
      costs: this.costs?.forRun({ taskId: id, roundId: run.costRoundId, shop: run.shop }) };
    run.work = work;
    const current = () => run.work === work && run.status === "running";
    const [platform, market, shopId] = JSON.parse(run.shop);
    Promise.resolve().then(() => {
      if (!current()) return;
      return this.generate(review, { source: { platform, market, shopId }, products: product ? [product] : [], categoryIds: work.categoryIds,
        assistance, settings: this.settings, signal: work.controller.signal, costs: work.costs,
        onStateChange: state => { if (current()) work.callState = state; } });
    }).then(result => {
      if (current()) Object.assign(run.operations.get(operationId), { status: "succeeded", data: result });
    }).catch(error => {
      if (!current()) return;
      const data = generationError(error, work.callState?.nextRetryAt);
      Object.assign(run.operations.get(operationId), { status: "failed", data });
    }).finally(() => {
      if (run.work !== work) return;
      run.work = null;
      if (assistance) run.status = "completed";
    });
    return this.operation(operationId, id);
  }

  operation(id, runId) {
    this.cleanup();
    const manual = this.runs.get("manual:" + runId);
    const run = manual?.operations.has(id) ? manual : this.runs.get(runId);
    const operation = run?.operations.get(id);
    if (run && run === manual && run.work?.id === id) run.heartbeat = this.now();
    if (!operation) fail("生成记录不存在或已过期。", 404);
    return structuredClone({ id, status: operation.status, data: operation.data,
      callState: run.work?.id === id ? run.work.callState : null });
  }

  cancelCalls(run) {
    const work = run.work;
    run.work = null;
    if (!work) return;
    Object.assign(run.operations.get(work.id), { status: "cancelled", data: null });
    work.controller.abort();
  }

  cleanup() {
    const now = this.now();
    for (const [id, run] of this.runs) {
      if (isActive(run) && run.heartbeat + LEASE_MS <= now) {
        this.cancelCalls(run); run.status = "paused";
      }
      if ((run.expiresAt || run.heartbeat + RETENTION_MS) <= now) {
        this.cancelCalls(run); this.runs.delete(id);
      }
    }
  }

  close() {
    for (const run of this.runs.values()) this.cancelCalls(run);
    this.runs.clear();
  }
}
