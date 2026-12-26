const byId = id => document.getElementById(id);
const labels = {
  ready:"已连接", closed:"未运行", unbound:"未绑定", disconnected:"插件断开", ambiguous:"归属不明",
  mismatch:"绑定不符", incompatible:"版本不兼容", offline:"接口离线", revoked:"授权已撤销",
  queued:"排队中", sent:"已派发", running:"读取中", done:"已完成", paused:"已暂停", stopping:"正在暂停",
  login:"需要登录", verification:"需要人工验证", identity:"店铺不符", page_changed:"页面变化",
  window:"窗口不唯一", takeover:"标签被接管", busy:"环境占用", expired:"租约到期",
  interrupted:"连接中断", cleanup:"请检查工作页", operator:"人工暂停", restarted:"执行器重启",
  invalid_receipt:"数据未核对"
};
let state, sending = false, online = false, poll;
const checked = new Set();
const inputs = () => [...document.querySelectorAll("#rows input:enabled")];
const selected = () => inputs().filter(el=>el.checked).map(el=>el.value);
function updateSelection() {
  const n = selected().length, total = inputs().length;
  byId("all").checked = n > 0 && n === total;
  byId("all").indeterminate = n > 0 && n < total;
  byId("all").disabled = !total;
  byId("selected").textContent = "已选 "+n+" / "+total+" 家可用店铺";
  byId("start").disabled = !online || !n || sending;
}
byId("all").onchange = e=>{
  for (const input of inputs()) {
    input.checked = e.target.checked;
    if (input.checked) checked.add(input.value); else checked.delete(input.value);
  }
  updateSelection();
};
function launch(refs) {
  void request({command:"start",refs,key:crypto.randomUUID()});
}
byId("start").onclick = ()=>launch(selected());

function append(parent,tag,text,style) {
  const el = document.createElement(tag);
  el.textContent = text;
  if (style) el.className = style;
  parent.appendChild(el);
  return el;
}
const clock = time => new Date(time).toLocaleTimeString("zh-CN",{hour12:false});
function render(data) {
  const rows = byId("rows");
  rows.replaceChildren();
  for (const shop of data.rows) {
    const tr = rows.insertRow(), job = data.jobs.findLast(j=>j.ref===shop.ref);
    const active = job && !["done","paused"].includes(job.status);
    const input = append(tr.insertCell(),"input","");
    input.type = "checkbox";
    input.value = shop.ref;
    input.setAttribute("aria-label",shop.ref);
    input.disabled = shop.status !== "ready" || !!active;
    input.checked = checked.has(shop.ref) && !input.disabled;
    input.onchange = ()=>{
      if (input.checked) checked.add(shop.ref); else checked.delete(shop.ref);
      updateSelection();
    };
    tr.insertCell().textContent = shop.ref;
    append(tr.insertCell(),"span",labels[shop.status],"badge "+shop.status);
    tr.insertCell().textContent = shop.action==="reviews.read"?"商品评价":"商品清单";
    append(tr.insertCell(),"span",job?labels[job.status]:"待巡查","badge "+(job?.status||""));
    tr.insertCell().textContent = labels[job?.reason] || (job?.pages ? job.pages+" 页 · "+job.count+" 条" : "—");
    const action = tr.insertCell();
    if (active && job.status!=="stopping") append(action,"button","暂停").onclick = ()=>request({command:"pause",id:job.id});
    else if (job?.status==="paused" && !input.disabled)
      append(action,"button",job.pages?"继续巡查":"重新巡查").onclick = ()=>request({command:"resume",id:job.id});
    else action.textContent = "—";
  }
  const history = byId("history");
  history.replaceChildren();
  if (!data.jobs.length) append(history,"div","选择店铺并开始巡查，批次进度会显示在这里。","summary");
  for (const [batch,jobs] of Object.entries(Object.groupBy(data.jobs,j=>j.batch)).reverse()) {
    const block = append(history,"div","","summary");
    append(block,"b","批次 "+batch.slice(0,8));
    append(block,"span",jobs.map(j=>j.ref).join("、"));
    const done = jobs.filter(j=>j.status==="done").length, paused = jobs.filter(j=>j.status==="paused").length;
    append(block,"b",done+" 家完成　"+paused+" 家暂停　"+(jobs.length-done-paused)+" 家处理中");
    append(block,"span",clock(Math.max(...jobs.map(j=>j.updated))));
  }
}
async function request(body) {
  const reading = body.command==="status";
  if (sending || (reading && poll)) return;
  const controller = new AbortController();
  if (reading) poll = controller;
  else {
    sending = true;
    poll?.abort();
    byId("error").textContent = "";
    updateSelection();
  }
  try {
    const response = await fetch("api",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify(body),signal:AbortSignal.any([controller.signal,AbortSignal.timeout(10000)])});
    if (!response.ok) throw Error("request");
    const data = await response.json();
    if (controller.signal.aborted) return;
    if (JSON.stringify(state)!==JSON.stringify(data)) render(data);
    state = data;
    online = true;
    byId("updated").textContent = "已刷新 "+clock(Date.now());
  } catch {
    if (controller.signal.aborted) return;
    online = false;
    byId("error").textContent = "未能确认执行结果。请刷新核对批次和环境状态。";
  } finally {
    if (reading) poll = null;
    else sending = false;
    byId("connection").textContent = online?"本机执行器在线":"执行器未连接";
    byId("connection").classList.toggle("offline",!online);
    updateSelection();
  }
}
await request({command:"status"});
setInterval(()=>request({command:"status"}),600);
