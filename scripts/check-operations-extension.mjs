// Use an isolated Edge profile and a test-only extension ID. No Native Messaging
// permission, real credentials, real stores or external network access.
import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { createRequire } from "node:module";
import { mkdtemp, cp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const dir = await mkdtemp(join(tmpdir(), "ar-review-"));
const app = join(dir, "extension");
await cp("extension", app, { recursive: true });
const file = join(app, "manifest.json"),
  manifest = JSON.parse(await readFile(file, "utf8"));
delete manifest.key;
manifest.permissions = manifest.permissions.filter((s) => s !== "nativeMessaging");
await writeFile(file, JSON.stringify(manifest));
const ctx = await chromium.launchPersistentContext(join(dir, "profile"), {
  headless: true,
  executablePath: process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  args: [
    "--disable-extensions-except=" + app,
    "--load-extension=" + app,
    "--proxy-server=http://127.0.0.1:1",
    "--disable-background-networking",
    "--no-first-run",
  ],
});
try {
  const worker = ctx.serviceWorkers()[0] || (await ctx.waitForEvent("serviceworker", { timeout: 6000 }));
  const origin = new URL(worker.url()).host;
  console.log("MV3 worker loaded", await worker.evaluate(() => !!chrome.sidePanel.onClosed));
  const out = "output/playwright/reviews";
  await mkdir(out, { recursive: true });
  // For browser-initiated tabs DevTools may attach after the initial request.
  // Create a blank tab first, then navigate once Playwright has installed its routes.
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async ({ url, ...properties }) => {
      const tab = await create({ ...properties, url: "about:blank" });
      await new Promise((r) => setTimeout(r, 450));
      return chrome.tabs.update(tab.id, { url });
    };
  });
  let edition = 0;
  function fixture(site, order) {
    const sample = { seller_base_info: { seller: { seller_id: "9001", region_code: site } } };
    const seller = `<script type="application/json" id="atlas_inject_workbench-base-info">${JSON.stringify(sample)}</script>`;
    if (order) return seller + "<main>001234567890123456789<br>订单状态：已完成<br>物流状态：已送达</main>";
    const entries = [
      [
        {
          main_review_id: "1",
          star_level: edition ? 1 : 3,
          review_text: edition ? "updated" : "original",
          reply_count: 1,
          reply_text: "Thank you",
          reply_time: Date.now().toString(),
        },
        ...(edition ? [{ main_review_id: "3", star_level: 2, review_text: "exchanged", reply_count: 0 }] : []),
      ],
      [{ main_review_id: "2", star_level: 5, review_text: "不错", reply_count: 0 }],
    ];
    return (
      seller +
      `<main data-tid="rating-list"></main>
 <nav data-tid="m4b_pagination"><span aria-current="true">1</span><button aria-label="Next">Next</button></nav>
 <a href="/order?shop_region=${site}">Orders</a>
 <script>
 const entries=${JSON.stringify(entries)};
 const main=document.querySelector('main'), button=document.querySelector('button');
 function populate(n){
  main.replaceChildren();document.querySelector('span').textContent=String(n+1);
  for(const entry of entries[n]){
   const node=document.createElement("div");
   const itemInfo={...entry,order_id:"001234567890123456789",review_time:String(Date.now()-3600000),
      product_info:{product_id:"007",sku_id:"0123",product_name:"${site} · Demo",sku_specification:"Black"}};
   node["__reactFiber$fixture"]={key:entry.main_review_id,memoizedProps:{itemInfo}};
   node.textContent=entry.review_text;
   main.appendChild(node);
  }
  button.disabled=n===1;
 }
 button.onclick=()=>populate(1);populate(0);
 </script>`
    );
  }
  const blocked = [];
  await ctx.route("**/*", (route) => {
    const u = new URL(route.request().url());
    if (u.protocol === "chrome-extension:") return route.continue();
    const site = /^seller-(my|sg)\.tiktok\.com$/.exec(u.hostname)?.[1].toUpperCase();
    if (
      !site ||
      route.request().method() !== "GET" ||
      !["/product/rating", "/product/manage", "/product/other", "/order", "/order/detail"].includes(u.pathname)
    ) {
      if (u.pathname !== "/favicon.ico") blocked.push(u.pathname.slice(0, 40));
      return route.abort();
    }
    return route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: fixture(site, u.pathname === "/order/detail"),
    });
  });
  const errors = [];
  const panel = async (tab) => {
    const p = await ctx.newPage();
    p.on("pageerror", (err) => errors.push(err.stack));
    p.setDefaultTimeout(10000);
    await p.goto("chrome-extension://" + origin + "/panel.html?tabId=" + tab.id + "&windowId=" + tab.windowId);
    return p;
  };
  const tabFor = async (url) =>
    worker.evaluate(async (url) => (await chrome.tabs.query({})).find((t) => t.url === url), url);
  const openRating = async (market) => {
    const r = await ctx.newPage();
    await r.goto("https://seller-" + market + ".tiktok.com/product/rating?shop_region=" + market.toUpperCase());
    const tab = await tabFor(r.url());
    return { r, tab, p: await panel(tab) };
  };
  const click = async (p, name) =>
    p
      .locator('#view-archive [data-a="' + name + '"]')
      .first()
      .click();
  const sync = async (p) => {
    await p.locator("#tab-archive").click();
    await click(p, "enable");
    await p.locator("#op-dialog [type=submit]").click();
    await p
      .locator("#view-archive")
      .getByText(/历史同步 · 已完成/)
      .first()
      .waitFor({ timeout: 20000 });
  };
  const rows = async (p) => p.locator("#view-archive .op-card").count();
  // Exercise the existing storage format and navigation before enabling the archive.
  const listingTab = await ctx.newPage();
  await listingTab.goto("https://seller-my.tiktok.com/product/manage?shop_region=MY");
  const listing = await panel(await tabFor(listingTab.url()));
  const oldKey = 'autoreply.products.v2:["tiktok_shop","MY","9001"]';
  const oldStore = { revision: 8, categoryIds: ["kitchen"], products: [{
    id: "fixture-document", version: 7, name: "升级前保温杯", productIds: ["0001234567890123401"],
    aliases: ["Traveler"], skuNotes: "500 ml", categoryId: "kitchen", details: "升级前原文",
  }] };
  await listing.locator("#view-listings [data-start]").waitFor();
  await listing.evaluate(([key, store]) => chrome.storage.local.set({ [key]: store }), [oldKey, oldStore]);
  await listing.locator("#tab-products").click();
  await listing.locator("#product-list").getByText("升级前保温杯").first().waitFor();
  await listing.locator("#op-fix").click();
  await listing.locator("#op-fix").getByText("取消固定").waitFor();
  await listing.reload();
  await listing.locator("#product-list").getByText("升级前保温杯").first().waitFor();
  assert.equal(await listing.locator("#business").inputValue(), "listings");
  await listing.locator("#op-fix").click();
  await listing.locator("#view-listings [data-start]").click();
  await listing.locator('[data-do="settings"]').click();
  await listing.locator('[data-field="compact"]').check();
  await listing.locator('[data-do="exit"]').click();
  const checked = await listing.evaluate(async key => {
    const db = await import("/storage/archive.js");
    return { saved: (await chrome.storage.local.get(key))[key],
      meta: await db.readMeta(key.split("v2:")[1]), demo: Object.keys(await chrome.storage.local.get(null)).filter(x => x.startsWith("autoreply.listings.demo.")) };
  }, oldKey);
  assert.deepEqual(checked.saved, oldStore);
  assert.equal(!!checked.meta.enabled, false);
  assert.equal(checked.meta.pin, null);
  assert.equal(checked.demo.length, 1);
  await listing.locator("#op-fix").click();
  await listing.locator("#op-fix").getByText("取消固定").waitFor();
  await listingTab.goto("https://seller-my.tiktok.com/product/rating?shop_region=MY&test=follow");
  await listing.locator("#source-url").filter({ hasText: "rating" }).waitFor({ state: "attached" });
  await listing.locator("#op-fix").getByText("取消固定").waitFor();
  assert.equal(await listing.locator("#business").inputValue(), "listings");
  await listing.locator("#op-fix").click();
  await listing.locator("#view-tasks").waitFor();
  await listingTab.goto("https://seller-sg.tiktok.com/product/manage?shop_region=SG");
  await listing.locator("#view-listings").getByText("SG · 店铺 9001").waitFor();
  await listing.locator("#tab-products").click();
  await listing.locator("#new-product:enabled").waitFor();
  assert.equal(await listing.locator("#product-count").innerText(), "0");
  await listingTab.goto("https://seller-sg.tiktok.com/product/other");
  await listing.locator("#view-guide").waitFor();
  assert.equal(await listing.locator("#business").inputValue(), "guide");
  await listing.close();
  await listingTab.close();
  console.log("PASS Edge MV3 · listing route, catalog v2, legacy product pin before archive enablement, isolated demo storage");
  const { r, p, tab } = await openRating("my");
  try {
    await sync(p);
    assert.equal(await p.locator("#op-count").isVisible(), false);
    await click(p, "scope");
    assert.equal(await rows(p), 2);
    assert.equal(await p.locator(".op-card").filter({ hasText: "已回复" }).count(), 1);
    assert.equal(await r.locator('[aria-current="true"]').innerText(), "1");
    edition = 1;
    await click(p, "sync");
    await click(p, "daily");
    await p
      .locator("#view-archive")
      .getByText(/日常同步 · 已完成/)
      .first()
      .waitFor({ timeout: 20000 });
    await click(p, "back");
    assert.equal(await rows(p), 3);
    assert.equal(await p.locator(".op-card .op-dot").count(), 2);
    await click(p, "order");
    const targetUrl = "https://seller-my.tiktok.com/order/detail?order_no=001234567890123456789&shop_region=MY";
    for (let i = 0; i < 80 && !(await tabFor(targetUrl))?.active; i++) await new Promise((r) => setTimeout(r, 100));
    const orderTab = await tabFor(targetUrl);
    assert.ok(orderTab?.active);
    const orderPanel = await panel(orderTab);
    await orderPanel.locator("#view-archive h2").filter({ hasText: "订单关联" }).waitFor();
    assert.equal(await rows(orderPanel), 3);
    assert.match(await orderPanel.locator("#view-archive").innerText(), /物流 已送达/);
    await click(orderPanel, "original");
    for (let i = 0; i < 40 && !(await tabFor(r.url()))?.active; i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok((await tabFor(r.url()))?.active);
    assert.equal(await r.locator("[aria-current=true]").innerText(), "1");
    const sg = await openRating("sg");
    await sg.p.locator("#tab-archive").click();
    await sg.p.locator('#view-archive [data-a="enable"]').waitFor();
    assert.equal(await rows(sg.p), 0);
    await click(sg.p, "enable");
    await sg.p.locator("#op-dialog [type=submit]").click();
    await sg.p
      .locator("#view-archive")
      .getByText(/历史同步 · 已完成/)
      .first()
      .waitFor({ timeout: 20000 });
    await click(sg.p, "scope");
    assert.equal(await rows(sg.p), 3);
    assert.doesNotMatch(await sg.p.locator("#view-archive").innerText(), /MY · Demo/);
    assert.equal(await sg.p.locator(".op-card .op-dot").count(), 0);
    assert.deepEqual(blocked, []);
    assert.deepEqual(errors, []);
    console.log(
      "PASS isolated Edge MV3 · actual background, tabs, runtime messages, store recognition, two-page baseline, daily changes, MY/SG isolation, order return",
    );
  } catch (e) {
    for (const panelPage of ctx.pages().filter((p) => p.url().includes("/panel.html"))) {
      await panelPage.screenshot({ path: out + "/mv3-failure.png" }).catch(() => {});
      console.error((await panelPage.locator("#view-archive").innerText()).slice(0, 160));
    }
    console.error({ blocked: blocked.slice(0, 3), errors });
    throw e;
  }
} finally {
  await ctx.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 350 });
}
