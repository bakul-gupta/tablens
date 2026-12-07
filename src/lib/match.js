// TabLens: literal / whole-word / regex matcher used by Find.
// Shared by the live page scanner (content/find.js), the cached search in the
// background worker, and the tests, so all three agree on what "a match" is.
(function (g) {
  const TL = (g.TL = g.TL || {});

  const MAX_PER_TEXT = 50;
  const SNIPPET_CONTEXT = 60;

  function escapeRe(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  /**
   * Build a global RegExp for a Find query.
   * @param {string} query
   * @param {{caseSensitive?:boolean, wholeWord?:boolean, regex?:boolean}} opts
   * @returns {{re: RegExp|null, error: string|null}}
   */
  function buildMatcher(query, opts) {
    opts = opts || {};
    const q = (query || "").trim();
    if (!q) return { re: null, error: null };
    if (!opts.regex && q.length < 2) return { re: null, error: "Type at least 2 characters." };
    let src = opts.regex ? q : q.split(/\s+/).map(escapeRe).join("\\s+");
    if (opts.wholeWord) src = "(?<![\\p{L}\\p{N}_])(?:" + src + ")(?![\\p{L}\\p{N}_])";
    const flags = "g" + (opts.caseSensitive ? "" : "i");
    try {
      return { re: new RegExp(src, flags + "u"), error: null };
    } catch (e1) {
      if (opts.wholeWord) return { re: null, error: "That regular expression isn't valid." };
      try {
        return { re: new RegExp(src, flags), error: null };
      } catch (e2) {
        return { re: null, error: "That regular expression isn't valid." };
      }
    }
  }

  /**
   * All match ranges in text (zero-length matches skipped).
   * @returns {{ranges: {start:number,end:number}[], capped: boolean}}
   */
  function findAll(text, re, limit) {
    limit = limit || MAX_PER_TEXT;
    const ranges = [];
    if (!text || !re) return { ranges, capped: false };
    re.lastIndex = 0;
    let m;
    let guard = 0;
    while ((m = re.exec(text))) {
      if (m[0].length === 0) {
        re.lastIndex++;
        if (++guard > 100000) break;
        continue;
      }
      ranges.push({ start: m.index, end: m.index + m[0].length });
      if (ranges.length >= limit) return { ranges, capped: re.exec(text) !== null };
    }
    return { ranges, capped: false };
  }

  function clean(s) {
    return s.replace(/\s+/g, " ");
  }

  function snippet(text, start, end, ctx) {
    ctx = ctx || SNIPPET_CONTEXT;
    const a = Math.max(0, start - ctx);
    const b = Math.min(text.length, end + ctx);
    return {
      before: (a > 0 ? "…" : "") + clean(text.slice(a, start)).trimStart(),
      match: clean(text.slice(start, end)),
      after: clean(text.slice(end, b)).trimEnd() + (b < text.length ? "…" : ""),
    };
  }

  function countIn(text, re) {
    return findAll(text, re, MAX_PER_TEXT).ranges.length;
  }

  Object.assign(TL, { buildMatcher, findAll, snippet, countIn, MAX_PER_TEXT });
})(typeof globalThis !== "undefined" ? globalThis : self);
