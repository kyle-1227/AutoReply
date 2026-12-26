import { exactText, table } from "../../../shared/batch/table.js";
import { quantity } from "../inventory/rules.js";
import { cents } from "../pricing/rules.js";

export const productHeader = "商品编号,标题,类目,品牌,描述,属性,图片,重量,长度,宽度,高度";
export const skuHeader = "商品编号,规格,商家SKU,零售价,库存";
export const dimensions = { weight: "重量", length: "长度", width: "宽度", height: "高度" };
export function pairs(text) {
  const result = [];
  for (const part of String(text || "").split(/[;；\n]/).filter(s => s.trim())) {
    const pos = part.indexOf("=");
    const name = part.slice(0, pos).trim(), value = part.slice(pos + 1).trim();
    if (pos < 1 || !name || !value || result.some(p => p[0] === name)) throw Error("请使用不重复的 名称=值，各项用分号分隔");
    result.push([name, value]);
  }
  return Object.fromEntries(result);
}
export function draft(profile) {
  return { id: crypto.randomUUID(), localId: "", title: profile?.name || "", profileId: profile?.id || "",
    category: "", brand: "", description: profile?.details || "", attributes: "", images: [],
    skus: [{ name: "", seller: "", price: "", stock: "" }], logistics: {}, sale: "fixed" };
}
export function importDrafts(base, specs, images, existing = []) {
  const ids = new Set(existing.map(p => p.localId));
  const result = table(base, ["商品编号", "标题", "类目", "描述"]).map((row, i) => {
    const localId = exactText(row["商品编号"]);
    if (ids.has(localId)) throw Error(`商品表第 ${i + 2} 行编号 ${localId} 重复`);
    ids.add(localId);
    const filenames = (row["图片"] || "").split(/[;；|]/).map(s => s.trim()).filter(Boolean);
    const selected = filenames.length ? filenames.map(name => {
      const found = images.filter(m => m.name === name);
      if (found.length > 1) throw Error(localId + " 图片重名 " + name);
      return found[0] || { name, missing: true };
    }) : images.filter(m => m.name.split(/[_.]/)[0] === localId).sort((a, b) => a.name.localeCompare(b.name, "zh", { numeric: true }));
    return { ...draft(), localId, title: row["标题"], category: row["类目"], brand: row["品牌"] || "",
      description: row["描述"], attributes: row["属性"] || "", images: selected, skus: [],
      logistics: Object.fromEntries(Object.entries(dimensions).map(([k, n]) => [k, row[n] || ""])) };
  });
  for (const [index, row] of table(specs, skuHeader.split(",")).entries()) {
    const product = result.find(r => r.localId === exactText(row["商品编号"]));
    if (!product) throw Error(`规格表第 ${index + 2} 行找不到商品编号`);
    product.skus.push({ name: row["规格"], seller: row["商家SKU"], price: row["零售价"], stock: row["库存"] });
  }
  return result;
}

export function validateDraft(p, template) {
  const errors = [];
  const check = (label, fn) => { try { fn(); } catch (e) { errors.push(label + " " + e.message); } };
  check("商品编号", () => exactText(p.localId));
  if (p.sale !== "fixed") errors.push("仅支持一口价");
  if (!p.title?.trim() || p.title.length > (template?.maxTitle || 255)) errors.push("请核对商品标题及长度");
  if (!p.category?.trim()) errors.push("请填写 TK 末级类目");
  if (!p.description?.trim()) errors.push("缺少描述");
  if (!p.images?.length || p.images.length > (template?.maxImages || 9)) errors.push("请准备 1 至 9 张商品图");
  for (const m of p.images || []) if (!m.id || m.missing) errors.push("缺少图片 " + m.name);
  if (new Set(p.images.map(m => m.id)).size !== p.images.length) errors.push("图片重复");
  check("类目属性", () => {
    const attrs = pairs(p.attributes);
    for (const field of template?.fields || []) {
      if (field.required && !attrs[field.label]) errors.push("缺少必填属性 " + field.label);
    }
  });
  const names = new Set(), sellers = new Set(), axes = new Map();
  if (!p.skus.length) errors.push("缺少规格");
  p.skus.forEach((sku, i) => {
    const label = "规格 " + (i + 1);
    check(label, () => {
      const spec = pairs(sku.name);
      if (p.skus.length > 1 && !Object.keys(spec).length) throw Error("缺少变体名称和选项");
      if (i && Object.keys(spec).join("|") !== [...axes.keys()].join("|")) throw Error("变体维度或顺序不一致");
      const key = JSON.stringify(spec);
      if (names.has(key)) throw Error("规格组合重复");
      names.add(key);
      for (const [k, v] of Object.entries(spec)) {
        if (!axes.has(k)) axes.set(k, new Set());
        axes.get(k).add(v);
      }
      if (sku.seller && sellers.has(exactText(sku.seller))) throw Error("商家 SKU 重复");
      sellers.add(sku.seller);
      if (cents(sku.price) < 1) throw Error("零售价必须大于零");
      quantity(sku.stock);
    });
  });
  if (axes.size && [...axes.values()].reduce((n, set) => n * set.size, 1) !== p.skus.length)
    errors.push("规格组合不完整，请核对变体");
  for (const [key, label] of Object.entries(dimensions)) {
    const value = p.logistics[key];
    if ((value || template?.requiredLogistics?.includes(key)) && (!/^\d+(\.\d+)?$/.test(value) || Number(value) <= 0))
      errors.push("请核对包裹" + label);
  }
  return errors;
}
