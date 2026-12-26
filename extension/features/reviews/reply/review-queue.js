// The platform's page/index is a lookup hint. Queue order survives page shifts.
function legacyOrder(state) {
  const position = r => r.listPosition?.index ?? Number.MAX_SAFE_INTEGER;
  const list = state.reviews.toSorted((a, b) => position(a) - position(b));
  const cursor = list.findIndex(r => r.id === (state.queueCursor?.reviewId || state.currentId));
  return cursor > 0 ? [...list.slice(cursor), ...list.slice(0, cursor)] : list;
}

export function nextQueueOrder(state) {
  return state.reviews.reduce((last, r) => Math.max(last, r.queueOrder || 0), 0) + 1;
}

export function restoreQueueOrder(state) {
  if (state.mode !== "llm" || state.reviews.every(r => Number.isSafeInteger(r.queueOrder))) return;
  let order = nextQueueOrder(state);
  for (const row of legacyOrder(state)) row.queueOrder ??= order++;
}

export function pendingReviews(state) {
  const waiting = r => r.status === "pending" || r.status === "approved";
  if (state.mode !== "llm") return state.reviews.filter(waiting);
  if (state.reviews.some(r => r.queueOrder == null)) return legacyOrder(state).filter(waiting);
  return state.reviews.filter(waiting).sort((a, b) => a.queueOrder - b.queueOrder);
}
