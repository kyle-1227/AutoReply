import { aliasKey, cleanAlias, readAlias, saveAlias } from "../../core/store/aliases.js";

export function shopAliasControl({ changed, notify }) {
  const form = document.getElementById("shop-alias-form");
  const input = document.getElementById("shop-alias");
  const status = document.getElementById("shop-alias-status");
  let shop, key, alias = "", generation = 0;
  function present(next) {
    const nextKey = next ? aliasKey(next) : "";
    form.hidden = !nextKey;
    if (key === nextKey) return alias;
    shop = next;
    key = nextKey;
    alias = "";
    input.value = status.textContent = "";
    const version = ++generation;
    if (nextKey) void readAlias(next).then(value => {
      if (version !== generation) return;
      alias = value;
      if (document.activeElement !== input) input.value = value;
      changed();
    }).catch(error => notify("读取店铺别名失败 · " + error.message));
    return alias;
  }
  async function save(value) {
    if (!shop) return;
    const current = key, target = shop;
    try {
      const saved = await saveAlias(target, value);
      if (current !== key) return;
      ++generation;
      alias = saved;
      input.value = saved;
      status.textContent = saved ? "别名已保存" : "别名已清除";
      changed();
    } catch (error) {
      if (current === key) status.textContent = "保存失败 · " + error.message;
    }
  }
  form.addEventListener("submit", event => {
    event.preventDefault();
    void save(cleanAlias(input.value));
  });
  document.getElementById("clear-shop-alias").addEventListener("click", () => void save(""));
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local" || !key || !changes[key]) return;
    ++generation;
    alias = cleanAlias(changes[key].newValue);
    if (document.activeElement !== input) input.value = alias;
    changed();
  });
  return { present };
}
