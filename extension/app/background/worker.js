import { WAKE_ALARM } from "../../core/tasks/model.js";
import { TaskCoordinator, ordinaryPage, panelPath } from "../../core/tasks/task-coordinator.js";
import { FloatingController } from "../../core/tasks/floating-controller.js";
import { createQueue } from "../../shared/utils/queue.js";
import { CATALOG_PREFIX } from "../../features/catalog/product-catalog.js";
import { ExtensionUpdater } from "../../core/updates/update-client.js";
import { Operations } from "./operations.js";
import { ListingService } from "./listings.js";
import { pageKind } from "../../core/context/store-context.js";
import { startManaged } from "./managed.js";

export function startWorker({ managed } = {}) {
  // A provisioned worker has exactly one dispatcher. No panel commands, automatic
  // page-entry scans or updater polling compete with managed work.
  if (managed) return startManaged(chrome, new TaskCoordinator({ browser: chrome }), managed);
  const floating = new FloatingController(chrome);
  const configured = new Map();
  const uiJobs = new Map();
  const panelPorts = new Map();
  const panelMessages = new Set(["HELLO", "COMMAND", "SUSPEND", "PRODUCTS", "BUSY_STATE", "CREDENTIALS", "TRANSLATION",
    "UPDATE_CHECK", "UPDATE_START", "UPDATE_SETTINGS", "UPDATE_TEST"]);
  const coordinator = new TaskCoordinator({
    browser: chrome,
    onChange: snapshot => chrome.runtime.sendMessage({ type: "STATE_CHANGED", snapshot }).catch(() => {}),
    onWindowChange: windowId => syncWindow(windowId),
    runnerOptions: { wakeup: () => syncAlarm() },
  });
  const updater = new ExtensionUpdater({ browser: chrome, coordinator, ports: panelPorts });
  const operations = new Operations(coordinator);
  const listings = new ListingService(coordinator);

  async function syncAlarm() {
    // Also expires completed records while every panel is closed.
    if (!await chrome.alarms.get(WAKE_ALARM)) await chrome.alarms.create(WAKE_ALARM, { periodInMinutes: 0.5 });
  }

  async function configureTab(tab) {
    const owner = coordinator.owner(tab.windowId);
    const blocked = owner && owner.tabId !== tab.id && pageKind(tab.url) !== "order";
    // Some Chromium forks close the visible panel when any other tab is disabled.
    // The toolbar popup and coordinator enforce the window lock instead.
    const options = { tabId: tab.id, path: panelPath(tab), enabled: ordinaryPage(tab) };
    const popup = blocked ? `busy.html?windowId=${tab.windowId}&taskId=${owner.taskId}` : "";
    const key = JSON.stringify([options, popup]);
    if (configured.get(tab.id) !== key) {
      await chrome.sidePanel.setOptions(options);
      await chrome.action.setPopup({ tabId: tab.id, popup });
      configured.set(tab.id, key);
    }
    const state = owner && coordinator.runner(owner.taskId).state;
    const label = coordinator.updating ? "更新" : updater.state?.phase === "completed" ? "已更新" : owner?.sourceAway ? "等待" : state ? ({ running: "运行", paused: "暂停", recovering: "恢复" }[state.status] || "") : "";
    await chrome.action.setBadgeText({ tabId: tab.id, text: label });
    await chrome.action.setBadgeBackgroundColor({ tabId: tab.id, color: state?.status === "running" ? "#386650" : "#8b651b" });
    await chrome.action.setTitle({ tabId: tab.id, title: owner
      ? `AutoReply · ${label} · ${owner.title} · 点击返回原任务`
      : "打开 AutoReply 侧边栏" });
  }

  // UI work is serialized per window, independently of task execution.
  function syncWindow(windowId) {
    if (!uiJobs.has(windowId)) uiJobs.set(windowId, createQueue());
    return uiJobs.get(windowId)(async () => {
      const tabs = await chrome.tabs.query({ windowId }).catch(() => []);
      await Promise.all(tabs.map(tab => configureTab(tab).catch(() => {})));
      const active = tabs.find(tab => tab.active);
      const context = coordinator.floatingContext(windowId);
      const panels = context ? await chrome.runtime.getContexts({ contextTypes: ["SIDE_PANEL"] }) : [];
      // Edge reports -1 for side-panel tab/window IDs, so compare the trusted URL.
      const visible = context && panels.some(panel => panel.documentUrl === chrome.runtime.getURL(panelPath({ id: context.tabId, windowId })));
      if (!context || (context.panelOpen && active?.id === context.tabId && visible)) await floating.hide(windowId);
      else await floating.show(windowId, context.taskId, coordinator.runner(context.taskId).snapshot(), context.sourceAway);
    });
  }

  const ready = (async () => {
    if (!chrome.sidePanel.onClosed) throw new Error("请使用 Edge 142 或更新版本；当前版本缺少侧边栏关闭事件。");
    await chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
    await chrome.sidePanel.setOptions({ enabled: false });
    await chrome.storage.local.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" });
    await updater.restoreGate();
    await coordinator.initialize();
    void updater.poll().then(() => updater.schedule()).catch(() => {});
    const windows = await chrome.windows.getAll({ windowTypes: ["normal"] });
    await Promise.all(windows.map(window => syncWindow(window.id)));
    await syncAlarm();
  })();
  const afterReady = job => ready.then(job).catch(console.error);

  function reply(operation, respond) {
    operation.then(result => respond({ ok: true, ...result }))
      .catch(error => respond({ ok: false, error: error.message, code: error.code }));
    return true; // Keep the browser's response channel open for asynchronous work.
  }

  function panelIdentity(sender, message, initial = false) {
    const url = new URL(sender.url || "about:blank");
    if (url.origin !== new URL(chrome.runtime.getURL("/")).origin || url.pathname !== "/panel.html") {
      throw new Error("请从插件侧边栏进行操作。");
    }
    const tabId = Number(url.searchParams.get("tabId"));
    const windowId = Number(url.searchParams.get("windowId"));
    if (!url.searchParams.has("tabId") || !url.searchParams.has("windowId") || !Number.isInteger(tabId) || !Number.isInteger(windowId)) {
      throw new Error("面板缺少来源页，请在目标网页点击工具栏的 AutoReply 图标重新打开。");
    }
    if (!initial) {
      if (!Number.isSafeInteger(message.bindingRevision) || message.bindingRevision < 0) throw new Error("页面状态已变化，请重新打开插件。");
      const draft = message.type === "COMMAND" && ["DRAFT", "PRODUCT_DRAFT"].includes(message.command);
      const context = coordinator.require(message.contextId, message.taskId, message.bindingRevision, draft);
      if (context.tabId !== tabId || context.windowId !== windowId) throw new Error("这个操作不属于当前页面的任务。");
      return { ...context, taskId: message.taskId, bindingRevision: message.bindingRevision };
    }
    return { tabId, windowId };
  }

  function returnToSource(taskId, windowId) {
    const context = coordinator.contextForTask(taskId);
    if (!context || context.windowId !== windowId) return Promise.reject(new Error("原任务已结束或来源页已关闭，请重新打开插件。"));
    // Invoke both APIs directly in the click's user gesture; no storage awaits here.
    const configuration = chrome.sidePanel.setOptions({ tabId: context.tabId, path: panelPath({ id: context.tabId, windowId }), enabled: true });
    const activation = chrome.tabs.update(context.tabId, { active: true,
      ...(context.observedUrl !== context.url ? { url: context.url } : {}) });
    const opening = chrome.sidePanel.open({ tabId: context.tabId });
    return Promise.all([configuration, activation, opening]).then(() => coordinator.panelVisibility(context.tabId, true));
  }

  chrome.action.onClicked.addListener(tab => {
    const owner = coordinator.owner(tab.windowId);
    if ((owner && owner.tabId !== tab.id && pageKind(tab.url) !== "order") || !ordinaryPage(tab)) {
      const popup = owner ? `busy.html?windowId=${tab.windowId}&taskId=${owner.taskId}` : "busy.html?restricted=1";
      chrome.action.setPopup({ tabId: tab.id, popup }).catch(console.error);
      chrome.action.openPopup({ windowId: tab.windowId }).catch(console.error);
      return;
    }
    // Configure using only this trusted toolbar event, before any storage work.
    if (!configured.has(tab.id)) {
      chrome.sidePanel.setOptions({ tabId: tab.id, path: panelPath(tab), enabled: true }).catch(console.error);
    }
    chrome.sidePanel.open({ tabId: tab.id }).catch(console.error);
  });

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === "FLOATING_RESTORE") {
      if (!sender.tab || sender.frameId !== 0 || !floating.owns(sender.tab.windowId, sender.tab.id, message.taskId)) return;
      return reply(returnToSource(message.taskId, sender.tab.windowId), respond);
    }
    if (message?.type === "RETURN_SOURCE") {
      try {
        const url = new URL(sender.url);
        const isBusy = url.href.startsWith(chrome.runtime.getURL("busy.html?"));
        const windowId = isBusy ? Number(url.searchParams.get("windowId")) : panelIdentity(sender, message, true).windowId;
        if (isBusy && url.searchParams.get("taskId") !== message.taskId) throw new Error("提醒中的任务已改变，请重新点击插件图标。");
        return reply(returnToSource(message.taskId, windowId), respond);
      } catch (error) { respond({ ok: false, error: error.message }); }
      return true;
    }
    if (message?.type === "ARCHIVE") return reply(ready.then(() => operations.run(panelIdentity(sender,message,true),message)),respond);
    if (message?.type === "LISTING") return reply(ready.then(() => listings.run(panelIdentity(sender, message), message)), respond);
    if (!panelMessages.has(message?.type)) return;
    const operation = async () => {
      await ready;
      if (message.type.startsWith("UPDATE_")) {
        panelIdentity(sender, message, true);
        if (message.type === "UPDATE_CHECK") {
          try { return { update: await updater.check() }; }
          catch (error) { return { update: { available: false, message: error.message, componentVersion: updater.health?.componentVersion } }; }
        }
        if (message.type === "UPDATE_START") return { update: await updater.start(message.version) };
        if (message.type === "UPDATE_SETTINGS") return { settings: await updater.request("update_settings", message.payload || {}) };
        return { result: await updater.request("update_test") };
      }
      if (message.type === "BUSY_STATE") {
        const url = new URL(sender.url || "about:blank");
        if (!url.href.startsWith(chrome.runtime.getURL("busy.html?"))) throw new Error("无法读取窗口状态。");
        const owner = coordinator.owner(Number(url.searchParams.get("windowId")));
        return { busy: owner ? coordinator.busySummary(owner) : null };
      }
      if (message.type === "HELLO") {
        const identity = panelIdentity(sender, message, true);
        const snapshot = await coordinator.open(identity.tabId, identity.windowId, { refresh: message.refresh === true });
        void coordinator.checkComponent();
        return { snapshot };
      }
      const context = panelIdentity(sender, message);
      if (message.type === "TRANSLATION") return coordinator.translation(context, message.action, message.payload);
      if (message.type === "CREDENTIALS") return coordinator.saveKey(context, message.payload);
      if (message.type === "SUSPEND") {
        await chrome.sidePanel.close({ tabId: context.tabId });
        await coordinator.panelVisibility(context.tabId, false);
        return {};
      }
      if (message.type === "PRODUCTS") {
        return coordinator.products(context, message.action, message.payload || {}, message.expectedShop);
      }
      if (message.command === "READ_REVIEWS") return { snapshot: await coordinator.read(context.id, context.taskId, context.bindingRevision) };
      const commands = ["ASSIST_MANUAL", "CANCEL_ASSIST", "MANUAL_DRAFT", "RESOLVE_MANUAL", "UNDO_SKIP", "LOCATE_MANUAL", "QUEUE_MANUAL", "WITHDRAW_MANUAL", "PUBLISH_MANUAL", "GET_STATE", "START", "PAUSE", "END", "ADD", "SAMPLES", "MANUAL", "ATTACHMENTS", "REMOVE", "CLEAR", "RETRY_FAILED", "DRAFT", "PRODUCT_DRAFT", "IMPORT_LEGACY"];
      if (!commands.includes(message.command)) throw new Error("无法识别这个操作。");
      return { snapshot: await coordinator.command(context.id, context.taskId, message.command, message.payload, context.bindingRevision) };
    };
    return reply(operation(), respond);
  });

  // Edge versions can expose onClosed without emitting it for the native X.
  // A document's port disconnect provides the same lifecycle signal.
  chrome.runtime.onConnect.addListener(port => {
    if (!port.name.startsWith("panel:") || port.sender?.id !== chrome.runtime.id) return;
    updater.bindPort(port);
    const contextId = port.name.slice(6);
    let disconnected = false;
    port.onDisconnect.addListener(() => {
      disconnected = true;
      if (panelPorts.get(contextId) !== port) return;
      panelPorts.delete(contextId);
      const context = coordinator.contexts.get(contextId);
      if (context) coordinator.panelVisibility(context.tabId, false).catch(console.error);
    });
    ready.then(() => {
      const context = coordinator.contexts.get(contextId);
      if (!context || disconnected) return;
      panelIdentity(port.sender, { contextId, taskId: context.taskId, bindingRevision: context.bindingRevision });
      panelPorts.set(contextId, port);
    }).catch(() => port.disconnect());
  });

  chrome.alarms.onAlarm.addListener(alarm => {
    if (alarm.name === WAKE_ALARM) afterReady(async () => {
      try { await updater.poll(); }
      finally {
        updater.schedule();
        if (!coordinator.updating) await coordinator.wake();
        void operations.wake().catch(console.error);
      }
    });
  });
  chrome.runtime.onStartup.addListener(() => ready.catch(console.error));
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !Object.keys(changes).some(key => key.startsWith(CATALOG_PREFIX))) return;
    afterReady(async () => {
      await coordinator.catalogChanged(changes);
      const shops = Object.keys(changes).filter(key => key.startsWith(CATALOG_PREFIX)).map(key => key.slice(CATALOG_PREFIX.length));
      await chrome.runtime.sendMessage({ type: "PRODUCTS_CHANGED", shops }).catch(() => {});
    });
  });
  chrome.runtime.onInstalled.addListener(() => ready.catch(console.error));
  chrome.sidePanel.onOpened?.addListener(info => {
    if (Number.isInteger(info.tabId)) afterReady(() => coordinator.panelVisibility(info.tabId, true));
  });
  chrome.sidePanel.onClosed?.addListener(info => {
    if (Number.isInteger(info.tabId)) afterReady(() => coordinator.panelVisibility(info.tabId, false));
  });
  chrome.tabs.onActivated.addListener(info => {
    void chrome.runtime.sendMessage({type:"ARCHIVE_ACTIVE",tabId:info.tabId}).catch(()=>{});
    afterReady(() => syncWindow(info.windowId));
  });
  chrome.tabs.onCreated.addListener(tab => {
    afterReady(() => syncWindow(tab.windowId));
  });
  chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
    if(change.url || change.status==="complete"){
      void chrome.runtime.sendMessage({type:"ARCHIVE_CONTEXT",tabId}).catch(()=>{});
    }
    // Navigation clears Edge's tab-specific action state, including busy popups.
    if (change.url || change.status) configured.delete(tabId);
    // Invalidate source callbacks at event delivery, before waiting for UI work.
    const update = coordinator.tabUpdated(tabId, change, tab);
    afterReady(async () => {
      await update;
      if (change.status === "complete") await floating.forget(tabId);
      if (change.status === "complete" && pageKind(tab.url)==="rating") {
        setTimeout(()=>operations.entered(tab).catch(()=>{}),1400);
      }
      await syncWindow(tab.windowId);
    });
  });
  chrome.tabs.onRemoved.addListener(tabId => {
    operations.observations.delete(tabId);
    void chrome.storage.session.remove("autoreply.back."+tabId);
    configured.delete(tabId);
    const closing = coordinator.closeTab(tabId);
    afterReady(async () => { await closing; await floating.forget(tabId); });
  });
  chrome.tabs.onDetached.addListener(tabId => {
    configured.delete(tabId);
    coordinator.closeTab(tabId).catch(console.error);
  });
  chrome.tabs.onAttached.addListener((tabId, info) => {
    afterReady(() => syncWindow(info.newWindowId));
  });
  chrome.windows.onRemoved.addListener(windowId => {
    const closing = coordinator.closeWindow(windowId);
    afterReady(async () => { await closing; await floating.hide(windowId); uiJobs.delete(windowId); });
  });
  ready.catch(console.error);

}
