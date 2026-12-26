import { capabilities, exact, reasons, validBinding, validTask } from "../../core/tasks/managed-protocol.js";
import { readManaged } from "./managed-reader.js";

const recordKey = "autoreply.managed.v1";
const alarm = "autoreply.managed.reconnect";

export function startManaged(browser, coordinator, {host, binding, origin}) {
  // Pilot provisioning is build-time only. No runtime URL, public website or panel fallback.
  if (!validBinding(binding) || !/^com\.autoreply\.offline\.[a-z0-9]+$/.test(host) ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) || new URL(origin).origin !== origin ||
      browser.runtime.getManifest().version !== capabilities.version) throw Error("incompatible");
  const instance = crypto.randomUUID();
  let connection, current, timer, delay = 250;
  const remember = record => browser.storage.local.set({[recordKey]:record});
  async function run(task, port) {
    if (!validTask(task,binding)) return;
    const {id,lease} = task;
    const post = (type,data={}) => {
      if (connection === port) port.postMessage({channel:"managed",body:{type,id,lease,...data}});
    };
    if (current) {
      if (current.id !== id || current.lease !== lease) post("blocked",{reason:"busy"});
      return;
    }
    const job = current = {id,lease, page:0};
    const check = () => {
      if (job.stopped || connection !== port) throw Error("interrupted");
      if (Date.now() >= task.expires) throw Error("expired");
    };
    const persist = status => remember({id,lease,ref:task.ref,epoch:task.epoch,page:job.page,status});
    const save = async data => {
      check();
      await new Promise((resolve,reject) => {
        const timeout = setTimeout(()=>reject(Error("interrupted")),4000);
        job.ack = page => {
          if (page !== data.page && page !== null) return;
          clearTimeout(timeout);
          if (page === null) reject(Error("interrupted"));
          else resolve();
        };
        post("page",data);
      });
      job.ack = null;
      check();
      job.page = data.page;
      await persist("running");
    };
    try {
      const last = (await browser.storage.local.get(recordKey))[recordKey];
      check();
      if (last?.id === id && last.lease === lease) {
        if (last.status === "done") post("done");
        else post("blocked",{reason:"interrupted"});
        return;
      }
      await persist("running");
      check();
      post("accepted");
      await readManaged(browser,coordinator,origin,task,check,save);
      check();
      await persist("done");
      post("done");
    } catch (e) {
      const reason = reasons.includes(e.message) ? e.message : "page_changed";
      await persist(reason).catch(()=>{});
      post("blocked",{reason});
    } finally { current = null; }
  }

  function stop() {
    if (current) { current.stopped = true; current.ack?.(null); }
  }
  function connect() {
    if (connection) return;
    clearTimeout(timer);
    const port = connection = browser.runtime.connectNative(host);
    let registered = false;
    function reconnect() {
      if (connection !== port) return;
      connection = null;
      stop();
      timer = setTimeout(connect,delay);
      delay = Math.min(10000,delay*2);
    }
    port.onMessage.addListener(m=>{
      if (connection !== port) return;
      if (!registered) {
        if (!exact(m,["type","version"]) || m.type !== "register" || m.version !== capabilities.version) {
          port.disconnect();
          return reconnect();
        }
        registered = true;
        delay = 250;
        port.postMessage({channel:"managed",body:{type:"hello",hello:{...capabilities,binding,instance}}});
      } else if (m?.type === "run" && exact(m,["type","task"])) {
        void run(m.task,port);
      } else if (current && current.id === m?.id && current.lease === m.lease) {
        if (m.type === "stop" && exact(m,["type","id","lease"])) stop();
        if (m.type === "saved" && exact(m,["type","id","lease","page"])) current.ack?.(m.page);
      }
    });
    port.onDisconnect.addListener(()=>{
      void browser.runtime.lastError;
      reconnect();
    });
  }
  const ready = (async () => {
    await browser.storage.local.setAccessLevel({accessLevel:"TRUSTED_CONTEXTS"});
    const last = (await browser.storage.local.get(recordKey))[recordKey];
    if (last?.status === "running") await remember({...last,status:"interrupted"});
    await browser.alarms.create(alarm,{periodInMinutes:0.5});
    connect();
  })();
  browser.alarms.onAlarm.addListener(a=>{ if (a.name === alarm) void ready.then(connect); });
  return ready;
}
