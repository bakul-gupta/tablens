// TabLens: background service worker (MV3, classic script).
// Responsibilities: index page text, score tabs for a keyword, create/undo groups,
// coordinate Find across tabs and reveal matches. Holds no state that matters
// in memory: anything that must survive the worker sleeping goes to storage.
importScripts("lib/stem.js", "lib/tokenize.js", "lib/query.js", "lib/bm25f.js", "lib/match.js", "lib/store.js", "lib/suggest.js");

const TL = self.TL;

const DEFAULT_SETTINGS = {
  threshold: 35,
  skipPinned: true,
  respectManualGroups: true,
  findScope: "all",
  inboxEnabled: false, // Phase 2: send new loose tabs to an "Unsorted" group
  inboxName: "Unsorted",
  suggestEnabled: true, // Phase 2: remember groups and suggest where loose tabs go
  synonyms: {
    js: ["javascript"],
    ts: ["typescript"],
    py: ["python"],
    ml: ["machine learning"],
    ai: ["artificial intelligence"],
    k8s: ["kubernetes"],
    db: ["database"],
  },
};
const PURGE_AGE_MS = 7 * 24 * 3600 * 1000;
const EXTRACT_CONCURRENCY = 4;
const FIND_CONCURRENCY = 6;
const HIGHLIGHT_CSS =
  "::highlight(tablens-all){background-color:#ffff00;color:#000}" +
  "::highlight(tablens-active){background-color:#ff9632;color:#000}"; // Chrome's own find colours

// ---------------------------------------------------------------- settings
async function getSettings() {
  const { settings } = await chrome.storage.sync.get("settings");
  return Object.assign({}, DEFAULT_SETTINGS, settings || {});
}
async function setSettings(patch) {
  const s = Object.assign(await getSettings(), patch);
  await chrome.storage.sync.set({ settings: s });
  updateBadge();
  return s;
}

// ---------------------------------------------------------------- helpers
function scriptable(tab) {
  const u = tab.url || tab.pendingUrl || "";
  if (!/^(https?|file):/.test(u)) return false;
  if (/^https:\/\/(chromewebstore\.google\.com|chrome\.google\.com\/webstore)/.test(u)) return false;
  return true;
}
function isLoaded(tab) {
  return !tab.discarded && tab.status === "complete";
}
function withTimeout(p, ms, fallback) {
  return Promise.race([p, new Promise((r) => setTimeout(() => r(fallback), ms))]);
}
async function pool(items, limit, fn) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try { await fn(item); } catch (e) { /* one bad tab never stops the rest */ }
    }
  });
  await Promise.all(workers);
}

// ---------------------------------------------------------------- indexing
async function extractTab(tab) {
  if (!scriptable(tab) || !isLoaded(tab)) return null;
  let res;
  try {
    [res] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, files: ["content/extract.js"] });
  } catch (e) {
    return null; // restricted page, no permission, tab closed…
  }
  const page = res && res.result;
  if (!page || !page.url) return null;
  const rec = {
    url: page.url,
    tabId: tab.id,
    fetchedAt: Date.now(),
    title: page.title,
    lang: page.lang,
    meta: page.meta,
    headings: page.headings,
    text: page.text,
    truncated: page.truncated,
    fields: {
      meta: TL.countTerms(TL.terms(page.meta)),
      headings: TL.countTerms(TL.terms(page.headings)),
      body: TL.countTerms(TL.terms(page.text)),
    },
  };
  await TL.store.put(rec);
  return rec;
}

const pendingTimers = new Map();
const extractQueue = [];
let extractRunning = 0;

function scheduleExtract(tabId, delay) {
  clearTimeout(pendingTimers.get(tabId));
  pendingTimers.set(
    tabId,
    setTimeout(() => {
      pendingTimers.delete(tabId);
      if (!extractQueue.includes(tabId)) extractQueue.push(tabId);
      drainQueue();
    }, delay)
  );
}
async function drainQueue() {
  while (extractRunning < EXTRACT_CONCURRENCY && extractQueue.length) {
    const tabId = extractQueue.shift();
    extractRunning++;
    chrome.tabs
      .get(tabId)
      .then((tab) => extractTab(tab))
      .catch(() => null)
      .finally(() => { extractRunning--; drainQueue(); });
  }
}

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.status === "complete") { scheduleExtract(tabId, 400); maybeFile(tab); }
  else if (info.url && tab.status === "complete") scheduleExtract(tabId, 1500); // SPA navigation
  if ("groupId" in info) { scheduleSnapshot(info.groupId); updateBadge(); }
});

async function indexAllOpenTabs() {
  const tabs = await chrome.tabs.query({});
  tabs.filter((t) => scriptable(t) && isLoaded(t)).forEach((t, i) => scheduleExtract(t.id, 200 + i * 50));
}
chrome.runtime.onInstalled.addListener(indexAllOpenTabs);
chrome.runtime.onStartup.addListener(indexAllOpenTabs);

// Chrome often stays open for weeks, so old page text is purged whenever the
// worker wakes (it sleeps after 30 s idle), at most once a day.
async function purgeDaily() {
  const { purgedAt = 0 } = await chrome.storage.local.get("purgedAt");
  if (Date.now() - purgedAt < 24 * 3600 * 1000) return;
  await chrome.storage.local.set({ purgedAt: Date.now() });
  await TL.store.purge((await chrome.tabs.query({})).map((t) => t.url), PURGE_AGE_MS);
}
purgeDaily().catch(() => {});

// ---------------------------------------------------------------- scoring docs
// Body/meta/heading term counts are precomputed at index time, so building docs
// per keystroke is only a few IndexedDB reads plus title/URL tokenizing.

async function buildDocs(tabs) {
  const recs = await TL.store.getMany(tabs.map((t) => t.url));
  // index loaded tabs we haven't seen yet (first run, or tab loaded before install)
  const missing = tabs.filter((t) => !recs[t.url] && scriptable(t) && isLoaded(t));
  await Promise.all(
    missing.map(async (t) => {
      const r = await withTimeout(extractTab(t), 1500, null);
      if (r) recs[t.url] = r;
    })
  );
  return tabs.map((tab) => {
    const rec = recs[tab.url] || null;
    const titleTf = TL.countTerms(TL.terms(tab.title));
    const urlTf = TL.countTerms(TL.urlTerms(tab.url));
    const fields = {
      title: titleTf,
      url: urlTf,
      meta: rec ? rec.fields.meta : {},
      headings: rec ? rec.fields.headings : {},
      body: rec ? rec.fields.body : {},
    };
    let len = 0;
    for (const f of TL.FIELDS) for (const k in fields[f]) len += fields[f][k];
    let host = "";
    try { host = new URL(tab.url).hostname; } catch (e) {}
    let raw = null;
    return {
      id: tab.id,
      openerId: tab.openerTabId,
      fields,
      len,
      host,
      hasContent: !!rec,
      get rawLower() {
        if (raw === null) raw = [tab.title, tab.url, rec && rec.meta, rec && rec.headings, rec && rec.text].filter(Boolean).join(" \n").toLowerCase().replace(/\s+/g, " ");
        return raw;
      },
    };
  });
}

async function preview({ query, windowId }) {
  const settings = await getSettings();
  let tabs = await chrome.tabs.query({ windowId });
  if (settings.skipPinned) tabs = tabs.filter((t) => !t.pinned);
  const q = TL.parseQuery(query, settings.synonyms);
  if (q.empty) return { items: [], label: "" };
  const docs = await buildDocs(tabs);
  const scored = TL.scoreDocs(q, docs, { threshold: settings.threshold });
  const groups = await chrome.tabGroups.query({ windowId });
  const groupById = new Map(groups.map((g) => [g.id, g]));
  const tabById = new Map(tabs.map((t) => [t.id, t]));
  const docById = new Map(docs.map((d) => [d.id, d]));
  const items = scored.map((r) => {
    const t = tabById.get(r.id);
    const g = groupById.get(t.groupId);
    return {
      tabId: t.id,
      title: t.title,
      url: t.url,
      norm: r.norm,
      why: r.why,
      matched: r.matched,
      total: r.total,
      opener: !!r.opener,
      partial: !docById.get(r.id).hasContent,
      discarded: !!t.discarded,
      groupId: t.groupId,
      groupTitle: g ? g.title || "(unnamed group)" : null,
      groupColor: g ? g.color : null,
      inInbox: !!g && isInbox(g, settings),
    };
  });
  return { items, label: q.label };
}

// ---------------------------------------------------------------- grouping + undo
// Tabs that still exist, are in this window and aren't pinned.
async function liveTabs(tabIds, windowId) {
  const tabs = await Promise.all(tabIds.map((id) => chrome.tabs.get(id).catch(() => null)));
  return tabs.filter((t) => t && t.windowId === windowId && !t.pinned);
}

// Where each tab was before a move, including its group's name, so Undo can
// rebuild a group that disappeared because all its tabs were moved out.
async function prevOf(tabs) {
  const groups = new Map();
  for (const t of tabs) if (t.groupId !== -1 && !groups.has(t.groupId)) groups.set(t.groupId, await chrome.tabGroups.get(t.groupId).catch(() => null));
  return tabs.map((t) => {
    const g = groups.get(t.groupId);
    return { tabId: t.id, groupId: t.groupId, index: t.index, groupTitle: g ? g.title : "", groupColor: g ? g.color : "" };
  });
}

// Put tabs in one group: the given group id, else a same-named group in the window, else a new one.
async function moveIntoGroup(tabs, { groupId, title, color, windowId }) {
  const name = (title || "").trim() || "TabLens";
  let target = groupId != null ? await chrome.tabGroups.get(groupId).catch(() => null) : null;
  if (target && target.windowId !== windowId) target = null;
  const byId = !!target;
  if (!target) target = (await chrome.tabGroups.query({ windowId })).find((g) => (g.title || "").trim().toLowerCase() === name.toLowerCase());
  const ids = tabs.map((t) => t.id);
  if (target) {
    const gid = await chrome.tabs.group({ groupId: target.id, tabIds: ids });
    if (!byId && color && color !== target.color) await chrome.tabGroups.update(gid, { color });
    return { groupId: gid, created: false, name: target.title || name };
  }
  const gid = await chrome.tabs.group({ tabIds: ids, createProperties: { windowId } });
  await chrome.tabGroups.update(gid, { title: name, color: color || "blue", collapsed: false });
  return { groupId: gid, created: true, name };
}

// Undo/redo history: the last 5 moves, each stored as where its tabs were before.
// Undoing a move records where the tabs are now, so Redo can put them back.
const HISTORY = 5;
const historyQueue = (() => {
  let chain = Promise.resolve();
  return (fn) => (chain = chain.then(fn, fn));
})();
async function getHistory() {
  const { history } = await chrome.storage.session.get("history");
  return history || { undo: [], redo: [] };
}
function saveUndo(prev, title) {
  return historyQueue(async () => {
    const h = await getHistory();
    h.undo = [...h.undo, { at: Date.now(), title, prev }].slice(-HISTORY);
    h.redo = []; // a new move starts a new branch
    await chrome.storage.session.set({ history: h });
    refreshMenus();
  });
}
// from = "undo" or "redo": take its newest entry, restore it, and record the inverse on the other side.
function stepHistory(from) {
  const to = from === "undo" ? "redo" : "undo";
  return historyQueue(async () => {
    const h = await getHistory();
    const e = h[from].pop();
    if (!e) return { ok: false, error: from === "undo" ? "Nothing to undo." : "Nothing to redo." };
    const r = await restore(e.prev);
    if (r.ok) h[to] = [...h[to], { at: Date.now(), title: e.title, prev: r.before }].slice(-HISTORY);
    await chrome.storage.session.set({ history: h });
    refreshMenus();
    return { ok: r.ok, error: r.error, restored: r.restored, title: e.title };
  });
}
async function historyState() {
  const h = await getHistory();
  const last = (list) => (list.length ? list[list.length - 1].title : null);
  return { undo: last(h.undo), redo: last(h.redo), undoCount: h.undo.length, redoCount: h.redo.length };
}

async function groupTabs({ tabIds, groupId, title, color, windowId, query }) {
  const tabs = await liveTabs(tabIds, windowId);
  const skipped = tabIds.length - tabs.length;
  if (!tabs.length) return { ok: false, error: "None of the ticked tabs are in this window.", skipped };
  const prev = await prevOf(tabs);
  const r = await moveIntoGroup(tabs, { groupId, title, color, windowId });
  await saveUndo(prev, r.name);
  await unforget(r.name);
  scheduleSnapshot(r.groupId); // Chrome sends no event if the tabs were already in this group
  if (query && query.trim()) await saveRule(r.name, color, r.groupId, query.trim());
  return { ok: true, groupId: r.groupId, count: tabs.length, skipped, created: r.created };
}

// Put tabs back where a snapshot says they were. Returns where they were just before, for the inverse step.
async function restore(prev) {
  const alive = [];
  const now = [];
  for (const p of prev) {
    const t = await chrome.tabs.get(p.tabId).catch(() => null);
    if (t) { alive.push(p); now.push(t); }
  }
  if (!alive.length) return { ok: false, error: "Those tabs have been closed, so there is nothing to change." };
  const before = await prevOf(now);
  // 1) take everything out, 2) restore original positions, 3) restore original groups
  await chrome.tabs.ungroup(alive.map((p) => p.tabId));
  for (const p of [...alive].sort((a, b) => a.index - b.index)) {
    await chrome.tabs.move(p.tabId, { index: p.index }).catch(() => {});
  }
  const byGroup = new Map();
  for (const p of alive) if (p.groupId !== -1) {
    if (!byGroup.has(p.groupId)) byGroup.set(p.groupId, []);
    byGroup.get(p.groupId).push(p.tabId);
  }
  for (const [gid, ids] of byGroup) {
    const exists = await chrome.tabGroups.get(gid).catch(() => null);
    if (exists) await chrome.tabs.group({ groupId: gid, tabIds: ids }).catch(() => {});
    else {
      // the group vanished when its last tab moved out (e.g. Unsorted after "Sort all"): rebuild it
      const p = alive.find((x) => x.groupId === gid);
      const tabs = await liveTabs(ids, (await chrome.tabs.get(ids[0])).windowId);
      if (p && p.groupTitle && tabs.length) await moveIntoGroup(tabs, { title: p.groupTitle, color: p.groupColor, windowId: tabs[0].windowId }).catch(() => {});
    }
  }
  // moving can drop an ungrouped tab inside a neighbour's group; take it back out
  const loose = alive.filter((p) => p.groupId === -1).map((p) => p.tabId);
  const nowGrouped = [];
  for (const id of loose) {
    const t = await chrome.tabs.get(id).catch(() => null);
    if (t && t.groupId !== -1) nowGrouped.push(id);
  }
  if (nowGrouped.length) await chrome.tabs.ungroup(nowGrouped).catch(() => {});
  return { ok: true, restored: alive.length, before };
}

// ---------------------------------------------------------------- find
async function ensureFindScript(tabId) {
  const [probe] = await chrome.scripting.executeScript({ target: { tabId }, func: () => !!window.__tablens });
  if (!probe || !probe.result) {
    await chrome.scripting.executeScript({ target: { tabId }, files: ["lib/match.js", "content/find.js"] });
  }
}

async function findInTab(tab, query, opts, re) {
  const base = {
    tabId: tab.id,
    windowId: tab.windowId,
    title: tab.title,
    url: tab.url,
    lastAccessed: tab.lastAccessed || 0,
    titleHits: TL.countIn(tab.title || "", re),
    urlHits: TL.countIn(tab.url || "", re),
    count: 0,
    snippets: [],
    capped: false,
    source: "title-url",
    reason: null,
  };
  if (scriptable(tab) && isLoaded(tab)) {
    try {
      await ensureFindScript(tab.id);
      const [res] = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: (q, o) => window.__tablens.scan(q, o),
        args: [query, opts],
      });
      const r = res && res.result;
      if (r && !r.error) return Object.assign(base, { count: r.count, snippets: r.snippets, capped: r.capped, source: "live" });
    } catch (e) {
      base.reason = "can't read page";
    }
  }
  const rec = await TL.store.get(tab.url);
  if (rec && rec.text) {
    const { ranges, capped } = TL.findAll(rec.text, re, TL.MAX_PER_TEXT);
    return Object.assign(base, {
      count: ranges.length,
      capped,
      snippets: ranges.slice(0, 3).map((r, i) => Object.assign({ index: i }, TL.snippet(rec.text, r.start, r.end))),
      source: "cache",
      cachedAt: rec.fetchedAt,
    });
  }
  if (!scriptable(tab)) base.reason = "can't read page";
  else if (!isLoaded(tab)) base.reason = "not loaded yet";
  return base;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== "find") return;
  let current = 0;
  let alive = true;
  port.onDisconnect.addListener(() => { alive = false; });
  port.onMessage.addListener(async (msg) => {
    if (msg.type !== "find") return;
    const id = (current = msg.id);
    const post = (m) => { if (alive && id === current) port.postMessage(Object.assign({ id }, m)); };
    const { re, error } = TL.buildMatcher(msg.query, msg.opts);
    if (!re) return post({ type: "done", error, searched: 0, total: 0, matchedTabs: 0 });
    const tabs = await chrome.tabs.query(msg.scope === "window" ? { windowId: msg.windowId } : {});
    let searched = 0, matchedTabs = 0;
    await pool(tabs, FIND_CONCURRENCY, async (tab) => {
      if (id !== current || !alive) return;
      const r = await withTimeout(findInTab(tab, msg.query, msg.opts, re), 3000, null);
      searched++;
      if (r && r.count + r.titleHits + r.urlHits > 0) { matchedTabs++; post({ type: "result", result: r }); }
      post({ type: "progress", searched, total: tabs.length });
    });
    post({ type: "done", searched, total: tabs.length, matchedTabs });
  });
});

function waitForComplete(tabId, ms) {
  return new Promise((resolve) => {
    const done = (ok) => { chrome.tabs.onUpdated.removeListener(l); clearTimeout(t); resolve(ok); };
    const l = (id, info) => { if (id === tabId && info.status === "complete") done(true); };
    const t = setTimeout(() => done(false), ms);
    chrome.tabs.onUpdated.addListener(l);
    chrome.tabs.get(tabId).then((tab) => { if (tab.status === "complete" && !tab.discarded) done(true); }).catch(() => done(false));
  });
}

async function reveal({ tabId, index, query, opts, order }) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) return { ok: false, error: "That tab was closed. Search again to refresh the list." };
  if (order) await chrome.storage.session.set({ lastFind: { query, opts, order } });
  await chrome.windows.update(tab.windowId, { focused: true });
  await chrome.tabs.update(tabId, { active: true });
  if (!scriptable(tab)) return { ok: true, count: 0, note: "Chrome doesn't let extensions read this page, so it matched on title or address only." };
  if (tab.discarded || tab.status !== "complete") await waitForComplete(tabId, 15000); // activating reloads sleeping tabs
  try {
    await chrome.scripting.insertCSS({ target: { tabId }, css: HIGHLIGHT_CSS });
    await ensureFindScript(tabId);
    const [res] = await chrome.scripting.executeScript({
      target: { tabId },
      func: (q, o, i) => window.__tablens.reveal(q, o, i),
      args: [query, opts, index],
    });
    return Object.assign({ ok: true }, res && res.result);
  } catch (e) {
    return { ok: false, error: "Opened the tab, but Chrome blocked highlighting on this page." };
  }
}

// Called from the in-page bar: move to the next/previous tab in the last result list.
async function stepTab(fromTabId, dir) {
  const { lastFind } = await chrome.storage.session.get("lastFind");
  if (!lastFind || !lastFind.order || !lastFind.order.length) return { ok: false };
  const order = lastFind.order;
  let pos = order.indexOf(fromTabId);
  if (order.length === 1 && pos === 0) return reveal({ tabId: fromTabId, index: dir > 0 ? 0 : -1, query: lastFind.query, opts: lastFind.opts });
  chrome.scripting.executeScript({ target: { tabId: fromTabId }, func: () => window.__tablens && window.__tablens.clear() }).catch(() => {});
  for (let tries = 0; tries < order.length; tries++) {
    pos = (pos + dir + order.length) % order.length;
    const r = await reveal({ tabId: order[pos], index: dir > 0 ? 0 : -1, query: lastFind.query, opts: lastFind.opts });
    if (r.ok && r.count > 0) return r;
  }
  return { ok: false };
}

// ================================================================ Phase 2
function isInbox(group, settings) {
  return (group.title || "").trim().toLowerCase() === settings.inboxName.trim().toLowerCase();
}
const isWebUrl = (u) => /^(https?|file):/.test(u || "");
function debounce(fn, ms) {
  let t;
  return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); };
}
// one-at-a-time queues, so concurrent events never race on the same data
function queue() {
  let chain = Promise.resolve();
  return (fn) => (chain = chain.then(fn, fn).catch(() => {}));
}
const inboxQueue = queue();
const profileQueue = queue();

// ---------------------------------------------------------------- Unsorted inbox
// A new tab is marked "pending" when created and filed once it has loaded a
// real page, so a blank New Tab never jumps while the user types the address.
const RESTORE_GRACE_MS = 20000;

chrome.runtime.onStartup.addListener(() => chrome.storage.session.set({ startedAt: Date.now() }));

chrome.tabs.onCreated.addListener(async (tab) => {
  const s = await getSettings();
  if (tab.pinned || tab.incognito) return;
  if (!s.inboxEnabled && !(await autoFileProfiles(s)).length) return;
  const { startedAt = 0 } = await chrome.storage.session.get("startedAt");
  if (Date.now() - startedAt < RESTORE_GRACE_MS) return; // session restore: Chrome rebuilds groups itself
  const win = await chrome.windows.get(tab.windowId).catch(() => null);
  if (!win || win.type !== "normal") return; // popups, apps, picture-in-picture
  await chrome.storage.session.set({ ["pending:" + tab.id]: Date.now() });
});

chrome.tabs.onRemoved.addListener((tabId) => {
  chrome.storage.session.remove("pending:" + tabId);
  updateBadge();
});

async function maybeFile(tab) {
  const key = "pending:" + tab.id;
  const got = await chrome.storage.session.get(key);
  if (!got[key] || !isWebUrl(tab.url)) return; // not new, or still on the New Tab page
  await chrome.storage.session.remove(key); // only ever filed once: a tab the user moves later is never refiled
  if (tab.groupId !== -1 || tab.pinned) return; // Chrome already grouped it (opened from a grouped tab)
  const s = await getSettings();
  if (!s.inboxEnabled && !(await autoFileProfiles(s)).length) return;
  inboxQueue(() => fileIntoInbox(tab.id, s));
}

async function fileIntoInbox(tabId, s) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.groupId !== -1 || tab.pinned) return;
  if (await tryAutoFile(tab, s)) return updateBadge();
  if (s.inboxEnabled) await intoInbox(tab, s);
}
async function intoInbox(tab, s) {
  const inbox = (await chrome.tabGroups.query({ windowId: tab.windowId })).find((g) => isInbox(g, s));
  let gid;
  if (inbox) gid = await chrome.tabs.group({ groupId: inbox.id, tabIds: [tab.id] });
  else {
    gid = await chrome.tabs.group({ tabIds: [tab.id], createProperties: { windowId: tab.windowId } });
    await chrome.tabGroups.update(gid, { title: s.inboxName, color: "grey" });
  }
  await chrome.tabGroups.move(gid, { index: -1 }).catch(() => {}); // keep it at the right end
  updateBadge();
}

// ---------------------------------------------------------------- automatic filing (v0.3.2)
// A group the user switched to "automatic" takes new tabs that match one of its
// rules straight away, but only while it is open: TabLens never creates a group
// silently. Two undos of an automatic move switch it off again.
const AUTO_FILE_KEEP_MS = 10 * 60 * 1000;
async function autoFileProfiles(s) {
  if (!s.suggestEnabled) return [];
  const { profiles = [] } = await chrome.storage.local.get("profiles");
  return profiles.filter((p) => p.autoFile && p.rules && p.rules.length);
}
async function tryAutoFile(tab, s) {
  const auto = await autoFileProfiles(s);
  if (!auto.length) return false;
  const hit = TL.ruleMatches(await buildDocs([tab]), auto, s.synonyms)[tab.id];
  if (!hit) return false;
  const group = (await chrome.tabGroups.query({ windowId: tab.windowId })).find((g) => nameKey(g.title) === nameKey(hit.p.name));
  if (!group) return false;
  const prev = await prevOf([tab]);
  await chrome.tabs.group({ groupId: group.id, tabIds: [tab.id] });
  await saveUndo(prev, hit.p.name);
  const { autoFiled = [] } = await chrome.storage.session.get("autoFiled");
  const keep = autoFiled.filter((a) => Date.now() - a.at < AUTO_FILE_KEEP_MS && a.tabId !== tab.id);
  await chrome.storage.session.set({ autoFiled: [...keep, { tabId: tab.id, profileId: hit.p.id, group: hit.p.name, rule: hit.rule, at: Date.now() }].slice(-20) });
  return true;
}
async function setAutoFile({ id, on }) {
  return profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    const p = profiles.find((x) => x.id === id);
    if (!p) return { ok: false, error: "That group has been forgotten." };
    p.autoFile = !!on;
    p.autoUndos = 0;
    await chrome.storage.local.set({ profiles });
    return { ok: true };
  });
}
// "Undo" on a tab listed under "Filed automatically": back to Unsorted, and it counts against the rule.
async function undoAutoFile({ tabId }) {
  const s = await getSettings();
  const { autoFiled = [] } = await chrome.storage.session.get("autoFiled");
  const a = autoFiled.find((x) => x.tabId === tabId);
  if (!a) return { ok: false, error: "That tab isn't listed any more." };
  await chrome.storage.session.set({ autoFiled: autoFiled.filter((x) => x !== a) });
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (tab && tab.groupId !== -1) {
    const prev = await prevOf([tab]);
    await chrome.tabs.ungroup(tabId);
    if (s.inboxEnabled) await intoInbox(tab, s);
    await saveUndo(prev, a.group);
  }
  await dismissSuggestion({ profileId: a.profileId, tabIds: [tabId] });
  let turnedOff = false;
  await profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    const p = profiles.find((x) => x.id === a.profileId);
    if (!p) return;
    p.autoUndos = (p.autoUndos || 0) + 1;
    if (p.autoUndos >= 2) { p.autoFile = false; p.autoUndos = 0; turnedOff = true; }
    await chrome.storage.local.set({ profiles });
  });
  return { ok: true, group: a.group, turnedOff };
}

// Badge: how many tabs are waiting in Unsorted, across windows.
const updateBadge = debounce(async () => {
  const s = await getSettings();
  let n = 0;
  if (s.inboxEnabled) {
    for (const g of (await chrome.tabGroups.query({})).filter((g) => isInbox(g, s))) n += (await chrome.tabs.query({ groupId: g.id })).length;
  }
  await chrome.action.setBadgeBackgroundColor({ color: "#5f6368" });
  await chrome.action.setBadgeText({ text: n ? String(n) : "" });
  chrome.contextMenus.update("tl-sort", { title: n ? "Sort Unsorted tabs (" + n + " waiting)" : "Sort Unsorted tabs" }, () => void chrome.runtime.lastError);
}, 600);

// ---------------------------------------------------------------- remembered groups
// Any titled group with 2+ web tabs is summarised a few seconds after it changes.
const snapTimers = new Map();
function scheduleSnapshot(groupId) {
  if (groupId == null || groupId === -1) return;
  clearTimeout(snapTimers.get(groupId));
  snapTimers.set(groupId, setTimeout(() => { snapTimers.delete(groupId); profileQueue(() => snapshotGroup(groupId)); }, 3000));
}
chrome.tabGroups.onCreated.addListener((g) => scheduleSnapshot(g.id));
chrome.tabGroups.onUpdated.addListener((g) => scheduleSnapshot(g.id));

async function vectorsFor(tabs) {
  const all = (await chrome.tabs.query({})).filter((t) => isWebUrl(t.url) && !t.incognito);
  const docs = await buildDocs(all);
  const idf = TL.idfFor(docs);
  const byId = new Map(docs.map((d) => [d.id, d]));
  const vectors = {};
  for (const t of tabs) if (byId.has(t.id)) vectors[t.id] = TL.vectorFor(byId.get(t.id), idf);
  return { vectors, docs: tabs.map((t) => byId.get(t.id)).filter(Boolean) };
}

async function snapshotGroup(groupId) {
  const s = await getSettings();
  if (!s.suggestEnabled) return;
  const g = await chrome.tabGroups.get(groupId).catch(() => null);
  if (!g || !(g.title || "").trim() || isInbox(g, s)) return; // untitled groups can't be brought back by name
  const win = await chrome.windows.get(g.windowId).catch(() => null);
  if (!win || win.incognito) return;
  const members = (await chrome.tabs.query({ groupId })).filter((t) => isWebUrl(t.url));
  if (members.length < 2) return;
  const { forgotten = [] } = await chrome.storage.local.get("forgotten");
  if (forgotten.includes(nameKey(g.title))) return; // the user said Forget: don't learn it back
  const { vectors } = await vectorsFor(members);
  const { profiles = [] } = await chrome.storage.local.get("profiles");
  TL.upsertProfile(profiles, { name: g.title, color: g.color, groupId, snap: TL.snapshot(members, vectors), now: Date.now() });
  await chrome.storage.local.set({ profiles: TL.pruneProfiles(profiles, Date.now()) });
}

// The words a group was made with become a rule for sorting new tabs into it.
const MAX_RULES = 10;
async function saveRule(name, color, groupId, rule) {
  const s = await getSettings();
  if (!s.suggestEnabled || isInbox({ title: name }, s)) return;
  await profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    const key = name.trim().toLowerCase();
    let p = profiles.find((x) => x.name.trim().toLowerCase() === key);
    // new profile with no words yet: the group's snapshot fills them in a few seconds later
    if (!p) p = TL.upsertProfile(profiles, { name, color, groupId, source: "tablens", snap: { terms: {}, domains: {} }, now: Date.now() });
    p.rules = [rule, ...(p.rules || []).filter((x) => x !== rule)].slice(0, MAX_RULES);
    await chrome.storage.local.set({ profiles });
  });
}

// ---------------------------------------------------------------- suggestions
const PALETTE = ["blue", "red", "yellow", "green", "pink", "purple", "cyan", "orange", "grey"];

async function getSuggestions({ windowId }) {
  const s = await getSettings();
  const tabs = await chrome.tabs.query({ windowId });
  const groups = await chrome.tabGroups.query({ windowId });
  const inboxIds = new Set(groups.filter((g) => isInbox(g, s)).map((g) => g.id));
  const loose = tabs.filter((t) => !t.pinned && isWebUrl(t.url) && (t.groupId === -1 || inboxIds.has(t.groupId)));
  const out = {
    inboxEnabled: s.inboxEnabled, suggestEnabled: s.suggestEnabled, looseCount: loose.length, suggestions: [],
    loose: loose.map((t) => ({ tabId: t.id, title: t.title, url: t.url })),
    autoFiled: [],
  };
  const { autoFiled = [] } = await chrome.storage.session.get("autoFiled");
  const tabById = new Map(tabs.map((t) => [t.id, t]));
  out.autoFiled = autoFiled
    .filter((a) => Date.now() - a.at < AUTO_FILE_KEEP_MS && tabById.has(a.tabId) && tabById.get(a.tabId).groupId !== -1)
    .map((a) => ({ tabId: a.tabId, group: a.group, rule: a.rule, title: tabById.get(a.tabId).title, url: tabById.get(a.tabId).url }));
  if (!s.suggestEnabled || !loose.length) return out;

  const { vectors, docs } = await vectorsFor(loose);
  const { profiles = [] } = await chrome.storage.local.get("profiles");
  const { dismissed = [] } = await chrome.storage.session.get("dismissed");
  const openGroups = groups.filter((g) => !inboxIds.has(g.id) && (g.title || "").trim());
  const ruled = profiles.some((p) => p.rules && p.rules.length) ? TL.ruleMatches(docs, profiles, s.synonyms) : null;
  const list = TL.suggest({
    loose, vectors, profiles, openGroups, ruled,
    dismissed: new Set(dismissed),
    surface: TL.surfaceMap(loose.map((t) => t.title)),
    now: Date.now(),
  });
  const used = new Set(groups.map((g) => g.color));
  out.suggestions = list.map((x) => ({
    id: x.id, kind: x.kind, profileId: x.profileId, groupId: x.groupId,
    name: x.name,
    color: x.color || PALETTE.find((c) => !used.has(c) && c !== "grey") || "blue",
    reasons: x.reasons,
    tabs: x.tabs.map((t) => ({ tabId: t.id, title: t.title, url: t.url })),
  }));
  return out;
}

async function acceptSuggestions({ items, windowId }) {
  const prev = [];
  const seen = new Set();
  const names = [];
  const acceptedIds = [];
  let moved = 0;
  for (const it of items) {
    const tabs = (await liveTabs(it.tabIds, windowId)).filter((t) => !seen.has(t.id));
    if (!tabs.length) continue;
    tabs.forEach((t) => seen.add(t.id));
    prev.push(...(await prevOf(tabs)));
    const r = await moveIntoGroup(tabs, { groupId: it.kind === "add" ? it.groupId : null, title: it.name, color: it.color, windowId });
    moved += tabs.length;
    names.push(r.name);
    if (it.profileId) acceptedIds.push(it.profileId);
  }
  if (!prev.length) return { ok: false, error: "Those tabs have moved or closed. The list has been refreshed." };
  await profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    for (const p of profiles) if (acceptedIds.includes(p.id)) p.accepted++;
    await chrome.storage.local.set({ profiles });
  });
  await saveUndo(prev, names.join(", "));
  return { ok: true, moved, names };
}

async function dismissSuggestion({ id, profileId, tabIds }) {
  const { dismissed = [] } = await chrome.storage.session.get("dismissed");
  if (profileId) dismissed.push(...tabIds.map((t) => profileId + ":" + t));
  else dismissed.push(id);
  await chrome.storage.session.set({ dismissed: dismissed.slice(-500) });
  if (profileId) {
    await profileQueue(async () => {
      const { profiles = [] } = await chrome.storage.local.get("profiles");
      const p = profiles.find((x) => x.id === profileId);
      if (p) p.dismissed++;
      await chrome.storage.local.set({ profiles });
    });
  }
  return { ok: true };
}

async function listProfiles() {
  const { profiles = [] } = await chrome.storage.local.get("profiles");
  return profiles
    .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
    .map((p) => ({ id: p.id, name: p.name, color: p.color, autoFile: !!p.autoFile, sites: Object.entries(p.domains).sort((a, b) => b[1] - a[1]).slice(0, 3).map((e) => e[0]), rules: p.rules || [] }));
}
// Every group the current tab can be added to: open in this window first, then
// remembered ones that aren't open (adding to those brings the group back).
async function listGroups({ windowId }) {
  const s = await getSettings();
  const open = (await chrome.tabGroups.query({ windowId })).filter((g) => !isInbox(g, s));
  const key = (name) => (name || "").trim().toLowerCase();
  const profiles = await listProfiles();
  const byName = new Map(profiles.map((p) => [key(p.name), p.id]));
  const counts = {};
  for (const t of await chrome.tabs.query({ windowId })) counts[t.groupId] = (counts[t.groupId] || 0) + 1;
  const openNames = new Set(open.map((g) => key(g.title)));
  return [
    ...open.map((g) => ({ groupId: g.id, name: g.title || "", color: g.color, open: true, count: counts[g.id] || 0, profileId: (g.title && byName.get(key(g.title))) || null })),
    ...profiles.filter((p) => !openNames.has(key(p.name))).map((p) => ({ groupId: null, name: p.name, color: p.color, open: false, count: 0, profileId: p.id })),
  ];
}
// New colour for a remembered group. Open groups with its name change too, or
// their next snapshot would write the old colour back.
async function recolorProfile({ id, color }) {
  if (!PALETTE.includes(color)) return { ok: false, error: "Unknown colour." };
  return profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    const p = profiles.find((x) => x.id === id);
    if (!p) return { ok: false, error: "That group has been forgotten." };
    p.color = color;
    await chrome.storage.local.set({ profiles });
    const key = p.name.trim().toLowerCase();
    for (const g of await chrome.tabGroups.query({})) {
      if ((g.title || "").trim().toLowerCase() === key) await chrome.tabGroups.update(g.id, { color }).catch(() => {});
    }
    return { ok: true };
  });
}
// Rules edited by hand in Settings replace the saved ones.
async function setRules({ id, rules }) {
  const clean = [...new Set((Array.isArray(rules) ? rules : []).map((r) => String(r).trim().slice(0, 200)).filter(Boolean))].slice(0, MAX_RULES);
  return profileQueue(async () => {
    const { profiles = [] } = await chrome.storage.local.get("profiles");
    const p = profiles.find((x) => x.id === id);
    if (!p) return { ok: false, error: "That group has been forgotten." };
    p.rules = clean;
    await chrome.storage.local.set({ profiles });
    return { ok: true, rules: clean };
  });
}
async function forgetProfile({ id }) {
  return profileQueue(async () => {
    const { profiles = [], forgotten = [] } = await chrome.storage.local.get(["profiles", "forgotten"]);
    const gone = profiles.filter((p) => !id || p.id === id).map((p) => nameKey(p.name));
    await chrome.storage.local.set({
      profiles: id ? profiles.filter((p) => p.id !== id) : [],
      forgotten: [...new Set([...gone, ...forgotten])].slice(0, 200),
    });
  }).then(() => ({ ok: true }));
}
const nameKey = (name) => (name || "").trim().toLowerCase();
async function unforget(name) {
  const { forgotten = [] } = await chrome.storage.local.get("forgotten");
  if (forgotten.includes(nameKey(name))) await chrome.storage.local.set({ forgotten: forgotten.filter((k) => k !== nameKey(name)) });
}

// Take one tab out of its group, recorded for Undo like every other move.
async function ungroupTab({ tabId }) {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || tab.groupId === -1) return { ok: false, error: "That tab isn't in a group any more." };
  const prev = await prevOf([tab]);
  await chrome.tabs.ungroup(tabId);
  await saveUndo(prev, prev[0].groupTitle || "the group");
  return { ok: true, group: prev[0].groupTitle };
}

// ---------------------------------------------------------------- messages + commands
const handlers = {
  getSettings: () => getSettings(),
  setSettings: (m) => setSettings(m.patch),
  preview: (m) => preview(m),
  group: (m) => groupTabs(m),
  undo: () => stepHistory("undo"),
  redo: () => stepHistory("redo"),
  history: () => historyState(),
  reveal: (m) => reveal(m),
  "find-step-tab": (m, sender) => (sender.tab ? stepTab(sender.tab.id, m.dir) : { ok: false }),
  stats: async () => ({ indexed: await TL.store.count() }),
  clearIndex: async () => { await TL.store.clear(); return { ok: true }; },
  suggest: (m) => getSuggestions(m),
  acceptSuggestions: (m) => acceptSuggestions(m),
  dismissSuggestion: (m) => dismissSuggestion(m),
  profiles: () => listProfiles(),
  groups: (m) => listGroups(m),
  forgetProfile: (m) => forgetProfile(m),
  recolorProfile: (m) => recolorProfile(m),
  setRules: (m) => setRules(m),
  ungroup: (m) => ungroupTab(m),
  setAutoFile: (m) => setAutoFile(m),
  undoAutoFile: (m) => undoAutoFile(m),
};

// ---------------------------------------------------------------- toolbar icon menu (v0.3.2)
// Right-click the TabLens icon: sort Unsorted, undo or redo, without opening the popup.
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({ id: "tl-sort", title: "Sort Unsorted tabs", contexts: ["action"] });
    chrome.contextMenus.create({ id: "tl-undo", title: "Undo", contexts: ["action"], enabled: false });
    chrome.contextMenus.create({ id: "tl-redo", title: "Redo", contexts: ["action"], enabled: false });
    refreshMenus();
    updateBadge();
  });
});
async function refreshMenus() {
  const h = await historyState();
  const done = () => void chrome.runtime.lastError; // the menu may not exist yet
  chrome.contextMenus.update("tl-undo", { title: h.undo ? "Undo “" + h.undo + "”" : "Undo", enabled: !!h.undo }, done);
  chrome.contextMenus.update("tl-redo", { title: h.redo ? "Redo “" + h.redo + "”" : "Redo", enabled: !!h.redo }, done);
}
async function menuAction(id, windowId) {
  if (id === "tl-undo") return stepHistory("undo");
  if (id === "tl-redo") return stepHistory("redo");
  if (id !== "tl-sort") return null;
  const d = await getSuggestions({ windowId });
  if (!d.suggestions.length) return { ok: false, error: "Nothing to sort." };
  const items = d.suggestions.map((sg) => ({ kind: sg.kind, profileId: sg.profileId, groupId: sg.groupId, name: sg.name, color: sg.color, tabIds: sg.tabs.map((t) => t.tabId) }));
  const r = await acceptSuggestions({ items, windowId });
  updateBadge();
  return r;
}
chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab) menuAction(info.menuItemId, tab.windowId).catch(() => {});
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  const h = handlers[msg && msg.type];
  if (!h) return false;
  Promise.resolve(h(msg, sender))
    .then(sendResponse)
    .catch((e) => sendResponse({ ok: false, error: String((e && e.message) || e) }));
  return true;
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== "open-find") return;
  await chrome.storage.session.set({ openMode: "find" });
  try {
    await chrome.action.openPopup();
  } catch (e) {
    // older Chrome: the flag makes the next popup open on the Find tab
  }
});
