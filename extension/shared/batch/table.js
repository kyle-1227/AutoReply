export function parseTable(input) {
  const text = String(input).replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const separator = text.split("\n")[0].includes("\t") ? "\t" : ",";
  const rows = [];
  let row = [], cell = "", quoted = false, ended = false;
  for (let i = 0; i <= text.length; i++) {
    const ch = text[i] ?? "\n";
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (text[i + 1] === '"') { cell += '"'; i++; }
      else { quoted = false; ended = true; }
    } else if (ch === separator || ch === "\n") {
      row.push(cell.trim());
      cell = ""; ended = false;
      if (ch === "\n") { if (row.some(Boolean)) rows.push(row); row = []; }
    } else if (ended) throw Error("引号后应为分隔符");
    else if (ch === '"' && !cell) quoted = true;
    else cell += ch;
  }
  if (quoted) throw Error("表格有未闭合的引号");
  return rows;
}
export function table(input, required) {
  const [header, ...rows] = parseTable(input);
  if (!header || !required.every(key => header.includes(key)) || header.some(k => !k) || new Set(header).size !== header.length)
    throw Error("请检查表头，必需列为 " + required.join("、"));
  if (!rows.length) throw Error("表格没有数据行");
  return rows.map((row, i) => {
    if (row.length !== header.length) throw Error(`第 ${i + 2} 行列数与表头不符`);
    return Object.fromEntries(header.map((key, j) => [key, row[j]]));
  });
}
export function exactText(value) {
  if (typeof value !== "string" || !value.trim() || /^[=+\-@]|^[+-]?\d+(?:\.\d+)?e[+-]?\d+$/i.test(value.trim()))
    throw Error("编号缺失或疑似科学计数法，请按文本粘贴");
  return value.trim();
}
export function overrides(text, products) {
  const map = new Map();
  for (const [index, cells] of parseTable(text).entries()) {
    if (!index && cells[0] === "商品ID") continue;
    const [id, code, value] = cells;
    const row = products.find(r => r.id === exactText(id));
    const matches = row?.skus.filter(s => [s.skuId, s.seller].includes(exactText(code)));
    if (cells.length !== 3 || !value || matches?.length !== 1) throw Error(`第 ${index + 1} 行商品或规格无法唯一匹配`);
    const key = JSON.stringify([id, matches[0].id]);
    if (map.has(key)) throw Error(`第 ${index + 1} 行重复规格`);
    map.set(key, value);
  }
  if (!map.size) throw Error("请粘贴商品ID、规格编号和目标值");
  return map;
}
