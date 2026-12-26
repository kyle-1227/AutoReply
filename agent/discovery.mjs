import { readOpenedProfiles } from "../server/bitbrowser.js";
import { compatible, sameBinding } from "../extension/core/tasks/managed-protocol.js";

export async function discover(config, request) {
  const result = await readOpenedProfiles(config, request);
  if (!result || typeof result !== "object" || Array.isArray(result) ||
      !Object.values(result).every(pid => Number.isSafeInteger(pid) && pid > 0)) throw Error("invalid_inventory");
  return result;
}

// Do not surface raw environment IDs, PIDs, browser titles or other tenants' profiles.
export function inventory(shops, profiles, opened, peers) {
  return shops.map(binding => {
    const ref = binding.ref, key = profiles[ref];
    if (!key) return { ref, status: "unbound" };
    if (!opened) return { ref, status: "offline" };
    if (!Object.hasOwn(opened, key)) return { ref, status: "closed" };
    const pid = opened[key], matches = peers.filter(p => p.pid === pid);
    if (Object.values(opened).filter(p => p === pid).length !== 1 ||
        Object.values(profiles).filter(v => v === key).length !== 1 || matches.length > 1)
      return { ref, status: "ambiguous" };
    const [peer] = matches;
    if (!peer) return { ref, status: "disconnected" };
    if (!compatible(peer.hello)) return { ref, status: "incompatible" };
    if (!sameBinding(peer.hello.binding, binding)) return { ref, status: "mismatch" };
    return { ref, status: "ready", peer };
  });
}
