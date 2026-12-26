import { PRODUCTS_KEY } from "../../core/tasks/model.js";
import { categoryId, categoryIds } from "./categories.js";
import { shopKey } from "../../core/store/identity.js";

export const CATALOG_PREFIX = "autoreply.products.v2:";
const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
const list = value => [...new Set((Array.isArray(value) ? value : String(value || "").split(/[\n,，]/))
  .map(item => String(item).trim()).filter(Boolean))];
const normalize = value => String(value || "").normalize("NFKC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export { shopKey };
export const catalogKey = source => CATALOG_PREFIX + shopKey(source);

// One document describes the product, including all its links and optional variant notes.
export function productDocument(input) {
  // A JSON number may already have rounded a 19-digit platform ID.
  const ids = Array.isArray(input?.productIds) ? input.productIds : [input?.productIds];
  if (ids.some(id => typeof id === "number" && !Number.isSafeInteger(id))) fail("长商品 ID 请以文本保存，避免数字精度丢失。");
  const product = { id: String(input?.id || ""), version: input?.version,
    name: String(input?.name || "").trim(), details: String(input?.details || "").trim(),
    aliases: list(input?.aliases), skuNotes: String(input?.skuNotes || "").trim(), productIds: list(input?.productIds), categoryId: categoryId(input?.categoryId) };
  if (!product.id || product.id.length > 100 || !Number.isSafeInteger(product.version) || product.version < 1 || !product.name || !product.details) {
    fail("请填写商品名称和资料正文，或重新打开有效资料。");
  }
  if (product.details.length > 100000 || product.skuNotes.length > 10000 || product.name.length > 500 ||
      product.aliases.length > 100 || product.aliases.some(alias => alias.length > 300) || product.productIds.length > 1000) {
    fail("商品资料过长，请精简后保存。");
  }
  if (product.productIds.some(id => !/^\d{1,50}$/.test(id))) fail("平台商品 ID 应填写完整数字，一行一个。");
  return product;
}

export function findProduct(products, product) {
  let matches = products.filter(item => item.productIds.includes(product?.productId));
  if (!matches.length) {
    const title = ` ${normalize(product?.title)} `;
    matches = products.filter(item => [item.name, ...item.aliases].some(name => {
      const phrase = normalize(name);
      return phrase && title.includes(` ${phrase} `);
    }));
  }
  return matches.length === 1 ? matches[0] : null;
}

function oldDocument(product) {
  return productDocument({ ...product, version: product.version || 1,
    details: product.details || product.facts?.map(fact => fact.text).join("\n"),
    skuNotes: product.skuNotes || (product.skuFacts || []).map(item => `${item.skuId}: ${item.facts.map(f => f.text).join("; ")}`).join("\n"),
    productIds: product.productIds || (product.binding?.productId ? [product.binding.productId] : []) });
}

function legacyForShop(item, source) {
  if (!item || typeof item !== "object") return false;
  const binding = item.binding;
  return !binding || (binding.platform === source.platform && (binding.market ?? "MY") === source.market && binding.shopId === source.shopId);
}

// storage.local belongs to the persistent browser profile, never to a PC backend.
// The coordinator serializes writes with task start/pause. Reads always use storage,
// so data restored by BitBrowser does not compete with a second in-memory catalog.
export class ProductCatalog {
  constructor(storage) { this.storage = storage; }

  async load() {
    const saved = await this.storage.get(PRODUCTS_KEY);
    const legacy = Array.isArray(saved[PRODUCTS_KEY]) ? saved[PRODUCTS_KEY] : [];
    const remaining = [], patch = {};
    for (const item of legacy) {
      try {
        if (!item.binding) { remaining.push(item); continue; }
        const source = { market: "MY", ...item.binding }, key = catalogKey(source);
        const catalog = patch[key] || await this.read(source);
        const product = oldDocument(item);
        const previous = catalog.products.find(other => other.id === product.id);
        if (previous && JSON.stringify(productDocument(previous)) !== JSON.stringify(product)) {
          remaining.push(item); // Keep conflicting originals; never overwrite during an upgrade.
          continue;
        }
        if (!previous) {
          if (catalog.products.some(other => other.productIds.some(id => product.productIds.includes(id)))) throw new Error("Duplicate link");
          catalog.products.push(product); catalog.revision++;
        }
        patch[key] = { products: catalog.products, categoryIds: catalog.categoryIds, revision: catalog.revision };
      } catch { remaining.push(item); } // Invalid legacy material remains available for recovery.
    }
    if (Object.keys(patch).length) await this.storage.set({ ...patch, [PRODUCTS_KEY]: remaining });
  }

  async read(source) {
    const key = catalogKey(source);
    const saved = await this.storage.get([key, PRODUCTS_KEY]);
    const catalog = saved[key] || { products: [], revision: 0 };
    const legacy = Array.isArray(saved[PRODUCTS_KEY]) ? saved[PRODUCTS_KEY] : [];
    const legacyProducts = legacy.filter(item => legacyForShop(item, source)).map(({ id, name }) => ({ id, name }));
    return { shop: shopKey(source), ...catalog, products: catalog.products.map(productDocument), categoryIds: categoryIds(catalog.categoryIds), legacyProducts };
  }

  async backup(source) {
    const [platform, market, shopId] = JSON.parse(shopKey(source));
    const catalog = await this.read(source);
    return { version: 2, source: { platform, market, shopId }, categoryIds: catalog.categoryIds, products: catalog.products };
  }

  async write(source, catalog, changes, extra = {}) {
    const { products, categoryIds, revision } = { ...catalog, ...changes };
    await this.storage.set({ ...extra, [catalogKey(source)]: { products, categoryIds, revision: revision + 1 } });
    return this.read(source);
  }

  async restore(source, backup) {
    if (![1, 2].includes(backup?.version) || !Array.isArray(backup.products) ||
        (backup.version === 2 && !Array.isArray(backup.categoryIds)) || shopKey(backup.source) !== shopKey(source)) {
      fail("备份不属于当前店铺，或文件格式不受支持。");
    }
    const catalog = await this.read(source), products = new Map(catalog.products.map(item => [item.id, productDocument(item)]));
    const selected = backup.version === 2 ? categoryIds(backup.categoryIds) : catalog.categoryIds;
    for (const input of backup.products) {
      const product = productDocument(input), previous = products.get(product.id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(product)) fail("备份与已有档案冲突，未覆盖任何资料。");
      products.set(product.id, product);
    }
    const ids = new Set();
    for (const product of products.values()) for (const id of product.productIds) {
      if (ids.has(id)) fail("备份包含重复商品关联，未导入任何资料。");
      ids.add(id);
    }
    return this.write(source, catalog, { products: [...products.values()], categoryIds: selected });
  }

  async edit(source, action, payload) {
    const catalog = await this.read(source);
    if (action === "BIND_MATCHES") {
      if (payload.revision !== catalog.revision || !Array.isArray(payload.assignments) || !payload.assignments.length)
        fail("本店资料已变化或没有选中关联，请重新匹配。");
      const products = structuredClone(catalog.products);
      const used = new Set(products.flatMap(p => p.productIds)), changed = new Set();
      for (const { profileId, productId } of payload.assignments) {
        const product = products.find(p => p.id === profileId);
        if (!product || typeof productId !== "string" || !/^\d{1,50}$/.test(productId) || used.has(productId))
          fail("商品已关联或资料不存在，请重新匹配。");
        used.add(productId);
        product.productIds.push(productId);
        changed.add(productId);
      }
      for (const product of products) {
        if (product.productIds.some(id => changed.has(id))) product.version++;
        productDocument(product);
      }
      return this.write(source, catalog, { products });
    }
    if (action === "SAVE_CATEGORIES") {
      if (payload.revision !== catalog.revision) fail("店铺资料已改变，请重新打开类目页后保存。");
      if (!Array.isArray(payload.categoryIds)) fail("请选择有效的店铺类目。");
      const selected = categoryIds(payload.categoryIds);
      return this.write(source, catalog, { categoryIds: selected });
    }
    const previous = catalog.products.find(item => item.id === payload.id);
    let remaining;
    if (action === "IMPORT_LEGACY_PRODUCT") {
      const saved = await this.storage.get(PRODUCTS_KEY);
      const legacy = Array.isArray(saved[PRODUCTS_KEY]) ? saved[PRODUCTS_KEY] : [];
      const [item, duplicate] = legacy.filter(item => legacyForShop(item, source) && item.id === payload.id);
      if (!item) fail("未找到可导入的旧资料。");
      if (duplicate) fail("有多份旧资料使用同一标识，请先核对，未移除任何资料。");
      payload = oldDocument(item);
      remaining = legacy.filter(candidate => candidate !== item);
      if (previous && JSON.stringify(productDocument(previous)) !== JSON.stringify(payload)) {
        fail("旧资料与当前档案冲突，请先核对；未覆盖或移除原件。");
      }
    } else if (!["SAVE", "DELETE"].includes(action)) fail("无法识别资料操作。");
    if ((action === "DELETE" || payload.id) && action !== "IMPORT_LEGACY_PRODUCT" && !previous) fail("资料已删除，请重新添加。");
    if (previous && action !== "IMPORT_LEGACY_PRODUCT" && previous.version !== payload.version) fail("资料已改变，请重新打开后操作。");
    let products = catalog.products.filter(item => item.id !== payload.id);
    if (action !== "DELETE") {
      const product = productDocument({ ...payload, id: previous?.id || payload.id || crypto.randomUUID(),
        version: previous ? previous.version + 1 : 1 });
      if (products.some(item => item.productIds.some(id => product.productIds.includes(id)))) fail("同一平台商品已关联其他档案，请先解除旧关联。");
      // A repeated legacy import never overwrites an already migrated document.
      products = action === "IMPORT_LEGACY_PRODUCT" && previous ? catalog.products : [...products, product];
    }
    return this.write(source, catalog, { products }, remaining ? { [PRODUCTS_KEY]: remaining } : {});
  }
}
