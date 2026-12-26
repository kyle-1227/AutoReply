import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { launchExecutor } from "../platform/agent-client.mjs";
import { shops, scope, mockApi, storefront } from "./agent-offline/fixtures.mjs";
import { install, profile, chromium, options } from "./agent-offline/windows.mjs";
import { faults } from "./agent-offline/faults.mjs";
import { servePatrol } from "../platform/patrol.mjs";
import { capabilities } from "../extension/core/tasks/managed-protocol.js";

if (process.platform !== "win32") throw Error("离线验收需要 Windows 和 Edge");
const dir = await mkdtemp(join(tmpdir(),"autoreply-offline-"));
const contexts = [], servers = [], sessions = [];
const pipe = "\\\\.\\pipe\\autoreply-offline-"+randomUUID(), key = randomBytes(32).toString("hex");
let host, agent, dashboard;
const demo = process.argv.includes("--demo");
let finish;
const stopped = new Promise(resolve=>{finish=resolve;});
process.on("SIGINT",finish);
process.on("SIGTERM",finish);
async function until(predicate) {
  const end = Date.now()+20000;
  let state;
  do {
    state = await agent.request("status");
    if (predicate(state)) return state;
    await wait(60);
  } while (Date.now() < end);
  throw Error("超时 "+JSON.stringify(state));
}
try {
  const {api,profiles,pids,calls} = await mockApi(servers);
  for (const shop of shops) profiles[shop.ref] = randomUUID();
  host = await install(dir,{pipe,key});
  const catalog = shops.concat([
    {...shops[0],ref:"MY-D",shopId:"90004"},
    {...shops[2],ref:"SG-E",shopId:"90005"}
  ]);
  profiles["MY-D"] = randomUUID();
  pids[randomUUID()] = 2147483647;
  const config = {api,profiles,pipe,key,shops:catalog,scope,filename:join(dir,"queue.db")};
  agent = await launchExecutor(config);
  for (const shop of shops) {
    const fixture = await storefront(servers,shop);
    const session = await profile(dir,host,shop,fixture.origin,contexts);
    await session.worker.evaluate(()=>{
      globalThis.panelOpens = 0;
      chrome.sidePanel.onOpened.addListener(()=>globalThis.panelOpens++);
    });
    sessions.push({...session,log:fixture.log});
    pids[profiles[shop.ref]] = session.pid;
    console.log(shop.ref,"已启动隔离配置");
  }
  const preflight = await until(s=>s.rows.filter(r=>r.status==="ready").length===3);
  assert.deepEqual(preflight.rows.map(r=>r.status),["ready","ready","ready","closed","unbound"]);
  console.log("已核对 3 家可用店铺、1 条未运行记录、1 条未绑定记录");
  const {url,server} = await servePatrol(agent);
  servers.push(server);
  if (demo) {
    console.log("请在浏览器打开",url,"\n按 Ctrl+C 结束演练，最长 30 分钟。");
    const timer = setTimeout(finish,1800000);
    await stopped;
    clearTimeout(timer);
  } else {
    dashboard = await chromium.launch(options);
    const ui = await dashboard.newPage({viewport:{width:1360,height:950}});
    const bad = await fetch(url+"api",{method:"POST",headers:{"content-type":"application/json"},
      body:JSON.stringify({command:"start",refs:["MY-A"],key:"bad-origin"})});
    assert.equal(bad.status,403);
    await ui.goto(url);
    await ui.getByLabel("选择全部可用店铺").check();
    assert.equal(await ui.locator("#rows input:checked").count(),3);
    const start = Date.now();
    await ui.getByRole("button",{name:"开始巡查"}).click();
    const {jobs} = await until(s=>s.jobs.length===3 && s.jobs.every(j=>["paused","done"].includes(j.status)));
    console.table(jobs.map(({ref,status,reason,pages,count})=>({ref,status,reason,pages,count})));
    assert.deepEqual(jobs.map(j=>[j.ref,j.status,j.reason,j.pages,j.count]),[
      ["MY-A","done","",2,3],["MY-B","paused","login",0,0],["SG-C","done","",1,2]
    ]);
    await ui.getByText(/2 家完成\s+1 家暂停/).waitFor({timeout:5000});
    const elapsedMs = Date.now()-start;
    for (const {ctx,worker,page,original,binding,log} of sessions) {
      assert.equal(ctx.pages().length,1);
      assert.equal(page.url(),original);
      assert.equal(await worker.evaluate(()=>globalThis.panelOpens),0);
      assert.equal(await worker.evaluate(async()=> (await chrome.tabs.query({active:true}))[0].url),original);
      assert.equal(await worker.evaluate(async()=> (await chrome.runtime.getContexts({contextTypes:["SIDE_PANEL"]})).length),0);
      assert.deepEqual(log,binding.market==="SG"?["GET /product/edit/9003","GET /product/manage"]:["GET /home","GET /product/rating"]);
      if (binding.market==="SG") assert.equal(await page.locator("input").inputValue(),"尚未保存的商品标题");
    }
    assert.ok(calls.every(c=>["POST /health","POST /browser/pids/all"].includes(c)));
    const report = {time:new Date().toISOString(), elapsedMs, jobs, environments:preflight.rows,
      mode:"offline", operator:scope.operator, version:capabilities.version, bridge:capabilities.bridge,
      edge:dashboard.version(), node:process.version, managedActions:capabilities.actions,
      storeRequests:sessions.map(s=>[...s.log]), nativeHosts:sessions.length, sidePanels:0, preservedOriginals:3, businessWrites:0};
    await mkdir("output",{recursive:true});
    await ui.screenshot({path:"output/agent-dashboard.png",fullPage:true});
    await ui.close();
    report.faultChecks = await faults({
      session:sessions[0], until, request:(command,data)=>agent.request(command,data),
      async restart() { await agent.close(); agent = await launchExecutor(config); }
    });
    assert.ok(calls.every(c=>["POST /health","POST /browser/pids/all"].includes(c)));
    assert.ok(sessions.every(s=>s.log.every(line=>line.startsWith("GET "))));
    await writeFile("output/agent-acceptance.json",JSON.stringify(report,null,2));
    console.log("三店离线验收通过",report.elapsedMs,"ms");
  }
} finally {
  await dashboard?.close();
  await Promise.allSettled(contexts.map(c=>c.close()));
  await agent?.close();
  for (const server of servers) { server.close(); server.closeAllConnections(); }
  host?.remove();
  await rm(dir,{recursive:true,force:true,maxRetries:12,retryDelay:250});
}
