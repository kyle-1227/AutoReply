// Create a first development pairing without printing the shared credential.
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export async function createLocalGrant(market, shopId, enterprise, root = process.cwd()) {
  if (
    !["MY", "SG"].includes(market) ||
    typeof shopId !== "string" ||
    !/^\d{1,50}$/.test(shopId) ||
    !enterprise?.trim()
  ) {
    throw Error("请依次提供 MY 或 SG、完整店铺 ID 和企业标识");
  }
  const path = resolve(root, "config", "review-sync.json");
  const grant = {
    shop: { platform: "tiktok_shop", market, shopId },
    enterprise: enterprise.trim(),
    token: randomUUID(),
    url: "http://127.0.0.1:8791",
  };
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, JSON.stringify([grant], null, 2) + "\n", { flag: "wx", mode: 0o600 });
  return path;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const path = await createLocalGrant(...process.argv.slice(2));
    console.log("本地授权配置已创建于 " + path);
  } catch (e) {
    console.error(e.code === "EEXIST" ? "本机授权配置已存在，未修改。添加店铺请按接入说明追加授权配置。" : e.message);
    process.exitCode = 1;
  }
}
