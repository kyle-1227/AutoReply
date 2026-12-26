import { button as b, e, heading, select, stamp, time } from "../workbench/ui.js";
import { shops } from "./storage.js";
import { scenarios } from "./samples.js";

export function bar(s) {
  return `<div class="wb-demo"><strong>演示模式</strong>${b("shop", s.data.shop + " ⇄")}${b("tools", "场景")}${b("exit", "退出")}</div>
    ${s.tools ? `<div class="wb-block wb-simulation">
      <div class="wb-between"><strong>模拟卖家后台</strong>${b("reset", "重置演示")}</div>
      <small>仅使用虚构数据 · ${stamp(s.data.time)} · 切店后清空临时选择</small>
      ${select("store", Object.fromEntries(shops.map(x => [x,x])), s.data.shop, "切换演示店铺")}
      <div class="wb-row">${select("scenario", {"": "选择模拟场景", ...scenarios}, "", "演示场景")}</div>
      <div class="wb-row">${select("pageStatus", {"": "全部状态", 在售: "在售", 审核中: "审核中", 审核失败: "审核失败"}, s.page.status, "模拟在售状态")}
      ${select("size", {2: "2 款/页", 3: "3 款/页", 5: "5 款/页"}, s.page.size, "模拟每页条数")}
      ${b("sort", s.page.reverse ? "恢复顺序" : "倒序")}</div>
      <form data-sim class="wb-row"><input type="search" name="text" aria-label="模拟后台搜索" placeholder="模拟后台搜索" value="${e(s.page.text)}"><button>模拟搜索</button></form>
      <div class="wb-row">${b("page", "上一页", -1)}${b("page", "下一页", 1)}${b("race", "快速翻至第 3 页")}</div>
      </div>` : ""}`;
}
export function status(s) {
  const { sync, task, pageCheck, pageState } = s.data;
  const disabled = ["未配对","未授权"].includes(sync.state) || sync.component !== "就绪";
  return heading("数据状态") + `<article class="wb-block"><h3>本地读取</h3>
    <p>${e(pageState || "当前页已核实")} · ${time(pageCheck)}</p>
    <p>${e(s.data.shop)} · ${task.state === "完成" ? "全范围核实于 " + stamp(task.completed) : "全店覆盖不完整"}</p>
    ${b("reread", "重读当前页", "", "secondary")}
    <h3>模拟同步任务</h3>
    <p>${task.state} · 已核实 ${task.count} 款</p>
    ${task.state === "有差额" ? "<small>部分规格未读到，保留上次核实值。</small>" : ""}
    <div class="wb-row">${task.state === "读取中" ? b("task","暂停","已暂停") + b("task","模拟中断","中断") + b("task","模拟完成","完成")
      : b("task", ({"中断":"断点恢复","已暂停":"继续","有差额":"重试失败项"})[task.state] || "重新读取", "读取中")}</div></article>
    <article class="wb-block"><h3>模拟平台传输</h3>
    <p>本机组件${sync.component} · 平台${sync.state} · 待传 ${sync.queue.length} 条</p>
    <small>最近确认 ${sync.receipt ? stamp(sync.receipt) : "尚无回执"}</small>
    ${select("connection", { "": "模拟连接状态", 未配对:"未配对", 未授权:"商品未授权", 离线:"平台离线", 传输失败:"传输失败", 断开:"组件断开", 就绪:"组件就绪" }, "", "模拟连接状态")}
    ${disabled ? `<p>请在演示中恢复连接与授权，待传记录仍保留。</p>${b("configure", "模拟连接并授权") }` :
      `<div class="wb-row">${b("upload","恢复补传","补传","primary",!sync.queue.length && sync.state === "已确认")}${b("upload","模拟旧回执","旧回执","",!sync.queue.length)}</div>`}
    <small>演示不会连接本机组件，也不会发送商品资料。</small></article>`;
}
