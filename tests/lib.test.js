// Unit tests for the shared libraries. Run: node tests/lib.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ctx = { console, URL };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ["stem.js", "tokenize.js", "query.js", "bm25f.js", "match.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "lib", f), "utf8"), ctx, { filename: f });
}
const TL = ctx.TL;

let passed = 0;
// arrays built inside the vm realm aren't deepStrictEqual to local ones; compare as JSON
assert.deepStrictEqual = (a, b, m) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b), m);
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.error("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}

console.log("stem");
test("porter classics", () => {
  const cases = {
    caresses: "caress", ponies: "poni", cats: "cat", feed: "feed", agreed: "agre", plastered: "plaster",
    motoring: "motor", sing: "sing", conflated: "conflat", hopping: "hop", filing: "file", happy: "happi",
    relational: "relat", conditional: "condit", generalization: "gener", hopeful: "hope", goodness: "good",
    adjustment: "adjust", controll: "control", running: "run", effective: "effect",
  };
  for (const [w, s] of Object.entries(cases)) assert.strictEqual(TL.stem(w), s, w);
});
test("classify family: stems equal or one edit apart (fuzzy bridges the gap)", () => {
  const a = TL.stem("classification"), b = TL.stem("classified"), c = TL.stem("classify");
  assert.strictEqual(b, c);
  assert.ok(TL.editDistanceOne(a, c), a + " vs " + c);
});

console.log("tokenize");
test("camelCase, stopwords, stemming", () => {
  assert.deepStrictEqual([...TL.terms("The useEffect cleanup in React hooks")], ["us", "effect", "cleanup", "react", "hook"]);
});
test("unicode words kept, not stemmed", () => {
  assert.deepStrictEqual([...TL.terms("मशीन लर्निंग café")], ["मशीन", "लर्निंग", "café"]);
});
test("url terms", () => {
  assert.deepStrictEqual([...TL.urlTerms("https://www.github.com/facebook/react/issues/123")], ["github", "facebook", "react", "issu", "123"]);
  assert.deepStrictEqual([...TL.urlTerms("chrome://extensions")], []);
});

console.log("query");
test("AND / OR / exclude / phrase / site", () => {
  const q = TL.parseQuery('flight|hotel "machine learning" -jobs site:github.com');
  assert.strictEqual(q.clauses.length, 2);
  assert.strictEqual(q.clauses[0].alts.length, 2);
  assert.strictEqual(q.clauses[1].alts[0].phrase, "machine learning");
  assert.deepStrictEqual([...q.excludes], ["job"]);
  assert.deepStrictEqual([...q.sites], ["github.com"]);
  assert.strictEqual(q.empty, false);
});
test("a quoted phrase can be one of several alternatives", () => {
  const q = TL.parseQuery('"amazon prime"|netflix|youtube -"live news"');
  assert.strictEqual(q.clauses.length, 1);
  assert.deepStrictEqual(q.clauses[0].alts.map((a) => a.phrase), ["amazon prime", null, null]);
  assert.deepStrictEqual([...q.excludes], ["live", "new"]);
  assert.strictEqual(q.label, "amazon prime / netflix / youtube");
});
test("stopword-only query is empty", () => {
  assert.strictEqual(TL.parseQuery("the and").empty, true);
});
test("synonyms add alternatives", () => {
  const q = TL.parseQuery("ml", { ml: ["machine learning"] });
  assert.strictEqual(q.clauses[0].alts.length, 2);
});

console.log("bm25f");
function doc(id, { title = "", url = "", meta = "", headings = "", body = "", openerId } = {}) {
  const fields = {
    title: TL.countTerms(TL.terms(title)),
    url: TL.countTerms(TL.urlTerms(url)),
    meta: TL.countTerms(TL.terms(meta)),
    headings: TL.countTerms(TL.terms(headings)),
    body: TL.countTerms(TL.terms(body)),
  };
  const len = Object.values(fields).reduce((s, f) => s + Object.values(f).reduce((a, b) => a + b, 0), 0);
  return { id, fields, len, rawLower: [title, url, meta, headings, body].join(" ").toLowerCase(), host: new URL(url || "https://x.test").hostname, openerId };
}
const docs = [
  doc(1, { title: "Using the Effect Hook – React", url: "https://react.dev/reference/react/useEffect", body: "useEffect lets you synchronize a component with an external system. Return a cleanup function." }),
  doc(2, { title: "Why does my component re-render?", url: "https://stackoverflow.com/questions/1", body: "React hooks like useEffect run after render. React React." }),
  doc(3, { title: "Cheap flights to Goa", url: "https://www.skyscanner.co.in/flights", body: "Compare flight prices. Hotels too." }),
  doc(4, { title: "Senior React developer jobs", url: "https://jobs.example.com/react", body: "We are hiring React engineers." }),
  doc(5, { title: "Inbox", url: "https://mail.google.com/mail", body: "Your flight booking is confirmed" }),
  doc(6, { title: "Medium – Memory leaks", url: "https://medium.com/p/abc", body: "A missing cleanup in an effect leaks event listeners in react apps.", openerId: 1 }),
];
test("content match beats nothing; title matters", () => {
  const r = TL.scoreDocs(TL.parseQuery("react"), docs);
  const ids = r.map((x) => x.id);
  assert.ok(ids.includes(6), "medium tab found via body text only");
  assert.ok(!ids.includes(3) && !ids.includes(5));
  assert.strictEqual(r[0].norm, 100);
});
test("exclude removes tab", () => {
  const ids = TL.scoreDocs(TL.parseQuery("react -jobs"), docs).map((x) => x.id);
  assert.ok(!ids.includes(4));
});
test("OR query groups travel tabs", () => {
  const ids = TL.scoreDocs(TL.parseQuery("flight|hotel"), docs).map((x) => x.id).sort();
  assert.deepStrictEqual(ids, [3, 5]);
});
test("site filter", () => {
  const ids = TL.scoreDocs(TL.parseQuery("react site:stackoverflow.com"), docs).map((x) => x.id);
  assert.deepStrictEqual(ids, [2]);
});
test("fuzzy typo still matches", () => {
  const ids = TL.scoreDocs(TL.parseQuery("cleanpu"), docs).map((x) => x.id);
  assert.ok(ids.includes(1) && ids.includes(6), ids.join(","));
});
test("match counts come from the winning synonym only", () => {
  const d = (id, body) => ({ id, fields: { title: {}, url: {}, meta: {}, headings: {}, body }, len: 12, host: "x" });
  const r = TL.scoreDocs(TL.parseQuery("js", { js: ["javascript"] }), [d(1, { js: 2, javascript: 10 }), d(2, { foo: 5 })]);
  assert.strictEqual(r[0].why.body, 10);
});
test("AND penalises missing clause", () => {
  const r = TL.scoreDocs(TL.parseQuery("react cleanup"), docs);
  const s = Object.fromEntries(r.map((x) => [x.id, x]));
  assert.strictEqual(s[1].matched, 2);
  assert.strictEqual(s[4].matched, 1);
  assert.ok(s[1].score > s[4].score);
});
test("phrase must appear", () => {
  const ids = TL.scoreDocs(TL.parseQuery('"cleanup function"'), docs).map((x) => x.id);
  assert.deepStrictEqual(ids, [1]);
});
test("why chips report fields", () => {
  const r = TL.scoreDocs(TL.parseQuery("react"), docs).find((x) => x.id === 1);
  assert.ok(r.why.title >= 1 && r.why.url >= 1, JSON.stringify(r.why));
});
test("opener bonus flagged", () => {
  const r = TL.scoreDocs(TL.parseQuery("cleanup"), docs, { threshold: 30 }).find((x) => x.id === 6);
  assert.strictEqual(r.opener, true);
});
test("editDistanceOne", () => {
  assert.ok(TL.editDistanceOne("cleanup", "clenup"));
  assert.ok(TL.editDistanceOne("react", "reacts"));
  assert.ok(!TL.editDistanceOne("react", "react"));
  assert.ok(!TL.editDistanceOne("react", "redux"));
});

console.log("match (Find)");
const text = "Return a cleanup function from useEffect. The CLEANUP runs before unmount. Cleanups matter.\nuse\n  effect";
test("literal, case-insensitive", () => {
  const { re } = TL.buildMatcher("cleanup", {});
  assert.strictEqual(TL.findAll(text, re).ranges.length, 3);
});
test("case-sensitive", () => {
  const { re } = TL.buildMatcher("cleanup", { caseSensitive: true });
  assert.strictEqual(TL.findAll(text, re).ranges.length, 1);
});
test("whole word", () => {
  const { re } = TL.buildMatcher("cleanup", { wholeWord: true });
  assert.strictEqual(TL.findAll(text, re).ranges.length, 2);
});
test("whitespace in query matches any whitespace", () => {
  const { re } = TL.buildMatcher("use effect", {});
  assert.strictEqual(TL.findAll(text, re).ranges.length, 1);
});
test("regex + invalid regex + empty-match regex", () => {
  assert.strictEqual(TL.findAll(text, TL.buildMatcher("clean\\w+", { regex: true }).re).ranges.length, 3);
  assert.ok(TL.buildMatcher("(unclosed", { regex: true }).error);
  assert.strictEqual(TL.findAll(text, TL.buildMatcher("x*", { regex: true }).re).ranges.length, 0);
});
test("too short literal", () => {
  assert.ok(TL.buildMatcher("a", {}).error);
});
test("regex chars are literal when regex off", () => {
  const { re } = TL.buildMatcher("a.b", {});
  assert.strictEqual(TL.findAll("axb a.b", re).ranges.length, 1);
});
test("cap at limit", () => {
  const { re } = TL.buildMatcher("ab", {});
  const r = TL.findAll("ab ".repeat(80), re, 50);
  assert.strictEqual(r.ranges.length, 50);
  assert.strictEqual(r.capped, true);
});
test("snippet context", () => {
  const s = TL.snippet("x".repeat(100) + "NEEDLE" + "y".repeat(100), 100, 106, 10);
  assert.strictEqual(s.match, "NEEDLE");
  assert.ok(s.before.startsWith("…") && s.after.endsWith("…"));
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
