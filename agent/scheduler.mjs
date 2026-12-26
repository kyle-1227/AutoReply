import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { exact, label, reasons, sameBinding, validBinding } from "../extension/core/tasks/managed-protocol.js";

const live = job => ["queued", "sent", "running", "stopping"].includes(job.status);
const receipt = ["type", "id", "lease"];
const signature = refs => JSON.stringify([...refs].sort());

export class Scheduler {
  constructor({ filename, shops, scope, now = Date.now }) {
    if (!exact(scope, ["tenant","device","operator"]) || !Object.values(scope).every(label) ||
        !shops.every(s => validBinding(s) && s.tenant === scope.tenant && s.device === scope.device) ||
        new Set(shops.map(s => s.ref)).size !== shops.length ||
        new Set(shops.map(s => s.market + "/" + s.shopId)).size !== shops.length) throw Error("invalid_scope");
    Object.assign(this, { shops, scope, now });
    this.routes = new Map();
    this.owners = new Map();
    this.db = new DatabaseSync(filename);
    // An exclusive transaction at startup also excludes a second executor on this database.
    this.db.exec("PRAGMA locking_mode=EXCLUSIVE");
    try {
      this.db.exec("BEGIN EXCLUSIVE; CREATE TABLE IF NOT EXISTS jobs(id TEXT PRIMARY KEY, body TEXT NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS events(id TEXT, time INTEGER, status TEXT, reason TEXT, page INTEGER);" +
        "CREATE TABLE IF NOT EXISTS revoked(ref TEXT PRIMARY KEY, epoch INTEGER); COMMIT");
    } catch (e) { this.db.close(); throw e; }
    this.revoked = new Map(this.db.prepare("SELECT * FROM revoked").all().map(x => [x.ref,x.epoch]));
    this.jobs = this.db.prepare("SELECT body FROM jobs ORDER BY rowid").all().map(row=>JSON.parse(row.body));
    if (this.jobs.some(j => Object.keys(scope).some(k => j.task[k] !== scope[k]))) {
      this.db.close();
      throw Error("wrong_workspace");
    }
    for (const job of this.jobs.filter(live)) this.stop(job,"restarted");
  }

  save(job) {
    job.updated = this.now();
    this.db.exec("SAVEPOINT checkpoint");
    try {
      this.db.prepare("INSERT INTO jobs VALUES (?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body")
        .run(job.task.id, JSON.stringify(job));
      this.db.prepare("INSERT INTO events VALUES (?,?,?,?,?)").run(job.task.id,job.updated,job.status,job.reason,job.pages.length);
      this.db.exec("RELEASE checkpoint");
    } catch (e) {
      this.db.exec("ROLLBACK TO checkpoint; RELEASE checkpoint");
      throw e;
    }
  }

  list() {
    return this.jobs.map(({task, status, reason, pages, updated}) => ({
      id:task.id, batch:task.batch, ref:task.ref, action:task.action, status, reason, updated,
      pages:pages.length, count:pages.reduce((n,p)=>n+p.ids.length,0), total:pages.at(-1)?.total ?? null
    }));
  }

  refresh(rows) {
    this.routes = new Map(rows.map(r => [r.ref, r]));
    for (const s of this.shops) {
      if (this.revoked.get(s.ref) >= s.epoch) this.routes.set(s.ref,{ref:s.ref,status:"revoked"});
    }
    this.tick();
  }

  disconnect(peer) {
    this.refresh([...this.routes.values()].map(r => r.peer === peer ? {ref:r.ref,status:"disconnected"} : r));
  }

  revoke(ref) {
    const shop = this.shops.find(s=>s.ref === ref);
    if (!shop) throw Error("unknown_shop");
    this.db.prepare("INSERT OR REPLACE INTO revoked VALUES (?,?)").run(ref,shop.epoch);
    this.revoked.set(ref,shop.epoch);
    this.refresh([...this.routes.values()]);
  }

  start(plan) {
    if (!exact(plan,[...Object.keys(this.scope),"refs","key"]) ||
        Object.entries(this.scope).some(([k,v])=>plan[k] !== v) || !label(plan.key) ||
        !Array.isArray(plan.refs) || !plan.refs.length || !plan.refs.every(label) ||
        new Set(plan.refs).size !== plan.refs.length) throw Error("invalid_plan");
    const prior = this.jobs.filter(j=>j.task.batch === plan.key);
    if (prior.length) {
      if (signature(prior.map(j=>j.task.ref)) !== signature(plan.refs)) throw Error("conflict");
      return plan.key;
    }
    const jobs = plan.refs.map(ref => {
      const shop = this.shops.find(s=>s.ref === ref);
      if (!shop || this.routes.get(ref)?.status !== "ready") throw Error("not_ready");
      if (this.jobs.some(j=>j.task.ref === ref && live(j))) throw Error("busy");
      return {task:{...shop, operator:this.scope.operator, batch:plan.key, id:randomUUID(),
        lease:randomUUID(), expires:this.now()+30000, boundary:0}, status:"queued", reason:"", pages:[]};
    });
    this.db.exec("BEGIN");
    try {
      for (const job of jobs) this.save(job);
      this.db.exec("COMMIT");
    } catch (e) { this.db.exec("ROLLBACK"); throw e; }
    this.jobs.push(...jobs);
    this.tick();
    return plan.key;
  }

  tick() {
    for (const j of this.jobs.filter(live)) {
      const route = this.routes.get(j.task.ref), owner = this.owners.get(j.task.id);
      if (j.task.expires <= this.now()) this.stop(j,"expired");
      else if (route?.status !== "ready") this.stop(j,route?.status || "offline");
      else if ((owner && owner !== route.peer) || !sameBinding(route.peer.hello.binding,j.task)) this.stop(j,"mismatch");
    }
    for (const job of this.jobs.filter(j=>j.status === "queued")) {
      if (this.owners.size >= 2) break;
      const peer = this.routes.get(job.task.ref).peer;
      this.owners.set(job.task.id,peer);
      job.status = "sent";
      this.save(job);
      peer.send({type:"run",task:job.task});
    }
  }

  stop(job,reason) {
    const {id,lease} = job.task;
    const peer = this.owners.get(id);
    this.owners.delete(id);
    job.status = "paused";
    job.reason = reason;
    this.save(job);
    peer?.send({type:"stop",id,lease});
  }

  pause(id) {
    const job = this.jobs.find(j=>j.task.id === id);
    if (!job || !live(job)) throw Error("not_active");
    if (job.status === "queued") this.stop(job,"operator");
    else {
      job.status = "stopping";
      this.save(job);
      this.owners.get(id).send({type:"stop",id,lease:job.task.lease});
    }
    this.tick();
  }

  resume(id) {
    const job = this.jobs.find(j=>j.task.id === id);
    if (!job || job.status !== "paused") throw Error("not_paused");
    const {ref} = job.task;
    const route = this.routes.get(ref);
    if (route?.status !== "ready" || !sameBinding(route.peer.hello.binding,job.task)) throw Error("not_ready");
    if (this.jobs.some(j=>j.task.ref === ref && live(j))) throw Error("busy");
    job.task = {...job.task, lease:randomUUID(), expires:this.now()+30000, boundary:job.pages.length};
    job.status = "queued";
    job.reason = "";
    this.save(job);
    this.tick();
  }

  receive(peer,m) {
    this.tick();
    const job = this.jobs.find(j=>j.task.id === m?.id);
    if (!job || this.owners.get(m.id) !== peer || m.lease !== job.task.lease) return;
    if (job.status === "stopping") {
      if (m.type === "blocked" && exact(m,[...receipt,"reason"]) && reasons.includes(m.reason))
        this.stop(job,m.reason === "interrupted" ? "operator" : m.reason);
      else if (m.type === "done" && exact(m,receipt)) this.stop(job,"operator");
    } else if (m.type === "blocked" && exact(m,[...receipt,"reason"]) && reasons.includes(m.reason)) {
      this.stop(job,m.reason);
    } else if (m.type === "accepted" && exact(m,receipt)) {
      if (job.status === "sent") { job.status = "running"; this.save(job); }
    } else if (job.status === "running" && m.type === "page" && this.checkpoint(job,m)) {
      peer.send({type:"saved",id:m.id,lease:m.lease,page:m.page});
    } else if (job.status === "running" && m.type === "done" && exact(m,receipt) && job.pages.at(-1)?.more === false) {
      this.owners.delete(m.id);
      job.status = "done";
      this.save(job);
    } else this.stop(job,"invalid_receipt");
    this.tick();
  }

  checkpoint(job,m) {
    if (!exact(m,[...receipt,"page","total","ids","more"]) || !Number.isSafeInteger(m.page) ||
        m.page < 1 || m.page > 100 || !Number.isInteger(m.total) || m.total < 0 || m.total > 10000 ||
        typeof m.more !== "boolean" || !Array.isArray(m.ids) || m.ids.length > 100 ||
        m.ids.some(id=>typeof id !== "string" || !/^\d{1,50}$/.test(id))) return false;
    const { page,total,ids,more } = m, entry = {page,total,ids,more};
    const old = job.pages[page-1], last = job.pages.at(-1);
    if (old) return JSON.stringify(old) === JSON.stringify(entry);
    if (page !== job.pages.length+1 || (last && (!last.more || last.total !== total))) return false;
    const all = job.pages.flatMap(p=>p.ids).concat(ids);
    if (new Set(all).size !== all.length || (total && !ids.length) ||
        (more ? all.length >= total : all.length !== total)) return false;
    job.pages.push(entry);
    this.save(job);
    return true;
  }

  close() {
    if (!this.db) return;
    this.db.close();
    this.db = null;
  }
}
