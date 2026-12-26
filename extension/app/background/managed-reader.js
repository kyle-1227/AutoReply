import { inspectRatings } from "../../features/reviews/archive/page.js";
import { readListingPage } from "../../features/listings/reader/page.js";

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const paths = { "reviews.read": "/product/rating", "products.read": "/product/manage" };

// Executed in the isolated world, independent of the review reader's MAIN world.
function identity(shop) {
  if (document.querySelector('input[type=password],[data-login]')) return "login";
  if (document.querySelector('iframe[src*="captcha"],[id*="captcha"],[role=dialog]')) return "verification";
  const data = document.getElementById("atlas_inject_workbench-base-info");
  let seller;
  try { seller = JSON.parse(data?.textContent).seller_base_info.seller; } catch { return "page_changed"; }
  return seller?.seller_id === shop.shopId && seller?.region_code === shop.market ? "ok" : "identity";
}

async function inject(browser, tab, func, args, world = "ISOLATED") {
  const target = {tabId:tab.id};
  if (tab.documentId) target.documentIds = [tab.documentId];
  const [frame] = await browser.scripting.executeScript({target, world, func, args});
  if (!frame?.documentId || frame.result == null) throw Error("page_changed");
  if (tab.documentId && tab.documentId !== frame.documentId) throw Error("takeover");
  tab.documentId = frame.documentId;
  return frame.result;
}

async function verify(browser, tab, shop) {
  const state = await inject(browser,tab,identity,[shop]);
  if (state !== "ok") throw Error(state);
}

// Keep the existing MAIN reader passive. Waiting inside its optional navigation
// path would allow a queued click after the operator took over or cancelled.
function moveRating(shop, page) {
  const data = document.getElementById("atlas_inject_workbench-base-info");
  const seller = JSON.parse(data?.textContent || "{}").seller_base_info?.seller;
  if (seller?.seller_id !== shop.shopId || seller?.region_code !== shop.market ||
      document.querySelector('input[type=password],[data-login],[role=dialog],[id*="captcha"]')) return false;
  const pager = document.querySelector('[data-tid="m4b_pagination"]');
  const target = [...(pager?.querySelectorAll('li,button,[role=button]') || [])]
    .find(node=>node.textContent.trim() === String(page));
  if (!target || target.disabled || target.getAttribute("aria-disabled") === "true") return false;
  target.click();
  return true;
}

async function readPage(browser, tab, shop, action, page, guard) {
  if (action === "reviews.read") {
    if (page > 1) {
      await wait(750);
      await guard();
      if (!await inject(browser,tab,moveRating,[shop,page])) throw Error("page_changed");
      await guard();
    }
    const result = await inject(browser,tab,inspectRatings,[shop,page,false],"MAIN");
    if (result.page !== page || result.filtered || !Array.isArray(result.data)) throw Error("page_changed");
    return {page, total:result.total, ids:result.data.map(row=>row.reviewId), more:result.more};
  }
  const result = await inject(browser,tab,readListingPage,[shop,{path:paths[action]}]);
  if (page !== 1 || result.page !== page || result.kind !== "list" || !result.selected ||
      result.pending || result.hasNext) throw Error("page_changed");
  return {page, total:result.total, ids:result.rows.map(row=>row.id), more:false};
}

export async function readManaged(browser, coordinator, origin, task, check, save) {
  const windows = await browser.windows.getAll({windowTypes:["normal"]});
  if (windows.length !== 1) throw Error("window");
  const windowId = windows[0].id, release = await coordinator.claimManaged(windowId,task.id);
  const shop = {platform:"tiktok_shop", shopId:task.shopId, market:task.market};
  const url = origin + paths[task.action];
  let work, taken = false, started = false;
  const takeover = id => { if (work && id === work.id) taken = true; };
  const activate = event => takeover(event.tabId);
  const changed = (id, changes) => {
    if ((changes.url && changes.url !== url) || changes.discarded || changes.frozen ||
        (started && changes.status === "loading")) takeover(id);
  };
  const listeners = [[browser.tabs.onActivated,activate],[browser.tabs.onDetached,takeover],
    [browser.tabs.onRemoved,takeover],[browser.tabs.onUpdated,changed]];
  async function owned() {
    const tab = await browser.tabs.get(work.id).catch(()=>null);
    if (taken || !tab || tab.windowId !== windowId || tab.active || tab.discarded || tab.frozen ||
        (tab.pendingUrl || tab.url) !== url) throw Error("takeover");
    return tab;
  }
  const sources = [];
  async function guard() {
    check();
    if ((await owned()).status !== "complete") throw Error("takeover");
    for (const tab of sources) await verify(browser,tab,shop);
    await verify(browser,work,shop);
    check();
    await owned();
  }
  try {
    // Only inspect identity on the original tab. Never navigate it, focus it or read its form.
    for (const tab of await browser.tabs.query({windowId})) {
      if (!tab.url?.startsWith(origin + "/")) continue;
      if (tab.status !== "complete" || tab.discarded || tab.pendingUrl) throw Error("busy");
      const source = {id:tab.id};
      await verify(browser,source,shop);
      sources.push(source);
    }
    if (!sources.length) throw Error("identity");
    check();
    for (const [event,fn] of listeners) event.addListener(fn);
    work = await browser.tabs.create({windowId, active:false, url});
    // Pin the document after initial navigation, then target only that document.
    while (true) {
      check();
      const tab = await owned();
      if (!tab.pendingUrl && tab.status === "complete") break;
      await wait(60);
    }
    started = true;
    // Revalidate the last committed page before advancing a resumed lease.
    for (let page = Math.max(1,task.boundary); page <= 100; page++) {
      await guard();
      const result = await readPage(browser,work,shop,task.action,page,guard);
      await guard();
      await save(result);
      if (!result.more) { await guard(); return; }
    }
    throw Error("page_changed");
  } finally {
    try {
      if (work) {
        await owned();
        if (work.documentId) await inject(browser,work,()=>true,[]).catch(()=>{throw Error("takeover");});
        await owned();
        await browser.tabs.remove(work.id).catch(()=>{ throw Error("cleanup"); });
      }
    } finally {
      for (const [event,fn] of listeners) event.removeListener(fn);
      release();
    }
  }
}
