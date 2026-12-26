// Status overlay only. Never reads the host page's business content.
(() => {
  globalThis.__autoreplyFloating?.destroy();
  document.getElementById("autoreply-floating-badge")?.remove();
  const host = document.createElement("div");
  host.id = "autoreply-floating-badge";
  const root = host.attachShadow({ mode: "open" });
  const style = new CSSStyleSheet();
  style.replaceSync(`
    :host {
      all: initial !important; position: fixed !important; z-index: 2147483647 !important;
      right: 0 !important; top: var(--autoreply-top, 40%) !important; direction: ltr !important;
      display: block !important; width: max-content !important; color-scheme: light !important;
    }
    * { box-sizing: border-box; }
    .badge {
      display: flex; max-width: min(234px, 100vw - 16px); border: 1px solid #dfe6e2;
      border-radius: 12px 0 0 12px; background: #fff; box-shadow: -2px 2px 8px #2029250f;
      color: #202925;
      font: 12px/1.4 "Segoe UI Variable", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", sans-serif;
      user-select: none;
    }
    .badge:hover { border-color: #a1c6b5; }
    button { display: grid; border: 0; background: transparent; color: inherit; font: inherit; padding: 0; }
    button:focus-visible { outline: 2px solid #22664f; outline-offset: -2px; }
    .restore {
      display: flex; align-items: center; text-align: left; min-width: 0;
      padding: 8px; cursor: grab; touch-action: none;
    }
    .restore:active { cursor: grabbing; }
    .toggle {
      flex: 0 0 24px; place-items: center; border-right: 1px solid #dfe6e2;
      border-radius: 11px 0 0 11px; cursor: pointer; color: #64716b;
    }
    .toggle:hover { background: #eaf5ef; color: #22664f; }
    .toggle::after {
      content: ""; width: 7px; height: 7px; border: solid currentColor; border-width: 2px 2px 0 0;
      transform: translateX(-2px) rotate(45deg);
    }
    .toggle[aria-expanded="false"]::after { transform: translateX(2px) rotate(225deg); }
    .details { overflow: hidden; }
    .details > span {
      display: grid; gap: 2px; padding-left: 8px; width: max-content;
      max-width: min(160px, 100vw - 90px);
    }
    .compact .restore { padding: 4px; }
    .compact .details { width: 0; height: 0; opacity: 0; visibility: hidden; }
    @media (prefers-reduced-motion: no-preference) {
      .restore { transition: padding 200ms ease-out; }
      .toggle::after { transition: transform 200ms ease-out; }
    }
    .logo { flex: none; position: relative; display: grid; place-items: center; width: 32px; height: 32px; padding-bottom: 5px; border-radius: 8px; color: #fff; background: #252b2a; font-size: 28px; font-weight: 600; line-height: 1; }
    .logo i { position: absolute; right: 4px; top: 5px; width: 5px; height: 5px; background: #bccfbb; border-radius: 1px; }
    .completion, .manual { font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
    .completion { color: #22664f; font-weight: 600; }
    .manual { color: #64716b; }
    .manual.has-manual, .completion.paused, .completion.warning { color: #a36313; }
    .completion.error, .error-message { color: #b43c3c; }
    .error-message { grid-column: 1/-1; overflow-wrap: anywhere; }
    [hidden] { display: none; }
  `);
  root.adoptedStyleSheets = [style];
  const badge = document.createElement("div");
  badge.className = "badge";
  const button = document.createElement("button");
  button.className = "restore";
  button.type = "button";
  const toggle = document.createElement("button");
  toggle.className = "toggle";
  toggle.type = "button";
  const logo = document.createElement("span");
  logo.className = "logo";
  logo.setAttribute("aria-hidden", "true");
  logo.textContent = "a";
  logo.append(document.createElement("i"));
  const completion = document.createElement("span");
  completion.className = "completion";
  const manual = document.createElement("span");
  manual.className = "manual";
  const errorMessage = document.createElement("span");
  errorMessage.className = "error-message";
  errorMessage.setAttribute("role", "alert");
  errorMessage.hidden = true;
  const details = document.createElement("span");
  details.className = "details";
  const text = document.createElement("span");
  text.append(completion, manual, errorMessage);
  details.append(text);
  button.append(logo, details);
  badge.append(toggle, button);
  root.append(badge);
  let revision = -1;
  let taskId = null;
  let drag = null;
  let suppressClick = false;
  let opening = false;

  function updateLabels() {
    const compact = badge.classList.contains("compact");
    toggle.title = compact ? "展开浮标" : "收起浮标";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.setAttribute("aria-expanded", String(!compact));
    const status = `${completion.textContent}，${manual.textContent}`;
    button.title = (compact ? status + "\n" : "") + "点击打开侧边栏，上下拖动调整位置";
    button.setAttribute("aria-label", `打开 AutoReply 侧边栏，${status}`);
  }

  function setCompact(compact) {
    // Start from the visible size even if the previous transition is still running.
    const from = details.getBoundingClientRect();
    const opacity = getComputedStyle(details).opacity;
    for (const animation of details.getAnimations()) animation.cancel();
    badge.classList.toggle("compact", compact);
    updateLabels();
    if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const to = details.getBoundingClientRect();
    details.animate([
      { width: from.width + "px", height: from.height + "px", opacity, visibility: "visible" },
      { width: to.width + "px", height: to.height + "px", opacity: compact ? 0 : 1, visibility: "visible" },
    ], { duration: 200, easing: "ease-out" });
  }

  toggle.addEventListener("click", () => setCompact(!badge.classList.contains("compact")));

  function render(summary) {
    if (!summary || summary.revision < revision) return;
    revision = summary.revision;
    const labels = { idle: "未开始", running: "进行中", paused: "已暂停", recovering: "恢复中", completed: "本轮已完成", ended: "已结束" };
    completion.textContent = `${summary.sourceAway ? "等待返回" : summary.error ? "处理异常" : summary.failed && summary.status === "completed" ? "本轮结束，有失败" : labels[summary.status] || "未开始"} ${summary.completed}/${summary.total}`;
    completion.className = `completion${summary.status === "paused" ? " paused" : ""}${summary.failed ? " warning" : ""}${summary.error && !summary.sourceAway ? " error" : ""}`;
    manual.textContent = `待人工 ${summary.manual}${summary.failed ? ` · 失败 ${summary.failed}` : ""}`;
    manual.classList.toggle("has-manual", summary.manual > 0);
    updateLabels();
  }

  function place(top) {
    const y = Math.max(8, Math.min(top, innerHeight - host.getBoundingClientRect().height - 8));
    host.style.setProperty("--autoreply-top", `${y}px`);
  }

  function resize() {
    place(host.getBoundingClientRect().top);
  }
  const sizeObserver = new ResizeObserver(resize);

  button.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const rect = host.getBoundingClientRect();
    drag = { x: event.clientX, y: event.clientY, top: rect.top, moved: false };
    suppressClick = false;
    button.setPointerCapture(event.pointerId);
  });
  button.addEventListener("pointermove", event => {
    if (!drag) return;
    const dx = event.clientX - drag.x;
    const dy = event.clientY - drag.y;
    if (Math.hypot(dx, dy) > 5) drag.moved = true;
    if (drag.moved) place(drag.top + dy);
  });
  button.addEventListener("pointerup", () => {
    suppressClick = Boolean(drag?.moved);
    drag = null;
  });
  button.addEventListener("pointercancel", () => { drag = null; suppressClick = false; });
  button.addEventListener("click", async event => {
    if (suppressClick && event.detail !== 0) { suppressClick = false; return; }
    if (opening) return;
    opening = true;
    errorMessage.hidden = true;
    try {
      const response = await chrome.runtime.sendMessage({ type: "FLOATING_RESTORE", taskId });
      if (!response?.ok) throw new Error();
    } catch {
      errorMessage.textContent = "请点击工具栏中的 AutoReply 图标重新打开。";
      errorMessage.hidden = false;
      setCompact(false);
    } finally { opening = false; }
  });

  function destroy() {
    sizeObserver.disconnect();
    host.remove();
    try { chrome.runtime.onMessage.removeListener(receive); }
    catch { /* The extension may have been reloaded while this page stayed open. */ }
    window.removeEventListener("resize", resize);
    window.removeEventListener("pagehide", destroy);
    delete globalThis.__autoreplyFloating;
  }

  function receive(message, sender, respond) {
    if (sender.id !== chrome.runtime.id) return;
    if (message.type === "FLOATING_SHOW") {
      if (taskId !== message.taskId) revision = -1;
      taskId = message.taskId;
      render(message.summary);
      if (!host.isConnected) {
        document.documentElement.append(host);
        sizeObserver.observe(host);
      }
      respond({ ok: true });
    } else if (message.type === "FLOATING_UPDATE") {
      if (taskId !== message.taskId) return;
      render(message.summary);
      respond({ ok: true });
    } else if (message.type === "FLOATING_HIDE") {
      destroy();
      respond({ ok: true });
    }
  }

  chrome.runtime.onMessage.addListener(receive);
  window.addEventListener("resize", resize);
  window.addEventListener("pagehide", destroy, { once: true });
  globalThis.__autoreplyFloating = { destroy };
})();
