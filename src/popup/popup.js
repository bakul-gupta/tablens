// TabLens popup: Sort (Phase 2), Group tabs, Find in tabs, Settings.
// Page-derived text is always rendered with textContent, never innerHTML.
(() => {
  const $ = (id) => document.getElementById(id);
  const send = (msg) => chrome.runtime.sendMessage(msg);

  // Chrome's own tab-group palette, so the preview matches the real tab strip.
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

  let windowId = null;
  let settings = null;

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
  function status(id, text, err) {
    const s = $(id);
    s.textContent = text || "";
    s.classList.toggle("err", !!err);
  }

  // ------------------------------------------------------------ views
  function setMode(mode) {
    for (const m of ["sort", "group", "find"]) {
      $("tab-" + m).setAttribute("aria-selected", String(m === mode));
      $("panel-" + m).hidden = m !== mode;
    }
    $("panel-settings").hidden = true;
    chrome.storage.local.set({ lastMode: mode });
    if (mode === "group") $("g-query").focus();
    else if (mode === "find") $("f-query").focus();
  }
  const currentMode = () => ["sort", "group", "find"].find((m) => $("tab-" + m).getAttribute("aria-selected") === "true") || "group";
  for (const b of document.querySelectorAll(".tabs button")) b.addEventListener("click", () => { setMode(b.dataset.mode); if (b.dataset.mode === "sort") loadSort(); });

  // ============================================================ GROUP
  let gItems = [];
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
    for (const name of Object.keys(LIGHT)) {
      const b = el("button");
      b.dataset.color = name;
      b.title = name[0].toUpperCase() + name.slice(1);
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

  function renderGroup() {
    const list = $("g-list");
    list.textContent = "";
    for (const it of gItems) {
      const ticked = isTicked(it);
      const li = el("li", "row " + (ticked ? "on" : "off"));
      const cb = el("input");
      cb.type = "checkbox";
      cb.checked = ticked;
      cb.setAttribute("aria-label", "Include " + (it.title || it.url));
      const toggle = (v) => { overrides.set(it.tabId, v); renderGroup(); };
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.addEventListener("change", () => toggle(cb.checked));
      li.addEventListener("click", () => toggle(!cb.checked));

      const name = el("div", "name");
      name.appendChild(el("div", "title", it.title || it.url));
      const why = el("div", "why");
      why.appendChild(el("span", "host", host(it.url)));
      for (const w of whereMatched(it.why)) why.appendChild(el("span", "", w));
      if (it.groupTitle) {
        const g = el("span", "ingroup");
        const dot = el("i");
        dot.style.background = (palette()[it.groupColor] || palette().grey)[0];
        g.append(dot, document.createTextNode("In " + it.groupTitle));
        why.appendChild(g);
      }
      if (it.total > 1 && it.matched < it.total) why.appendChild(el("span", "note", "Has " + it.matched + " of " + it.total + " words"));
      if (it.partial) why.appendChild(el("span", "note", it.discarded ? "Asleep, only title and address checked" : "Only title and address checked"));
      else if (it.opener) why.appendChild(el("span", "note", "Opened from a match"));
      name.appendChild(why);

      const meter = el("div", "meter");
      meter.title = "Match " + it.norm + " of 100";
      meter.appendChild(el("b", "", String(it.norm)));
      const track = el("span");
      const fill = el("i");
      fill.style.width = it.norm + "%";
      track.appendChild(fill);
      meter.appendChild(track);

      li.append(cb, favicon(it.url), name, meter);
      list.appendChild(li);
    }
    $("g-empty").hidden = gItems.length > 0 || !!$("g-query").value.trim();
    updateGroupButton();
  }

  const selectedTabIds = () => gItems.filter(isTicked).map((i) => i.tabId);
  function updateGroupButton() {
    const n = selectedTabIds().length;
    $("g-go").disabled = n === 0;
    $("g-go").textContent = n ? "Group " + plural(n, "tab") : "Group";
  }

  const runPreview = debounce(async () => {
    const query = $("g-query").value;
    const seq = ++gSeq;
    if (!query.trim()) {
      gItems = [];
      $("g-count").textContent = "";
      return renderGroup();
    }
    const res = await send({ type: "preview", query, windowId });
    if (seq !== gSeq) return; // a newer keystroke won
    gItems = (res && res.items) || [];
    if (!gNameTouched) $("g-name").value = (res && res.label) || "";
    $("g-count").textContent = gItems.length
      ? gItems.length + " of " + plural(res.tabCount, "tab") + " match"
      : "No tabs in this window match";
    renderGroup();
  }, 130);

  $("g-query").addEventListener("input", () => { overrides.clear(); runPreview(); });
  $("g-query").addEventListener("keydown", (e) => { if (e.key === "Enter" && !$("g-go").disabled) doGroup(); });
  $("g-name").addEventListener("input", () => { gNameTouched = !!$("g-name").value; });
  $("g-name").addEventListener("keydown", (e) => { if (e.key === "Enter" && !$("g-go").disabled) doGroup(); });
  $("g-threshold").addEventListener("input", () => {
    settings.threshold = Number($("g-threshold").value);
    $("g-threshold-val").textContent = settings.threshold;
    renderGroup();
  });
  $("g-threshold").addEventListener("change", () => send({ type: "setSettings", patch: { threshold: settings.threshold } }));

  async function doGroup() {
    const tabIds = selectedTabIds();
    if (!tabIds.length) return;
    const title = $("g-name").value.trim() || $("g-query").value.trim();
    const r = await send({ type: "group", tabIds, title, color: gColor, windowId, query: $("g-query").value });
    if (!r || !r.ok) return status("g-status", (r && r.error) || "Couldn't group these tabs. Try again.", true);
    let msg = r.created ? "Grouped " + plural(r.count, "tab") + " as “" + title + "”." : "Added " + plural(r.count, "tab") + " to “" + title + "”.";
    if (r.skipped) msg += " " + r.skipped + " in other windows were left out.";
    status("g-status", msg);
    $("g-undo").hidden = false;
    overrides.clear();
    gNameTouched = false;
    loadGroups();
    runPreview();
  }
  $("g-go").addEventListener("click", doGroup);

  // ------------------------------------------------------------ add this tab to a group
  let gGroups = [];
  async function loadGroups() {
    gGroups = (await send({ type: "groups", windowId })) || [];
    const sel = $("g-add-to");
    sel.textContent = "";
    for (const [label, isOpen] of [["Open in this window", true], ["Remembered", false]]) {
      const og = el("optgroup");
      og.label = label;
      gGroups.forEach((g, i) => { if (g.open === isOpen) { const o = el("option", "", g.name || "(unnamed group)"); o.value = i; og.appendChild(o); } });
      if (og.children.length) sel.appendChild(og);
    }
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    $("g-addrow").hidden = !gGroups.length || !tab || tab.pinned;
  }
  $("g-add").addEventListener("click", async () => {
    const g = gGroups[$("g-add-to").value];
    const [tab] = await chrome.tabs.query({ active: true, windowId });
    if (!g || !tab) return;
    const r = await send({ type: "group", tabIds: [tab.id], groupId: g.groupId, title: g.name, color: g.color, windowId });
    if (!r || !r.ok) return status("g-status", (r && r.error) || "Couldn't add this tab. Try again.", true);
    status("g-status", (r.created ? "Brought back “" : "Added this tab to “") + (g.name || "the group") + "”.");
    $("g-undo").hidden = false;
    loadGroups();
    runPreview();
  });

  $("g-undo").addEventListener("click", async () => {
    const r = await send({ type: "undo" });
    if (r && r.ok) status("g-status", "Undone. " + (r.restored === 1 ? "The tab is back where it was." : "The " + r.restored + " tabs are back where they were."));
    else status("g-status", (r && r.error) || "Nothing to undo.", true);
    $("g-undo").hidden = true;
    loadGroups();
    runPreview();
  });

  // ============================================================ FIND
  const fOpts = { caseSensitive: false, wholeWord: false, regex: false };
  const fResults = new Map(); // tabId -> result
  let fOrder = [];
  let fSeq = 0;
  let port = null;

  function fRank(r) {
    let s = r.count + 5 * r.titleHits + 2 * r.urlHits;
    if (r.windowId === windowId) s *= 1.2;
    return s + (r.lastAccessed || 0) / 1e13;
  }

  function renderFind(progress) {
    const list = $("f-list");
    list.textContent = "";
    const results = [...fResults.values()].sort((a, b) => fRank(b) - fRank(a));
    fOrder = results.map((r) => r.tabId);
    let total = 0;
    for (const r of results) {
      total += r.count;
      const li = el("li", "hit");
      const head = el("div", "hit-head");
      head.title = "Go to this tab";
      head.addEventListener("click", () => revealMatch(r.tabId, 0));
      const name = el("div", "name");
      name.appendChild(el("div", "title", r.title || r.url));
      const why = el("div", "why");
      why.appendChild(el("span", "host", host(r.url)));
      if (r.titleHits && r.urlHits) why.appendChild(el("span", "", "In title and address"));
      else if (r.titleHits) why.appendChild(el("span", "", "In title"));
      else if (r.urlHits) why.appendChild(el("span", "", "In address"));
      if (r.source === "cache") why.appendChild(el("span", "note", "Asleep, text saved " + ago(r.cachedAt)));
      if (r.source === "title-url") why.appendChild(el("span", "note", r.reason === "can't read page" ? "Can't read this page" : "Not loaded, title and address only"));
      if (r.windowId !== windowId) why.appendChild(el("span", "note", "Other window"));
      name.appendChild(why);
      const cnt = el("span", "count", r.count ? r.count + (r.capped ? "+" : "") : "");
      if (r.count) cnt.title = plural(r.count, "match") + " on the page";
      head.append(favicon(r.url), name, cnt);
      li.appendChild(head);

      for (const sn of r.snippets || []) {
        const b = el("button", "snip");
        b.append(document.createTextNode(sn.before), el("mark", "", sn.match), document.createTextNode(sn.after));
        b.addEventListener("click", () => revealMatch(r.tabId, sn.index));
        li.appendChild(b);
      }
      const more = r.count - (r.snippets ? r.snippets.length : 0);
      if (more > 0) {
        const m = el("button", "more", "Show " + (r.capped ? "the rest" : more + " more") + " on the page");
        m.addEventListener("click", () => revealMatch(r.tabId, r.snippets.length));
        li.appendChild(m);
      }
      list.appendChild(li);
    }

    const q = $("f-query").value.trim();
    $("f-empty").hidden = !!q;
    let summary = "";
    if (q && results.length) summary = (total ? plural(total, "match") + " in " : "Found in ") + plural(results.length, "tab");
    else if (q && progress && progress.done) summary = "No matches";
    $("f-summary").textContent = summary;

    const inWindow = results.filter((r) => r.windowId === windowId).length;
    $("f-group").disabled = inWindow === 0;
    $("f-group").textContent = inWindow ? "Group " + plural(inWindow, "tab") : "Group these tabs";
    $("f-copy").disabled = results.length === 0;
  }

  function connect() {
    port = chrome.runtime.connect({ name: "find" });
    port.onMessage.addListener((m) => {
      if (m.id !== fSeq) return;
      if (m.type === "result") { fResults.set(m.result.tabId, m.result); renderFind({ done: false }); }
      else if (m.type === "progress") $("f-summary").textContent = "Searching " + m.searched + " of " + m.total + " tabs";
      else if (m.type === "done") {
        if (m.error) status("f-status", m.error, true);
        renderFind({ done: true });
      }
    });
    port.onDisconnect.addListener(() => { port = null; });
  }

  const runFind = debounce(() => {
    const query = $("f-query").value;
    fSeq++;
    fResults.clear();
    status("f-status", "");
    if (!query.trim()) return renderFind();
    if (!port) connect();
    port.postMessage({ type: "find", id: fSeq, query, opts: Object.assign({}, fOpts), scope: $("f-scope").value, windowId });
    chrome.storage.local.set({ lastFind: { query, opts: fOpts } });
  }, 150);

  async function revealMatch(tabId, index) {
    const r = await send({ type: "reveal", tabId, index, query: $("f-query").value, opts: Object.assign({}, fOpts), order: fOrder });
    if (r && !r.ok) status("f-status", r.error || "Couldn't open that match.", true);
    else if (r && r.note) status("f-status", r.note);
  }

  $("f-query").addEventListener("input", runFind);
  $("f-query").addEventListener("keydown", (e) => { if (e.key === "Enter" && fOrder.length) revealMatch(fOrder[0], 0); });
  for (const [id, key] of [["f-case", "caseSensitive"], ["f-word", "wholeWord"], ["f-regex", "regex"]]) {
    $(id).addEventListener("click", () => {
      fOpts[key] = !fOpts[key];
      $(id).setAttribute("aria-pressed", String(fOpts[key]));
      runFind();
      $("f-query").focus();
    });
  }
  $("f-scope").addEventListener("change", () => {
    send({ type: "setSettings", patch: { findScope: $("f-scope").value } });
    runFind();
  });

  $("f-group").addEventListener("click", async () => {
    const tabIds = fOrder.filter((id) => fResults.get(id).windowId === windowId);
    const title = $("f-query").value.trim().slice(0, 40);
    const r = await send({ type: "group", tabIds, title, color: "yellow", windowId });
    if (!r || !r.ok) return status("f-status", (r && r.error) || "Couldn't group these tabs. Try again.", true);
    const other = fOrder.length - tabIds.length;
    status("f-status", "Grouped " + plural(r.count, "tab") + " as “" + title + "”." + (other ? " " + other + " in other windows were left out." : ""));
  });

  $("f-copy").addEventListener("click", async () => {
    const q = $("f-query").value.trim();
    const lines = ["Tabs mentioning “" + q + "”", ""];
    for (const id of fOrder) {
      const r = fResults.get(id);
      const t = (r.title || r.url).replace(/[\[\]]/g, "");
      lines.push("- [" + t + "](" + r.url + ")" + (r.count ? ": " + plural(r.count, "match") : ""));
      const s = r.snippets && r.snippets[0];
      if (s) lines.push("  > " + (s.before + s.match + s.after).trim());
    }
    try {
      await navigator.clipboard.writeText(lines.join("\n"));
      status("f-status", "Copied " + plural(fOrder.length, "link") + " as Markdown.");
    } catch (e) {
      status("f-status", "Chrome blocked the clipboard. Click Copy links again.", true);
    }
  });


  // ============================================================ SORT (Phase 2)
  let oData = null;
  const oUnticked = new Set(); // tabIds the user unticked
  const oNames = new Map(); // suggestion id -> edited name (new groups only)

  function label(name, color) {
    const [bg, ink] = palette()[color] || palette().grey;
    const l = el("span", "label", name);
    l.style.background = bg;
    l.style.color = ink;
    return l;
  }
  function since(ts) {
    const d = Math.floor((Date.now() - ts) / 864e5);
    if (d < 1) return "from earlier today";
    if (d < 2) return "from yesterday";
    if (d < 14) return "from " + d + " days ago";
    if (d < 60) return "from " + Math.round(d / 7) + " weeks ago";
    return "from " + Math.round(d / 30) + " months ago";
  }

  async function loadSort() {
    oData = await send({ type: "suggest", windowId });
    renderSort();
    return oData;
  }

  function payload(sg) {
    const name = sg.kind === "new" ? (oNames.get(sg.id) || "").trim() || sg.name : sg.name;
    return { kind: sg.kind, profileId: sg.profileId, groupId: sg.groupId, name, color: sg.color, tabIds: sg.tabs.filter((t) => !oUnticked.has(t.tabId)).map((t) => t.tabId) };
  }

  function renderSort() {
    const d = oData || { suggestions: [], looseCount: 0 };
    $("sort-badge").textContent = d.looseCount ? String(d.looseCount) : "";
    $("o-count").textContent = d.looseCount ? plural(d.looseCount, "tab") + (d.looseCount === 1 ? " isn't" : " aren't") + " in a group" : "";
    const list = $("o-list");
    list.textContent = "";
    let suggested = 0;
    for (const sg of d.suggestions) {
      suggested += sg.tabs.length;
      const li = el("li", "sugg-item");
      const head = el("div", "sugg-head");
      if (sg.kind === "new") {
        const inp = el("input", "label");
        const [bg, ink] = palette()[sg.color] || palette().blue;
        inp.style.background = bg;
        inp.style.color = ink;
        inp.value = oNames.has(sg.id) ? oNames.get(sg.id) : sg.name;
        inp.maxLength = 40;
        inp.setAttribute("aria-label", "Name for the new group");
        inp.addEventListener("input", () => oNames.set(sg.id, inp.value));
        head.appendChild(inp);
      } else head.appendChild(label(sg.name, sg.color));
      const n = sg.tabs.length;
      const what = sg.kind === "add" ? "is open. " + plural(n, "tab") + (n === 1 ? " belongs" : " belong") + " in it."
        : sg.kind === "bring" ? since(sg.lastSeenAt) + ". " + plural(n, "tab") + (n === 1 ? " looks" : " look") + " like it."
        : "New. " + plural(n, "tab") + " about the same thing.";
      head.appendChild(el("span", "what", what));
      li.appendChild(head);

      const ul = el("ul", "sugg-tabs");
      for (const t of sg.tabs) {
        const row = el("li", "sugg-tab");
        const cb = el("input");
        cb.type = "checkbox";
        cb.checked = !oUnticked.has(t.tabId);
        cb.setAttribute("aria-label", "Include " + (t.title || t.url));
        const set = (v) => { v ? oUnticked.delete(t.tabId) : oUnticked.add(t.tabId); renderSort(); };
        cb.addEventListener("click", (e) => e.stopPropagation());
        cb.addEventListener("change", () => set(cb.checked));
        row.addEventListener("click", () => set(!cb.checked));
        const name = el("div", "t");
        name.append(document.createTextNode(t.title || t.url), el("span", "h", host(t.url)));
        row.append(cb, favicon(t.url), name);
        ul.appendChild(row);
      }
      li.appendChild(ul);
      if (sg.reasons.length) li.appendChild(el("div", "reasons", sg.reasons.join(". ") + "."));

      const actions = el("div", "sugg-actions");
      const no = el("button", "textbtn quiet", "Not these");
      no.addEventListener("click", () => dismiss(sg));
      const ticked = payload(sg).tabIds.length;
      const yes = el("button", "btn small", sg.kind === "add" ? "Add " + ticked : sg.kind === "bring" ? "Bring back" : "Create");
      yes.disabled = ticked === 0;
      yes.addEventListener("click", () => accept([sg]));
      actions.append(no, yes);
      li.appendChild(actions);
      list.appendChild(li);
    }

    // empty states
    const empty = $("o-empty");
    empty.textContent = "";
    const say = (text, cls) => empty.appendChild(el("p", cls || "", text));
    if (!d.suggestions.length) {
      if (d.suggestEnabled === false) say("Suggestions are off. You can turn them on in Settings.");
      else if (!d.looseCount) say("Every tab is in a group. Nothing to sort.");
      else say("Nothing to suggest yet. Give a group a name and 2 or more tabs, and TabLens will recognise similar tabs next time.");
    }
    if (d.inboxEnabled === false) {
      say("Turn on Unsorted to collect every new tab that isn't in a group in one place, at the right end of the tab strip.", "hint");
      const b = el("button", "btn", "Turn on Unsorted");
      b.addEventListener("click", async () => {
        settings = await send({ type: "setSettings", patch: { inboxEnabled: true } });
        $("s-inbox").checked = true;
        status("o-status", "Unsorted is on. New tabs that aren't in a group will go there.");
        loadSort();
      });
      empty.appendChild(b);
    }
    empty.hidden = !empty.childNodes.length;

    const left = d.looseCount - suggested;
    $("o-left").textContent = d.suggestions.length && left > 0 ? plural(left, "tab") + (left === 1 ? " doesn't" : " don't") + " fit anywhere yet." : "";
    $("o-dock").hidden = !d.suggestions.length;
    $("o-all").disabled = !d.suggestions.length;
    $("o-all").textContent = d.suggestions.length > 1 ? "Sort all (" + d.suggestions.length + ")" : "Sort";
  }

  async function accept(list) {
    const items = list.map(payload).filter((i) => i.tabIds.length);
    if (!items.length) return;
    const r = await send({ type: "acceptSuggestions", items, windowId });
    if (!r || !r.ok) {
      status("o-status", (r && r.error) || "Couldn't move those tabs. Try again.", true);
      return loadSort();
    }
    status("o-status", r.names.length === 1 ? "Moved " + plural(r.moved, "tab") + " to “" + r.names[0] + "”." : "Sorted " + plural(r.moved, "tab") + " into " + r.names.length + " groups.");
    $("o-undo").hidden = false;
    oUnticked.clear();
    oNames.clear();
    loadSort();
  }

  async function dismiss(sg) {
    await send({ type: "dismissSuggestion", id: sg.id, profileId: sg.profileId, tabIds: sg.tabs.map((t) => t.tabId) });
    status("o-status", sg.profileId ? "OK. Those tabs won't be suggested for “" + sg.name + "” again." : "OK. That suggestion won't come back for these tabs.");
    loadSort();
  }

  $("o-all").addEventListener("click", () => accept(oData ? oData.suggestions : []));
  $("o-undo").addEventListener("click", async () => {
    const r = await send({ type: "undo" });
    if (r && r.ok) status("o-status", "Undone. " + (r.restored === 1 ? "The tab is back where it was." : "The " + r.restored + " tabs are back where they were."));
    else status("o-status", (r && r.error) || "Nothing to undo.", true);
    $("o-undo").hidden = true;
    loadSort();
  });

  // ============================================================ SETTINGS
  async function openSettings() {
    $("panel-group").hidden = true;
    $("panel-find").hidden = true;
    $("panel-settings").hidden = false;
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
      const meta = el("span", "meta2", "Used " + (p.timesSeen === 1 ? "once" : p.timesSeen + " times") + ", last " + ago(p.lastSeenAt) + (p.sites.length ? ". " + p.sites.join(", ") : ""));
      meta.title = meta.textContent; // the line is cut to fit; hover shows all of it
      const forget = el("button", "textbtn", "Forget");
      forget.addEventListener("click", async () => { await send({ type: "forgetProfile", id: p.id }); renderProfiles(); });
      const pick = el("select");
      pick.setAttribute("aria-label", "Colour of " + p.name);
      for (const c of Object.keys(LIGHT)) {
        const o = el("option", "", c[0].toUpperCase() + c.slice(1));
        o.value = c;
        pick.appendChild(o);
      }
      pick.value = p.color;
      pick.addEventListener("change", async () => {
        const r = await send({ type: "recolorProfile", id: p.id, color: pick.value });
        if (r && r.ok) renderProfiles();
      });
      const rules = el("textarea", "rules");
      rules.value = p.rules.join("\n");
      rules.placeholder = 'Rules, one per line. e.g. "amazon prime"|netflix|youtube';
      rules.spellcheck = false;
      rules.setAttribute("aria-label", "Rules for " + p.name + ", one per line");
      rules.addEventListener("change", async () => {
        const r = await send({ type: "setRules", id: p.id, rules: rules.value.split("\n") });
        if (r && r.ok) rules.value = r.rules.join("\n");
      });
      li.append(label(p.name, p.color), meta, pick, forget, rules);
      ul.appendChild(li);
    }
    $("s-profiles-empty").hidden = list.length > 0;
    $("s-forget-all").hidden = list.length === 0;
  }
  $("s-forget-all").addEventListener("click", async () => { await send({ type: "forgetProfile", id: null }); renderProfiles(); });
  $("s-inbox").addEventListener("change", async (e) => { settings = await send({ type: "setSettings", patch: { inboxEnabled: e.target.checked } }); });
  $("s-suggest").addEventListener("change", async (e) => { settings = await send({ type: "setSettings", patch: { suggestEnabled: e.target.checked } }); });
  $("settings-btn").addEventListener("click", () => ($("panel-settings").hidden ? openSettings() : setMode(currentMode())));
  $("s-back").addEventListener("click", () => setMode(currentMode()));
  $("s-pinned").addEventListener("change", (e) => { settings.skipPinned = e.target.checked; send({ type: "setSettings", patch: { skipPinned: e.target.checked } }); });
  $("s-manual").addEventListener("change", (e) => { settings.respectManualGroups = e.target.checked; send({ type: "setSettings", patch: { respectManualGroups: e.target.checked } }); });
  $("s-clear").addEventListener("click", async () => {
    await send({ type: "clearIndex" });
    $("s-stats").textContent = "Cleared. Pages are read again as you browse.";
  });

  // ============================================================ start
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

    const { lastMode, lastFind, lastColor } = await chrome.storage.local.get(["lastMode", "lastFind", "lastColor"]);
    if (lastColor && LIGHT[lastColor]) gColor = lastColor;
    buildSwatches();
    applyColor();

    const undo = await send({ type: "getUndo" });
    if (undo && Date.now() - undo.at < 5 * 60 * 1000) {
      status("g-status", "Last group: “" + undo.title + "”.");
      $("g-undo").hidden = false;
    }

    const { openMode } = await chrome.storage.session.get("openMode");
    if (openMode) chrome.storage.session.remove("openMode");
    const sortData = await loadSort();
    const mode = openMode || (sortData && sortData.suggestions.length ? "sort" : lastMode || "group");
    if (lastFind && lastFind.query) {
      $("f-query").value = lastFind.query;
      Object.assign(fOpts, lastFind.opts || {});
      $("f-case").setAttribute("aria-pressed", String(fOpts.caseSensitive));
      $("f-word").setAttribute("aria-pressed", String(fOpts.wholeWord));
      $("f-regex").setAttribute("aria-pressed", String(fOpts.regex));
    }
    setMode(mode);
    renderGroup();
    loadGroups();
    if (mode === "find" && $("f-query").value) { $("f-query").select(); runFind(); } else renderFind();
  })();
})();
