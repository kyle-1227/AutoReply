import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pageKind } from "../extension/core/context/store-context.js";
import { shopKey } from "../extension/core/store/identity.js";
import { catalogKey, ProductCatalog, findProduct } from "../extension/features/catalog/product-catalog.js";
import { destination, validPin } from "../extension/app/navigation/routes.js";
import { shops, demoKey, readDemo, writeDemo } from "../extension/features/listings/demo/storage.js";
import { seed, sampleRow, sampleAction, localChange, minutes } from "../extension/features/listings/demo/samples.js";
import { active, totals, cycle, observe } from "../extension/features/listings/workbench/observations.js";
import { uniqueCount } from "../extension/shared/notifications/summary.js";
import { mark, reference, remember } from "../extension/shared/read-state/versions.js";
import { compare } from "../extension/shared/history/versions.js";
import { recents } from "../extension/features/listings/details/history.js";
import { match, primary } from "../extension/features/listings/workbench/search.js";
import { pageReader } from "../extension/features/listings/workbench/search.js";
import { pageRows } from "../extension/features/listings/workbench/home.js";
import { acknowledge, newTransfer, queueSample, simulateConnection } from "../extension/features/listings/demo/transport.js";
const my = { platform: "tiktok_shop", market: "MY", shopId: "00123" }, sg = { ...my, market: "SG" };
const count = d => { const t = totals(d); return [t.products, t.count, t.unread]; };

test("route recognizes only exact supported MY/SG origins and paths", () => {
  for (const market of ["my", "sg"]) {
    const seller = "https://seller-" + market + ".tiktok.com";
    assert.equal(pageKind(seller + "/product/manage?tab=live"), "listings");
    assert.equal(pageKind(seller + "/product/rating?rating=2"), "rating");
    assert.equal(pageKind(seller + "/order/detail"), "order");
    assert.equal(pageKind(seller + "/product/manage-other"), "seller");
    assert.equal(pageKind(seller + ".invalid/product/manage"), null);
  }
  assert.equal(pageKind("https://seller-us.tiktok.com/product/manage"), null);
});
test("old pin and workbench follow work without review enablement; order read-only wins", () => {
  assert.equal(destination({ kind: "rating", pin: "panel:products" }).tab, "products");
  assert.equal(destination({ kind: "order", pin: "panel:listings" }).tab, "listings");
  assert.equal(destination({ kind: "order", readOnly: true, pin: "panel:products" }).scope, "order");
  assert.equal(destination({ kind: "listings", pin: null }).tab, "listings");
  assert.equal(destination({ kind: "rating", pin: null }).tab, "tasks");
  assert.equal(destination({ kind: "rating", pin: "low", enabled: true }).scope, "low");
  assert.equal(destination({ kind: "seller" }).tab, "guide");
  assert(!validPin("panel:__proto__"));
});
test("upgrade reuses v2 document, rejects stale edits, preserves old keys and read-only alias matching", async () => {
  const k = 'autoreply.products.v2:["tiktok_shop","MY","00123"]';
  assert.equal(catalogKey(my), k);
  assert.notEqual(shopKey(my), shopKey(sg));
  const doc = { id:"abc", version:5, name:"杯子", details:"已维护", aliases:["夏日"], productIds:["0012345678901234567"] };
  const data = { [k]: { revision: 16, products:[doc] }, "autoreply.workspace.v2": { draft:"old" } };
  const catalog = new ProductCatalog({ get: async () => structuredClone(data), set: async x => Object.assign(data, x) });
  await catalog.load();
  const previous = await catalog.backup(my);
  assert.equal(previous.products[0].version, 5);
  assert.equal(findProduct(previous.products, { title:"夏日", productId:"003" }).id, doc.id);
  assert.deepEqual(data[k].products[0].productIds, doc.productIds);
  assert.deepEqual((await catalog.read(sg)).products, []);
  await catalog.edit(my, "SAVE", { ...doc, details: "已更新" });
  await assert.rejects(catalog.edit(my, "SAVE", doc));
  await assert.rejects(catalog.restore(sg, previous));
  assert.equal((await catalog.read(my)).products[0].version, 6);
  assert.equal(data["autoreply.workspace.v2"].draft, "old");
});
test("01-01 duplicate reads keep five variants, four issues and one product", () => {
  const d = seed();
  assert.deepEqual(count(d), [1,4,4]);
  assert.equal(uniqueCount(active(d).filter(i => i.type === "out")), 1);
  sampleAction(d,"repeat");
  assert.deepEqual(count(d), [1,4,4]);
  localChange(d, d.items[0].id, { catalog: "已关联" });
  assert.deepEqual(count(d), [1,3,3]);
  sampleAction(d,"recover");
  assert.deepEqual(count(d), [0,0,0]);
});
test("01-02 a product appears in priority and daily groups but only once in totals", () => {
  const d = seed();
  sampleAction(d, "due");
  assert(active(d).some(i => i.urgent) && active(d).some(i => !i.urgent));
  assert.equal(totals(d).products, 1);
  const before = count(d);
  simulateConnection(d.sync, "离线", d.time);
  assert.deepEqual(count(d), before);
});
test("01-03 imported incidents are silent. Changes coalesce, dismissal does not suppress a new risk", () => {
  const imported = seed(shops[1]);
  assert.deepEqual(count(imported), [1,1,0]);
  assert.equal(imported.notice.length, 0);
  const d = seed();
  sampleAction(d,"urgent");
  assert.equal(d.notice.length, 6);
  d.notice = [];
  d.reveal = false;
  sampleAction(d,"repeat");
  assert(!d.notice.length && !d.reveal);
  sampleAction(d,"extra");
  assert.equal(d.notice.length, 1);
});
test("01-04 checking only displayed sizes preserves the other two unread issues", () => {
  const d = seed();
  const refs = active(d).filter(i => i.type === "out").map(reference);
  assert.equal(mark(d.issues, refs), 2);
  assert.deepEqual(count(d), [1,4,2]);
  mark(d.issues, refs, true);
  assert.deepEqual(count(d), [1,4,4]);
  assert.equal(d.notice.length, 0);
  sampleAction(d,"urgent");
  assert.equal(mark(d.issues, refs), 0);
  assert.equal(mark(d.issues, active(d).map(i => ({ ...reference(i), shop: shops[1] }))), 0);
});
test("01-05 cross-day review requires evidence, is idempotent and does not mark unread", () => {
  const d = seed();
  sampleAction(d,"urgent");
  mark(d.issues, active(d).map(reference));
  sampleAction(d,"nextDay");
  assert.equal(totals(d).daily.length, 0);
  sampleAction(d,"repeat");
  sampleAction(d,"repeat");
  assert.equal(uniqueCount(totals(d).daily), 2);
  assert.equal(totals(d).unread, 0);
  sampleAction(d,"partial");
  assert.equal(uniqueCount(totals(d).daily), 1);
  assert.equal(active(d).filter(i => i.type === "out").length, 1);
});
test("01-05 recovered issue reopens as a separate incident and keeps open follow-up", () => {
  const d = seed();
  sampleAction(d,"due");
  const original = active(d).find(i => i.urgent);
  sampleAction(d,"recover");
  assert(original.closed && active(d).some(i => i.type === "due"));
  sampleAction(d,"again");
  assert.equal(active(d).find(i => i.key === original.key).round, original.round + 1);
  assert.equal(d.notice.length, 5);
});
test("01-05 incomplete, stale or wrong-shop observations never resolve a known issue", () => {
  const d = seed(), item = d.items[0], fresh = sampleRow(d.shop,0);
  d.time += minutes(10);
  observe(d, { ...fresh, skus: fresh.skus.slice(1) });
  observe(d, { ...fresh, shop: shops[1] });
  observe(d, fresh, { at:item.checked - 1 });
  assert.deepEqual(count(d), [1,4,4]);
  assert(item.stale && active(d).every(i => i.stale));
});
test("01-06 exact price round trip, grouped changes and independent, monotonic cursor", () => {
  const d = seed(), item = d.items[0];
  remember(d.seen, item.id, 2);
  sampleAction(d, "price");
  assert.equal(recents(d).find(g => g.item.id === item.id).events.length, 3);
  const price = compare(item.history, 2, 5).find(c => c.type === "price");
  assert.deepEqual([price.before, price.after, price.times.length], ["RM 20","RM 20",2]);
  const before = count(d);
  remember(d.seen, item.id, 5);
  remember(d.seen, item.id, 2);
  assert.equal(d.seen[item.id], 5);
  assert.deepEqual(count(d), before);
  assert(!recents(d).find(g => g.item.id === item.id));
});
test("01-06 temporary image changes, routine stock fluctuations and repeated reads", () => {
  const d = seed(), item = d.items[0], row = structuredClone(item.value);
  row.image += "?token=changed";
  d.time += minutes(2);
  cycle(d,[row]);
  assert.equal(item.history.length, 2);
  row.skus[4].stock--;
  d.time += minutes(2);
  cycle(d,[row]);
  assert.equal(item.history.length, 3);
  assert.equal(item.history.at(-1).recent, false);
});
test("01-07 late second page cannot replace third page", async () => {
  const read = pageReader();
  const shown = [];
  let finish;
  const second = read(() => new Promise(resolve => { finish = resolve; }), n => shown.push(n));
  await read(async () => 3, n => shown.push(n));
  finish(2);
  assert.equal(await second, false);
  assert.deepEqual(shown,[3]);
});
test("01-07 filtered page order and partial results leave saved records intact", () => {
  const d = seed();
  const page = { reverse:true, number:1, size:3, text:"", status:"在售" };
  assert.equal(pageRows(d,page).items[0].id, d.items.at(-1).id);
  d.pageState = "仅已读取部分";
  assert.equal(pageRows(d,page).items.length, 1);
  d.pageState = "暂时无法读取";
  assert.equal(pageRows(d,page).items.length, 0);
  assert.equal(d.items.length, 9);
});
test("01-08 missing media and unknown inventory are not zero or out of stock", () => {
  const d = seed(), item = d.items[7];
  assert(!item.value.image && item.stale);
  assert.equal(item.value.skus[0].stock, null);
  assert(!active(d).some(i => i.id === item.id));
});
test("01-09 shortcut order follows actual issue state and keeps unresolved work", () => {
  const d = seed(), item = d.items[0];
  const label = () => primary(item.value, active(d))[1];
  assert.equal(label(), "查看规格");
  sampleAction(d,"due");
  assert.equal(label(), "查看异常");
  sampleAction(d,"recover");
  assert.equal(label(), "处理跟进");
  localChange(d, item.id, { follow: "已完成", due: null });
  assert.equal(label(), "关联资料");
  localChange(d, item.id, { catalog: "档案" });
  assert.equal(label(), "查看资料");
});
test("01-10 exact text identifiers, matching reason, aliases, intersection and union", () => {
  const d = seed(), row = d.items[0].value;
  const hits = (text, conditions) => match(row, active(d), { text, conditions });
  assert.equal(row.id.length, 19);
  assert.deepEqual(hits(row.id), ["商品 ID"]);
  assert.equal(hits(row.id.slice(1)), null);
  assert.deepEqual(hits(row.skus[1].id), ["SKU ID"]);
  assert.deepEqual(hits("MUG-01"), ["商家 SKU"]);
  assert(hits("便携", ["low","out","unbound"]));
  assert(!hits("便携", ["out","follow"]));
  assert(hits("雾松"));
  row.skus[0].seller = row.id;
  assert.deepEqual(hits(row.id), ["商品 ID","商家 SKU"]);
});
test("01-11 demo keys and persisted read state, aliases and preferences remain shop scoped", async () => {
  const d = seed();
  d.prefs = { compact:true, daily:true };
  mark(d.issues, active(d).map(reference));
  await writeDemo(d);
  assert.throws(() => demoKey(my.shopId));
  assert.equal(await readDemo(shops[1]), undefined);
  const reopened = await readDemo(shops[0]);
  assert.deepEqual(reopened.prefs, d.prefs);
  assert.equal(totals(reopened).unread,0);
});
test("01-12 receipts must match shop, grant, product, event and version", () => {
  const sync = newTransfer(shops[0]);
  queueSample(sync, "0001", 1);
  const old = sync.queue[0];
  queueSample(sync, "0001", 2);
  sync.state = "传输中";
  assert(!acknowledge(sync,old,42));
  for (const k of ["grant", "shop", "event", "id", "revision"]) assert(!acknowledge(sync,{ ...sync.queue[0], [k]: "wrong" },42));
  assert(acknowledge(sync,sync.queue[0],42));
  assert.equal(sync.queue.length,0);
});
test("01-12 offline retry does not alter incomplete scan coverage", () => {
  const d = seed();
  simulateConnection(d.sync,"离线",d.time);
  simulateConnection(d.sync,"旧回执",d.time);
  assert.equal(d.sync.queue.length,12);
  simulateConnection(d.sync,"补传",d.time);
  assert.equal(d.sync.queue.length,0);
  assert.equal(d.task.state,"有差额");
});
test("demo modules have no access to store actions, native client or platform transport", async () => {
  for (const name of ["controller","samples","storage","transport","controls"]) {
    const src = await readFile(new URL("../extension/features/listings/demo/" + name + ".js", import.meta.url), "utf8");
    assert.doesNotMatch(src, /sendMessage|sendNativeMessage|connectNative|\bfetch\(|\/sync\/|\/catalog\/|chrome\.tabs/);
  }
});
