import { cycle } from "../workbench/observations.js";
import { newTransfer } from "./transport.js";
import { shops } from "./storage.js";

const names = [
  ["随行保温杯 · 轻量旋盖 450 ml", "杯具 / 轻量随行杯", "MUG", 20, "bottle"],
  ["帆布托特包 · 通勤款", "日常帆布袋", "BAG", 36, "bag"],
  ["山茶香氛蜡烛 180 g", "茶香蜡烛", "TEA", 25, "candle"],
  ["落日釉陶瓷咖啡杯", "咖啡杯", "CUP", 32, "cup"],
  ["棉麻便携手提包", "日常帆布袋", "TOTE", 43, "bag"],
  ["真空保温瓶 · 大容量 800 ml", "户外水壶", "FLASK", 68, "bottle"],
  ["木芯蜡烛 · 雪松香", "木芯蜡烛", "WOOD", 29, "candle"],
  ["手作杯碟套装", "陶瓷杯碟", "SET", 56, ""],
  ["斜挎购物袋 · 可折叠", "折叠袋", "FOLD", 15, "bag"],
];
const colors = ["雾松绿", "奶油白", "杏仁棕", "岩灰", "柑橘橙"];
export const minutes = n => n * 60000;
const tick = (data, n = 5) => data.time += minutes(n);
export function sampleRow(shop, index) {
  const [title, catalog, code, price, image] = names[index];
  return {
    shop, id: "01729665567701000" + String(index + 1).padStart(2, "0"), title, image,
    status: index === 6 ? "审核中" : "在售", catalog, aliases: [code, index ? "系列 " + index : "便携杯"],
    note: "暂无", follow: "未跟进", due: null, complete: index !== 7,
    skus: colors.slice(0, [5, 2, 3, 2, 1, 2, 3, 1, 1][index]).map((name, j) => ({
      name, id: "0004827665770000" + index + "0" + j, seller: code + "-0" + (j + 1), stock: index === 7 ? null : 16 + j,
      currency: shop.startsWith("MY") ? "RM" : "S$", price: price + (index ? j : 0), low: false,
    })),
  };
}
export function seed(shop = shops[0]) {
  if (!shops.includes(shop)) throw Error("演示店铺不存在");
  const time = Date.parse("2026-05-18T09:00:00+08:00");
  const data = { schema: 1, shop, time, issues: [], notice: [], prefs: {}, seen: {},
    items: names.map((_, i) => ({ id: sampleRow(shop, i).id, checked: 0, history: [] })),
    sync: newTransfer(shop), task: { state: "有差额", count: 8 }, pageCheck: time };
  const rows = names.map((_, i) => sampleRow(shop, i));
  // Partial item shows available fields with no inferred stock or alerts.
  const partial = data.items[7];
  partial.value = rows[7];
  partial.stale = true;
  if (shop === shops[1]) rows[1].status = "审核失败";
  cycle(data, rows, { initial: true });
  tick(data, 75);
  if (shop === shops[0]) sampleAction(data, "multi");
  const second = structuredClone(data.items[1].value);
  second.title = "帆布托特包 · 通勤加宽款";
  cycle(data, [second]);
  tick(data, 55);
  second.skus[0].price = 33;
  cycle(data, [second]);
  data.pageCheck = data.time;
  data.sync.receipt = data.time;
  return data;
}

export const scenarios = {
  multi: "五个规格 · 四项异常", urgent: "升级缺货＋审核失败", extra: "同款新增紧急问题",
  repeat: "重复核实", nextDay: "跨日待核实", verify: "次日复核", partial: "部分恢复", recover: "补货恢复",
  again: "再次发生", price: "补货、改标题与两次调价", due: "缺货＋跟进到期", conflict: "资料关联冲突",
  incomplete: "列表部分可读", failed: "读取失败", empty: "当前页为空", offline: "离线 · 12 条待传",
};
export function sampleAction(data, action) {
  const rows = data.items.map(p => structuredClone(p.value));
  const [row, second] = rows;
  tick(data);
  const stock = (s, n, low = false) => Object.assign(s, { stock: n, low });
  if (action === "nextDay") { tick(data, 1440); return; }
  if (action === "verify" && data.time - data.items[0].checked < minutes(1440)) tick(data, 1440);
  if (["repeat", "verify"].includes(action)) {
    data.pageCheck = data.time;
    return cycle(data, rows);
  }
  if (action === "multi") {
    row.catalog = "未关联";
    row.skus.forEach((s, i) => stock(s, [0, 0, 2, 19, 20][i], i === 2));
  }
  if (["urgent", "again", "due"].includes(action)) {
    row.skus.forEach(s => stock(s, 0));
    if (action === "urgent") second.status = "审核失败";
    if (action === "due") { row.follow = "跟进中"; row.due = data.time - minutes(30); }
  }
  if (action === "conflict") row.catalog = "关联冲突";
  if (action === "extra") row.status = "违规限制";
  if (action === "partial") {
    stock(row.skus[0], 2, true);
    for (const sku of row.skus.slice(2)) stock(sku, 20);
  }
  if (["recover", "price"].includes(action)) {
    row.status = second.status = "在售";
    row.skus.forEach(s => stock(s, 18));
  }
  if (action === "price") {
    row.title = row.title.includes("升级") ? names[0][0] : "随行保温杯 · 升级款 450 ml";
    cycle(data, [row]);
    for (const price of [18, 20]) {
      tick(data, 40);
      row.skus[0].price = price;
      cycle(data, [row]);
    }
    return;
  }
  return cycle(data, [row, second]);
}
export function localChange(data, id, patch) {
  const item = data.items.find(i => i.id === id);
  if (!item || !item.value.complete) throw Error("资料不完整，无法确认操作对象");
  tick(data);
  cycle(data, [{ ...item.value, ...patch }], { source: "运营" });
}
