export const request = (req) =>
  new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

let connected;
export function openArchive() {
  if (!connected)
    connected = new Promise((resolve, reject) => {
      const req = indexedDB.open("autoreply.operations", 2);
      req.onupgradeneeded = (event) => {
        const db = req.result;
        // One review is the transaction boundary for versions, notes, reads and follow-ups.
        if (event.oldVersion < 1) {
          const reviews = db.createObjectStore("reviews", { keyPath: ["scope", "id"] });
          reviews.createIndex("byProduct", ["scope", "product.productId"]);
          reviews.createIndex("byOrder", ["scope", "order.id"]);
          reviews.createIndex("byRating", ["scope", "rating"]);
          db.createObjectStore("sync_state");
          db.createObjectStore("sync_outbox", { keyPath: ["scope", "id"] });
        }
        if (event.oldVersion < 2) req.transaction.objectStore("reviews").createIndex("updates", ["scope", "sequence"]);
      };
      req.onerror = () => {
        connected = null;
        reject(req.error);
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          connected = null;
        };
        resolve(db);
      };
    });
  return connected;
}
export async function transaction(names, write, execute) {
  const db = await openArchive();
  const tx = db.transaction(names, write ? "readwrite" : "readonly");
  const finished = new Promise((resolve, reject) => {
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error || Error("评价数据库事务已中止"));
  });
  try {
    const result = await execute(...names.map((n) => tx.objectStore(n)));
    await finished;
    return result;
  } catch (error) {
    try {
      tx.abort();
    } catch {}
    await finished.catch(() => {});
    throw error;
  }
}
