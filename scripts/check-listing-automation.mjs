// Offline MV3 integration. A temporary extension ID, disabled native messaging,
// local responses for every page and a dead proxy keep the fixture disconnected.
import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { nativeForm } from "../extension/features/listings/adapters/form.js";
import { readListingPage } from "../extension/features/listings/reader/page.js";
import { publicationPlan } from "../extension/features/listings/adapters/driver.js";
const { chromium } = createRequire(import.meta.url)("playwright-core");
const dir = await mkdtemp(join(tmpdir(), "ar-goods-")), app = join(dir,"extension");
const out = "output/playwright/listing-automation";
await mkdir(out,{recursive:true});
await cp("extension",app,{recursive:true});
const manifest = JSON.parse(await readFile(join(app,"manifest.json"),"utf8"));
delete manifest.key;
manifest.permissions = manifest.permissions.filter(n => n !== "nativeMessaging");
await writeFile(join(app,"manifest.json"),JSON.stringify(manifest));
const ctx = await chromium.launchPersistentContext(join(dir,"profile"), {
  headless:true, executablePath:process.env.EDGE_PATH || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  args:["--disable-extensions-except="+app,"--load-extension="+app,"--proxy-server=http://127.0.0.1:1","--disable-background-networking","--no-first-run"],
});
const market = "MY", shop = { platform:"tiktok_shop", market, shopId:"9001" };
const id = "0001234567890123401", skuId = "000221234567890123";
const base = "https://seller-my.tiktok.com/product/";
const header = site => `<meta charset="utf-8"><script id="atlas_inject_workbench-base-info" type="application/json">${JSON.stringify({
  seller_base_info:{seller:{seller_id:shop.shopId,region_code:site}}
})}</script>`;
function manage(site) {
  return header(site) + `<div role="tab" aria-selected="true" id="all">全部</div>
    <div role="tab" aria-selected="false" id="live">在售</div>
    <table><tbody><tr class="p-table-tr"><td></td><td></td><td>燕麦小饼<br>ID: ${id}</td>
    <td>售出 8<br>浏览 920<br>销售额 RM 12.30</td><td>在售<br>昨天</td><td>24</td>
    <td>RM 10.05<br>促销价 RM 8.00</td>
    <td><a href="/product/edit/${id}">编辑</a></td></tr>
    <tr class="p-table-expand-content"><td colspan="8"><div class="_expandContainer_">2 个库存单位
    <div class="_toggle_" onclick="this.innerText='收起';document.getElementById('sku').hidden=false">展开</div>
    <table id="sku" hidden><tbody>${[1,2].map(n => `<tr class="_skuRow_" data-sku-id="${skuId+n}" data-warehouse="仓 A" data-basis="available">
    <td></td><td></td><td>规格 ${n}<br>商家 SKU: AA${n}</td><td></td><td></td><td><input readonly value="${n === 1 ? 24 : 0}"></td>
    <td>RM<input readonly value="10.05"></td><td></td></tr>`).join("")}</tbody></table>
    </div></td></tr></tbody></table>
    <div class="p-pagination"><span>总行数 1</span><li aria-current="true">1</li><li class="p-pagination-item-next disabled">下一页</li></div>
    <script>for(const a of document.querySelectorAll('[role=tab]'))a.onclick=()=>{for(const b of document.querySelectorAll('[role=tab]'))b.setAttribute('aria-selected',a===b)}</script>`;
}
function edit(site, create) {
  return header(site) + `<main>在售<div data-b-form-item><span>商品名称</span><input maxlength="255" value="${create ? "" : "燕麦小饼"}"></div>
    <input aria-label="类目" id="product-cascader-select-view" data-category-ready="true" value="食品">
    <input aria-label="品牌" value="样本"><textarea aria-label="描述">测试描述</textarea>
    <div data-section="attributes"><input aria-label="配料" required value="燕麦"></div>
    <table><thead><tr><th>Spesifikasi</th><th>*库存</th><th>*零售价</th><th>商家 SKU</th></tr></thead>
    <tbody><tr data-sku-id="${skuId}1" data-warehouse="仓 A" data-basis="available"><td>规格 1</td>
    <td><input value="24"></td><td><input value="10.05"></td><td><input value="AA1"></td></tr>
    ${create ? "" : `<tr data-sku-id="${skuId}2" data-warehouse="仓 A" data-basis="available"><td>规格 2</td>
    <td><input value="0"></td><td><input value="10.05"></td><td><input value="AA2"></td></tr>`}</tbody></table>
    <button>更新</button><button>另存为草稿</button><button>提交审核</button></main>
    <script>window.saves=[];for(const b of document.querySelectorAll('button'))b.onclick=()=>{window.saves.push(b.textContent);b.dataset.publishedProductId="${id}"}</script>`;
}
const errors = [], external = [];
try {
  const worker = ctx.serviceWorkers()[0] || await ctx.waitForEvent("serviceworker",{timeout:10000});
  await worker.evaluate(() => {
    const create = chrome.tabs.create.bind(chrome.tabs);
    chrome.tabs.create = async ({url,...p}) => {
      const tab = await create({ ...p, url:"about:blank" });
      await new Promise(r=>setTimeout(r,300));
      return chrome.tabs.update(tab.id,{url});
    };
  });
  await ctx.route("**/*", r => {
    const u = new URL(r.request().url());
    if (u.protocol === "chrome-extension:") return r.continue();
    const site = /^seller-(my|sg)\.tiktok\.com$/.exec(u.hostname)?.[1]?.toUpperCase();
    if (site && r.request().method()==="GET" && u.pathname.startsWith("/product/")) return r.fulfill({
      contentType:"text/html; charset=utf-8", body:u.pathname === "/product/manage" ? manage(site) : edit(site,u.pathname === "/product/create"),
    });
    if (u.pathname !== "/favicon.ico") external.push(u.pathname);
    return r.abort();
  });
  const tab = await ctx.newPage();
  await tab.goto(base+"manage?shop_region=MY");
  const identity = await worker.evaluate(async url => (await chrome.tabs.query({})).find(t=>t.url===url), tab.url());
  const p = await ctx.newPage();
  p.setDefaultTimeout(8000);
  p.on("pageerror", err=>errors.push(err.message));
  p.on("console", m=>{ if(m.type()==="error") console.log("panel",m.text().slice(0,180)); });
  await p.goto(`chrome-extension://${new URL(worker.url()).host}/panel.html?tabId=${identity.id}&windowId=${identity.windowId}`);
  const root = p.locator("section[role=tabpanel]:visible .live");
  const click = (name, value) => root.locator(`[data-do="${name}"]` + (value == null ? "" : `[data-value="${value}"]`)).first().click();
  const fill = (name,value) => root.locator(`[name="${name}"]`).fill(value);
  const nav = name => p.locator("#tab-"+name).click();
  let layouts = 0;
  async function widths(name) {
    for (const width of [300,320,390,480]) {
      await p.setViewportSize({width,height:870});
      assert(await p.evaluate(()=> {
        const main = document.getElementById("main-content");
        return main.scrollWidth<=main.clientWidth+1 && document.body.scrollWidth<=innerWidth+1;
      }),name+" overflow "+width);
      if(width===390) await p.screenshot({path:join(out,name+".png")});
      layouts++;
    }
  }
  try {
    // Exercise shared disclosure motion in the isolated extension page.
    await p.evaluate(() => {
      const host = document.createElement("div");
      host.id = "motion-fixture";
      host.innerHTML = '<div hidden>展开内容</div><details><summary>详情</summary><p>内容</p></details><dialog>对话框</dialog><div popover>菜单</div>';
      document.body.append(host);
      host.firstElementChild.hidden = false;
    });
    await p.waitForFunction(() => document.querySelector("#motion-fixture > div").getAnimations().length > 0);
    await p.evaluate(() => {
      const host = document.querySelector("#motion-fixture");
      host.querySelector("details").open = true;
      host.querySelector("dialog").showModal();
    });
    await p.waitForTimeout(250);
    assert.equal(await p.locator("#motion-fixture dialog").evaluate(el=>getComputedStyle(el).opacity),"1");
    await p.evaluate(() => {
      const host = document.querySelector("#motion-fixture");
      host.querySelector("dialog").close();
      host.querySelector("[popover]").showPopover();
    });
    await p.waitForTimeout(250);
    assert.equal(await p.locator("#motion-fixture [popover]").evaluate(el=>getComputedStyle(el).opacity),"1");
    await p.evaluate(() => document.querySelector("#motion-fixture").remove());
    await root.locator(".wb-card").first().waitFor();
    await p.locator("#source-button").click();
    await p.locator("#shop-alias").fill("  马来食品店  ");
    await p.locator("#shop-alias-form button[type=submit]").click();
    await p.locator("#shop-alias-status").getByText("别名已保存").waitFor();
    assert.match(await p.locator("#source-title").innerText(), /马来食品店/);
    assert.match(await p.locator("#source-page").innerText(), /9001/);
    await p.reload();
    await p.locator("#source-title").filter({hasText:"马来食品店"}).waitFor();
    await p.locator("#source-button").click();
    await p.locator("#clear-shop-alias").click();
    await p.locator("#shop-alias-status").getByText("别名已清除").waitFor();
    assert.match(await p.locator("#source-title").innerText(), /店铺 9001/);
    await p.locator("#source-button").click();
    for (const name of ["priority", "daily", "recent"]) {
      const button = root.locator(`[data-do=fold][data-value="${name}"]`);
      const content = root.locator(`.wb-group.${name} .wb-fold-content`);
      const initial = await button.getAttribute("aria-expanded") === "true";
      for (const open of [!initial, initial]) {
        await button.click();
        assert.equal(await button.getAttribute("aria-expanded"), String(open));
        assert.equal(await content.evaluate(el => el.inert), !open);
        assert(await content.evaluate(el => {
          getComputedStyle(el).gridTemplateRows;
          return el.getAnimations().length > 0;
        }), name + " 应有展开或收起过渡");
        await p.waitForTimeout(270);
      }
    }
    await widths("home");
    await click("scan");
    await root.getByText(/款已保存 · 完成/).waitFor({timeout:21000});
    assert(await tab.locator("#sku").isHidden());
    await nav("inventory"); await root.locator(".wb-card").first().waitFor();
    await click("expand");
    assert.equal(await root.locator(".wb-sku").count(),2);
    await widths("inventory");
    // Check selection extraction without coupling to a checkbox in the action column.
    await tab.locator("tr.p-table-tr").first().evaluate(row => {
      for (const cell of [row.cells[0], row.cells[row.cells.length-1]]) {
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = cell.cellIndex !== 0;
        cell.appendChild(box);
      }
    });
    assert.deepEqual((await tab.evaluate(readListingPage,shop)).checkedIds,[]);
    const selection = tab.locator("tr.p-table-tr input[type=checkbox]").first();
    await selection.check();
    await click("importChecked");
    await root.locator(".ls-batch").waitFor();
    assert.equal(await root.locator('[data-field="choose"]:checked').count(),1);
    await selection.uncheck();
    await click("release");
    const focusResult = await p.evaluate(async ({tabId,shop,id,skuId}) => {
      const {readTab} = await import(chrome.runtime.getURL("features/listings/reader/scan.js"));
      const read = command => readTab(tabId, shop, command);
      await read({go:"expand",id,page:1});
      const good = await read({focusId:id,spec:{skuId:skuId+"1"}});
      const bad = await read({focusId:id,spec:{skuId:skuId+"0"}});
      return [good.focused,bad.focused];
    },{tabId:identity.id,shop,id,skuId});
    assert.deepEqual(focusResult,[true,false]);
    // A search edited immediately before selecting may not use the old set.
    await fill("text","AA1");
    await click("selectAll");
    await click("stock");
    await root.locator('[data-field="target"]').first().waitFor();
    assert.equal(await root.locator('[data-field="target"]:checked').count(),1);
    assert.equal(await root.locator("[data-stock-summary]").textContent(),"已选 1 个 / 共 2 个规格");
    await root.locator('[data-field="target"]:checked').uncheck();
    assert.equal(await root.locator("[data-stock-summary]").textContent(),"已选 0 个 / 共 2 个规格");
    assert(await root.locator("[data-do=preview]").isDisabled());
    await click("allTargets");
    assert.equal(await root.locator('[data-field="target"]:checked').count(),2);
    assert.equal(await root.locator("[data-stock-summary]").textContent(),"已选 2 个 / 共 2 个规格");
    await click("restoreTargets");
    assert.equal(await root.locator('[data-field="target"]:checked').count(),1);
    await click("back"); await click("release"); await click("clear");
    await root.locator('[data-field="choose"]').first().check();
    assert(await root.evaluate(el => [...el.querySelectorAll("[data-product]")].some(card => card.getAnimations().length > 0)));
    await click("price");
    await root.locator('[data-field="ruleMode"]').selectOption("percent");
    await fill("value","10");
    await click("preview");
    await root.getByText("11.06",{exact:true}).first().waitFor();
    assert(await root.locator("[data-do=confirm]").isDisabled());
    await widths("price");
    await click("back"); await click("back"); await click("stock");
    await fill("value","42"); await click("preview");
    await root.getByText("42",{exact:true}).first().waitFor();
    await click("back"); await click("back"); await click("release"); await click("detail");
    await click("follow");
    await root.locator("[data-field=follow]").selectOption("跟进中");
    await fill("note","仅供内部查看"); await click("saveFollow");
    await click("catalog"); await fill("details","已核实的燕麦资料\n".repeat(180));
    p.once("dialog", dialog=>dialog.accept()); await click("saveBinding");
    await root.locator(".wb-tags").getByText("燕麦小饼").waitFor();
    await click("catalog");
    const footerVisible = async () => root.locator(".ls-binding-confirm [data-do=saveBinding]").evaluate(el => {
      const b=el.getBoundingClientRect(), m=document.querySelector("#main-content").getBoundingClientRect();
      return b.top >= m.top && b.bottom <= m.bottom + 1;
    });
    assert(await footerVisible(), "确认按钮在长资料顶部可见");
    await root.locator(".wb-block").last().scrollIntoViewIfNeeded();
    assert(await footerVisible(), "确认按钮在长资料滚动时可见");
    await click("back");
    await nav("publish"); await click("newDraft");
    await fill("localId","001"); await fill("title","新燕麦"); await fill("category","食品");
    await fill("description","商品描述"); await fill("0stock","10"); await fill("0price","19.90");
    const png = await p.evaluate(() => {
      const c=document.createElement("canvas"); c.width=c.height=600;
      const g=c.getContext("2d");g.fillStyle="#35724e";g.fillRect(0,0,600,600);return c.toDataURL().split(",")[1];
    });
    await root.locator('input[type=file]').setInputFiles({name:"001.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
    await root.locator(".ls-asset img").waitFor(); await widths("draft");
    await p.reload(); await nav("publish"); await click("recoverDraft");
    await root.locator(".ls-asset img").waitFor();
    assert.equal(await root.locator('[name="0stock"]').inputValue(),"10");
    await click("saveDraft"); await click("previewDrafts");
    await root.getByText("保存 TK 草稿",{exact:true}).waitFor();
    await p.reload(); await nav("jobs"); await root.getByText("保存 TK 草稿",{exact:true}).waitFor();
    await widths("jobs");
    await click("job"); await root.locator(".ls-asset img").waitFor();
    assert(await root.locator("[data-do=confirm]").isDisabled());
    const stats = await p.evaluate(async (shop) => {
      const {listingDB} = await import("/storage/listings.js");
      const db=listingDB(shop);
      return Promise.all(["listings","listing_tasks","listing_assets","listing_outbox","listing_followups"].map(async n=>(await db.all(n)).length)
        .concat([listingDB({...shop,market:"SG"}).all("listing_assets").then(a=>a.length)]));
    },shop);
    assert.deepEqual(stats,[1,3,1,0,1,0]);
    await nav("publish");
    await click("import");
    await fill("base","商品编号\t标题\t类目\t描述\t图片\n002\t新商品\t食品\t说明\tmissing.png");
    await fill("specs","商品编号\t规格\t商家SKU\t零售价\t库存\n002\t规格=大\tAA1\t10.50\t2");
    await click("importSave"); await click("previewDrafts");
    await root.getByText("缺少图片 missing.png").waitFor();
    await nav("inventory"); await click("filters");
    await fill("ids","AA1\n不存在");
    await root.locator("form button[type=submit]").click();
    await root.getByText(/未命中 不存在/).waitFor();
    await widths("search");
    await click("selectAll"); await click("edit"); await fill("title","燕麦新品");
    await click("preview");
    await root.getByText("燕麦新品",{exact:true}).waitFor();
    await click("back"); await click("back"); await click("delist");
    await root.getByText("已下架",{exact:true}).waitFor();
    assert(await root.locator("[data-do=confirm]").isDisabled());
    await widths("delist");
    await tab.goto(base+"stock");
    await tab.setContent(header("MY")+`<table><thead><tr><th>SKU</th><th>总库存</th><th>可用</th><th>已锁定</th></tr></thead>
      <tbody><tr><td>SKU ID: ${skuId}</td><td>30</td><td>24</td><td>6</td></tr></tbody></table>`);
    const stockView = await tab.evaluate(readListingPage,shop);
    assert.equal(stockView.inventory[0].skuId,skuId);
    assert.equal(stockView.inventory[0].stock,24);
    assert.equal(stockView.rows.length,0);
    await tab.goto(base+"manage");
    await tab.setContent(header("MY")+'<div role="tab" aria-selected="true">在售</div><p>暂无商品</p>');
    assert.equal((await tab.evaluate(readListingPage,shop)).total,0);
    await tab.goto(base+"edit/"+id);
    const read = await tab.evaluate(readListingPage,shop);
    assert.equal(read.rows[0].title,"燕麦小饼");
    assert.equal(read.rows[0].skus[0].price,"10.05");
    assert.equal(read.template.fields[0].label,"配料");
    await tab.locator("main [data-b-form-item] input").fill("未保存草稿不能入库");
    await p.locator("#source-url").filter({hasText:"/edit/"+id}).waitFor({state:"attached"});
    await root.getByText(/当前编辑页可能含未保存/).waitFor({timeout:15000});
    assert.equal(await root.getByText("未保存草稿不能入库").count(),0);
    await click("refreshDetail");
    await p.waitForFunction(async id=>{
      const {listingDB} = await import(chrome.runtime.getURL("storage/listings.js"));
      const db = listingDB({platform:"tiktok_shop",market:"MY",shopId:"9001"});
      const entry = await db.get("listings",id);
      return entry?.value?.title==="燕麦小饼" && entry.value.description==="测试描述";
    },id,{timeout:15000});
    assert.equal(await tab.locator("main [data-b-form-item] input").inputValue(),"未保存草稿不能入库");
    await tab.locator("main [data-b-form-item] input").fill("燕麦小饼");
    await tab.evaluate(()=>document.body.insertAdjacentHTML("beforeend",`<div class="p-16 rounded-8 bg-neutral-surface-2">
      <div data-b-form-item><span class="_formLabel_x">宠物类型</span><input hidden><span class="select-view-value">仓鼠</span></div>
      <div hidden>
        <div data-b-form-item><span class="_formLabel_x">*口味</span><input placeholder="燕麦"><span class="select-view-value">燕麦</span></div>
        <div data-b-form-item><span class="_formLabel_x">产地</span><input placeholder="请选择"><span class="select-view-value"><span class="placeholder">选择产地</span></span></div>
        <div data-b-form-item><span class="_formLabel_x">保存条件</span><input value="常温"></div>
      </div></div>`));
    const collapsed = await tab.evaluate(readListingPage,shop);
    assert.deepEqual(collapsed.rows[0].attributes,{宠物类型:"仓鼠",口味:"燕麦",产地:"",保存条件:"常温",配料:"燕麦"});
    assert.equal(collapsed.template.fields.find(f=>f.label==="口味").required,true);
    const call = async plan => {
      // The adapter runs only on this local fixture; the installed worker's release gate remains closed.
      await tab.addScriptTag({content:"window.testForm="+nativeForm.toString()});
      return tab.evaluate(([shop,plan])=>window.testForm(shop,plan),[shop,plan]);
    };
    const plan = { path:"/product/edit/"+id, id, action:"price", changes:[{ field:"price",before:"10.05",after:"11.06",sku:read.rows[0].skus[0] }] };
    assert((await call(plan)).ready);
    assert.equal((await tab.evaluate(readListingPage,shop)).rows[0].skus[0].price,"11.06");
    assert.deepEqual(await tab.evaluate(()=>window.saves),[]);
    assert.equal((await call({...plan,submit:true})).id,id);
    assert.deepEqual(await tab.evaluate(()=>window.saves),["更新"]);
    const stock = { ...plan, action:"stock", changes:[{field:"stock",before:24,after:31,sku:read.rows[0].skus[0]}] };
    assert((await call(stock)).ready);
    assert.equal((await tab.evaluate(readListingPage,shop)).rows[0].skus[0].stock,31);
    await tab.evaluate(()=>{const modal=document.createElement("div");modal.role="dialog";modal.textContent="请验证";document.body.append(modal);});
    assert.match((await call({...stock,submit:true})).error,/验证/);
    assert.deepEqual(await tab.evaluate(()=>window.saves),["更新"]);
    for (const [action,status,target] of [["delist","在售","下架"],["list","已下架","上架"]]) {
      await tab.goto(base+"manage");
      await tab.evaluate(({status,target}) => {
        const row = document.querySelector(".p-table-tr");
        row.cells[4].innerText=status;
        const action = row.cells[7];
        action.insertAdjacentHTML("beforeend",'<svg class="arco-icon-more" width="20" height="20"></svg>');
        action.querySelector("svg").onclick=()=>{
          const menu=document.createElement("div"); menu.role="menu";
          const btn=document.createElement("button"); btn.role="menuitem"; btn.textContent=target;
          btn.onclick=()=>{ row.cells[4].innerText=target==="下架"?"已下架":"在售"; };
          menu.append(btn); action.append(menu);
        };
      },{status,target});
      const change = {action,status,id,path:"/product/manage"};
      const ready = await call(change);
      assert(ready.ready,ready.error);
      assert.equal((await call({...change,submit:true})).id,id);
      assert.equal((await tab.evaluate(readListingPage,shop)).rows[0].status,target==="下架"?"已下架":"在售");
    }
    await tab.goto(base+"create");
    await tab.setContent(header("MY")+"<main>正在加载</main>");
    assert.match((await tab.evaluate(readListingPage,shop)).error,/等待新建页/);
    await tab.setContent(edit("MY",true));
    assert.equal((await tab.evaluate(readListingPage,shop)).kind,"create");
    const pub = publicationPlan({ title:"测试",category:"食品",brand:"本店",description:"新品描述",logistics:{},attributes:"配料=原料",
      skus:[{name:"",seller:"ABC",price:"20.10",stock:"10"}] });
    for (const action of ["draft","submit"]) {
      const create = { ...pub,action,path:"/product/create" };
      assert.deepEqual(await call(create),{ready:true,order:undefined});
      assert.equal((await call({...create,submit:true})).id,id);
    }
    assert.deepEqual(await tab.evaluate(()=>window.saves),["另存为草稿","提交审核"]);
    await tab.evaluate(() => {
      const media = document.createElement("div");
      media.dataset.section="images";
      const input=document.createElement("input");input.type="file";
      media.append(input);document.body.append(media);
      input.onchange=()=>{
        const img=document.createElement("img"), slot=document.createElement("div");
        slot.dataset.imageId="fixture-1";img.src=URL.createObjectURL(input.files[0]);
        slot.append(img);media.append(slot);
      };
    });
    const upload = await call({ ...pub, action:"draft", path:"/product/create", images:[{name:"001.png",type:"image/png",content:png}] });
    assert.deepEqual(upload.order,["fixture-1"]);
    assert.deepEqual(await tab.evaluate(()=>window.saves),["另存为草稿","提交审核"]);
    assert.deepEqual(errors,[]); assert.deepEqual(external,[]);
    console.log("PASS isolated listing automation ·",layouts,"layouts, shop list, scan, SKU, prices, stock, binding, note, draft, assets, persistence, offline native forms");
  } catch (err) {
    console.log("Panel state", (await p.locator("body").innerText()).slice(-1100), errors);
    throw err;
  }
} finally {
  await ctx.close();
  assert(dirname(resolve(dir)) === resolve(tmpdir()) && basename(dir).startsWith("ar-goods-"));
  await rm(dir,{recursive:true,force:true,maxRetries:4,retryDelay:350});
}
