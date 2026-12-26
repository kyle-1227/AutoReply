import { cycle, active } from "../workbench/observations.js";
import { mark, remember } from "../../../shared/read-state/versions.js";
import { code } from "../../../core/context/store-context.js";

const stores = ["listings", "listing_skus", "listing_versions", "listing_changes", "listing_issues",
  "listing_read_states", "listing_followups", "listing_sync_state"];
const issueKey = i => [i.key, i.round];
const defined = o => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));

export function linked(profiles, id) {
  const exact = profiles.filter(p => p.productIds.includes(id));
  return { catalog: exact.length === 0 ? "未关联" : exact.length > 1 ? "关联冲突" : exact[0].name,
    profileId: exact.length === 1 ? exact[0].id : "", aliases: exact.length === 1 ? exact[0].aliases : [] };
}

export function mergeReading(previous, row, shop, profiles, at) {
  if (!code(row.id) || row.shop !== shop || (!previous && !row.title)) throw Error("商品缺少可核实的店铺、编号或标题");
  const old = previous || { follow: "未跟进", note: "暂无", status: "待核实", skus: [], complete: false };
  const value = { ...old, ...defined(row), ...linked(profiles, row.id), live: true, skus: old.skus, complete: old.complete };
  if (row.count && !row.detail) value.expectedCount = row.count;
  if (row.status) value.statusChecked = at;
  if (row.revenue || row.views || row.sales) value.metricsChecked = at;
  if (row.detail) value.detailChecked = at;
  if (row.skus?.length) {
    if (new Set(row.skus.map(s => s.id)).size !== row.skus.length || row.skus.some(s => !s.id || typeof s.id !== "string"))
      throw Error("规格编号重复或缺失，需重新核实");
    const merged = row.skus.map(s => {
      let prior = old.skus.find(o => o.id === s.id || (s.skuId && s.skuId === o.skuId));
      if (prior) s = { ...s, id: prior.id };
      if (!prior && s.seller && s.fullSpec && s.name) {
        const matches = other => other.seller === s.seller && other.name === s.name &&
          (!other.warehouse || !s.warehouse || other.warehouse === s.warehouse);
        const found = old.skus.filter(matches);
        if (found.length === 1 && row.skus.filter(matches).length === 1 && (!s.skuId || !found[0].skuId)) {
          prior = found[0];
          // An observation may enrich an existing row; do not change the incident's local key.
          s = { ...s, id: prior.id };
        }
      }
      const next = { ...prior, ...defined(s) };
      if (s.inventoryObserved) {
        next.inventoryProblem = s.inventoryProblem || "";
        for (const field of ["warehouse", "total", "locked"]) if (s[field] == null) delete next[field];
      } else if (s.stock != null && (s.stock !== prior?.stock || s.warehouse && s.warehouse !== prior?.warehouse)) {
        for (const field of ["inventoryProblem", "inventoryObserved", "inventoryChecked", "locked", "total"])
          if (s[field] == null) delete next[field];
      }
      if (s.stock != null && s.basis !== "available") next.inventoryChecked = 0;
      if (s.stock != null) next.stockAt = at;
      if (s.price != null && s.retail) next.priceAt = at;
      if (s.promo == null && row.discount === false) delete next.promo;
      return next;
    });
    const shape = merged.map(s => s.id).sort().join(" · ");
    const lost = old.skus.some(s => !merged.some(m => m.id === s.id));
    const expected = row.detail ? old.expectedCount || old.count : row.count;
    const uncertain = row.complete && (expected > merged.length || lost && (old.pendingShape !== shape || row.detail));
    if (uncertain) {
      value.skus = old.skus;
      value.complete = false;
      value.count = old.count || old.skus.length;
      value.pendingShape = shape;
      return value;
    }
    if (row.complete) delete value.pendingShape;
    value.skus = row.complete ? merged : [...merged, ...old.skus.filter(o => !merged.some(s => s.id === o.id))];
    if (new Set(value.skus.map(s => s.id)).size !== value.skus.length) throw Error("规格对应关系有冲突，需重新核实");
    value.complete = !!row.complete && row.skus.every(s => Number.isSafeInteger(s.stock) && s.stock >= 0);
    if (value.complete) value.stockChecked = at;
    if (row.complete && row.skus.every(s => s.price != null && s.retail)) value.priceChecked = at;
    value.shape = value.skus.map(s => s.id).sort().join(" · ");
    value.skuChecked = at;
  }
  if (row.count && row.count !== value.skus.length) value.complete = false;
  return value;
}
const emptyRead = () => ({ seen: {}, notice: [], prefs: {} });

export async function loadListings(db, tabId) {
  return db.run(stores, false, async tx => {
    const [items, versions, issues, read, page, task, inventory, enrichment] = await Promise.all([
      tx.all("listings"), tx.all("listing_versions"), tx.all("listing_issues"), tx.get("listing_read_states", "ui"),
      tx.get("listing_sync_state", ["page", tabId]), tx.get("listing_sync_state", "scan"), tx.get("listing_sync_state", "inventory"), tx.get("listing_sync_state", "enrich")]);
    const index = new Map(items.map(item => [item.id, Object.assign(item, { history: [] })]));
    for (const event of versions) index.get(event.value.id)?.history.push(event);
    for (const item of items) item.history.sort((a, b) => a.version - b.version);
    return { shop: db.key, items, issues, ...read || emptyRead(), page, inventory, enrichment, time: Date.now(), sync: { state: "未接入", queue: [] },
      pageState: page?.problem || (!page ? "尚未读取当前页" : ""), pageCheck: page?.at,
      task: task || { state: "未补读" } };
  });
}

// A page, its observations, incident transitions and the scan checkpoint commit together.
export function ingest(db, rows, profiles, options = {}) {
  return db.run([...stores, "listing_tasks", "listing_task_items", "listing_results"], true, async tx => {
    const { tabId, page, scan, local, at = Date.now() } = options;
    if (page) {
      const prior = await tx.get("listing_sync_state", ["page", tabId]);
      if (prior?.at > at) return;
      tx.put("listing_sync_state", ["page", tabId], { ...page, at, ids: page.editing ? [page.editing] : rows.map(r => r.id) });
      if (page.inventory?.length) {
        const priorStock = await tx.get("listing_sync_state", "inventory");
        if (!priorStock || at >= priorStock.at) {
          tx.put("listing_sync_state", "inventory", { rows: page.inventory, at });
          for (const sku of page.inventory) tx.put("listing_skus", ["inventory", sku.skuId, sku.warehouse || ""], { ...sku, at });
        }
      }
    }
    if (scan) tx.put("listing_sync_state", "scan", scan);
    const data = { shop: db.key, items: [], issues: await tx.all("listing_issues"),
      ...await tx.get("listing_read_states", "ui") || emptyRead(), time: at };
    const touched = new Set(), statuses = new Map();
    for (const raw of rows) {
      const previous = await tx.get("listings", raw.id);
      if (previous?.observedAt >= at) continue;
      const item = { id: raw.id, ...previous, history: [] };
      const before = item.value;
      if (local && (!before || (local.version && local.version !== item.version))) throw Error("商品已更新，请返回重看");
      const row = local ? { ...before, ...local.patch, ...linked(profiles, raw.id) } : mergeReading(before, raw, db.key, profiles, at);
      data.items.push(item);
      const initial = !options.incremental && (!before || (!before.stockChecked && raw.skus?.length > 0 && !before.skus.length));
      cycle(data, [row], { at, source: local ? "运营" : "店铺", initial, eventTime: raw.eventTime || null });
      if (initial) remember(data.seen, raw.id, item.version);
      touched.add(item.id);
      if (!local && raw.status && !raw.detail) statuses.set(item.id, raw.status);
      const { history, ...current } = item;
      tx.put("listings", item.id, current);
      for (const sku of before?.skus || []) {
        if (!row.skus.some(s => s.id === sku.id)) tx.remove("listing_skus", [item.id, sku.id]);
      }
      for (const s of row.skus) tx.put("listing_skus", [row.id, s.id], { productId: row.id, ...s });
      for (const event of history) {
        tx.put("listing_versions", [row.id, event.version], event);
        tx.put("listing_changes", [row.id, event.version], { id: row.id, ...event, value: undefined });
        if (local) tx.put("listing_followups", [row.id, event.version], { id: row.id, at, patch: local.patch });
      }
    }
    for (const issue of data.issues) if (touched.has(issue.id)) tx.put("listing_issues", issueKey(issue), issue);
    if (statuses.size) {
      for (const task of await tx.all("listing_tasks")) {
        if (!["submit", "draft", "list"].includes(task.action) || task.state === "running") continue;
        for (const i of task.items) {
          const status = statuses.get(i.result?.id);
          if (!status || i.state !== "done" || status === (i.latest?.status || i.result.status) ||
              at <= (i.latest?.at || i.result.verifiedAt)) continue;
          // Preserve the original submission receipt even after the review outcome changes.
          i.latest = { status, at };
          task.sequence++;
          task.updated = at;
          tx.put("listing_tasks", task.id, task);
          tx.put("listing_task_items", [task.id, i.id], { ...i, taskId: task.id });
          tx.put("listing_results", [task.id, i.id, task.sequence], { taskId: task.id, itemId: i.id, at, status });
        }
      }
    }
    const { seen, notice, prefs, reveal } = data;
    tx.put("listing_read_states", "ui", { seen, notice, prefs, reveal });
  });
}

export function readState(db, { refs, unread, seen, prefs, dismiss }) {
  return db.run(["listing_read_states", "listing_issues"], true, async tx => {
    const ui = await tx.get("listing_read_states", "ui") || emptyRead();
    if (refs) {
      const issues = await tx.all("listing_issues");
      mark(issues, refs, !!unread);
      for (const i of active({ issues })) if (refs.some(r => r.key === i.key)) tx.put("listing_issues", issueKey(i), i);
    }
    if (seen) remember(ui.seen, ...seen);
    if (prefs) Object.assign(ui, { prefs, reveal: false });
    if (dismiss) ui.notice = ui.notice.filter(i => !dismiss.some(d => d.key === i.key && i.revision === d.revision));
    tx.put("listing_read_states", "ui", ui);
  });
}
