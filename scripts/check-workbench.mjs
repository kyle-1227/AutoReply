import { listingsChecks } from "./listings-checks.mjs";
// From the repo root run node scripts/check-workbench.mjs [--compare] with local Chrome and Playwright Core.
// --compare reads the v0.10.4 UI directly from the local Git tag. The browser uses a fresh profile.
// NODE_PATH can point at an existing Playwright install. No page or image requests leave the fixture.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { emptyTask } from "../extension/model.js";
import { shopKey } from "../extension/product-catalog.js";
import { usdUnits } from "../extension/cost-store.js";
import { APP_VERSION, COST_TRACKING_VERSION } from "../extension/protocol.js";
import { CATEGORY_RULES_VERSION } from "../extension/categories.js";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH || "C:/Program Files/Google/Chrome/Application/chrome.exe", headless: true });
const policy = JSON.parse(readFileSync("extension/manifest.json", "utf8")).content_security_policy.extension_pages;
const out = "output/workbench";
mkdirSync(out, { recursive: true });
const shop = { platform: "tiktok_shop", market: "MY", shopId: "101" };
const products = ["便携式榨汁杯", "不锈钢保温杯", "厨房收纳架", "手冲咖啡壶", "玻璃保鲜盒", "折叠沥水篮", "便携餐具套装"].map((name, i) => ({
  name, id: "product-" + i, version: i + 1, aliases: [i === 0 ? "Mini Blender" : "Daily " + i],
  skuNotes: i === 0 ? "薄荷绿 / 奶油白，350 ml" : "", categoryId: i === 2 ? "home" : "kitchen",
  details: "使用前请清洗杯身。加入切块水果及常温饮用水，请勿超过最高水位线。",
  productIds: Array.from({ length: [5, 3, 0, 2, 1, 2, 1][i] }, (_, j) => "17296655677010000" + i + j),
}));
const manual = [
  [8, 0, 2, "The item arrived damaged and I cannot use it.", "after_sales", "请核实商品损坏和售后处理情况。"],
  [17, 1, 3, "Can I use this for hot water?", "product", "缺少适用温度说明。"],
  [21, 2, 4, "Good but smaller than expected.", "operator", "请核实商品尺寸。"],
  [26, 3, 2, "The lid gets too hot to touch.", "risk", "请核实使用安全问题。"],
  [32, 4, 4, "Boleh guna dalam microwave?", "product", "请确认能否放入微波炉。"],
  [33, 5, 3, "Tak sama macam gambar", "general", "需要进一步确认图片。"],
  [38, 6, 5, "Thank you", "operator", "由运营确认。"],
];
function snapshot() {
  const state = { ...emptyTask(), revision: 1, mode: "llm", reviewSource: shop, status: "running", currentId: "r46", pagination: { total: 312, readCount: 312 } };
  for (let n = 1; n <= 312; n++) {
    const record = manual.find(item => item[0] === n);
    const product = products[record?.[1] || 0];
    const text = record?.[3] ?? ["Barang sampai cepat, puas hati!", "Good quality, easy to use", "包装完整，发货很快", "", "Blends fruit perfectly!", "Sangat berbaloi, terima kasih."][(n + 2) % 6];
    const status = record ? "manual" : n <= 2 ? "skipped" : n <= 45 ? "replied" : n === 46 ? "processing" : n >= 310 ? "approved" : "pending";
    const row = { id: "r" + n, source: shop, status, text, attachments: [], reply: "", queueOrder: n,
      platformReview: { reviewId: String(n), rating: record?.[2] || 5, product: {
        productId: product.productIds[0] || "98", skuId: "87654321000123", title: product.name, variant: null,
      } },
    };
    if (status === "approved") Object.assign(row, { confirmation: { version: 2 }, reply: "Thank you for your feedback!" });
    if (record) Object.assign(row, { manualCategory: record[4], manualSource: record[4], manualReason: record[5] });
    if (n === 21) row.handling = { text: "Thank you!", notes: "已核实", version: 2 };
    state.reviews.push(row);
  }
  return {
    contextId: "context", taskId: "task", bindingRevision: 1, bound: true, pageReady: true, valid: true,
    source: { title: "TikTok Shop · 商品评分", url: "https://seller-my.tiktok.com/product/rating" },
    component: { status: "ready", message: "本机组件已就绪", canSaveKey: true, componentVersion: APP_VERSION,
      costTrackingVersion: COST_TRACKING_VERSION, categoryRulesVersion: CATEGORY_RULES_VERSION },
    catalogLocked: true, state, costs: { revision: 2, taskId: "task", shop: shopKey(shop), enabledAt: Date.now(),
      task: { amount: usdUnits(0.01264) }, total: { amount: usdUnits(0.0872) } },
  };
}

const errors = [];
async function fixture(old = false) {
  const page = await browser.newPage({ viewport: { width: 320, height: 760 }, reducedMotion: "reduce" });
  const data = snapshot(), messages = [], catalog = structuredClone(products);
  const send = async () => {
    data.state.revision++;
    await page.evaluate(s => window.events.forEach(fn => fn({ type: "STATE_CHANGED", snapshot: s })), data);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  };
  let accept = true;
  page.setDefaultTimeout(4000);
  page.on("pageerror", e => { errors.push(e.message); console.error(e.stack); });
  page.on("dialog", d => accept ? d.accept() : d.dismiss());
  page.on("console", msg => { if (msg.type() === "error") errors.push(msg.text()); });
  await page.route("**/*", async route => {
    const u = new URL(route.request().url()), path = "extension" + u.pathname;
    if (u.origin !== "http://localhost:8765" || !/^\/[\w./-]+$/.test(u.pathname) || !existsSync(path)) {
      errors.push("Blocked " + u.origin);
      return route.abort();
    }
    if (!old) return route.fulfill({ path, headers: { "content-security-policy": policy } });
    const contentType = { js: "text/javascript", html: "text/html", css: "text/css", svg: "image/svg+xml", png: "image/png" }[path.split(".").pop()];
    return route.fulfill({ contentType, body: execFileSync("git", ["show", "v0.10.4:" + path]) });
  });
  await page.exposeFunction("mockSend", async m => {
    messages.push(m);
    const { payload, command } = m;
    if (m.type === "BUSY_STATE") return { ok: true, busy: data.busy };
    if (m.type === "UPDATE_SETTINGS") return { ok: true, settings: { port: 54345 } };
    if (m.type === "HELLO") return { ok: true, snapshot: data };
    if (m.type === "TRANSLATION") return { ok: true, port: 5000, sourceLanguage: "en", translatedText: "商品到货时已经损坏，无法使用。" };
    if (m.type === "PRODUCTS" && m.action === "SCAN_LINKS") return { ok: true, shop: shopKey(shop), links: [
      { productId: products[0].productIds[0], title: "便携式榨汁杯 · 奶油白" },
      { productId: "17296655677010800", title: "Mini Blender · 薄荷绿" },
    ] };
    if (m.type === "PRODUCTS" && m.action === "SAVE") {
      const existing = catalog.find(p => p.id === payload.id);
      assert(existing && !data.catalogLocked && existing.version === payload.version);
      existing.version++;
      existing.details = payload.details;
    }
    if (m.type === "PRODUCTS") return {
      ok: true, products: data.state.reviewSource?.shopId === "102" ? [] : catalog,
      categoryIds: ["kitchen", "food", "home"], revision: 1, shop: shopKey(data.state.reviewSource || shop), locked: data.catalogLocked,
    };
    if (m.type === "UPDATE_CHECK") return { ok: true, update: { version: APP_VERSION, componentVersion: APP_VERSION, message: "当前已是最新正式版本。" } };
    if (["RETURN_SOURCE", "SUSPEND", "FLOATING_RESTORE"].includes(m.type)) return { ok: true };
    if (m.type !== "COMMAND") {
      errors.push("Unexpected message " + m.type);
      return { ok: false };
    }
    if (command === "READ_REVIEWS") {
      Object.assign(data.state, { mode: "llm", reviewSource: shop, pagination: { total: 2 }, reviews: snapshot().state.reviews.slice(49, 51) });
    }
    if (command === "MANUAL_DRAFT") {
      const row = data.state.reviews.find(r => r.id === payload.id);
      row.handling = { ...payload, version: payload.version + 1 };
    }
    if (command === "PRODUCT_DRAFT") data.productDraft = payload;
    if (command === "QUEUE_MANUAL") {
      const row = data.state.reviews.find(r => r.id === payload.id);
      Object.assign(row, { status: "approved", confirmation: { version: payload.version }, reply: payload.text, queueOrder: 500 });
    }
    if (command === "PAUSE") Object.assign(data.state, { status: "paused", reading: false, currentId: null });
    if (command === "END") {
      data.bound = false;
      data.state.status = "ended";
      data.state.currentId = null;
    }
    if (command === "START") data.state.status = "running";
    data.state.revision++;
    return { ok: true, snapshot: data };
  });
  await page.addInitScript(() => {
    const stub = { addListener() {} };
    window.events = [];
    window.portReplies = [];
    window.chrome.runtime = {
      sendMessage: m => window.mockSend(m),
      onMessage: { addListener: fn => window.events.push(fn) },
      connect: () => ({
        onMessage: { addListener: fn => { window.panelMessage = fn; } },
        onDisconnect: stub,
        postMessage: message => window.portReplies.push(message),
      }),
    };
  });
  const click = async id => {
    if (id.startsWith("tab-") && await page.locator("#business").count() && !await page.locator("#" + id).isVisible())
      await page.selectOption("#business", id === "tab-products" ? "listings" : "reviews");
    await page.locator("#" + id).click();
  };
  const shot = async name => {
    await page.mouse.move(0, 0);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: out + "/" + (old ? "old-" : "") + name + ".png" });
  };
  await page.goto("http://localhost:8765/panel.html");
  await page.locator("#task-content").waitFor();
  return { page, click, shot, send, data, messages, confirm: value => { accept = value; } };
}
async function preview(old) {
  const { page, click, shot, data, send } = await fixture(old);
  await shot("tasks");
  await click("tab-manual");
  await shot("inbox");
  await page.locator("#manual-list [data-action=handle]").first().click();
  await page.waitForFunction(() => document.getElementById("manual-match").textContent.includes("商品 ID"));
  await shot("manual");
  if (old) {
    await click("tab-add");
    await page.fill("#review-text", "Demo review");
    await page.check("#manual-check");
    await page.evaluate(() => window.scrollTo(0, 0));
    await shot("add");
    data.catalogLocked = false;
    data.state.status = "paused";
    data.state.currentId = null;
    await send();
    await click("open-products");
    await page.waitForFunction(() => document.getElementById("product-count").textContent === "7");
    await shot("products");
    await click("products-back");
    await click("tab-tasks");
    data.catalogLocked = true;
    data.state.status = "running";
    data.state.currentId = "r46";
    await send();
    await click("open-updates");
    await page.getByText("当前已是最新正式版本。").waitFor();
    await shot("updates");
  } else {
    await page.fill("#handling-notes", "已联系买家，请表达歉意并提醒查看私信。");
    await page.fill("#handling-reply", "We're sorry your item arrived damaged. Please check your messages so we can help.");
    await page.getByText("草稿已保存", { exact: true }).waitFor();
    await page.evaluate(() => { const main = document.querySelector("main"); main.scrollTop = main.scrollHeight; document.activeElement.blur(); });
    await shot("draft");
  }
  await page.close();
}

const widths = [270, 280, 320, 360, 420, 480];
let layouts = 0;
async function checkLayout(page, stage, firstScreen = false) {
  const issues = await page.evaluate(first => {
    const main = document.querySelector("main");
    const errors = [];
    if (document.documentElement.scrollWidth > innerWidth || main.scrollWidth > main.clientWidth + 1) errors.push("overflow " + [...main.querySelectorAll("*")].filter(n => n.getBoundingClientRect().right > innerWidth).slice(0,6).map(n => n.id || n.className));
    const visible = node => node.getClientRects().length && node.checkVisibility();
    for (const item of document.querySelectorAll("button,dialog,.stat-value,.cost-value,.menu,.review-summary,.case-actions,.source-card,.tab-count,footer")) {
      if (!visible(item)) continue;
      const r = item.getBoundingClientRect();
      if (r.left < -1 || r.right > innerWidth + 1 || item.scrollWidth > item.clientWidth + 2) errors.push(item.id || item.className);
    }
    const bottom = [...document.querySelectorAll("footer")].filter(visible);
    if (bottom.length > 1 || bottom.some(el => el.getBoundingClientRect().top < main.getBoundingClientRect().bottom - 1)) errors.push("dock overlap");
    if (first) {
      const nodes = [...document.querySelectorAll(".stat-value,.cost-value,#current-text"), document.querySelector("#review-list summary")];
      if (nodes.length !== 10 || nodes.some(node => !visible(node) || node.getBoundingClientRect().bottom > main.getBoundingClientRect().bottom)) errors.push("first screen");
    }
    return errors;
  }, firstScreen);
  assert.deepEqual(issues, [], stage + " at " + page.viewportSize().width + "px " + issues.join(", "));
  layouts++;
}
async function sizes(page, shot, name, firstScreen = false) {
  for (const width of widths) {
    await page.setViewportSize({ width, height: 760 });
    await checkLayout(page, name, firstScreen);
    if (["tasks", "manual", "products"].includes(name) || width === 320) await shot(name + "-" + width);
  }
  await page.setViewportSize({ width: 320, height: 760 });
}
async function navigation() {
  const { page, click, shot, send, data, messages, confirm } = await fixture();
  const visible = selector => page.locator(selector).isVisible();
  const text = id => page.locator("#" + id).textContent();
  const resize = (stage, first) => sizes(page, shot, stage, first);
  await resize("tasks", true);
  assert.equal(await text("task-cost"), "$0.012640");
  assert.equal(await text("shop-cost"), "$0.087200");
  assert.equal(await text("run-button"), "立即暂停");
  await click("source-button");
  await page.locator("#source-url").waitFor();
  await checkLayout(page, "source");
  await page.keyboard.press("Escape");
  await click("task-more");
  assert(await visible("#end-button"));
  await shot("task-menu");
  await page.keyboard.press("Escape");
  await click("settings-button");
  await shot("settings");
  await click("open-updates");
  await page.getByText("当前已是最新正式版本。").waitFor();
  await shot("updates");
  await resize("update-dialog");
  await page.locator("#update-connection summary").click();
  await resize("connection");
  await page.locator("[data-close=update-dialog]").click();
  await click("settings-button");
  await click("open-account");
  await resize("account");
  await page.locator("[data-cancel=cancel-account]").click();
  assert(!await visible("#account-dialog"));
  await page.locator(".review-summary").first().click();
  data.state.reviews.at(-5).text = "Updated review";
  await send();
  assert(await visible(".queue-item[open] .review-card"));
  await page.selectOption("#review-filter", "approved");
  await page.locator(".review-summary").first().click();
  await resize("approved");
  await click("quick-add");
  assert(!await visible("footer.control-dock"));
  await page.fill("#review-text", "Demo review");
  await page.check("#manual-check");
  await resize("add");
  await shot("add");
  await page.locator("#view-add .back").click();
  assert.equal(await page.inputValue("#review-filter"), "approved");
  await page.selectOption("#review-filter", "all");
  await click("tab-tasks");
  await page.keyboard.press("ArrowRight");
  assert(await page.locator("#tab-manual").evaluate(el => el.matches(":focus-visible") && getComputedStyle(el).outlineStyle !== "none"));
  assert(!await visible("footer.control-dock") && await visible("#pause-inline"));
  assert.equal(await page.locator("#manual-list button").nth(2).innerText(), "继续处理");
  await resize("inbox");
  await page.locator("#manual-list button").first().click();
  await resize("manual");
  assert(await visible(".manual-dock") && !await visible("#manual-ids"));
  await page.locator("#review-tools .icon-button").click();
  await page.locator("#language-options").waitFor();
  await shot("translation-options");
  await click("translation-settings");
  await resize("translation-settings");
  await page.locator("[data-cancel=translation-cancel]").click();
  await page.locator("#review-tools .text-button").click();
  await page.locator("#review-translation .translation-result").waitFor();
  await shot("translation");
  await page.fill("#handling-reply", "Please check your inbox.");
  await page.getByText("草稿已保存", { exact: true }).waitFor();
  await page.locator("#handling-reply").evaluate(el => el.setSelectionRange(3, 5));
  data.state.reviews[46].status = "manual";
  await send();
  assert.deepEqual(await page.locator("#handling-reply").evaluate(el => [el === document.activeElement, el.selectionStart, el.selectionEnd, el.value]),
    [true, 3, 5, "Please check your inbox."]);
  assert(await visible("#review-translation .translation-result"));
  await page.locator("#reply-tools .text-button").click();
  await page.locator("#reply-translation .translation-result").waitFor();
  await page.fill("#handling-reply", "Edited.");
  assert(!await visible("#reply-translation .translation-result"));
  await click("manual-publish");
  await page.waitForFunction(() => document.getElementById("manual-number").textContent.includes("017"));
  assert.equal(messages.filter(m => m.command === "QUEUE_MANUAL").length, 1);
  assert.equal(messages.find(m => m.command === "QUEUE_MANUAL").payload.text, "Edited.");
  assert(!messages.some(m => ["READ_REVIEWS", "START", "LOCATE_MANUAL"].includes(m.command)));
  await click("tab-products");
  await page.locator(".product-row").first().waitFor();
  assert(!await visible("#product-form") && !await visible(".manual-dock"));
  assert(await page.locator("#new-product").isDisabled());
  await page.locator(".product-row").first().click();
  await page.locator("#product-readonly").waitFor();
  await resize("product-readonly");
  assert(!messages.some(m => m.command === "PRODUCT_DRAFT"));
  await click("products-back");
  await click("pause-inline");
  await page.locator("#pause-inline").waitFor({ state: "hidden" });
  assert.equal(messages.at(-1).command, "PAUSE");
  data.catalogLocked = false;
  await send();
  await resize("products");
  await shot("products");
  for (const query of ["榨汁", "BLENDER", products[0].productIds[1]]) {
    await page.fill("#product-search", query);
    assert.equal(await page.locator(".product-row").count(), 1);
  }
  await page.fill("#product-search", "not-a-real-product");
  assert(await visible("#products-empty"));
  await page.fill("#product-search", "");
  await click("catalog-more");
  await shot("backup");
  await page.keyboard.press("Escape");
  await click("open-categories");
  await page.locator("#view-categories").waitFor();
  await resize("categories");
  await click("categories-back");
  await page.locator(".product-row").first().click();
  await page.locator("#product-name").blur();
  await resize("product-editor");
  await shot("editor");
  await click("product-more");
  assert(await visible("#delete-product"));
  await page.keyboard.press("Escape");
  await page.evaluate(() => { const main = document.querySelector("main"); main.scrollTop = main.scrollHeight; });
  await shot("editor-details");
  await click("recognize-product-ids");
  await page.locator(".product-link-option").first().waitFor();
  await resize("link-picker");
  await page.locator("[data-close=product-link-dialog]").click();
  await page.fill("#product-name", "尚未保存的名称");
  await click("products-back");
  await page.locator("#resume-product").waitFor();
  confirm(false);
  await page.locator(".product-row").nth(1).click();
  assert(await visible("#catalog-list"));
  await click("resume-product");
  assert.equal(await page.inputValue("#product-name"), "尚未保存的名称");
  await click("products-back");
  confirm(true);
  await click("new-product");
  assert.equal(await page.inputValue("#product-name"), "");
  await page.fill("#product-name", "New draft");
  await click("tab-tasks");
  assert.equal(await text("run-button"), "继续生成并发布");
  await click("tab-products");
  await click("resume-product");
  assert.equal(await page.inputValue("#product-name"), "New draft");
  await click("tab-tasks");
  await click("run-button");
  await page.waitForFunction(() => document.getElementById("run-button").textContent.includes("暂停"));
  await click("run-button");
  await page.waitForFunction(() => document.getElementById("run-button").textContent.includes("继续"));
  await click("suspend-button");
  assert.equal(messages.at(-1).type, "SUSPEND");
  await page.evaluate(() => window.panelMessage({ type: "UPDATE_FLUSH", jobId: "j" }));
  assert.deepEqual(await page.evaluate(() => window.portReplies), [{ type: "UPDATE_UI_READY", jobId: "j", ok: true }]);
  await page.reload();
  await click("tab-products");
  await click("resume-product");
  assert.equal(await page.inputValue("#product-name"), "New draft");
  await click("products-back");
  await page.fill("#product-search", "Mini");
  data.bindingRevision++;
  data.taskId = "other-shop-task";
  data.productDraft = {};
  data.state = { ...emptyTask(), revision: 10, mode: "llm", reviewSource: { ...shop, shopId: "102" } };
  await send();
  await page.waitForFunction(() => document.getElementById("source-title").textContent.includes("102"));
  assert.equal(await page.inputValue("#product-search"), "");
  await page.locator("#products-empty").waitFor();
  assert.equal(await page.locator(".product-row").count(), 0);
  assert(await page.locator("#resume-product").isHidden());
  await click("tab-manual");
  assert(await page.locator("#manual-detail").isHidden());
  assert.equal(await page.inputValue("#handling-reply"), "");
  await page.close();
}

async function edgeCases() {
  const { page, click, shot, data, send, messages } = await fixture();
  const current = data.state.reviews[45];
  const resize = (stage, first) => sizes(page, shot, stage, first);
  current.attachments = [1,2].map(id => ({ id: "i" + id, name: "素材 " + id, kind: "image", url: "icons/icon-48.png" }));
  current.text = "包裹完好。Barang sampai cepat, good quality. ".repeat(10);
  current.platformReview.product.title = "榨汁杯" + "MiniBlender".repeat(12);
  current.reply = "Terima kasih! ".repeat(14);
  await send();
  await page.locator("#expand-current").waitFor();
  await resize("long-media", true);
  await click("expand-current");
  assert.equal(await page.locator("#expand-current").getAttribute("aria-expanded"), "true");
  await page.locator("#current-media button").first().click();
  await page.locator("#media-dialog").waitFor();
  await resize("media");
  await page.keyboard.press("Escape");
  await click("expand-current");
  await click("tab-manual");
  data.state.reviews[7].platformReview.product.skuId = "1234567890".repeat(10);
  data.state.reviews[7].manualReason = "需核实售后。".repeat(18);
  data.state.reviews[7].text = "สวัสดีครับ ดีมาก ".repeat(20);
  await send();
  await page.locator("#manual-list button").first().click();
  await click("manual-match");
  await resize("long-manual");
  await click("tab-tasks");
  await page.evaluate(() => {
    document.getElementById("main-content").scrollTop = 0;
    document.querySelectorAll(".stat-value").forEach(el => el.textContent = "123456");
    document.getElementById("progress-value").textContent = "123456/123456";
    document.getElementById("manual-tab-count").textContent = "1234";
  });
  await resize("large-counts");
  data.component = { ...data.component, status: "missing-key", message: "请在模型账户填写 API Key。", canSaveKey: true };
  data.state.error = "网络异常。请检查本机组件连接。" + "OfflineError".repeat(9);
  data.costs.task.pending = 123;
  data.costs.total.unknown = 12;
  data.costs.total.amount = "9999999999999999999999999999999";
  await send();
  await page.evaluate(() => { document.getElementById("main-content").scrollTop = 0; });
  await resize("errors");
  assert(await page.locator("#component-notice").isVisible());
  data.state = { ...emptyTask(), revision: data.state.revision };
  data.component = snapshot().component;
  data.bound = false;
  data.catalogLocked = false;
  await send();
  await resize("empty");
  await shot("empty");
  await click("read-reviews");
  await page.locator("#toast").waitFor();
  assert.equal(messages.at(-1).command, "READ_REVIEWS");
  assert(!messages.some(m => m.command === "START"));
  await page.locator("#run-button").waitFor();
  assert.equal(await page.innerText("#run-button"), "开始生成并发布");
  await click("task-more");
  await click("reread");
  await page.waitForFunction(() => !document.getElementById("read-reviews").disabled);
  assert.equal(messages.filter(m => m.command === "READ_REVIEWS").length, 2);
  data.state.reading = true;
  await send();
  assert.equal(await page.innerText("#run-button"), "立即暂停");
  assert(await page.locator("#task-more").isHidden());
  data.state.reading = false;
  data.state.reviews = snapshot().state.reviews.slice(-1);
  await send();
  assert.equal(await page.innerText("#run-button"), "开始发布定稿");
  data.state.status = "paused";
  data.bound = true;
  await send();
  assert.equal(await page.innerText("#run-button"), "继续发布定稿");
  await click("task-more");
  await click("end-button");
  await page.waitForFunction(() => document.getElementById("run-status").textContent === "已结束");
  assert.equal(messages.at(-1).command, "END");
  data.sourceAway = true;
  await send();
  await click("return-rating");
  assert.equal(messages.at(-1).type, "RETURN_SOURCE");
  data.sourceAway = false;
  data.state.reviews = [{ ...data.state.reviews[0], status: "replied", confirmation: null }];
  data.state.status = "completed";
  data.bound = false;
  await send();
  assert(await page.locator("#read-reviews").isVisible());
  data.busy = { sameShop: true, taskId: "other", title: "另一页" };
  await send();
  await resize("busy");
  assert(await page.locator(".control-dock").isHidden());
  assert(await page.locator("#manual-publish").isHidden());
  await page.goto("http://localhost:8765/busy.html");
  await page.locator("#return-source:enabled").waitFor();
  await shot("busy-popup");
  await page.addScriptTag({ url: "http://localhost:8765/floating.js" });
  await page.evaluate(() => window.events.forEach(fn => fn({ type: "FLOATING_SHOW", taskId: "other",
    summary: { revision: 10, status: "running", total: 312, completed: 45, manual: 7 } }, { id: chrome.runtime.id }, () => {})));
  const badge = page.locator("#autoreply-floating-badge .badge");
  const restore = badge.locator(".restore");
  const toggle = badge.locator(".toggle");
  const checkDock = async () => {
    const rect = await badge.boundingBox();
    assert(Math.abs(rect.x + rect.width - page.viewportSize().width) < 1);
    assert((await toggle.boundingBox()).x < (await restore.boundingBox()).x);
    assert(rect.y >= 8 && rect.y + rect.height <= page.viewportSize().height - 7);
    return rect;
  };
  const animateToggle = async () => {
    const midway = await badge.evaluate(element => {
      element.querySelector(".toggle").click();
      const [motion] = element.querySelector(".details").getAnimations();
      motion.pause();
      motion.currentTime = motion.effect.getTiming().duration / 2;
      const { right, width } = element.getBoundingClientRect();
      motion.play();
      return { right, width };
    });
    assert(Math.abs(midway.right - page.viewportSize().width) < 1);
    await badge.evaluate(element => Promise.all(element.getAnimations({ subtree: true }).map(a => a.finished)));
    return midway.width;
  };
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await badge.screenshot({ path: out + "/floating.png" });
  const box = await checkDock();
  const shrinking = await animateToggle();
  const compact = await checkDock();
  assert(compact.width < shrinking && shrinking < box.width && compact.height < box.height);
  assert.equal(await toggle.getAttribute("aria-expanded"), "false");
  await page.evaluate(() => window.events.forEach(fn => fn({ type: "FLOATING_UPDATE", taskId: "other",
    summary: { revision: 11, status: "running", total: 312, completed: 46, manual: 8 } }, { id: chrome.runtime.id }, () => {})));
  assert(await badge.locator(".completion").isHidden());
  assert.match(await restore.getAttribute("title"), /46\/312.*待人工 8/);
  await page.mouse.move(0, 0);
  await badge.screenshot({ path: out + "/floating-compact.png" });
  await page.mouse.move(compact.x + 40, compact.y + 10);
  await page.mouse.down();
  await page.mouse.move(32, 759);
  await page.mouse.up();
  assert((await checkDock()).y > compact.y && !messages.some(m => m.type === "FLOATING_RESTORE"));
  const growing = await animateToggle();
  assert(compact.width < growing && growing < (await checkDock()).width);
  await page.setViewportSize({ width: 270, height: 500 });
  await page.waitForFunction(() => document.querySelector("#autoreply-floating-badge").getBoundingClientRect().bottom <= innerHeight);
  await checkDock();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await toggle.click();
  assert.equal(await badge.evaluate(el => el.getAnimations({ subtree: true }).length), 0);
  await toggle.press("Enter");
  assert.equal(await toggle.getAttribute("aria-expanded"), "true");
  assert(await badge.locator(".completion").isVisible());
  assert.match(await badge.locator(".completion").innerText(), /46\/312/);
  assert((await badge.boundingBox()).x >= 8);
  await toggle.click();
  assert(!messages.some(m => m.type === "FLOATING_RESTORE"));
  await restore.click();
  assert.equal(messages.at(-1).type, "FLOATING_RESTORE");
  await toggle.click();
  await restore.click();
  assert.equal(messages.filter(m => m.type === "FLOATING_RESTORE").length, 2);
  await page.close();
}

try {
  if (process.argv.includes("--compare")) await preview(true);
  if (!process.argv.includes("--listings")) {
    await preview(false);
    await navigation();
    await edgeCases();
  }
  await listingsChecks(fixture);
  assert.deepEqual(errors, []);
  if (layouts) console.log('PASS workbench', layouts, 'layouts');
} finally { await browser.close(); }
