import { code, pageKind } from "../../core/context/store-context.js";

export function orderTarget(url, shop) {
  if (pageKind(url) !== "order") return null;
  const u = new URL(url);
  if (u.origin !== "https://seller-" + shop.market.toLowerCase() + ".tiktok.com" || u.username || u.password)
    return null;
  if (!/^\/orders?(?:\/(?:details?(?:\/\d+)?|list))?\/?$/.test(u.pathname)) return null;
  for (const key of ["shop_id", "seller_id", "shop_region"]) {
    if (u.searchParams.getAll(key).some((v) => v !== (key === "shop_region" ? shop.market : shop.shopId))) return null;
  }
  const path = u.pathname.match(/^\/orders?\/(?:detail|details)\/(\d+)\/?$/)?.[1];
  const param = ["order_no", "order_id", "orderId"].find((k) => u.searchParams.has(k));
  const ids = ["order_no", "order_id", "orderId"].flatMap((k) => u.searchParams.getAll(k)).concat(path ? [path] : []);
  if (ids.length && (!code(ids[0]) || new Set(ids).size !== 1)) return null;
  const id = code(ids[0]);
  if (!!id !== /\/details?(?:\/|$)/.test(u.pathname)) return null;
  const clean = new URL(u.pathname, u.origin);
  if (id && !path) clean.searchParams.set(param, id);
  if (u.searchParams.has("shop_region")) clean.searchParams.set("shop_region", shop.market);
  return { id, url: clean.href };
}
export function observeOrder(previous, incoming, now) {
  const id = code(incoming.id);
  if (!id) return previous;
  if (previous?.id && previous.id !== id) return { ...previous, conflict: id };
  if (previous?.rejected === id) return previous;
  return {
    ...previous,
    id,
    source: previous?.source || "评价",
    verifiedAt: previous?.verifiedAt || now,
    url: incoming.url || previous?.url || "",
  };
}
export function orderNavigation(row, shop, listUrl) {
  const order = row.order;
  if (!code(order?.id) || order.conflict) throw Error("请先核对订单关联");
  const target = orderTarget(order.url, shop);
  const list = orderTarget(listUrl, shop);
  if (target?.id === order.id) return { url: target.url, id: order.id, copy: false };
  if (shop.market === "MY" && order.source === "评价") {
    return {
      url: "https://seller-my.tiktok.com/order/detail?order_no=" + order.id + "&shop_region=MY",
      id: order.id,
      copy: false,
    };
  }
  return { id: order.id, url: list && !list.id ? list.url : "", copy: true };
}

// Executed in the seller tab. Only return a small vocabulary of visible status
// values. Never return the page, shipping address, buyer or tracking number.
export function readOrderFacts(shop, id, url) {
  if (location.href !== url || !/^\d+$/.test(id)) return null;
  const seller = JSON.parse(document.getElementById("atlas_inject_workbench-base-info")?.textContent || "{}")
    .seller_base_info?.seller;
  if (seller?.seller_id !== shop.shopId || seller.region_code !== shop.market) return null;
  const text = document.body.innerText;
  if (!text.match(/\d+/g)?.includes(id)) return null;
  const lines = text
    .split(/\n+/)
    .map((x) => x.trim())
    .filter(Boolean);
  const statuses =
    /^(?:已完成|已送达|已签收|已取消|已发货|已交付|已支付|未付款|待付款|待发货|待揽收|运输中|配送中|已揽收|已退款|部分退款|已退货|退款中|退货中|无售后|待处理|已关闭|Delivered|Completed|Cancelled|Shipped|Paid|Unpaid|Awaiting shipment|In transit|Out for delivery|Refunded|Partially refunded|Refund pending|Returned|Closed)$/i;
  const fields = {
    order: /^(订单状态|Order status)$/i,
    shipping: /^(物流状态|配送状态|Shipping status|Logistics status)$/i,
    afterSales: /^(售后状态|退款状态|After.sales status|Refund status)$/i,
  };
  const facts = { at: Date.now() };
  for (const [field, label] of Object.entries(fields)) {
    const values = new Set();
    lines.forEach((line, i) => {
      const [key, v] = line.split(/\s*[:：]\s*/);
      if (label.test(key) && statuses.test(v || lines[i + 1])) values.add(v || lines[i + 1]);
    });
    if (values.size === 1) facts[field] = [...values][0];
  }
  const visible = [...new Set(lines.filter((s) => statuses.test(s)))];
  if (visible.length === 1 && !Object.values(facts).includes(visible[0])) facts.visible = visible[0];
  return facts;
}
