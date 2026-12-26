import { recheckTask } from "../../features/listings/tasks/recheck.js";
import { enrich } from "../../features/listings/reader/enrich.js";
import { locate, findProduct, ownedReader } from "../../features/listings/reader/navigate.js";
import { listingDB } from "../../storage/listings.js";
import { storeContext, code } from "../../core/context/store-context.js";
import { readTab, workTab, waitUntil, scanAll } from "../../features/listings/reader/scan.js";
import { ingest, loadListings, linked } from "../../features/listings/reader/repository.js";
import { requireRelease } from "../../features/listings/adapters/capabilities.js";
import { createDriver } from "../../features/listings/adapters/driver.js";
import { startTask } from "../../features/listings/tasks/queue.js";

export class ListingService {
  constructor(coordinator) {
    this.coordinator = coordinator;
    this.jobs = new Map();
    this.pages = new Map();
    coordinator.listingBusy = (windowId, key) => [...this.jobs.values()].some(job =>
      job.write && (job.windowId === windowId || job.key === key));
  }
  async run(identity, { key, action, payload = {} }) {
    const c = this.coordinator;
    if (!key || c.updating) throw Error("请重新核实当前店铺");
    const verify = async () => {
      c.require(identity.id, identity.taskId, identity.bindingRevision);
      const ctx = await storeContext(identity, key);
      if (c.updating) throw Error("正在更新，商品操作暂停");
      return ctx;
    };
    const ctx = await verify(), { shop, tab, kind } = ctx;
    const db = listingDB(shop);
    const job = this.jobs.get(key);
    if (action === "state") return { running: job?.id || "" };
    if (action === "stop" || action === "pause") {
      if (!job || job.id !== payload.id) throw Error("任务已结束");
      job.stop = action === "stop" ? "cancel" : "pause";
      return {};
    }
    const profiles = (await c.catalog.read(shop)).products;
    if (action === "checked") {
      if (kind !== "listings") throw Error("请在管理商品列表导入后台已选");
      const data = await readTab(tab.id, shop);
      await verify();
      if (data.kind !== "list" || !data.checkedIds?.length) throw Error("当前可见行中未识别到已勾选的商品");
      const { rows, ...page } = data;
      await ingest(db, rows, profiles, { tabId: tab.id, page });
      return { ids: data.checkedIds };
    }
    if (action === "observe") {
      const at = Date.now();
      let data;
      if (["listings", "listingEdit", "listingStock", "listingCreate"].includes(kind)) {
        data = await readTab(tab.id, shop);
        await verify();
        // The foreground editor can contain unsaved operator changes. Only an
        // independent read of the same product may update the verified snapshot.
        if (data.kind === "edit") data = { kind: data.kind, editing: data.rows[0].id, rows: [] };
      }
      const signature = JSON.stringify([key, data, profiles.map(p => [p.id, p.version])]);
      const old = this.pages.get(tab.id);
      if (!payload.force && old?.signature === signature && at - old.at < 60000) return { unchanged: true };
      if (data) {
        const { rows, template, ...page } = data;
        if (template?.category && template.fields.length) await db.put("listing_sync_state", ["template", template.category], { ...template, at });
        const previous = await db.get("listing_sync_state", "scan");
        await ingest(db, rows, profiles, { tabId: tab.id, at, page, incremental: previous?.state === "完成" });
      }
      this.pages.set(tab.id, { signature, at });
      if (this.pages.size > 12) this.pages.delete(this.pages.keys().next().value);
      const saved = await db.all("listings");
      const pending = saved.filter(({ value: v }) => {
        const link = linked(profiles, v.id);
        return v.catalog !== link.catalog || link.profileId !== v.profileId || JSON.stringify(v.aliases) !== JSON.stringify(link.aliases) ||
          (v.follow === "跟进中" && v.due && v.due <= Date.now());
      });
      if (pending.length) await ingest(db, pending, profiles, { local: { patch: {} } });
      return { updated: true };
    }
    if (action === "follow") {
      const patch = {};
      if (typeof payload.note === "string") patch.note = payload.note.trim().slice(0, 4000) || "暂无";
      if (["跟进中", "已完成", "未跟进"].includes(payload.follow)) {
        patch.follow = payload.follow;
        patch.due = payload.follow === "跟进中" && Number.isSafeInteger(payload.due) ? payload.due : null;
      }
      await ingest(db, [{ id: payload.id }], profiles, { local: { version: payload.version, patch } });
      return {};
    }
    if (action === "load") return { data: await loadListings(db, tab.id), profiles, running: job?.id || "" };
    const free = () => {
      const owner = c.shopOwner(shop);
      if (c.owner(tab.windowId) || (owner && c.usesTask(owner)) || c.catalogLocked(shop)) throw Error("评价任务占用中，请稍后继续商品任务");
    };
    const guard = async () => { await verify(); free(); };
    free();
    const write = ["confirm", "resume"].includes(action);
    if (this.jobs.has(key) || [...this.jobs.values()].some(active => active.windowId === tab.windowId) || c.listingBusy(tab.windowId, key)) throw Error("本店或本窗口已有商品任务运行中");
    const lock = { key, windowId: tab.windowId, write, id: write || action === "recheck" ? payload.id : action === "enrich" ? "enrich" : "scan" };
    this.jobs.set(key, lock);
    try {
      if (action === "refreshStatus") {
        for (const id of new Set(payload.ids)) {
          await guard();
          const work = await workTab(ctx, "/product/manage");
          try {
            const row = await findProduct(ownedReader(ctx, work, "/product/manage", guard), id);
            await guard();
            await ingest(db, [row], profiles);
          } finally { await work.close(); }
        }
        return {};
      }
      if (action === "locate") return await locate(ctx, db, payload, guard);
      if (action === "enrich") return await enrich({ ctx, db, profiles, payload, guard, stopped: () => !!lock.stop });
      if (action === "detail" && code(payload.id)) {
        const path = "/product/edit/" + payload.id;
        const work = await workTab(ctx, path);
        try {
          let last, since;
          const result = await waitUntil(async () => {
            const current = await chrome.tabs.get(work.id);
            if (current.active || current.windowId !== tab.windowId) throw Error("工作页已被接管，暂停读取");
            const data = await readTab(work.id, shop, { path });
            const row = data.rows[0];
            if (!row?.category || !row.skus?.length) return false;
            const signature = JSON.stringify([row.title, row.skus, row.description, row.images, row.attributes, row.logistics]);
            if (signature !== last) { last = signature; since = Date.now(); return false; }
            return Date.now() - since >= (row.images && row.description && row.attributes ? 720 : 2400) && data;
          });
          await guard();
          if (result.rows[0]?.id !== payload.id) throw Error("商品详情身份不符");
          await ingest(db, result.rows, profiles);
          const template = result.template;
          if (template?.category && template.fields.length) await db.put("listing_sync_state", ["template", template.category], { ...template, at: Date.now() });
        } finally { await work.close(); }
      } else if (action === "scan") {
        await scanAll({ ctx, db, profiles, verify: guard, resume: payload.resume, stopped: () => !!lock.stop });
      } else if (write || action === "recheck") {
        const task = await db.get("listing_tasks", payload.id);
        if (!task || task.key !== key || task.sequence !== payload.sequence) throw Error("预览已变化，请重新核实");
        if (write) requireRelease(shop, task.action, task);
        const adapter = createDriver(ctx, db, guard, row => ingest(db, [row], profiles), chrome, task);
        if (action === "recheck") {
          await recheckTask(db, task, adapter, guard, payload.receipts);
          return {};
        }
        await startTask(db, task, action === "confirm", { adapter, control: () => lock.stop, check: guard });
      } else throw Error("不支持该商品操作");
      return {};
    } finally { this.jobs.delete(key); }
  }
}
