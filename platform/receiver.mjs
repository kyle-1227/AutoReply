import { createServer } from "node:http";
import { createHash } from "node:crypto";
import { isEnvelope } from "../extension/sync/payload.js";
import { DatabaseSync } from "node:sqlite";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
import { shopKey } from "../extension/product-catalog.js";

export function createReceiver(path, grants) {
  if (
    !Array.isArray(grants) ||
    !grants.length ||
    new Set(grants.map((g) => g.token)).size !== grants.length ||
    grants.some((g) => !g.enterprise || !shopKey(g.shop) || typeof g.token !== "string" || g.token.length < 24)
  ) {
    throw Error("请为每个店铺配置独立的企业授权和至少 24 位的随机令牌");
  }
  const db = new DatabaseSync(path);
  db.exec(
    "PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS reviews(scope TEXT, id TEXT, revision INTEGER, body TEXT, PRIMARY KEY(scope,id)); CREATE TABLE IF NOT EXISTS receipts(scope TEXT, event TEXT, revision INTEGER, review TEXT, PRIMARY KEY(scope,event));",
  );
  if (
    !db
      .prepare("PRAGMA table_info(receipts)")
      .all()
      .some((c) => c.name === "digest")
  )
    db.exec("ALTER TABLE receipts ADD COLUMN digest TEXT");
  const receipt = db.prepare("SELECT revision, review,digest FROM receipts WHERE scope=? AND event=?");
  const current = db.prepare("SELECT revision, body FROM reviews WHERE scope=? AND id=?");
  const save = db.prepare("INSERT OR REPLACE INTO reviews VALUES(?,?,?,?)");
  const ack = db.prepare("INSERT INTO receipts VALUES(?,?,?,?,?)");
  const server = createServer(async (req, res) => {
    const finish = (status, data = {}) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(data));
    };
    try {
      if (req.method !== "POST" || !["/v1/pair", "/v1/reviews"].includes(req.url)) return finish(404);
      const grant = grants.find((g) => req.headers.authorization === "Bearer " + g.token);
      if (!grant) return finish(403);
      let n = 0;
      const chunks = [];
      for await (const chunk of req) {
        n += chunk.length;
        if (n > 1048576) return finish(413);
        chunks.push(chunk);
      }
      const message = JSON.parse(Buffer.concat(chunks));
      const { shop, enterprise, eventId, revision, review } = message;
      if (grant.enterprise !== enterprise || shopKey(grant.shop) !== shopKey(shop)) return finish(403);
      const context = { shop: { platform: shop.platform, market: shop.market, shopId: shop.shopId }, enterprise };
      if (req.url === "/v1/pair") return finish(200, context);
      if (
        !isEnvelope(message) ||
        !Number.isSafeInteger(revision) ||
        revision < 1 ||
        typeof eventId !== "string" ||
        !eventId ||
        typeof review?.id !== "string" ||
        !review.id ||
        !Array.isArray(review.versions)
      )
        return finish(400);
      const scope = JSON.stringify([enterprise, shopKey(shop)]),
        prev = receipt.get(scope, eventId);
      const digest = createHash("sha256").update(JSON.stringify(review)).digest("hex");
      if (prev && (prev.revision !== revision || prev.review !== review.id || prev.digest !== digest))
        return finish(409);
      if (!prev) {
        const old = current.get(scope, review.id),
          body = JSON.stringify(review);
        if (old && (old.revision > revision || (old.revision === revision && old.body !== body))) return finish(409);
        db.exec("BEGIN IMMEDIATE");
        try {
          save.run(scope, review.id, revision, body);
          ack.run(scope, eventId, revision, review.id, digest);
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      }
      finish(200, { ...context, accepted: true, eventId, revision });
    } catch (error) {
      finish(error.code?.startsWith("ERR_SQLITE") ? 500 : 400);
    }
  });
  server.once("close", () => db.close());
  return server;
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const grants = JSON.parse(readFileSync(process.argv[2], "utf8"));
  if (!process.argv[3]) throw Error("请指定平台数据库路径");
  const port = Number(process.env.PORT || 8791);
  createReceiver(process.argv[3], grants).listen(port, "127.0.0.1", () =>
    console.log("接收端已启动，回环端口 " + port),
  );
}
