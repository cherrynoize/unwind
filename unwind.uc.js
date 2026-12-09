// ==UserScript==
// @name        Unwind
// @description Bookmark tabs/spaces and reopen them later
// ==/UserScript==
(() => {
  console.log("[Unwind] script loaded");
  const ROOT = "Unwind", B = PlacesUtils.bookmarks;
  const NAMES = { menu: "Bookmarks Menu", toolbar: "Bookmarks Toolbar", unfiled: "Other Bookmarks", mobile: "Mobile" };
  const UNSAFE = /^(javascript|place|data):/;
  const el = (tag, props = {}, ...kids) => {
    const e = Object.assign(document.createElementNS("http://www.w3.org/1999/xhtml", tag), props);
    e.append(...kids);
    return e;
  };

  // ---------- Tree helpers ----------
  // Keep only the pages for which f is true, and folders that still have something in them
  const keep = (n, f) => n.url ? (f(n) ? n : null)
    : (k => k.length ? { ...n, kids: k } : null)(n.kids.map(x => keep(x, f)).filter(Boolean));
  const keepAll = (list, f) => list.map(n => keep(n, f)).filter(Boolean);
  const pages = n => n.url ? 1 : n.kids.reduce((a, k) => a + pages(k), 0);

  // ---------- Prefs ----------
  const getJSON = (pref, fallback) => {
    try { return JSON.parse(Services.prefs.getStringPref(pref, "")) ?? fallback; } catch { return fallback; }
  };
  const setJSON = (pref, value) => Services.prefs.setStringPref(pref, JSON.stringify(value));

  // Chosen destinations, newest first
  const PREF = "unwind.destinations";
  const used = () => getJSON(PREF, []);
  const choose = guid => setJSON(PREF, [guid, ...used().filter(g => g !== guid)]);

  // Where "open" puts bookmarks: current space, a tab folder, a new space or a new window
  const TARGET_PREF = "unwind.target";
  const targetPref = () => ({ mode: "current", name: "", icon: "", ...getJSON(TARGET_PREF, {}) });
  const setTarget = patch => setJSON(TARGET_PREF, { ...targetPref(), ...patch });

  // Keyboard shortcuts, one string pref each (editable in Sine's settings), "" means unbound
  const DEFAULT_KEYS = {
    toggle: "Ctrl+Alt+B", tabs: "Ctrl+Alt+1", marks: "Ctrl+Alt+2",
    unwindTab: "Ctrl+Alt+U", unwindSpace: "Ctrl+Alt+S", unwindAll: "Ctrl+Alt+Shift+U", openAll: "Ctrl+Alt+O"
  };
  const keyPref = id => "mod.unwind.key_" + id;

  // "ctrl + alt + b" -> "Ctrl+Alt+B", so typed shortcuts match however they are written
  function normalize(text) {
    const mods = new Set();
    let key = "";
    for (const part of String(text).split("+").map(p => p.trim()).filter(Boolean)) {
      const l = part.toLowerCase();
      if (["ctrl", "control"].includes(l)) mods.add("Ctrl");
      else if (["alt", "option"].includes(l)) mods.add("Alt");
      else if (l === "shift") mods.add("Shift");
      else if (["meta", "cmd", "command", "super", "win"].includes(l)) mods.add("Meta");
      else key = part.length === 1 ? part.toUpperCase() : part[0].toUpperCase() + part.slice(1);
    }
    return key ? [...["Ctrl", "Alt", "Shift", "Meta"].filter(m => mods.has(m)), key].join("+") : "";
  }

  const keys = () => Object.fromEntries(Object.entries(DEFAULT_KEYS).map(([id, fallback]) => [id,
    Services.prefs.prefHasUserValue(keyPref(id)) ? normalize(Services.prefs.getStringPref(keyPref(id), "")) : fallback]));

  // ---------- Zen / Places ----------
  // Nodes are {title, kids} for folders, {title, url, tab} for pages
  function tabTree() {
    return gZenWorkspaces.getWorkspaces().map(ws => {
      const space = { title: ws.name, ws: ws.uuid, kids: [] }, seen = new Map();
      for (const tab of gZenWorkspaces.allStoredTabs) {
        if (tab.getAttribute("zen-workspace-id") !== ws.uuid || tab.hasAttribute("zen-empty-tab") ||
            tab.hasAttribute("zen-essential")) continue;
        const url = tab.linkedBrowser.currentURI.spec;
        if (["about:blank", "about:newtab"].includes(url)) continue;
        const chain = [];
        for (let g = tab.group; g; g = g.group)
          if (!g.hasAttribute("split-view-group")) chain.unshift(g);
        let at = space;
        for (const g of chain) {
          if (!seen.has(g)) {
            const node = { title: g.label || "Folder", group: g, kids: [] };
            seen.set(g, node);
            at.kids.push(node);
          }
          at = seen.get(g);
        }
        at.kids.push({ title: tab.label, url, tab });
      }
      return space;
    });
  }

  // One flat query is much faster than loading Firefox's full bookmark tree
  async function bookmarkTree() {
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.execute(`SELECT b.guid, p.guid AS parent, b.title, b.type, h.url FROM moz_bookmarks b
      JOIN moz_bookmarks p ON p.id = b.parent LEFT JOIN moz_places h ON h.id = b.fk
      WHERE b.type IN (1, 2) ORDER BY b.position`);
    const all = new Map(), links = [];
    for (const r of rows) {
      const [guid, parent, title, type, url] = ["guid", "parent", "title", "type", "url"].map(k => r.getResultByName(k));
      all.set(guid, type === 2 ? { guid, title: title || "(untitled)", kids: [] } : { guid, title: title || url, url });
      links.push([guid, parent]);
    }
    const top = [];
    for (const [guid, parent] of links) {
      const node = all.get(guid);
      if (parent !== B.rootGuid) all.get(parent)?.kids.push(node);
      else if (guid !== B.tagsGuid) top.push(Object.assign(node, { root: true, title: NAMES[node.title] || node.title }));
    }
    return top;
  }

  async function save(node, parentGuid, close) {
    const children = (await PlacesUtils.promiseBookmarksTree(parentGuid)).children || [];
    if (node.url) {
      if (!children.some(c => c.uri === node.url))
        await B.insert({ parentGuid, title: node.title, url: node.url });
      if (close) gBrowser.removeTab(node.tab);
      return;
    }
    const guid = children.find(c => !c.uri && c.title === node.title)?.guid ||
      (await B.insert({ parentGuid, title: node.title, type: B.TYPE_FOLDER })).guid;
    for (const k of node.kids) await save(k, guid, close);
    if (close) await dropFolder(node.group);
  }

  // Remove a folder once nothing but Zen's placeholder tabs is left
  async function dropFolder(g) {
    if (g?.isConnected && g.isZenFolder && g.allItemsRecursive.every(
        i => i.isZenFolder || i.closing || i.hasAttribute("zen-empty-tab")))
      await g.delete();
  }

  async function closeTabs(node) {
    if (node.url) return gBrowser.removeTab(node.tab);
    for (const k of node.kids) await closeTabs(k);
    await dropFolder(node.group);
  }

  function open(node, ws, parent) {
    if (node.url) {
      if (UNSAFE.test(node.url)) return;
      const tab = gBrowser.addTrustedTab(node.url, { createLazyBrowser: true, lazyTabTitle: node.title, skipAnimation: true });
      gZenWorkspaces.moveTabToWorkspace(tab, ws);
      if (parent) { gBrowser.pinTab(tab); parent.addTabs([tab]); }
      return;
    }
    const siblings = parent ? parent.allItems
      : [...gZenWorkspaces.workspaceElement(ws).pinnedTabsContainer.children];
    const folder = siblings.find(f => f.isZenFolder && f.label === node.title) ||
      gZenFolders.createFolder([], { label: node.title, workspaceId: ws,
        insertAfter: parent?.groupContainer.lastElementChild });
    for (const k of node.kids) open(k, ws, folder);
  }

  // Root containers and "Unwind/<space>" decide the destination, not folders
  function restore(node, ws) {
    if (node.url) return open(node, ws);
    if (node.title === ROOT || used().includes(node.guid)) {
      for (const s of node.kids) {
        const match = gZenWorkspaces.getWorkspaces().find(w => w.name === s.title);
        if (match) s.kids.forEach(k => open(k, match.uuid));
        else restore(s, ws);
      }
      return;
    }
    if (node.root) return node.kids.forEach(k => restore(k, ws));
    open(node, ws);
  }

  // Containers (root folders, the Unwind folder, chosen destinations) are opened through, not as folders
  const isHolder = n => n.root || n.title === ROOT || used().includes(n.guid);
  const unwrap = n => n.url || !isHolder(n) ? [n] : n.kids.flatMap(unwrap);

  async function openWindowWith(urls) {
    const win = OpenBrowserWindow();
    await new Promise(resolve => {
      const obs = subject => {
        if (subject !== win) return;
        Services.obs.removeObserver(obs, "browser-delayed-startup-finished");
        resolve();
      };
      Services.obs.addObserver(obs, "browser-delayed-startup-finished");
    });
    urls.filter(u => !UNSAFE.test(u)).forEach(u => win.gBrowser.addTrustedTab(u));
  }

  // Open nodes where the "Open in" setting says: current space, tab folder, new space, new window
  async function openInto(nodes) {
    const t = targetPref(), name = t.name.trim();
    if (t.mode === "current") return nodes.forEach(n => restore(n, gZenWorkspaces.activeWorkspace));
    const flat = nodes.flatMap(unwrap);
    if (t.mode === "window") {
      const urls = [], grab = n => n.url ? urls.push(n.url) : n.kids.forEach(grab);
      flat.forEach(grab);
      return openWindowWith(urls);
    }
    let ws = gZenWorkspaces.activeWorkspace;
    if (t.mode === "space") {
      const title = name || "Unwound";
      const find = () => gZenWorkspaces.getWorkspaces().find(w => w.name === title)?.uuid;
      if (!find()) await gZenWorkspaces.createAndSaveWorkspace(title, t.icon.trim() || undefined, true);
      ws = find();
      if (!ws) throw new Error("Could not create space “" + title + "”");
    }
    if (t.mode === "folder") open({ title: name || "Unwound", kids: flat }, ws);
    else flat.forEach(n => open(n, ws));
  }

  // ---------- Tidy up ----------
  const tidy = { tracking: true, allParams: false, similar: true, search: false, titles: true };
  const TRACKING = /^(utm_\w+|fbclid|gclid|dclid|msclkid|mc_cid|mc_eid|igshid|yclid|_hsenc|_hsmi)$/i;

  function cleanUrl(url) {
    if (!/^https?:/.test(url)) return url;
    const u = new URL(url);
    const drop = [...u.searchParams.keys()].filter(k => TRACKING.test(k));
    if (tidy.allParams) u.search = "";
    else if (tidy.tracking && drop.length) drop.forEach(k => u.searchParams.delete(k));
    else return url;
    return u.href;
  }

  // Same page apart from scheme, www, trailing slash, anchor or minor parameters
  function likeness(url) {
    if (!/^https?:/.test(url)) return url;
    const u = new URL(url);
    return [u.host.replace(/^www\./, ""), u.pathname.replace(/\/$/, ""),
      ...["v", "id", "q", "p", "list"].map(k => u.searchParams.get(k))].join("|");
  }

  const isSearch = url => /^https?:\/\/(www\.)?(google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/\?|search\.brave\.com\/search)/.test(url);

  // Returns the selection with tidying applied, or null if the person cancels
  async function tidyUp(sel) {
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.execute("SELECT h.url FROM moz_bookmarks b JOIN moz_places h ON h.id = b.fk WHERE b.type = 1");
    const known = new Map(rows.map(r => r.getResultByName("url")).map(u => [likeness(u), u]));
    let cancelled = false;
    const P = Services.prompt;
    const walk = async n => {
      if (cancelled) return null;
      if (!n.url) {
        const kids = [];
        for (const k of n.kids) {
          const kept = await walk(k);
          if (kept) kids.push(kept);
        }
        return kids.length ? { ...n, kids } : null;
      }
      if (tidy.search && isSearch(n.url)) return null;
      const url = cleanUrl(n.url), key = likeness(url), other = known.get(key);
      if (tidy.similar && other && other !== url) {
        const choice = P.confirmEx(window, "Unwind: similar page",
          `${n.title}\n${url}\n\nlooks like\n${other}`,
          P.BUTTON_POS_0 * P.BUTTON_TITLE_IS_STRING + P.BUTTON_POS_1 * P.BUTTON_TITLE_CANCEL +
          P.BUTTON_POS_2 * P.BUTTON_TITLE_IS_STRING,
          "Save anyway", null, "Skip, keep tab open", null, {});
        if (choice === 1) cancelled = true;
        if (choice !== 0) return null;
      }
      known.set(key, url);
      const title = tidy.titles ? n.title.replace(/^\(\d+\+?\)\s*/, "") : n.title;
      return { ...n, url, title };
    };
    const out = [];
    for (const n of sel) {
      const kept = await walk(n);
      if (kept) out.push(kept);
    }
    return cancelled ? null : out;
  }

  // ---------- Core actions (used by the panel and by shortcuts) ----------
  let closeAfter = false, removeAfter = false, skipOpen = true, removeSkipped = false, skipSaved = true, closeSkipped = false, generation = 0;

  // Delete only what was opened, then any folders that this emptied
  async function removeOpened(node) {
    if (node.url) {
      if (!UNSAFE.test(node.url)) await B.remove(node.guid);
      return;
    }
    for (const k of node.kids) await removeOpened(k);
    if (!node.root && !used().includes(node.guid) && node.title !== ROOT &&
        !(await B.fetch({ parentGuid: node.guid, index: 0 })))
      await B.remove(node.guid);
  }

  // Bookmark the selected tabs. Returns false if the person cancelled.
  async function unwindTree(sel, { close, closeSkippedToo }) {
    sel = await tidyUp(sel);
    if (!sel) return false;
    let dest = await destination();
    if (!dest) dest = (await B.insert({ parentGuid: B.unfiledGuid, title: ROOT, type: B.TYPE_FOLDER })).guid;
    choose(dest);
    const saved = new Set();
    const check = async n => {
      if (!n.url) for (const k of n.kids) await check(k);
      else if (await B.fetch({ url: n.url })) saved.add(n.url);
    };
    // Look up everything before saving, so this run's bookmarks don't count
    if (skipSaved) for (const n of sel) await check(n);
    for (const n of keepAll(sel, x => !saved.has(x.url))) await save(n, dest, close);
    if (skipSaved && closeSkippedToo) for (const n of keepAll(sel, x => saved.has(x.url))) await closeTabs(n);
    return true;
  }

  async function openMarks(sel) {
    const urls = new Set(skipOpen ? gZenWorkspaces.allStoredTabs.map(t => t.linkedBrowser.currentURI.spec) : []);
    const wanted = keepAll(sel, n => !urls.has(n.url));
    await openInto(wanted);
    if (removeAfter) for (const n of wanted) await removeOpened(n);
    // Independent of removeAfter; urls is empty when skipping is off
    if (removeSkipped) for (const n of keepAll(sel, n => urls.has(n.url))) await removeOpened(n);
    return wanted.reduce((a, n) => a + pages(n), 0);
  }

  function toast(text) {
    document.getElementById("unwind-toast")?.remove();
    const t = el("div", { id: "unwind-toast", textContent: text });
    t.style.cssText = "position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:1000;padding:8px 14px;" +
      "border-radius:10px;background:#222;color:#fff;font:13px system-ui;box-shadow:0 2px 8px #0005;pointer-events:none";
    document.documentElement.append(t);
    setTimeout(() => t.remove(), 2500);
  }

  // Quick actions: no panel, always close what they save
  async function unwindQuick(scope, tabs = [gBrowser.selectedTab]) {
    let tree = tabTree();
    if (scope === "tab") tree = keepAll(tree, n => tabs.includes(n.tab));
    else if (scope === "space") tree = keepAll(tree.filter(s => s.ws === gZenWorkspaces.activeWorkspace), () => true);
    else tree = keepAll(tree, () => true);
    if (!tree.length) return toast("Nothing to unwind");
    const ok = await unwindTree(tree, { close: true, closeSkippedToo: true });
    if (ok) toast(`Unwound ${tree.reduce((a, n) => a + pages(n), 0)} page(s)`);
  }

  async function openAllQuick() {
    const dest = await destination();
    const find = list => {
      for (const n of list) {
        if (n.guid === dest) return n;
        const hit = n.kids && find(n.kids);
        if (hit) return hit;
      }
    };
    const node = dest && find(await bookmarkTree());
    if (!node) return toast("No Unwind folder yet");
    const count = await openMarks([node]);
    toast(count ? `Opened ${count} page(s)` : "Nothing new to open");
  }

  // ---------- Destination picker ----------
  async function destination() {
    const saved = used()[0];
    if (saved && await B.fetch(saved)) return saved;
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.execute(`SELECT b.guid FROM moz_bookmarks b JOIN moz_bookmarks p ON p.id = b.parent
      WHERE p.guid = :parent AND b.type = 2 AND b.title = :title`, { parent: B.unfiledGuid, title: ROOT });
    return rows[0]?.getResultByName("guid");
  }

  async function browse(wrap, done) {
    const list = el("div", { className: "list" }, "Loading…");
    const sheet = el("div", { className: "sheet" },
      el("header", {}, "Save to…", el("button", { textContent: "✕", onclick: () => sheet.remove() })), list);
    wrap.append(sheet);
    const current = await destination();

    // Folders only, in one query, so large libraries open quickly
    const db = await PlacesUtils.promiseDBConnection();
    const rows = await db.execute(`SELECT b.guid, p.guid AS parent, b.title FROM moz_bookmarks b
      JOIN moz_bookmarks p ON p.id = b.parent WHERE b.type = 2 ORDER BY b.position`);
    const children = new Map();
    for (const r of rows) {
      const [guid, parent, title] = ["guid", "parent", "title"].map(k => r.getResultByName(k));
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push({ guid, title: title || "(untitled)" });
    }

    // Every folder starts collapsed; children are built on first expand
    const row = (node, title = node.title) => {
      const pick = el("button", { textContent: "📁 " + title, className: "name" + (node.guid === current ? " go" : ""),
        onclick: e => { e.preventDefault(); choose(node.guid); done(); } });
      const add = el("button", { textContent: "+", title: "New folder inside " + title, onclick: async e => {
        e.preventDefault();
        const name = { value: "" };
        if (!Services.prompt.prompt(window, "Unwind", "New folder name", name, null, {}) || !name.value.trim()) return;
        const made = await B.insert({ parentGuid: node.guid, title: name.value.trim(), type: B.TYPE_FOLDER });
        choose(made.guid);
        done();
      } });
      const kids = children.get(node.guid);
      const head = el(kids ? "summary" : "div", { className: kids ? "" : "leaf" }, pick, add);
      if (!kids) return head;
      const d = el("details", {}, head);
      d.addEventListener("toggle", () => d.children.length === 1 && d.append(...kids.map(k => row(k))));
      return d;
    };
    list.replaceChildren(...(children.get(B.rootGuid) || [])
      .filter(n => n.guid !== B.tagsGuid).map(n => row(n, NAMES[n.title] || n.title)));
  }

  // ---------- Panel ----------
  const CSS = `
    #unwind{position:fixed;z-index:999;display:flex;flex-direction:column;gap:8px;padding:10px;box-sizing:border-box;
      background:light-dark(#f7f6f4,#1c1b1f);color:light-dark(#222,#eee);font:13px system-ui;text-align:start}
    #unwind header{display:flex;justify-content:space-between;align-items:center;font-size:15px;font-weight:650}
    #unwind button{appearance:none;border:0;border-radius:8px;padding:6px 10px;background:transparent;color:inherit;font:inherit;cursor:pointer}
    #unwind .seg{display:flex;padding:3px;border-radius:11px;background:rgb(128 128 128/.16)}
    #unwind .seg button{flex:1}
    #unwind .seg button.narrow{flex:none}
    #unwind .seg .on{background:light-dark(#fff,#3a383f);box-shadow:0 1px 3px #0003;font-weight:600}
    #unwind .list{flex:1;overflow:auto;min-height:0}
    #unwind summary,#unwind .page{display:flex;align-items:center;border-radius:7px;padding:4px}
    #unwind summary:hover,#unwind .page:hover{background:rgb(128 128 128/.14)}
    #unwind summary::before{content:"";width:12px;height:12px;flex:none;opacity:.6;background:currentColor;
      mask:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12'><path d='M4.5 3l3 3-3 3' fill='none' stroke='black' stroke-width='1.5'/></svg>") center/12px no-repeat}
    #unwind details[open]>summary::before{transform:rotate(90deg)}
    #unwind details>:not(summary){margin-inline-start:14px}
    #unwind label{display:flex;align-items:center;gap:7px;min-width:0;flex:1}
    #unwind img{width:14px;height:14px}
    #unwind span{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    #unwind input[type=checkbox]{appearance:none!important;width:14px;height:14px;flex:none;margin:0;box-sizing:border-box;
      border:1.5px solid gray!important;border-radius:4px!important}
    #unwind input:checked,#unwind input:indeterminate{background:var(--zen-primary-color,#7566d8) url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'><path d='M3 7l3 3 5-6' fill='none' stroke='white' stroke-width='2'/></svg>")!important;border-color:transparent!important}
    #unwind input:indeterminate{background-image:url("data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 14 14'><path d='M3 7h8' stroke='white' stroke-width='2'/></svg>")!important}
    #unwind .list input{order:1;margin-inline-start:auto}
    #unwind .name{flex:1;min-width:0;text-align:start;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
    #unwind .leaf{display:flex;padding:4px 4px 4px 16px}
    #unwind .go{background:var(--zen-primary-color,#7566d8);color:white;font-weight:600}
    #unwind .sheet{position:absolute;inset:0;z-index:1;display:flex;flex-direction:column;gap:8px;padding:10px;background:inherit}
    #unwind .go:disabled{opacity:.4;cursor:default}
    #unwind .more>summary{padding:0}
    #unwind .more>label{margin-top:8px}
    #unwind .target{display:flex;flex-direction:column;gap:8px}
    #unwind select,#unwind input[type=text]{width:100%;box-sizing:border-box;padding:5px 8px;border-radius:8px;font:inherit;
      border:1px solid rgb(128 128 128/.4);background:transparent;color:inherit}
    #unwind .keyrow{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:4px}
    #unwind .key{min-width:110px;background:rgb(128 128 128/.16);font-family:monospace}
    #unwind .key.rec{outline:1.5px solid var(--zen-primary-color,#7566d8)}`;

  const closePanel = () => { generation++; document.getElementById("unwind")?.remove(); };

  // Selection lives in the data, so rows can be built only when needed
  function sync(n) {
    if (n.url) return n.on ? [1, 1] : [0, 1];
    const [on, all] = n.kids.map(sync).reduce((a, b) => [a[0] + b[0], a[1] + b[1]], [0, 0]);
    if (all) n.on = on === all;
    if (n.box) { n.box.checked = !!n.on; n.box.indeterminate = on > 0 && on < all; }
    return [on, all];
  }

  const setAll = (n, on) => {
    n.on = on;
    if (n.box) n.box.checked = on;
    n.kids?.forEach(k => setAll(k, on));
  };

  function render(node, open, changed) {
    const box = el("input", { type: "checkbox", checked: !!node.on });
    node.box = box;
    box.onchange = () => { setAll(node, box.checked); changed(); };
    const icon = node.url ? [el("img", { loading: "lazy", src: node.tab?.getAttribute("image") || "page-icon:" + node.url })] : [];
    const label = el("label", { title: node.url || node.title }, box, ...icon, el("span", { textContent: node.title }));
    if (node.url) return el("div", { className: "page" }, label);
    const d = el("details", {}, el("summary", {}, label));
    const fill = () => {
      if (d.children.length > 1) return;
      d.append(...node.kids.map(k => render(k, false, changed)));
    };
    d.addEventListener("toggle", () => { fill(); changed(); });
    if (open) { fill(); d.open = true; }
    return d;
  }

  // "Open in" picker: current space, new tab folder, new space or new window
  function targetPicker() {
    const t = targetPref();
    const modes = [["current", "Open in: current space"], ["folder", "Open in: new tab folder…"],
      ["space", "Open in: new space…"], ["window", "Open in: new window"]];
    const select = el("select", {}, ...modes.map(([value, textContent]) =>
      el("option", { value, textContent, selected: t.mode === value })));
    const name = el("input", { type: "text", value: t.name });
    const icon = el("input", { type: "text", value: t.icon, placeholder: "Space icon (emoji, optional)" });
    const refresh = () => {
      name.hidden = !["folder", "space"].includes(select.value);
      icon.hidden = select.value !== "space";
      name.placeholder = select.value === "space" ? "Space name" : "Folder name";
    };
    select.onchange = () => { setTarget({ mode: select.value }); refresh(); };
    name.oninput = () => setTarget({ name: name.value });
    icon.oninput = () => setTarget({ icon: icon.value });
    refresh();
    return el("div", { className: "target" }, select, name, icon);
  }

  // Shortcuts
  let recording = null;
  const ACTIONS = {
    toggle: ["Toggle sidebar", () => document.getElementById("unwind") ? closePanel() : show()],
    tabs: ["Open Tabs view", () => show("tabs")],
    marks: ["Open Bookmarks view", () => show("marks")],
    unwindTab: ["Unwind current tab", () => unwindQuick("tab")],
    unwindSpace: ["Unwind current space", () => unwindQuick("space")],
    unwindAll: ["Unwind all open tabs", () => unwindQuick("all")],
    openAll: ["Open all unwound bookmarks", () => openAllQuick()]
  };

  // Runs an action; "unwind tab" can be pointed at specific tabs (tab context menu)
  const runAction = async (id, tabs) => {
    try { await (id === "unwindTab" && tabs ? unwindQuick("tab", tabs) : ACTIONS[id][1]()); }
    catch (err) { console.error(err); toast("Unwind: " + err.message); }
  };

  // ---------- Menus ----------
  // Separators go before these actions: views | unwinding | opening
  const SEP_BEFORE = new Set(["unwindTab", "openAll"]);

  function installTabMenu() {
    if (document.getElementById("unwind-tab-menu")) return true;
    const tabMenu = document.getElementById("tabContextMenu");
    if (!tabMenu) return note("tab menu: #tabContextMenu not found");
    const menu = document.createXULElement("menu");
    menu.id = "unwind-tab-menu";
    menu.setAttribute("label", "Unwind");
    const popup = document.createXULElement("menupopup");
    menu.append(popup);
    const items = {};
    let target; // right-clicked tab, or the whole multi-selection
    for (const [id, [label]] of Object.entries(ACTIONS)) {
      if (SEP_BEFORE.has(id)) popup.append(document.createXULElement("menuseparator"));
      const item = document.createXULElement("menuitem");
      item.setAttribute("label", id === "unwindTab" ? "Unwind this tab" : label);
      item.addEventListener("command", () => runAction(id, target));
      items[id] = item;
      popup.append(item);
    }
    popup.addEventListener("popupshowing", () => {
      const t = TabContextMenu.contextTab;
      target = t?.multiselected ? gBrowser.selectedTabs : t ? [t] : undefined;
      const bound = keys();
      for (const id in items) items[id].setAttribute("acceltext", bound[id] || "");
    });
    const ref = tabMenu.querySelector("#context_closeTab");
    (ref?.parentNode ?? tabMenu).insertBefore(menu, ref ?? null);
    console.log("[Unwind] tab context menu entry added");
    return true;
  }

  // The app menu's views live in a template where getElementById can't find them,
  // so a flag (not a DOM lookup) says whether our entry is already there
  let appMenuDone = false;

  // Adds an "Unwind" entry with its own subview to the main app menu
  function installAppMenu() {
    if (appMenuDone) return true;
    // Newer Firefox keeps the main view inside the view cache template, where getElementById can't see it
    const find = id => document.getElementById(id) ??
      (typeof PanelMultiView !== "undefined" ? PanelMultiView.getViewNode(document, id) : null);
    const mainView = find("appMenu-mainView") ?? find("appMenu-protonMainView") ?? PanelUI?.mainView;
    const cache = document.getElementById("appMenu-viewCache");
    if (!mainView || !cache)
      return note(`app menu: not found (main view: ${!!mainView}, view cache: ${!!cache})`);
    const button = (label, extra = {}) => {
      const b = document.createXULElement("toolbarbutton");
      b.className = "subviewbutton";
      b.setAttribute("label", label);
      for (const [k, v] of Object.entries(extra)) b.setAttribute(k, v);
      return b;
    };

    const view = document.createXULElement("panelview");
    view.id = "unwind-appmenu-view";
    view.setAttribute("title", "Unwind");
    const body = document.createXULElement("vbox");
    body.className = "panel-subview-body";
    const back = button("‹ Unwind", { closemenu: "none" });
    back.addEventListener("command", () => view.closest("panelmultiview")?.goBack());
    body.append(back, document.createXULElement("toolbarseparator"));
    const items = {};
    for (const [id, [label]] of Object.entries(ACTIONS)) {
      if (SEP_BEFORE.has(id)) body.append(document.createXULElement("toolbarseparator"));
      const item = button(label);
      item.addEventListener("command", () => runAction(id));
      items[id] = item;
      body.append(item);
    }
    view.append(body);
    view.addEventListener("ViewShowing", () => {
      const bound = keys();
      for (const id in items) {
        if (bound[id]) items[id].setAttribute("shortcut", bound[id]);
        else items[id].removeAttribute("shortcut");
      }
    });
    (cache.content ?? cache).append(view);

    const entry = button("Unwind", { id: "unwind-appmenu-button", closemenu: "none" });
    entry.classList.add("subviewbutton-nav");
    entry.addEventListener("command", () => PanelUI.showSubView("unwind-appmenu-view", entry));
    const list = mainView.querySelector(".panel-subview-body") ?? mainView;
    const settings = list.querySelector("#appMenu-settings-button");
    list.insertBefore(entry, settings ?? null);
    appMenuDone = true;
    console.log("[Unwind] app menu entry added");
    return true;
  }

  // Logs a problem once and returns false
  const noted = new Set();
  const note = msg => {
    if (!noted.has(msg)) { noted.add(msg); console.warn("[Unwind] " + msg); }
    return false;
  };

  function installMenus() {
    const attempt = fn => { try { return fn(); } catch (e) { console.error("[Unwind] menu install failed:", e); return false; } };
    attempt(installTabMenu);
    attempt(installAppMenu);
    // Menus can be built lazily, so also try whenever one is about to open
    document.addEventListener("popupshowing", e => {
      const id = e.target?.id;
      if (id === "tabContextMenu") attempt(installTabMenu);
      else if (id === "appMenu-popup" || e.target === PanelUI?.panel) attempt(installAppMenu);
    }, true);
  }

  function combo(e) {
    if (/^(Control|Alt|Shift|Meta|OS)(Left|Right)$/.test(e.code)) return "";
    const key = e.code.replace(/^(Key|Digit)/, "");
    if (!(e.ctrlKey || e.altKey || e.metaKey) && !/^F\d+$/.test(key)) return "";
    return [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta", key]
      .filter(Boolean).join("+");
  }

  function keyRows(refresh) {
    const bound = keys();
    const rows = Object.entries(ACTIONS).map(([id, [label]]) => {
      const button = el("button", { className: "key", textContent: bound[id] || "—" });
      button.onclick = () => {
        recording = { id, button };
        button.textContent = "Press keys…";
        button.classList.add("rec");
      };
      return el("div", { className: "keyrow" }, el("span", { textContent: label }), button);
    });
    const hint = el("div", {}, "Click a shortcut, then press the new keys. Esc cancels, Backspace clears.");
    hint.style.cssText = "opacity:.65;font-size:12px;padding:4px";
    const reset = el("button", { textContent: "Reset to defaults", onclick: () => {
      for (const id in DEFAULT_KEYS) Services.prefs.clearUserPref(keyPref(id));
      refresh();
    } });
    return [...rows, hint, reset];
  }

  async function show(mode = "tabs") {
    closePanel();
    recording = null;
    const mine = generation;
    let tree = [];
    const wrap = el("div", { id: "unwind" });
    for (const type of ["mousedown", "click", "dblclick", "contextmenu"])
      wrap.addEventListener(type, e => e.stopPropagation());
    const btn = (text, fn, className = "") => el("button", { textContent: text, className, onclick: async () => {
      try { await fn(); } catch (e) { console.error(e); alert("Unwind: " + e.message); }
    } });
    const go = btn("", async () => {
      go.disabled = true;
      const sel = keepAll(tree, n => n.on);
      if (mode === "tabs") {
        const ok = await unwindTree(sel, { close: closeAfter, closeSkippedToo: closeSkipped });
        if (!ok) return changed();
      } else {
        await openMarks(sel);
      }
      await show(mode);
    }, "go");
    const changed = () => {
      const count = tree.map(sync).reduce((a, b) => a + b[0], 0);
      const verb = mode === "tabs" ? "Bookmark" : "Open";
      go.textContent = count ? `${verb} ${count}` : "Select pages";
      go.disabled = !count;
    };
    const seg = el("div", { className: "seg" },
      btn("Tabs", () => show("tabs"), mode === "tabs" ? "on" : ""),
      btn("Bookmarks", () => show("marks"), mode === "marks" ? "on" : ""),
      Object.assign(btn("⌨", () => show("keys"), "narrow" + (mode === "keys" ? " on" : "")), { title: "Shortcuts" }));
    const list = el("div", { className: "list" }, "Loading…");

    // Float over the sidebar without touching Zen's own layout
    const mount = () => {
      const r = document.getElementById("navigator-toolbox").getBoundingClientRect();
      const width = Math.max(r.width, 260);
      const left = Math.min(Math.max(r.left, 0), window.innerWidth - width);
      wrap.style.cssText = `left:${left}px;width:${width}px;top:0;height:100vh`;
      document.documentElement.append(wrap);
    };

    if (mode === "keys") {
      const rows = keyRows(() => show("keys"));
      list.replaceChildren(...rows.slice(0, -2));
      wrap.append(el("style", { textContent: CSS }),
        el("header", {}, "Unwind", btn("✕", closePanel)), seg, list, ...rows.slice(-2));
      mount();
      return;
    }

    const toggle = (text, checked, set) => {
      const box = el("input", { type: "checkbox", checked });
      box.onchange = () => set(box.checked);
      const label = el("label", {}, box, text);
      label.style.flex = "none";
      return label;
    };
    const option = mode === "tabs"
      ? [toggle("Close tabs after saving", closeAfter, v => (closeAfter = v)),
         toggle("Skip pages already bookmarked", skipSaved, v => (skipSaved = v)),
         toggle("Close skipped tabs", closeSkipped, v => (closeSkipped = v))]
      : [toggle("Remove bookmarks after opening", removeAfter, v => (removeAfter = v)),
         toggle("Skip pages already open", skipOpen, v => (skipOpen = v)),
         toggle("Remove skipped pages from bookmarks", removeSkipped, v => (removeSkipped = v))];
    // The third option belongs to the "Skip…" option above it
    const [, skip, extra] = option;
    const update = () => {
      extra.firstChild.disabled = !(mode === "tabs" ? skipSaved : skipOpen);
      extra.style.opacity = extra.firstChild.disabled ? 0.45 : 1;
    };
    extra.style.marginInlineStart = "20px";
    skip.addEventListener("change", update);
    update();
    if (mode === "tabs") {
      const label = guid => B.fetch(guid).then(f => `📁 Save to: ${NAMES[f.title] || f.title} ▾`);
      const pick = btn(`📁 Save to: ${ROOT} ▾`, () => browse(wrap, async () => {
        // Keep the current tab selection while changing the destination
        wrap.querySelector(".sheet").remove();
        pick.textContent = await label(await destination());
      }));
      option.unshift(pick);
      destination().then(async guid => { if (guid) pick.textContent = await label(guid); });
    } else {
      option.unshift(targetPicker());
    }
    if (mode === "tabs") {
      const items = [
        ["tracking", "Strip tracking parameters"],
        ["allParams", "Strip ALL GET params (can break links)"],
        ["similar", "Ask about similar pages"],
        ["search", "Ignore search engine query pages"],
        ["titles", "Remove (N) counters from titles"]
      ];
      const more = el("details", { className: "more" }, el("summary", {}, "Tidy up"),
        ...items.map(([key, text]) => toggle(text, tidy[key], v => (tidy[key] = v))));
      more.style.flex = "none";
      option.push(more);
    }
    wrap.append(el("style", { textContent: CSS }),
      el("header", {}, "Unwind", btn("✕", closePanel)), seg, list, ...option, go);
    changed();
    mount();

    // Show the panel first, then load its contents
    await new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
    const data = mode === "tabs" ? tabTree() : await bookmarkTree();
    if (mine !== generation) return;
    tree = data;
    list.replaceChildren(...tree.map(n => render(n, mode === "tabs", changed)));
    changed();
  }

  // Capture phase so Zen's own shortcuts don't swallow ours
  window.addEventListener("keydown", async e => {
    if (recording) {
      e.preventDefault();
      e.stopPropagation();
      const { id, button } = recording;
      if (e.key === "Escape") { recording = null; return show("keys"); }
      const c = e.key === "Backspace" || e.key === "Delete" ? "" : combo(e);
      if (!c && e.key !== "Backspace" && e.key !== "Delete") return; // wait for a real combo
      const now = keys();
      for (const k of Object.keys(now)) if (c && k !== id && now[k] === c) Services.prefs.setStringPref(keyPref(k), "");
      Services.prefs.setStringPref(keyPref(id), c);
      recording = null;
      button.classList.remove("rec");
      return show("keys");
    }
    const c = combo(e);
    if (!c) return;
    const bound = keys();
    const id = Object.keys(ACTIONS).find(k => bound[k] === c);
    if (!id) return;
    e.preventDefault();
    e.stopPropagation();
    await runAction(id);
  }, true);

  installMenus();
  console.log("[Unwind] ready, shortcuts:", JSON.stringify(keys()));

  if (!document.currentScript && !window.UC_API && !window._ucUtils) show();
})();
