// Compare every observation in the interval so a round trip remains visible.
export function compare(history, first, last) {
  const changes = new Map();
  for (const event of history) {
    if (event.version <= first || event.version > last) continue;
    for (const delta of event.changes) {
      const key = JSON.stringify([delta.type, delta.sku, delta.label]);
      const row = changes.get(key) || { ...delta, times: [] };
      row.after = delta.after;
      row.times.push(event.time);
      changes.set(key, row);
    }
  }
  return [...changes.values()];
}
