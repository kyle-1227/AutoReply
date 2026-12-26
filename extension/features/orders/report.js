// Read a user-selected report in memory. Never keep full CSV rows or buyer columns.
function* csvLines(input) {
  const source = input.replace(/^\uFEFF/, "");
  const delimiter = source.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
  let line = [],
    value = "",
    quoted = false;
  for (let i = 0; i <= source.length; i++) {
    const c = source[i];
    if (c === '"') {
      if (quoted && source[i + 1] === '"') {
        value += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (c === delimiter || c === "\n" || c === undefined)) {
      line.push(value.trim());
      value = "";
      if (c !== delimiter) {
        yield line;
        line = [];
      }
    } else if (c !== "\r" && c !== undefined) value += c;
  }
  if (quoted) throw Error("报表引号未闭合");
}
const columns = {
  shop: ["shop id", "seller id", "店铺id", "店铺编号", "商家id"],
  market: ["market", "site", "shop region", "站点", "店铺站点"],
  id: ["order id", "order no", "订单id", "订单号", "订单编号"],
  time: ["export time", "exported at", "导出时间", "数据时间"],
  order: ["order status", "订单状态"],
  shipping: ["shipping status", "logistics status", "物流状态"],
  afterSales: ["return/refund status", "refund status", "after-sales status", "售后状态", "退款状态"],
};
export function reportFacts(text, shop, id, providedTime = "", now = Date.now()) {
  const lines = csvLines(text),
    header = lines.next().value.map((h) => h.toLowerCase().replaceAll("_", " "));
  const pos = Object.fromEntries(
    Object.entries(columns).map(([key, labels]) => [key, header.findIndex((h) => labels.includes(h))]),
  );
  if ([pos.shop, pos.id, pos.market].includes(-1)) throw Error("报表需有店铺 ID、站点及完整订单号列");
  let latest;
  for (const line of lines) {
    if (line[pos.id] !== id || line[pos.shop] !== shop.shopId || line[pos.market]?.toUpperCase() !== shop.market)
      continue;
    const raw = (line[pos.time] || providedTime).replace(" ", "T");
    if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d(:\d\d)?$/.test(raw)) throw Error("请确认报表导出时间");
    const at = Date.parse(raw + "+08:00");
    if (!Number.isFinite(at) || at > now) throw Error("导出时间无效或晚于当前时间");
    if (latest && at < latest.at) continue;
    if (!latest || at > latest.at) latest = { at };
    for (const k of ["order", "shipping", "afterSales"]) {
      const value = line[pos[k]];
      if (!value || value.length > 60) continue;
      latest[k] = latest[k] && latest[k] !== value ? "多行状态不一致" : value;
    }
  }
  if (!latest) throw Error("未匹配本店、站点及完整订单号，请核对报表");
  return latest;
}
