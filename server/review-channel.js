import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { shopKey } from "../extension/product-catalog.js";
import { isEnvelope } from "../extension/sync/payload.js";

// Only machine-side configuration selects the destination and credential.
export class ReviewChannel {
  constructor(root, send = fetch) {
    this.path = join(root, "config", "review-sync.json");
    this.send = send;
  }
  async request(command, data) {
    const fail = (message) => {
      throw Object.assign(Error(message), { code: "REVIEW_SYNC", status: 422 });
    };
    let connections;
    try {
      connections = JSON.parse(await readFile(this.path, "utf8"));
    } catch {
      fail("请在本机组件配置 config/review-sync.json 后再连接平台");
    }
    if (!Array.isArray(connections)) fail("店铺平台配置格式错误");
    const matches = connections.filter((c) => shopKey(c.shop) === shopKey(data.shop));
    const c = matches[0];
    if (matches.length !== 1 || !c.enterprise || !c.token || (data.enterprise && data.enterprise !== c.enterprise))
      fail("企业或店铺授权不匹配");
    const url = new URL(c.url);
    if (
      url.username ||
      url.password ||
      !(url.protocol === "https:" || (url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname)))
    )
      fail("平台地址需要 HTTPS 或本机回环地址");
    const route = command === "review_pair" ? "pair" : "reviews";
    if (route === "reviews" && !isEnvelope(data)) fail("不支持的评价数据字段");
    const { market, shopId, platform } = data.shop;
    const payload = route === "pair" ? { shop: { market, shopId, platform }, enterprise: c.enterprise } : data;
    let response;
    try {
      response = await this.send(new URL("/v1/" + route, url), {
        method: "POST",
        redirect: "error",
        headers: { "content-type": "application/json", authorization: "Bearer " + c.token },
        signal: AbortSignal.timeout(12000),
        body: JSON.stringify(payload),
      });
    } catch {
      fail("平台连接失败，记录已留在本机");
    }
    if ([400, 409, 413].includes(response.status) && route === "reviews")
      throw Object.assign(Error("记录未获接收，已保留待核查，HTTP " + response.status), {
        code: "REVIEW_RECORD",
        status: response.status,
      });
    if (!response.ok)
      fail(response.status === 403 ? "店铺授权被拒绝，请检查配对" : "平台未接收，HTTP " + response.status);
    const result = await response.json();
    if (result.enterprise !== c.enterprise || shopKey(result.shop) !== shopKey(data.shop))
      fail("平台返回的店铺与配对不一致");
    return route === "pair"
      ? { enterprise: c.enterprise }
      : { accepted: result.accepted === true, eventId: result.eventId, revision: result.revision };
  }
}
