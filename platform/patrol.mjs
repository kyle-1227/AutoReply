import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { exact, label } from "../extension/core/tasks/managed-protocol.js";

// A temporary, loopback-only dashboard. No access to receiver.mjs or the production database.
export async function servePatrol(agent) {
  const prefix = "/" + randomUUID() + "/";
  const assets = new Map();
  for (const [path,mime] of [["","text/html"],["patrol.css","text/css"],["patrol.js","text/javascript"]]) {
    assets.set(prefix+path,{mime,body:await readFile(new URL("./web/"+(path||"patrol.html"),import.meta.url))});
  }
  const server = createServer(async (req,res)=>{
    res.setHeader("Cache-Control","no-store");
    res.setHeader("Referrer-Policy","no-referrer");
    res.setHeader("X-Content-Type-Options","nosniff");
    res.setHeader("Content-Security-Policy","default-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    if (req.headers.host !== host) return res.writeHead(403).end();
    const asset = assets.get(req.url);
    if (req.method === "GET" && asset)
      return res.writeHead(200,{"Content-Type":asset.mime+"; charset=utf-8"}).end(asset.body);
    if (req.method !== "POST" || req.url !== prefix+"api" || req.headers.origin !== "http://"+host ||
        req.headers["content-type"] !== "application/json") return res.writeHead(403).end();
    try {
      let input = "";
      req.setEncoding("utf8");
      for await (const chunk of req) {
        input += chunk;
        if (input.length > 4096) return res.writeHead(413).end();
      }
      const m = JSON.parse(input);
      if (!(m?.command === "start" && exact(m,["command","key","refs"]) ||
            ["pause","resume"].includes(m?.command) && exact(m,["command","id"]) && label(m.id) ||
            m?.command === "status" && exact(m,["command"]))) return res.writeHead(400).end();
      const result = await agent.request(m.command,m.command==="start"?{key:m.key,refs:m.refs}:m.id);
      res.writeHead(200,{"Content-Type":"application/json"}).end(JSON.stringify(result));
    } catch { res.writeHead(409).end(); }
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const host = "127.0.0.1:"+server.address().port;
  return {url:"http://"+host+prefix,server};
}
