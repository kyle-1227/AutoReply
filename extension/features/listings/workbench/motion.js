// Preserve the visible position of cards while controls above them change size.
export function captureMotion(root) {
  const cards = new Map();
  for (const card of root.querySelectorAll("[data-product]")) {
    const rect = card.getBoundingClientRect();
    cards.set(card.dataset.product, { top: rect.top, height: rect.height });
  }
  for (const animation of root.getAnimations({ subtree: true })) animation.cancel();
  const active = root.contains(document.activeElement) ? document.activeElement : null;
  const focus = active?.dataset.field ? { field: active.dataset.field, value: active.value } :
    active?.dataset.do ? { do: active.dataset.do, value: active.dataset.value } : null;
  return { cards, focus, batch: !!root.querySelector(".ls-batch") };
}

export function playMotion(root, before) {
  if (!before) return;
  restoreFocus(root, before);
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  const timing = { duration: 230, easing: "cubic-bezier(.2,.7,.2,1)" };
  const batch = root.querySelector(".ls-batch");
  if (batch && !before.batch) batch.animate(
    [{ opacity: 0, clipPath: "inset(0 0 100% 0)" }, { opacity: 1, clipPath: "inset(0)" }], timing);
  for (const card of root.querySelectorAll("[data-product]")) {
    const old = before.cards.get(card.dataset.product);
    if (!old) continue;
    const rect = card.getBoundingClientRect(), dy = old.top - rect.top;
    if (Math.abs(dy) > 1 && Math.abs(dy) < 600)
      card.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }], timing);
    const content = card.querySelector(".wb-skus, .wb-tools");
    if (content && Math.abs(rect.height - old.height) > 2)
      content.animate([{ opacity: .25, clipPath: "inset(0 0 90% 0)" },
        { opacity: 1, clipPath: "inset(0)" }], timing);
  }
}

export function restoreFocus(root, before) {
  if (!before?.focus) return;
  const { field, do: action, value } = before.focus;
  const nodes = root.querySelectorAll(field ? "[data-field]" : "[data-do]");
  const target = [...nodes].find(el => (field ? el.dataset.field === field : el.dataset.do === action) &&
    (field ? el.value === value : el.dataset.value === value));
  target?.focus({ preventScroll: true });
}
