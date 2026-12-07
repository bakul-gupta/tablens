// Phase 2 unit tests: profiles and suggestions. Run: node tests/suggest.test.js
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const ctx = { console, URL };
ctx.globalThis = ctx;
vm.createContext(ctx);
for (const f of ["stem.js", "tokenize.js", "query.js", "bm25f.js", "match.js", "suggest.js"]) {
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "src", "lib", f), "utf8"), ctx, { filename: f });
}
const TL = ctx.TL;
let passed = 0;
function test(name, fn) {
  try { fn(); passed++; console.log("  ok  " + name); }
  catch (e) { console.error("  FAIL " + name + "\n       " + e.message); process.exitCode = 1; }
}

let nextId = 1;
function tab(title, url, body = "") {
  const id = nextId++;
  return {
    id, title, url,
    doc: {
      id,
      fields: {
        title: TL.countTerms(TL.terms(title)),
        url: TL.countTerms(TL.urlTerms(url)),
        meta: {}, headings: {},
        body: TL.countTerms(TL.terms(body)),
      },
    },
  };
}
function vectorsOf(all) {
  const idf = TL.idfFor(all.map((t) => t.doc));
  const v = {};
  for (const t of all) v[t.id] = TL.vectorFor(t.doc, idf);
  return v;
}
const DAY = 864e5;
const NOW = Date.UTC(2026, 11, 7);

// Past "Trip" group
const tripA = tab("Cheap flights to Goa", "https://www.skyscanner.co.in/flights/bom/goi", "Compare flight prices Mumbai to Goa return flights");
const tripB = tab("Goa beach hotels", "https://www.booking.com/goa/hotels", "Beach resort hotels in Goa with pool, book hotel rooms");
// Past "GST filing" group
const gstA = tab("GSTR-3B due dates", "https://cleartax.in/gst/gstr-3b", "GST return filing GSTR-3B due date input tax credit invoice");
const gstB = tab("Input tax credit rules", "https://www.gst.gov.in/help/itc", "Input tax credit ITC rules for GST invoice filing");
// Noise tabs open at the time
const noise = [tab("Inbox", "https://mail.google.com/mail", "Messages from friends"), tab("YouTube", "https://www.youtube.com", "Music videos")];

const profiles = [];
{
  const all = [tripA, tripB, gstA, gstB, ...noise];
  const v = vectorsOf(all);
  TL.upsertProfile(profiles, { name: "Trip", color: "purple", groupId: 11, source: "tablens", snap: TL.snapshot([tripA, tripB], v), now: NOW - 10 * DAY });
  TL.upsertProfile(profiles, { name: "GST filing", color: "green", groupId: 12, source: "chrome", snap: TL.snapshot([gstA, gstB], v), now: NOW - 21 * DAY });
}

console.log("profiles");
test("snapshot keeps sites and top terms", () => {
  const trip = profiles.find((p) => p.name === "Trip");
  assert.ok(trip.domains["skyscanner.co.in"] && trip.domains["booking.com"]);
  assert.ok(trip.terms["goa"] > 0, Object.keys(trip.terms).join(","));
  assert.ok(Object.keys(trip.terms).length <= 40);
});
test("same live group refines, new live group counts as a new visit", () => {
  const ps = [];
  const v = vectorsOf([tripA, tripB]);
  const snap = TL.snapshot([tripA, tripB], v);
  TL.upsertProfile(ps, { name: "Trip", color: "purple", groupId: 1, source: "chrome", snap, now: NOW });
  TL.upsertProfile(ps, { name: "trip ", color: "purple", groupId: 1, source: "chrome", snap, now: NOW });
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].timesSeen, 1);
  TL.upsertProfile(ps, { name: "Trip", color: "blue", groupId: 2, source: "chrome", snap, now: NOW });
  assert.strictEqual(ps[0].timesSeen, 2);
  assert.strictEqual(ps[0].color, "blue");
});
test("prune forgets after 180 days", () => {
  const ps = [{ lastSeenAt: NOW - 200 * DAY }, { lastSeenAt: NOW - 10 * DAY }];
  assert.strictEqual(TL.pruneProfiles(ps, NOW).length, 1);
});

console.log("suggestions");
// New session: tabs piling up in Unsorted
const newFlight = tab("Flights Mumbai to Goa in January", "https://www.skyscanner.co.in/flights/bom/goi/2701", "Cheap return flight prices Goa");
const newHotel = tab("Best hotels near Baga beach Goa", "https://www.booking.com/goa/baga", "Hotel deals Goa beach resort");
const newGst = tab("How to claim input tax credit", "https://cleartax.in/gst/itc-claim", "Input tax credit claim GST invoice");
const newGst2 = tab("GSTR-1 filing guide", "https://www.gst.gov.in/help/gstr1", "GST return filing guide invoice");
const k8sA = tab("Kubernetes deployment strategies", "https://kubernetes.io/docs/concepts/workloads/deployment", "Kubernetes deployment rolling update replicas pods");
const k8sB = tab("Rolling updates for a Kubernetes deployment", "https://learnk8s.io/rolling-updates", "Kubernetes rolling update deployment pods replicas");
const lonely = tab("Weather today", "https://weather.com", "Sunny with clouds");
const loose = [newFlight, newHotel, newGst, newGst2, k8sA, k8sB, lonely];
const vecs = vectorsOf([...loose, ...noise]);
const surface = TL.surfaceMap(loose.map((t) => t.title));

test("bring back a closed group, add to an open one, cluster the rest", () => {
  const s = TL.suggest({
    loose, vectors: vecs, profiles, now: NOW, surface,
    openGroups: [{ id: 99, title: "GST filing", color: "green" }],
  });
  const kinds = s.map((x) => x.kind + ":" + x.name);
  const add = s.find((x) => x.kind === "add");
  const bring = s.find((x) => x.kind === "bring");
  const fresh = s.find((x) => x.kind === "new");
  assert.ok(add && add.name === "GST filing" && add.groupId === 99, kinds.join(" | "));
  assert.deepStrictEqual(add.tabs.map((t) => t.id).sort().join(), [newGst.id, newGst2.id].sort().join());
  assert.ok(bring && bring.name === "Trip" && bring.color === "purple", kinds.join(" | "));
  assert.strictEqual(bring.tabs.length, 2);
  assert.ok(fresh && /kubernetes|deployment/i.test(fresh.name), kinds.join(" | "));
  assert.ok(!s.some((x) => x.tabs.some((t) => t.id === lonely.id)), "lonely tab stays unsorted");
  assert.strictEqual(s[0].kind, "add", "open groups come first");
});
test("reasons are in plain words", () => {
  const s = TL.suggest({ loose, vectors: vecs, profiles, now: NOW, surface, openGroups: [] });
  const trip = s.find((x) => x.name === "Trip");
  assert.ok(trip.reasons.some((r) => /Same sites as before: .*skyscanner/.test(r)), trip.reasons.join(" / "));
  assert.ok(trip.reasons.some((r) => /Shared words: .*goa/i.test(r)), trip.reasons.join(" / "));
});
test("a closed group needs 2 tabs; an open group needs 1", () => {
  const s1 = TL.suggest({ loose: [newFlight, lonely], vectors: vecs, profiles, now: NOW, surface, openGroups: [] });
  assert.ok(!s1.some((x) => x.name === "Trip"));
  const s2 = TL.suggest({ loose: [newFlight, lonely], vectors: vecs, profiles, now: NOW, surface, openGroups: [{ id: 5, title: "Trip", color: "purple" }] });
  assert.ok(s2.some((x) => x.kind === "add" && x.name === "Trip"));
});
test("dismissed tabs are not suggested again for that profile", () => {
  const trip = profiles.find((p) => p.name === "Trip");
  const dismissed = new Set([trip.id + ":" + newFlight.id, trip.id + ":" + newHotel.id]);
  const s = TL.suggest({ loose, vectors: vecs, profiles, now: NOW, surface, openGroups: [], dismissed });
  assert.ok(!s.some((x) => x.name === "Trip"));
});
test("dismissals lower a profile's score", () => {
  const p = JSON.parse(JSON.stringify(profiles.find((x) => x.name === "Trip")));
  const before = TL.suggest({ loose: [newFlight, newHotel], vectors: vecs, profiles: [p], now: NOW, surface, openGroups: [] }).length;
  p.dismissed = 10;
  const after = TL.suggest({ loose: [newFlight, newHotel], vectors: vecs, profiles: [p], now: NOW, surface, openGroups: [] }).filter((x) => x.kind === "bring").length;
  assert.strictEqual(before, 1);
  assert.strictEqual(after, 0);
});
test("no profiles: only clear clusters, weakly related tabs stay put", () => {
  const s = TL.suggest({ loose, vectors: vecs, profiles: [], now: NOW, surface, openGroups: [] });
  assert.ok(s.every((x) => x.kind === "new"));
  assert.ok(s.some((x) => /kubernetes/i.test(x.name)), s.map((x) => x.name).join(" | "));
  // flights + hotels share only "goa": memory of a past Trip group is what links them
  assert.ok(!s.some((x) => x.tabs.some((t) => t.id === newFlight.id)));
});
test("rules: every part must match, not just once in page text, and excludes apply", () => {
  const job = tab("Pilot jobs", "https://jobs.example.com/pilot", "flight crew jobs");
  const footer = tab("Recipe blog", "https://food.example.com/pasta", "pasta sauce recipe. Book a flight");
  const deal = tab("Goa deals", "https://deals.example.com/goa", "cheap hotel and hotel and hotel offers");
  const p = { id: "p_r", name: "Travel", rules: ["flight|hotel -jobs"] };
  const hits = TL.ruleMatches([newFlight, job, footer, deal].map((t) => t.doc), [p], {});
  assert.deepStrictEqual(Object.keys(hits).map(Number).sort((a, b) => a - b), [newFlight.id, deal.id].sort((a, b) => a - b));
});
test("rules beat similarity, and one tab is enough to bring a group back", () => {
  const p = { id: "p_r", name: "Travel", color: "cyan", lastSeenAt: NOW, accepted: 0, dismissed: 0, terms: {}, domains: {}, rules: ["flight"] };
  const ruled = TL.ruleMatches([newFlight.doc], [p], {});
  const s = TL.suggest({ loose: [newFlight], vectors: vecs, profiles: [...profiles, p], now: NOW, surface, openGroups: [], ruled });
  assert.strictEqual(s.length, 1);
  assert.strictEqual(s[0].name, "Travel");
  assert.strictEqual(s[0].kind, "bring");
  assert.ok(/Matches your rule “flight”/.test(s[0].reasons[0]), s[0].reasons.join(" | "));
});

console.log(`\n${passed} passed${process.exitCode ? ", some FAILED" : ""}`);
