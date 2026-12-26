// Usage: node scripts/check-listings-upgrade.mjs <previous-extension-directory>
// Only disposable copies are loaded, with a temporary extension identity and no native host.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { cp, mkdtemp, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, dirname, basename } from "node:path";

const { chromium } = createRequire(import.meta.url)("playwright-core");
const prior = process.argv[2];
if (!prior) throw Error("请指定重构前的扩展目录");
const previous = resolve(prior), current = resolve("extension");
const manifest = async path => JSON.parse(await readFile(join(path, "manifest.json"), "utf8"));
const before = await manifest(previous), after = await manifest(current);
for (const key of ["key", "version", "permissions", "host_permissions", "background", "side_panel"]) {
  assert.deepEqual(after[key], before[key], key);
}
const dir = await mkdtemp(join(tmpdir(), "ar-listings-upgrade-"));
const app = join(dir, "extension");
const profile = join(dir, "profile");
const safe = () => assert(dirname(resolve(dir)) === resolve(tmpdir()) && basename(dir).startsWith("ar-listings-upgrade-"));
let id;
async function run(source, step) {
  safe();
  if (step) await rename(app, join(dir, "used-" + step));
  await cp(source, app, { recursive: true });
  const m = await manifest(app);
  delete m.key;
  m.permissions = m.permissions.filter(x => x !== "nativeMessaging");
  await writeFile(join(app, "manifest.json"), JSON.stringify(m));
  await writeFile(join(app, "fixture.html"), "<!doctype html><title>Offline fixture</title>");
  const ctx = await chromium.launchPersistentContext(profile, {
    headless: true, executablePath: process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
    args: ["--disable-extensions-except=" + app, "--load-extension=" + app, "--proxy-server=http://127.0.0.1:1",
      "--disable-background-networking", "--no-first-run"],
  });
  try {
    await ctx.route("**/*", r => r.request().url().startsWith("chrome-extension:") ? r.continue() : r.abort());
    const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker", { timeout: 9000 });
    const currentId = new URL(worker.url()).host;
    id ||= currentId;
    assert.equal(currentId, id);
    const page = await ctx.newPage();
    await page.goto("chrome-extension://" + id + "/fixture.html");
    const legacyStore = (await readdir(app)).includes("workspace-store.js");
    return await page.evaluate(async ({step, legacyStore}) => {
      const shop = { platform: "tiktok_shop", market: "MY", shopId: "009846" };
      const { catalogKey, shopKey, ProductCatalog } = await import("/product-catalog.js");
      const key = shopKey(shop);
      const db = await import("/storage/archive.js");
      const { day } = await import("/core/store-context.js");
      const { CostStore } = await import("/cost-store.js");
      const { WorkspaceStore, createRecord } = await import(legacyStore ? "/workspace-store.js" : "/storage/workspace-store.js");
      const workspace = new WorkspaceStore(chrome.storage.local);
      await workspace.load();
      const catalog = new ProductCatalog(chrome.storage.local);
      if (!step) {
        const record = createRecord({ url: "https://seller-my.tiktok.com/product/rating", title: "商品评分" });
        record.shopSource = record.state.reviewSource = shop;
        record.draft.text = "评价草稿";
        record.productDraft.name = "档案草稿";
        await workspace.saveRecord(record);
        const costs = new CostStore(chrome.storage.local);
        await costs.load();
        await costs.activate("upgrade-probe");
        await costs.change(c => { c.sessions["upgrade-probe"].closed = true; });
        await catalog.edit(shop, "SAVE", { name: "多链接", details: "保留正文", aliases: ["旧名"], productIds: ["00777", "00778"] });
        await db.updateMeta(key, () => ({ shop, enabled: true, pin: "panel:products", baseline: true, daily: day() }));
        await db.ingest(key, [{ reviewId:"098", rating:1, text:"review", product:{ productId:"00777", title:"杯" } }]);
        await db.batchAction(key, [{ id:"098", revision:(await db.getRow(key,"098")).revision }], { type:"note", text:"保留备注" });
      }
      const saved = await chrome.storage.local.get([catalogKey(shop), "autoreply.costs.v1"]);
      const record = workspace.recordForShop(shop);
      const row = await db.getRow(key, "098");
      const active = (await db.readMeta(key)).pin;
      if (step === 1) {
        const { destination } = await import("/app/navigation/routes.js");
        if (destination({ kind:"rating", pin:active }).tab !== "products") throw Error("固定入口丢失");
        await chrome.storage.local.set({ "autoreply.listings.demo.v1:upgrade": { sample:true } });
      }
      return { saved, pin: active, row, draft: record.draft, productDraft: record.productDraft, taskId: record.id };
    }, { step, legacyStore });
  } finally { await ctx.close(); }
}

try {
  const original = await run(previous, 0);
  assert.equal(original.row.notes[0].text, "保留备注");
  assert.equal(original.pin, "panel:products");
  assert.equal(original.draft.text, "评价草稿");
  assert.equal(original.productDraft.name, "档案草稿");
  assert.deepEqual(await run(current, 1), original);
  assert.deepEqual(await run(previous, 2), original);
  console.log("PASS isolated Edge upgrade and rollback · same profile, catalog links, pin, review and note, task, drafts, cost records");
} finally {
  safe();
  await rm(dir, { recursive: true, force: true, maxRetries: 4, retryDelay: 350 });
}
