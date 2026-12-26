// A selection captures a specific incident and revision. A later incident can reuse a SKU.
export const reference = item => ({ key: item.key, revision: item.revision, shop: item.shop });
export function mark(items, refs, unread = false) {
  const requested = new Map(refs.map(ref => [ref.key, ref]));
  let count = 0;
  for (const item of items) {
    const ref = requested.get(item.key);
    if (!ref || item.shop !== ref.shop || item.revision !== ref.revision || item.closed) continue;
    item.unread = unread;
    count++;
  }
  return count;
}

export function remember(cursors, key, revision) {
  if (Number.isSafeInteger(revision) && revision > (cursors[key] || 0)) cursors[key] = revision;
}
