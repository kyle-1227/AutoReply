const entities = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
export const escapeText = value => String(value ?? "").replace(/[&<>"']/g, c => entities[c]);
