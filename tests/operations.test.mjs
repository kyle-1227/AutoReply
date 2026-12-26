import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { readReviews } from "../extension/features/reviews/review-reader.js";
import { day, storeContext } from "../extension/core/store-context.js";
import { mergeReview, current, activity, taskReply } from "../extension/features/reviews/archive/record.js";
import { highlights, detail } from "../extension/features/reviews/archive/views.js";
import { orderNavigation, orderTarget, readOrderFacts } from "../extension/features/orders/link.js";
import { reportFacts } from "../extension/features/orders/report.js";
import { applyAction } from "../extension/features/reviews/archive/actions.js";
import { query, batchLookup, parseInput } from "../extension/features/reviews/archive/query.js";
import { pendingText, translation } from "../extension/shared/translation/queue.js";
import { makeJob, inPeriod, coverageSummary, waitForShopTab, scanProgress } from "../extension/features/reviews/archive/history.js";
import { envelope } from "../extension/sync/payload.js";
import { ReviewChannel } from "../server/review-channel.js";
import { createReceiver } from "../platform/receiver.mjs";
import { createLocalGrant } from "../platform/init-local.mjs";
import { dispatch, startHost } from "../server/native-host.js";

const shop = { platform: "tiktok_shop", market: "MY", shopId: "101" };
const sg = { ...shop, market: "SG" };

test("临时视频签名和码率切换共用同一视频，回溯纠正有证据的基线误报，真实更换仍提醒", () => {
  const a = "a".repeat(38),
    b = "b".repeat(38);
  const video = (signature, file, assetId, variants) => ({
    kind: "video",
    url: "https://v.tiktokcdn.com/" + signature + "/stream/" + file + "/",
    assetId,
    variants,
  });
  const row = (v, old) =>
    mergeReview(old, { reviewId: "r", rating: 3, text: "feedback", attachments: [v] }, { shop, baseline: true });
  const initial = row(video("before", a));
  const duplicate = row(video("after", b), initial);
  assert.equal(duplicate.versions.length, 2);
  const fixed = row(video("rotated", a, "asset-one", [a, b]), duplicate);
  assert.equal(fixed.versions.length, 1);
  assert.equal(fixed.unread, false);
  assert.equal(fixed.mediaRefreshes.length, 1);
  const refreshed = row(video("changed", b, "asset-one", [b]), fixed);
  assert.equal(refreshed.versions.length, 1);
  const replaced = row(video("new", b, "asset-two", [b]), refreshed);
  assert.equal(replaced.versions.length, 2);
  assert.equal(replaced.attention, true);
  const unrelated = row(video("new", b, "asset-two", [b]), duplicate);
  assert.equal(unrelated.versions.length, 2);
  assert.equal(unrelated.unread, true);
});

test("历史同步区分后台总数、实际返回行、跨页重复与不同评价，续传不重复计数", () => {
  const batch = { pageSize: 10, total: 6, more: true };
  const first = scanProgress(makeJob({ kind: "history" }), batch, [{ reviewId: "1" }, { reviewId: "2" }]);
  const last = scanProgress(structuredClone(first), { ...batch, more: false }, [
    { reviewId: "2" },
    { reviewId: "3" },
    { reviewId: "4" },
  ]);
  assert.equal(last.raw, 5);
  assert.equal(last.count, 4);
  assert.equal(last.duplicates, 1);
  assert.equal(last.gap, 2);
  assert.throws(() => scanProgress(first, { ...batch, pageSize: 50 }, []), /分页大小/);
  assert.equal(scanProgress(makeJob({ kind: "daily" }), { ...batch, more: false }, []).gap, undefined);
});

test("后台评分页慢加载时继续等待，超时或切店时准确暂停", async (t) => {
  let elapsed = 0;
  let readyAt = 16000;
  const tab = { id: 3, windowId: 4, url: "https://seller-my.tiktok.com/product/rating?shop_region=MY" };
  const previous = globalThis.chrome;
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  });
  globalThis.chrome = {
    tabs: { get: async () => ({ ...tab, status: elapsed < readyAt ? "loading" : "complete" }) },
    scripting: { executeScript: async () => [{ frameId: 0, result: shop }] },
  };
  t.mock.method(globalThis, "setTimeout", (fn, ms) => {
    elapsed += ms;
    queueMicrotask(fn);
  });
  const key = JSON.stringify([shop.platform, shop.market, shop.shopId]);
  assert.equal((await waitForShopTab(tab, key)).key, key);
  const confirmed = elapsed;
  await assert.rejects(waitForShopTab(tab, "other"), { code: "STORE_CHANGED" });
  assert.equal(elapsed, confirmed);
  readyAt = Infinity;
  await assert.rejects(waitForShopTab(tab, key), /加载超时/);
  assert.ok(elapsed - confirmed <= 60000);
});
const now = Date.parse("2026-02-10T16:00:02Z");
const orderId = "0001234567890123456789";
const event = {
  reviewId: "101",
  createdAt: String(now),
  rating: 2,
  orderId,
  text: "Broken case",
  product: { productId: "007", skuId: "721", title: "Earphones", sellerSku: "ABC-001", variant: "黑色" },
};
const record = (data = {}, old, baseline = false) => mergeReview(old, { ...event, ...data }, { shop, now, baseline });
const ids = (rows, q, cat) => query(rows, q, cat, now).result.map((x) => x.row.id);
const a = record(),
  b = record({ reviewId: "102", rating: 1, text: "Cracked", product: { ...event.product, variant: "白色" } }),
  c = record({ reviewId: "103", rating: 5, text: "好评" });
const list = [a, b, c];

test("本机授权初始化精确保留店铺号，拒绝覆盖原配置", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "ar-setup-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(createLocalGrant("MY", "1.2e+19", "demo", root));
  await createLocalGrant("MY", "000123", "demo", root);
  await assert.rejects(createLocalGrant("SG", "000123", "other", root), { code: "EEXIST" });
  const channel = new ReviewChannel(root, async (url, init) => {
    assert.equal(url.href, "http://127.0.0.1:8791/v1/pair");
    assert.match(init.headers.authorization, /^Bearer .{24,}$/);
    const value = JSON.parse(init.body);
    assert.equal(value.shop.shopId, "000123");
    return Response.json(value);
  });
  assert.deepEqual(await channel.request("review_pair", { shop: { ...shop, shopId: "000123" } }), {
    enterprise: "demo",
  });
});

test("当前任务读取仅将订单附加字段传给本店档案，原有回复输入不变", async () => {
  const tab = { windowId: 7, tabId: 9, url: "https://seller-my.tiktok.com/product/rating", status: "complete" };
  const sample = {
    reviewId: "10",
    product: event.product,
    text: event.text,
    rating: 2,
    modifiedAt: null,
    attachments: [],
    platformReply: { count: 0, canReply: true },
  };
  const browser = {
    tabs: { get: async () => tab },
    scripting: {
      executeScript: async ({ args }) => {
        const detail = args[2] ? { archiveData: { orderId, extra: "additional" } } : {};
        return [
          {
            frameId: 0,
            result: {
              source: shop,
              reviews: [{ ...sample, ...detail }],
              pagination: { page: 1, pageSize: 10, total: 1 },
            },
          },
        ];
      },
    },
  };
  let archived;
  const task = await readReviews(tab, {
    browser,
    onArchive: (source, rows) => {
      assert.equal(source, shop);
      archived = rows[0];
    },
  });
  assert.equal(archived.orderId, orderId);
  assert.equal(archived.extra, "additional");
  assert.deepEqual(task, await readReviews(tab, { browser }));
  assert.ok(!JSON.stringify(task).includes(orderId));
});

test("S10 重叠时间段合并，日期缺口和未查历史可区分", () => {
  const ranges = [
    { from: "2026-02-05", to: "2026-02-09" },
    { from: "2026-02-01", to: "2026-02-03" },
    { from: "2026-02-02", to: "2026-02-03" },
  ];
  const { merged, gaps } = coverageSummary(ranges, "2026-02-10");
  assert.equal(merged.length, 2);
  assert.deepEqual(gaps, ["2026-02-01 以前", "2026-02-04 至 2026-02-04", "2026-02-10 至 2026-02-10"]);
  assert.deepEqual(coverageSummary([...ranges, { from: "", to: "2026-02-10" }], "2026-02-10").gaps, []);
  assert.throws(() => makeJob({ kind: "history", from: "2026-02-29" }, now));
});

test("O06 本地报表核对只接受同店同站同单的状态，未知字段不猜测", () => {
  const header = "订单号,店铺ID,站点,导出时间,订单状态,物流状态,客户姓名\n";
  const other = orderId + ",102,MY,2026-02-09 08:00,已退款,已送达,test\n";
  const real = orderId + ',101,MY,2026-02-08 08:00,已完成,已送达,"Fake,Name"\n';
  const old = orderId + ",101,MY,2026-02-07 08:00,待发货,待揽收,old\n";
  const facts = reportFacts(header + real + old + other, shop, orderId, "", now);
  assert.deepEqual(facts, { at: Date.parse("2026-02-08T00:00Z"), order: "已完成", shipping: "已送达" });
  assert.throws(() => reportFacts(header + real, sg, orderId));
  assert.throws(() => reportFacts(header + other, shop, orderId));
  assert.throws(() => reportFacts(header + real, shop, orderId.slice(2)));
});

test("O06 订单详情不读出买家或运单号，未匹配完整订单号时返回空", () => {
  const url = orderNavigation(a, shop).url;
  const doc = {
    body: { innerText: "姓名 Fake\n" + orderId + "\n订单状态：已完成\n物流状态\n已送达\n运单编号 Secret" },
    getElementById: () => ({
      textContent: JSON.stringify({
        seller_base_info: { seller: { seller_id: shop.shopId, region_code: shop.market } },
      }),
    }),
  };
  const extract = Function("document", "location", "return (" + readOrderFacts.toString() + ")")(doc, { href: url });
  const facts = extract(shop, orderId, url);
  assert.equal(facts.order, "已完成");
  assert.equal(facts.shipping, "已送达");
  assert.equal(facts.afterSales, undefined);
  assert.doesNotMatch(JSON.stringify(facts), /Fake|Secret/);
  assert.equal(extract(shop, orderId.slice(-8), url), null);
  assert.equal(extract(sg, orderId, url), null);
});

test("历史基线静默，重点变化合并，已回复不进入顾客动态", () => {
  const base = record({ platformReply: { count: 1, text: "thanks", time: String(now) } }, undefined, true);
  assert.equal(base.unread, false);
  assert.equal(base.reply.status, "posted");
  assert.equal(record({}, base), base);
  const again = record(
    { rating: 1, text: "new", extra: "more", attachments: [{ kind: "image", url: "https://a.test/p?sign=1" }] },
    base,
  );
  assert.deepEqual(current(again).changes, ["降星", "文字修改", "追评", "图片变化"]);
  assert.equal(again.versions.length, 2);
  assert.equal(again.unread, true);
  const rotated = record(
    { rating: 1, text: "new", extra: "more", attachments: [{ kind: "image", url: "https://b.test/p?sign=2" }] },
    again,
  );
  assert.equal(rotated.versions.length, 2);
  assert.equal(activity(rotated, day(now)).changes, true);
  assert.equal(activity(a, day(now)).fresh, true);
  assert.equal(activity(c, day(now)).fresh, false);
});
test("本地日期含当天共十五天，较早跟进仅按编号核实，缺失时间不计入指定范围", () => {
  const job = makeJob({ kind: "daily" }, now);
  assert.deepEqual([job.from, job.to], ["2026-01-28", "2026-02-11"]);
  assert.equal(inPeriod({ ...event, createdAt: now - 14 * 86400000 }, job), true);
  const old = { ...event, createdAt: now - 15 * 86400000 };
  assert.equal(inPeriod(old, job), false);
  assert.ok(inPeriod(old, job, new Set(["101"])));
  assert.equal(inPeriod({ ...event, createdAt: 0 }, job), false);
  assert.ok(inPeriod({ createdAt: null }, makeJob({ kind: "history" })));
  assert.throws(() => makeJob({ kind: "history", from: "2026-03-02", to: "2026-02-01" }));
});
test("多次升星、再次降星、未完成的跟进和状态互相独立", () => {
  let r = applyAction(a, { type: "start", subject: "核实", text: "内部记录", due: day(now) }, now);
  r = applyAction(r, { type: "view" }, now);
  assert.equal(r.lastSeen, 1);
  assert.equal(activity(r, day(now)).due, true);
  r = record({ rating: 3 }, r);
  r = record({ rating: 5 }, r);
  assert.deepEqual(ids([r], { scope: "low" }), []);
  assert.deepEqual(ids([r], { scope: "up", improve: "multi" }), ["101"]);
  assert.equal(r.follow.state, "open");
  assert.equal(r.attention, false);
  r = record({ rating: 1 }, r);
  assert.equal(r.fellAgain, true);
  assert.equal(r.unread, true);
  assert.equal(r.notes.length, 1);
  assert.equal(r.reply.status, "pending");
  assert.equal(applyAction(r, { type: "finish", result: "完成" }).follow.state, "done");
});
test("备注新增、修改与删除保留操作记录，回复正文保持原样", () => {
  let r = applyAction(a, { type: "note", text: "等待仓库" });
  const id = r.notes[0].id;
  r = applyAction(r, { type: "note", text: "检查" });
  r = applyAction(r, { type: "editNote", noteId: id, text: "abc" });
  assert.deepEqual(
    r.notes.map((x) => x.text),
    ["abc", "检查"],
  );
  assert.deepEqual(
    applyAction(r, { type: "removeNote", noteId: id }).notes.map((x) => x.text),
    ["检查"],
  );
  assert.equal(r.reply.text, "");
  assert.equal(r.unread, true);
  assert.equal(applyAction(r, { type: "finish" }), r);
  assert.throws(() => applyAction(r, { type: "start", due: "2026-02-29" }));
});
test("仅实际发布的回复进入归档，待人工草稿和私有提示词不出站", () => {
  const task = { status: "manual", reply: "SECRET", handling: { notes: "SECRET" }, platformReview: { reviewId: a.id } };
  const pending = mergeReview(a, taskReply(task));
  assert.equal(pending.reply.status, "manual");
  const posted = mergeReview(
    pending,
    taskReply({ ...task, status: "replied", replySource: "automatic", reply: "Thanks", completedAt: now }),
  );
  assert.equal(posted.reply.text, "Thanks");
  assert.equal(posted.reply.status, "auto");
  assert.equal(posted.versions.length, 1);
  const transfer = envelope({
    shop,
    row: { ...posted, cookie: "SECRET", translations: { text: [{ value: "SECRET" }] } },
    item: { revision: 3, eventId: "event", enterprise: "test" },
  });
  assert.doesNotMatch(JSON.stringify(transfer), /SECRET|0001234567890123456789/);
});
test("S01、S02 长编号带前导零，多字段精确识别，原列表不变", () => {
  const q = { value: "订单号：" + orderId };
  assert.equal(ids(list, { ...q, scope: "low" }).length, 2);
  assert.equal(ids(list, q).length, 3);
  assert.equal(ids(list, { field: "order", value: orderId.slice(-8) }).length, 0);
  assert.equal(ids(list, { field: "product", value: "7" }).length, 0);
  assert.equal(parseInput("https://shop.tiktok.com/product/007").value, "007");
  const same = record({ product: { ...event.product, productId: orderId } });
  assert.match(query([same], { value: orderId }).result[0].hit.label, /订单号、商品/);
  assert.deepEqual(ids([same], { value: orderId, field: "sku" }), []);
});
test("S03、S04 原文中文、多词语义、备注权限边界、历史版本、转义和高亮", () => {
  const row = applyAction(a, { type: "note", text: "等待仓库" });
  row.translations.text = [{ input: a.versions[0].text, value: "外壳破损" }];
  assert.equal(ids([row], { field: "buyer", value: "外壳 破损" }).length, 1);
  assert.equal(ids([row], { value: "外壳 丢失", mode: "any" }).length, 1);
  assert.equal(ids([row], { value: "破损 外壳", mode: "phrase" }).length, 0);
  assert.equal(ids([row], { value: "破损", exclude: "外壳" }).length, 0);
  assert.equal(ids([row], { value: "等待仓库", field: "original" }).length, 0);
  assert.equal(ids([row], { value: "等待仓库", field: "notes" }).length, 1);
  const changed = record({ text: "<script>alert()</script>" }, row);
  assert.equal(ids([changed], { value: "破损" }).length, 0);
  assert.ok(query([changed], { value: "破损", history: true }).result[0].hit.past);
  assert.doesNotMatch(detail(changed, 0, 1, {}, 0, false), /<script>/);
  assert.equal(highlights("<a> *", ["*"]), "&lt;a&gt; <mark>*</mark>");
});
test("S05 商品别名、规格多选、星级与状态跨维度组合", () => {
  const cat = new Map([["007", { aliases: ["二代耳机"] }]]);
  const q = { value: "二代耳机", stars: [1, 2], variants: ["黑色", "白色"] };
  const rows = [a, { ...b, reply: { status: "manual" } }, c];
  assert.equal(ids(rows, q, cat).length, 2);
  assert.deepEqual(ids(rows, { ...q, variants: ["黑色"] }, cat), ["101"]);
  assert.deepEqual(ids(rows, { ...q, reply: "manual" }, cat), ["102"]);
});
test("S06、S08 当地午夜前后，未知日期，保存的相对日期再次计算", () => {
  const rows = [
    a,
    record({ reviewId: "102", createdAt: now - 5000, modifiedAt: now }),
    record({ reviewId: "103", createdAt: null }),
  ];
  assert.deepEqual(ids(rows, { range: "1" }), ["101"]);
  assert.deepEqual(ids(rows, { range: "unknown" }), ["103"]);
  assert.deepEqual(ids(rows, { range: "1", time: "modified" }), ["102"]);
  assert.equal(query(rows, { range: "7" }, null, now + 7 * 86400000).result.length, 0);
});
test("S07 Excel 多列导入命中、重复、缺失和疑似精度丢失", () => {
  const result = batchLookup(
    list,
    ["x\t" + orderId, "y\t" + orderId, "x\t46", "z\t1.233E+14"].join("\r\n"),
    "order",
    1,
  );
  assert.equal(result.selected.length, 3);
  assert.deepEqual(
    result.report.map((x) => x.state),
    ["命中", "重复", "未命中", "格式异常"],
  );
});
test("T01、T03、T06 本文、追评和实发回复独立复用，内容变化只补译变化部分", () => {
  const row = structuredClone(a);
  row.translations.text = [{ input: event.text, language: "en", value: "破损" }];
  const changed = record({ rating: 1, extra: "again", platformReply: { count: 1, text: "Thank you" } }, row);
  assert.equal(pendingText(changed, "text"), "");
  assert.equal(pendingText(changed, "extra"), "again");
  assert.equal(pendingText(changed, "reply"), "Thank you");
  assert.equal(pendingText(c, "text"), "");
  assert.equal(pendingText(changed, "text", "ms"), event.text);
  const updated = record({ text: "fixed" }, changed);
  assert.equal(translation(updated, "text"), "");
  assert.equal(translation(updated, "text", 1), "破损");
});
test("O01、O02、O03 同单多评、缺号不猜测、人工关联和来源冲突", () => {
  assert.equal(ids(list, { scope: "order", order: orderId }).length, 3);
  const missing = record({ orderId: undefined });
  assert.throws(() => orderNavigation(missing, shop));
  assert.throws(() => applyAction(missing, { type: "link", id: orderId }));
  const verified = applyAction(missing, { type: "link", id: orderId, confirmed: true });
  const conflict = record({ orderId: "789" }, verified);
  assert.throws(() => orderNavigation(conflict, shop));
  assert.equal(ids([conflict], { field: "order", value: orderId }).length, 0);
  const unlinked = applyAction(conflict, { type: "unlink" });
  assert.equal(record({}, unlinked).order.id, undefined);
});
test("O04、O07 详情和查询页降级，拒绝跨域、串店、冲突参数与业务操作地址", () => {
  const link = orderNavigation(a, shop);
  assert.equal(orderTarget(link.url + "&token=secret", shop).url, link.url);
  assert.equal(orderTarget(link.url, sg), null);
  for (const bad of ["&shop_id=999", "&order_id=999", "&shop_region=SG", "&shop_id=101&seller_id=999"])
    assert.equal(orderTarget(link.url + bad, shop), null);
  assert.equal(orderTarget("https://seller-my.tiktok.com/order/refund?order_no=101", shop), null);
  assert.equal(orderNavigation(a, sg, "https://seller-sg.tiktok.com/order").copy, true);
  assert.equal(orderNavigation(a, sg).url, "");
});
test("店铺每次按页面重新识别，拒绝切店和标签页所属窗口改变", async () => {
  const identity = { windowId: 1, tabId: 2 };
  const browser = {
    tabs: {
      get: async () => ({ windowId: 1, id: 2, status: "complete", url: "https://seller-my.tiktok.com/product/rating" }),
    },
    scripting: { executeScript: async () => [{ frameId: 0, result: shop }] },
  };
  const ctx = await storeContext(identity, null, browser);
  assert.equal(ctx.kind, "rating");
  await assert.rejects(storeContext({ ...identity, windowId: 3 }, ctx.key, browser));
  browser.scripting.executeScript = async () => [{ frameId: 0, result: { ...shop, shopId: "102" } }];
  await assert.rejects(storeContext(identity, ctx.key, browser));
});
test("本机组件与平台 SQLite 真实回环通信，配对隔离、断线重试、版本及重复回执", async (t) => {
  const grant = { shop, enterprise: "sample", token: randomUUID() };
  const server = createReceiver(":memory:", [grant]);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const dir = await mkdtemp(join(tmpdir(), "autoreply-test-"));
  t.after(async () => {
    if (server.listening) server.close();
    await rm(dir, { recursive: true, force: true });
  });
  const url = "http://127.0.0.1:" + server.address().port;
  await mkdir(join(dir, "config"));
  const write = async (patch) =>
    writeFile(join(dir, "config", "review-sync.json"), JSON.stringify([{ ...grant, url, ...patch }]));
  const service = { reviewChannel: new ReviewChannel(dir), settings: {}, close() {}, cleanup() {} };
  const submit = (patch = {}) => dispatch(service, "review_submit", { ...body, ...patch });
  await write({});
  assert.equal(dispatch(service, "health", {}).reviewSyncVersion, 1);
  assert.deepEqual(await dispatch(service, "review_pair", { shop }), { enterprise: "sample" });
  const body = envelope({ item: { revision: 2, enterprise: "sample", eventId: "a" }, shop, row: a });
  const input = new PassThrough(),
    output = new PassThrough();
  const close = startHost(service, { input, output });
  t.after(close);
  const message = Buffer.from(JSON.stringify({ command: "review_submit", payload: body, requestId: "r1" }));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(message.length);
  const response = once(output, "data");
  input.write(header);
  input.write(message);
  const [frame] = await response;
  assert.equal(frame.readUInt32LE(), frame.length - 4);
  assert.deepEqual(JSON.parse(frame.subarray(4)), {
    ok: true,
    requestId: "r1",
    data: { accepted: true, eventId: "a", revision: 2 },
  });
  assert.equal(frame.includes(grant.token), false);
  assert.equal((await submit()).accepted, true);
  assert.deepEqual(await submit(), await submit());
  await assert.rejects(submit({ shop: sg }));
  await assert.rejects(submit({ enterprise: "wrong" }));
  await assert.rejects(submit({ eventId: "b", revision: 1 }));
  await assert.rejects(submit({ review: { ...body.review, rating: 1 } }));
  await assert.rejects(submit({ eventId: "bad", review: { ...body.review, cookie: "reject" } }));
  await write({ token: randomUUID() });
  await assert.rejects(submit());
  await write({ url: "http://example.org" });
  await assert.rejects(submit());
  await write({});
  await new Promise((resolve) => server.close(resolve));
  await assert.rejects(submit(), /平台连接失败/);
});
