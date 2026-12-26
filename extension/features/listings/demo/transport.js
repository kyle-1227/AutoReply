// Fixture transitions only. This module has no access to messaging, pairing or real uploads.
export function newTransfer(shop) {
  return { shop, generation: 1, state: "已确认", component: "就绪", queue: [], receipt: null };
}
export function queueSample(sync, id, revision) {
  const entry = { shop: sync.shop, grant: sync.generation, id, event: "listing." + id, revision };
  const old = sync.queue.find(x => x.id === id);
  if (old && old.revision >= revision) return;
  sync.queue = sync.queue.filter(x => x.id !== id).concat(entry);
}
export function acknowledge(sync, receipt, now) {
  const index = sync.queue.findIndex(row => ["shop", "grant", "id", "event", "revision"].every(k => receipt?.[k] === row[k]));
  if (index < 0 || receipt.grant !== sync.generation || sync.state !== "传输中" || sync.component !== "就绪") return false;
  sync.queue.splice(index, 1);
  sync.receipt = now;
  if (!sync.queue.length) sync.state = "已确认";
  return true;
}
export function simulateConnection(sync, state, now) {
  if (state === "离线") {
    for (let i = 1; i <= 12; i++) queueSample(sync, "sample-" + i, 2);
  }
  if (state === "旧回执") {
    const row = sync.queue[0];
    if (!row) return false;
    sync.state = "传输中";
    return acknowledge(sync, { ...row, revision: row.revision - 1 }, now);
  }
  sync.state = state;
  if (state === "补传") {
    sync.component = "就绪";
    sync.state = "传输中";
    for (const receipt of [...sync.queue]) acknowledge(sync, receipt, now);
    if (!sync.queue.length) sync.state = "已确认";
  }
}
