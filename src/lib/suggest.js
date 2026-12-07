// TabLens Phase 2: remembered groups ("profiles") and group suggestions.
// Pure functions only (no chrome.* calls), so they run in the worker and in tests.
(function (g) {
  const TL = (g.TL = g.TL || {});

  const MAX_TERMS = 40;
  const MAX_DOMAINS = 15;
  const MAX_PROFILES = 100;
  const FORGET_AFTER_DAYS = 180;
  const DAY = 24 * 3600 * 1000;

  const SUGGEST = {
    minScore: 0.4,     // a tab must score at least this against a profile
    minMargin: 0.08,   // ...and beat the runner-up by this much
    clusterSim: 0.3,   // leftover tabs this similar form a new group
  };

  // ---------- vectors ----------

  // IDF over every term present in the given docs (any field).
  function idfFor(docs) {
    const df = Object.create(null);
    for (const d of docs) {
      const seen = new Set();
      for (const f of TL.FIELDS) for (const t in d.fields[f] || {}) seen.add(t);
      for (const t of seen) df[t] = (df[t] || 0) + 1;
    }
    const N = docs.length || 1;
    const idf = Object.create(null);
    for (const t in df) idf[t] = Math.log(1 + N / df[t]);
    return idf;
  }

  // Field-weighted, log-scaled TF-IDF vector, L2-normalised. {term: weight}
  function vectorFor(doc, idf) {
    const tfw = Object.create(null);
    for (const f of TL.FIELDS) {
      const w = TL.FIELD_WEIGHTS[f];
      for (const t in doc.fields[f] || {}) tfw[t] = (tfw[t] || 0) + w * doc.fields[f][t];
    }
    const v = Object.create(null);
    for (const t in tfw) v[t] = (1 + Math.log(tfw[t])) * (idf[t] || 1);
    return normalize(v);
  }

  function normalize(v) {
    let n = 0;
    for (const t in v) n += v[t] * v[t];
    n = Math.sqrt(n) || 1;
    const out = Object.create(null);
    for (const t in v) out[t] = v[t] / n;
    return out;
  }

  function cosine(a, b) {
    let s = 0;
    const [small, big] = Object.keys(a).length < Object.keys(b).length ? [a, b] : [b, a];
    for (const t in small) if (big[t]) s += small[t] * big[t];
    return s;
  }

  function top(obj, n) {
    const out = Object.create(null);
    Object.entries(obj).sort((x, y) => y[1] - x[1]).slice(0, n).forEach(([k, v]) => (out[k] = v));
    return out;
  }

  function hostOf(url) {
    try { return new URL(url).hostname.replace(/^www\./, ""); } catch (e) { return ""; }
  }

  // ---------- profiles ----------

  // Summary of one live group: its sites and its most distinctive words.
  function snapshot(tabs, vectors) {
    const sum = Object.create(null);
    const domains = Object.create(null);
    for (const t of tabs) {
      const v = vectors[t.id];
      if (v) for (const k in v) sum[k] = (sum[k] || 0) + v[k];
      const h = hostOf(t.url);
      if (h) domains[h] = (domains[h] || 0) + 1;
    }
    return { terms: normalize(top(sum, MAX_TERMS)), domains: top(domains, MAX_DOMAINS), size: tabs.length };
  }

  function blend(oldMap, newMap, oldWeight, cap) {
    const out = Object.create(null);
    const keys = new Set([...Object.keys(oldMap || {}), ...Object.keys(newMap || {})]);
    for (const k of keys) out[k] = ((oldMap && oldMap[k]) || 0) * oldWeight + ((newMap && newMap[k]) || 0) * (1 - oldWeight);
    return top(out, cap);
  }

  /**
   * Fold a snapshot of live group `groupId` into the profile with the same name.
   * Repeated snapshots of the same live group refine that visit instead of
   * counting as new visits; a new live group with an old name is a new visit.
   */
  function upsertProfile(profiles, { name, color, groupId, source, snap, now }) {
    const key = name.trim().toLowerCase();
    let p = profiles.find((x) => x.name.trim().toLowerCase() === key);
    if (!p) {
      p = {
        id: "p_" + Math.random().toString(36).slice(2, 8),
        name: name.trim(), color, source, createdAt: now, lastSeenAt: now,
        timesSeen: 0, accepted: 0, dismissed: 0, lastGroupId: null,
        base: null, terms: {}, domains: {},
      };
      profiles.push(p);
    }
    if (p.lastGroupId !== groupId) {
      // a new visit: what we knew so far becomes the base to blend with
      p.base = p.timesSeen ? { terms: p.terms, domains: p.domains, n: p.timesSeen } : null;
      p.timesSeen += 1;
      p.lastGroupId = groupId;
    }
    const w = p.base ? p.base.n / (p.base.n + 1) : 0;
    p.terms = normalize(blend(p.base && p.base.terms, snap.terms, w, MAX_TERMS));
    p.domains = blend(p.base && p.base.domains, snap.domains, w, MAX_DOMAINS);
    p.name = name.trim();
    p.color = color || p.color;
    p.lastSeenAt = now;
    return p;
  }

  // Drop profiles unseen for 180 days; keep at most 100 (most recent first).
  function pruneProfiles(profiles, now) {
    return profiles
      .filter((p) => now - p.lastSeenAt < FORGET_AFTER_DAYS * DAY)
      .sort((a, b) => b.lastSeenAt - a.lastSeenAt)
      .slice(0, MAX_PROFILES);
  }

  // ---------- scoring ----------

  function recency(p, now) {
    const days = (now - p.lastSeenAt) / DAY;
    return Math.max(0.6, 1 - (0.4 * days) / 90);
  }
  function feedback(p) {
    return Math.max(0.5, (1 + p.accepted) / (1 + p.accepted + p.dismissed));
  }
  function domainSim(p, host) {
    const n = p.domains[host];
    if (!n) return 0;
    const total = Object.values(p.domains).reduce((a, b) => a + b, 0) || 1;
    return 0.5 + 0.5 * (n / total);
  }

  function scoreTab(vec, host, p, now) {
    return (0.65 * cosine(vec, p.terms) + 0.35 * domainSim(p, host)) * recency(p, now) * feedback(p);
  }

  // ---------- rules ----------

  /**
   * Tabs that follow a remembered group's own search terms (saved when the
   * group was made from the Group view). A tab follows a rule when every part
   * matches, at least once outside the page text or 3+ times in it, so a word
   * in a page footer isn't enough. First matching profile wins.
   * @returns {Object<number,{p:object, rule:string}>} tabId -> profile and rule
   */
  function ruleMatches(docs, profiles, synonyms) {
    const out = Object.create(null);
    for (const p of profiles) {
      for (const rule of p.rules || []) {
        for (const r of TL.scoreDocs(TL.parseQuery(rule, synonyms), docs)) {
          const w = r.why;
          const strong = r.total === 0 || w.title || w.url || w.meta || w.headings || w.body >= 3;
          if (!out[r.id] && r.matched === r.total && strong) out[r.id] = { p, rule };
        }
      }
    }
    return out;
  }

  // ---------- suggestions ----------

  /**
   * @param {object} a
   * @param {{id,title,url}[]} a.loose      tabs to sort (Unsorted + ungrouped)
   * @param {Object<number,Object>} a.vectors tabId -> vector
   * @param {object[]} a.profiles
   * @param {{id,title,color}[]} a.openGroups groups open in this window (not Unsorted)
   * @param {Set<string>} a.dismissed       "profileId:tabId" and "cluster:ids" keys
   * @param {Object<string,string>} a.surface stem -> readable word
   * @param {Object<number,{p,rule}>} [a.ruled] from ruleMatches; beats similarity
   * @param {number} a.now
   */
  function suggest({ loose, vectors, profiles, openGroups, dismissed, surface, ruled, now }) {
    dismissed = dismissed || new Set();
    surface = surface || {};
    const openByName = new Map(openGroups.map((g) => [(g.title || "").trim().toLowerCase(), g]));
    const byProfile = new Map();
    const leftover = [];
    const add = (p, tab, rule) => {
      if (!byProfile.has(p.id)) byProfile.set(p.id, { p, tabs: [], rules: new Set() });
      const e = byProfile.get(p.id);
      e.tabs.push(tab);
      if (rule) e.rules.add(rule);
    };

    for (const tab of loose) {
      const hit = ruled && ruled[tab.id];
      if (hit && !dismissed.has(hit.p.id + ":" + tab.id)) { add(hit.p, tab, hit.rule); continue; }
      const vec = vectors[tab.id];
      if (!vec) { leftover.push(tab); continue; }
      const host = hostOf(tab.url);
      let best = null, second = 0;
      for (const p of profiles) {
        if (dismissed.has(p.id + ":" + tab.id)) continue;
        const s = scoreTab(vec, host, p, now);
        if (!best || s > best.s) { second = best ? best.s : 0; best = { p, s }; }
        else if (s > second) second = s;
      }
      if (best && best.s >= SUGGEST.minScore && best.s - second >= SUGGEST.minMargin) add(best.p, tab);
      else leftover.push(tab);
    }

    const out = [];
    for (const { p, tabs, rules } of byProfile.values()) {
      const open = openByName.get(p.name.toLowerCase());
      if (!open && tabs.length < 2 && !rules.size) { leftover.push(...tabs); continue; } // a rule is the user's own word: 1 tab is enough
      out.push({
        id: (open ? "add:" : "bring:") + p.id,
        kind: open ? "add" : "bring",
        profileId: p.id,
        name: open ? open.title : p.name,
        color: open ? open.color : p.color,
        groupId: open ? open.id : null,
        lastSeenAt: p.lastSeenAt,
        tabs,
        reasons: [...[...rules].map((r) => "Matches your rule “" + r + "”"), ...reasonsFor(tabs, vectors, p, surface)],
      });
    }

    for (const c of clusters(leftover, vectors)) {
      const key = "cluster:" + c.map((t) => t.id).sort((a, b) => a - b).join(",");
      if (dismissed.has(key)) continue;
      out.push({ id: key, kind: "new", profileId: null, name: nameFor(c, vectors, surface), color: null, groupId: null, tabs: c, reasons: reasonsFor(c, vectors, null, surface) });
    }

    const order = { add: 0, bring: 1, new: 2 };
    out.sort((a, b) => order[a.kind] - order[b.kind] || b.tabs.length - a.tabs.length);
    return out;
  }

  // Single-link clustering: tabs at least clusterSim alike end up together.
  function clusters(tabs, vectors) {
    const parent = tabs.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < tabs.length; i++) {
      for (let j = i + 1; j < tabs.length; j++) {
        const a = vectors[tabs[i].id], b = vectors[tabs[j].id];
        if (a && b && cosine(a, b) >= SUGGEST.clusterSim) parent[find(i)] = find(j);
      }
    }
    const groups = new Map();
    tabs.forEach((t, i) => {
      const r = find(i);
      if (!groups.has(r)) groups.set(r, []);
      groups.get(r).push(t);
    });
    return [...groups.values()].filter((g) => g.length >= 2);
  }

  // Shared terms across the given tabs (and the profile), most important first.
  function sharedTerms(tabs, vectors, p) {
    const score = Object.create(null);
    const seenIn = Object.create(null);
    for (const t of tabs) {
      const v = vectors[t.id] || {};
      for (const k in v) {
        if (p && !p.terms[k]) continue;
        score[k] = (score[k] || 0) + v[k];
        seenIn[k] = (seenIn[k] || 0) + 1;
      }
    }
    const need = p ? 1 : Math.min(2, tabs.length);
    return Object.keys(score).filter((k) => seenIn[k] >= need && !/^\d+$/.test(k)).sort((a, b) => score[b] - score[a]);
  }

  function nameFor(tabs, vectors, surface) {
    const hosts = new Set(tabs.map((t) => hostOf(t.url)));
    const words = sharedTerms(tabs, vectors, null).filter((k) => surface[k]).slice(0, 2).map((k) => surface[k]);
    if (words.length) return words.join(" ");
    if (hosts.size === 1) return [...hosts][0];
    return "New group";
  }

  function reasonsFor(tabs, vectors, p, surface) {
    const reasons = [];
    const hosts = [...new Set(tabs.map((t) => hostOf(t.url)))];
    const sameSites = p ? hosts.filter((h) => p.domains[h]) : hosts.length === 1 ? hosts : [];
    if (sameSites.length) reasons.push((p ? "Same sites as before: " : "Same site: ") + sameSites.slice(0, 3).join(", "));
    const words = sharedTerms(tabs, vectors, p).filter((k) => surface[k]).slice(0, 3).map((k) => surface[k]);
    if (words.length) reasons.push("Shared words: " + words.join(", "));
    return reasons;
  }

  // stem -> the most common readable word that produced it (from titles/headings)
  function surfaceMap(texts) {
    const counts = Object.create(null);
    for (const text of texts) {
      for (const w of TL.words(text)) {
        if (TL.STOPWORDS.has(w) || w.length < 3) continue;
        const s = TL.normalizeWord(w);
        counts[s] = counts[s] || Object.create(null);
        counts[s][w] = (counts[s][w] || 0) + 1;
      }
    }
    const out = Object.create(null);
    for (const s in counts) out[s] = Object.entries(counts[s]).sort((a, b) => b[1] - a[1])[0][0];
    return out;
  }

  Object.assign(TL, { SUGGEST, idfFor, vectorFor, cosine, snapshot, upsertProfile, pruneProfiles, suggest, surfaceMap, hostOf, ruleMatches });
})(typeof globalThis !== "undefined" ? globalThis : self);
