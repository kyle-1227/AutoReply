import { BINDINGS_KEY, RETENTION_MS, counts, isActive, holdsWindow } from "./model.js";
import { assistManual, runManual } from "../../features/reviews/manual/manual-workflow.js";
import { TaskRunner } from "../../features/reviews/reply/task-runner.js";
import { WorkspaceStore, createRecord, taskShop } from "../../storage/workspace-store.js";
import { createQueue } from "../../shared/utils/queue.js";
import { shopKey, readShopSource } from "../store/identity.js";
import { isReviewPage } from "../context/store-context.js";
import { readReviews } from "../../features/reviews/review-reader.js";
import { publicationKey, publishReply } from "../../features/reviews/reply/review-publisher.js";
import { generateReply, NativeClient } from "../native/native-client.js";
import { ProductCatalog, findProduct, catalogKey, productDocument } from "../../features/catalog/product-catalog.js";
import { readProductLinks } from "../../features/listings/product-reader.js";
import { CostStore } from "../../storage/cost-store.js";
import { COST_TRACKING_VERSION } from "../../protocol.js";
import { SOURCE_LANGUAGES, TRANSLATION_VERSION } from "../../translation-protocol.js";
import { CATEGORY_RULES_VERSION, categoryIds } from "../../features/catalog/categories.js";

export const ordinaryPage = tab => Number.isInteger(tab?.id) && /^https?:\/\//.test(tab.url || "");
export const panelPath = tab => `panel.html?tabId=${tab.id}&windowId=${tab.windowId}`;
const ratingReady = tab => isReviewPage(tab?.url) && tab.status === "complete" && !tab.discarded && !tab.frozen;

/** Owns task identity and window locks; TaskRunner owns only a single queue. */
export class TaskCoordinator {
  constructor({ browser, onChange = () => {}, onWindowChange = async () => {}, runnerOptions = {} }) {
    Object.assign(this, { browser, onChange, onWindowChange, runnerOptions });
    this.store = new WorkspaceStore(browser.storage.local);
    this.catalog = new ProductCatalog(browser.storage.local);
    this.productLinkScans = new Map();
    this.records = new Map();
    this.runners = new Map();
    this.publishing = new Set();
    this.contexts = new Map();
    this.enqueue = createQueue();
    this.restoring = true;
    this.component = { status: "checking", message: "正在准备本机组件…" };
    this.costs = new CostStore(browser.storage.local, { onChange: () => { if (!this.restoring) this.broadcastAll(); } });
    this.native = new NativeClient(browser.runtime, {
      onDisconnect: (error, sessionId) => {
        void this.costs.disconnected(sessionId).catch(console.error);
        void this.componentDisconnected(error).catch(console.error);
      },
      onCosts: event => this.costs.receive(event),
      onUpdate: message => this.updater?.event(message),
      onHealth: async health => {
        await this.updater?.register(health);
        if (health.costTrackingVersion !== COST_TRACKING_VERSION) return;
        await this.costs.activate(health.costSessionId);
        const pending = this.costs.unresolved();
        for (let index = 0; index < pending.length; index += 50) {
          void this.native.rawRequest("cost_reconcile", { entries: pending.slice(index, index + 50) }).catch(() => {});
        }
      },
    });
  }

  async initialize() {
    await this.store.load();
    const session = (await this.browser.storage.session.get(BINDINGS_KEY))[BINDINGS_KEY];
    const bindings = await Promise.all((session?.contexts || []).map(async context =>
      [context, await this.browser.tabs.get(context.tabId).catch(() => null)]));
    const priorities = new Map();
    for (const [context, tab] of bindings) {
      if (!tab || tab.windowId !== context.windowId) continue;
      const state = this.store.getRecord(context.taskId)?.state;
      const priority = context.occupied && holdsWindow(state) ? 2 : context.panelOpen && tab.url === context.url ? 1 : 0;
      if (priority > (priorities.get(context.taskId) || 0)) priorities.set(context.taskId, priority);
    }
    await this.store.consolidateShopRecords(priorities);
    await this.costs.load();
    await this.catalog.load();
    for (const record of Object.values(this.store.data.records)) this.records.set(record.id, structuredClone(record));
    for (const [context, tab] of bindings) {
      const record = this.records.get(context.taskId);
      if (!tab || tab.windowId !== context.windowId) {
        if (context.occupied && record) {
          record.state.status = this.updating ? "paused" : "ended";
          record.state.endReason = this.updating ? "" : "来源页面已关闭或移出原窗口，任务已结束。";
        }
        continue;
      }
      context.showFloating = Boolean(context.showFloating || context.showCompleted);
      delete context.showCompleted;
      delete context.shopSource;
      for (const [url, id] of Object.entries(context.preparations || {})) {
        if (!this.records.has(id) || taskShop(this.records.get(id))) delete context.preparations[url];
      }
      this.contexts.set(context.id, context);
      context.occupied = Boolean(context.occupied && record && holdsWindow(record.state));
    }
    for (const [context, tab] of bindings) {
      if (!this.contexts.has(context.id)) continue;
      const record = this.records.get(context.taskId);
      if (!context.occupied) await this.selectPage(context, tab);
      else this.observePage(context, tab);
      if (context.occupied && !context.sourceAway && tab.status === "loading" && record.state.status === "running") record.state.status = "recovering";
      if (context.occupied && !context.sourceAway && tab.status === "complete" && record.state.status === "recovering") record.state.status = "running";
    }
    for (const record of this.records.values()) {
      const context = this.contextForTask(record.id);
      await this.runner(record.id).restore({ newBrowserSession: !context || !context.occupied || context.sourceAway });
    }
    this.restoring = false;
    await this.saveBindings();
    for (const context of this.contexts.values()) {
      if (context.occupied && !holdsWindow(this.runner(context.taskId).state)) await this.release(context);
    }
  }

  runner(taskId) {
    if (!this.runners.has(taskId)) {
      const runner = new TaskRunner({
        ...this.runnerOptions,
        decision: (source, id) => this.store.decision(source, id),
        load: async () => structuredClone(this.records.get(taskId).state),
        save: async state => {
          const record = this.records.get(taskId);
          const next = { ...record, state, updatedAt: Date.now(), shopSource: taskShop(record) || state.reviewSource };
          next.expiresAt = await this.store.saveRecord(next);
          Object.assign(record, { state, updatedAt: next.updatedAt, expiresAt: next.expiresAt, shopSource: next.shopSource });
          this.onArchiveTask?.(state);
        },
        onChange: () => {
          if (!this.restoring) this.enqueue(() => this.changed(taskId)).catch(console.error);
        },
        canProcess: () => this.checkSource(taskId),
        canRead: () => this.checkReadSource(taskId),
        readReviews: async options => {
          const context = this.contextForTask(taskId);
          if (!context) throw new Error("评价来源页已失效。");
          const source = taskShop(this.records.get(taskId)) || context.shopSource;
          const archive = source && this.onArchiveBatch && await this.archiveEnabled?.(source);
          const batch = await (this.runnerOptions.readReviews || readReviews)(context, { browser: this.browser, ...options,
            onArchive: archive && (async (actual,items) => {
              if (!source || shopKey(actual) === shopKey(source)) await this.onArchiveBatch(actual,items);
            }) });
          if (source && shopKey(batch.source) !== shopKey(source)) throw new Error("评价来源店铺已改变，请回到原评价页。");
          return batch;
        },
        controlRun: async (payload, signal) => {
          if (this.runnerOptions.controlRun) return this.runnerOptions.controlRun(payload, signal);
          if (payload.status !== "running" && !this.native.connected) return;
          let costRoundId = null;
          if (payload.status === "running") {
            const health = await this.native.request("health", {}, signal);
            if (!health.hasModelKey) throw new Error("请在插件的“模型账户”中填写 API Key，或通过安装向导配置。");
            if (health.categoryRulesVersion !== CATEGORY_RULES_VERSION) throw new Error("请更新本机组件后再生成：当前组件不支持全品类与商品类目规则。");
            if (health.costTrackingVersion === COST_TRACKING_VERSION) costRoundId = await this.costs.ensureRound(taskId, payload.source, this.runners.get(taskId).state.costEpoch || 0);
          }
          signal?.throwIfAborted();
          return this.native.request("control", { taskId, ...payload, categoryIds: this.runners.get(taskId).categorySnapshot || [], ...(costRoundId ? { costRoundId } : {}) }, signal);
        },
        generateReply: async (review, options) => {
          const runner = this.runners.get(taskId);
          if (runner.catalogWrite) await runner.catalogWrite.catch(() => {});
          options.signal.throwIfAborted();
          return (this.runnerOptions.generateReply || generateReply)(review, {
            ...options, taskId, client: this.native, products: runner.productSnapshot || [],
          });
        },
        publishReply: (review, options) => this.publish(taskId, review, options),
      });
      this.runners.set(taskId, runner);
    }
    return this.runners.get(taskId);
  }

  async publish(taskId, review, options) {
    const context = this.contextForTask(taskId);
    const source = this.runner(taskId).state.reviewSource;
    const key = publicationKey(review);
    if (!context?.occupied || !key || key !== publicationKey({ ...review, source })) {
      throw Object.assign(new Error("回复所属店铺与当前任务不一致，已停止发布。"), { code: "PUBLISH_FAILED" });
    }
    const guards = this.records.get(taskId)?.publicationGuards;
    const prior = this.store?.decision(source, review.platformReview.reviewId) ||
      (guards && Object.hasOwn(guards, review.platformReview.reviewId) && guards[review.platformReview.reviewId]);
    if (prior === "replied") return { state: "ineligible", reason: "already_replied" };
    if (prior || this.publishing.has(key)) return { state: "duplicate" };
    this.publishing.add(key);
    try {
      return await (this.runnerOptions.publishReply || publishReply)(context, review, { browser: this.browser, ...options });
    } finally { this.publishing.delete(key); }
  }

  contextForTask(taskId) { return this.contexts.values().find(item => item.taskId === taskId); }
  contextForTab(tabId) { return this.contexts.values().find(item => item.tabId === tabId); }
  catalogSource(context) { return this.runner(context.taskId).state.reviewSource || context.catalogSource || context.shopSource || null; }
  owner(windowId) { return this.contexts.values().find(item => item.windowId === windowId && item.occupied); }

  async claimManaged(windowId, taskId) {
    const bindings = (await this.browser.storage.session.get(BINDINGS_KEY))[BINDINGS_KEY];
    if (this.managedOwner || this.updating || this.owner(windowId) ||
        bindings?.contexts?.some(c => c.windowId === windowId && c.occupied)) throw Error("busy");
    this.managedOwner = { windowId, taskId };
    return () => {
      if (this.managedOwner?.taskId === taskId) this.managedOwner = null;
    };
  }

  shopOwner(source) {
    if (!source) return null;
    const record = this.store.recordForShop(source);
    const attached = record && this.contextForTask(record.id);
    if (attached) return attached;
    const key = shopKey(source);
    return this.contexts.values().find(context => context.shopSource && shopKey(context.shopSource) === key &&
      this.runners.get(context.taskId)?.work);
  }

  usesTask(context) {
    const runner = this.runners.get(context?.taskId);
    return context?.occupied || Boolean(runner?.work || runner?.assistance);
  }

  shopBlocker(context) {
    const owner = this.shopOwner(context.shopSource);
    return owner && owner.id !== context.id && this.usesTask(owner) ? owner : null;
  }

  requireShopAvailable(context) {
    const source = context.shopSource || context.catalogSource;
    if (this.listingBusy?.(context.windowId, source && shopKey(source))) throw Error("商品任务正在操作本店，请等待提交核验完成。");
    if (this.shopBlocker(context)) throw new Error("此店铺已有任务在其他评价页使用，请返回原任务页。");
  }
  floatingContext(windowId) {
    return this.owner(windowId) || this.contexts.values().find(item => item.windowId === windowId && item.showFloating);
  }

  setPanelVisibility(context, open) {
    for (const item of this.contexts.values()) {
      if (item.windowId !== context.windowId) continue;
      item.showFloating = false;
      if (open && item !== context) {
        item.panelOpen = false;
        this.cancelProductLinkScan(item.id);
      }
    }
    context.panelOpen = open;
    if (!open) this.cancelProductLinkScan(context.id);
    context.showFloating = !open && this.runner(context.taskId).state.status !== "ended";
  }

  async saveBindings() {
    await this.browser.storage.session.set({ [BINDINGS_KEY]: { contexts: [...this.contexts.values()] } });
  }

  observePage(context, tab) {
    context.bindingRevision ??= 0;
    context.observedUrl ??= context.url;
    const ready = ordinaryPage(tab) && tab.status === "complete" && !tab.discarded && !tab.frozen;
    if (context.observedUrl !== tab.url || (context.pageReady && !ready)) {
      context.bindingRevision++;
      delete context.catalogSource;
      delete context.shopSource;
    }
    context.observedUrl = tab.url;
    context.pageReady = ready;
    context.sourceAway = Boolean(context.occupied && (tab.url !== context.url || (context.sourceAway && !ready)));
  }

  async syncBoundPage(context, tab, { departed = false, loading = false } = {}) {
    const runner = this.runner(context.taskId);
    this.observePage(context, tab);
    if (departed || context.sourceAway) {
      if (isActive(runner.state) || runner.work) await runner.command("PAUSE");
      else await runner.enqueue(() => runner.commit());
    } else {
      if (loading && runner.state.status === "running") await runner.command("RECONNECTING");
      if (context.pageReady && runner.state.status === "recovering") await runner.command("RECONNECTED");
    }
  }

  shopAt(tab) {
    return (this.runnerOptions.readShopSource || readShopSource)(
      { tabId: tab.id, windowId: tab.windowId, url: tab.url }, { browser: this.browser });
  }

  async selectPreparation(context, tab) {
    context.preparations ??= {};
    let record = this.records.get(context.preparations[tab.url]);
    const attached = record && this.contextForTask(record.id);
    if (!record || taskShop(record) || record.source.url !== tab.url || (record.expiresAt && record.expiresAt <= Date.now()) ||
        (attached && attached.id !== context.id) || isActive(record.state)) {
      record = createRecord({ url: tab.url, title: tab.title || tab.url });
      await this.store.saveRecord(record);
      this.records.set(record.id, record);
    }
    context.preparations[tab.url] = record.id;
    await this.attachRecord(context, tab, record);
  }

  async attachRecord(context, tab, record) {
    if (context.taskId && context.taskId !== record.id && context.url === tab.url) context.bindingRevision++;
    if (context.taskId !== record.id) context.showFloating = false;
    Object.assign(context, { taskId: record.id, url: tab.url, title: tab.title || tab.url });
    if (!this.restoring && !this.runners.has(record.id)) await this.runner(record.id).restore();
  }

  async selectPage(context, tab, { takeOver = false, verifiedShop } = {}) {
    const previousRecord = this.records.get(context.taskId);
    const previous = this.runners.get(context.taskId);
    context.preparations ??= {};
    if (previousRecord && !taskShop(previousRecord)) context.preparations[context.url] ??= previousRecord.id;
    this.observePage(context, tab);
    if (context.url !== tab.url && previous) {
      previous.cancelTick();
      await previous.commit();
    }
    if (!ratingReady(tab) && isReviewPage(tab.url) && context.url === tab.url && taskShop(previousRecord)) return;
    const revision = context.bindingRevision;
    const remembered = !takeOver && context.url === tab.url ? context.shopSource : null;
    const shop = verifiedShop || remembered || (ratingReady(tab) ? await this.shopAt(tab).catch(() => null) : null);
    const current = revision === context.bindingRevision && context.observedUrl === tab.url;
    context.shopSource = current ? shop : null;
    if (context.shopSource && context.catalogSource && shopKey(context.shopSource) !== shopKey(context.catalogSource)) {
      delete context.catalogSource;
    }
    const record = context.shopSource && this.store.recordForShop(context.shopSource);
    const owner = record && this.contextForTask(record.id);
    if (!record || (owner && owner !== context && (!takeOver || this.usesTask(owner)))) {
      await this.selectPreparation(context, tab);
      return;
    }
    if (owner && owner !== context) {
      this.cancelProductLinkScan(owner.id);
      await this.selectPreparation(owner, { url: owner.url, title: owner.title });
    }
    await this.attachRecord(context, tab, this.records.get(record.id));
    if (owner && owner !== context && !this.restoring) {
      this.onChange(this.snapshot(owner.id));
      if (owner.windowId !== context.windowId) await this.onWindowChange(owner.windowId);
    }
  }

  async open(tabId, windowId, { refresh = false } = {}) {
    return this.enqueue(async () => {
      await this.cleanupRecords();
      const tab = await this.browser.tabs.get(tabId).catch(() => null);
      let context = this.contextForTab(tabId);
      if (!tab || tab.windowId !== windowId || (!ordinaryPage(tab) && !context?.occupied)) throw new Error("请在需要处理的普通网页中打开插件。");
      if (refresh && context) return this.snapshot(context.id);
      const owner = this.owner(windowId);
      if (owner && owner.tabId !== tabId) return { busy: this.busySummary(owner) };
      if (!context) {
        context = { id: crypto.randomUUID(), taskId: null, tabId, windowId, url: tab.url,
          title: tab.title || tab.url, occupied: false, panelOpen: false, originalAutoDiscardable: null };
        this.contexts.set(context.id, context);
      }
      if (!context.occupied && !this.usesTask(context)) await this.selectPage(context, tab, { takeOver: true });
      else await this.syncBoundPage(context, tab);
      this.setPanelVisibility(context, true);
      await this.saveBindings();
      await this.checkAttempts(context);
      await this.onWindowChange(windowId);
      return this.snapshot(context.id);
    });
  }

  async checkAttempts(context) {
    const runner = this.runner(context.taskId);
    if (!context.pageReady || context.sourceAway || runner.work || isActive(runner.state) || this.shopBlocker(context) ||
        !runner.state.reviews.some(r => r.publishState === "checking")) return;
    await runManual(this, context, "CHECK_ATTEMPTS").catch(() => {}); // Saved error is rendered in the panel.
  }

  busySummary(owner) {
    return { taskId: owner.taskId, tabId: owner.tabId, windowId: owner.windowId, url: owner.url,
      title: owner.title, status: this.runner(owner.taskId).state.status, sourceAway: Boolean(owner.sourceAway) };
  }

  snapshot(contextId) {
    const context = this.contexts.get(contextId);
    if (!context) throw new Error("这个面板已失效，请在目标页面点击插件图标重新打开。");
    const record = this.records.get(context.taskId);
    const owner = this.owner(context.windowId);
    const shopBlocker = this.shopBlocker(context);
    const runner = this.runner(context.taskId);
    const source = this.catalogSource(context);
    return { contextId, taskId: context.taskId, bindingRevision: context.bindingRevision,
      pageReady: context.pageReady && context.observedUrl === context.url && !context.sourceAway, updating: Boolean(this.updating),
      sourceAway: Boolean(context.sourceAway), state: runner.snapshot(),
      source: { tabId: context.tabId, windowId: context.windowId, url: context.url, title: context.title },
      bound: context.occupied, valid: true, busy: owner && owner.id !== contextId ? this.busySummary(owner)
        : shopBlocker ? { ...this.busySummary(shopBlocker), sameShop: true } : null,
      draft: structuredClone(record.draft), productDraft: structuredClone(record.productDraft),
      catalogLocked: source ? this.catalogLocked(source) : null,
      expiresAt: record.expiresAt, legacyAvailable: this.store.hasLegacy(), component: { ...this.component },
      costs: this.costs.snapshot(context.taskId, runner.state.reviewSource, runner.state.costEpoch || 0) };
  }

  require(contextId, taskId, bindingRevision, draft = false) {
    const context = this.contexts.get(contextId);
    const current = context?.taskId === taskId && (bindingRevision === undefined || context.bindingRevision === bindingRevision);
    const parked = draft && context && Object.values(context.preparations || {}).includes(taskId) &&
      !taskShop(this.records.get(taskId)) &&
      (!this.contextForTask(taskId) || this.contextForTask(taskId).id === contextId);
    if (!context || !this.records.has(taskId) || (!current && !parked) || bindingRevision > context.bindingRevision) {
      throw new Error("页面或任务归属已改变，请使用当前页面的操作。");
    }
    const owner = this.owner(context.windowId);
    if (owner && owner.id !== contextId) throw new Error("此窗口正在使用，请返回原任务页。");
    return context;
  }

  saveDraft(contextId, taskId, bindingRevision, field, payload) {
    const runner = this.runner(taskId);
    // Draft and task snapshots share a record. Never write a snapshot taken before a concurrent publish.
    return runner.enqueue(async () => {
      this.require(contextId, taskId, bindingRevision, true);
      const record = this.records.get(taskId);
      const next = { ...record, [field]: structuredClone(payload), draftUpdatedAt: Date.now() };
      if (runner.state.status === "idle") next.expiresAt = Date.now() + RETENTION_MS;
      next.expiresAt = await this.store.saveRecord(next);
      Object.assign(record, next);
    });
  }

  command(contextId, taskId, name, payload = {}, bindingRevision) {
    // The panel must be able to finish saving edits before acknowledging UPDATE_FLUSH.
    if (this.updating && !["GET_STATE", "PAUSE", "DRAFT", "PRODUCT_DRAFT", "MANUAL_DRAFT"].includes(name)) throw new Error("正在更新，任务保持暂停，请稍后操作。");
    const draft = name === "DRAFT" || name === "PRODUCT_DRAFT";
    const context = this.require(contextId, taskId, bindingRevision, draft);
    if (!draft) this.requireShopAvailable(context);
    if (name === "ASSIST_MANUAL") {
      // Keep page changes and cancellation responsive while the native request is pending.
      return this.enqueue(() => {
        if (this.updating) throw new Error("正在更新，请稍后重试。");
        const active = this.require(contextId, taskId, bindingRevision);
        this.requireShopAvailable(active);
        return { pending: assistManual(this, active, payload) };
      }).then(async ({ pending }) => {
        try {
          await pending;
          this.require(contextId, taskId, bindingRevision);
          return this.snapshot(contextId);
        } finally { this.broadcastWindow(context.windowId); }
      });
    }
    if (["PAUSE", "END"].includes(name)) this.runner(taskId).cancelTick();
    return this.enqueue(async () => {
      this.require(contextId, taskId, bindingRevision, draft);
      if (!draft) this.requireShopAvailable(context);
      const runner = this.runner(taskId);
      if (name === "PUBLISH_MANUAL") name = "QUEUE_MANUAL";
      const assist = runner.assistance;
      if (assist && ((["MANUAL_DRAFT", "QUEUE_MANUAL", "RESOLVE_MANUAL"].includes(name) && assist.id === payload.id) ||
          (name === "CANCEL_ASSIST" && assist.id === payload.id && assist.requestId === payload.requestId) || name === "CLEAR")) {
        assist.controller.abort(new DOMException("已取消辅助生成，原草稿已保留。", "AbortError"));
      }
      if (name === "CANCEL_ASSIST") return this.snapshot(contextId);
      if (runner.work?.manual && !["PAUSE", "END", "GET_STATE"].includes(name)) throw new Error("正在处理当前评价，请稍后重试。");
      if (["MANUAL_DRAFT", "QUEUE_MANUAL", "WITHDRAW_MANUAL", "RESOLVE_MANUAL", "UNDO_SKIP"].includes(name) && runner.state.reviewSource) {
        const ready = await this.checkReadSource(taskId);
        const tab = ready && await this.browser.tabs.get(context.tabId);
        if (ready ? shopKey(await this.shopAt(tab)) !== shopKey(runner.state.reviewSource) :
            name !== "QUEUE_MANUAL" || context.sourceAway || context.observedUrl !== context.url ||
            (context.shopSource && shopKey(context.shopSource) !== shopKey(runner.state.reviewSource)))
          throw new Error("请返回原店铺评价页。");
        this.require(contextId, taskId, bindingRevision);
      }
      switch (name) {
        case "QUEUE_MANUAL": {
          await runner.command(name, payload, () => this.require(contextId, taskId, bindingRevision));
          if (runner.state.status === "completed") {
            try { await this.start(context); }
            catch (error) { await runner.command("PAUSE", { reason: "定稿已入队，请返回原店铺评价页继续。" + error.message }); }
          }
          break;
        }
        case "LOCATE_MANUAL":
          if (isActive(runner.state) || runner.state.reading) {
            if (payload.pauseForLocate !== true) throw new Error("定位这条评价需要先确认暂停当前任务。");
            if (runner.state.reviews.some(r => r.id === runner.state.currentId && r.publishState === "dispatching"))
              await runner.work?.done;
            await runner.command("PAUSE");
            this.require(contextId, taskId, bindingRevision);
          }
          await runManual(this, context, name, payload);
          break;
        case "START":
          await this.start(context);
          break;
        case "RETRY_FAILED": {
          runner.retryReviews(payload);
          if (!isActive(runner.state)) await this.start(context, payload);
          else {
            const generation = runner.generation;
            if (!await this.checkReadSource(taskId)) throw new Error("请在原店铺评价页加载完成后重试。");
            this.require(contextId, taskId, bindingRevision);
            if (generation !== runner.generation) throw new Error("任务已变化，请重新重试。");
            await runner.command(name, payload);
          }
          break;
        }
        case "DRAFT":
        case "PRODUCT_DRAFT": {
          const source = runner.state.reviewSource || (context.taskId === taskId && context.catalogSource);
          if (name === "PRODUCT_DRAFT" && source && this.catalogLocked(source)) {
            throw new Error("当前店铺任务正在运行，请先暂停后修改资料。");
          }
          const field = name === "DRAFT" ? "draft" : "productDraft";
          await this.saveDraft(contextId, taskId, bindingRevision, field, payload);
          break;
        }
        case "IMPORT_LEGACY": {
          if (context.occupied || runner.state.reviews.length) throw new Error("请在空白且未开始的评价列表中恢复旧版记录。");
          const legacyShop = taskShop({ state: this.store.legacy });
          if (legacyShop) {
            const tab = await this.browser.tabs.get(context.tabId);
            if (!ratingReady(tab) || tab.url !== context.url) throw new Error("请在旧任务对应的店铺评价页恢复记录。");
            const source = await this.shopAt(tab);
            this.require(contextId, taskId, bindingRevision);
            if (shopKey(source) !== shopKey(legacyShop)) throw new Error("请在旧任务对应的店铺评价页恢复记录。");
            const existing = this.store.recordForShop(source);
            if (existing && existing.id !== taskId) throw new Error("此店铺已有任务，请直接使用评价页上的任务。");
            context.shopSource = source;
            this.requireShopAvailable(context);
          }
          const record = await this.store.importLegacy(this.records.get(taskId));
          this.records.set(taskId, record);
          runner.cancelTick();
          await runner.restore({ newBrowserSession: true });
          break;
        }
        case "GET_STATE":
          return this.snapshot(contextId);
        default:
          if (name === "END" && !context.occupied) throw new Error("当前没有占用窗口的任务。");
          await runner.command(name, payload, () => this.require(contextId, taskId, bindingRevision, draft));
          if (name === "CLEAR") await this.costs.reset(taskId);
          if (name === "END") await this.release(context);
      }
      this.broadcastWindow(context.windowId);
      await this.onWindowChange(context.windowId);
      return this.snapshot(contextId);
    });
  }

  async read(contextId, taskId, bindingRevision) {
    if (this.updating) throw new Error("正在更新，暂时不能读取评价。");
    const job = await this.enqueue(async () => {
      if (this.updating) throw new Error("正在更新，暂时不能读取评价。");
      const context = this.require(contextId, taskId, bindingRevision);
      const revision = context.bindingRevision;
      const tab = await this.browser.tabs.get(context.tabId).catch(() => null);
      if (!ratingReady(tab) || tab.url !== context.url || tab.windowId !== context.windowId) {
        throw new Error("请在已加载完成的店铺评论页读取评价。");
      }
      const source = await this.shopAt(tab);
      this.require(contextId, taskId, revision);
      if (context.occupied) {
        const current = taskShop(this.records.get(taskId));
        if (current && shopKey(current) !== shopKey(source)) throw new Error("店铺已切换，请回到原任务的评价页。");
      }
      context.shopSource = source;
      this.requireShopAvailable(context);
      if (!context.occupied) await this.selectPage(context, tab, { takeOver: true, verifiedShop: source });
      const attachedId = context.taskId, attachedRevision = context.bindingRevision;
      await this.saveBindings();
      this.require(context.id, attachedId, attachedRevision);
      if (!context.shopSource || shopKey(context.shopSource) !== shopKey(source)) throw new Error("评价来源页已改变，请重新读取。");
      const runner = this.runner(attachedId);
      // Start the read while the owner is selected, then let navigation and Pause proceed.
      const reading = runner.read();
      return { taskId: attachedId, revision: attachedRevision, windowId: context.windowId, source, reading };
    });
    try {
      await job.reading;
      this.require(contextId, job.taskId, job.revision);
      return this.snapshot(contextId);
    } finally {
      this.broadcastWindow(job.windowId, job.source);
    }
  }

  async checkReadSource(taskId) {
    const context = this.contextForTask(taskId);
    if (!context) return false;
    this.require(context.id, taskId);
    const tab = await this.browser.tabs.get(context.tabId).catch(() => null);
    return Boolean(tab && isReviewPage(tab.url) && tab.url === context.url && tab.windowId === context.windowId &&
      tab.status === "complete" && !tab.discarded && !tab.frozen);
  }

  async start(context, retryPayload) {
    const runner = this.runner(context.taskId);
    const expected = runner.generation;
    const owner = this.owner(context.windowId);
    if (owner && owner.id !== context.id) throw new Error("此窗口正在使用，请返回原任务页。");
    if (!counts(runner.state).pending && !(runner.state.mode === "llm" && runner.state.reviewSource)) throw new Error("请先添加需要自动处理的评价。");
    const tab = await this.browser.tabs.get(context.tabId);
    if (tab.windowId !== context.windowId || tab.url !== context.url) throw new Error("来源页面已改变，请在目标页面重新打开插件。");
    if (runner.state.mode === "llm" && (!isReviewPage(tab.url) || tab.status !== "complete" || tab.discarded || tab.frozen)) {
      throw new Error("请等店铺评价页面加载完成后，再开始生成并发布。");
    }
    // Category selection is fixed for the run. Approved material edits can refresh products.
    if (runner.state.mode === "llm") {
      const source = await this.shopAt(tab);
      if (shopKey(source) !== shopKey(runner.state.reviewSource)) throw new Error("店铺已切换，请回到原任务的评价页。");
      const catalog = await this.catalog.read(runner.state.reviewSource);
      runner.productSnapshot = catalog.products;
      runner.categorySnapshot = catalog.categoryIds;
    }
    if (runner.generation !== expected) return;
    const wasOccupied = context.occupied;
    context.occupied = true;
    context.showFloating = false;
    if (!wasOccupied) {
      context.originalAutoDiscardable = tab.autoDiscardable ?? true;
      await this.browser.tabs.update(context.tabId, { autoDiscardable: false }).catch(() => {});
    }
    try {
      await this.saveBindings();
      if (runner.generation !== expected) {
        if (!wasOccupied) await this.release(context);
        return;
      }
      await runner.command(retryPayload ? "RETRY_FAILED" : "START", retryPayload);
      if (tab.status === "loading") await runner.command("RECONNECTING");
    } catch (error) {
      runner.cancelTick();
      if (!wasOccupied) await this.release(context);
      throw error;
    }
  }

  async release(context, completed = false) {
    context.occupied = false;
    context.sourceAway = false;
    context.showFloating = completed;
    if (context.originalAutoDiscardable !== null) {
      await this.browser.tabs.update(context.tabId, { autoDiscardable: context.originalAutoDiscardable }).catch(() => {});
      context.originalAutoDiscardable = null;
    }
    if (this.contexts.has(context.id) && context.observedUrl !== context.url) {
      const tab = await this.browser.tabs.get(context.tabId).catch(() => null);
      if (tab && tab.windowId === context.windowId) await this.selectPage(context, tab);
    }
    await this.saveBindings();
  }

  async changed(taskId) {
    const context = this.contextForTask(taskId);
    if (!context) return;
    const runner = this.runner(taskId), state = runner.state;
    if (!isActive(state)) delete runner.productSnapshot;
    if (context.occupied && !holdsWindow(state)) await this.release(context, state.status === "completed");
    this.broadcastWindow(context.windowId, state.reviewSource || context.shopSource);
    await this.onWindowChange(context.windowId);
  }

  broadcastWindow(windowId, source = null) {
    for (const context of this.contexts.values()) {
      if (!this.records.has(context.taskId)) continue;
      const other = this.catalogSource(context);
      if (context.windowId === windowId || (source && other && catalogKey(source) === catalogKey(other))) this.onChange(this.snapshot(context.id));
    }
  }
  broadcastAll() {
    for (const context of this.contexts.values()) {
      if (this.records.has(context.taskId)) this.onChange(this.snapshot(context.id));
    }
  }

  async checkSource(taskId) {
    const context = this.contextForTask(taskId);
    if (!context?.occupied || this.owner(context.windowId)?.taskId !== taskId) return false;
    const tab = await this.browser.tabs.get(context.tabId).catch(() => null);
    if (!tab || tab.url !== context.url || tab.windowId !== context.windowId || tab.status === "loading" || tab.discarded || tab.frozen) {
      this.tabUpdated(context.tabId, { status: tab?.status, url: tab?.url }, tab).catch(console.error);
      return false;
    }
    return true;
  }

  tabUpdated(tabId, change, tab) {
    const context = this.contextForTab(tabId);
    if (!context) return Promise.resolve();
    const returningToPage = !context.pageReady || tab?.url !== context.observedUrl;
    const invalid = !tab || tab.windowId !== context.windowId || (change.url || tab.url) !== context.url;
    const loading = change.status === "loading" || tab?.discarded || tab?.frozen;
    if (invalid || loading) {
      const runner = this.runner(context.taskId);
      runner.assistance?.controller.abort();
      runner.cancelTick();
    }
    if (loading || !tab || tab.windowId !== context.windowId || (change.url || tab.url) !== (context.observedUrl ?? context.url)) {
      this.cancelProductLinkScan(context.id);
    }
    const departed = context.occupied && tab && (change.url || tab.url) !== context.url;
    if (tab && tab.windowId === context.windowId) this.observePage(context, tab);
    return this.enqueue(async () => {
      if (!this.contexts.has(context.id)) return;
      const latest = tab && await this.browser.tabs.get(tabId).catch(() => null);
      if (!latest || latest.windowId !== context.windowId) {
        await this.detach(context, "来源页面已关闭或移出原窗口，任务已结束。");
      } else {
        if (context.occupied) await this.syncBoundPage(context, latest, { departed, loading });
        else {
          if (invalid || loading) {
            const runner = this.runner(context.taskId);
            await runner.enqueue(() => runner.commit());
          }
          await this.selectPage(context, latest, { takeOver: context.panelOpen && returningToPage && ratingReady(latest) });
        }
        await this.saveBindings();
        if (returningToPage && context.panelOpen && ratingReady(latest)) await this.checkAttempts(context);
        this.onChange(this.snapshot(context.id));
      }
      await this.onWindowChange(context.windowId);
    });
  }

  async detach(context, reason) {
    this.cancelProductLinkScan(context.id);
    const runner = this.runner(context.taskId);
    runner.assistance?.controller.abort();
    runner.cancelTick();
    if (context.occupied) await runner.command(this.updating ? "PAUSE" : "END", { reason: this.updating ? "更新引起的重启，任务已保存。" : reason });
    const snapshot = this.snapshot(context.id);
    this.contexts.delete(context.id);
    await this.release(context);
    this.onChange({ ...snapshot, bound: false, sourceAway: false, valid: false });
    this.broadcastAll();
  }

  closeTab(tabId) { return this.tabUpdated(tabId, {}, null); }

  closeWindow(windowId) {
    for (const context of this.contexts.values()) {
      if (context.windowId === windowId) this.runner(context.taskId).cancelTick();
    }
    return this.enqueue(async () => {
      for (const context of [...this.contexts.values()]) {
        if (context.windowId === windowId) await this.detach(context, "原任务窗口已关闭，任务已结束。");
      }
    });
  }

  panelVisibility(tabId, open) {
    return this.enqueue(async () => {
      const context = this.contextForTab(tabId);
      if (!context || context.panelOpen === open) return;
      const owner = this.owner(context.windowId);
      if (open && !this.usesTask(context) && !owner) {
        const tab = await this.browser.tabs.get(tabId).catch(() => null);
        if (ratingReady(tab) && tab.windowId === context.windowId) await this.selectPage(context, tab, { takeOver: true });
      }
      this.setPanelVisibility(context, open);
      await this.saveBindings();
      if (open) this.onChange(this.snapshot(context.id));
      await this.onWindowChange(context.windowId);
    });
  }

  catalogLocked(source) {
    return this.runners.values().some(runner => (isActive(runner.state) || runner.assistance) && runner.state.reviewSource &&
      catalogKey(runner.state.reviewSource) === catalogKey(source));
  }

  cancelProductLinkScan(contextId, id) {
    const scan = this.productLinkScans.get(contextId);
    if (scan && (id === undefined || scan.id === id)) scan.controller.abort(new Error("本次商品识别已停止。"));
  }

  async scanProductLinks(context, { id, shop }) {
    const { id: contextId, taskId, bindingRevision } = context;
    const current = this.require(contextId, taskId, bindingRevision);
    const source = this.catalogSource(current);
    if (!source || shopKey(source) !== shop) throw new Error("当前店铺已变化，请刷新产品资料后重新识别。");
    if (this.catalogLocked(source)) throw new Error("当前店铺任务正在运行，请先暂停后关联商品。");
    if (typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) throw new Error("无法识别本次商品读取请求。");
    const previous = this.productLinkScans.get(contextId);
    if (previous && !previous.controller.signal.aborted) throw new Error("正在读取本店商品，请稍后。");
    const scan = { id, controller: new AbortController() };
    this.productLinkScans.set(contextId, scan);
    try {
      const page = { tabId: current.tabId, windowId: current.windowId, url: current.observedUrl ?? current.url };
      const links = await readProductLinks(page, source, { browser: this.browser, signal: scan.controller.signal });
      scan.controller.signal.throwIfAborted();
      const latest = this.require(contextId, taskId, bindingRevision);
      const latestSource = this.catalogSource(latest);
      if (!latestSource || shopKey(latestSource) !== shop) throw new Error("当前店铺已变化，请刷新产品资料后重新识别。");
      return { shop, links };
    } finally {
      if (this.productLinkScans.get(contextId) === scan) this.productLinkScans.delete(contextId);
    }
  }

  async checkComponent() {
    if (this.updating && ["installing", "restarting"].includes(this.updater?.state?.phase)) {
      return { ...this.component, status: "updating", message: "正在更新组件，请等待安装完成。" };
    }
    try {
      const health = await this.native.request("health", {});
      this.component = { status: health.hasModelKey ? "ready" : "missing-key", message: health.categoryRulesVersion !== CATEGORY_RULES_VERSION
        ? "请更新本机组件，以使用全品类与商品类目规则。" : health.hasModelKey ? "本机组件已就绪" : "请在“模型账户”填写 API Key。", canSaveKey: Boolean(health.canSaveKey),
        componentVersion: health.componentVersion, costTrackingVersion: health.costTrackingVersion || 0, categoryRulesVersion: health.categoryRulesVersion || 0, promptVersion: health.promptVersion || null };
    } catch (error) { this.component = { status: "unavailable", message: error.message, componentVersion: error.componentVersion || null }; }
    this.broadcastAll();
    return this.component;
  }

  async translation(context, action, payload = {}) {
    const { id, taskId, bindingRevision } = context;
    const requireCurrent = () => {
      const active = this.require(id, taskId, bindingRevision);
      this.requireShopAvailable(active);
      if (this.updating) throw new Error("正在更新，请稍后使用翻译。");
    };
    requireCurrent();
    if (!["status", "configure", "preview"].includes(action)) throw new Error("无法识别翻译操作。");
    const health = await this.native.check();
    requireCurrent();
    if (health.translationVersion !== TRANSLATION_VERSION)
      throw new Error("当前本机组件不支持中文翻译，请同步更新扩展和配套组件。");
    if (action === "status") return this.native.request("translate_status", {});
    if (action === "configure") return this.native.request("translate_configure", { port: payload.port });

    const { reviewId, field, sourceLanguage, draftVersion } = payload;
    if (!["review", "reply"].includes(field) || (typeof sourceLanguage !== "string" || !Object.hasOwn(SOURCE_LANGUAGES, sourceLanguage))) throw new Error("翻译请求无效。");
    const resolveText = () => {
      requireCurrent();
      const runner = this.runner(taskId), source = runner.state.reviewSource;
      const item = runner.getReview(reviewId);
      if (!source || !item.platformReview || item.status !== "manual" || shopKey(item.source) !== shopKey(source))
        throw new Error("这条评价或所属店铺已变化。");
      if (field === "reply" && (item.handling?.version || 0) !== draftVersion)
        throw new Error("回复草稿已变化，请重新翻译。");
      return { source, text: field === "review" ? item.text : item.handling?.text ?? item.reply ?? "" };
    };
    const initial = resolveText();
    const tab = await this.browser.tabs.get(context.tabId);
    if (!await this.checkReadSource(taskId) || shopKey(await this.shopAt(tab)) !== shopKey(initial.source))
      throw new Error("请返回原店铺评价页再翻译。");
    const { source, text } = resolveText();
    if (!text.trim() || shopKey(source) !== shopKey(initial.source)) throw new Error("正文为空或店铺已变化。");
    const result = await this.native.request("translate_preview", { text, sourceLanguage });
    const resultTab = await this.browser.tabs.get(context.tabId);
    if (!await this.checkReadSource(taskId) || shopKey(await this.shopAt(resultTab)) !== shopKey(source))
      throw new Error("店铺已变化，请返回原评价页。");
    const latest = resolveText();
    if (latest.text !== text || shopKey(latest.source) !== shopKey(source))
      throw new Error("正文或店铺已变化，请重新翻译。");
    return result;
  }

  saveKey(context, payload) {
    return this.enqueue(async () => {
      this.require(context.id, context.taskId, context.bindingRevision);
      if (this.runners.values().some(runner => runner.state.mode === "llm" && isActive(runner.state))) {
        throw new Error("请先暂停本浏览器环境中的生成任务，再更新 API Key。");
      }
      await this.native.request("credentials", payload);
      return { component: await this.checkComponent() };
    });
  }

  componentDisconnected(error) {
    this.component = { status: "unavailable", message: error.message };
    const active = [...this.runners.values()].filter(runner => runner.state.mode === "llm" && !runner.state.publishOnly && isActive(runner.state));
    return this.pauseRunners(active, error.code === "COST_STORAGE_FAILED" ? error.message : "本机组件已断开，任务已暂停；点击继续时将自动连接。");
  }

  pauseRunners(runners, reason) {
    // Invalidate every call immediately, before waiting for queued writes.
    for (const runner of runners) {
      if (this.updating) runner.assistance?.controller.abort();
      runner.cancelTick();
    }
    return this.enqueue(async () => {
      for (const runner of runners) await runner.command("PAUSE", { reason });
      if (!this.restoring) this.broadcastAll();
    });
  }

  products(context, action, payload = {}, expectedShop) {
    if (action === "CANCEL_LINK_SCAN") {
      this.require(context.id, context.taskId, context.bindingRevision);
      if (typeof payload.id === "string") this.cancelProductLinkScan(context.id, payload.id);
      return Promise.resolve({});
    }
    if (this.updating && !["LIST", "EXPORT"].includes(action)) throw new Error("正在更新，资料暂时只读。");
    if (action === "SCAN_LINKS") return this.scanProductLinks(context, payload);
    return this.enqueue(async () => {
      const current = this.require(context.id, context.taskId, context.bindingRevision);
      const previous = this.catalogSource(current);
      const source = this.runner(context.taskId).state.reviewSource || await readShopSource(context, { browser: this.browser });
      if (expectedShop && (shopKey(source) !== expectedShop ||
          (this.runner(context.taskId).state.reviewSource && !payload.manualReviewId &&
           shopKey(await readShopSource(context, { browser: this.browser })) !== expectedShop))) {
        throw new Error("店铺身份已变化，已停止读写商品资料。");
      }
      this.require(context.id, context.taskId, context.bindingRevision);
      if (payload.manualReviewId) {
        this.requireShopAvailable(current);
        const review = this.runner(context.taskId).getReview(payload.manualReviewId);
        const tab = await this.browser.tabs.get(current.tabId);
        if (review.status !== "manual" || !await this.checkReadSource(context.taskId) ||
            shopKey(review.source) !== shopKey(source) || shopKey(await this.shopAt(tab)) !== shopKey(source))
          throw new Error("评价或店铺已变化，请重新打开。");
        this.require(context.id, context.taskId, context.bindingRevision);
      }
      if (previous && catalogKey(previous) !== catalogKey(source)) {
        if (action !== "LIST") throw new Error("当前店铺已变化，请刷新资料后重新操作。");
        await this.saveDraft(context.id, context.taskId, context.bindingRevision, "productDraft", {});
      }
      current.catalogSource = source;
      await this.saveBindings();
      const locked = this.catalogLocked(source);
      const manualEdit = action === "SAVE" && Boolean(payload.manualReviewId);
      if (action !== "LIST" && !manualEdit && locked) throw new Error("当前店铺任务正在运行，请先暂停后修改资料。");
      if (action === "EXPORT") return { backup: await this.catalog.backup(source) };
      let catalog;
      if (action === "LIST") catalog = await this.catalog.read(source);
      else if (action === "IMPORT_BACKUP") catalog = await this.catalog.restore(source, payload);
      else if (manualEdit) {
        const runner = this.runner(current.taskId);
        const target = runner.getReview(payload.manualReviewId).platformReview?.product;
        if (!target) throw new Error("请先核对当前评价的商品。");
        if (!target.productId || !payload.productIds?.includes(target.productId)) {
          const existing = findProduct((await this.catalog.read(source)).products, target);
          if (!existing || existing.id !== payload.id) throw new Error("所选档案与当前评价的商品不匹配。");
        }
        this.require(context.id, context.taskId, context.bindingRevision);
        runner.catalogWrite = this.catalog.edit(source, action, payload);
        try {
          catalog = await runner.catalogWrite;
          if (isActive(runner.state)) runner.productSnapshot = catalog.products;
        } finally { delete runner.catalogWrite; }
      } else catalog = await this.catalog.edit(source, action, payload);
      this.broadcastWindow(context.windowId, source);
      return { ...catalog, locked };
    });
  }

  catalogChanged(changes) {
    if ([...this.runners.values()].some(r => r.catalogWrite && changes[catalogKey(r.state.reviewSource)]))
      return this.enqueue(() => this.catalogChanged(changes));
    const affected = [...this.runners.values()].filter(runner => {
      const source = runner.state.reviewSource, change = source && changes[catalogKey(source)];
      if (!change || !isActive(runner.state)) return false;
      try {
        const products = (change.newValue?.products || []).map(productDocument), selected = categoryIds(change.newValue?.categoryIds);
        return JSON.stringify(products) !== JSON.stringify(runner.productSnapshot || []) || JSON.stringify(selected) !== JSON.stringify(runner.categorySnapshot || []);
      } catch { return true; } // Invalid restored material must also stop active work.
    });
    return this.pauseRunners(affected, "店铺资料已从环境同步更新，请确认资料后继续任务。");
  }

  async cleanupRecords() {
    const working = new Set([...this.runners].filter(([, runner]) => runner.work).map(([id]) => id));
    const expired = new Set(await this.store.cleanup(Date.now(), working));
    for (const id of expired) {
      this.runners.get(id)?.cancelTick();
      this.runners.delete(id); this.records.delete(id);
    }
    if (expired.size) for (const context of [...this.contexts.values()]) {
      for (const [url, id] of Object.entries(context.preparations || {})) {
        if (expired.has(id)) delete context.preparations[url];
      }
      if (!expired.has(context.taskId)) continue;
      const tab = await this.browser.tabs.get(context.tabId).catch(() => null);
      if (!context.occupied && tab && tab.windowId === context.windowId) await this.selectPage(context, tab);
      else this.contexts.delete(context.id);
      await this.onWindowChange(context.windowId);
    }
    if (expired.size) { await this.saveBindings(); this.broadcastAll(); }
    for (const record of this.records.values()) {
      const saved = this.store.getRecord(record.id);
      if (record.draftUpdatedAt && saved && !saved.draftUpdatedAt) {
        record.draft = {}; record.productDraft = {}; delete record.draftUpdatedAt;
      }
    }
  }

  async wake() {
    await this.enqueue(() => this.cleanupRecords());
    await this.costs.cleanup(this.records.keys());
    await Promise.all([...this.runners.entries()].map(async ([id, runner]) => {
      if (!isActive(runner.state)) {
        await runner.syncRun().catch(() => {});
        return;
      }
      if (runner.state.mode === "llm" && !runner.state.publishOnly) {
        try { await this.native.request("heartbeat", { taskId: id, generation: runner.generation }); }
        catch (error) {
          await runner.command("PAUSE", { reason: error.message }).catch(() => {});
          return;
        }
      }
      if (runner.state.status === "running") await runner.tick();
    }));
  }
}
