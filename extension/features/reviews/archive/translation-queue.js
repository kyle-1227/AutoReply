import { getRow, mutate, readMeta, updateMeta } from "../../../storage/archive.js";
import { current } from "./record.js";
import { SOURCE_LANGUAGES } from "../../../translation-protocol.js";
import { chinese } from "../../../shared/translation/language.js";

export const textFields = { text: "顾客评价", extra: "追评", reply: "店铺回复" };
export const sourceText = (row, field, version) =>
  field === "reply" ? row.reply.text : (version ? row.versions[version - 1] : current(row))?.[field];
export { chinese };
export function translation(row, field, version) {
  const input = sourceText(row, field, version);
  return row.translations[field]?.find((item) => item.input === input)?.value || "";
}
export function pendingText(row, field, language = "auto", version, force = false) {
  const input = sourceText(row, field, version);
  if (!input?.trim() || (!force && language === "auto" && chinese(input))) return "";
  if (
    !force &&
    row.translations[field]?.some((t) => t.input === input && (language === "auto" || language === t.language))
  )
    return "";
  return input;
}
export class Translations {
  constructor(native, notify) {
    this.native = native;
    this.notify = notify;
    this.active = new Set();
  }
  async start(key, { ids, fields = ["text", "extra"], language = "auto", version, force = false }) {
    if (!Object.hasOwn(SOURCE_LANGUAGES, language) || !fields.every((f) => Object.hasOwn(textFields, f)))
      throw Error("翻译字段或语言无效");
    const items = Array.from(new Set(ids)).flatMap((id) => fields.map((field) => ({ id, field, version })));
    await updateMeta(key, (m) => {
      if (["running", "paused"].includes(m.translation?.status)) throw Error("请先继续或取消正在处理的翻译");
      return {
        ...m,
        translation: {
          uid: crypto.randomUUID(),
          status: "running",
          items,
          language,
          force,
          done: 0,
          reused: 0,
          skipped: 0,
          failures: [],
          cursor: 0,
        },
      };
    });
    this.pump(key);
  }
  async control(key, action, language) {
    await updateMeta(key, (m) => {
      const t = m.translation;
      if (!t) throw Error("没有翻译任务");
      if (action === "retry") {
        if (!t.failures.length || t.status === "running") throw Error("当前没有可重试项");
        if (language && !Object.hasOwn(SOURCE_LANGUAGES, language)) throw Error("无效源语言");
        t.items = t.failures.map(({ id, field, version }) => ({ id, field, version }));
        Object.assign(t, { failures: [], cursor: 0, done: 0, reused: 0, skipped: 0, language: language || t.language });
      }
      t.uid = crypto.randomUUID();
      t.status = action === "pause" ? "paused" : action === "cancel" ? "cancelled" : "running";
      delete t.error;
      return m;
    });
    if (!["pause", "cancel"].includes(action)) this.pump(key);
  }
  async translate(key, item, language = "auto", force = false, uid = null) {
    const { id, field, version } = item;
    const row = await getRow(key, id);
    if (!row || !Object.hasOwn(textFields, field) || !Object.hasOwn(SOURCE_LANGUAGES, language))
      throw Error("翻译内容已失效");
    const input = pendingText(row, field, language, version, force);
    if (!input) return false;
    const result = await this.native.request("translate_preview", { text: input, sourceLanguage: language });
    if (!result?.translatedText?.trim()) throw Error("译文为空");
    return mutate(
      key,
      id,
      (latest, m) => {
        if ((uid && m.translation?.uid !== uid) || sourceText(latest, field, version) !== input) return latest;
        const values = (latest.translations[field] || []).filter((t) => t.input !== input || t.language !== language);
        return {
          ...latest,
          translations: {
            ...latest.translations,
            [field]: [
              { input, value: result.translatedText, language, source: result.sourceLanguage, at: Date.now() },
              ...values,
            ],
          },
        };
      },
      { local: true },
    );
  }
  pump(key) {
    if (this.active.has(key)) return;
    this.active.add(key);
    this.loop(key)
      .catch((e) =>
        updateMeta(key, (m) => {
          if (m.translation?.status === "running") Object.assign(m.translation, { status: "paused", error: e.message });
          return m;
        }),
      )
      .finally(() => {
        this.active.delete(key);
        this.notify(key);
      });
  }
  async loop(key) {
    for (;;) {
      const meta = await readMeta(key),
        t = meta.translation;
      if (!meta.enabled || t?.status !== "running") return;
      const item = t.items[t.cursor];
      let error,
        changed,
        reused = false;
      try {
        if (item) {
          changed = await this.translate(key, item, t.language, t.force, t.uid);
          if (!changed) {
            const row = await getRow(key, item.id);
            reused = !!row && !!translation(row, item.field, item.version);
          }
        }
      } catch (e) {
        error = e;
      }
      await updateMeta(key, (m) => {
        const job = m.translation;
        if (job?.uid !== t.uid) return m;
        if (!item) {
          job.status = "done";
          return m;
        }
        if (
          error &&
          ([
            "COMPONENT_UNAVAILABLE",
            "TRANSLATION_NETWORK",
            "TRANSLATION_TIMEOUT",
            "TRANSLATION_UNAVAILABLE",
            "TRANSLATION_BUSY",
          ].includes(error.code) ||
            error.timedOut)
        ) {
          Object.assign(job, { status: "paused", error: error.message });
          return m;
        }
        if (error) job.failures.push({ ...item, error: error.message, code: error.code });
        else if (changed) job.done++;
        else if (reused) job.reused = (job.reused || 0) + 1;
        else job.skipped++;
        if (++job.cursor >= job.items.length) job.status = "done";
        return m;
      });
      this.notify(key);
    }
  }
}
