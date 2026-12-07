// TabLens: query parser for grouping.
// Syntax: a b (AND), a|b (OR), -a (exclude), "a b" (phrase), site:x (domain filter).
// Phrases can be alternatives too: "amazon prime"|netflix
(function (g) {
  const TL = (g.TL = g.TL || {});

  /**
   * @param {string} input
   * @param {Object<string,string[]>} [synonyms]  e.g. { ml: ["machine learning"] }
   * @returns {{clauses: {alts: {terms: string[], phrase: string|null, label: string}[]}[],
   *            excludes: string[], sites: string[], label: string, empty: boolean}}
   */
  function parseQuery(input, synonyms) {
    const q = { clauses: [], excludes: [], sites: [], label: "", empty: true };
    if (!input || !input.trim()) return q;
    synonyms = synonyms || {};
    const labelParts = [];
    // a token is a run of non-space characters and "quoted phrases"; it is split on | outside quotes
    const re = /(-?)((?:"[^"]*"?|[^\s"])+)/g;
    let m;
    while ((m = re.exec(input))) {
      const tok = m[2];
      if (!m[1] && /^site:/i.test(tok)) {
        const host = tok.slice(5).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
        if (host) q.sites.push(host);
        continue;
      }
      const parts = tok.match(/"[^"]*"?|[^|"]+/g) || [];
      if (m[1]) {
        for (const part of parts) q.excludes.push(...TL.terms(part));
        continue;
      }
      const alts = [];
      for (const raw of parts) {
        const quoted = raw[0] === '"';
        const part = raw.replace(/"/g, "").trim();
        const t = TL.terms(part);
        if (t.length) alts.push({ terms: t, phrase: quoted ? part.toLowerCase().replace(/\s+/g, " ") : null, label: part });
        if (quoted) continue;
        for (const syn of synonyms[part.toLowerCase()] || []) {
          const st = TL.terms(syn);
          if (st.length) alts.push({ terms: st, phrase: st.length > 1 ? syn.toLowerCase() : null, label: syn });
        }
      }
      if (alts.length) {
        q.clauses.push({ alts });
        labelParts.push(alts.length === 1 ? alts[0].label : tok.replace(/"/g, "").replace(/\|/g, " / "));
      }
    }
    q.label = labelParts.join(" ").slice(0, 40);
    q.empty = q.clauses.length === 0 && q.sites.length === 0;
    return q;
  }

  TL.parseQuery = parseQuery;
})(typeof globalThis !== "undefined" ? globalThis : self);
