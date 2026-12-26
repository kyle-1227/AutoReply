import { code, day } from "../../../core/context/store-context.js";

const clean = (s) =>
  String(s ?? "")
    .trim()
    .slice(0, 4000);
function record(row, kind, now, fields = {}) {
  row.events.push({ kind, at: now, ...fields });
}
function note(row, text, now) {
  if (!text) throw Error("请输入备注内容");
  const id = crypto.randomUUID();
  row.notes.push({ id, text, at: now });
  record(row, "添加内部备注", now, { noteId: id });
}
function dueDate(date) {
  if (!date) return "";
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw Error("跟进日期无效");
  return date;
}

// All changes are applied to a private copy inside a single archive transaction.
export function applyAction(input, action, now = Date.now()) {
  const row = structuredClone(input);
  const { type, noteId } = action,
    text = clean(action.text),
    f = row.follow;
  if (["read", "unread", "view"].includes(type)) {
    if (type === "view") row.lastSeen = row.versions.length;
    row.unread = type === "unread";
    if (!row.unread) row.attention = false;
    if (input.unread === row.unread && input.lastSeen === row.lastSeen && input.attention === row.attention)
      return input;
  } else if (type === "note") note(row, text, now);
  else if (["editNote", "removeNote"].includes(type)) {
    const entry = row.notes.find((item) => item.id === noteId);
    if (!entry) throw Error("备注不存在");
    if (type === "removeNote") row.notes = row.notes.filter((n) => n !== entry);
    else {
      if (!text) throw Error("请输入备注内容");
      Object.assign(entry, { text, edited: now });
    }
    record(row, type === "editNote" ? "编辑备注" : "删除备注", now, { noteId });
  } else if (type === "unlink") {
    if (!row.order?.id) return input;
    row.order = { rejected: row.order.id };
    record(row, "解除订单关联", now);
  } else if (type === "link") {
    const id = code(action.id);
    if (!id || !action.confirmed) throw Error("请核实本店完整订单号及商品");
    row.order = { id, verifiedAt: now, source: "人工核实", url: action.url || "" };
    record(row, "已核实订单关联", now);
  } else {
    const label = {
      start: "加入跟进",
      reopen: "重新跟进",
      schedule: "更新跟进",
      finish: "完成跟进",
      cancel: "取消跟进",
    }[type];
    if (!label) throw Error("不支持的操作");
    if (type === "start" || type === "reopen") {
      if (f.state !== (type === "start" ? "none" : "done")) return input;
      row.follow = { state: "open", subject: clean(action.subject), due: dueDate(action.due), started: now, at: now };
    } else {
      if (f.state !== "open") return input;
      if (type === "schedule") {
        const offset = Number(action.offset);
        const due = offset ? day(f.due ? Date.parse(f.due) : now, offset) : action.due;
        Object.assign(f, { due: dueDate(due), at: now });
        if (action.subject !== undefined) f.subject = clean(action.subject);
      } else
        Object.assign(f, {
          state: type === "finish" ? "done" : "none",
          result: clean(action.result),
          due: "",
          at: now,
        });
    }
    record(row, label, now, { follow: { ...row.follow } });
    if (text) note(row, text, now);
  }
  return row;
}
