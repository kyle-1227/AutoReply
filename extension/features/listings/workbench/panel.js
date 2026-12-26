import { shops, readDemo, writeDemo } from "../demo/storage.js";
import { escapeText as esc } from "../../../shared/ui/text.js";
import { mountLive } from "./live.js";

// Only the landing view can open the real catalog. Demo receives a private data adapter.
export function createWorkbench({ root, main, notify, mode, openCatalog, request, goTab, current, reviews }) {
  let info, problem, demo, epoch = 0, module, entering = false, live;
  const views = ["listings", "inventory", "publish", "jobs"];
  function landing() {
    const shop = info?.shop;
    const ready = info?.kind === "listings";
    root.innerHTML = `<article class="wb-landing">
      <p class="wb-eyebrow">${ready ? "管理商品" : "商品管理 · 工作台"}</p>
      <h2>${ready ? "正在核实店铺" : "在管理商品页使用工作台"}</h2>
      <p>${esc(shop ? shop.market + " · 店铺 " + shop.shopId : problem || "请在 MY 或 SG 站点登录店铺。")}</p>
      <p>打开卖家后台的「管理商品」。体验工作台无需登录，也不会读取店铺商品。</p>
      <div class="wb-row"><button class="button primary" data-start>体验商品工作台</button>
      ${shop ? '<button class="button secondary" data-catalog>本店商品资料</button>' : ""}</div>
      </article>`;
  }
  function leave() {
    epoch++;
    live?.destroy();
    live = null;
    entering = false;
    demo?.destroy();
    demo = null;
    mode(false);
    if (current() === "listings") landing();
  }
  function show(name) {
    if (demo || entering || live || !views.includes(name)) return;
    const target = document.getElementById("view-" + name);
    if (!info?.key || !info.shop || info.readOnly) {
      if (name === "listings") landing();
      else target.textContent = "请在已登录的 MY 或 SG 卖家页面打开此功能。";
      return;
    }
    live = mountLive({ root: target, main, notify, info, request, goTab, reviews, name });
  }
  function exitDemo() { leave(); show(current()); }
  async function enter(shop = shops[0], reset = false) {
    live?.destroy();
    live = null;
    const request = ++epoch;
    demo?.destroy();
    demo = null;
    entering = true;
    mode(true);
    root.textContent = "正在加载演示数据…";
    try {
      module ||= await import("../demo/controller.js");
      const data = !reset && await readDemo(shop);
      if (request !== epoch) return;
      if (root.hidden) return leave();
      entering = false;
      demo = module.mount({ root, main, data, shop, enter, leave: exitDemo, notify,
        save: value => writeDemo(value).catch(() => notify("演示进度未能保存，请检查本地空间。")) });
      main.scrollTop = 0;
    } catch (error) {
      if (request !== epoch) return;
      leave();
      notify(error.message);
    }
  }
  root.addEventListener("click", event => {
    if (event.target.closest("[data-start]")) void enter();
    if (!demo && info?.shop && event.target.closest("[data-catalog]")) openCatalog();
  });
  return {
    context(next, message) {
      const sourceChanged = info?.sourceRef !== next?.sourceRef;
      const changed = info?.key !== next?.key || info?.kind !== next?.kind || info?.readOnly !== next?.readOnly || sourceChanged || !next;
      if (sourceChanged) live?.rememberOrigin();
      info = next;
      problem = message;
      if (changed) {
        leave();
        for (const name of views) document.getElementById("view-" + name).replaceChildren();
      }
      if (!demo && !entering) show(current());
    },
    show,
    active: () => entering || Boolean(demo), leave,
  };
}
