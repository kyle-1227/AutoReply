import { validPin } from "../navigation/routes.js";
import { shopKey } from "../../core/store/identity.js";
import { pageKind, storeContext, day } from "../../core/context/store-context.js";
import { taskReply } from "../../features/reviews/archive/record.js";
import { inspectTab } from "../../features/reviews/archive/page.js";
import { navigateOrder } from "../../features/orders/navigation.js";
import { orderTarget, readOrderFacts } from "../../features/orders/link.js";
import {
  allMeta,
  readMeta,
  updateMeta,
  ingest,
  getRow,
  batchAction,
  setPair,
  countPending,
  pageRows,
  updatedRows,
} from "../../storage/archive.js";
import { History, makeJob } from "../../features/reviews/archive/history.js";
import { Translations } from "../../features/reviews/archive/translation-queue.js";
import { flush } from "../../sync/upload.js";

export class Operations {
  constructor(coordinator) {
    this.coordinator = coordinator;
    this.notify = (key) => chrome.runtime.sendMessage({ type: "ARCHIVE_CHANGED", key }).catch(() => {});
    this.history = new History(this.notify);
    this.translator = new Translations(coordinator.native, this.notify);
    this.previous = new Map();
    this.enabled = new Set();
    this.observations = new Map();
    coordinator.archiveEnabled = async (shop) => {
      const key = shopKey(shop);
      if (!(await readMeta(key).catch(() => null))?.enabled) return false;
      this.enabled.add(key);
      return true;
    };
    coordinator.onArchiveBatch = async (shop, items) => {
      const key = shopKey(shop);
      try {
        if (await ingest(key, items)) this.notify(key);
      } catch (e) {
        console.warn("评价存档失败", e.name);
      }
    };
    coordinator.onArchiveTask = (state) => {
      if (!state.reviewSource || state.mode !== "llm") return;
      if (!this.enabled.has(shopKey(state.reviewSource))) return;
      const key = shopKey(state.reviewSource),
        changes = [];
      const previous = this.previous.get(key) || new Map(),
        next = new Map();
      for (const review of state.reviews) {
        const update = taskReply(review);
        if (!update) continue;
        const signature = JSON.stringify(update);
        next.set(update.reviewId, signature);
        if (previous.get(update.reviewId) === signature) continue;
        changes.push(update);
      }
      this.previous.set(key, next);
      if (changes.length) void coordinator.onArchiveBatch(state.reviewSource, changes);
    };
  }
  async entered(tab) {
    if (!globalThis.indexedDB || pageKind(tab.url) !== "rating" || this.history.workerTabs.has(tab.id)) return;
    const ctx = await storeContext({ tabId: tab.id, windowId: tab.windowId });
    const { key } = ctx;
    const m = await readMeta(key);
    if (!m.enabled) return;
    this.enabled.add(key);
    if (m.job?.status === "running") {
      if (!this.history.running.has(key)) await this.history.start(ctx, { kind: "resume" });
      return;
    }
    if (!m.baseline) return;
    if (m.daily !== day() && m.job?.status !== "paused") await this.history.start(ctx, { kind: "daily" });
    await this.observe(ctx);
  }
  async observe({ key, shop, tab }) {
    const batch = await inspectTab(tab, shop);
    if (!batch.data?.length) return;
    await storeContext({ tabId: tab.id, windowId: tab.windowId }, key);
    const prev = this.observations.get(tab.id);
    const changed = [],
      snapshot = [];
    const signatures = new Map();
    for (const item of batch.data) {
      const signature = JSON.stringify([
        item.text,
        item.extra,
        item.rating,
        item.modifiedAt,
        item.attachments?.map((a) => [a.kind, new URL(a.url).pathname]),
      ]);
      const old = prev?.key === key && prev.loadedAt === batch.loadedAt && prev.signatures.get(item.reviewId);
      signatures.set(item.reviewId, signature);
      (old && old !== signature ? changed : snapshot).push(item);
    }
    this.observations.set(tab.id, { key, signatures, loadedAt: batch.loadedAt, listUrl: batch.orderList });
    if (batch.orderList && (prev?.key !== key || prev.listUrl !== batch.orderList))
      await updateMeta(key, (m) => ({ ...m, listUrl: batch.orderList }));
    const total =
      (snapshot.length ? await ingest(key, snapshot, { loadedAt: batch.loadedAt }) : 0) +
      (changed.length ? await ingest(key, changed) : 0);
    if (total) this.notify(key);
  }
  async wake() {
    if (!globalThis.indexedDB || this.coordinator.updating) return;
    const stores = await allMeta();
    if (!stores.some((m) => m.enabled)) return;
    for (const m of stores) {
      if (!m.enabled) continue;
      const key = shopKey(m.shop);
      this.enabled.add(key);
      if (m.translation?.status === "running") this.translator.pump(key);
      if (m.pair && (await countPending(key))) void flush(key, this.coordinator.native).then(() => this.notify(key));
    }
    for (const tab of await chrome.tabs.query({ active: true }))
      if (pageKind(tab.url) === "rating") await this.entered(tab).catch(() => {});
  }
  async run(identity, { action, key: expected, payload: p = {} }) {
    if (this.coordinator.updating) throw Error("组件正在更新，请稍后重试");
    if (action !== "open" && !expected) throw Error("店铺上下文已失效");
    const ctx = await storeContext(identity, expected);
    const { key, shop, kind, tab } = ctx;
    const m = await readMeta(key);
    if (m.enabled) this.enabled.add(key);
    const native = this.coordinator.native;
    const order = orderTarget(tab.url, shop);
    const owner = this.coordinator.owner(tab.windowId);
    const backKey = "autoreply.back." + tab.id;
    const readOnly = !!owner && owner.tabId !== tab.id;
    if (readOnly) {
      const source = this.coordinator.catalogSource(owner);
      if (kind !== "order" || !source || shopKey(source) !== key) throw Error("请返回正在运行任务的店铺和评价页");
      if (!["open", "load", "rows", "back"].includes(action)) throw Error("原任务正在运行，请返回评分页操作");
    }
    let session = (await chrome.storage.session.get(backKey))[backKey];
    if (session && (session.key !== key || kind !== "order" || (order?.id && session.orderId !== order.id))) {
      await chrome.storage.session.remove(backKey);
      session = null;
      if (action !== "open") throw Error("当前店铺或订单与原评价不符，请返回原页");
    }
    if (action === "open") {
      if (m.enabled && kind === "rating") void this.entered(tab).catch(() => {});
      return {
        key,
        shop,
        kind,
        order: order?.id || "",
        returnable: !!session,
        readOnly,
        enabled: !!m.enabled,
        pin: m.pin,
      };
    }
    if (action === "enable") {
      if (kind !== "rating") throw Error("请先打开商品评分页并确认当前店铺");
      makeJob({ kind: "history", from: p.from, to: p.to });
      this.previous.delete(key);
      await updateMeta(key, (prev) => ({ ...prev, enabled: true, shop }));
      this.enabled.add(key);
      await this.history.start(ctx, { kind: "history", from: p.from, to: p.to });
      return {};
    }
    if (action === "pin") {
      if (!validPin(p.pin)) throw Error("无法固定此功能");
      await updateMeta(key, prev => ({ ...prev, shop, pin: p.pin }));
      return {};
    }
    if (!m.enabled) throw Error("请先启用本店评价档案");
    if (action === "load") {
      if (m.job) delete m.job.seen;
      const catalog = await this.coordinator.catalog.read(shop);
      let facts = null;
      if (order?.id) {
        const data = await chrome.scripting
          .executeScript({ target: { tabId: tab.id }, func: readOrderFacts, args: [shop, order.id, tab.url] })
          .catch(() => []);
        facts = data[0]?.result || null;
      }
      return {
        meta: m,
        count: await countPending(key),
        facts,
        products: catalog.products.map(({ name, aliases, productIds }) => ({ name, aliases, productIds })),
      };
    }
    if (action === "rows")
      return {
        rows: Number.isSafeInteger(p.since) ? await updatedRows(key, p.since) : await pageRows(key, p.after || ""),
      };
    if (action === "back" || action === "order")
      return navigateOrder({ identity, action, session, key, tab, shop, kind, meta: m, payload: p });
    if (action === "prefs") {
      await updateMeta(key, (prev) => ({ ...prev, prefs: p.prefs }));
    } else if (action === "pauseScan") await this.history.pause(key);
    else if (action === "scan") {
      await this.history.start(ctx, p);
    } else if (action === "pair") {
      const health = await native.check();
      if (!health.reviewSyncVersion) throw Error("请更新配套本机组件后连接平台");
      const pair = await native.request("review_pair", { shop });
      await setPair(key, pair);
      void flush(key, native).then(() => this.notify(key));
    } else if (action === "unpair") await setPair(key, null);
    else if (action === "health") {
      if (!m.pair) throw Error("请先配对企业平台");
      const pair = await native.request("review_pair", { shop, enterprise: m.pair.enterprise });
      if (pair.enterprise !== m.pair.enterprise) throw Error("企业授权发生变化");
      return { online: true };
    } else if (action === "send") await flush(key, native);
    else if (action === "batch") {
      if (p.action.type === "link") {
        if (p.selected.length !== 1) throw Error("一次只能核对一条评价");
        delete p.action.url;
        if (kind === "order" && order?.id && order.id !== p.action.id) throw Error("核实编号与当前订单不一致");
        if (order?.id === p.action.id) p.action.url = order.url;
      }
      const result = await batchAction(key, p.selected, p.action);
      this.notify(key);
      return { result };
    } else if (action === "locate") {
      const row = await getRow(key, p.id);
      if (row) await this.history.locate(ctx, row);
    } else if (action === "translate") {
      await this.translator.start(key, p);
    } else if (action === "single") {
      await this.translator.translate(key, p, p.language || "auto", !!p.force);
    } else if (action === "translationControl") {
      await this.translator.control(key, p.command, p.language);
    } else if (action === "disable") {
      this.enabled.delete(key);
      this.previous.delete(key);
      for (const [id, value] of this.observations) if (value.key === key) this.observations.delete(id);
      await this.history.pause(key);
      await updateMeta(key, (prev) => ({ ...prev, enabled: false, pair: null, translation: null, pin: prev.pin?.startsWith("panel:") ? prev.pin : null }));
      await setPair(key, null);
    } else throw Error("不支持的评价操作");
    this.notify(key);
    return {};
  }
}
