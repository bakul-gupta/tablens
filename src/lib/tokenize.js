// TabLens: tokenizer shared by background, popup and tests.
// Classic script: attaches to globalThis.TL so it works with importScripts,
// <script> tags and chrome.scripting file injection without a build step.
(function (g) {
  const TL = (g.TL = g.TL || {});

  const STOPWORDS = new Set((
    "a about above after again against all am an and any are as at be because been before being below " +
    "between both but by can could did do does doing down during each few for from further had has have " +
    "having he her here hers herself him himself his how i if in into is it its itself just let me more most " +
    "my myself no nor not now of off on once only or other our ours ourselves out over own same she should so " +
    "some such than that the their theirs them themselves then there these they this those through to too " +
    "under until up very was we were what when where which while who whom why will with would you your yours " +
    "yourself yourselves also via www http https com org net html htm php index amp nbsp"
  ).split(" "));

  // Split camelCase / PascalCase / letter-digit boundaries before lowercasing.
  function splitCamel(s) {
    return s
      .replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
      .replace(/(\p{Lu})(\p{Lu}\p{Ll})/gu, "$1 $2");
  }

  // Raw words: lowercase, Unicode letters/digits only, no stemming.
  function words(text) {
    if (!text) return [];
    return splitCamel(String(text))
      .toLowerCase()
      .split(/[^\p{L}\p{M}\p{N}]+/u)
      .filter((w) => w.length >= 2 && w.length <= 40);
  }

  // Index/query terms: words minus stopwords, stemmed when plain English ASCII.
  function terms(text) {
    const out = [];
    for (const w of words(text)) {
      if (STOPWORDS.has(w)) continue;
      out.push(normalizeWord(w));
    }
    return out;
  }

  function normalizeWord(w) {
    w = w.toLowerCase();
    return /^[a-z]+$/.test(w) && TL.stem ? TL.stem(w) : w;
  }

  // URL -> terms from hostname (minus www/TLD noise) and path segments.
  function urlTerms(url) {
    try {
      const u = new URL(url);
      if (!/^https?:|^file:/.test(u.protocol)) return [];
      const host = u.hostname.replace(/^www\./, "");
      const path = decodeURIComponent(u.pathname);
      return terms(host.replace(/\./g, " ") + " " + path);
    } catch (e) {
      return [];
    }
  }

  // term -> count
  function countTerms(list) {
    const m = Object.create(null);
    for (const t of list) m[t] = (m[t] || 0) + 1;
    return m;
  }

  Object.assign(TL, { STOPWORDS, words, terms, normalizeWord, urlTerms, countTerms });
})(typeof globalThis !== "undefined" ? globalThis : self);
