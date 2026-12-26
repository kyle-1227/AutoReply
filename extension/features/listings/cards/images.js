// Local vector illustrations only. No merchant media is fetched in demo mode.
const art = {
  bottle: '<rect x="24" y="12" width="24" height="10" rx="4" fill="#334f49"/><rect x="21" y="19" width="30" height="44" rx="7" fill="#6f9a85"/><path fill="#aac5af" d="M24 25h5v32h-5z"/><path stroke="#e0e8d8" stroke-width="3" d="M21 29h30"/><circle cx="36" cy="44" r="4" fill="#e4e7d6"/>',
  bag: '<path fill="none" stroke="#a77542" stroke-width="4" d="M26 34V21a10 10 0 0 1 20 0v14"/><path fill="#d6a86b" d="M15 25h42l4 36H11z"/><path stroke="#f9e3bc" stroke-width="4" d="M26 25v36m20-36v36"/><rect x="31" y="37" width="10" height="6" fill="#804428"/>',
  candle: '<path d="M35 27q-8-8 2-16 8 12-2 16" fill="#d79742"/><rect x="17" y="27" width="38" height="35" rx="6" fill="#b46948"/><ellipse cx="36" cy="28" rx="19" ry="5" fill="#fff5dc"/><path stroke="#814636" stroke-width="2" d="M36 25v5"/><rect x="23" y="38" width="26" height="15" fill="#f8ecd8"/><path stroke="#b46948" stroke-width="2" d="M27 45h18"/>',
  cup: '<circle cx="52" cy="38" r="11" fill="none" stroke="#b76e4f" stroke-width="6"/><path fill="#c9815b" d="M10 22h40v23q0 12-10 12H20q-10 0-10-12z"/><ellipse cx="30" cy="22" rx="20" ry="6" fill="#f6d3a8"/><ellipse cx="30" cy="23" rx="16" ry="4" fill="#794f3d"/>',
};
export function artwork(image) {
  return art[image] ? `<svg viewBox="0 0 72 72" class="wb-thumb" aria-hidden="true"><rect width="72" height="72" fill="${image === "bottle" ? "#e5eee8" : "#f6eee2"}"/><ellipse cx="36" cy="62" rx="26" ry="4" fill="#35250e" opacity=".08"/>${art[image]}</svg>`
    : '<span class="wb-thumb">暂无图</span>';
}
