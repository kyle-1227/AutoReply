import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readJson, writeJson } from "./update-store.js";
import { DEFAULT_TRANSLATION_PORT, SOURCE_LANGUAGES } from "../extension/translation-protocol.js";

const error = (message, code, status) => Object.assign(new Error(message), { code, status });
const storageError = () => error("无法读取或保存本地翻译设置。", "TRANSLATION_STORAGE", 503);
const goodPort = port => Number.isInteger(port) && port > 0 && port <= 65535;

export class LibreTranslator {
  constructor(root, { request = fetch, timeoutMs = 15000 } = {}) {
    Object.assign(this, { request, timeoutMs });
    this.config = join(root, "config", "libretranslate.json");
  }

  async status() {
    try {
      const { port } = await readJson(this.config, { port: DEFAULT_TRANSLATION_PORT });
      if (!goodPort(port)) throw storageError();
      return { port };
    } catch { throw storageError(); }
  }

  async save({ port }) {
    if (!goodPort(port)) throw error("请填写 1 到 65535 之间的本机端口。", "TRANSLATION_CONFIG", 400);
    const languages = await this.call(port, "/languages");
    if (!Array.isArray(languages)) throw error("端口未返回 LibreTranslate 语言列表。", "TRANSLATION_RESPONSE", 502);
    const translatesToChinese = item => Array.isArray(item?.targets) && item.targets.some(code => code === "zh" || code === "zh-Hans");
    const candidates = languages.filter(translatesToChinese);
    if (candidates.some(item => item.code === "ms")) {
      await this.translate(port, "Barang sampai dengan cepat.", "ms");
    } else if (candidates.some(item => item.code === "en")) {
      await this.translate(port, "The package arrived quickly.", "en");
    } else throw error("请加载英语和简体中文语言包，或加载马来语、英语和简体中文语言包。", "TRANSLATION_LANGUAGES", 400);
    try {
      await mkdir(dirname(this.config), { recursive: true });
      await writeJson(this.config, { port });
    } catch { throw storageError(); }
    return { port };
  }

  async preview({ text, sourceLanguage }) {
    if (typeof text !== "string" || !text.trim() || text.length > 50000 ||
        typeof sourceLanguage !== "string" || !Object.hasOwn(SOURCE_LANGUAGES, sourceLanguage))
      throw error("请输入可翻译的正文并选择有效源语言。", "TRANSLATION_INPUT", 400);
    const { port } = await this.status();
    return this.translate(port, text, sourceLanguage);
  }

  async translate(port, text, sourceLanguage) {
    const data = await this.call(port, "/translate", { q: text, source: sourceLanguage, target: "zh", format: "text" });
    if (typeof data?.translatedText !== "string" || !data.translatedText.trim())
      throw error("LibreTranslate 返回的译文无效，请重试。", "TRANSLATION_RESPONSE", 502);
    const confidence = data.detectedLanguage?.confidence;
    if (sourceLanguage === "auto" && Number.isFinite(confidence) && confidence < 50)
      throw error("源语言识别把握不足，请手选马来语、英语等源语言后重试。", "TRANSLATION_LANGUAGE_UNCERTAIN", 422);
    const detected = data.detectedLanguage?.language;
    const normalized = detected === "zh-Hans" ? "zh" : detected === "zh-Hant" ? "zt" : detected;
    return { translatedText: data.translatedText, sourceLanguage: sourceLanguage !== "auto" ? sourceLanguage :
      typeof normalized === "string" && /^[a-z0-9-]{1,20}$/i.test(normalized) ? normalized : null };
  }

  async call(port, path, payload) {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let response;
    try {
      response = await this.request("http://127.0.0.1:" + port + path, {
        redirect: "error", signal,
        ...(payload ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) } : {}),
      });
      if (response.ok) return await response.json();
    } catch (cause) {
      if (signal.aborted || cause.name === "TimeoutError")
        throw error("本地翻译超时。首次调用需要加载模型，请稍后重试。", "TRANSLATION_TIMEOUT", 504);
      if (!response) throw error("未连接本机 LibreTranslate，请启动服务并核对端口。", "TRANSLATION_NETWORK", 502);
      throw error("本机端口未返回 LibreTranslate 数据，请核对端口。", "TRANSLATION_RESPONSE", 502);
    }
    if (response.status === 400 || response.status === 422)
      throw error("无法翻译这段文字。请确认相应语言包已加载，或手选源语言后重试。", "TRANSLATION_INPUT", 400);
    if (response.status === 401 || response.status === 403)
      throw error("该 LibreTranslate 服务需要认证，请连接本机无需 API Key 的实例。", "TRANSLATION_AUTH", 403);
    if (response.status === 429)
      throw error("本地翻译请求过多，请稍后重试。", "TRANSLATION_BUSY", 429);
    throw error("本机 LibreTranslate 服务暂时不可用，请核对端口或重试。", "TRANSLATION_UNAVAILABLE", 502);
  }
}
