// Animate revealed content panels without delaying visibility, focus or application state.
export function initializeDisclosureMotion() {
  const reduced = matchMedia("(prefers-reduced-motion: reduce)");
  const running = new WeakMap();
  const panels = "div, article, aside, fieldset, form, dl, ul, ol, p";
  const observer = new MutationObserver(records => {
    for (const { target, oldValue } of records) {
      if (oldValue === null || target.hasAttribute("hidden") || !target.matches(panels) ||
          target.closest("[hidden]") || !target.getClientRects().length || reduced.matches ||
          target.matches("#main-content, .wb-card, .ls-batch, .ls-confirm") || target.closest("dialog, [popover]")) continue;
      running.get(target)?.cancel();
      const animation = target.animate([
        { opacity: 0, clipPath: "inset(0 0 8px 0)", translate: "0 -3px" },
        { opacity: 1, clipPath: "inset(0)", translate: "0 0" }
      ], { duration: 200, easing: "cubic-bezier(.2,.7,.2,1)" });
      running.set(target, animation);
    }
  });
  observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["hidden"], attributeOldValue: true });
  // The review archive replaces its HTML when filters or batch controls change.
  // Match rows by their business ID across that render to preserve their positions.
  const archive = document.getElementById("view-archive");
  let frame = 0;
  const captureArchive = event => {
    if (!archive?.contains(event.target) || reduced.matches ||
        !event.target.closest("button, input, select, summary")) return;
    const positions = new Map([...archive.querySelectorAll(".op-card[data-row]")]
      .map(el => [el.dataset.row, el.getBoundingClientRect().top]));
    const selected = !!archive.querySelector(".op-selection");
    const detail = !!archive.querySelector(".op-detail");
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      for (const el of archive.querySelectorAll(".op-card[data-row]")) {
        const old = positions.get(el.dataset.row);
        if (old == null) continue;
        const dy = old - el.getBoundingClientRect().top;
        if (Math.abs(dy) > 1 && Math.abs(dy) < 500)
          el.animate([{ transform: `translateY(${dy}px)` }, { transform: "translateY(0)" }],
            { duration: 220, easing: "cubic-bezier(.2,.7,.2,1)" });
      }
      for (const [selector, existed] of [[".op-selection", selected], [".op-detail", detail]]) {
        const el = archive.querySelector(selector);
        if (el && !existed) el.animate([{ opacity: 0, clipPath: "inset(0 0 12px 0)" },
          { opacity: 1, clipPath: "inset(0)" }], { duration: 200, easing: "ease-out" });
      }
    });
  };
  archive?.addEventListener("click", captureArchive, true);
  archive?.addEventListener("change", captureArchive, true);
}
