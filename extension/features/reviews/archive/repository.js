import { mergeReview, current } from "./record.js";
import { timestamp } from "../../../core/context/store-context.js";
import { applyAction } from "./actions.js";
import { request, transaction } from "../../../storage/database.js";

const range = (key, after = "") => IDBKeyRange.bound([key, after], [key, []], true, true);
const stores = ["reviews", "sync_state", "sync_outbox"];
export const readMeta = (key) => transaction(["sync_state"], false, async (s) => (await request(s.get(key))) || {});
export const updateMeta = (key, fn) =>
  transaction(["sync_state"], true, async (s) => {
    const meta = fn((await request(s.get(key))) || {});
    s.put(meta, key);
    return meta;
  });
export const allMeta = () => transaction(["sync_state"], false, (s) => request(s.getAll()));
export const pageRows = (key, after = "", count = 100) =>
  transaction(["reviews"], false, (s) => request(s.getAll(range(key, after), count)));
export const updatedRows = (key, since) =>
  transaction(["reviews"], false, (s) => request(s.index("updates").getAll(range(key, since), 100)));
export const countPending = (key) => transaction(["sync_outbox"], false, (s) => request(s.count(range(key))));
export const getRow = (key, id) => transaction(["reviews"], false, (s) => request(s.get([key, id])));
async function orderRef(reviews, row) {
  if (!row.order?.id || row.order.conflict || row.order.ref) return;
  const other = await request(reviews.index("byOrder").get([row.scope, row.order.id]));
  row.order.ref = other?.order?.ref || crypto.randomUUID();
}
function enqueue(queue, row, pair) {
  queue.put({
    scope: row.scope,
    id: row.id,
    revision: row.revision,
    enterprise: pair.enterprise,
    eventId: crypto.randomUUID(),
  });
}
export async function setPair(key, pair) {
  return transaction(stores, true, async (reviews, state, queue) => {
    const meta = await request(state.get(key));
    if (!meta?.shop || (pair && (!meta.enabled || (meta.enterprise && meta.enterprise !== pair.enterprise)))) {
      throw Error("此环境已绑定其他企业，请核实授权");
    }
    if (pair && !meta.pair) {
      for (const row of await request(reviews.getAll(range(key)))) enqueue(queue, row, pair);
      meta.enterprise = pair.enterprise;
    }
    meta.pair = pair;
    if (!pair) queue.delete(range(key));
    delete meta.uploadError;
    state.put(meta, key);
  });
}
export const pending = (key, after = "") =>
  transaction(stores, false, async (reviews, state, queue) => {
    const meta = await request(state.get(key));
    if (!meta?.enabled || !meta.pair) return;
    const [item] = await request(queue.getAll(range(key, after), 1));
    if (item && item.enterprise === meta.pair.enterprise) {
      return { item, row: await request(reviews.get([key, item.id])), shop: meta.shop };
    }
  });
export function acknowledge(key, item) {
  return transaction(["sync_state", "sync_outbox"], true, async (state, queue) => {
    const current = await request(queue.get([key, item.id]));
    if (!current || current.eventId !== item.eventId) return;
    queue.delete([key, item.id]);
    const meta = await request(state.get(key));
    meta.lastAck = Date.now();
    delete meta.uploadError;
    state.put(meta, key);
  });
}

// A late receipt can only remove its own outbox revision. Newer versions always retain
// the complete buyer history, even when multiple updates coalesce while offline.
export async function mutate(key, id, fn, { local = false } = {}) {
  return transaction(stores, true, async (reviews, state, queue) => {
    const meta = await request(state.get(key));
    if (!meta?.enabled) throw Error("本店评价档案未启用");
    const previous = await request(reviews.get([key, id]));
    const next = fn(previous, meta);
    if (!next || next === previous) return false;
    next.scope = key;
    await orderRef(reviews, next);
    next.revision = (previous?.revision || 0) + (local ? 0 : 1);
    next.sequence = meta.sequence = (meta.sequence || 0) + 1;
    state.put(meta, key);
    reviews.put(next);
    if (!local && meta.pair) enqueue(queue, next, meta.pair);
    return true;
  });
}

export async function ingest(key, items, { baseline = false, now = Date.now(), job, loadedAt } = {}) {
  return transaction(stores, true, async (reviews, state, queue) => {
    const meta = await request(state.get(key));
    if (!meta?.enabled || (job && (job.id !== meta.job?.id || meta.job.status !== "running"))) return 0;
    let changed = 0,
      dirty = false;
    for (const data of items) {
      const old = await request(reviews.get([key, data.reviewId]));
      // The operator may still be looking at an older page after a background
      // scan. Do not turn that snapshot into a fictitious second edit.
      if (
        old &&
        loadedAt &&
        current(old).at > loadedAt &&
        !(timestamp(data.modifiedAt) > (current(old).modified || current(old).at))
      )
        continue;
      const row = mergeReview(old, data, { baseline: baseline || !meta.baseline, now, shop: meta.shop });
      if (!row || row === old) continue;
      const local =
        old &&
        old.versions.length === row.versions.length &&
        JSON.stringify([old.product, old.order, old.reply, old.created, old.rating, old.versions.at(-1).modified]) ===
          JSON.stringify([row.product, row.order, row.reply, row.created, row.rating, row.versions.at(-1).modified]);
      row.scope = key;
      await orderRef(reviews, row);
      row.revision = (old?.revision || 0) + (local ? 0 : 1);
      row.sequence = meta.sequence = (meta.sequence || 0) + 1;
      dirty = true;
      reviews.put(row);
      if (!local) {
        changed++;
        if (meta.pair) enqueue(queue, row, meta.pair);
      }
    }
    if (job) meta.job = job;
    if (job || dirty) state.put(meta, key);
    return changed;
  });
}

export async function batchAction(key, selected, action) {
  const result = { changed: 0, skipped: 0, conflicts: [], failed: [] };
  for (const { id, revision } of selected) {
    try {
      let conflict = false;
      const updated = await mutate(key, id, (row) => {
        if (!row || row.revision !== revision) {
          conflict = true;
          return row;
        }
        return applyAction(row, action);
      });
      if (conflict) result.conflicts.push(id);
      else if (updated) result.changed++;
      else result.skipped++;
    } catch (error) {
      result.failed.push({ id, revision, error: error.message });
    }
  }
  return result;
}
