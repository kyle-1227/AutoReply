import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ReplyService } from "./service.js";
import { DEFAULT_SETTINGS } from "./reply-generator.js";
import { APP_VERSION, PROTOCOL_VERSION, COST_TRACKING_VERSION, MAX_MESSAGE_BYTES } from "../extension/protocol.js";
import { Credentials } from "./credentials.js";
import { ReviewChannel } from "./review-channel.js";
import { LibreTranslator } from "./libre-translator.js";
import { TRANSLATION_VERSION } from "../extension/translation-protocol.js";
import { isActive } from "../extension/model.js";
import { CostTracker } from "./cost-tracker.js";
import { CATEGORY_RULES_VERSION } from "../extension/categories.js";
import { DEFAULT_PROMPT } from "./prompt-rules.js";
import { UpdateService } from "./update-service.js";
import { UPDATE_FIELDS, UPDATE_VERSION } from "../extension/update-protocol.js";

const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status, code: "INPUT_INVALID" }); };

export function dispatch(service, command, payload, credentials = null, translator = null) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) fail("请求参数格式无效。");
  if (command === "review_pair" || command === "review_submit") return service.reviewChannel.request(command, payload);
  if (command === "health") return { protocolVersion: PROTOCOL_VERSION, componentVersion: APP_VERSION,
    ...(service.reviewChannel ? { reviewSyncVersion: 1 } : {}),
    translationVersion: translator ? TRANSLATION_VERSION : 0,
    manualVersion: 2, hasModelKey: Boolean(service.settings.apiKey), canSaveKey: Boolean(credentials),
    costTrackingVersion: service.costs ? COST_TRACKING_VERSION : 0, costSessionId: service.costs?.sessionId || null,
    categoryRulesVersion: CATEGORY_RULES_VERSION, promptVersion: DEFAULT_PROMPT.version, updateProtocolVersion: service.updates ? UPDATE_VERSION : 0 };
  if (command === "translate_status" || command === "translate_configure" || command === "translate_preview") {
    if (!translator) fail("请同步更新扩展和本机组件后使用中文翻译。", 409);
    const fields = command === "translate_configure" ? ["port"] :
      command === "translate_preview" ? ["text", "sourceLanguage"] : [];
    if (Object.keys(payload).some(key => !fields.includes(key))) fail("翻译请求参数无效。");
    if (command === "translate_status") return translator.status();
    if (command === "translate_configure") return translator.save(payload);
    return translator.preview(payload);
  }
  if (Object.hasOwn(UPDATE_FIELDS, command)) {
    if (!service.updates) fail("请先安装支持一键更新的配套组件。");
    if (Object.keys(payload).some(key => !UPDATE_FIELDS[command].includes(key))) fail("更新操作包含不支持的参数。");
    return service.updates.command(command, payload);
  }
  if (command === "cost_ack") return service.costs?.acknowledge(payload) || { acknowledged: false };
  if (command === "cost_reconcile") return service.costs?.reconcile(payload.entries) || { accepted: false };
  if (command === "credentials") {
    if (!credentials) fail("请安装支持插件内填写 API Key 的新版本机组件。");
    if (Object.keys(payload).length !== 1 || !Object.hasOwn(payload, "apiKey")) fail("模型账户参数无效。");
    if ([...service.runs.values()].some(isActive)) fail("请先暂停本浏览器环境中的生成任务，再更新 API Key。");
    return credentials.save(payload.apiKey, service.settings).then(() => ({ hasModelKey: Boolean(service.settings.apiKey) }));
  }
  const { taskId, ...input } = payload;
  if (typeof taskId !== "string" || !/^[\w-]{1,100}$/.test(taskId)) fail("任务标识无效。");
  if (command === "control") {
    if (Object.keys(input).some(key => !["source", "generation", "status", "costRoundId", "categoryIds"].includes(key))) fail("任务控制只接受归属、执行状态、费用轮次和内置类目。");
    return service.control(taskId, input);
  }
  if (command === "heartbeat") return service.heartbeat(taskId, input.generation);
  if (command === "manual_generate") {
    const fields = ["requestId", "source", "costRoundId", "categoryIds", "review", "product", "notes", "category", "reason"];
    if (Object.keys(input).some(key => !fields.includes(key))) fail("人工辅助请求包含不支持的参数。");
    return service.submitManual(taskId, input);
  }
  if (command === "manual_cancel") return service.cancelManual(taskId, input.requestId);
  if (command === "generate") {
    if (Object.keys(input).some(key => !["generation", "review", "product", "retryId"].includes(key))) fail("生成只接受评价、当前商品资料、执行代次和重试标识。");
    return service.submit(taskId, input);
  }
  if (command === "operation" && /^[a-f0-9]{64}$/.test(input.operationId || "")) return service.operation(input.operationId, taskId);
  fail("无法识别本机处理命令。");
}

// Each stdout write is one complete frame. No logs or credentials enter stdout.
export function openNativePort({ input = process.stdin, output = process.stdout, handle, onClose }) {
  let buffer = Buffer.alloc(0), closed = false;
  const close = () => {
    if (closed) return;
    closed = true; buffer = Buffer.alloc(0);
    input.removeListener("data", receive);
    onClose();
  };
  const send = message => {
    if (closed) return;
    let body = Buffer.from(JSON.stringify(message));
    if (body.length > MAX_MESSAGE_BYTES) body = Buffer.from(JSON.stringify({ requestId: message.requestId, ok: false,
      error: { status: 413, code: "MESSAGE_TOO_LARGE", message: "本机响应超过 1 MiB，未截断结果。" } }));
    const header = Buffer.alloc(4); header.writeUInt32LE(body.length);
    output.write(Buffer.concat([header, body]));
  };
  function receive(chunk) {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const length = buffer.readUInt32LE(0);
      if (!length || length > MAX_MESSAGE_BYTES) { close(); input.destroy(); return; }
      if (buffer.length < length + 4) return;
      let message;
      try { message = JSON.parse(buffer.subarray(4, length + 4).toString("utf8")); }
      catch { close(); input.destroy(); return; }
      buffer = buffer.subarray(length + 4);
      void handle(message);
    }
  }
  input.on("data", receive);
  input.once("end", close); input.once("error", close); output.once("error", close);
  return { send, close };
}

export function startHost(service, { input = process.stdin, output = process.stdout, credentials = null, translator = null, updateRoot, updateOptions = {} } = {}) {
  let closed = false;
  const timer = setInterval(() => service.cleanup(), 60000);
  const { send, close } = openNativePort({ input, output, handle: message => handle(message), onClose() {
    closed = true; clearInterval(timer); service.costs?.close(); service.close();
    void service.updates?.close();
  } });
  service.costs = new CostTracker({ settings: service.settings, send });
  if (updateRoot) service.updates = new UpdateService({ root: updateRoot, send, prepare: () => {
    for (const run of service.runs.values()) { service.cancelCalls(run); run.status = "paused"; }
  }, ...updateOptions });
  // A cancellation can arrive while a previous frame is still loading credentials.
  const preparingManual = new Set();
  const handle = async message => {
    const requestId = message?.requestId;
    try {
      if (typeof requestId !== "string" || requestId.length > 100) fail("请求标识无效。");
      if (message.command === "manual_generate") preparingManual.add(message);
      let cancelled = false;
      if (message.command === "manual_cancel") {
        for (const pending of preparingManual) {
          if (pending.payload?.taskId === message.payload?.taskId && pending.payload?.requestId === message.payload?.requestId) {
            preparingManual.delete(pending);
            cancelled = true;
          }
        }
      }
      await service.updates?.ready;
      if (service.updates && (["generate", "manual_generate", "translate_configure", "translate_preview"].includes(message.command) || message.command === "credentials" || message.command === "control" && message.payload?.status === "running") && await service.updates.blocked()) fail("正在更新，任务保持暂停，请在更新完成后继续。", 409);
      if (credentials && ["health", "control", "generate", "manual_generate", "cost_reconcile"].includes(message.command)) await credentials.refresh(service.settings);
      if (closed) return;
      if (message.command === "manual_generate" && !preparingManual.delete(message)) {
        return send({ requestId, ok: true, data: { status: "cancelled" } });
      }
      const data = await dispatch(service, message.command, message.payload, credentials, translator);
      send({ requestId, ok: true, data: cancelled ? { cancelled: true } : data });
    } catch (error) {
      const status = error.status || 500;
      send({ requestId, ok: false, error: { status, code: error.code || "COMPONENT_ERROR",
        message: status === 500 ? "本机处理失败。" : error.message } });
    } finally { preparingManual.delete(message); }
  };
  return close;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const service = new ReplyService({ settings: { ...DEFAULT_SETTINGS } });
  const directory = fileURLToPath(new URL("..", import.meta.url));
  service.reviewChannel = new ReviewChannel(directory);
  const credentials = new Credentials(directory);
  const translator = new LibreTranslator(directory);
  const close = startHost(service, { credentials, translator, ...(process.env.AUTOREPLY_UPDATE_HEALTH === "1" ? {} : { updateRoot: fileURLToPath(new URL("..", import.meta.url)) }) });
  process.once("SIGTERM", () => { close(); process.exit(0); });
  process.once("SIGINT", () => { close(); process.exit(0); });
}
