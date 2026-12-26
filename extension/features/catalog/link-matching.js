const normalized = value => String(value || "").normalize("NFKC").toLowerCase()
  .replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const compact = value => normalized(value).replace(/\s/g, "");
function grams(value) {
  const chars = Array.from(value);
  return new Set(chars.length < 2 ? chars : chars.slice(1).map((c, i) => chars[i] + c));
}
function similarity(name, title) {
  const a = compact(name), b = compact(title);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const phrase = normalized(name), words = normalized(title);
  const latin = /^[a-z0-9 ]+$/.test(phrase);
  if (Array.from(a).length >= (latin ? 4 : 3) &&
      (latin ? ` ${words} `.includes(` ${phrase} `) : b.includes(a))) return .92;
  if (Array.from(a).length < 4 || (latin && a.length <= 4)) return 0;
  const x = grams(a), y = grams(b);
  let shared = 0;
  for (const g of x) if (y.has(g)) shared++;
  const coverage = shared / x.size;
  return coverage < .65 ? 0 : Math.min(.89, .7 * coverage + .3 * (2 * shared / (x.size + y.size)));
}

function markers(text) {
  const value = text.normalize("NFKC").toLowerCase();
  const tags = new Map();
  const add = (key, v) => {
    if (!tags.has(key)) tags.set(key, new Set());
    tags.get(key).add(v);
  };
  for (const [, n, unit] of value.matchAll(/(\d+(?:\.\d+)?)\s*(kg|mg|ml|千克|公斤|毫升|克|升|g|l)(?![a-z])/gu)) {
    const factor = /^(kg|千克|公斤|l|升)$/.test(unit) ? 1000 : unit === "mg" ? .001 : 1;
    add(/^(ml|l|升|毫升)$/.test(unit) ? "容量" : "净含量", Math.round(Number(n) * factor * 1000));
  }
  for (const [, n] of value.matchAll(/(\d+)\s*(?:包|袋|件|盒|个|pcs?\b|packs?\b|[x×]\s*\d+\s*(?:g|ml|kg|克))/gu)) add("包装数量", Number(n));
  for (const [, n] of value.matchAll(/(?:pack of |[g克]\s*[x×]\s*)(\d+)\b/g)) add("包装数量", Number(n));
  for (const [, model] of value.matchAll(/(?:型号|model|品牌|brand)\s*[:：]?\s*([\p{L}\d-]+)/gu)) add("品牌或型号", model);
  for (const [key, words] of [["口味", ["原味","香草","巧克力","草莓","抹茶","original","vanilla","chocolate","strawberry","matcha"]],
    ["颜色", ["黑色","白色","红色","蓝色","绿色","black","white","red","blue","green"]]]) {
    for (const word of words) if (/^[a-z]/.test(word) ? normalized(value).split(" ").includes(word) : value.includes(word)) add(key, word);
  }
  return tags;
}
export function conflicts(product, link) {
  const left = markers([product.name, ...product.aliases, product.skuNotes || ""].join(" "));
  const right = markers([link.title, ...(link.skus || []).map(s => s.name)].join(" "));
  const reasons = [];
  if (product.brand && link.brand && compact(product.brand) !== compact(link.brand)) reasons.push("品牌");
  for (const [key, values] of left) {
    const actual = right.get(key);
    if (actual && [...actual].some(value => !values.has(value))) reasons.push(key);
  }
  if (link.skus?.length > 1 && (!link.complete || link.skus.some(s => !s.fullSpec))) reasons.push("多规格待核实");
  return reasons;
}

// Match each link to at most one profile. Existing associations always win.
export function recommendLinks(products, links, includeMissing = false) {
  const owners = new Map(products.flatMap(p => p.productIds.map(id => [id, p])));
  const seen = new Set(), result = [];
  for (const link of links) {
    if (!/^\d{1,50}$/.test(link.productId) || seen.has(link.productId)) continue;
    seen.add(link.productId);
    if (owners.has(link.productId)) continue;
    const ranked = products.map(product => {
      const scores = [product.name, ...product.aliases].map(name => ({ name, score: similarity(name, link.title) }));
      return { product, ...scores.sort((a,b) => b.score - a.score)[0] };
    }).sort((a,b) => b.score - a.score);
    const best = ranked[0], second = ranked[1];
    if (!best || best.score < .78) {
      if (includeMissing) result.push({ productId: link.productId, title: link.title, profileId: "", score: 0, ambiguous: true, group: "无匹配资料" });
      continue;
    }
    const reasons = conflicts(best.product, link);
    const ambiguous = !!reasons.length || !!second && best.score - second.score < .12 || best.score < .9;
    const group = reasons.length ? "规格冲突" : ambiguous ? "候选待核对" : "高可信匹配";
    result.push({ productId: link.productId, title: link.title, profileId: best.product.id,
      profileName: best.product.name, matchedName: best.name, score: best.score, ambiguous, group, reasons,
      candidates: ranked.filter(r => r.score >= .78).map(r => r.product.id) });
  }
  return result.sort((a,b) => Number(a.ambiguous) - Number(b.ambiguous) || b.score - a.score);
}
