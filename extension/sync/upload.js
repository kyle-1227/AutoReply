import { pending, acknowledge, updateMeta } from "../storage/archive.js";
import { envelope } from "./payload.js";

const sending = new Set();
const cursors = new Map();
export async function flush(key, native, limit = 25) {
  if (sending.has(key)) return;
  sending.add(key);
  let after = cursors.get(key) || "",
    errorMessage = "";
  try {
    for (let i = 0; i < limit; i++) {
      const entry = await pending(key, after);
      if (!entry) {
        if (!i && after) {
          after = "";
          cursors.delete(key);
          i--;
          continue;
        }
        cursors.delete(key);
        break;
      }
      const body = envelope(entry);
      after = entry.item.id;
      if (i === limit - 1) cursors.set(key, after);
      if (new TextEncoder().encode(JSON.stringify(body)).length > 1000000) {
        errorMessage = "单条评价历史过大，已保留待传记录";
        continue;
      }
      let ack;
      try {
        ack = await native.request("review_submit", body);
      } catch (err) {
        if (err.code !== "REVIEW_RECORD") throw err;
        errorMessage = err.message;
        continue;
      }
      if (!ack?.accepted || ack.eventId !== body.eventId || ack.revision !== body.revision)
        throw Error("平台回执与当前记录不符");
      await acknowledge(key, entry.item);
    }
  } catch (error) {
    errorMessage = error.message;
  } finally {
    try {
      if (errorMessage) await updateMeta(key, (m) => (m.pair ? { ...m, uploadError: errorMessage } : m));
    } finally {
      sending.delete(key);
    }
  }
}
