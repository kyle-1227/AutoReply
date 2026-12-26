export const uniqueCount = rows => new Set(rows.map(row => row.id)).size;
// Per-shop policies may later opt a type in or out. Keep counts independent of presentation.
export function notifications(fresh, policy = {}) {
  return fresh.filter(item => policy[item.type] ?? item.urgent);
}
