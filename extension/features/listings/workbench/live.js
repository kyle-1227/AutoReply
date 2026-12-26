import { initialStock, selectedIds, selectProducts, targetIds } from "./scope.js";
import { needsDetails } from "../reader/enrich.js";
import { fromListing, draftReceipt } from "../publishing/copy.js";
import { listingDB } from "../../../storage/listings.js";
import { readState } from "../reader/repository.js";
import { route } from "../reader/scan.js";
import { active } from "./observations.js";
import { reference } from "../../../shared/read-state/versions.js";
import { keepImages } from "../../../shared/assets/listing-images.js";
import { overrides } from "../../../shared/batch/table.js";
import { draft, importDrafts, dimensions, validateDraft } from "../publishing/drafts.js";
import { makeTask, publishing } from "../tasks/model.js";
import { persistTask } from "../tasks/queue.js";
import { goods } from "./goods.js";
import { maintenance, stockSummary, draftList, draftForm, importForm, preview, jobs } from "./forms.js";
import { button as b, e } from "./ui.js";
import { captureMotion, playMotion } from "./motion.js";
import { toggleGroup } from "./home.js";

const query = () => ({ field: "auto", text: "", conditions: [] });
const home = () => ({ name: "home" });
const timeline = item => ({ name: "history", id: item.id, range: "all", type: "all", from: 1, to: item.history.length });
const localDate = n => n ? new Date(n - new Date(n).getTimezoneOffset() * 60000).toISOString().slice(0,16) : "";
const idsOf = (s, value) => value ? [value] : selectedIds(s);
const storeName = "listing_drafts";

function readRule(v) {
  const { form: f, rows } = v;
  const rule = { mode: f.mode || "set", value: f.value };
  if (v.action === "edit") {
    for (const key of ["title", "description"]) rule[key] = { mode: f[key + "Mode"] || "set", value: f[key], find: f[key + "Find"] };
    rule.attributes = f.attributes;
    rule.limits = v.limits;
    if (v.changedImages) rule.images = v.images;
    rule.specs = rows.flatMap((row, i) => row.skus.map((s, j) => ({ product: row.id, id: s.id,
      ...Object.fromEntries(["seller", ...Object.keys(dimensions)].map(k => [k, f[i + "-" + j + k]])) })));
    for (const k of Object.keys(dimensions)) rule[k] = f[k];
  } else {
    const table = f.table?.trim() && overrides(f.table, rows);
    rule.targets = rows.flatMap((row, i) => row.skus.flatMap((s,j) => {
      const key = i + "-" + j, id = JSON.stringify([row.id, s.id]);
      if (v.action === "stock" && table?.has?.(id) && f["target" + key] === false)
        throw Error("导入表含未勾选规格，请先核对 " + (s.seller || s.name));
      if (v.action === "stock" && f["target" + key] !== true) return [];
      if (table ? !table.has(id) : f["target" + key] === false) return [];
      return [{ product: row.id, id: s.id, value: table ? table.get(id) : f["value" + key] }];
    }));
  }
  if (v.action === "stock" && !rule.targets.length) throw Error("请先选择要修改的规格");
  return rule;
}

export function mountLive({ root, main, notify, info, request, goTab, reviews, name }) {
  const controller = new AbortController(), { signal } = controller;
  const db = listingDB(info.shop), { key, shop } = info;
  const s = { view: home(), stack: [], profile: "", draftSelection: [], goal: "draft",
    saved: name === "inventory" && !["listingEdit", "listingStock"].includes(info.kind),
    picked: {}, matches: {}, selected: [], visible: [], expanded: {}, issueRefs: [], query: query(), pending: false, running: "" };
  const returnKey = JSON.stringify(["listing-origin", key, info.sourceRef, name]);
  let restore;
  function rememberOrigin() {
    if (!info.sourceRef || !s.data) return;
    const { view, stack, query, filtering, saved, expanded, selected, visible, matches, picked } = s;
    try {
      sessionStorage.setItem(returnKey, JSON.stringify({ view, stack, query, filtering, saved, expanded,
        selected, visible, matches, picked, scroll: main.scrollTop }));
    } catch { notify("侧栏空间不足，未保存返回位置"); }
  }
  try {
    restore = info.sourceRef && JSON.parse(sessionStorage.getItem(returnKey));
    if (restore) sessionStorage.removeItem(returnKey);
  } catch { restore = null; }
  const get = id => s.data.items.find(i => i.id === id);
  const message = (action, payload) => {
    signal.throwIfAborted();
    return request("LISTING", { action, key, payload });
  };
  const safe = fn => async (...args) => {
    try { await fn(...args); } catch (error) { if (!signal.aborted) notify(error.message); }
  };
  let reading = false, stage = 0, refreshing = 0, saving = Promise.resolve();
  const snapshotDraft = v => {
    const p = structuredClone({ ...v.form, skus: v.skus, images: v.images, logistics: {} });
    for (const k of Object.keys(dimensions)) { p.logistics[k] = p[k] || ""; delete p[k]; }
    return p;
  };
  // Editing copies are separate from saved drafts and never change an existing preview.
  function rememberDraft(v) {
    if (v.name !== "draft") return;
    const copy = snapshotDraft(v);
    saving = saving.then(() => db.put("listing_sync_state", ["editor", copy.id],
      { editing: copy, updated: Date.now() })).catch(() => notify("未能暂存编辑内容，请保存发品单"));
  }
  const urls = new Set();
  function release() {
    for (const url of urls) URL.revokeObjectURL(url);
    urls.clear();
  }
  let renderedView;
  function render(scroll = main.scrollTop) {
    if (signal.aborted || !s.data) return;
    const v = s.view;
    const motion = renderedView === v ? captureMotion(root) : null;
    renderedView = v;
    let html;
    if (v.name === "maintenance") html = maintenance(v);
    else if (v.name === "draft") html = draftForm(v, s.templates);
    else if (v.name === "import") html = importForm(v);
    else if (v.name === "preview") html = preview(s.jobs.find(t => t.id === v.id) || v.task, shop, s.running, s.events?.filter(r => r.taskId === v.id));
    else if (v.name === "home" && name === "publish") html = draftList(s);
    else if (v.name === "home" && name === "jobs") html = jobs(s);
    else html = goods(s, name);
    release();
    root.innerHTML = `<div class="wb live ${s.data.prefs.compact ? "compact" : ""}">
      ${v.name === "home" ? `<div class="wb-between"><small>${e(shop.market)} · 店铺 ${e(shop.shopId)}</small>
        ${name === "listings" ? '<button type="button" class="wb-btn" data-start>体验演示</button>' : ""}</div>` : ""}
      <div data-pending ${s.pending ? "" : "hidden"} class="wb-warning">列表已更新，已保留当前操作。${b("latest", "返回最新列表")}</div>
      ${s.running === "enrich" ? `<div class="wb-banner" role="status">正在核实 ${s.data.enrichment?.pending?.length || ""} 款商品 ${b("pause", "暂停补读", "enrich")}</div>` : ""}
      ${html}</div>`;
    main.scrollTop = scroll;
    playMotion(root, motion);
    for (const img of root.querySelectorAll("[data-asset]")) {
      void db.get("listing_assets", img.dataset.asset).then(asset => {
        if (img.isConnected && !signal.aborted && asset?.file) {
          const url = URL.createObjectURL(asset.file); urls.add(url); img.src = url;
        }
      }).catch(() => {});
    }
    if (!v.presented && !root.hidden) {
      if (v.name === "problem" || v.name === "changes") {
        v.presented = true;
        void readState(db, v.name === "problem" ? { refs: v.refs } : { seen: [v.id, v.to] }).catch(err => notify(err.message));
      }
    }
  }
  async function reload(scroll) {
    const token = ++refreshing;
    const [loaded, drafts, saved, sync, events] = await Promise.all([message("load"), db.all(storeName), db.all("listing_tasks"), db.all("listing_sync_state"),
      s.view.name === "preview" ? db.all("listing_results") : []]);
    if (token !== refreshing || signal.aborted) return;
    Object.assign(s, { ...loaded, drafts, events: events.filter(r => r.status || r.intent && typeof r.intent === "string" || !r.changes).sort((a,b) => b.at-a.at), jobs: saved.sort((a, b) => b.updated - a.updated), templates: sync.filter(r => r.fields && r.category) });
    if (restore) {
      if (!restore.view.id || ["draft", "preview"].includes(restore.view.name) || get(restore.view.id)) {
        Object.assign(s, restore);
        scroll = restore.scroll;
      }
      restore = null;
    }
    s.copies = sync.filter(r => r.editing).map(r => r.editing);
    if (s.error) { s.data.pageState = s.error; if (!s.saved) s.data.page = null; }
    render(scroll);
  }
  async function refresh(force = false) {
    if (reading || signal.aborted || (!force && (root.hidden || document.hidden))) return;
    reading = true;
    const epoch = stage;
    try {
      let changed = force || !!s.running || (name === "jobs" && s.view.name === "home");
      if (["inventory", "listings", "publish"].includes(name)) {
        try {
          const result = await message("observe", { force });
          changed ||= !result.unchanged || !!s.error;
          s.error = "";
        } catch (err) { changed ||= err.message !== s.error; s.error = err.message; }
      }
      if (signal.aborted || epoch !== stage || !changed) return;
      if (!force && s.running === "enrich") return reload();
      if (!force && (s.view.name !== "home" || s.selected.length || s.more || root.contains(document.activeElement) &&
          document.activeElement.matches("input,textarea,select"))) {
        if (s.view.name === "preview" && s.running) return await reload();
        s.pending = true;
        const bar = root.querySelector("[data-pending]");
        if (bar) bar.hidden = false;
        return;
      }
      await reload();
    } finally { reading = false; }
  }
  async function store(patch) { await readState(db, patch); await reload(); }
  function go(view) {
    stage++;
    s.stack.push({ view: s.view, visible: s.visible, selected: s.selected, picked: s.picked, matches: s.matches, scroll: main.scrollTop });
    s.view = view; s.more = null;
    if (view.name === "list") selectProducts(s, []);
    render(0);
  }
  async function back() {
    stage++;
    const prev = s.stack.pop();
    if (!prev) return latest();
    s.view = prev.view; s.visible = prev.visible; s.selected = prev.selected; s.picked = prev.picked; s.matches = prev.matches; s.includeHidden = false;
    if (s.view.name === "home" && !s.selected.length) s.pending = false;
    await reload(prev.scroll);
  }
  async function latest() {
    stage++;
    Object.assign(s, { stack: [], selected: [], picked: {}, matches: {}, includeHidden: false, pending: false, view: home(), more: null });
    await reload(0);
  }
  function showProblems(items) {
    if (!items.length) throw Error("异常已变化，请刷新");
    go({ name: "problem", id: items[0].id, refs: items.map(reference) });
  }
  async function plan(action, rows, rule, parentId) {
    if (publishing(action)) rows = rows.map(d => ({ ...d, backend: draftReceipt(s.jobs, d) }));
    const task = makeTask({ action, key, rows, rule, parentId, templates: s.templates });
    for (const i of task.items) {
      if (i.draft && s.data.items.some(item => item.value.title === i.title)) i.warnings.push("本店已有同名商品，请核对");
    }
    await persistTask(db, task, true);
    s.jobs.unshift(task);
    go({ name: "preview", id: task.id, task });
  }
  function openDraft(p) {
    const { skus, images, logistics, ...rest } = structuredClone(p);
    go({ name: "draft", form: { ...rest, ...logistics }, images, skus,
      errors: p.version ? validateDraft(p, s.templates.find(t => t.category === p.category)) : [] });
  }
  async function saveDrafts(drafts) {
    await saving;
    await db.run([storeName, "listing_sync_state"], true, async tx => {
      const existing = await tx.all(storeName);
      for (const p of drafts) {
        if (p.localId && existing.some(r => r.localId === p.localId && r.id !== p.id)) throw Error("商品编号重复 " + p.localId);
        const old = existing.find(r => r.id === p.id);
        if (old?.version !== p.version) throw Error("发品单已在其他窗口修改，请重新打开");
        tx.put(storeName, p.id, { ...p, version: (p.version || 0) + 1, updated: Date.now() });
        tx.remove("listing_sync_state", ["editor", p.id]);
      }
    });
    s.draftSelection = drafts.map(d => d.id);
    await back();
    notify(`已在本机保存 ${drafts.length} 款`);
  }
  async function enrichRows(payload) {
    if (s.running) throw Error("当前已有商品任务");
    const prior = s.data.enrichment;
    if (!payload.resume && prior?.pending.length) {
      if (!confirm("上一次补读还有 " + prior.pending.length + " 款未完成。放弃剩余进度并开始本次补读？"))
        throw Error("已保留原补读进度");
      payload.replaceStarted = prior.started;
    }
    s.running = "enrich";
    render();
    let result;
    try { result = await message("enrich", payload); }
    finally { s.running = ""; if (!signal.aborted) await reload(); }
    if (result.failed.length) notify(`已核实 ${result.done.length} 款，${result.failed.length} 款待核对`);
    return result;
  }
  function stockRows(ids, progress) {
    return ids.map(id => {
      const row = get(id)?.value;
      const failed = progress?.failed.find(f => f.id === id);
      if (!row || !failed) return row;
      // A failed detail read must not promote a previous warehouse snapshot.
      return { ...row, skus: row.skus.map(sku => sku.inventoryChecked >= progress.started ? sku :
        { ...sku, basis: "展示库存", inventoryChecked: 0 }) };
    });
  }
  async function startStock(products, single, replenish) {
    if (!products.length) throw Error("请重新选择商品");
    const limits = Object.fromEntries(products.map(r => [r.id, single ? [single] : targetIds(s, r.id)]));
    const missing = products.filter(r => !r.complete || r.skus.some(sku =>
      (!limits[r.id] || limits[r.id].includes(sku.id)) && (!sku.skuId || !sku.warehouse ||
        sku.basis !== "available" || !sku.stockAt || Date.now() - sku.stockAt > 300000)));
    if (Object.values(limits).some(ids => ids?.length === 0)) throw Error("已选规格不在当前筛选范围，请重新选择");
    let notice, result;
    const original = s.view;
    if (missing.length) {
      result = await enrichRows({ ids: missing.map(r => r.id), stock: true });
      if (s.view !== original) return;
      if (result.failed.length) notice = result.failed.map(f => f.id + " · " + f.message).join("，");
    }
    const rows = stockRows(products.map(r => r.id), result);
    if (rows.some((r,i) => !r || r.status !== products[i].status ||
        limits[r.id]?.some(id => !r.skus.some(sku => sku.id === id)))) throw Error("商品状态或规格已变化，请重新选择");
    const form = initialStock(rows, limits, replenish);
    go({ name: "maintenance", action: "stock", rows, form, limits, notice });
  }
  function run(action, payload) {
    if (s.running) throw Error("当前已有商品任务");
    s.running = action === "recheck" ? "recheck" : payload.id || "scan";
    render();
    void safe(async () => {
      try { await message(action, payload); }
      finally { s.running = ""; if (!signal.aborted) await reload(); }
    })();
  }
  async function click(action, value, node) {
    const v = s.view, item = get(value), row = item?.value;
    const own = active(s.data).filter(i => i.id === value);
    const ids = idsOf(s, value), rows = ids.map(id => get(id)?.value).filter(Boolean);
    const task = s.jobs.find(t => t.id === value);
    s.more = action === "more" && s.more !== value ? value : null;
    switch (action) {
      case "importChecked": {
        const { ids } = await message("checked");
        s.saved = false;
        s.query = query();
        await reload();
        if (!ids.every(id => s.visible.includes(id))) throw Error("商品列表已变化，请重新导入");
        selectProducts(s, ids);
        notify(`已导入 ${ids.length} 款，仅含后台当前可核实的勾选行`);
        break;
      }
      case "findSku": case "stockPage": case "findRow": {
        const [id, sku] = action === "findRow" ? [value] : JSON.parse(value);
        rememberOrigin();
        const result = await message("locate", { id, sku, stock: action === "stockPage" });
        if (!result.tabId) sessionStorage.removeItem(returnKey);
        return notify("已定位后台商品或规格");
      }
      case "readSelected": case "fillGaps": case "retryRead": case "continueRead": {
        const targets = action === "readSelected" ? ids : s.data.items.filter(i => needsDetails(i.value)).map(i => i.id);
        if (!targets.length && ["readSelected","fillGaps"].includes(action)) return notify("没有待补读的商品");
        return enrichRows({ ids: targets, gaps: action === "fillGaps" || action === "readSelected", retry: action === "retryRead", resume: action === "continueRead" });
      }
      case "singleStock": case "replenish": {
        const [id, sku] = JSON.parse(value);
        const product = get(id)?.value;
        if (!product?.skus.some(s => s.id === sku)) throw Error("规格已变化");
        return startStock([product], sku, action === "replenish");
      }
      case "restoreTargets": case "onlyEmpty": case "allTargets": {
        const limits = action === "restoreTargets" ? v.limits : action === "onlyEmpty" ?
          Object.fromEntries(v.rows.map(r => [r.id, r.skus.filter(sku => sku.stock === 0).map(sku => sku.id)])) : {};
        Object.assign(v.form, initialStock(v.rows, limits, action === "onlyEmpty" || v.form.mode === "replenish"));
        break;
      }
      case "back": return back();
      case "latest": return latest();
      case "reload": return refresh(true);
      case "copy": await navigator.clipboard.writeText(value); return notify("已复制");
      case "scan": case "continue": return run("scan", { resume: action === "continue" });
      case "pause": case "stop": await message(action, { id: value }); return notify("已请求停止后续操作");
      case "status": case "settings": return go({ name: action });
      case "fold": {
        const open = toggleGroup(node);
        s.data.prefs[value] = !open;
        if (value === "priority") s.data.reveal = false;
        try { await readState(db, { prefs: s.data.prefs }); }
        catch (error) { toggleGroup(node, !open); s.data.prefs[value] = open; throw error; }
        return;
      }
      case "defaults": return store({ prefs: {} });
      case "dismiss": return store({ dismiss: s.data.notice });
      case "filters": s.filtering = !s.filtering; break;
      case "clear": s.query = query(); s.filtering = false; break;
      case "condition": {
        const q = s.query;
        q.conditions = q.conditions.includes(value) ? q.conditions.filter(k => k !== value) : q.conditions.concat(value);
        break;
      }
      case "scope": s.saved = !s.saved; selectProducts(s, []); break;
      case "hidden": s.includeHidden = !s.includeHidden; break;
      case "selectAll": selectProducts(s, s.visible); break;
      case "release": selectProducts(s, []); if (s.pending) return latest(); break;
      case "more": break;
      case "spec": case "expand": case "collapse": s.expanded[value] = { spec: "bad", expand: "all", collapse: "closed" }[action]; break;
      case "detail": case "selected": {
        const scope = action === "selected" ? selectedIds(s) : s.visible.includes(value) ? s.visible : [value];
        return go({ name: "detail", id: value || scope[0], ids: scope });
      }
      case "step": v.id = v.ids[v.ids.indexOf(v.id) + Number(value)] || v.id; return render(0);
      case "category": case "list": return go({ name: "list", filter: value, cards: action === "category" || value === "products", selection: [] });
      case "unread": return go({ name: "list", id: value, filter: "unread", selection: [] });
      case "issues": {
        const priority = own.filter(i => i.urgent);
        if (priority.length === 1) return showProblems(priority);
        return go({ name: "list", id: value, filter: priority.length ? "urgent" : "all", selection: [] });
      }
      case "problem": return showProblems(active(s.data).filter(i => i.key === value));
      case "typeDetails": return showProblems(active(s.data).filter(i => i.id + "/" + i.type === value));
      case "toggleList": v.cards = !v.cards; v.selection = []; break;
      case "mark": case "markAll": {
        const refs = action === "markAll" ? s.issueRefs : v.selection;
        v.selection = []; return store({ refs, unread: value === "unread" });
      }
      case "toggleRead": return store({ refs: v.refs, unread: !active(s.data).some(i => i.unread && v.refs.some(r => r.key === i.key)) });
      case "changes": return go({ name: action, id: value, seen: s.data.seen[value], from: s.data.seen[value] || 1, to: item.history.length });
      case "history": return go(timeline(item));
      case "follow": case "note": return go({ name: action, id: value, version: item.version, form: {
        note: row.note === "暂无" ? "" : row.note, follow: row.follow, due: localDate(row.due) } });
      case "saveFollow": await message("follow", { id: v.id, version: v.version, ...v.form, due: Date.parse(v.form.due) || null }); return back();
      case "related": if (info.enabled) return reviews(value); return notify("请先启用本店评价库");
      case "copyProduct": {
        if (needsDetails(row)) {
          const result = await enrichRows({ ids: [row.id] });
          if (s.view !== v) return;
          if (result.failed.length) throw Error(result.failed[0].message);
        }
        const source = get(value)?.value;
        if (!source?.detailChecked || !source.complete) throw Error("请先核实完整商品详情及规格");
        return openDraft(fromListing(source));
      }
      case "locate": case "buyer":
        rememberOrigin();
        await message("state");
        if (!row) throw Error("商品已变化");
        signal.throwIfAborted();
        return chrome.tabs.create({ url: action === "buyer" ? "https://www.tiktok.com/view/product/" + row.id : route(shop, "/product/edit/" + row.id) });
      case "refreshDetail": notify("正在独立标签页读取详情…"); await message("detail", { id: value }); return reload();
      case "matchMissing": rememberOrigin(); return goTab("matchLinks");
      case "products": rememberOrigin(); return goTab("products");
      case "catalog": {
        if (!rows.length) throw Error("尚未核实商品记录");
        const first = rows[0];
        return go({ name: "catalog", rows, profile: first.profileId, form: { name: first.title, details: first.description || "" } });
      }
      case "saveBinding": {
        const p = s.profiles.find(p => p.id === v.profile);
        if (!confirm("确认把选中的 " + v.rows.length + " 款商品关联到“" + (p?.name || v.form.name) + "”？")) return;
        const productIds = [...new Set([...(p?.productIds || []), ...v.rows.map(r => r.id)])];
        await request("PRODUCTS", { action: "SAVE", payload: { ...p || v.form, productIds } });
        await message("observe", { force: true }).catch(() => {});
        return back();
      }
      case "maintain": case "price": case "stock": case "edit": case "listProduct": case "delist": {
        const op = action === "maintain" ? "edit" : action === "listProduct" ? "list" : action;
        if (op === "stock") return startStock(rows, null, s.query.conditions.some(c => ["low","out"].includes(c)) ||
          ["low","out","allOut"].includes(v.filter));
        if (op === "list" || op === "delist") return plan(op, rows);
        const limits = Object.fromEntries(rows.map(r => [r.id, targetIds(s, r.id)]));
        if (op === "edit") {
          const missing = rows.filter(r => needsDetails(r));
          if (missing.length) {
            const result = await enrichRows({ ids: missing.map(r => r.id) });
            if (s.view !== v) return;
            rows.splice(0, rows.length, ...ids.map(id => {
              const reason = result.failed.find(f => f.id === id)?.message;
              return reason ? { ...get(id).value, readError: reason } : get(id).value;
            }));
          }
        }
        return go({ name: "maintenance", rows, limits, action: op, form: {}, images: [...rows[0]?.images || []] });
      }
      case "preview": return plan(v.action, v.rows, readRule(v));
      case "newDraft": return openDraft(draft(s.profiles.find(p => p.id === s.profile)));
      case "recoverDraft": return openDraft(s.copies.find(p => p.id === value));
      case "discardCopy":
        if (confirm("放弃这份未保存的编辑内容？已保存的发品单仍保留。")) {
          await db.run(["listing_sync_state"], true, tx => { tx.remove("listing_sync_state", ["editor", value]); });
          return reload();
        }
        return;
      case "editDraft": return openDraft(s.drafts.find(p => p.id === value));
      case "addSku": v.skus.push({ name: "", seller: "", price: "", stock: "" }); break;
      case "deleteSku": v.skus.splice(Number(value), 1); break;
      case "cover": case "previous": case "nextImage": case "removeImage": {
        const n = Number(value), [asset] = v.images.splice(n, 1);
        if (action !== "removeImage") v.images.splice(action === "cover" ? 0 : action === "previous" ? n - 1 : n + 1, 0, asset);
        v.changedImages = true; break;
      }
      case "saveDraft": return saveDrafts([snapshotDraft(v)]);
      case "import": return go({ name: action, form: {}, images: [] });
      case "importSave": return saveDrafts(importDrafts(v.form.base, v.form.specs, v.images, s.drafts));
      case "selectDrafts": s.draftSelection = s.drafts.map(p => p.id); break;
      case "clearDrafts": s.draftSelection = []; break;
      case "previewDrafts": return plan(s.goal, s.drafts.filter(p => s.draftSelection.includes(p.id)));
      case "job":
        go({ name: "preview", id: value, task });
        return reload(0);
      case "verifyBlocked": {
        const ids = task.items.map(i => i.id);
        const result = await enrichRows({ ids, stock: true });
        if (v !== s.view) return;
        return plan("stock", stockRows(ids, result), task.revision.rule, task.id);
      }
      case "checkDraft": case "recheck": {
        const receipts = Object.fromEntries([...root.querySelectorAll('input[name^="receipt-"]')].map(el => [el.name.slice(8), el.value.trim()]));
        return run("recheck", { id: value, sequence: task.sequence, receipts });
      }
      case "copyErrors": {
        const lines = task.items.flatMap(i => [i.error, ...i.blocked].filter(Boolean)
          .map(msg => [i.draft?.localId || i.id, i.title, msg].join(" · ")));
        await navigator.clipboard.writeText(lines.join("\n"));
        return notify("已复制异常明细");
      }
      case "confirm": case "resume": return run(action, { id: task.id, sequence: task.sequence });
      case "retry": case "reverse": {
        const reverse = action === "reverse";
        const chosen = task.items.filter(i => reverse ? i.state === "done" : ["conflict","failed"].includes(i.state) || i.conflicts?.length);
        if (publishing(task.action)) throw Error("请先核实原草稿或商品，再从发品单建立新任务");
        const next = reverse ? ({ list: "delist", delist: "list" }[task.action] || task.action) : task.action;
        if (task.action !== "price") {
          if (["list","delist"].includes(task.action)) {
            await message("refreshStatus", { ids: chosen.map(i => i.id) });
            await reload();
          } else {
            const progress = await enrichRows({ ids: chosen.map(i => i.id), stock: task.action === "stock" });
            if (progress.failed.length) throw Error("部分目标未能核实，请处理补读失败项后再预览");
          }
          if (s.view !== v) return;
        }
        if (!reverse && task.action === "stock") {
          const rule = task.revision.rule;
          const targets = chosen.flatMap(i => [...i.conflicts || [], ...i.state === "done" ? [] : i.changes].map(c => ({
            product: i.id, id: c.sku.id, value: rule.targets?.find(t => t.product === i.id && t.id === c.sku.id)?.value,
          })));
          return plan(task.action, chosen.map(i => get(i.id).value), { ...rule, targets }, value);
        }
        const rule = reverse ? { targets: chosen.flatMap(i => i.changes.filter(c => c.sku).map(c => ({
          product: i.id, id: c.sku.id, value: String(c.before) }))) } : task.revision.rule;
        return plan(next, chosen.map(i => get(i.id).value), rule, value);
      }
      default: return;
    }
    rememberDraft(v);
    render();
  }
  function input(el) {
    if (!el.name) return;
    const v = s.view;
    if (el.closest("[data-search]")) { s.dirtySearch = true; s.includeHidden = false; s.query[el.name] = el.value; return; }
    if (!v.form) return;
    const matched = /^(\d+)(seller|name|stock|price)$/.exec(el.name);
    if (matched && v.name === "draft") v.skus[Number(matched[1])][matched[2]] = el.value;
    else v.form[el.name] = el.value;
    rememberDraft(v);
  }
  async function change(el) {
    const { field, file } = el.dataset, v = s.view, { value, checked } = el;
    if (file) {
      if (!el.files.length) return;
      if (file === "images") {
        if (v.name !== "import" && el.files.length + v.images.length > 9) throw Error("每款最多 9 张图片");
        v.images.push(...await keepImages(db, el.files)); v.changedImages = true;
      } else v.form[file] = await el.files[0].text();
      rememberDraft(v);
      return render();
    }
    if (!field) return;
    if (s.dirtySearch && ["choose", "pickSku"].includes(field)) {
      el.checked = !checked;
      render();
      return notify("已应用新筛选，请在当前结果中勾选");
    }
    const toggle = values => checked ? [...new Set([...values, value])] : values.filter(id => id !== value);
    switch (field) {
      case "choose":
        s.selected = toggle(s.selected);
        s.includeHidden = false;
        if (checked) s.picked[value] = s.matches[value] ?? null;
        else delete s.picked[value];
        break;
      case "pickSku": {
        const [id, sku] = JSON.parse(value), allowed = s.matches[id];
        if (allowed && !allowed.includes(sku)) { el.checked = false; return notify("该规格不在筛选范围内，请先重置筛选"); }
        const prev = s.selected.includes(id) ? targetIds(s, id) ?? get(id).value.skus.map(r => r.id) : [];
        const next = [...new Set(checked ? [...prev, sku] : prev.filter(key => key !== sku))];
        s.selected = [...s.selected.filter(key => key !== id), ...(next.length ? [id] : [])];
        s.picked[id] = next;
        s.includeHidden = false;
        break;
      }
      case "target": {
        v.form["target" + value] = checked;
        if (v.action === "stock") {
          const summary = stockSummary(v);
          root.querySelector("[data-stock-summary]").textContent = summary.text;
          el.closest(".ls-row").classList.toggle("ls-unselected", !checked);
          const preview = root.querySelector("[data-do=preview]");
          preview.textContent = `预览已选 ${summary.count} 个规格`;
          preview.disabled = !summary.count;
        }
        return;
      }
      case "draftCheck": s.draftSelection = toggle(s.draftSelection); break;
      case "issue": v.selection = checked ? v.selection.concat(s.issueRefs.filter(i => i.key === value)) : v.selection.filter(i => i.key !== value); break;
      case "compact": case "empty": return store({ prefs: { ...s.data.prefs, [field]: checked } });
      case "field": case "status": case "binding": case "sort": s.includeHidden = false; s.query[field] = value; break;
      case "ruleMode": v.form.mode = value; break;
      case "titleMode": case "descriptionMode": case "follow": v.form[field] = value; break;
      case "profile": case "goal": s[field] = value; break;
      case "catalogProfile": v.profile = value; break;
      case "template": {
        const template = s.templates.find(t => t.category === value);
        if (template) {
          if (v.form.attributes && !confirm("使用新类目字段替换已填的属性？")) return;
          v.form.category = value;
          v.form.attributes = template.fields.map(f => f.label + "=").join("\n");
          rememberDraft(v);
        }
        break;
      }
      case "historyId": s.view = timeline(get(value)); break;
      case "from": case "to": v[field] = Number(value); v.compare = true; break;
      case "range": case "start": case "end": case "source": case "sku": case "type": v[field] = value; break;
      default: return;
    }
    render();
  }
  root.addEventListener("input", event => input(event.target), { signal });
  root.addEventListener("submit", event => { event.preventDefault(); safe(() => render())(); }, { signal });
  root.addEventListener("change", safe(event => change(event.target)), { signal });
  root.addEventListener("click", safe(async event => {
    const node = event.target.closest("[data-do]");
    if (!node || node.disabled) return;
    const action = node.dataset.do;
    if (s.dirtySearch && !node.closest("[data-search]") && !["clear","scope","reload","release","importChecked"].includes(action)) {
      render();
      if (action !== "selectAll") return notify("已更新筛选，请核对当前结果后继续");
    }
    if (["condition","clear","scope","latest","reload"].includes(action)) s.includeHidden = false;
    node.disabled = true;
    try { await click(action, node.dataset.value, node); } finally { node.disabled = false; }
  }), { signal });
  root.innerHTML = '<div class="wb">正在核实本店数据…</div>';
  void safe(async () => {
    try { await refresh(true); }
    catch (error) {
      if (!signal.aborted) root.innerHTML = `<div class="wb">${e(error.message)}${b("reload", "重试")}</div>`;
    }
  })();
  const timer = setInterval(safe(() => refresh()), 4000);
  return { rememberOrigin, destroy() { stage++; controller.abort(); clearInterval(timer); release(); root.replaceChildren(); } };
}
