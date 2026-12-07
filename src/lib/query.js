// TabLens: query parser for grouping.
// Syntax: a b (AND), a|b (OR), -a (exclude), "a b" (phrase), site:x (domain filter)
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
    const re = /(-?)"([^"]*)"?|(\S+)/g;
    let m;
    while ((m = re.exec(input))) {
      if (m[2] !== undefined) {
        // quoted phrase
        const phrase = m[2].trim();
        const t = TL.terms(phrase);
        if (!t.length) continue;
        if (m[1] === "-") q.excludes.push(...t);
        else {
          q.clauses.push({ alts: [{ terms: t, phrase: phrase.toLowerCase().replace(/\s+/g, " "), label: phrase }] });
          labelParts.push(phrase);
        }
        continue;
      }
      const tok = m[3];
      if (/^site:/i.test(tok)) {
        const host = tok.slice(5).toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
        if (host) q.sites.push(host);
        continue;
      }
      if (tok.length > 1 && tok[0] === "-") {
        q.excludes.push(...TL.terms(tok.slice(1)));
        continue;
      }
      const alts = [];
      for (const part of tok.split("|")) {
        if (!part) continue;
        const t = TL.terms(part);
        if (t.length) alts.push({ terms: t, phrase: null, label: part });
        for (const syn of synonyms[part.toLowerCase()] || []) {
          const st = TL.terms(syn);
          if (st.length) alts.push({ terms: st, phrase: st.length > 1 ? syn.toLowerCase() : null, label: syn });
        }
      }
      if (alts.length) {
        q.clauses.push({ alts });
        labelParts.push(tok.replace(/\|/g, " / "));
      }
    }
    q.label = labelParts.join(" ").slice(0, 40);
    q.empty = q.clauses.length === 0 && q.sites.length === 0;
    return q;
  }

  TL.parseQuery = parseQuery;
})(typeof globalThis !== "undefined" ? globalThis : self);
