import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

// Only the throwaway MY-A context is touched. Never attach to a running desktop browser.
export async function faults({session,request,until,restart}) {
  const {ctx,worker,page,original} = session;
  const passed = [];
  const begin = async () => {
    const key = randomUUID();
    await request("start",{refs:["MY-A"],key});
    const state = await until(s=>s.jobs.at(-1)?.batch===key && s.jobs.at(-1).pages===1);
    const job = state.jobs.at(-1);
    assert.equal(job.status,"running");
    return job.id;
  };
  const paused = async reason => {
    const state = await until(s=>s.jobs.at(-1)?.status==="paused");
    const job = state.jobs.at(-1);
    assert.equal(job.reason,reason);
    assert.equal(job.pages,1);
    assert.equal(job.count,2);
    passed.push(reason);
    console.log("已验证暂停及检查点",reason);
  };
  const resume = async id=>{
    await request("resume",id);
    const state = await until(s=>s.jobs.at(-1)?.status==="done");
    const job = state.jobs.at(-1);
    assert.equal(job.id,id);
    assert.equal(job.pages,2);
    assert.equal(job.count,3);
    assert.equal(ctx.pages().length,1);
  };

  const first = await begin();
  const stopping = await request("pause",first);
  assert.equal(stopping.jobs.at(-1).status,"stopping");
  await paused("operator");
  await resume(first);

  await begin();
  const changeIdentity = shopId=>page.evaluate(id=>{
    const script = document.getElementById("atlas_inject_workbench-base-info");
    const data = JSON.parse(script.textContent);
    data.seller_base_info.seller.seller_id = id;
    script.textContent = JSON.stringify(data);
  },shopId);
  await changeIdentity("90000000");
  await paused("identity");
  await changeIdentity(session.binding.shopId);

  await begin();
  const work = ctx.pages().find(p=>p!==page);
  assert.ok(work);
  await work.bringToFront();
  await page.bringToFront();
  await paused("takeover");
  assert.equal(work.isClosed(),false);
  assert.equal(await work.locator("[aria-current=page]").innerText(),"1");
  await work.close();

  const interrupted = await begin();
  await restart();
  await paused("restarted");
  await until(s=>s.rows.filter(r=>r.status==="ready").length===3);
  for (let i=0;ctx.pages().length>1 && i<40;i++) await wait(100);
  assert.equal(ctx.pages().length,1);
  await resume(interrupted);
  passed.push("native_reconnect","resume_deduplicated");

  const loaded = ctx.waitForEvent("serviceworker",{timeout:12000});
  await worker.evaluate(()=>{setTimeout(()=>chrome.runtime.reload(),20);});
  const next = await loaded;
  assert.equal(next.url(),worker.url());
  await until(s=>s.rows.every(r=>r.ref!=="MY-A" || r.status==="ready"));
  const key = randomUUID();
  await request("start",{refs:["MY-A"],key});
  await until(s=>s.jobs.at(-1)?.batch===key && s.jobs.at(-1)?.status==="done");
  assert.equal(ctx.pages().length,1);
  assert.equal(page.url(),original);
  passed.push("worker_reload");
  return passed;
}
