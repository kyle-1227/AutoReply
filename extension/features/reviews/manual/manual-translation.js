import { $, element, icon, labelButton as setIconLabel } from "../../../shared/ui/ui.js";
import { DEFAULT_TRANSLATION_PORT, SOURCE_LANGUAGES } from "../../../translation-protocol.js";

function previewControls(root, label) {
  const actions = $(root.id.replace("-translation", "-tools"));
  const button = element("button", "button text-button");
  const options = element("button", "button icon-button");
  options.type = "button";
  options.setAttribute("aria-label", label + "翻译选项");
  options.title = "源语言与翻译设置";
  options.popoverTargetElement = $("language-options");
  options.append(icon("down"));
  button.type = "button";
  const language = element("select");
  language.setAttribute("aria-label", label + "源语言");
  for (const [code, name] of Object.entries(SOURCE_LANGUAGES)) language.append(new Option(name, code));
  const status = element("p", "case-meta");
  status.setAttribute("role", "status");
  status.hidden = true;
  const result = element("div", "translation-result");
  result.hidden = true;
  const translation = element("p", "case-copy");
  translation.lang = "zh-Hans";
  result.append(element("strong", "", "中文参考译文"), translation);
  const field = element("label", "language-field", label + "源语言");
  field.append(language);
  $("language-options").insertBefore(field, $("translation-settings"));
  actions.append(button, options);
  root.append(status, result);
  return { root, actions, button, label, language, status, result, translation, view: null };
}

export function manualTranslation({ getEditor, focused, current, flush, reply }) {
  const controls = {
    review: previewControls($("review-translation"), "买家评价"),
    reply: previewControls($("reply-translation"), "最终回复"),
  };
  const dialog = $("translation-dialog"), configStatus = $("translation-config-status");
  const port = $("translation-port"), submit = $("translation-save"), cancel = $("translation-cancel");
  const cache = new Map();
  let configuring = null;
  const readText = field => field === "review" ? focused()?.text || "" : reply.value;

  function labelButton(ui, action) {
    setIconLabel(ui.button, "translate", action + "中文");
    ui.button.setAttribute("aria-label", action + ui.label + "的中文");
    ui.button.setAttribute("aria-expanded", String(action === "收起"));
  }

  function resetField(ui) {
    ui.view = null;
    ui.button.disabled = false;
    labelButton(ui, "查看");
    ui.status.hidden = ui.result.hidden = true;
    ui.status.textContent = ui.translation.textContent = "";
  }

  function reset() {
    for (const ui of Object.values(controls)) {
      resetField(ui);
      ui.language.value = "auto";
    }
    if ($("language-options").matches(":popover-open")) $("language-options").hidePopover();
    if (dialog.open) dialog.close();
    configuring = null;
  }

  function render() {
    for (const [field, ui] of Object.entries(controls)) {
      const text = readText(field);
      ui.root.hidden = ui.button.hidden = !focused()?.platformReview || !text.trim();
      ui.actions.hidden = !focused()?.platformReview || (field === "reply" && !text.trim());
      if (ui.view && ui.view.text !== text) resetField(ui);
    }
    $("translation-settings").disabled = !focused()?.platformReview;
  }

  function show(ui, result) {
    ui.result.hidden = false;
    ui.translation.textContent = result.translatedText;
    const language = result.sourceLanguage;
    ui.status.hidden = !language;
    ui.status.textContent = language ? "源语言 · " + (SOURCE_LANGUAGES[language] || language) : "";
    labelButton(ui, "收起");
  }

  for (const [field, ui] of Object.entries(controls)) {
    ui.language.addEventListener("change", () => resetField(ui));
    ui.button.addEventListener("click", async () => {
      const editor = getEditor(), text = readText(field), language = ui.language.value;
      if (!editor || !current(editor) || !text.trim() || ui.button.disabled) return;
      if (!ui.result.hidden) { resetField(ui); return; }
      const cacheKey = JSON.stringify([editor.id, field, text, language]);
      const view = ui.view = { text };
      const valid = () => current(editor) && ui.view === view && readText(field) === text && ui.language.value === language;
      if (cache.has(cacheKey)) { show(ui, cache.get(cacheKey)); return; }

      ui.button.disabled = true;
      setIconLabel(ui.button, "translate", "翻译中…");
      ui.button.setAttribute("aria-label", "正在翻译" + ui.label);
      ui.status.hidden = true;
      try {
        if (field === "reply") await flush();
        if (!valid()) return;
        const result = await editor.scope.request("TRANSLATION", { action: "preview", payload: {
          reviewId: editor.id, field, sourceLanguage: language, ...(field === "reply" ? { draftVersion: editor.version } : {}),
        } });
        if (!valid()) return;
        if (cache.size >= 80) cache.delete(cache.keys().next().value);
        cache.set(cacheKey, result);
        show(ui, result);
      } catch (error) {
        if (!valid()) return;
        if (error.code === "TRANSLATION_NETWORK") void openSettings();
        ui.status.textContent = error.message;
        ui.status.hidden = false;
      } finally {
        if (valid()) {
          ui.button.disabled = false;
          if (ui.result.hidden) labelButton(ui, "查看");
        }
      }
    });
  }

  function setSaving(saving) {
    submit.disabled = cancel.disabled = port.disabled = saving;
    submit.textContent = saving ? "正在测试并保存…" : "保存并测试";
  }

  async function openSettings() {
    const editor = getEditor();
    if (!editor || !current(editor) || dialog.open) return;
    const request = configuring = { editor, saving: false, edited: false };
    port.value = String(DEFAULT_TRANSLATION_PORT);
    cancel.textContent = "取消";
    configStatus.textContent = "正在读取配置…";
    setSaving(false);
    dialog.showModal();
    try {
      const settings = await editor.scope.request("TRANSLATION", { action: "status" });
      if (configuring !== request || !current(editor) || request.edited) return;
      port.value = String(settings.port);
      configStatus.textContent = "连接地址 · 127.0.0.1";
    } catch (error) {
      if (configuring === request && current(editor) && !request.edited) configStatus.textContent = error.message;
    }
  }

  $("translation-settings").addEventListener("click", openSettings);
  port.addEventListener("input", () => {
    if (!configuring) return;
    configuring.edited = true;
    cancel.textContent = "取消";
    configStatus.textContent = "连接地址 · 127.0.0.1";
  });
  cancel.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", event => { if (configuring?.saving) event.preventDefault(); });
  dialog.addEventListener("close", () => { if (!dialog.open) configuring = null; });
  $("translation-form").addEventListener("submit", async event => {
    event.preventDefault();
    const request = configuring, editor = request?.editor;
    if (!editor || !current(editor) || request.saving) return;
    request.edited = true;
    request.saving = true;
    setSaving(true);
    configStatus.textContent = "正在用马来语样例测试本地翻译…";
    try {
      await editor.scope.request("TRANSLATION", { action: "configure", payload: { port: Number(port.value) } });
      if (configuring !== request || !current(editor)) return;
      cache.clear();
      for (const ui of Object.values(controls)) resetField(ui);
      configStatus.textContent = "测试通过，已保存设置。";
      cancel.textContent = "关闭";
    } catch (error) {
      if (configuring === request && current(editor)) configStatus.textContent = error.message;
    } finally {
      if (configuring === request) {
        request.saving = false;
        setSaving(false);
      }
    }
  });
  return { reset, render };
}
