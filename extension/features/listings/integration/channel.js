import { actions } from "../adapters/capabilities.js";
import { makeTask } from "../tasks/model.js";

// No connection is opened by the extension. A future native transport will
// implement this interface after independent company and shop authorization.
export const methods = ["listTasks", "getTask", "claimTask", "getAsset", "saveRevision",
  "reportProgress", "reportResult", "uploadChanges"];
const only = (source, fields) => Object.fromEntries(fields.filter(k => Object.hasOwn(source, k)).map(k => [k, source[k]]));
const sku = s => only(s, ["id", "skuId", "seller", "name", "stock", "price", "currency", "weight", "height", "width", "length"]);
function product(row) {
  return { ...only(row, ["id", "localId", "title", "category", "description", "brand", "sale", "status"]),
    logistics: only(row.logistics || {}, ["weight", "height", "width", "length"]),
    attributes: typeof row.attributes === "string" ? row.attributes : undefined,
    images: (row.images || []).map(m => only(m, ["id", "name", "type", "size"])), skus: (row.skus || []).map(sku) };
}
export function report(task) {
  return { type: task.type, id: task.id, action: task.action, sourceId: task.sourceId, revision: task.sourceRevision,
    status: task.state, confirmationId: task.confirmation?.id,
    results: task.items.map(i => ({ id: i.id, state: i.state, product: i.draft ? product(i.draft) : undefined,
      receipt: i.result ? only(i.result, ["id", "status", "verifiedAt"]) : undefined,
      changes: i.changes.map(c => ({ field: c.field, skuId: c.sku?.skuId,
        value: c.field === "images" ? c.after.map(image => image.id || null) : c.after })) })) };
}
export function channel({ key, enterprise, send }) {
  if (!enterprise || enterprise === "local" || !key || typeof send !== "function") throw Error("商品任务通道尚未授权");
  const call = async (method, payload) => {
    const result = await send({ method, enterprise, key, payload });
    if (result?.enterprise !== enterprise || result?.key !== key) throw Error("商品任务回执身份不符");
    return result.data;
  };
  const checked = task => {
    if (task.key !== key || task.type !== "ListingTaskV1" || !Object.hasOwn(actions, task.action)) throw Error("无效的本店商品任务");
    return task;
  };
  return {
    listTasks: () => call("listTasks", {}),
    getTask: async id => {
      const task = checked(await call("getTask", { id }));
      if (id !== task.id || !Array.isArray(task.rows)) throw Error("任务编号或数据无效");
      return { id, action: task.action, rows: task.rows.map(product), revision: task.revision, key };
    },
    claimTask: id => call("claimTask", { id }),
    getAsset: (id, offset = 0) => call("getAsset", { id, offset, limit: 384 * 1024 }),
    revise(original, { rows, rule, templates }) {
      if (original.key !== key) throw Error("原始任务店铺不符");
      return { ...makeTask({ key, rows, rule, action: original.action, templates, original, source: "platform" }),
        sourceId: original.id, sourceRevision: original.revision };
    },
    saveRevision: task => call("saveRevision", report(checked(task))),
    reportProgress: task => call("reportProgress", { id: checked(task).id, state: task.state, done: task.items.filter(i => i.state === "done").length }),
    reportResult: task => call("reportResult", report(checked(task))),
    uploadChanges: rows => call("uploadChanges", rows.map(r => {
      if (r.shop !== key) throw Error("商品变化不属于本店");
      return product(r);
    })),
  };
}
