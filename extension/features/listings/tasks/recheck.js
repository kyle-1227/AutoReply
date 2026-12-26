import { code } from "../../../core/context/store-context.js";
import { publishing, compareItem } from "./model.js";
import { persistTask } from "./queue.js";

// No adapter.submit or task continuation is reachable from a read-only reconciliation.
export async function recheckTask(db, task, adapter, guard, receipts = {}) {
  if (task.key !== db.key || !task.confirmation || task.action === "price") throw Error("无法回查此任务");
  for (const item of task.items) {
    if (!item.intent || !["checking", "done"].includes(item.state)) continue;
    const receiptId = code(item.receipt?.id) || code(receipts[item.id]);
    if (publishing(task.action) && !receiptId) throw Error("请先核对并填写原 TK 编号，禁止重新提交");
    const candidate = { ...item, receipt: { id: receiptId || item.id } };
    await guard();
    try {
      const result = await adapter.verify(candidate, task.action, item.state === "done");
      await guard();
      if (!result || result.shop !== db.key || result.id !== (publishing(task.action) ? receiptId : item.id))
        throw Error("回查店铺或商品身份不符");
      const at = Date.now();
      if (item.state === "checking") {
        if (publishing(task.action)) {
          if (!result.verified || !(task.action === "draft" ? ["草稿"] : ["已提交审核","审核中","待审核","在售","审核失败","需要关注"]).includes(result.status))
            throw Error("请核对原草稿、提交状态及商品内容");
        } else compareItem(item, result, task.action, true);
        item.receipt ||= candidate.receipt;
        item.result = { id: result.id, status: result.status, verifiedAt: at };
        item.state = "done";
        delete item.error;
      }
      item.latest = { status: result.status, at };
      if (task.items.some(i => i.state === "checking")) task.state = "checking";
      else if (task.items.some(i => ["running","paused","queued"].includes(i.state))) task.state = "paused";
      else task.state = task.items.some(i => i.blocked.length || ["conflict","failed"].includes(i.state)) ? "partial" : "done";
      await persistTask(db, task);
      await adapter.accept?.(result);
    } finally { await adapter.close(); }
  }
}
