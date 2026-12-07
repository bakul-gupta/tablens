// TabLens: field-weighted BM25 (BM25F) scorer for keyword grouping.
(function (g) {
  const TL = (g.TL = g.TL || {});

  const FIELD_WEIGHTS = { title: 5, url: 3, meta: 3, headings: 2.5, body: 1 };
  const FIELDS = Object.keys(FIELD_WEIGHTS);
  const K1 = 1.2;
  const B = 0.75;
  const FUZZY_WEIGHT = 0.5;
  const MISSING_CLAUSE_PENALTY = 0.5;
  const OPENER_BONUS = 1.1;

  // true if edit distance between a and b is exactly 1 (insert/delete/substitute)
  // (adjacent transposition also counts as 1, so "cleanpu" still finds "cleanup")
  function editDistanceOne(a, b) {
    if (a === b) return false;
    const la = a.length, lb = b.length;
    if (la === lb) {
      const diff = [];
      for (let k = 0; k < la && diff.length < 3; k++) if (a[k] !== b[k]) diff.push(k);
      if (diff.length === 2 && diff[1] === diff[0] + 1 && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) return true;
    }
    if (Math.abs(la - lb) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < la && j < lb) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (la > lb) i++;
      else if (lb > la) j++;
      else { i++; j++; }
    }
    return edits + (la - i) + (lb - j) === 1;
  }

  function vocab(doc) {
    if (!doc._vocab) {
      const s = new Set();
      for (const f of FIELDS) for (const t in doc.fields[f] || {}) if (t.length >= 4) s.add(t);
      doc._vocab = [...s];
    }
    return doc._vocab;
  }

  function hasTerm(doc, t) {
    for (const f of FIELDS) if (doc.fields[f] && doc.fields[f][t]) return true;
    return false;
  }

  // weighted term frequency + per-field raw counts for "why" chips
  function termFreq(doc, t, why, factor) {
    let tfw = 0;
    for (const f of FIELDS) {
      const n = doc.fields[f] && doc.fields[f][t];
      if (n) {
        tfw += FIELD_WEIGHTS[f] * n * factor;
        why[f] = (why[f] || 0) + n;
      }
    }
    return tfw;
  }

  function siteMatches(host, sites) {
    if (!sites.length) return true;
    host = (host || "").replace(/^www\./, "");
    return sites.some((s) => host === s || host.endsWith("." + s));
  }

  /**
   * @param {ReturnType<TL.parseQuery>} query
   * @param {Array<{id:number, fields:Object, len:number, rawLower:string, host:string, openerId?:number}>} docs
   * @param {{threshold?: number}} [opts]
   * @returns {Array<{id:number, score:number, norm:number, why:Object, matched:number, total:number}>}
   *          sorted by score, only docs with score > 0
   */
  function scoreDocs(query, docs, opts) {
    opts = opts || {};
    const threshold = opts.threshold == null ? 35 : opts.threshold;
    const N = docs.length || 1;
    const avgLen = docs.reduce((s, d) => s + (d.len || 0), 0) / N || 1;

    const allTerms = new Set();
    for (const c of query.clauses) for (const a of c.alts) for (const t of a.terms) allTerms.add(t);
    const df = {};
    for (const t of allTerms) df[t] = docs.reduce((n, d) => n + (hasTerm(d, t) ? 1 : 0), 0);
    const idf = (t) => Math.log(1 + (N - (df[t] || 0) + 0.5) / ((df[t] || 0) + 0.5));

    const results = [];
    for (const doc of docs) {
      if (!siteMatches(doc.host, query.sites)) continue;
      if (query.excludes.some((t) => hasTerm(doc, t))) continue;

      const why = {};
      const lenNorm = K1 * (1 - B + (B * (doc.len || 0)) / avgLen);
      let total = 0;
      let matched = 0;

      for (const clause of query.clauses) {
        let best = 0, bestWhy = null;
        for (const alt of clause.alts) {
          if (alt.phrase && !(doc.rawLower || "").includes(alt.phrase)) continue;
          let s = 0;
          const altWhy = {};
          let allFound = true;
          for (const t of alt.terms) {
            let tfw = termFreq(doc, t, altWhy, 1);
            if (!tfw && t.length >= 5) {
              for (const v of vocab(doc)) if (editDistanceOne(t, v)) tfw += termFreq(doc, v, altWhy, FUZZY_WEIGHT);
            }
            if (!tfw) { allFound = false; continue; }
            s += (idf(t) * tfw * (K1 + 1)) / (tfw + lenNorm);
          }
          // multi-word alternatives (e.g. "useEffect" -> use + effect) need every word
          if (alt.terms.length > 1 && !allFound && !alt.phrase) s *= 0.5;
          if (s > best) { best = s; bestWhy = altWhy; }
        }
        if (bestWhy) for (const f in bestWhy) why[f] = (why[f] || 0) + bestWhy[f];
        if (best > 0) matched++;
        total += best;
      }

      let score;
      if (query.clauses.length === 0) score = query.sites.length ? 1 : 0;
      else if (matched === 0) score = 0;
      else score = total * Math.pow(MISSING_CLAUSE_PENALTY, query.clauses.length - matched);
      if (score > 0) results.push({ id: doc.id, openerId: doc.openerId, score, why, matched, total: query.clauses.length });
    }

    const normalize = () => {
      const top = Math.max(0, ...results.map((r) => r.score)) || 1;
      for (const r of results) r.norm = Math.round((100 * r.score) / top);
    };
    normalize();

    // research-trail bonus: opened from a tab that is itself a strong match
    const byId = new Map(results.map((r) => [r.id, r]));
    let bonus = false;
    for (const r of results) {
      const parent = r.openerId != null && byId.get(r.openerId);
      if (parent && parent.norm >= threshold) { r.score *= OPENER_BONUS; r.opener = true; bonus = true; }
    }
    if (bonus) normalize();

    results.sort((a, b) => b.score - a.score);
    return results;
  }

  Object.assign(TL, { FIELD_WEIGHTS, FIELDS, scoreDocs, editDistanceOne });
})(typeof globalThis !== "undefined" ? globalThis : self);
