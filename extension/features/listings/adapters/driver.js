import { findProduct, ownedReader } from "../reader/navigate.js";
import { readInventory, joinInventory } from "../reader/enrich.js";
import { workTab, waitUntil } from "../reader/scan.js";
import { requireRelease } from "./capabilities.js";
import { nativeForm } from "./form.js";
import { compareItem, publishing, lifecycle } from "../tasks/model.js";
import { pairs } from "../publishing/drafts.js";
import { readImage } from "../../../shared/assets/listing-images.js";
import { code } from "../../../core/context/store-context.js";

export function publicationPlan(p) {
  const changes = [], axes = new Map();
  const add = (field, after, sku) => { if (after !== "" && after != null) changes.push({ field, after, sku, newSku: !!sku }); };
  for (const key of ["title", "brand", "description"]) add(key, p[key]);
  for (const [key, value] of Object.entries(pairs(p.attributes))) add("attribute:" + key, value);
  for (const [key, value] of Object.entries(p.logistics)) add(key, value);
  for (const sku of p.skus) {
    const spec = pairs(sku.name);
    for (const [name, option] of Object.entries(spec)) {
      if (!axes.has(name)) axes.set(name, new Set());
      axes.get(name).add(option);
    }
    const target = { ...sku, name: Object.values(spec).join(" / "), single: !sku.name && p.skus.length === 1 };
    for (const key of ["stock", "price", "seller"]) add(key, sku[key], target);
  }
  return { changes, create: true, category: p.category, images: p.images, axes: [...axes].map(([k, v]) => [k, [...v]]) };
}

export function verifiedDraft(draft, row) {
  if (row.title !== draft.title || row.category !== draft.category || row.description !== draft.description ||
      (draft.brand && draft.brand !== row.brand) || row.skus?.length !== draft.skus.length) return false;
  if (Object.entries(pairs(draft.attributes)).some(([k, v]) => row.attributes?.[k] !== v)) return false;
  if (Object.entries(draft.logistics).some(([k, v]) => v && row.logistics?.[k] !== v)) return false;
  return draft.skus.every(s => {
    const matches = row.skus.filter(r => r.seller === s.seller && (!s.name || r.name === Object.values(pairs(s.name)).join(" / ")));
    return matches.length === 1 && matches[0].stock === Number(s.stock) && matches[0].retail &&
      Number(matches[0].price) === Number(s.price);
  });
}

export function createDriver(ctx, db, check, onResult, browser = chrome, task) {
  let tab, plan;
  const close = async () => { await tab?.close(); tab = null; };
  const open = async path => {
    await close();
    tab = await workTab(ctx, path, browser);
  };
  const inject = async submit => {
    requireRelease(ctx.shop, plan.action, task);
    await check();
    const current = await browser.tabs.get(tab.id);
    if (current.active || current.windowId !== ctx.tab.windowId) throw Error("工作标签已被接管");
    const [res] = await browser.scripting.executeScript({ target: { tabId: tab.id }, func: nativeForm, args: [ctx.shop, { ...plan, submit }] });
    if (!res?.result || res.result.error) throw Error(res?.result?.error || "后台页面无回执");
    return res.result;
  };
  // Some MY edit views omit sale status. Resolve it from the exact listing
  // in an independent tab; a cached status cannot authorize an update.
  async function currentStatus(id) {
    const path = "/product/manage", work = await workTab(ctx, path, browser);
    try {
      const product = await findProduct(ownedReader(ctx, work, path, check, browser), id);
      if (product.shop !== db.key || product.id !== id || !product.status) throw Error("无法核实本店商品状态");
      return product.status;
    } finally { await work.close(); }
  }
  async function readItem(path, id, action, after = false) {
    const read = ownedReader(ctx, tab, path, check, browser);
    if (lifecycle(action)) return findProduct(read, id);
    const data = await waitUntil(async () => {
      const data = await read();
      if (!id) return data.kind === "create" && data;
      const row = data.rows.find(r => r.id === id);
      if (!row || !row.skus?.length || (!row.status && publishing(action))) return;
      if (after && publishing(action) && !row.category) return;
      return row;
    });
    if (id && !data.status) data.status = await currentStatus(id);
    if (action !== "stock") return data;
    const inventory = await readInventory(ctx, check, browser);
    const fresh = await read();
    const row = fresh.rows.find(r => r.id === id);
    if (!row || !inventory.length) throw Error("商品或仓库身份未核实");
    if (row.status && row.status !== data.status) throw Error("商品状态已变化，请重新核实");
    return joinInventory({ ...row, status: row.status || data.status }, inventory);
  }
  return {
    async inspect(item, action) {
      requireRelease(ctx.shop, action, task);
      const path = item.backend ? "/product/edit/" + code(item.backend.id) : publishing(action) ? "/product/create" : lifecycle(action) ? "/product/manage" : "/product/edit/" + item.id;
      await open(path);
      plan = { path, action, id: item.id, status: item.before?.status, ...(publishing(action) ? publicationPlan(item.draft) : {}) };
      const result = await readItem(path, publishing(action) ? item.backend?.id : item.id, action);
      if (item.backend) {
        const original = await db.get("listing_tasks", item.backend.taskId);
        const source = original?.items.find(i => i.result?.id === item.backend.id && i.draft?.id === item.id);
        if (!source || result.status !== "草稿" || !verifiedDraft(source.draft, result) ||
          !source.imageOrder?.length || JSON.stringify(source.imageOrder) !== JSON.stringify(result.imageIds))
          throw Error("原草稿身份或内容发生变化，请重新核实");
        if (item.draft.category !== source.draft.category || item.draft.skus.length !== source.draft.skus.length ||
          item.draft.skus.some((s, i) => s.name !== source.draft.skus[i].name))
          throw Object.assign(Error("原草稿的类目和规格结构不可自动替换"), { business: true });
        plan.continuation = true;
        plan.existingId = item.backend.id;
        if (JSON.stringify(item.draft.images) === JSON.stringify(source.draft.images)) {
          plan.order = source.imageOrder;
          delete plan.images;
        }
      }
      if (action === "stock" && (!result.complete || result.skus.length !== item.before.skus.length))
        throw Error("规格数量已变化，暂停核实");
      return result;
    },
    async prepare(item) {
      // Inspection can remove individual conflicting SKUs. Only build the
      // editable field list from the remaining, rechecked targets.
      if (item.id !== plan.id) throw Error("商品身份已变化");
      if (!publishing(plan.action)) {
        if (!item.changes.length) throw Error("没有可提交的修改");
        plan.changes = item.changes.filter(c => c.field !== "images");
        plan.images = item.changes.find(c => c.field === "images")?.after;
      }
      if (plan.images) {
        const images = [];
        for (const meta of plan.images) {
          if (typeof meta === "string") { images.push(meta); continue; }
          const bytes = new Uint8Array(await (await readImage(db, meta)).arrayBuffer());
          let binary = "";
          for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
          images.push({ name: meta.name, type: meta.type, content: btoa(binary) });
        }
        plan.images = images;
      }
      const response = await inject(false);
      if (!response.ready) throw Error("表单未就绪");
      plan.order = item.imageOrder = response.order;
      delete plan.images;
    },
    async submit() { return inject(true); },
    async verify(item, action, statusOnly = false) {
      const id = publishing(action) ? code(item.receipt?.id) : code(item.id);
      if (!id) throw Error("缺少可核实的后台编号，请核对原记录");
      const path = lifecycle(action) ? "/product/manage" : "/product/edit/" + id;
      await open(path);
      const row = await waitUntil(async () => {
        const value = await readItem(path, id, action, true);
        if (statusOnly && (publishing(action) || lifecycle(action))) return value.status && value;
        if (publishing(action)) {
          if (!verifiedDraft(item.draft, value) || (action === "draft" ? value.status !== "草稿" : value.status === "草稿")) return;
        } else compareItem(item, value, action, true);
        return value;
      }, 30000);
      if (!statusOnly && item.imageOrder && JSON.stringify(row.imageIds) !== JSON.stringify(item.imageOrder)) throw Error("图片身份或顺序尚未核实");
      if (publishing(action)) row.verified = verifiedDraft(item.draft, row);
      return row;
    }, accept: onResult, close,
  };
}
