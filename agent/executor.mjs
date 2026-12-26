import { createServer } from "node:net";
import { once } from "node:events";
import { APP_VERSION } from "../extension/protocol.js";
import { exact } from "../extension/core/tasks/managed-protocol.js";
import { pair } from "./pipe.mjs";
import { inventory, discover } from "./discovery.mjs";
import { Scheduler } from "./scheduler.mjs";

if (!process.send || process.platform !== "win32") throw Error("需要 Windows 本机启动器");
const config = (await once(process,"message"))[0];
const { pipe, key, api, profiles, shops, scope } = config;
const scheduler = new Scheduler(config);
const peers = new Set();
let pending;
async function refresh() {
  pending ??= discover(api).catch(() => null).finally(()=> { pending = null; });
  const opened = await pending;
  scheduler.refresh(inventory(shops, profiles, opened, [...peers]));
}
const listener = createServer(socket => {
  let peer, send, chain = Promise.resolve();
  pair(socket,key,true,{
    ready(fn) { send = fn; },
    message(m) {
      if (!peer) {
        if (!exact(m,["pid","version"]) || !Number.isSafeInteger(m.pid) || m.pid <= 0 || m.version !== APP_VERSION)
          return socket.destroy();
        peer = {pid:m.pid,send};
      } else if (!peer.hello) {
        if (!exact(m,["type","hello"]) || m.type !== "hello" || !m.hello) return socket.destroy();
        peer.hello = m.hello;
        peers.add(peer);
        void refresh();
      } else {
        chain = chain.then(async () => {
          await refresh();
          if (peers.has(peer)) scheduler.receive(peer,m);
        }).catch(()=>socket.destroy());
      }
    },
    close() { if (peers.delete(peer)) scheduler.disconnect(peer); }
  });
});
listener.listen(pipe);
await once(listener,"listening");
setInterval(()=>void refresh(),2000);
setInterval(()=>scheduler.tick(),500);
process.on("disconnect",()=>{scheduler.close(); process.exit(0);});
process.on("message",async ({request,command,data})=>{
  try {
    if (command === "pause") scheduler.pause(data);
    else {
      await refresh();
      if (command === "start") scheduler.start({...data, ...scope});
      else if (command === "resume") scheduler.resume(data);
      else if (command !== "status") throw Error("invalid_command");
    }
    const rows = shops.map(({ref,action})=>({ref,action,status:scheduler.routes.get(ref).status}));
    process.send({request, result:{rows, jobs:scheduler.list()}});
  } catch (e) {
    process.send({request,error:["busy","not_ready","not_active","conflict"].includes(e.message)?e.message:"invalid_request"});
  }
});
process.send({ready:true});
