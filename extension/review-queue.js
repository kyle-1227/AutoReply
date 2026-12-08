export function pendingReviews(state) {
  const pending = review => review.status === "pending";
  if (state.mode !== "llm") return state.reviews.filter(pending);
  // Older records keep their original import order until the next full read.
  const index = review => review.listPosition?.index ?? Number.MAX_SAFE_INTEGER;
  const list = state.reviews.toSorted((a, b) => index(a) - index(b));
  const cursor = list.findIndex(review => review.id === state.queueCursor?.reviewId);
  if (cursor <= 0) return list.filter(pending);
  return [...list.slice(cursor).filter(pending), ...list.slice(0, cursor).filter(pending)];
}
