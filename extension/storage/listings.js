import { shopKey } from "../core/store/identity.js";

export const listingStores = ["listings", "listing_skus", "listing_versions", "listing_changes", "listing_issues",
  "listing_read_states", "listing_followups", "listing_drafts", "listing_assets", "listing_tasks", "listing_task_items",
  "listing_results", "listing_sync_state", "listing_outbox"];
let connection;
function open() {
  return connection ||= new Promise((resolve, reject) => {
    const req = indexedDB.open("autoreply.listings", 1);
    req.onupgradeneeded = () => {
      for (const name of listingStores) {
        const store = req.result.createObjectStore(name, { keyPath: ["scope", "id"] });
        store.createIndex("scope", "scope");
      }
    };
    req.onerror = () => { connection = null; reject(req.error); };
    req.onsuccess = () => {
      req.result.onversionchange = () => { req.result.close(); connection = null; };
      resolve(req.result);
    };
  });
}
const read = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});

// The scope belongs to the verified tab, never to an imported document. A transaction
// callback can await IDB requests only. No tab, file or network I/O while it is open.
export function listingDB(shop, enterprise = "local") {
  const key = shopKey(shop);
  if (!/^\d{1,50}$/.test(shop.shopId) || !enterprise) throw Error("无效的店铺身份");
  const scope = JSON.stringify([enterprise, key]);
  async function run(names, write, operation) {
    const db = await open();
    const tx = db.transaction(names, write ? "readwrite" : "readonly", write ? { durability: "strict" } : {});
    const done = new Promise((resolve, reject) => {
      tx.oncomplete = resolve;
      tx.onabort = () => reject(tx.error || Error("商品库写入中断"));
    });
    const api = {
      get: async (name, id) => (await read(tx.objectStore(name).get([scope, id])))?.data,
      all: async name => (await read(tx.objectStore(name).index("scope").getAll(scope))).map(v => v.data),
      put: (name, id, data) => tx.objectStore(name).put({ scope, id, data }),
      remove: (name, id) => tx.objectStore(name).delete([scope, id]),
    };
    try {
      const value = await operation(api);
      await done;
      return value;
    } catch (error) {
      try { tx.abort(); } catch {}
      await done.catch(() => {});
      throw error;
    }
  }
  return { key, scope, run,
    all: name => run([name], false, tx => tx.all(name)),
    get: (name, id) => run([name], false, tx => tx.get(name, id)),
    put: (name, id, data) => run([name], true, tx => { tx.put(name, id, data); }),
    update: (name, id, reduce) => run([name], true, async tx => {
      const next = reduce(await tx.get(name, id));
      tx.put(name, id, next);
      return next;
    }),
  };
}
