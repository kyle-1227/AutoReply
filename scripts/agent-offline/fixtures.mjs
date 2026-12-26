import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

export const scope = {tenant:"demo", device:"windows-01", operator:"operator"};
export const shops = ["MY-A","MY-B","SG-C"].map((ref,index)=>({
  tenant:scope.tenant, device:scope.device, epoch:1, ref, market:ref.slice(0,2),
  shopId:"0010000000000000000"+(index+1), action:index===2?"products.read":"reviews.read"
}));

export async function listen(servers,handler) {
  const server = createServer(handler);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  servers.push(server);
  return "http://127.0.0.1:"+server.address().port;
}
export async function mockApi(servers) {
  const token = randomUUID(), calls = [], pids = {}, profiles = {};
  const origin = await listen(servers,(req,res)=>{
    calls.push(req.method+" "+req.url);
    if (req.headers["x-api-key"] !== token || req.method !== "POST" ||
        !["/health","/browser/pids/all"].includes(req.url)) {
      res.writeHead(403).end();
      return;
    }
    res.setHeader("content-type","application/json");
    res.end(JSON.stringify({success:true,data:req.url==="/health"?{}:pids}));
  });
  return {api:{port:Number(new URL(origin).port),token}, calls,pids,profiles};
}
const ratings = `<div data-tid="rating-list" id="reviews"></div>
<div data-tid="m4b_pagination" id="pager"><span aria-current="page">1</span>
<button>1</button><button>2</button><button aria-label="Next">下一页</button></div>
<script>
const buttons = pager.querySelectorAll("button");
pager["__reactFiber$sample"] = {memoizedProps:{total:3,pageSize:2}};
function render(page){
  pager.querySelector("span").textContent = page;
  buttons[2].disabled = page===2;
  reviews.replaceChildren();
  for(const id of page===1 ? ["00101","00102"] : ["00103"]){
    const row = document.createElement("div");
    const itemInfo = {main_review_id:id, product_info:{product_id:"6001",product_name:"样品"},star_level:5,review_text:"合成评价 "+id};
    row["__reactFiber$sample"] = {key:id,memoizedProps:{itemInfo}};
    row.textContent=itemInfo.review_text;
    reviews.appendChild(row);
  }
}
buttons[0].onclick=()=>render(1);
buttons[1].onclick=buttons[2].onclick=()=>render(2);
render(1);
</script>`;
const products = `<div role="tab" aria-selected="true">全部</div>
<table><tbody>${["009003","009004"].map(id=>`<tr><td>测试商品<br>ID: ${id}</td><td>售出 2</td><td>在售</td><td>8</td><td>SGD 12.20</td></tr>`).join("")}</tbody></table>
<div class="p-pagination">总行数 2<li aria-current="true">1</li><li class="p-pagination-item-next disabled">下一页</li></div>`;

export async function storefront(servers,shop) {
  const log = [];
  const origin = await listen(servers,(req,res)=>{
    if (req.url === "/favicon.ico" && req.method === "GET") return res.writeHead(204).end();
    log.push(req.method+" "+req.url);
    const pages = {"/home":"模拟首页", "/product/edit/9003":'<input value="商品标题">',
      "/product/rating":shop.ref==="MY-B"?'<input type="password" data-login>请登录':ratings,
      "/product/manage":products};
    if (req.method !== "GET" || !Object.hasOwn(pages,req.url)) return res.writeHead(403).end();
    const info = {seller_base_info:{seller:{seller_id:shop.shopId,region_code:shop.market}}};
    res.writeHead(200,{"Content-Type":"text/html; charset=utf-8","Cache-Control":"no-store",
      "Content-Security-Policy":"default-src 'none'; script-src 'unsafe-inline'; form-action 'none'; base-uri 'none'"});
    res.end(`<!doctype html><meta charset="utf-8"><script type="application/json" id="atlas_inject_workbench-base-info">${JSON.stringify(info)}</script>${pages[req.url]}`);
  });
  return {origin,log};
}
