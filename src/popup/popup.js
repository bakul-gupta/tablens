// TabLens popup (Phase 3): one box. Empty, it shows Home (add this tab to a
// group, Unsorted tabs); typed, it shows ranked tabs and their text matches in
// one list. Plus group details and Settings.
// Page-derived text is always rendered with textContent, never innerHTML.
(() => {
  const $ = (id) => document.getElementById(id);
  const send = (msg) => chrome.runtime.sendMessage(msg);

  // Chrome's own tab-group palette, so labels match the real tab strip.
  const LIGHT = {
    grey: ["#5f6368", "#fff"], blue: ["#1a73e8", "#fff"], red: ["#d93025", "#fff"], yellow: ["#f9ab00", "#202124"],
    green: ["#1e8e3e", "#fff"], pink: ["#d01884", "#fff"], purple: ["#a142f4", "#fff"], cyan: ["#007b83", "#fff"], orange: ["#fa903e", "#202124"],
  };
  const DARK = {
    grey: ["#bdc1c6", "#202124"], blue: ["#8ab4f8", "#202124"], red: ["#f28b82", "#202124"], yellow: ["#fdd663", "#202124"],
    green: ["#81c995", "#202124"], pink: ["#ff8bcb", "#202124"], purple: ["#d7aefb", "#202124"], cyan: ["#78d9ec", "#202124"], orange: ["#fcad70", "#202124"],
  };
  const dark = matchMedia("(prefers-color-scheme: dark)");
  const palette = () => (dark.matches ? DARK : LIGHT);
  const COLORS = Object.keys(LIGHT);
  const cap = (s) => s[0].toUpperCase() + s.slice(1);

  let windowId = null;
  let settings = null;
  let view = "home";

  function debounce(fn, ms) {
    let t;
    return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
  }
  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function icon(id) {
    const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    const u = document.createElementNS(s.namespaceURI, "use");
    u.setAttribute("href", "#" + id);
    s.appendChild(u);
    return s;
  }
  function favicon(url) {
    const img = el("img", "fav");
    img.alt = "";
    img.src = chrome.runtime.getURL("/_favicon/?pageUrl=" + encodeURIComponent(url || "") + "&size=32");
    return img;
  }
  function host(url) {
    try { return new URL(url).hostname.replace(/^www\./, "") || url; } catch (e) { return url || ""; }
  }
  function ago(ts) {
    const m = Math.round((Date.now() - ts) / 60000);
    if (m < 1) return "just now";
    if (m < 60) return m + " min ago";
    const h = Math.round(m / 60);
    return h < 48 ? h + " h ago" : Math.round(h / 24) + " days ago";
  }
  const plural = (n, word) => n + " " + word + (n === 1 ? "" : word.endsWith("ch") ? "es" : "s");
  function dot(color) {
    const i = el("i", "d");
    i.style.background = (palette()[color] || palette().grey)[0];
    return i;
  }
  function label(name, color, node) {
    const [bg, ink] = palette()[color] || palette().grey;
    const l = node || el("span", "label");
    l.textContent = name;
    l.style.background = bg;
    l.style.color = ink;
    return l;
  }

  // One status line for every view; Undo and Redo sit next to it and name what they'd change.
  function status(text, err) {
    $("status").textContent = text || "";
    $("status").classList.toggle("err", !!err);
  }
  async function loadHistory() {
    const h = (await send({ type: "history" })) || {};
    for (const [id, verb] of [["undo", "Undo"], ["redo", "Redo"]]) {
      const b = $(id);
      b.disabled = !h[id];
      b.title = h[id] ? verb + " “" + h[id] + "”" + (id === "undo" && h.undoCount > 1 ? " (" + h.undoCount + " steps kept)" : "") : "Nothing to " + id;
      b.setAttribute("aria-label", b.title);
    }
  }
  function done(text) {
    status(text);
    loadHistory();
  }

  // ------------------------------------------------------------ views
  const VIEWS = { home: "view-home", results: "view-results", group: "view-group", settings: "panel-settings" };
  function show(v) {
    view = v;
    for (const [name, id] of Object.entries(VIEWS)) $(id).hidden = name !== v;
    $("top").hidden = v === "group" || v === "settings";
  }
  const showQueryView = () => show($("q").value.trim() ? "results" : "home");

  // ============================================================ HOME
  let gGroups = []; // [{groupId, name, color, open, count, profileId}]
  let oData = { suggestions: [], loose: [], looseCount: 0 };
  let activeTab = null;

  async function loadGroups() {
    const [groups, tabs] = await Promise.all([send({ type: "groups", windowId }), chrome.tabs.query({ active: true, windowId })]);
    gGroups = groups || [];
    activeTab = tabs[0] || null;
    renderChips();
  }
  async function loadHome() {
    const [data] = await Promise.all([send({ type: "suggest", windowId }), loadGroups()]);
    oData = Object.assign({ suggestions: [], loose: [], looseCount: 0, autoFiled: [] }, data);
    renderSort();
  }

  function renderChips() {
    const box = $("h-chips");
    box.textContent = "";
    for (const g of gGroups) {
      const b = el("button", "chip" + (g.open ? "" : " ghost"));
      const name = g.name || "(unnamed group)";
      b.append(dot(g.color), document.createTextNode(name));
      if (g.open) b.appendChild(el("span", "n", String(g.count)));
      b.title = (g.open ? "Add this tab to " + name : "Bring back " + name + " with this tab") + (g.profileId ? ". Right-click for details." : ".");
      b.addEventListener("click", () => activeTab && addTab(g, activeTab.id, "this tab"));
      if (g.profileId) b.addEventListener("contextmenu", (e) => { e.preventDefault(); openDetails(g.profileId); });
      box.appendChild(b);
    }
    const n = el("button", "chip ghost");
    n.append(icon("i-plus"), document.createTextNode("New"));
    n.title = "Type a topic to make a new group";
    n.addEventListener("click", () => $("q").focus());
    box.appendChild(n);
    $("h-add").hidden = !gGroups.length || !activeTab || activeTab.pinned;
  }

  async function addTab(g, tabId, what) {
    const r = await send({ type: "group", tabIds: [tabId], groupId: g.groupId, title: g.name, color: g.color, windowId });
    if (!r || !r.ok) return status((r && r.error) || "Couldn't add that tab. Try again.", true);
    done(r.created ? "Brought back “" + (g.name || "the group") + "”." : "Added " + what + " to “" + (g.name || "the group") + "”.");
    refresh();
  }

  function renderAuto() {
    const list = $("a-list");
    list.textContent = "";
    for (const a of oData.autoFiled || []) {
      const li = el("li", "loose");
      const name = el("div", "name");
      name.append(el("div", "title", a.title || a.url), el("div", "why", "Moved to “" + a.group + "” by your rule “" + a.rule + "”"));
      const b = el("button", "textbtn", "Undo");
      b.title = "Move it back and count it against the rule";
      b.addEventListener("click", async () => {
        const r = await send({ type: "undoAutoFile", tabId: a.tabId });
        if (!r || !r.ok) status((r && r.error) || "Couldn't move it back.", true);
        else done(r.turnedOff ? "Moved back. Automatic filing for “" + r.group + "” is off after 2 undos." : "Moved back. It won't be suggested for “" + r.group + "” again.");
        loadHome();
      });
      li.append(favicon(a.url), name, b);
      list.appendChild(li);
    }
    $("a-wrap").hidden = !list.childNodes.length;
  }

  function renderSort() {
    renderAuto();
    const d = oData;
    $("o-title").textContent = (d.inboxEnabled ? "Unsorted" : "Not in a group") + (d.looseCount ? " · " + d.looseCount : "");
    const bySug = new Map();
    for (const sg of d.suggestions) for (const t of sg.tabs) if (!bySug.has(t.tabId)) bySug.set(t.tabId, sg);

    const list = $("o-list");
    list.textContent = "";
    for (const t of d.loose) {
      const sg = bySug.get(t.tabId);
      const li = el("li", "loose");
      const name = el("div", "name");
      name.append(el("div", "title", t.title || t.url), el("div", "why", sg ? sg.reasons[0] || host(t.url) : d.suggestEnabled === false ? host(t.url) : "No good match yet"));
      li.append(favicon(t.url), name);
      if (sg) {
        const b = el("button", "gbtn");
        b.append(dot(sg.color), document.createTextNode(sg.kind === "new" ? "New: " + sg.name : sg.name));
        b.title = sg.kind === "add" ? "Move to " + sg.name
          : sg.kind === "bring" ? "Bring back " + sg.name + " with this tab"
          : "Make a new group of " + plural(sg.tabs.length, "tab") + " about the same thing";
        b.addEventListener("click", () => accept([sg], sg.kind === "new" ? null : t.tabId));
        const x = el("button", "iconbtn small");
        x.appendChild(icon("i-x"));
        x.title = "Don't suggest this";
        x.setAttribute("aria-label", "Don't suggest " + sg.name + " for " + (t.title || "this tab"));
        x.addEventListener("click", () => dismiss(sg, t.tabId));
        li.append(b, x);
      } else if (gGroups.length) {
        const sel = el("select", "gbtn pick");
        sel.setAttribute("aria-label", "Pick a group for " + (t.title || t.url));
        sel.appendChild(new Option("Pick group", ""));
        gGroups.forEach((g, i) => sel.appendChild(new Option(g.name || "(unnamed group)", String(i))));
        sel.addEventListener("change", () => { const g = gGroups[sel.value]; if (g) addTab(g, t.tabId, "the tab"); });
        li.appendChild(sel);
      }
      list.appendChild(li);
    }
    $("o-all").hidden = !d.suggestions.length;

    const empty = $("o-empty");
    empty.textContent = "";
    const say = (text) => empty.appendChild(el("p", "hint", text));
    if (!d.looseCount) say("Every tab is in a group. Nothing to sort.");
    else if (d.suggestEnabled === false) say("Suggestions are off. You can turn them on in Settings.");
    if (d.inboxEnabled === false) {
      say("Turn on Unsorted to collect every new tab that isn't in a group in one place, at the right end of the tab strip.");
      const b = el("button", "btn small", "Turn on Unsorted");
      b.addEventListener("click", async () => {
        settings = await send({ type: "setSettings", patch: { inboxEnabled: true } });
        $("s-inbox").checked = true;
        status("Unsorted is on. New tabs that aren't in a group will go there.");
        loadHome();
      });
      empty.appendChild(b);
    }
    empty.hidden = !empty.childNodes.length;
  }

  // onlyTabId: move just that tab; null: every tab in the suggestion.
  async function accept(list, onlyTabId) {
    const items = list.map((sg) => ({
      kind: sg.kind, profileId: sg.profileId, groupId: sg.groupId, name: sg.name, color: sg.color,
      tabIds: onlyTabId != null ? [onlyTabId] : sg.tabs.map((t) => t.tabId),
    }));
    const r = await send({ type: "acceptSuggestions", items, windowId });
    if (!r || !r.ok) {
      status((r && r.error) || "Couldn't move those tabs. Try again.", true);
      return refresh();
    }
    done(r.names.length === 1 ? "Moved " + plural(r.moved, "tab") + " to “" + r.names[0] + "”." : "Sorted " + plural(r.moved, "tab") + " into " + r.names.length + " groups.");
    await refresh();
  }

  async function dismiss(sg, tabId) {
    await send({ type: "dismissSuggestion", id: sg.id, profileId: sg.profileId, tabIds: [tabId] });
    status(sg.profileId ? "OK. That tab won't be suggested for “" + sg.name + "” again." : "OK. That suggestion won't come back.");
    loadHome();
  }

  $("o-all").addEventListener("click", () => accept(oData.suggestions, null));

  // ============================================================ RESULTS
  // Group part: ranked tabs in this window, ticked above the minimum match.
  let gItems = [];
  let gSearched = false;
  const overrides = new Map(); // tabId -> ticked, the user's own choices for this query
  let gColor = "blue";
  let gNameTouched = false;
  let gSeq = 0;

  function applyColor() {
    const [bg, ink] = palette()[gColor];
    document.documentElement.style.setProperty("--group", bg);
    document.documentElement.style.setProperty("--group-ink", ink);
    for (const b of $("g-colors").children) {
      b.style.setProperty("--c", palette()[b.dataset.color][0]);
      b.setAttribute("aria-checked", String(b.dataset.color === gColor));
    }
  }
  function buildSwatches() {
    for (const name of COLORS) {
      const b = el("button");
      b.dataset.color = name;
      b.title = cap(name);
      b.setAttribute("role", "radio");
      b.addEventListener("click", () => {
        gColor = name;
        chrome.storage.local.set({ lastColor: name });
        applyColor();
      });
      $("g-colors").appendChild(b);
    }
    dark.addEventListener("change", applyColor);
  }

  function defaultTicked(item) {
    if (item.norm < settings.threshold) return false;
    if (settings.respectManualGroups && item.groupId !== -1 && !item.inInbox) return false; // Unsorted isn't a real group
    return true;
  }
  const isTicked = (item) => (overrides.has(item.tabId) ? overrides.get(item.tabId) : defaultTicked(item));
  const selectedTabIds = () => gItems.filter(isTicked).map((i) => i.tabId);

  // e.g. "In title and address" + "Mentioned 14 times"
  function whereMatched(why) {
    const places = [];
    if (why.title) places.push("title");
    if (why.headings) places.push("headings");
    if (why.meta) places.push("description");
    if (why.url) places.push("address");
    const out = [];
    if (places.length) out.push("In " + (places.length > 1 ? places.slice(0, -1).join(", ") + " and " + places[places.length - 1] : places[0]));
    if (why.body) out.push(why.body === 1 ? "Mentioned once" : "Mentioned " + why.body + " times");
    return out;
  }

  const runPreview = debounce(async () => {
    const query = $("q").value;
    const seq = ++gSeq;
    if (!query.trim()) {
      gItems = [];
      gSearched = false;
      return renderResults();
    }
    const res = await send({ type: "preview", query, windowId });
    if (seq !== gSeq) return; // a newer keystroke won
    gItems = (res && res.items) || [];
    gSearched = true;
    if (!gNameTouched) $("g-name").value = (res && res.label) || "";
    renderResults();
  }, 130);

  // Find part: exact text on the pages, streamed from the worker.
  const fOpts = { caseSensitive: false, wholeWord: false, regex: false };
  const fResults = new Map(); // tabId -> result
  let fOrder = []; // tabIds with text matches, in the order shown
  let fProgress = null;
  let fSeq = 0;
  let port = null;

  function fRank(r) {
    let s = r.count + 5 * r.titleHits + 2 * r.urlHits;
    if (r.windowId === windowId) s *= 1.2;
    return s + (r.lastAccessed || 0) / 1e13;
  }
  function findNotes(r, why) {
    if (r.count) why.appendChild(el("span", "count", plural(r.count, "text match") + (r.capped ? "+" : "")));
    if (r.source === "cache") why.appendChild(el("span", "note", "Asleep, text saved " + ago(r.cachedAt)));
    if (r.source === "title-url") why.appendChild(el("span", "note", r.reason === "can't read page" ? "Can't read this page" : "Not loaded, title and address only"));
    if (r.windowId !== windowId) why.appendChild(el("span", "note", "Other window"));
  }
  function appendSnips(li, r) {
    if (!r) return;
    for (const sn of r.snippets || []) {
      const b = el("button", "snip");
      b.append(document.createTextNode(sn.before), el("mark", "", sn.match), document.createTextNode(sn.after));
      b.title = "Go to this match";
      b.addEventListener("click", () => revealMatch(r.tabId, sn.index));
      li.appendChild(b);
    }
    const more = r.count - (r.snippets ? r.snippets.length : 0);
    if (more > 0) {
      const m = el("button", "more", "Show " + (r.capped ? "the rest" : more + " more") + " on the page");
      m.addEventListener("click", () => revealMatch(r.tabId, r.snippets.length));
      li.appendChild(m);
    }
  }

  function itemRow(it) {
    const fr = fResults.get(it.tabId);
    if (fr) fOrder.push(it.tabId);
    const ticked = isTicked(it);
    const li = el("li", "hit " + (ticked ? "on" : "off"));
    const row = el("div", "row");
    const cb = el("input");
    cb.type = "checkbox";
    cb.checked = ticked;
    cb.setAttribute("aria-label", "Include " + (it.title || it.url));
    const toggle = (v) => { overrides.set(it.tabId, v); renderResults(); };
    cb.addEventListener("click", (e) => e.stopPropagation());
    cb.addEventListener("change", () => toggle(cb.checked));
    row.addEventListener("click", () => toggle(!cb.checked));

    const name = el("div", "name");
    name.appendChild(el("div", "title", it.title || it.url));
    const why = el("div", "why");
    why.appendChild(el("span", "host", host(it.url)));
    for (const w of whereMatched(it.why)) why.appendChild(el("span", "", w));
    if (fr) findNotes(fr, why);
    if (it.groupTitle) {
      const g = el("span", "ingroup");
      g.append(dot(it.groupColor), document.createTextNode("In " + it.groupTitle));
      why.appendChild(g);
    }
    if (it.total > 1 && it.matched < it.total) why.appendChild(el("span", "note", "Has " + it.matched + " of " + it.total + " words"));
    if (it.partial) why.appendChild(el("span", "note", it.discarded ? "Asleep, only title and address checked" : "Only title and address checked"));
    else if (it.opener) why.appendChild(el("span", "note", "Opened from a match"));
    name.appendChild(why);
    const score = el("span", "score", String(it.norm));
    score.title = "Match " + it.norm + " of 100";
    row.append(cb, favicon(it.url), name, score);
    li.appendChild(row);
    appendSnips(li, fr);
    return li;
  }

  // a tab with the text but no ranking (another window, or regex matches)
  function findOnlyRow(r) {
    fOrder.push(r.tabId);
    const li = el("li", "hit textonly");
    const row = el("div", "row");
    row.title = "Go to this tab";
    row.addEventListener("click", () => revealMatch(r.tabId, 0));
    const name = el("div", "name");
    name.appendChild(el("div", "title", r.title || r.url));
    const why = el("div", "why");
    why.appendChild(el("span", "host", host(r.url)));
    if (r.titleHits && r.urlHits) why.appendChild(el("span", "", "In title and address"));
    else if (r.titleHits) why.appendChild(el("span", "", "In title"));
    else if (r.urlHits) why.appendChild(el("span", "", "In address"));
    findNotes(r, why);
    name.appendChild(why);
    row.append(el("span"), favicon(r.url), name, el("span"));
    li.appendChild(row);
    appendSnips(li, r);
    return li;
  }

  function divider(text, action) {
    const li = el("li", "divider");
    li.appendChild(el("span", "", text));
    if (action) li.appendChild(action);
    return li;
  }

  function renderResults() {
    const list = $("g-list");
    list.textContent = "";
    fOrder = [];
    const strong = gItems.filter((i) => i.norm >= settings.threshold);
    const weak = gItems.filter((i) => i.norm < settings.threshold);
    for (const it of strong) list.appendChild(itemRow(it));
    if (weak.length) {
      let tick = null;
      if (weak.some((i) => !isTicked(i))) {
        tick = el("button", "textbtn", "Tick all");
        tick.addEventListener("click", () => { weak.forEach((i) => overrides.set(i.tabId, true)); renderResults(); });
      }
      list.appendChild(divider(strong.length ? "Weaker matches" : "Only weak matches", tick));
      for (const it of weak) list.appendChild(itemRow(it));
    }
    const ranked = new Set(gItems.map((i) => i.tabId));
    const extra = [...fResults.values()].filter((r) => !ranked.has(r.tabId)).sort((a, b) => fRank(b) - fRank(a));
    if (extra.length) {
      list.appendChild(divider("Other tabs with the text"));
      for (const r of extra) list.appendChild(findOnlyRow(r));
    }

    const parts = [];
    if (gItems.length) parts.push(plural(gItems.length, "tab") + " about it");
    else if (gSearched) parts.push("No tabs in this window are about it");
    if (fProgress && !fProgress.done) parts.push("searching " + fProgress.searched + " of " + fProgress.total + " tabs");
    else if (fResults.size) {
      const total = [...fResults.values()].reduce((s, r) => s + r.count, 0);
      parts.push((total ? plural(total, "text match") + " in " : "text found in ") + plural(fResults.size, "tab"));
    }
    $("r-summary").textContent = parts.join(" · ");
    $("g-empty").hidden = gItems.length > 0 || fResults.size > 0;

    const n = selectedTabIds().length;
    $("g-go").disabled = n === 0;
    $("g-go").textContent = n ? "Group " + plural(n, "tab") : "Group";
    $("f-copy").disabled = n === 0 && fOrder.length === 0;
  }

  function connect() {
    port = chrome.runtime.connect({ name: "find" });
    port.onMessage.addListener((m) => {
      if (m.id !== fSeq) return;
      if (m.type === "result") fResults.set(m.result.tabId, m.result);
      else if (m.type === "progress") fProgress = { done: false, searched: m.searched, total: m.total };
      else if (m.type === "done") {
        fProgress = { done: true };
        if (m.error) status(m.error, true);
      }
      renderResults();
    });
    port.onDisconnect.addListener(() => { port = null; });
  }

  const runFind = debounce(() => {
    const query = $("q").value;
    fSeq++;
    fResults.clear();
    fProgress = null;
    if ($("status").classList.contains("err")) { $("status").textContent = ""; $("status").classList.remove("err"); }
    if (query.trim().length < 2) return renderResults(); // 1 letter matches nearly every page
    if (!port) connect();
    port.postMessage({ type: "find", id: fSeq, query, opts: Object.assign({}, fOpts), scope: $("f-scope").value, windowId });
    chrome.storage.local.set({ lastFind: { query, opts: fOpts } });
  }, 300);

  async function revealMatch(tabId, index) {
    const r = await send({ type: "reveal", tabId, index, query: $("q").value, opts: Object.assign({}, fOpts), order: fOrder });
    if (r && !r.ok) status(r.error || "Couldn't open that match.", true);
    else if (r && r.note) status(r.note);
  }

  function search() {
    overrides.clear();
    showQueryView();
    runPreview();
    runFind();
  }
  $("q").addEventListener("input", search);
  $("q").addEventListener("keydown", (e) => {
    if (e.key !== "Enter") return;
    if (selectedTabIds().length) doGroup();
    else if (fOrder.length) revealMatch(fOrder[0], 0);
  });
  for (const [id, key] of [["f-case", "caseSensitive"], ["f-word", "wholeWord"], ["f-regex", "regex"]]) {
    $(id).addEventListener("click", (e) => {
      e.preventDefault(); // the buttons sit inside the field's <label>
      fOpts[key] = !fOpts[key];
      $(id).setAttribute("aria-pressed", String(fOpts[key]));
      runFind();
      $("q").focus();
    });
  }
  $("f-scope").addEventListener("change", () => {
    send({ type: "setSettings", patch: { findScope: $("f-scope").value } });
    runFind();
  });
  $("g-name").addEventListener("input", () => { gNameTouched = !!$("g-name").value; });
  $("g-name").addEventListener("keydown", (e) => { if (e.key === "Enter" && selectedTabIds().length) doGroup(); });

  async function doGroup() {
    const tabIds = selectedTabIds();
    if (!tabIds.length) return;
    const q = $("q").value.trim();
    const title = $("g-name").value.trim() || q;
    const r = await send({ type: "group", tabIds, title, color: gColor, windowId, query: q });
    if (!r || !r.ok) return status((r && r.error) || "Couldn't group these tabs. Try again.", true);
    let msg = r.created ? "Grouped " + plural(r.count, "tab") + " as “" + title + "”." : "Added " + plural(r.count, "tab") + " to “" + title + "”.";
    if (r.skipped) msg += " " + r.skipped + " in other windows were left out.";
    done(msg);
    overrides.clear();
    gNameTouched = false;
    refresh();
  }
  $("g-go").addEventListener("click", doGroup);

  $("f-copy").addEventListener("click", async () => {
    const q = $("q").value.trim();
    const byId = new Map(gItems.map((i) => [i.tabId, i]));
    const ids = selectedTabIds().length ? selectedTabIds() : fOrder;
    const lines = ["Tabs about “" + q + "”", ""];
    for (const id of ids) {
      const it = byId.get(id) || fResults.get(id);
      const fr = fResults.get(id);
      lines.push("- [" + (it.title || it.url).replace(/[\[\]]/g, "") + "](" + it.url + ")" + (fr && fr.count ? ": " + plural(fr.count, "match") : ""));
      const s = fr && fr.snippets && fr.snippets[0];
      if (s) lines.push("  > " + (s.before + s.match + s.after).trim());
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      status("Copied " + plural(ids.length, "link") + " as Markdown.");
    } catch (e) {
      status("Chrome blocked the clipboard. Click copy again.", true);
    }
  });

  // ============================================================ GROUP DETAILS
  let dId = null; // profile id shown
  let dRules = [];
  let dMore = null; // suggestion of loose tabs for this group
  let dFrom = "home";

  async function openDetails(id) {
    if (view !== "group") dFrom = view;
    dId = id;
    const p = ((await send({ type: "profiles" })) || []).find((x) => x.id === id);
    if (!p) {
      back();
      return status("That group has been forgotten.", true);
    }
    show("group");
    dRules = p.rules;
    label(p.name, p.color, $("d-label"));
    $("d-sites").textContent = p.sites.length ? "Learned from: " + p.sites.join(", ") : "";
    $("d-sites").hidden = !p.sites.length;
    $("d-auto").checked = p.autoFile;
    $("d-auto").disabled = !p.rules.length;
    $("d-auto-row").title = p.rules.length ? "" : "Add a rule first";
    const g = gGroups.find((x) => x.open && x.profileId === id);
    $("d-count").textContent = g ? plural(g.count, "tab") + " · open" : "Closed";
    for (const b of $("d-colors").children) {
      b.style.setProperty("--c", palette()[b.dataset.color][0]);
      b.setAttribute("aria-checked", String(b.dataset.color === p.color));
    }

    const rules = $("d-rules");
    for (const c of [...rules.querySelectorAll(".chip")]) c.remove();
    for (const r of p.rules) {
      const chip = el("span", "chip rule", r);
      const x = el("button", "chipx");
      x.appendChild(icon("i-x"));
      x.setAttribute("aria-label", "Remove rule " + r);
      x.addEventListener("click", () => saveRules(dRules.filter((y) => y !== r)));
      chip.appendChild(x);
      rules.insertBefore(chip, $("d-rule"));
    }

    const ul = $("d-tabs");
    ul.textContent = "";
    $("d-tabs-wrap").hidden = !g;
    if (g) {
      for (const t of await chrome.tabs.query({ groupId: g.groupId })) {
        const li = el("li", "loose link");
        const name = el("div", "name");
        name.appendChild(el("div", "title", t.title || t.url));
        li.title = "Go to this tab";
        li.addEventListener("click", () => chrome.tabs.update(t.id, { active: true }));
        const x = el("button", "iconbtn small");
        x.appendChild(icon("i-x"));
        x.title = "Take out of the group";
        x.setAttribute("aria-label", "Take " + (t.title || "this tab") + " out of the group");
        x.addEventListener("click", async (e) => {
          e.stopPropagation();
          const r = await send({ type: "ungroup", tabId: t.id });
          if (!r || !r.ok) status((r && r.error) || "Couldn't take that tab out.", true);
          else done("Took “" + (t.title || "the tab") + "” out of “" + r.group + "”.");
          await loadHome();
          openDetails(id);
        });
        li.append(favicon(t.url), name, x);
        ul.appendChild(li);
      }
    }

    dMore = oData.suggestions.find((s) => s.profileId === id) || null;
    $("d-more").hidden = !dMore;
    if (dMore) $("d-more").textContent = (dMore.tabs.length === 1 ? "1 more tab matches" : dMore.tabs.length + " more tabs match") + " · Add";
  }

  async function saveRules(rules) {
    const r = await send({ type: "setRules", id: dId, rules });
    if (!r || !r.ok) return status((r && r.error) || "Couldn't save the rules.", true);
    status(r.rules.length ? "Rules saved." : "No rules left. TabLens still suggests by sites and words.");
    await loadHome();
    openDetails(dId);
  }

  function back() {
    if (dFrom === "settings") openSettings();
    else showQueryView();
  }

  for (const c of COLORS) {
    const b = el("button");
    b.dataset.color = c;
    b.title = cap(c);
    b.setAttribute("role", "radio");
    b.addEventListener("click", async () => {
      const r = await send({ type: "recolorProfile", id: dId, color: c });
      if (!r || !r.ok) return status((r && r.error) || "Couldn't change the colour.", true);
      for (const sg of oData.suggestions) if (sg.profileId === dId) sg.color = c; // a colour changes no suggestion, only its dot
      renderSort();
      await loadGroups();
      openDetails(dId);
    });
    $("d-colors").appendChild(b);
  }
  $("d-rule").addEventListener("keydown", (e) => {
    const v = $("d-rule").value.trim();
    if (e.key !== "Enter" || !v) return;
    $("d-rule").value = "";
    saveRules([...dRules, v]);
  });
  $("d-back").addEventListener("click", back);
  $("d-auto").addEventListener("change", async (e) => {
    const on = e.target.checked;
    const r = await send({ type: "setAutoFile", id: dId, on });
    const name = $("d-label").textContent;
    if (!r || !r.ok) return status((r && r.error) || "Couldn't change that.", true);
    status(on ? "New tabs that match a rule now go straight into “" + name + "” while it's open." : "Automatic filing is off for “" + name + "”.");
  });
  $("d-more").addEventListener("click", async () => {
    if (!dMore) return;
    await accept([dMore], null);
    openDetails(dId);
  });
  $("d-forget").addEventListener("click", async () => {
    const name = $("d-label").textContent;
    await send({ type: "forgetProfile", id: dId });
    status("Forgot “" + name + "”. The group itself stays open.");
    await loadHome();
    back();
  });

  // ============================================================ SETTINGS
  async function openSettings() {
    show("settings");
    $("s-back").focus();
    const s = await send({ type: "stats" });
    $("s-stats").textContent = s ? "Text saved for " + plural(s.indexed, "page") : "";
    renderProfiles();
  }

  async function renderProfiles() {
    const list = (await send({ type: "profiles" })) || [];
    const ul = $("s-profiles");
    ul.textContent = "";
    for (const p of list) {
      const li = el("li");
      const b = el("button", "prow");
      b.title = "Colour, rules and tabs of " + p.name;
      const chev = icon("i-back");
      chev.classList.add("chev");
      b.append(label(p.name, p.color), el("span", "meta2", p.rules.length ? plural(p.rules.length, "rule") : ""), chev);
      b.addEventListener("click", () => openDetails(p.id));
      li.appendChild(b);
      ul.appendChild(li);
    }
    $("s-profiles-empty").hidden = list.length > 0;
    $("s-forget-all").hidden = list.length === 0;
  }
  $("s-forget-all").addEventListener("click", async () => { await send({ type: "forgetProfile", id: null }); renderProfiles(); loadHome(); });
  $("s-inbox").addEventListener("change", async (e) => { settings = await send({ type: "setSettings", patch: { inboxEnabled: e.target.checked } }); loadHome(); });
  $("s-suggest").addEventListener("change", async (e) => { settings = await send({ type: "setSettings", patch: { suggestEnabled: e.target.checked } }); loadHome(); });
  $("settings-btn").addEventListener("click", () => (view === "settings" ? showQueryView() : openSettings()));
  $("s-back").addEventListener("click", showQueryView);
  $("s-pinned").addEventListener("change", (e) => { settings.skipPinned = e.target.checked; send({ type: "setSettings", patch: { skipPinned: e.target.checked } }); });
  $("s-manual").addEventListener("change", (e) => {
    settings.respectManualGroups = e.target.checked;
    send({ type: "setSettings", patch: { respectManualGroups: e.target.checked } });
    renderResults();
  });
  $("g-threshold").addEventListener("input", () => {
    settings.threshold = Number($("g-threshold").value);
    $("g-threshold-val").textContent = settings.threshold;
    renderResults();
  });
  $("g-threshold").addEventListener("change", () => send({ type: "setSettings", patch: { threshold: settings.threshold } }));
  $("s-clear").addEventListener("click", async () => {
    await send({ type: "clearIndex" });
    $("s-stats").textContent = "Cleared. Pages are read again as you browse.";
  });

  // ============================================================ undo, refresh, start
  async function refresh() {
    if ($("q").value.trim()) runPreview();
    await loadHome();
  }
  async function step(type) {
    const r = await send({ type });
    if (r && r.ok) status((type === "undo" ? "Undid “" : "Redid “") + r.title + "”. " + (r.restored === 1 ? "1 tab moved." : r.restored + " tabs moved."));
    else status((r && r.error) || "Nothing to " + type + ".", true);
    loadHistory();
    await refresh();
    if (view === "group") openDetails(dId);
  }
  $("undo").addEventListener("click", () => step("undo"));
  $("redo").addEventListener("click", () => step("redo"));
  // Cmd/Ctrl+Z undoes, Shift+Cmd/Ctrl+Z (or Ctrl+Y) redoes, unless you're editing text
  document.addEventListener("keydown", (e) => {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k !== "z" && k !== "y") return;
    const t = e.target;
    if (t.matches && t.matches("input[type=text], input[type=search], textarea") && t.value) return;
    e.preventDefault();
    const type = k === "y" || e.shiftKey ? "redo" : "undo";
    if (!$(type).disabled) step(type);
  });

  (async function init() {
    windowId = (await chrome.windows.getCurrent()).id;
    settings = await send({ type: "getSettings" });
    $("g-threshold").value = settings.threshold;
    $("g-threshold-val").textContent = settings.threshold;
    $("f-scope").value = settings.findScope || "all";
    $("s-pinned").checked = settings.skipPinned;
    $("s-manual").checked = settings.respectManualGroups;
    $("s-inbox").checked = !!settings.inboxEnabled;
    $("s-suggest").checked = settings.suggestEnabled !== false;

    const { lastFind, lastColor } = await chrome.storage.local.get(["lastFind", "lastColor"]);
    if (lastColor && LIGHT[lastColor]) gColor = lastColor;
    buildSwatches();
    applyColor();
    if (lastFind) Object.assign(fOpts, lastFind.opts || {});
    $("f-case").setAttribute("aria-pressed", String(fOpts.caseSensitive));
    $("f-word").setAttribute("aria-pressed", String(fOpts.wholeWord));
    $("f-regex").setAttribute("aria-pressed", String(fOpts.regex));

    loadHistory();

    // Alt+Shift+F opens with the last search
    const { openMode } = await chrome.storage.session.get("openMode");
    if (openMode) chrome.storage.session.remove("openMode");
    if (openMode === "find" && lastFind && lastFind.query) {
      $("q").value = lastFind.query;
      $("q").select();
      search();
    } else show("home");
    $("q").focus();
    await loadHome();
  })();
})();
