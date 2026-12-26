import { current, low, activity } from "./record.js";
import { day } from "../../../core/context/store-context.js";
import { translation, pendingText } from "./translation-queue.js";
import { normalize, searchTerms } from "../../../shared/search/terms.js";

export const fields = {
  auto: "自动",
  order: "订单号",
  product: "商品 ID",
  sku: "SKU ID",
  id: "评价 ID",
  sellerSku: "商家 SKU",
  name: "商品名称及别名",
  variant: "商品规格",
  buyer: "顾客评价",
  original: "评价原文",
  zh: "中文翻译",
  reply: "已发布回复",
  notes: "内部备注",
  follow: "跟进记录",
};
export const idFields = ["order", "product", "sku", "id", "sellerSku"];
export const replies = {
  pending: "未回复",
  posted: "已回复",
  auto: "已自动回复",
  human: "已人工回复",
  manual: "待人工",
  working: "回复中",
  uncertain: "待确认",
  failed: "回复失败",
};
export const scopes = {
  all: "全部评价",
  low: "低星",
  follow: "跟进",
  up: "改善",
  manual: "待人工",
  task: "本轮任务",
  order: "同单评价",
};
export const ids = (r) => ({
  id: r.id,
  order: r.order?.conflict ? "" : r.order?.id,
  product: r.product.productId,
  sku: r.product.skuId,
  sellerSku: r.product.sellerSku,
});
export const untranslated = (r) => ["text", "extra"].some((f) => pendingText(r, f));
const isPosted = (r) => ["posted", "auto", "human"].includes(r.reply.status);
const prefixes = [
  ["sellerSku", /^(?:商家\s*sku|seller\s*sku)/i],
  ["sku", /^sku\s*id/i],
  ["product", /^(?:商品\s*id|product\s*id)/i],
  ["order", /^(?:订单\s*(?:号|id)|order\s*(?:no|id))/i],
  ["id", /^(?:评价\s*id|review\s*id)/i],
];
export function parseInput(input, field = "auto") {
  let value = String(input || "").trim();
  for (const [type, rx] of prefixes) {
    if ((field === "auto" || field === type) && rx.test(value)) {
      const part = value.replace(rx, "").replace(/^[\s:：#]+/, "");
      if (part && (type === "sellerSku" || /^\d+$/.test(part))) return { field: type, value: part };
    }
  }
  if (field === "auto" || field === "product")
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && /(^|\.)tiktok\.com$/.test(url.hostname)) {
        const id =
          url.searchParams.get("product_id") || url.pathname.match(/\/product\/(?:detail\/)?(\d+)(?:\/|$)/)?.[1];
        if (/^\d+$/.test(id)) return { field: "product", value: id };
      }
    } catch {}
  return { field, value };
}
export function batchLookup(rows, input, field = "order", column = 0) {
  if (!idFields.includes(field)) throw Error("请选择编号类型");
  const map = new Map(),
    seen = new Set(),
    selected = new Set();
  for (const row of rows) {
    const key = ids(row)[field];
    if (!key) continue;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(row.id);
  }
  const lines = input
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .flatMap((l) => (l.includes("\t") ? [l.split("\t")[column] || ""] : l.split(/[,，]/)));
  const report = lines.map((line) => {
    const { value } = parseInput(line, field);
    let state = "命中";
    if (!value || /^\d+(\.\d+)?e[+-]?\d+$/i.test(value) || (field !== "sellerSku" && !/^\d+$/.test(value)))
      state = "格式异常";
    else if (seen.has(value)) state = "重复";
    else if (!map.has(value)) state = "未命中";
    seen.add(value);
    if (state === "命中") for (const id of map.get(value)) selected.add(id);
    return { value, state, count: map.get(value)?.length || 0 };
  });
  return { report, selected: [...selected] };
}
export { searchTerms };
export function keyword(row, q, parsed, catalog) {
  const { field, value } = parsed;
  const raw = ids(row),
    needle = normalize(value);
  if (!needle && !q.exclude) return { rank: 0 };
  if (needle && (idFields.includes(field) || field === "auto")) {
    const hits = idFields.filter((k) => (field === "auto" || k === field) && raw[k] === value);
    if (hits.length) return { rank: 2, label: hits.map((k) => fields[k]).join("、"), value };
    if (field !== "auto" || /^\d{8,}$/.test(value)) return null;
  }
  const terms = searchTerms(value, q.mode),
    except = searchTerms(q.exclude || "");
  const p = row.product,
    doc = catalog?.get(p.productId);
  const common = {
    name: [p.title, p.model, doc?.name, ...(doc?.aliases || [])],
    variant: [p.variant],
    reply: [row.reply.text, translation(row, "reply")],
    notes: row.notes.map((n) => n.text),
    follow: row.events.flatMap((e) => [e.follow?.subject, e.follow?.result]),
  };
  for (let i = row.versions.length; i > 0; i--) {
    const v = row.versions[i - 1],
      past = i !== row.versions.length;
    if (past && !q.history) break;
    const values = {
      ...(past ? {} : common),
      original: [v.text, v.extra],
      zh: [translation(row, "text", i), translation(row, "extra", i)],
    };
    const targets = Object.entries(values)
      .filter(([key]) => field === "auto" || field === key || (field === "buyer" && ["original", "zh"].includes(key)))
      .flatMap(([k, arr]) =>
        arr
          .map(
            (s, i) =>
              s && {
                field: k,
                label: i === 1 && k === "zh" ? "追评译文" : i === 1 && k === "original" ? "追评原文" : fields[k],
                value: s,
                n: normalize(s),
              },
          )
          .filter(Boolean),
      );
    const match = (t) => targets.some((x) => x.n.includes(t));
    if (except.some(match)) continue;
    if (!terms.length || (q.mode === "any" ? terms.some(match) : terms.every(match))) {
      const found = targets.find((x) => terms.some((t) => x.n.includes(t)));
      return { rank: 1, ...found, past: past ? v.at : null };
    }
  }
  return null;
}
function dateValue(row, q) {
  const v = current(row);
  return {
    created: row.created,
    modified: v.modified,
    observed: v.at,
    reply: row.reply.time,
    improved: row.improvedAt,
    due: row.follow.due,
    done: row.follow.state === "done" ? row.follow.at : 0,
  }[q.time || "created"];
}
function matches(row, q, now) {
  const v = current(row),
    today = day(now);
  if (
    (q.scope === "low" && !low(row)) ||
    (q.scope === "follow" && row.follow.state === "none") ||
    (q.scope === "up" && !row.improvedAt) ||
    (q.scope === "manual" && row.reply.status !== "manual") ||
    (q.scope === "order" && (!q.order || ids(row).order !== q.order))
  )
    return false;
  if (q.notice && !activity(row, today)[q.notice]) return false;
  if (q.stars?.length && !q.stars.includes(row.rating)) return false;
  if (q.variants?.length && !q.variants.includes(row.product.variant)) return false;
  for (const field of ["reply", "follow", "content", "change", "was", "improve"])
    if (Array.isArray(q[field])) {
      if (q[field].length && !q[field].some((value) => matches(row, { [field]: value }, now))) return false;
      q = { ...q, [field]: "" };
    }
  if (q.was && !row.versions.some((x) => x.rating === Number(q.was))) return false;
  if (q.read && row.unread !== (q.read === "unread")) return false;
  if (
    q.reply &&
    !(q.reply === "sent" ? isPosted(row) : q.reply === "unsent" ? !isPosted(row) : row.reply.status === q.reply)
  )
    return false;
  if ((q.product && row.product.productId !== q.product) || (q.sku && row.product.skuId !== q.sku)) return false;
  if (
    q.content &&
    !{
      text: v.text || v.extra,
      image: v.media.some((m) => m.kind === "image"),
      video: v.media.some((m) => m.kind === "video"),
      any: v.text || v.extra || v.media.length,
      empty: !v.text && !v.extra && !v.media.length,
    }[q.content]
  )
    return false;
  if (q.note && !!row.notes.length !== (q.note === "yes")) return false;
  if (q.linked && !!ids(row).order !== (q.linked === "yes")) return false;
  if (q.translated && untranslated(row) !== (q.translated === "no")) return false;
  if (
    q.improve &&
    !{
      high: row.improvedAt && row.rating >= 4,
      low: row.improvedAt && low(row),
      again: row.fellAgain,
      multi: row.versions.filter((v) => v.changes.includes("升星")).length >= 2,
    }[q.improve]
  )
    return false;
  if (q.change && !row.versions.slice(1).some((x) => q.change === "any" || x.changes.includes(q.change))) return false;
  const f = row.follow;
  if (
    q.follow &&
    !(q.follow === "overdue"
      ? f.state === "open" && f.due && f.due < today
      : q.follow === "today"
        ? f.state === "open" && f.due === today
        : f.state === q.follow)
  )
    return false;
  const time = dateValue(row, q),
    date = typeof time === "string" ? time : day(time);
  if (q.range === "unknown") return !date;
  const from =
    q.range === "custom" ? q.from : q.range ? day(now, q.range === "yesterday" ? -1 : 1 - Number(q.range)) : null;
  const to = q.range === "custom" ? q.to : q.range ? day(now, q.range === "yesterday" ? -1 : 0) : null;
  return (!from || date >= from) && (!to || (date && date <= to));
}
export function query(rows, q = {}, catalog, now = Date.now()) {
  const parsed = parseInput(q.value, q.field),
    chosen = q.ids ? new Set(q.ids) : null;
  const base = rows.filter((row) => (!chosen || chosen.has(row.id)) && matches(row, q, now));
  const result = [];
  for (const row of base) {
    const hit = keyword(row, q, parsed, catalog);
    if (hit) result.push({ row, hit });
  }
  const sort = q.sort || { low: "observed", up: "improved", follow: "due" }[q.scope] || "created";
  const score = (r) =>
    ({
      star: -(r.rating || 9),
      high: r.rating,
      old: -(r.created || Infinity),
      unread: +r.unread,
      unsent: +!isPosted(r),
      due: -(Date.parse(r.follow.due) || Infinity),
      improved: r.improvedAt,
      observed: current(r).at,
      created: r.created || 0,
    })[sort];
  result.sort(
    (a, b) =>
      b.hit.rank - a.hit.rank ||
      score(b.row) - score(a.row) ||
      current(b.row).at - current(a.row).at ||
      a.row.id.localeCompare(b.row.id),
  );
  return { base, result, parsed };
}
