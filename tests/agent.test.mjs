import { test } from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, connect } from "node:net";
import { once } from "node:events";
import { pair } from "../agent/pipe.mjs";
import assert from "node:assert/strict";
import { inventory, discover } from "../agent/discovery.mjs";
import { Scheduler } from "../agent/scheduler.mjs";
import { capabilities, validTask } from "../extension/core/tasks/managed-protocol.js";

const binding = { tenant: "acme", device: "local", ref: "MY-A", epoch: 2, market: "MY",
  shopId: "00123456789012345678", action: "reviews.read" };
const shops = [binding, { ...binding, ref: "MY-B", shopId: "2" }, { ...binding, ref: "SG-C", market: "SG", shopId: "3", action: "products.read" }];
const scope = { tenant: "acme", device: "local", operator: "operator" };
const hello = i => ({ ...capabilities, binding: shops[i], instance: "worker-" + i });
const connections = () => shops.map((_, i) => ({ pid: i+1, hello: hello(i), messages: [], send(m) { this.messages.push(m); } }));
const profiles = { "MY-A": "p1", "MY-B": "p2", "SG-C": "p3" };

test("只读发现只请求回环 health 与 pids，拒绝异常响应和重定向", async () => {
  const urls = [];
  const call = async (url, options) => {
    urls.push(url);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers["x-api-key"], "sample");
    return Response.json({ success: true, data: { p1: 12 } });
  };
  assert.deepEqual(await discover({port: 33222, token: "sample"}, call), { p1: 12 });
  assert.deepEqual(urls, ["http://127.0.0.1:33222/health", "http://127.0.0.1:33222/browser/pids/all"]);
  await assert.rejects(discover({port: "1@outside", token: "sample"}, call));
  await assert.rejects(discover({port: 33222, token: "sample"}, async () => Response.json({ success: false })));
});

test("只映射已登记交集，未开、重复 PID、旧版、错企业和旧绑定均不可调度", () => {
  const peers = connections();
  const get = pids => inventory(shops, profiles, pids, peers).map(x => x.status);
  assert.deepEqual(get({p1:1,p2:2,other:5}), ["ready","ready","closed"]);
  assert.deepEqual(get({p1:1,p2:1,p3:9}), ["ambiguous","ambiguous","disconnected"]);
  peers[0].hello.version = "old";
  peers[1].hello.binding = {...shops[1], tenant:"other"};
  peers[2].hello.binding = {...shops[2], epoch:1};
  assert.deepEqual(get({p1:1,p2:2,p3:3}), ["incompatible","mismatch","mismatch"]);
});

function scenario(t, filename = ":memory:") {
  const peers = connections();
  let now = 1000;
  const agent = new Scheduler({ filename, shops, scope, now: () => now });
  t.after(() => agent.close());
  agent.refresh(inventory(shops, profiles, {p1:1,p2:2,p3:3}, peers));
  const start = (refs = ["MY-A"], key = "batch-1") => agent.start({ ...scope, refs, key });
  const reply = (index, type, data = {}) => {
    const peer = peers[index], { task } = peer.messages.find(m => m.type === "run");
    return agent.receive(peer, { type, id: task.id, lease: task.lease, ...data });
  };
  return { agent, peers, start, reply, advance() { now += 60000; agent.tick(); } };
}
test("计划冻结、幂等领取、并发上限和同店互斥", t => {
  const { agent, start, peers, reply } = scenario(t);
  assert.throws(() => agent.start({...scope,tenant:"other",key:"x",refs:["MY-A"]}));
  assert.throws(() => agent.start({...scope,key:"x",refs:["MY-A"],url:"bad"}));
  const refs = shops.map(s=>s.ref);
  assert.equal(start(refs), start(refs));
  assert.throws(() => start(["MY-A"]));
  assert.throws(() => start(["MY-A"], "new"));
  assert.deepEqual(peers.map(p=>p.messages.length), [1,1,0]);
  const { task } = peers[0].messages[0];
  assert.ok(validTask(task, binding, 1000));
  for (const bad of [{url:"https://invalid"}, {action:"publish"}, {epoch:3}, {tenant:"other"}, {expires:999}])
    assert.ok(!validTask({...task, ...bad},binding,1000));
  reply(1,"blocked",{reason:"login"});
  assert.equal(peers[2].messages[0].type,"run");
  assert.equal(agent.list()[1].reason,"login");
});
test("分页回执去重，完成前必须核对总数，跨连接回执无效", t => {
  const { agent, start, peers, reply } = scenario(t);
  start();
  const { task } = peers[0].messages[0];
  agent.receive(peers[1], {type:"blocked",id:task.id,lease:task.lease,reason:"login"});
  reply(0,"accepted");
  const first = { page:1, total:2, ids:["001"], more:true };
  reply(0,"page",first); reply(0,"page",first);
  assert.equal(agent.list()[0].count,1);
  reply(0,"page",{page:2,total:2,ids:["002"],more:false});
  reply(0,"done");
  reply(0,"blocked",{reason:"login"});
  assert.equal(agent.list()[0].status,"done");
  assert.equal(agent.list()[0].count,2);
});
test("租约过期、撤权、掉线和人工暂停均拒绝迟到结果", t => {
  for (const reason of ["expired","revoked","disconnected","operator"]) {
    const { agent, peers, start, reply, advance } = scenario(t);
    start();
    if (reason === "expired") advance();
    else if (reason === "disconnected") agent.disconnect(peers[0]);
    else if (reason === "revoked") agent.revoke("MY-A");
    else {
      agent.pause(agent.list()[0].id);
      assert.equal(agent.list()[0].status,"stopping");
      reply(0,"blocked",{reason:"interrupted"});
    }
    reply(0,"done");
    assert.equal(agent.list()[0].status,"paused");
    assert.equal(agent.list()[0].reason,reason);
    if (reason === "revoked") assert.throws(() => start(["MY-A"],"again"));
  }
});

test("单实例、重启与续读，旧租约和篡改过的分页边界无法推进", t => {
  const dir = mkdtempSync(join(tmpdir(),"ar-queue-test-"));
  const file = join(dir,"jobs.sqlite");
  const first = scenario(t,file);
  first.start();
  assert.throws(()=>scenario(t,file), /locked/);
  const old = first.peers[0].messages[0].task;
  first.reply(0,"accepted");
  first.reply(0,"page",{page:1,total:2,ids:["101"],more:true});
  first.agent.close();
  const second = scenario(t,file);
  assert.equal(second.agent.list()[0].reason,"restarted");
  second.agent.resume(old.id);
  const peer = second.peers[0], current = peer.messages[0].task;
  assert.notEqual(current.lease,old.lease);
  assert.equal(current.boundary,1);
  second.agent.receive(peer,{type:"done",id:old.id,lease:old.lease});
  assert.equal(second.agent.list()[0].status,"sent");
  second.reply(0,"accepted");
  second.reply(0,"page",{page:1,total:2,ids:["999"],more:true});
  assert.equal(second.agent.list()[0].reason,"invalid_receipt");
  assert.equal(second.agent.list()[0].count,1);
  second.agent.close();
  rmSync(dir,{recursive:true,force:true});
});

test("缺页、重复编号、缺少最后一页、附加非白名单字段都不能完成", t=>{
  for (const message of [{page:2,total:1,ids:["3"],more:false},{page:1,total:2,ids:["1","1"],more:false},
    {page:1,total:3,ids:["1"],more:false},{page:1,total:1,ids:["1"],more:false,html:"unexpected"}]) {
    const {agent,start,reply} = scenario(t);
    start();
    reply(0,"accepted");
    reply(0,"page",message);
    assert.equal(agent.list()[0].reason,"invalid_receipt");
    assert.equal(agent.list()[0].count,0);
  }
});

test("未配对的本机桥接不能登记，也收不到任何任务或绑定信息", async t=>{
  let authorized = 0;
  const callbacks = {ready(){ authorized++; }, message(){ assert.fail("unexpected payload"); }, close(){}};
  const server = createServer(socket=>pair(socket,"agent-secret",true,callbacks));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const client = connect(server.address().port,"127.0.0.1");
  pair(client,"wrong-secret",false,callbacks);
  await once(client,"close");
  assert.equal(authorized,0);
});

test("模拟 Local API 掉线和重绑后不允许以旧授权继续", t=>{
  const {agent,start,peers} = scenario(t);
  start();
  const id = agent.list()[0].id;
  agent.refresh(inventory(shops,profiles,null,peers));
  assert.equal(agent.list()[0].reason,"offline");
  assert.throws(()=>agent.resume(id));
  peers[0].hello.binding = {...binding,epoch:3};
  agent.refresh(inventory(shops,profiles,{p1:1},peers));
  assert.throws(()=>agent.resume(id));
  assert.equal(peers[0].messages.filter(m=>m.type==="run").length,1);
});
