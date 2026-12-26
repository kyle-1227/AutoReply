import { findProduct } from "../../features/catalog/product-catalog.js";
import { NATIVE_HOST, APP_VERSION, PROTOCOL_VERSION, COST_TRACKING_VERSION, MAX_MESSAGE_BYTES } from "../../protocol.js";
import { createQueue, waitForDelay } from "../../shared/utils/queue.js";
import { readFailureRecord } from "../../features/reviews/review-context.js";
import { UPDATE_FIELDS, UPDATE_VERSION } from "../../update-protocol.js";

const componentError = message => Object.assign(new Error(message), { code: "COMPONENT_UNAVAILABLE" });
const missingComponent = () => componentError("本机组件未安装或无法启动，请运行 AutoReply 安装程序。");

function waitFor(promise, signal) {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

// One Native Messaging connection per browser environment, shared by its tasks.
export class NativeClient {
  constructor(runtime, { onDisconnect = () => {}, onHealth = async () => {}, onCosts = async () => {}, onUpdate = async () => {}, timeoutMs = 8000 } = {}) {
    Object.assign(this, { runtime, onDisconnect, onHealth, onCosts, onUpdate, timeoutMs });
    this.port = null;
    this.healthPromise = null;
    this.pending = new Map();
    this.costMessages = createQueue();
    this.costSessionId = null;
    this.costError = null;
  }

  get connected() { return Boolean(this.port); }

  connect() {
    if (this.port) return;
    try { this.port = this.runtime.connectNative(NATIVE_HOST); }
    catch { throw missingComponent(); }
    const port = this.port;
    this.costError = null;
    port.onMessage.addListener(message => {
      if (this.port !== port) return;
      if (["UPDATE_PREPARE", "UPDATE_DETACH"].includes(message?.type)) {
        void Promise.resolve(this.onUpdate(message)).catch(() => {}); return;
      }
      if (message?.type === "COST_EVENT") {
        void this.costMessages(async () => {
          if (this.port !== port || message.sessionId !== this.costSessionId) return;
          let accepted = true;
          try { await this.onCosts(message); }
          catch { accepted = false; }
          if (this.port !== port) return;
          if (!accepted) this.costError = Object.assign(new Error("费用记录无法保存，任务已暂停，未发起新的模型请求。"), { code: "COST_STORAGE_FAILED" });
          try { await this.rawRequest("cost_ack", { sessionId: message.sessionId, sequence: message.sequence, taskId: message.taskId, accepted }); }
          finally { if (!accepted && this.port === port) this.disconnect(); }
        }).catch(() => {});
        return;
      }
      const request = this.pending.get(message?.requestId);
      if (!request) return;
      if (typeof message.ok !== "boolean") { request.reject(componentError("本机组件返回格式无效，请更新组件。")); return; }
      if (message.ok) request.resolve(message.data);
      else request.reject(Object.assign(new Error(message.error?.message || "本机处理失败。"),
        { code: message.error?.code || "COMPONENT_ERROR", status: message.error?.status }));
    });
    port.onDisconnect.addListener(() => this.releasePort(port, this.runtime.lastError ? missingComponent() : null));
  }

  releasePort(port, reason) {
    if (!port || this.port !== port) return;
    const sessionId = this.costSessionId;
    const error = this.costError || reason || componentError("本机组件连接已中断，请确认组件后继续任务。");
    this.port = null; this.healthPromise = null; this.costSessionId = null;
    for (const request of [...this.pending.values()]) request.reject(error);
    this.onDisconnect(error, sessionId);
  }

  rawRequest(command, payload, signal) {
    signal?.throwIfAborted();
    const requestId = crypto.randomUUID(), message = { requestId, command, payload };
    if (new TextEncoder().encode(JSON.stringify(message)).length > MAX_MESSAGE_BYTES) {
      return Promise.reject(Object.assign(new Error("本条评价和商品资料超过 1 MiB，未截断或发送。"), { code: "INPUT_INVALID" }));
    }
    return new Promise((resolve, reject) => {
      const finish = callback => value => {
        clearTimeout(timer); signal?.removeEventListener("abort", abort);
        this.pending.delete(requestId); callback(value);
      };
      const abort = () => request.reject(signal.reason);
      const timeout = ["credentials", "translate_configure", "translate_preview", "translate_status", "review_pair", "review_submit"].includes(command) || ["update_check", "update_start", "update_test"].includes(command) ? this.timeoutMs * 4 : this.timeoutMs;
      const timer = setTimeout(() => request.reject(Object.assign(componentError("本机组件响应超时，请稍后继续。"), { timedOut: true })), timeout);
      const request = { resolve: finish(resolve), reject: finish(reject) };
      this.pending.set(requestId, request);
      signal?.addEventListener("abort", abort, { once: true });
      const port = this.port;
      try { port.postMessage(message); }
      catch { const error = missingComponent(); request.reject(error); this.releasePort(port, error); }
    });
  }

  check(signal) {
    try { signal?.throwIfAborted(); this.connect(); } catch (error) { return Promise.reject(error); }
    if (!this.healthPromise) {
      const port = this.port;
      const promise = this.rawRequest("health", {}).then(async health => {
        if (this.port !== port) throw componentError("本机组件连接已更换，请重新检查。");
        if (health?.protocolVersion !== PROTOCOL_VERSION || health?.componentVersion !== APP_VERSION) {
          throw Object.assign(componentError(`本机组件版本不兼容（插件 ${APP_VERSION}，组件 ${health?.componentVersion || "未知"}），请同步更新插件和组件。`),
            { componentVersion: typeof health?.componentVersion === "string" ? health.componentVersion : null });
        }
        this.costSessionId = health.costTrackingVersion === COST_TRACKING_VERSION ? health.costSessionId : null;
        await this.onHealth(health);
        if (this.port !== port) throw componentError("本机组件连接已更换，请重新检查。");
        return health;
      }).catch(error => { if (this.healthPromise === promise) this.healthPromise = null; throw error; });
      this.healthPromise = promise;
    }
    return waitFor(this.healthPromise, signal);
  }

  async request(command, payload, signal) {
    const checked = this.check(signal), port = this.port;
    await checked;
    signal?.throwIfAborted();
    if (this.port !== port) throw componentError("本机组件连接已更换，请重新检查。");
    return this.rawRequest(command, payload, signal);
  }

  async updateRequest(command, payload = {}, onHealth) {
    if (command !== "health" && !Object.hasOwn(UPDATE_FIELDS, command)) throw componentError("不支持此更新操作。");
    this.connect();
    const port = this.port;
    const health = await this.rawRequest("health", {});
    if (health?.protocolVersion !== PROTOCOL_VERSION) throw componentError("本机通信协议不兼容，请手动安装配套组件。");
    if (onHealth) await onHealth(health);
    if (command === "health") return health;
    if (health.updateProtocolVersion !== UPDATE_VERSION) throw componentError("请先手动安装一次支持一键更新的配套组件。");
    if (this.port !== port) throw componentError("本机组件连接已更换，请重新检查更新。");
    return this.rawRequest(command, payload);
  }

  disconnect() {
    const port = this.port;
    // Locally closing a Chrome port need not fire onDisconnect on this side.
    try { port?.disconnect(); }
    finally { this.releasePort(port); }
  }
}

export async function generateReply(review, { client, taskId, generation, products, signal, onStateChange, manual = null }) {
  const input = review.platformReview || { reviewId: review.id,
    product: { productId: null, skuId: null, title: null, variant: null }, rating: null,
    text: review.text, attachments: review.attachments, platformReply: { count: 0, canReply: true }, modifiedAt: null };
  const product = findProduct(products, input.product);
  let operation;
  try {
    operation = manual
      ? await client.request("manual_generate", { taskId, review: input, product, ...manual }, signal)
      : await client.request("generate", { taskId, generation, review: input, product, ...(review.retryId ? { retryId: review.retryId } : {}) }, signal);
    while (operation.status === "pending") {
      if (operation.callState) onStateChange?.(operation.callState);
      await waitForDelay(700, signal);
      operation = await client.request("operation", { taskId, operationId: operation.id }, signal);
    }
  } catch (error) {
    if (manual && (signal?.aborted || error?.timedOut) && client.connected !== false) {
      await client.request("manual_cancel", { taskId, requestId: manual.requestId }).catch(() => {});
    }
    throw error;
  }
  signal?.throwIfAborted();
  if (operation.status === "succeeded") return operation.data;
  if (operation.data?.retryAt) onStateChange?.({ status: "failed", nextRetryAt: operation.data.retryAt });
  if (operation.data?.code === "COST_STORAGE_FAILED") client.disconnect?.();
  const failureRecord = operation.data?.code === "VIDEO_FALLBACK_FAILED" ? readFailureRecord(operation.data.failureRecord) : null;
  if (operation.data?.code === "VIDEO_FALLBACK_FAILED" && !failureRecord) throw componentError("本机组件返回了无效的失败记录，请更新组件后重试。");
  throw Object.assign(new Error(operation.data?.message || "生成已中断，请检查后继续。"),
    { code: operation.data?.code || "GENERATION_FAILED", status: operation.data?.status, ...(failureRecord ? { failureRecord } : {}) });
}
