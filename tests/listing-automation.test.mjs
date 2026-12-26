import test from "node:test";
import assert from "node:assert/strict";
import { pageKind } from "../extension/core/context/store-context.js";
import { destination, validPin } from "../extension/app/navigation/routes.js";
import { parseTable, overrides } from "../extension/shared/batch/table.js";
import { shopKey } from "../extension/core/store/identity.js";
import { makeTask, confirmTask, compareItem } from "../extension/features/listings/tasks/model.js";
import { executeTask } from "../extension/features/listings/tasks/queue.js";
import { priceTarget, cents } from "../extension/features/listings/pricing/rules.js";
import { stockTarget, identify } from "../extension/features/listings/inventory/rules.js";
import { actions, canSubmit, requireRelease } from "../extension/features/listings/adapters/capabilities.js";
import { publicationPlan, verifiedDraft } from "../extension/features/listings/adapters/driver.js";
import { importDrafts, productHeader, skuHeader, validateDraft } from "../extension/features/listings/publishing/drafts.js";
import { checkpoint, expandRow } from "../extension/features/listings/reader/scan.js";
import { mergeReading, linked } from "../extension/features/listings/reader/repository.js";
import { observe } from "../extension/features/listings/workbench/observations.js";
import { filterProducts } from "../extension/features/listings/workbench/goods.js";
import { channel, methods } from "../extension/features/listings/integration/channel.js";

const shop = { platform: "tiktok_shop", market: "MY", shopId: "0001234567890123456789" };
const key = shopKey(shop), id = "01345678901234567890", skuId = "0891234567890123456";
const sku = { id: skuId, skuId, name: "Red", seller: "red-small", stock: 2, price: "10.05", promo: "8.00", retail: true,
  currency: "MYR", warehouse: "A", basis: "available", weight: "2" };
const row = { id, shop: key, skus: [sku], status: "在售", title: "商品 A", complete: true, discount: true };
const rule = { mode: "percent", value: "10" };
const task = (action = "price", rows = [row], rules = rule) => makeTask({ key, action, rows, rule: rules });
const batch = () => confirmTask(task("price", [row, { ...row, id: "900" }]), key);
const fake = (extra = {}) => ({
  inspect: async i => structuredClone(i.before), prepare: async () => {}, submit: async i => ({ id: i.id }),
  verify: async i => ({ ...i.before, skus: [{ ...sku, price: "11.06" }] }), ...extra,
});
const run = (t, adapter, opts) => executeTask(t, { adapter, save: async () => {}, check: async () => {}, ...opts });
const csv = [productHeader, 'p1,"测试,商品",食品,厂牌,"分行\n描述",净重=80g,p1_1.png,1,2,3,4'].join("\n");
const specs = [skuHeader, "p1,颜色=红,001,10.00,7", "p1,颜色=蓝,002,12.00,8"].join("\n");
const draft = () => importDrafts(csv, specs, [{ id: "img1", name: "p1_1.png" }])[0];

test("exact seller paths and per-shop pins", () => {
  for (const country of ["my", "sg"]) for (const [path, tab] of [["create","publish"], ["edit/" + id,"inventory"], ["stock","inventory"]]) {
    const kind = pageKind("https://seller-" + country + ".tiktok.com/product/" + path);
    assert.equal(destination({ kind }).tab, tab);
    assert.equal(destination({ kind, pin: "panel:jobs" }).tab, "jobs");
  }
  assert.equal(pageKind("https://seller-my.tiktok.com/product/edit/1/other"), "seller");
  assert(!validPin("panel:edit"));
});
test("all seller writes require evidence for the specific market and operation", () => {
  for (const market of ["MY","SG"]) for (const action of [...Object.keys(actions), "delete","__proto__"]) {
    assert.equal(canSubmit(market, action), false);
    assert.throws(() => requireRelease(market, action));
  }
});
test("amount, signed changes and exact half-up cents", () => {
  assert.equal(priceTarget(sku, "percent", "10"), "11.06");
  assert.equal(priceTarget(sku, "percent", "-10"), "9.05");
  assert.equal(priceTarget(sku, "amount", "-0.05"), "10.00");
  assert.equal(priceTarget(sku, "set", "21"), "21.00");
  for (const bad of ["", "1e2", "1.333", 0, -1]) assert.throws(() => priceTarget(sku, "set", bad));
  assert.throws(() => cents("12.123"));
  assert.throws(() => priceTarget({ ...sku, retail: false }, "set", "99"));
});
test("stock cannot change without a warehouse, identity and matching basis", () => {
  for (const [mode, n, expected] of [["set", 0,0],["add",3,5],["subtract",1,1],["replenish",1,2],["replenish",8,8]])
    assert.equal(stockTarget(sku, mode, n), expected);
  assert.throws(() => stockTarget(sku, "subtract", 3));
  for (const patch of [{ warehouse: "" }, { stock: null }, { basis: "total" }]) assert.throws(() => stockTarget({ ...sku,...patch }, "set",1));
  assert.throws(() => identify({ skus: [sku, sku] }, sku));
  const manual = { ...sku, skuId: "", fullSpec: true };
  assert.equal(identify({ skus: [manual] }, manual), manual);
  assert.throws(() => identify(row, { ...manual, fullSpec: false }));
});
test("unverified seller display values can be projected but never enter the confirmation", () => {
  const input = { ...row, skus: [{ ...sku, skuId:undefined, warehouse:"", basis:"展示库存" }] };
  const stock = task("stock",[input],{ mode:"add",value:"12" });
  assert.equal(stock.items[0].estimates[0].after,14);
  assert.equal(stock.items[0].changes.length,0);
  assert.throws(()=>confirmTask(stock,key));
  const price = task("price",[input]);
  assert.equal(price.items[0].estimates[0].after,"11.06");
  assert.throws(()=>confirmTask(price,key));
});
test("preview isolates promotion price and warns on whole-product zero", () => {
  const one = task().items[0];
  assert.match(one.warnings[0], /促销中/);
  assert.equal(one.changes[0].after, "11.06");
  assert.equal(one.changes[0].sku.promo, "8.00");
  assert(task("stock", [row], { mode:"set", value: "0" }).items[0].warnings.includes("整款商品将缺货"));
  assert.equal(task("stock", [{ ...row, complete: false }], { mode:"set", value:"4" }).items[0].state, "blocked");
});
test("existing text, attributes, dimensions and seller codes retain structure", () => {
  const product = { ...row, description: "old", attributes: { 净重: "90g" } };
  const updated = task("edit", [product], { title: { mode: "prefix", value: "A" }, description: { mode: "replace", find: "old", value: "new" },
    attributes: "净重=80g", weight: "4", specs: [{ product:id, id:skuId, seller:"NEW" }] }).items[0];
  assert.deepEqual(updated.changes.map(c => c.after), ["A商品 A", "new", "80g", "NEW", "4"]);
  assert.equal(task("edit", [row], { attributes: "新字段=?" }).items[0].state, "blocked");
  assert.equal(task("edit", [{ ...row, status:"已下架" }], { title:{ mode:"set", value:"xx" } }).items[0].state, "blocked");
});
test("lifecycle skips target, rejects wrong source and permits confirmed review transition", () => {
  assert.equal(task("list").items[0].state, "skipped");
  assert.equal(task("delist", [{ ...row, status: "审核中" }]).items[0].state,"blocked");
  const i = task("list", [{ ...row, status: "已下架" }]).items[0];
  assert(compareItem(i, { ...row, status:"审核中" }, "list", true));
});
test("Excel and CSV keep leading zeroes and line breaks, errors reference duplicates", () => {
  assert.deepEqual(parseTable(id + "\t" + skuId + "\t10"), [[id,skuId,"10"]]);
  assert.equal(draft().description, "分行\n描述");
  assert.equal(draft().skus[0].seller,"001");
  assert.equal(overrides(`${id},${skuId},2`,[row]).size, 1);
  assert.throws(() => overrides(`${id},${skuId},2\n${id},${sku.seller},1`,[row]));
  assert.throws(() => importDrafts(csv.replace("p1,", "1.2E+18,"), specs, []));
  assert.throws(() => importDrafts(csv, specs, [], [draft()]));
});
test("new product validation locates absent images, category requirements and invalid SKU", () => {
  const p = draft();
  assert.deepEqual(validateDraft(p), []);
  const template = { fields:[{ label: "配料", required:true }] };
  assert.match(validateDraft(p, template).join(), /配料/);
  p.skus[1].stock = "-1"; p.images = [];
  assert.match(validateDraft(p).join(), /规格 2/);
  assert.match(validateDraft(p).join(), /商品图/);
});
test("dynamic category plans are distinct and require evidence on readback", () => {
  for (const [category, attribute] of [["食品","配料"],["宠物","保质期"],["水族","过滤器类型"]]) {
    const p = { ...draft(), category, attributes: attribute + "=已核实" };
    const plan = publicationPlan(p);
    assert(plan.changes.some(c => c.field === "attribute:" + attribute));
    assert.deepEqual(plan.axes, [["颜色", ["红","蓝"]]]);
    assert(!verifiedDraft(p, { ...row, category }));
    assert(verifiedDraft(p, { ...p, attributes:{[attribute]:"已核实"}, skus:p.skus.map(s => ({ ...s,
      name:s.name.split("=")[1], stock:Number(s.stock), retail:true })) }));
  }
});
test("load checkpoints reject gaps, duplicate IDs and changed totals", () => {
  const start = { ids:[], page:0 };
  const next = { selected:true, page:1, total:2, hasNext:true, rows:[row] };
  const part = checkpoint(start, next);
  assert.equal(part.state, "补读中");
  assert.throws(() => checkpoint(part, { ...next, page:2, hasNext:false }));
  assert.throws(() => checkpoint(part, { ...next, page:2, total:4 }));
  assert.throws(() => checkpoint(start, { ...next, hasNext:false }));
  assert.equal(checkpoint(part, { ...next, page:2, hasNext:false, rows:[{ ...row,id:"111" }] }).state, "完成");
});
test("lazy SKU rendering merges only known positions", async () => {
  const initial = { ...row,count:2,skus:[{ ...sku,position:0 }] };
  const result = await expandRow(async () => ({ selected:true,page:1,rows:[{ ...initial,skus:[{ ...sku,id:"42",position:1 }] }] }),1,initial);
  assert.equal(result.complete, true);
  assert.equal(result.skus.length, 2);
});
test("a collapsed row, a local note or other shop cannot resolve an existing incident", () => {
  const state = { items:[{ id, history:[] }], shop:key, issues:[] };
  const before = mergeReading(null, { ...row, skus:[{ ...sku,stock:0 }] }, key, [], 100);
  observe(state, before, { initial:true,at:100 });
  const partial = mergeReading(before, { id, shop:key, title:"New", skus:[] },key,[],200);
  observe(state, partial, { at:200 });
  observe(state, { ...partial, note:"local" }, { at:300,source:"运营" });
  const issue = state.issues.find(i => i.type === "allOut");
  assert(issue.stale && !issue.closed);
  assert.throws(() => mergeReading(before, row, "another", [], 300));
  observe(state, mergeReading(partial, row,key,[],400), { at:400 });
  assert.equal(issue.closed, 400);
});
test("linked profiles require an exact ID; searches report unfound codes", () => {
  const p = { id:"local", productIds:["42"], name:row.title, aliases:[] };
  assert.equal(linked([p], id).catalog, "未关联");
  assert.equal(linked([p,p],"42").catalog, "关联冲突");
  const result = filterProducts([{ value:row, id }], [], { ids:skuId + "\n" + skuId + "\n11", min:"10", max:"11" });
  assert.equal(result.hits.length,1); assert.equal(result.repeated,1); assert.deepEqual(result.missed,["11"]);
});
test("a verified discount removal clears the prior promotion and keeps the stock label precise", () => {
  const state = { items:[{ id, history:[] }], shop:key, issues:[] };
  const before = mergeReading(null, row, key, [], 100);
  observe(state, before, { initial:true, at:100 });
  const after = mergeReading(before, { ...row, discount:false,
    skus:[{ ...sku, stock:1, promo:null, basis:"展示库存" }] }, key, [], 200);
  observe(state, after, { at:200 });
  assert.equal(state.items[0].value.skus[0].promo, undefined);
  assert.equal(state.items[0].history.at(-1).changes.find(c=>c.type==="stock").label, "展示库存");
});
test("image readback requires trustworthy ordered IDs even when the uploaded URL changed", () => {
  const changes = [{ field:"images", before:["old"], after:["old",{id:"local"}] }];
  const item = { before:row, id, changes, imageOrder:["a","b"] };
  const result = { ...row, images:["old","new"], imageIds:["a","b"] };
  assert.equal(compareItem(item, result, "edit", true),true);
  for (const imageIds of [undefined, ["a"], ["b","a"], ["a","a"]])
    assert.throws(()=>compareItem(item, { ...result,imageIds }, "edit", true), /图片/);
  assert.throws(()=>compareItem({ ...item, imageOrder:undefined }, result, "edit", true), /图片/);
});
test("frozen confirmation rejects wrong shop and targets changed after preview", () => {
  const p = task();
  assert.throws(() => confirmTask(p, "elsewhere"));
  const frozen = confirmTask(p,key);
  p.items[0].changes[0].after = 122;
  assert.equal(frozen.items[0].changes[0].after, "11.06");
  assert.throws(() => confirmTask(frozen,key));
  assert.throws(() => compareItem(frozen.items[0], { ...row,skus:[{ ...sku,promo:"5.00" }] }, "price"));
});
test("two items run in order, durable intent before submit, one failure is isolated", async () => {
  const t = batch(), events = [];
  await run(t,fake({
    prepare: async i => { if (i.id === id) throw Object.assign(Error("invalid"),{business:true}); },
    submit: async i => { assert.equal(events.at(-1),i.intent.id); return {id:i.id}; },
  }), { save: async task => events.push(task.items[1].intent?.id) });
  assert.deepEqual(t.items.map(i => i.state),["failed","done"]);
});
test("a concurrent sale before commit requires a new preview", async () => {
  const t = confirmTask(task("stock", [row], { mode:"add", value:"2" }),key);
  let count = 0;
  await run(t,fake({ inspect: async () => ({ ...row,skus:[{ ...sku,stock:1 }] }), submit:async () => count++ }));
  assert.equal(count,0); assert.equal(t.state,"conflict");
});
test("ambiguous submission is checked after restart with no duplicate writes", async () => {
  let writes = 0;
  const t = confirmTask(task(),key);
  const adapter = fake({ submit:async () => { writes++; throw Error("disconnect"); } });
  await run(t,adapter);
  assert.equal(t.state,"checking");
  const restored = structuredClone(t);
  await run(restored,adapter);
  assert.equal(writes,1); assert.equal(restored.state,"done");
});
test("recheck does not implicitly start a remaining product after a worker restart", async () => {
  const t = batch();
  let count = 0;
  const adapter = fake({ submit:async () => { count++; throw Error("lost reply"); } });
  await run(t,adapter);
  assert.equal(t.state,"checking");
  await run(t,adapter);
  assert.equal(count,1);
  assert.equal(t.state,"paused");
  assert.deepEqual(t.items.map(i=>i.state),["done","queued"]);
});
test("a stop while the work tab prepares a form cancels the entire unsubmitted remainder", async () => {
  const t = batch();
  let control = "", writes = 0;
  await run(t,fake({prepare:async()=>{control="cancel";},submit:async()=>writes++}),{control:()=>control});
  assert.equal(writes,0);
  assert.deepEqual(t.items.map(i=>i.state),["cancelled","cancelled"]);
});
test("publishing never resubmits a draft or a review without verified identity", async () => {
  for (const action of ["draft","submit"]) {
    const t = confirmTask(task(action,[draft()]), key);
    let writes = 0;
    const adapter = fake({ submit:async () => { writes++; return {id}; }, verify:async () => ({ ...row,verified:false }) });
    await run(t,adapter); await run(t,adapter);
    assert.equal(writes,1);
    assert.equal(t.state,"checking");
    await run(t,fake({ verify:async () => ({ ...row,verified:true,status:action === "draft" ? "草稿" : "审核中" }) }));
    assert.equal(t.state,"done"); assert.notEqual(t.items[0].result.status,"在售");
  }
});
test("stop leaves verified results and cancels only future items", async () => {
  const t = batch();
  await run(t, fake(), { control: () => t.items[0].state === "done" ? "cancel" : "" });
  assert.deepEqual(t.items.map(i => i.state), ["done","cancelled"]);
});
test("platform contract uses explicit grants, editable revisions and no local secrets", async () => {
  const messages = [], enterprise = "test-grant";
  const input = { type:"ListingTaskV1", id:"remote", action:"price", key, revision:4, rows:[{ ...row, note:"private" }] };
  const reserved = channel({ key, enterprise, send:async m => { messages.push(m); return {key,enterprise,data:input}; } });
  assert(methods.every(m => typeof reserved[m] === "function"));
  const original = await reserved.getTask("remote");
  const t = reserved.revise(original, {rows:[row], rule});
  await reserved.saveRevision(t);
  const result = await run(confirmTask(t,key), fake());
  await reserved.reportProgress(result);
  await reserved.reportResult(result);
  await reserved.uploadChanges([{ ...row, cookie:"secret" }]);
  assert.equal(t.original.revision,4);
  assert.equal(result.state, "done");
  assert.doesNotMatch(JSON.stringify(messages), /private|secret/);
  assert.throws(() => channel({key, enterprise:"local",send(){}}));
});
