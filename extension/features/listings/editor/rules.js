import { pairs, dimensions } from "../publishing/drafts.js";
import { identify } from "../inventory/rules.js";

export function textTarget(old, mode, input, find) {
  if (typeof old !== "string" || !input?.trim()) throw Error("缺少原文或新内容");
  if (mode === "replace") {
    if (!find || !old.includes(find)) throw Error("未找到待替换文字");
    return old.replaceAll(find, () => input);
  }
  if (mode === "prefix") return input + old;
  if (mode === "append") return old + input;
  if (mode === "set") return input;
  throw Error("未知文字修改规则");
}
export function editChanges(row, rule) {
  if (row.readError) throw Error(row.readError);
  const changes = [];
  const add = (field, before, after, sku) => {
    if (JSON.stringify(before) !== JSON.stringify(after)) changes.push({ field, before, after, sku });
  };
  for (const field of ["title", "description"]) {
    const op = rule[field];
    if (!op?.value) continue;
    const next = textTarget(row[field], op.mode, op.value, op.find);
    if (field === "title" && next.length > 255) throw Error("标题超过 255 字符");
    add(field, row[field], next);
  }
  if (rule.attributes) {
    const attrs = pairs(rule.attributes);
    for (const [label, value] of Object.entries(attrs)) {
      if (!Object.hasOwn(row.attributes || {}, label)) throw Error("当前类目未核实属性 " + label);
      add("attribute:" + label, row.attributes[label], value);
    }
  }
  if (rule.images) {
    if (!row.images?.length || !rule.images.length || rule.images.length > 9 ||
        rule.images.some(m => typeof m === "string" ? !row.images.includes(m) : !m?.id))
      throw Error("请核实原图并保留 1 至 9 张商品图");
    add("images", row.images, rule.images);
  }
  const limit = rule.limits?.[row.id];
  if (limit?.some(id => !row.skus.some(s => s.id === id))) throw Error("选中规格已变化，请重新核实");
  const sellers = new Set();
  for (const sku of row.skus) {
    const eligible = limit == null || limit.includes(sku.id);
    const patch = eligible && rule.specs?.find(p => p.id === sku.id && p.product === row.id);
    const seller = patch?.seller || sku.seller;
    if (seller && sellers.has(seller)) throw Error("商家 SKU 冲突");
    sellers.add(seller);
    if (!eligible) continue;
    if (patch?.seller && patch.seller !== sku.seller) {
      if (!sku.skuId) throw Error("修改商家 SKU 需要稳定的规格 ID");
      add("seller", sku.seller, patch.seller, identify(row, sku));
    }
    for (const [field, label] of Object.entries(dimensions)) {
      const next = patch?.[field] || rule[field];
      if (!next) continue;
      if (!sku[field] || !/^\d+(\.\d+)?$/.test(next) || Number(next) <= 0) throw Error("请核实包裹" + label + "和单位");
      add(field, sku[field], next, identify(row, sku));
    }
  }
  if (!row.skus.length && Object.keys(dimensions).some(k => rule[k])) throw Error("请补读物流规格");
  return changes;
}
