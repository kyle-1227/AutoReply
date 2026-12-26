export const sections = { reviews: ["tasks", "manual", "archive"], listings: ["listings", "inventory", "products", "publish", "jobs"] };
export const primaryTab = name => ({ add: "tasks", categories: "products" })[name] || name;
export const archiveScopes = ["all", "low", "up", "follow", "manual", "task", "sync", "order"];
export function validPin(value) {
  return value === null || archiveScopes.includes(value) ||
    Object.values(sections).flat().some(name => value === "panel:" + name);
}

// A pin is only a display preference. It cannot grant access to a store or a bound task.
export function destination(ctx, saved) {
  const pin = !ctx.readOnly && validPin(ctx.pin) ? ctx.pin : null;
  if (pin?.startsWith("panel:")) return { tab: pin.slice(6) };
  if (pin && (ctx.enabled || pin === "order")) return { tab: "archive", scope: pin };
  if (ctx.kind === "order") return { tab: "archive", scope: "order" };
  if (ctx.kind === "listings") return { tab: "listings" };
  if (ctx.kind === "listingCreate") return { tab: "publish" };
  if (["listingStock", "listingEdit"].includes(ctx.kind)) return { tab: "inventory" };
  if (ctx.enabled && saved && ctx.kind === "rating") return { tab: "archive", scope: saved.state.q.scope };
  return { tab: ctx.kind === "rating" ? "tasks" : "guide" };
}

export function pinControls({ button, active, context, scope, save, follow }) {
  const update = () => {
    const ctx = context();
    button.hidden = active() === "guide" || !ctx?.key || !!ctx.readOnly || (active() === "archive" && ctx.enabled && scope() !== "sync");
    button.textContent = ctx?.pin ? "取消固定" : "固定";
    button.title = ctx?.pin ? "恢复跟随当前页面" : "在本店固定当前功能";
  };
  async function toggle() {
    const ctx = context();
    if (!ctx?.key || ctx.readOnly) return;
    const tab = primaryTab(active());
    const pin = ctx.pin ? null : tab === "archive" && (ctx.enabled || scope() === "order") ? scope() : "panel:" + tab;
    await save(pin);
    if (context() !== ctx) return;
    ctx.pin = pin;
    update();
    if (!pin) follow(destination(ctx));
  }
  return { update, toggle };
}
