// Offline browser regression. Chrome uses a fresh, disposable profile. All network requests are intercepted.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdirSync, readFileSync, existsSync } from "node:fs";
import { emptyTask } from "../extension/model.js";
import { APP_VERSION, COST_TRACKING_VERSION } from "../extension/protocol.js";
import { CATEGORY_RULES_VERSION } from "../extension/categories.js";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({
  headless: true,
  executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe",
});
const out = "output/playwright/reviews";
mkdirSync(out, { recursive: true });
const policy = JSON.parse(readFileSync("extension/manifest.json", "utf8")).content_security_policy.extension_pages;
const origin = "http://localhost:8765";
const shop = { platform: "tiktok_shop", market: "MY", shopId: "101" };
const orderId = "001234567890123456789";
const errors = [];
const page = await browser.newPage({ viewport: { width: 340, height: 810 }, reducedMotion: "reduce" });
page.setDefaultTimeout(5000);
page.on("pageerror", (e) => {
  errors.push(e.message);
  console.error(e.stack);
});
page.on("console", (m) => {
  if (m.type() === "error") errors.push(m.text());
});
page.on("dialog", (d) => d.accept());
await page.route("**/*", (route) => {
  const url = new URL(route.request().url()),
    path = "extension" + url.pathname;
  if (url.origin !== origin || !/^[\/\w.-]+$/.test(url.pathname) || !existsSync(path)) {
    errors.push("blocked " + url.origin);
    return route.abort();
  }
  return route.fulfill({ path, headers: { "content-security-policy": policy } });
});
const initial = {
  contextId: "panel1",
  taskId: "task1",
  bindingRevision: 1,
  bound: false,
  valid: true,
  pageReady: true,
  source: { url: "https://seller-my.tiktok.com/product/rating", title: "商品评分" },
  state: { ...emptyTask(), mode: "llm", reviewSource: shop, revision: 1 },
  component: {
    status: "ready",
    message: "本机组件已就绪",
    componentVersion: APP_VERSION,
    canSaveKey: true,
    costTrackingVersion: COST_TRACKING_VERSION,
    categoryRulesVersion: CATEGORY_RULES_VERSION,
  },
};
await page.addInitScript(
  ({ shop, initial, orderId }) => {
    const listeners = [],
      session = {},
      stub = { addListener() {} };
    const identity = { tabId: 1, windowId: 5 };
    let n = 1;
    let catalogFixture = [{ id:"archive-catalog", name:"二代耳机", aliases:["Daily"], productIds:["701"], details:"已绑定资料", version:1 }];
    let catalogRevision = 1;
    const tabs = new Map([[1, { id: 1, windowId: 5, status: "complete", url: initial.source.url }]]);
    const calls = [],
      commands = [],
      errors = [];
    let loaded;
    async function boot() {
      const db = await import("/storage/archive.js"),
        { Operations } = await import("/core/operations.js");
      const { shopKey } = await import("/product-catalog.js");
      const { day } = await import("/core/store-context.js");
      const key = shopKey(shop);
      const native = {
        request: async (cmd, payload) => {
          if (cmd !== "translate_preview") throw Error("禁止外发");
          calls.push(payload.text);
          return {
            translatedText: payload.text.includes("case") ? "耳机外壳破损" : "商品与描述不符",
            sourceLanguage: "en",
          };
        },
      };
      const coordinator = {
        native,
        owner: () => null,
        catalog: { read: async () => ({ products: [{ name: "二代耳机", aliases: ["Daily"], productIds: ["701"] }] }) },
      };
      const ops = new Operations(coordinator);
      const fixture = [
        { reviewId: "11", rating: 1, text: "The case arrived broken", variant: "白色" },
        { reviewId: "12", rating: 2, text: "Wrong colour", variant: "黑色" },
        { reviewId: "13", rating: 5, text: "好评", variant: "黑色", platformReply: { count: 1, text: "谢谢" } },
        { reviewId: "14", rating: 3, text: "Needs improvement", variant: "灰色", orderId: undefined },
      ].map((r, i) => ({
        orderId,
        createdAt: Date.now() - i * 60000,
        product: { productId: "701", skuId: "71" + i, title: "无线降噪耳机 Pro", variant: r.variant },
        ...r,
      }));
      await db.updateMeta(key, () => ({
        enabled: true,
        shop,
        daily: day(),
        baseline: true,
        coverage: [{ from: day(Date.now(), -14), to: day(), count: 4 }],
      }));
      await db.ingest(key, fixture);
      await db.ingest(key, [{ ...fixture[3], rating: 4, text: "Much better now" }]);
      const shared = {
        ops,
        db,
        key,
        native,
        fixture,
        tabs,
        identity,
        calls,
        errors,
        session,
        commands,
        orderId,
        coordinator,
        shop,
      };
      window.env = shared;
      return shared;
    }
    window.chrome.runtime = {
      id: "fixture",
      onMessage: { addListener: (f) => listeners.push(f) },
      connect: () => ({ postMessage() {}, onMessage: stub, onDisconnect: stub }),
      sendMessage: async (m) => {
        if (m.type === "HELLO") return { ok: true, snapshot: initial };
        if (m.type === "PRODUCTS") {
          const shopKey = JSON.stringify(["tiktok_shop", "MY", "101"]);
          if (m.action === "SCAN_LINKS") return { ok:true, shop:shopKey, links:[
            {productId:"701",title:"二代耳机"}, {productId:"702",title:"Daily wireless headset"}] };
          if (m.action === "BIND_MATCHES") {
            for (const a of m.payload.assignments) catalogFixture.find(p=>p.id===a.profileId).productIds.push(a.productId);
            catalogRevision++;
          }
          return {
            ok: true,
            revision: catalogRevision,
            products: catalogFixture,
            categoryIds: [],
            shop: shopKey,
          };
        }
        if (m.type === "UPDATE_SETTINGS") return { ok: true, settings: { port: 54345 } };
        if (m.type === "ARCHIVE_CHANGED" || m.type === "ARCHIVE_CONTEXT") {
          for (const fn of listeners) fn(m);
          return;
        }
        if (m.type !== "ARCHIVE") {
          commands.push(m.type);
          return { ok: false };
        }
        loaded ||= boot();
        const { ops } = await loaded;
        try {
          return { ok: true, ...(await ops.run(identity, m)) };
        } catch (e) {
          errors.push(e.message);
          return { ok: false, error: e.message };
        }
      },
    };
    window.chrome.storage = {
      local: {
        get: async (k) => ({ [k]: structuredClone(session[k]) }),
        set: async (data) => Object.assign(session, structuredClone(data)),
        remove: async (k) => delete session[k],
      },
      session: {
        get: async (k) => ({ [k]: structuredClone(session[k]) }),
        set: async (data) => Object.assign(session, structuredClone(data)),
        remove: async (k) => delete session[k],
      },
    };
    window.chrome.tabs = {
      get: async (id) => tabs.get(id),
      create: async (data) => {
        const tab = { ...data, id: ++n, status: "complete" };
        tabs.set(n, tab);
        return tab;
      },
      update: async (id, patch) => {
        Object.assign(tabs.get(id), patch);
        if (patch.active) identity.tabId = id;
        return tabs.get(id);
      },
      remove: async (id) => tabs.delete(id),
    };
    window.chrome.scripting = {
      executeScript: async ({ func, args }) => [
        {
          frameId: 0,
          result:
            func.name === "inspectRatings"
              ? window.env?.inspect?.(args[1]) || { data: [], more: false, page: 1 }
              : func.name === "readOrderFacts"
                ? null
                : shop,
        },
      ],
    };
  },
  { shop, initial, orderId },
);
const act = (name, k, scope = "#view-archive") =>
  page
    .locator(scope + ' [data-a="' + name + '"]' + (k ? '[data-k="' + k + '"]' : ""))
    .first()
    .click();
const cards = page.locator("#view-archive .op-card");
const waitCount = async (n) =>
  page.waitForFunction((n) => document.querySelectorAll("#view-archive .op-card").length === n, n);
const submit = async () => {
  await page.locator("#op-dialog [type=submit]").click();
  await page.locator("#op-dialog").waitFor({ state: "hidden" });
};
const shot = async (name) => {
  for (const width of [320, 390, 480]) {
    await page.setViewportSize({ width, height: 810 });
    const overflow = await page.evaluate(() =>
      [...document.querySelectorAll("#view-archive,.op-card,.op-detail,#op-dialog,.op-head,.op-segments,.op-search")]
        .filter((n) => n.clientWidth && n.scrollWidth > n.clientWidth + 1)
        .map((n) => [n.className, n.scrollWidth, n.clientWidth]),
    );
    assert.deepEqual(overflow, [], name + " " + width + "px " + JSON.stringify(overflow));
    if (width === 390) await page.screenshot({ path: out + "/" + name + ".png" });
  }
};
try {
  await page.goto(origin + "/panel.html?tabId=1&windowId=5");
  await page.locator("#op-entry").waitFor();
  await page.locator("#tab-archive").click();
  await waitCount(4);
  await shot("all");
  assert.equal(await page.evaluate(() => env.calls.length), 0);
  await act("scope", "low");
  await waitCount(2);
  await page.locator("#op-search input").fill(orderId);
  await page.locator("#op-search input").press("Enter");
  await page.locator(".op-hit").first().waitFor();
  await act("more");
  await act("product", null, "#op-dialog");
  await page.locator("#product-form").waitFor();
  assert.equal(await page.locator("#product-name").inputValue(), "二代耳机");
  assert.equal(await page.locator("#business").inputValue(), "listings");
  await page.locator("#products-back").click();
  await page.locator(".op-hit").first().waitFor();
  assert.equal(await page.locator("#op-search input").inputValue(), orderId);
  await waitCount(2);
  await act("global");
  await waitCount(3);
  await act("back");
  await waitCount(2);
  await act("reset");
  await act("filters");
  await shot("filters");
  await page.locator("#op-dialog summary").filter({ hasText: "商品规格" }).click();
  await page.locator('#op-dialog [name=variants][value="黑色"]').check();
  await submit();
  await waitCount(1);
  await act("removeValue");
  await waitCount(2);
  await act("save");
  await page.locator("#op-dialog input[name=name]").fill("低星跟踪");
  await submit();
  await act("saved");
  await act("pinFilter", null, "#op-dialog");
  await act("dismiss", null, "#op-dialog");
  await act("bulk");
  await act("checkAll");
  await act("actions");
  await act("apply", "note", "#op-dialog");
  await page.locator("#op-dialog textarea").fill("等待仓库");
  await submit();
  assert.equal(await page.locator(".op-card .op-note").count(), 2);
  await act("checkAll");
  await act("translate");
  await submit();
  await page.waitForFunction(() => document.querySelectorAll(".op-card .op-zh").length === 2);
  assert.equal(await page.evaluate(() => env.calls.length), 2);
  assert.equal(await page.locator(".op-dot").count(), 2);
  await act("bulk");
  await shot("low");
  await act("detail", "11");
  await page.locator(".op-detail").waitFor();
  await page.waitForFunction(() => !document.querySelector(".op-detail .op-dot"));
  await act("apply", "start");
  await page.locator("#op-dialog [name=subject]").fill("换货进度");
  await page.locator("#op-dialog textarea").fill("已交接");
  await act("date", null, "#op-dialog");
  await submit();
  assert.equal(await page.locator(".op-detail .op-note").count(), 2);
  await act("editNote");
  await page.locator("#op-dialog textarea").fill("已核实");
  await submit();
  await shot("detail");
  await act("closeDetail");
  await act("scope", "follow");
  await waitCount(1);
  await act("scope", "up");
  await waitCount(1);
  await act("scope", "all");
  await act("batchFind");
  await page.locator("#op-dialog textarea").fill([orderId, orderId, "9999", "5.567E+17"].join("\n"));
  await submit();
  await waitCount(3);
  await act("report");
  assert.match(await page.locator("#op-dialog").innerText(), /格式异常/);
  await act("dismiss", null, "#op-dialog");
  await act("reset");
  await act("scope", "low");
  await act("pin");
  await page.locator("#view-archive").getByText("取消固定", { exact: true }).waitFor();
  await act("pin");
  await page.locator("#op-fix").waitFor();
  await page.locator("#tab-archive").click();
  await waitCount(2);
  await act("detail", "11");
  await act("order");
  await page.waitForFunction(() => env.identity.tabId !== 1);
  const navigate = () => page.evaluate(() => chrome.runtime.sendMessage({ type: "ARCHIVE_CONTEXT", tabId: 1 }));
  await navigate();
  await waitCount(3);
  await act("csv");
  await page.locator("#op-dialog [name=csv]").setInputFiles({
    name: "orders.csv",
    mimeType: "text/csv",
    buffer: Buffer.from(
      "Order ID,Shop ID,Market,Export time,Order Status\n" + orderId + ",101,MY,2023-01-01 12:00,已完成",
    ),
  });
  await submit();
  await page.getByText("订单 已完成 · 物流 未知 · 售后 未知").waitFor();
  await shot("order");
  await act("original");
  await page.waitForFunction(() => env.identity.tabId === 1);
  await navigate();
  await page.locator('.op-detail[data-row="11"]').waitFor();
  await act("sync");
  await shot("sync");
  assert.deepEqual(await page.evaluate(() => [env.commands, env.errors]), [[], []]);
  console.log(
    "PASS side panel · search, notes, translation, multi-select, follow-ups, same-order return · 320/390/480px",
  );
  await page.evaluate(async () => {
    const { db, key, fixture, shop, ops, native } = env;
    const { flush } = await import("/sync/upload.js");
    const { Translations } = await import("/shared/translation/queue.js");
    const { shopKey } = await import("/product-catalog.js");
    const { day } = await import("/core/store-context.js");
    const check = (ok, label) => {
      if (!ok) throw Error(label);
    };
    const wait = async (predicate) => {
      for (let n = 0; n < 150; n++) {
        if (await predicate()) return;
        await new Promise((r) => setTimeout(r, 20));
      }
      throw Error("后台操作超时");
    };
    const alt = { ...shop, market: "SG" },
      scope = shopKey(alt);
    await db.updateMeta(scope, () => ({ enabled: true, shop: alt }));
    await db.ingest(scope, fixture.slice(0, 2), { baseline: true });
    const row = () => db.getRow(scope, "11");
    check(!(await row()).unread && !(await row()).notes.length && !(await db.readMeta(scope)).prefs, "店铺串写");
    await db.setPair(scope, { enterprise: "test" });
    check((await db.countPending(scope)) === 2, "配对补传");
    await flush(scope, {
      request: async () => {
        throw Error("offline");
      },
    });
    check((await db.countPending(scope)) === 2 && !!(await db.readMeta(scope)).uploadError, "离线保留");
    await flush(scope, { request: async () => ({ accepted: true, eventId: "wrong", revision: 1 }) });
    check((await db.countPending(scope)) === 2, "不接受错误回执");
    const receipt = await db.pending(scope);
    const selected = (await db.pageRows(scope)).map(({ id, revision }) => ({ id, revision }));
    await db.ingest(scope, [{ ...fixture[0], rating: 2 }, fixture[2]]);
    await db.acknowledge(scope, receipt.item);
    check((await db.countPending(scope)) === 3, "迟到回执误删");
    const result = await db.batchAction(scope, selected, { type: "note", text: "内部" });
    check(
      result.changed === 1 && result.conflicts[0] === "11" && !(await db.getRow(scope, "13")).notes.length,
      "勾选快照",
    );
    const ack = { request: async (_, data) => ({ ...data, accepted: true }) };
    await flush(scope, ack);
    check(!(await db.countPending(scope)), "恢复补传");
    const rows = await db.pageRows(scope);
    await db.batchAction(scope, rows, { type: "note", text: "权限受限" });
    await flush(scope, {
      request: async (_, data) => {
        if (data.review.id === "11") throw Object.assign(Error("conflict"), { code: "REVIEW_RECORD" });
        return { ...data, accepted: true };
      },
    });
    check((await db.countPending(scope)) === 1, "单条冲突阻塞后续记录");
    await flush(scope, ack);
    check(
      (await db.ingest(scope, [{ ...fixture[0], rating: 2 }])) === 0 && !(await db.countPending(scope)),
      "未变重复提交",
    );
    await db.setPair(scope, null);
    await db.setPair(scope, { enterprise: "other" }).then(
      () => {
        throw Error("企业隔离");
      },
      () => {},
    );
    let done;
    const slow = new Translations({ request: () => new Promise((resolve) => (done = resolve)) }, () => {});
    const late = slow.translate(scope, { id: "11", field: "text" });
    await wait(() => !!done);
    await db.ingest(scope, [{ ...fixture[0], text: "changed" }]);
    done({ translatedText: "过时" });
    check(!(await late) && !(await row()).translations.text, "迟到译文");
    let state = "offline",
      attempts = 0;
    const t = new Translations(
      {
        request: async (_, p) => {
          attempts++;
          if (state === "offline") throw Object.assign(Error("offline"), { code: "TRANSLATION_NETWORK" });
          if (state === "fail" && p.text === "changed")
            throw Object.assign(Error("uncertain"), { code: "TRANSLATION_LANGUAGE_UNCERTAIN" });
          return { translatedText: "指定语言补译" };
        },
      },
      () => {},
    );
    const task = async () => (await db.readMeta(scope)).translation;
    await t.start(scope, { ids: ["11", "12", "13"] });
    await wait(async () => (await task()).status === "paused" && !t.active.size);
    check((await task()).cursor === 0, "断连进度");
    state = "fail";
    await t.control(scope, "resume");
    await wait(async () => (await task()).status === "done" && !t.active.size);
    check((await task()).failures.length === 1 && (await task()).done === 1, "隔离失败项");
    const before = attempts;
    state = "ready";
    await t.control(scope, "retry", "en");
    await wait(async () => (await task()).status === "done" && !t.active.size);
    check(attempts === before + 1 && !(await task()).failures.length, "仅重试失败");
    await t.start(scope, { ids: ["11", "12", "13"] });
    await wait(() => !t.active.size);
    check(attempts === before + 1, "复用已有译文");
    // A late translation cannot cross a pause/cancel or replace a revised original.
    let release;
    const paused = new Translations({ request: () => new Promise((r) => (release = r)) }, () => {});
    await paused.start(scope, { ids: ["11", "12"], fields: ["text"], force: true });
    await wait(() => !!release);
    await paused.control(scope, "pause");
    release({ translatedText: "不应写入" });
    await wait(() => !paused.active.size);
    check((await task()).cursor === 0 && (await task()).status === "paused", "暂停未保存断点");
    await paused.control(scope, "cancel");
    check((await task()).status === "cancelled", "取消失败");
    const restarted = new Translations(native, () => {});
    await restarted.control(scope, "resume");
    await wait(() => !restarted.active.size);
    check((await task()).cursor === 2 && (await task()).status === "done", "重启恢复");
    const ctx = { tab: env.tabs.get(1), key, shop };
    let pages = 0;
    env.inspect = (page) => {
      pages++;
      return {
        page,
        more: page === 1,
        data:
          page === 1
            ? [{ ...fixture[0], reviewId: "30", platformReply: { count: 1, text: "done" } }]
            : [{ ...fixture[1], reviewId: "31" }],
      };
    };
    await ops.history.start(ctx, { kind: "history" });
    await wait(() => !ops.history.running.size);
    check(
      !(await db.getRow(key, "30")).unread && (await db.getRow(key, "30")).reply.status === "posted" && pages === 2,
      "已回复基线",
    );
    await db.updateMeta(key, (m) => ({ ...m, daily: "" }));
    await ops.history.start(ctx, { kind: "daily" });
    await wait(() => !ops.history.running.size);
    await ops.history.start(ctx, { kind: "daily" });
    check(pages === 4 && (await db.readMeta(key)).daily === day(), "当天重复补查");
    check(!(await db.getRow(scope, "30")), "跨店历史");
    const beforeChange = Date.now() - 1;
    await db.ingest(scope, [{ ...fixture[0], text: "newest" }]);
    await db.ingest(scope, [fixture[0]], { loadedAt: beforeChange });
    check((await row()).versions.at(-1).text === "newest", "陈旧标签覆盖最新记录");
    const revision = (await db.readMeta(scope)).sequence;
    const bulk = Array.from({ length: 205 }, (_, idx) => ({ ...fixture[0], reviewId: "x" + idx }));
    await db.ingest(scope, bulk);
    let after = revision,
      n = 0;
    for (;;) {
      const page = await db.updatedRows(scope, after);
      if (!page.length) break;
      after = page.at(-1).sequence;
      n += page.length;
    }
    check(n === 205, "增量索引跨页遗漏");
    const historical = [];
    env.inspect = (p) => {
      historical.push(p);
      if (p === 2 && historical.length === 2) throw Error("fixture interrupted");
      return { page: p, more: p !== 2, data: [{ ...fixture[0], reviewId: "50" + p }] };
    };
    await ops.history.start(ctx, { kind: "history" });
    await wait(() => !ops.history.running.size);
    check((await db.readMeta(key)).job.status === "paused" && (await db.readMeta(key)).job.page === 2, "历史同步中断");
    await ops.history.start(ctx, { kind: "resume" });
    await wait(() => !ops.history.running.size);
    check(historical.join(",") === "1,2,2" && (await db.readMeta(key)).job.status === "done", "历史断点恢复");
    const owner = { tabId: 99 };
    env.coordinator.owner = () => owner;
    env.coordinator.catalogSource = () => alt;
    const tabId = [...env.tabs.values()].find((x) => x.url.includes("order_no")).id;
    const source = { windowId: 5, tabId };
    await ops.run(source, { action: "open" }).then(
      () => {
        throw Error("跨店在途任务");
      },
      () => {},
    );
    env.coordinator.catalogSource = () => shop;
    check((await ops.run(source, { action: "open" })).readOnly, "订单页只读");
    await ops.run(source, { action: "batch", key, payload: { selected: [], action: { type: "note" } } }).then(
      () => {
        throw Error("只读写入");
      },
      () => {},
    );
    env.coordinator.owner = () => null;
    const original = { tabId: 1, windowId: 5 };
    const request = { action: "order", key, payload: { id: "11", list: true, orderId: env.orderId } };
    const beforeQuery = env.tabs.size;
    const query = await ops.run(original, request);
    check(query.copy === env.orderId && query.query && env.tabs.size === beforeQuery, "查询页应先复制再离开原标签");
    request.payload.copied = true;
    await ops.run(original, request);
    check(new URL(env.tabs.get(env.identity.tabId).url).pathname === "/order", "查询页降级");
    await ops.run({ ...original, tabId: env.identity.tabId }, { action: "back", key });
    check(env.identity.tabId === 1, "返回查询来源");
    request.payload.orderId = "999";
    await ops.run(original, request).then(
      () => {
        throw Error("旧订单号跳转");
      },
      () => {},
    );
    check(!env.commands.length, "历史扫描触发发布");
  });
  assert.deepEqual(errors, []);
  await page.locator("#business").selectOption("listings");
  await page.locator("#tab-products").click();
  await page.locator("#match-product-links").click();
  await page.locator("#match-links-list input:checked").waitFor();
  assert.equal(await page.locator("#match-links-list input:checked").count(),1);
  await page.locator("#save-matched-links").click();
  await page.locator("#match-links-dialog").waitFor({state:"hidden"});
  await page.getByText("已绑定 2 个 ID").waitFor();
  console.log(
    "PASS IndexedDB · same IDs in MY/SG, late acknowledgements, offline replay, stale selections, translation retry, daily scan",
  );
} catch (e) {
  await page.screenshot({ path: out + "/failure.png" });
  console.error(
    await page.evaluate(() => ({
      toast: document.querySelector("#toast")?.innerText,
      errors: window.env?.errors,
      unexpected: window.env?.commands,
    })),
  );
  throw e;
} finally {
  await browser.close();
}
