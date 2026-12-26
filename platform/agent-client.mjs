import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";

// Phase one only: a private IPC channel from the local management process.
export async function launchExecutor(config) {
  const child = fork(new URL("../agent/executor.mjs",import.meta.url),[],{windowsHide:true});
  const pending = new Map();
  child.on("message",({request,error,result})=>{
    const callback = pending.get(request);
    if (callback) callback(error,result);
  });
  const exited = once(child,"exit").then(()=>{
    for (const callback of pending.values()) callback("executor_exit");
  });
  try {
    const startup = once(child,"message");
    child.send(config);
    if (!(await Promise.race([startup,exited]))?.[0]?.ready) throw Error("executor_start");
  } catch (e) { child.kill(); throw e; }
  return {
    request(command,data) {
      if (!child.connected) throw Error("executor_exit");
      const request = randomUUID();
      return new Promise((resolve,reject)=>{
        const timer = setTimeout(()=>pending.get(request)?.("timeout"),8000);
        pending.set(request,(error,result)=>{
          clearTimeout(timer);
          pending.delete(request);
          if (error) reject(Error(error));
          else resolve(result);
        });
        child.send({request,command,data});
      });
    },
    async close() {
      if (child.connected) child.disconnect();
      await exited;
    }
  };
}
