// TabLens: Porter stemmer (Martin Porter, 1980), compact implementation.
// "classification", "classified", "classify" -> "classifi"
(function (g) {
  const TL = (g.TL = g.TL || {});

  const step2list = {
    ational: "ate", tional: "tion", enci: "ence", anci: "ance", izer: "ize", bli: "ble",
    alli: "al", entli: "ent", eli: "e", ousli: "ous", ization: "ize", ation: "ate",
    ator: "ate", alism: "al", iveness: "ive", fulness: "ful", ousness: "ous", aliti: "al",
    iviti: "ive", biliti: "ble", logi: "log",
  };
  const step3list = {
    icate: "ic", ative: "", alize: "al", iciti: "ic", ical: "ic", ful: "", ness: "",
  };

  const c = "[^aeiou]";
  const v = "[aeiouy]";
  const C = c + "[^aeiouy]*";
  const V = v + "[aeiou]*";
  const mgr0 = new RegExp("^(" + C + ")?" + V + C);                 // m > 0
  const meq1 = new RegExp("^(" + C + ")?" + V + C + "(" + V + ")?$"); // m = 1
  const mgr1 = new RegExp("^(" + C + ")?" + V + C + V + C);          // m > 1
  const sV = new RegExp("^(" + C + ")?" + v);                        // has vowel

  const cache = new Map();

  function stem(w) {
    if (w.length < 3) return w;
    const hit = cache.get(w);
    if (hit) return hit;
    const orig = w;
    let re, re2, re3, re4, fp, st, suf;

    const firstch = w[0];
    if (firstch === "y") w = "Y" + w.slice(1);

    // Step 1a
    re = /^(.+?)(ss|i)es$/;
    re2 = /^(.+?)([^s])s$/;
    if (re.test(w)) w = w.replace(re, "$1$2");
    else if (re2.test(w)) w = w.replace(re2, "$1$2");

    // Step 1b
    re = /^(.+?)eed$/;
    re2 = /^(.+?)(ed|ing)$/;
    if (re.test(w)) {
      fp = re.exec(w);
      if (mgr0.test(fp[1])) w = w.slice(0, -1);
    } else if (re2.test(w)) {
      fp = re2.exec(w);
      st = fp[1];
      if (sV.test(st)) {
        w = st;
        re2 = /(at|bl|iz)$/;
        re3 = /([^aeiouylsz])\1$/;
        re4 = new RegExp("^" + C + v + "[^aeiouwxy]$");
        if (re2.test(w)) w += "e";
        else if (re3.test(w)) w = w.slice(0, -1);
        else if (re4.test(w)) w += "e";
      }
    }

    // Step 1c
    re = /^(.+?)y$/;
    if (re.test(w)) {
      fp = re.exec(w);
      st = fp[1];
      if (sV.test(st)) w = st + "i";
    }

    // Step 2
    re = /^(.+?)(ational|tional|enci|anci|izer|bli|alli|entli|eli|ousli|ization|ation|ator|alism|iveness|fulness|ousness|aliti|iviti|biliti|logi)$/;
    if (re.test(w)) {
      fp = re.exec(w);
      st = fp[1];
      suf = fp[2];
      if (mgr0.test(st)) w = st + step2list[suf];
    }

    // Step 3
    re = /^(.+?)(icate|ative|alize|iciti|ical|ful|ness)$/;
    if (re.test(w)) {
      fp = re.exec(w);
      st = fp[1];
      suf = fp[2];
      if (mgr0.test(st)) w = st + step3list[suf];
    }

    // Step 4
    re = /^(.+?)(al|ance|ence|er|ic|able|ible|ant|ement|ment|ent|ou|ism|ate|iti|ous|ive|ize)$/;
    re2 = /^(.+?)(s|t)(ion)$/;
    if (re.test(w)) {
      fp = re.exec(w);
      st = fp[1];
      if (mgr1.test(st)) w = st;
    } else if (re2.test(w)) {
      fp = re2.exec(w);
      st = fp[1] + fp[2];
      if (mgr1.test(st)) w = st;
    }

    // Step 5
    re = /^(.+?)e$/;
    if (re.test(w)) {
      fp = re.exec(w);
      st = fp[1];
      re2 = new RegExp("^" + C + v + "[^aeiouwxy]$");
      if (mgr1.test(st) || (meq1.test(st) && !re2.test(st))) w = st;
    }
    re = /ll$/;
    if (re.test(w) && mgr1.test(w)) w = w.slice(0, -1);

    if (firstch === "y") w = "y" + w.slice(1);
    if (cache.size > 20000) cache.clear();
    cache.set(orig, w);
    return w;
  }

  TL.stem = stem;
})(typeof globalThis !== "undefined" ? globalThis : self);
