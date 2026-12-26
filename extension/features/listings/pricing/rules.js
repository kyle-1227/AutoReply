export function cents(input, signed = false) {
  const text = String(input ?? "").trim();
  if (!(signed ? /^[+-]?\d{1,9}(\.\d{1,2})?$/ : /^\d{1,9}(\.\d{1,2})?$/).test(text))
    throw Error("金额或百分比须为数字，最多两位小数");
  const [integer, decimal = ""] = text.replace(/^[-+]/, "").split(".");
  return (Number(integer) * 100 + Number(decimal.padEnd(2, "0"))) * (text.startsWith("-") ? -1 : 1);
}
export const amount = value => Math.floor(value / 100) + "." + String(value % 100).padStart(2, "0");

export function priceTarget(sku, mode, value) {
  if (!sku.retail || sku.currency !== "MYR") throw Error("无法核实 MYR 零售价");
  const current = cents(sku.price);
  const delta = cents(value, mode !== "set");
  let result;
  if (mode === "set") result = delta;
  else if (mode === "amount") result = current + delta;
  else if (mode === "percent") result = Number((BigInt(current) * BigInt(10000 + delta) + 5000n) / 10000n);
  else throw Error("请选择调价规则");
  if (result <= 0 || result > 99999999999) throw Error("目标零售价须为有效正数");
  return amount(result);
}
