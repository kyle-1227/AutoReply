import { day, timestamp, code } from "../../../core/context/store-context.js";
import { observeOrder, orderTarget } from "../../orders/link.js";

export const low = (r) => r.rating >= 1 && r.rating <= 3;
export const current = (r) => r.versions.at(-1);
const text = (value) => (typeof value === "string" ? value.trim() : "");
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
function mediaKey(m) {
  if (m.kind === "video" && m.assetId) return "video:" + m.assetId;
  return new URL(m.url).pathname;
}
function resolveLegacyVideos(row, attachments) {
  // Older builds only stored a signed URL. Attribute a rendition to a video
  // solely when its exact file appears among that video's current renditions.
  const known = attachments.filter((m) => m.kind === "video" && m.assetId && Array.isArray(m.variants));
  if (!known.length) return;
  for (const v of row.versions)
    for (const m of v.media) {
      if (m.kind !== "video" || m.assetId) continue;
      const u = new URL(m.url),
        file = u.pathname.split("/").filter(Boolean).at(-1);
      if (!/(^|\.)tiktokcdn\.com$/i.test(u.hostname) || !file || file.length < 24) continue;
      const match = known.filter((x) => x.variants.includes(file));
      if (match.length === 1) m.assetId = text(match[0].assetId);
    }
  if (
    row.versions.length !== 2 ||
    row.lastSeen ||
    !row.unread ||
    !row.attention ||
    row.notes.length ||
    row.follow.state !== "none" ||
    row.events.some((e) => !e.reply)
  )
    return;
  const [base, second] = row.versions;
  if (
    !base.silent ||
    !same(second.changes, ["视频变化"]) ||
    base.modified !== second.modified ||
    base.media.some((m) => m.kind === "video" && !m.assetId) ||
    compare(base, second).length
  )
    return;
  // Keep the observation locally without counting the URL refresh as a buyer edit.
  (row.mediaRefreshes ||= []).push(row.versions.pop());
  row.unread = false;
  row.attention = false;
}
export function compare(old, next) {
  if (!old) return ["新增评价"];
  const changes = [];
  if (next.rating && old.rating && old.rating !== next.rating) changes.push(next.rating < old.rating ? "降星" : "升星");
  if (old.text !== next.text) changes.push("文字修改");
  if (old.extra !== next.extra) changes.push("追评");
  for (const type of ["image", "video"]) {
    // Compare stable paths, never CDN signatures or the temporary host.
    const paths = (v) =>
      v.media
        .filter((m) => m.kind === type)
        .map(mediaKey)
        .sort();
    if (!same(paths(old), paths(next))) changes.push(type === "image" ? "图片变化" : "视频变化");
  }
  return changes;
}
function replyUpdate(row, reply, now) {
  if (
    !reply ||
    !["posted", "auto", "human", "pending", "working", "manual", "failed", "uncertain"].includes(reply.status)
  )
    return;
  const old = row.reply,
    posted = ["posted", "auto", "human"];
  if (old && posted.includes(old.status) && !posted.includes(reply.status) && !reply.removed) return;
  if (reply.status === "posted" && posted.includes(old?.status) && (!reply.text || old.text === reply.text)) {
    if (!old.time && timestamp(reply.time)) old.time = timestamp(reply.time);
    return;
  }
  const next = {
    status: reply.status,
    text: posted.includes(reply.status) ? text(reply.text) : "",
    time: timestamp(reply.time),
    removed: !!reply.removed,
  };
  if (same(old, next)) return;
  row.reply = next;
  if (posted.includes(next.status) || next.removed)
    row.events.push({ kind: next.removed ? "回复已移除" : "店铺已回复", at: now, reply: next });
}
export function mergeReview(input, data, { baseline = false, now = Date.now(), shop } = {}) {
  const id = text(data.reviewId);
  if (!id || id.length > 160 || (input && input.id !== id)) throw Error("评价编号无效");
  const row = input
    ? structuredClone(input)
    : {
        id,
        observed: now,
        product: {},
        versions: [],
        events: [],
        notes: [],
        translations: {},
        follow: { state: "none" },
        unread: false,
        attention: false,
        lastSeen: 0,
      };
  if (data.replyOnly) {
    if (!input) return null;
    replyUpdate(row, data.reply, now);
    return same(input, row) ? input : row;
  }
  const p = data.product || {};
  for (const field of ["productId", "title", "variant", "skuId", "sellerSku", "model"]) {
    if (text(p[field])) row.product[field] = text(p[field]);
  }
  const target = orderTarget(data.orderUrl, shop);
  const idFromField = code(data.orderId);
  if (data.orderUrl && !target?.id) {
    row.order = { ...row.order, conflict: idFromField || "来源未核实" };
  } else row.order = observeOrder(row.order, { id: idFromField || target?.id, url: target?.url }, now);
  if (target?.id && idFromField && target.id !== idFromField) row.order.conflict = target.id;
  if (data.page) {
    row.page = data.page;
    row.pageSize = data.pageSize || 10;
    row.position = data.position ?? (row.page - 1) * row.pageSize;
  }
  row.created ||= timestamp(data.createdAt);
  const modified = timestamp(data.modifiedAt);
  if (modified && current(row)?.modified && modified < current(row).modified) return input;
  resolveLegacyVideos(row, data.attachments || []);
  const prev = current(row);
  const media = (data.attachments || [])
    .filter((m) => ["image", "video"].includes(m.kind) && URL.canParse(m.url) && new URL(m.url).protocol === "https:")
    .map(({ kind, url, assetId }) => ({
      kind,
      url,
      ...(kind === "video" && text(assetId) ? { assetId: text(assetId) } : {}),
    }));
  for (const [key, kind] of [
    ["imageOmitted", "image"],
    ["videoOmitted", "video"],
  ]) {
    if (prev && data[key])
      for (const item of prev.media.filter((m) => m.kind === kind)) {
        if (!media.some((m) => mediaKey(m) === mediaKey(item))) media.push(item);
      }
  }
  const v = {
    rating: Number.isInteger(data.rating) && data.rating > 0 && data.rating <= 5 ? data.rating : (prev?.rating ?? null),
    text: text(data.text),
    extra: data.extra === undefined ? prev?.extra || "" : text(data.extra),
    media,
    at: now,
    modified,
  };
  const changes = compare(prev, v);
  if (changes.length) {
    const silent = !prev && baseline;
    const alert = !silent && (prev ? changes.some((x) => x !== "升星") : low(v));
    const improved = changes.includes("升星") && low(prev);
    if (improved) row.improvedAt = modified || now;
    if (row.improvedAt && changes.includes("降星")) row.fellAgain = true;
    row.rating = v.rating;
    row.versions.push({ ...v, changes, silent, alert, improved });
    if (!silent) {
      row.unread = !!(alert || (!prev && low(v)) || (low(v) && row.unread));
      row.attention = !!alert;
    }
  } else if (prev) {
    prev.media = media;
    if (modified) prev.modified = modified;
    if (!prev.rating && v.rating) prev.rating = row.rating = v.rating;
  }
  const pr = data.platformReply;
  if (pr?.count > 0 && !pr.removed) replyUpdate(row, { status: "posted", text: pr.text, time: pr.time }, now);
  else if (pr?.removed) replyUpdate(row, { status: "pending", removed: true }, now);
  row.reply ||= { status: "pending", text: "", time: null, removed: false };
  return same(input, row) ? input : row;
}
export function taskReply(item) {
  if (!item.platformReview?.reviewId) return;
  const status =
    item.publishState === "checking" || item.publishState === "uncertain"
      ? "uncertain"
      : item.status === "replied"
        ? item.replySource === "automatic"
          ? "auto"
          : "human"
        : item.status === "skipped" && ["external", "already_replied"].includes(item.skip?.reason)
          ? "posted"
          : item.status === "skipped" && item.skip?.reason === "unknown"
            ? "uncertain"
            : { manual: "manual", processing: "working", approved: "working", failed: "failed", pending: "pending" }[
                item.status
              ];
  if (!status) return;
  return {
    reviewId: item.platformReview.reviewId,
    replyOnly: true,
    reply: { status, ...(item.status === "replied" ? { text: item.reply, time: item.completedAt } : {}) },
  };
}
export function activity(row, date = day()) {
  const vs = row.versions.filter((v) => !v.silent && day(v.at) === date);
  return {
    fresh: vs.some((v) => v.changes.includes("新增评价") && low(v)),
    changes: vs.some((v) => v.alert && !v.changes.includes("新增评价")),
    up: vs.some((v) => v.improved),
    due: row.follow.state === "open" && !!row.follow.due && row.follow.due <= date,
  };
}
