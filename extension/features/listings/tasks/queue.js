import { confirmTask, compareItem, publishing, lifecycle } from "./model.js";

export async function persistTask(db, task, newTask = false) {
  if (task.key !== db.key) throw Error("商品任务不属于当前店铺");
  return db.run(["listing_tasks", "listing_task_items", "listing_results", "listing_drafts"], true, async tx => {
    const previous = await tx.get("listing_tasks", task.id);
    if (newTask ? previous : !previous || previous.sequence !== task.sequence) throw Error("任务已更新，忽略旧结果");
    if ((newTask || (!previous?.confirmation && task.confirmation)) && publishing(task.action)) {
      const other = await tx.all("listing_tasks");
      for (const item of task.items) {
        const previousJobs = other.filter(t => t.id !== task.id).flatMap(t => t.items
          .filter(i => i.draft && (i.draft.id === item.draft.id || i.draft.localId === item.draft.localId) &&
            !["blocked","skipped","failed","cancelled"].includes(i.state) && (i.intent || t.confirmation))
          .map(i => ({ t, i })));
        const prior = previousJobs.find(({t}) => t.id === item.backend?.taskId);
        if (item.backend && (!prior || prior.t.action !== "draft" || prior.i.state !== "done" ||
          prior.i.result?.id !== item.backend.id || (prior.i.latest?.status || prior.i.result?.status) !== "草稿" ||
          prior.i.draft.id !== item.draft.id || prior.i.draft.localId !== item.draft.localId))
          throw Error("原 TK 草稿记录不符，请核对后继续");
        if (previousJobs.some(({ t, i }) => t.action !== "draft" || !item.backend ||
          i.state !== "done" || i.result?.id !== item.backend.id))
          throw Error("已有同编号的发品记录，先回查原任务，禁止重复创建");
        if (task.source !== "local" || !item.draft.version) continue;
        const local = await tx.get("listing_drafts", item.draft.id);
        if (local?.version !== item.draft.version) throw Error("发品单已变更，请重新预览");
      }
    }
    task.sequence = (task.sequence || 0) + 1;
    task.updated = Date.now();
    tx.put("listing_tasks", task.id, task);
    for (const item of task.items) {
      tx.put("listing_task_items", [task.id, item.id], { ...item, taskId: task.id });
      const old = previous?.items.find(i => i.id === item.id);
      if (old?.state !== item.state || old?.receipt?.id !== item.receipt?.id || old?.latest?.at !== item.latest?.at) {
        tx.put("listing_results", [task.id, item.id, task.sequence, "transition"], {
          taskId: task.id, itemId: item.id, action: task.action, state: item.state, at: task.updated,
          receipt: item.receipt, status: item.latest?.status, error: item.error, result: item.result, intent: item.intent?.id });
      }
      if ((item.result || item.error) && (old?.state !== item.state || old?.error !== item.error))
        tx.put("listing_results", [task.id, item.id, task.sequence], {
        taskId: task.id, itemId: item.id, action: task.action, state: item.state, changes: item.changes,
        result: item.result, error: item.error, at: task.updated, intent: item.intent });
    }
  });
}

// The durable intent precedes every native submit. Once present this item can
// only be verified. No retry is inferred from a lost callback or a browser exit.
export async function executeTask(task, { adapter, save, check, control = () => "", now = Date.now }) {
  if (task.confirmation?.key !== task.key || !task.confirmation?.id) throw Error("缺少整批确认");
  const pause = async (item, state, message) => {
    task.state = item.state = state;
    item.error = message;
    await save(task);
    return task;
  };
  const checkingOnly = task.items.some(i => i.intent && i.state === "checking");
  task.state = "running";
  await save(task);
  for (const item of task.items) {
    if (["done", "blocked", "skipped", "failed", "cancelled", "conflict"].includes(item.state)) continue;
    if (!item.intent && (checkingOnly || control())) {
      const stop = control() === "cancel";
      task.state = stop ? "cancelled" : "paused";
      if (stop) for (const remaining of task.items) if (!remaining.intent && ["queued", "running", "paused"].includes(remaining.state))
        remaining.state = "cancelled";
      await save(task);
      return task;
    }
    const action = task.action;
    delete item.error;
    try {
      await check();
      if (!item.intent) {
        item.state = "running";
        await save(task);
        const fresh = await adapter.inspect(item, action);
        if (!publishing(action)) {
          if (lifecycle(action) && fresh?.shop === task.key && fresh?.id === item.id && fresh.status === item.changes[0].after) {
            item.state = "skipped";
            await save(task);
            continue;
          }
          if (!fresh || fresh.shop !== task.key || fresh.id !== item.id) return pause(item, "paused", "店铺或商品身份不符");
          try {
            if (action === "stock" && item.changes.length > 1) {
              const valid = [], conflicts = [];
              for (const change of item.changes) {
                try { compareItem({ ...item, changes: [change] }, fresh, action); valid.push(change); }
                catch (err) {
                  if (!err.message.includes("原值已变化")) throw err;
                  conflicts.push(change);
                }
              }
              if (valid.length && conflicts.length) {
                item.conflicts = [...item.conflicts || [], ...conflicts];
                item.blocked.push(...conflicts.map(c => c.sku.name + " · 原值已变化，未提交"));
                item.changes = valid;
                await save(task);
              }
            }
            compareItem(item, fresh, action);
          } catch (error) {
            if (action === "price") return pause(item, "conflict", error.message);
            if (/身份|店铺|仓库|规格不存在|规格编号|口径/.test(error.message)) return pause(item, "paused", error.message);
            item.state = "conflict";
            item.error = error.message;
            await save(task);
            continue;
          }
        }
        await adapter.prepare(item, action);
        await check();
        if (control() === "cancel") {
          for (const x of task.items) if (!x.intent && ["running", "queued", "paused"].includes(x.state)) x.state = "cancelled";
          task.state = "cancelled";
          await save(task);
          return task;
        }
        if (control()) return pause(item, "paused", "已在提交前暂停");
        item.intent = { id: crypto.randomUUID(), at: now(), confirmation: task.confirmation.id };
        item.state = "checking";
        await save(task);
        item.receipt = await adapter.submit(item, action);
        await save(task);
      }
      await check();
      const result = await adapter.verify(item, action);
      if (!result || result.shop !== task.key) throw Error("未取得本店可核实的结果");
      if (publishing(action)) {
        if (!item.receipt?.id || result.id !== item.receipt.id || !result.verified ||
          !(action === "draft" ? ["草稿"] : ["已提交审核", "审核中", "待审核", "在售", "需要关注", "审核失败"]).includes(result.status))
          throw Error("请先确认原商品或草稿编号、内容及状态");
      } else compareItem(item, result, action, true);
      await adapter.accept?.(result);
      item.result = { id: result.id, status: result.status, verifiedAt: now() };
      item.state = "done";
      await save(task);
    } catch (e) {
      if (item.intent) return pause(item, "checking", e.message);
      if (e.business) {
        item.state = "failed"; item.error = e.message;
        await save(task);
        continue;
      }
      return pause(item, "paused", e.message);
    } finally { await adapter.close?.(); }
  }
  task.state = task.items.some(i => i.state === "conflict") ?
    (task.items.some(i => i.state === "done") ? "partial" : "conflict") :
    task.items.some(i => i.state === "failed") ? "failed" :
    task.items.some(i => i.blocked.length) ? "partial" : "done";
  await save(task);
  return task;
}

export async function startTask(db, saved, confirm, driver) {
  const task = confirm ? confirmTask(saved, db.key) : saved;
  if (confirm) await persistTask(db, task);
  const unfinished = task.action !== "price" && task.state === "conflict" && task.items.some(i => i.state === "queued" && !i.intent);
  if (!unfinished && !["queued", "running", "checking", "paused"].includes(task.state)) throw Error("该任务无法继续");
  return executeTask(task, { ...driver, save: value => persistTask(db, value) });
}
