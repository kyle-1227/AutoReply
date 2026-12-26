import { shops } from "./storage.js";
import { seed, sampleAction, localChange, sampleRow, minutes } from "./samples.js";
import { simulateConnection } from "./transport.js";
import { bar, status } from "./controls.js";
import { active } from "../workbench/observations.js";
import { pageReader } from "../workbench/search.js";
import { summary, listing, settings, pageRows, toggleGroup } from "../workbench/home.js";
import { button as b, heading } from "../workbench/ui.js";
import { comparison, history } from "../details/history.js";
import { list, problem } from "../details/issues.js";
import { product } from "../details/product.js";
import { reference, mark, remember } from "../../../shared/read-state/versions.js";
import { captureMotion, playMotion } from "../workbench/motion.js";

const home = () => ({ name: "home" });
const blank = () => ({ field: "auto", text: "", conditions: [] });
const pages = () => ({ number: 1, size: 3, status: "", text: "", reverse: false });

export function mount({ root, main, data, shop, enter, leave, notify, save }) {
  const s = { data: data || seed(shop), view: home(), query: blank(), page: pages(), selected: [],
    stack: [], expanded: {}, visible: [], issueRefs: [], more: null, saved: false };
  const state = s.data, listeners = new AbortController(), read = pageReader();
  const get = id => state.items.find(item => item.id === id);
  const persist = () => save({ ...state, reveal: false });
  let renderedView;
  function render(scroll = main.scrollTop) {
    if (listeners.signal.aborted) return;
    const v = s.view, item = get(v.id);
    const motion = renderedView === v ? captureMotion(root) : null;
    renderedView = v;
    let html;
    switch (v.name) {
      case "home": html = summary(s) + listing(s); break;
      case "status": html = status(s); break;
      case "settings": html = heading("显示设置") + settings(s); break;
      case "list": html = list(s); break;
      case "problem": html = problem(s, item); break;
      case "changes": html = comparison(s, item); break;
      case "history": html = history(s, item); break;
      default: html = product(s, item);
    }
    root.innerHTML = `<div class="wb ${state.prefs.compact ? "compact" : ""}">${bar(s)}
      ${s.pending ? `<div class="wb-warning">后台列表已变化，当前操作仍保留。${b("latest", "结束操作并跟随")}</div>` : ""}
      ${html}</div>`;
    main.scrollTop = scroll;
    playMotion(root, motion);
    if (!v.presented && !root.hidden) {
      if (v.name === "problem") {
        mark(state.issues, v.refs);
        v.presented = true;
        persist();
      }
      if (v.name === "changes" && v.to) {
        remember(state.seen, v.id, v.to);
        v.presented = true;
        persist();
      }
    }
  }
  function go(view) {
    s.stack.push({ view: s.view, scroll: main.scrollTop, visible: s.visible, selected: s.selected });
    if (view.name === "list") s.selected = [];
    s.view = view;
    s.more = null;
    s.tools = false;
    render(0);
  }
  function latest() {
    s.view = home();
    s.stack = [];
    s.more = null;
    s.tools = false;
    s.selected = [];
    s.expanded = {};
    if (s.pending) s.page = s.pending;
    s.pending = null;
    render(0);
  }
  function back() {
    const prior = s.stack.pop();
    if (!prior) return latest();
    s.view = prior.view;
    s.visible = prior.visible;
    s.selected = prior.selected;
    s.more = null;
    if (s.view.name === "home" && s.pending && !s.selected.length) return latest();
    render(prior.scroll);
  }
  function changePage(patch, delay = 0) {
    const page = { ...(s.pending || s.page), ...patch };
    page.number = Math.max(1, pageRows(state, page).number);
    return read(() => new Promise(resolve => setTimeout(() => resolve(page), delay)), result => {
      if (listeners.signal.aborted) return;
      if (s.view.name !== "home" || s.selected.length || s.more) s.pending = result;
      else { s.page = result; s.expanded = {}; }
      render();
    });
  }
  function openList(filter, id, cards = false) {
    go({ name: "list", filter, id, cards, selection: [] });
  }
  function details(issues) {
    if (!issues.length) return notify("这条异常已更新，请重新选择。");
    go({ name: "problem", id: issues[0].id, refs: issues.map(reference) });
  }
  function timeline(id) {
    return { name: "history", id, from: 1, to: get(id).history.length, range: "all", type: "all" };
  }
  function runScenario(key) {
    if (["empty", "incomplete", "failed"].includes(key)) {
      state.pageState = { empty: "当前筛选无商品", incomplete: "仅已读取部分", failed: "暂时无法读取" }[key];
    } else if (key === "offline") simulateConnection(state.sync, "离线", state.time);
    else sampleAction(state, key);
    persist();
    s.tools = false;
    render(0);
  }
  function update(id, patch) {
    if (s.view.id !== id) throw Error("商品已切换，请重新核实。");
    localChange(state, id, patch);
    persist();
    back();
    notify("已保存到演示店铺。");
  }
  function onClick(action, value) {
    const v = s.view, id = value, row = get(id);
    const own = active(state).filter(i => i.id === id);
    s.more = action === "more" && s.more !== id ? id : null;
    switch (action) {
      case "exit": return leave();
      case "shop": return enter(shops.find(shop => shop !== state.shop));
      case "tools": s.tools = !s.tools; break;
      case "reset": return enter(state.shop, true);
      case "back": return back();
      case "latest": return latest();
      case "settings": case "status": return go({ name: action });
      case "defaults": state.prefs = {}; state.reveal = false; persist(); break;
      case "fold": {
        const button = root.querySelector('[data-do="fold"][data-value="' + value + '"]');
        state.prefs[value] = !toggleGroup(button);
        if (value === "priority") state.reveal = false;
        persist();
        return;
      }
      case "dismiss": state.notice = []; persist(); break;
      case "category": return openList(value, null, true);
      case "list": return openList(value, null, value === "products");
      case "unread": return openList("unread", id);
      case "issues": {
        const urgent = own.filter(i => i.urgent);
        if (urgent.length === 1) return details(urgent);
        return openList(urgent.length ? "urgent" : "all", id);
      }
      case "problem": return details(active(state).filter(i => i.key === value));
      case "typeDetails": {
        const [productId, type] = value.split("/");
        return details(active(state).filter(i => i.id === productId && i.type === type));
      }
      case "toggleList": v.cards = !v.cards; v.selection = []; break;
      case "mark": case "markAll": {
        const refs = action === "markAll" ? s.issueRefs : v.selection;
        const count = mark(state.issues, refs, value === "unread");
        v.selection = [];
        persist();
        notify("已更新 " + count + " 项" + (count < refs.length ? "，已跳过变更项" : ""));
        break;
      }
      case "toggleRead":
        mark(state.issues, v.refs, !active(state).some(i => i.unread && v.refs.some(ref => ref.key === i.key)));
        persist();
        break;
      case "more": break;
      case "detail": return go({ name: "detail", id, ids: s.visible.includes(id) ? s.visible : [id] });
      case "selected": return go({ name: "detail", id: s.selected[0], ids: [...s.selected] });
      case "step": v.id = v.ids[v.ids.indexOf(v.id) + Number(value)] || v.id; return render(0);
      case "changes": return go({ name: action, id, seen: state.seen[id], from: state.seen[id] || 1, to: row.history.length });
      case "history": return go(timeline(id));
      case "note": case "follow": case "related": case "catalog": case "locate":
        return go({ name: action, id });
      case "bind":
        if (v.candidate && confirm("确认将样例商品 " + id + " 关联至“" + v.candidate + "”？")) return update(id, { catalog: v.candidate });
        return;
      case "saveNote": return update(id, { note: v.note?.trim() || (v.note === undefined ? row.value.note : "暂无") });
      case "schedule": return update(id, { follow: "跟进中", due: state.time + minutes(1440) });
      case "done": return update(id, { follow: "已完成", due: null });
      case "expand": case "collapse": case "spec": s.expanded[id] = { expand: "all", spec: "bad", collapse: "closed" }[action]; break;
      case "copy": return navigator.clipboard.writeText(value).then(() => notify("已复制完整编号。"));
      case "scope": s.saved = !s.saved; s.selected = []; if (s.pending) return latest(); break;
      case "clear": s.query = blank(); s.filtering = false; break;
      case "filters": s.filtering = !s.filtering; break;
      case "condition": {
        const q = s.query;
        q.conditions = q.conditions.includes(value) ? q.conditions.filter(k => k !== value) : q.conditions.concat(value);
        break;
      }
      case "release": s.selected = []; if (s.pending) return latest(); break;
      case "sort": return changePage({ number: 1, reverse: !s.page.reverse });
      case "page": return changePage({ number: (s.pending || s.page).number + Number(value) });
      case "race": return Promise.all([changePage({ number: 2 }, 120), changePage({ number: 3 }, 5)]);
      case "reread": state.pageCheck = state.time; state.pageState = ""; persist(); break;
      case "configure": state.sync.component = "就绪"; state.sync.state = "待传"; persist(); break;
      case "upload":
        simulateConnection(state.sync, value, state.time);
        if (value === "旧回执") notify("已忽略旧版本回执，待传数不变。");
        persist();
        break;
      case "task":
        state.task.state = value;
        if (value === "完成") {
          state.task.completed = state.time;
          state.task.count = state.items.length;
          const partial = state.items[7];
          if (!partial.value.complete) {
            partial.value = sampleRow(state.shop, 7);
            partial.value.complete = true;
            partial.value.skus[0].stock = 12;
          }
          sampleAction(state, "repeat");
        }
        persist();
        break;
      default: throw Error("无法识别操作");
    }
    render();
  }
  function change(input) {
    const { value, checked, dataset: { field } } = input, v = s.view;
    switch (field) {
      case "store": return enter(value);
      case "scenario": if (value) runScenario(value); return;
      case "connection":
        if (!value) return;
        if (["就绪", "断开"].includes(value)) state.sync.component = value;
        else simulateConnection(state.sync, value, state.time);
        persist();
        break;
      case "pageStatus": return changePage({ status: value, number: 1 });
      case "size": return changePage({ size: Number(value), number: 1 });
      case "compact": case "empty": state.prefs[field] = checked; persist(); break;
      case "choose":
        s.selected = checked ? s.selected.concat(value) : s.selected.filter(id => id !== value);
        if (!s.selected.length && s.pending && v.name === "home") return latest();
        break;
      case "issue": v.selection = checked ? v.selection.concat(s.issueRefs.filter(i => i.key === value)) : v.selection.filter(i => i.key !== value); break;
      case "field": s.query.field = value; break;
      case "historyId": s.view = timeline(value); break;
      case "from": case "to": v[field] = Number(value); v.compare = true; break;
      case "source": case "sku": case "type": case "range": case "start": case "end": case "candidate": v[field] = value; break;
      default: return;
    }
    render();
  }
  function on(type, handler) {
    root.addEventListener(type, async event => {
      try { await handler(event); } catch (error) { notify(error.message); }
    }, { signal: listeners.signal });
  }
  on("click", event => {
    const btn = event.target.closest("[data-do]");
    if (btn && root.contains(btn) && !btn.disabled) return onClick(btn.dataset.do, btn.dataset.value);
  });
  on("input", ({ target }) => {
    if (target.dataset.field === "note") s.view.note = target.value;
    if (target.closest("[data-query]") && target.name === "text") s.query.text = target.value;
  });
  on("change", event => change(event.target));
  on("submit", event => {
    event.preventDefault();
    const form = event.target;
    if (form.matches("[data-sim]")) return changePage({ text: form.elements.text.value.trim(), number: 1 });
    s.query.text = form.elements.text.value.trim();
    render();
  });
  if (!data) persist();
  render(0);
  return { destroy() { listeners.abort(); } };
}
