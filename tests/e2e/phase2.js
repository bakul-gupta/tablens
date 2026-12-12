// Phase 2 end-to-end test: Unsorted inbox, remembered groups, suggestions, Sort all, undo.
// Run: CHROME_PATH=<Chrome for Testing> node tests/e2e/phase2.js
// Fixture pages are served on *.localhost subdomains so each "site" has its own host.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const path = require("path");
const http = require("http");
const fs = require("fs");
const os = require("os");

const EXT = path.resolve(__dirname, "..", "..", "src");
const SITE = path.join(__dirname, "site");
const results = [];
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? "  PASS " : "  FAIL ") + name + (extra ? ": " + extra : "")); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(SITE, req.url.split("?")[0]);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    fs.createReadStream(f).pipe(res);
  }).listen(8766);
  const url = (host, file) => `http://${host}.localhost:8766/${file}`;

  const ctx = await chromium.launchPersistentContext(fs.mkdtempSync(path.join(os.tmpdir(), "tablens-p2-")), {
    executablePath: process.env.CHROME_PATH || undefined,
    headless: true,
    args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox"],
    viewport: { width: 1200, height: 900 },
    deviceScaleFactor: 2,
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  const extId = sw.url().split("/")[2];
  const errors = [];
  sw.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  const popup = await ctx.newPage();
  popup.on("pageerror", (e) => errors.push("popup: " + e.message));
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  await popup.waitForSelector("#q");
  const msg = (m) => popup.evaluate((m) => chrome.runtime.sendMessage(m), m);
  const windowId = await popup.evaluate(async () => (await chrome.windows.getCurrent()).id);

  // test only: skip the 20 s "browser just started" grace period
  await sw.evaluate(() => chrome.storage.session.set({ startedAt: 0 }));
  await msg({ type: "setSettings", patch: { inboxEnabled: true } });

  const open = async (u) => { const p = await ctx.newPage(); await p.goto(u); return p; };
  const groupOf = (p) => sw.evaluate(async (u) => {
    const [t] = await chrome.tabs.query({ url: u });
    if (!t || t.groupId === -1) return null;
    return (await chrome.tabGroups.get(t.groupId)).title;
  }, p.url());

  // 1. new tabs land in Unsorted
  const f1 = await open(url("skyscanner", "trip-flights.html"));
  const h1 = await open(url("booking", "trip-hotels.html"));
  await sleep(1200);
  check("new tabs are filed into Unsorted after loading", (await groupOf(f1)) === "Unsorted" && (await groupOf(h1)) === "Unsorted");
  const atEnd = await sw.evaluate(async () => {
    const tabs = await chrome.tabs.query({ currentWindow: true });
    const g = (await chrome.tabGroups.query({})).find((x) => x.title === "Unsorted");
    return tabs[tabs.length - 1].groupId === g.id;
  });
  check("Unsorted sits at the right end of the tab strip", atEnd);
  const blankStays = await (async () => {
    const p = await ctx.newPage(); // about:blank, never loads a real page
    await sleep(800);
    const r = await sw.evaluate(async () => (await chrome.tabs.query({ url: "about:blank" })).every((t) => t.groupId === -1));
    await p.close();
    return r;
  })();
  check("a blank new tab is not filed", blankStays);

  // 2. make a "Trip" group; TabLens remembers it
  const ids = await sw.evaluate(async (urls) => Promise.all(urls.map(async (u) => (await chrome.tabs.query({ url: u }))[0].id)), [f1.url(), h1.url()]);
  await msg({ type: "group", tabIds: ids, title: "Trip", color: "purple", windowId });
  await sleep(4500);
  let profiles = await msg({ type: "profiles" });
  check("the Trip group is remembered", profiles.some((p) => p.name === "Trip" && p.color === "purple"), JSON.stringify(profiles));
  check("Unsorted itself is never remembered", !profiles.some((p) => p.name === "Unsorted"));

  // 3. close it; later, similar tabs pile up in Unsorted
  await f1.close();
  await h1.close();
  const pages = {};
  pages.f2 = await open(url("skyscanner", "trip-flights2.html"));
  pages.h2 = await open(url("booking", "trip-hotels2.html"));
  pages.k1 = await open(url("kubernetes", "k8s1.html"));
  pages.k2 = await open(url("learnk8s", "k8s2.html"));
  pages.w = await open(url("weather", "weather.html"));
  await sleep(1500);
  const badge = await sw.evaluate(() => chrome.action.getBadgeText({}));
  check("icon badge counts tabs waiting in Unsorted", badge === "5", "badge " + badge);

  // 4. Home lists every Unsorted tab with its suggested group
  await popup.reload();
  await popup.waitForSelector("#view-home:not([hidden]) #o-list .loose button.gbtn", { timeout: 8000 });
  const loose = await popup.$$eval("#o-list .loose", (els) => els.map((e) => ({ t: e.querySelector(".title").textContent, why: e.querySelector(".why").textContent, btn: (e.querySelector("button.gbtn") || {}).textContent || "" })));
  console.log("    ", JSON.stringify(loose));
  const trip = loose.filter((r) => r.btn === "Trip");
  check("suggests bringing back Trip for the 2 travel tabs", trip.length === 2, JSON.stringify(trip));
  check("explains why in plain words", trip.length && trip.every((r) => /Same sites as before/.test(r.why)), trip[0] && trip[0].why);
  const k8s = loose.filter((r) => /^New: /.test(r.btn) && /kubernetes|deployment/i.test(r.btn));
  check("suggests a new group for the 2 Kubernetes tabs", k8s.length === 2, JSON.stringify(k8s));
  check("the weather tab is left alone", loose.some((r) => /weather/i.test(r.t) && !r.btn && r.why === "No good match yet"), JSON.stringify(loose.filter((r) => /weather/i.test(r.t))));
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-sort.png") });

  // 5. Sort all, then Undo
  await popup.click("#o-all");
  await sleep(1200);
  const after = { f2: await groupOf(pages.f2), h2: await groupOf(pages.h2), k1: await groupOf(pages.k1), k2: await groupOf(pages.k2), w: await groupOf(pages.w) };
  check("Sort all moves tabs into Trip and the new group", after.f2 === "Trip" && after.h2 === "Trip" && after.k1 && after.k1 === after.k2 && after.w === "Unsorted", JSON.stringify(after));
  const tripColor = await sw.evaluate(async () => (await chrome.tabGroups.query({ title: "Trip" }))[0].color);
  check("Trip comes back with its colour", tripColor === "purple", tripColor);
  check("status names what happened", /Sorted 4 tabs into 2 groups/.test(await popup.textContent("#status")));
  await popup.click("#undo");
  await sleep(1000);
  const undone = [await groupOf(pages.f2), await groupOf(pages.k1), await groupOf(pages.w)];
  check("Undo puts them back in Unsorted", undone.every((g) => g === "Unsorted"), JSON.stringify(undone));

  // 5b. one row's button moves only that tab
  const tripRow = popup.locator("#o-list .loose", { has: popup.locator("button.gbtn", { hasText: /^Trip$/ }) }).first();
  await tripRow.waitFor();
  await tripRow.locator("button.gbtn").click();
  await sleep(1000);
  const oneMoved = [await groupOf(pages.f2), await groupOf(pages.h2)];
  check("a row's group button moves only that tab", oneMoved.filter((g) => g === "Trip").length === 1 && oneMoved.includes("Unsorted"), JSON.stringify(oneMoved));
  check("the move can be undone", !(await popup.$eval("#undo", (b) => b.disabled)));
  await popup.click("#undo");
  await sleep(1000);
  check("Undo puts that one tab back", [await groupOf(pages.f2), await groupOf(pages.h2)].every((g) => g === "Unsorted"));
  await popup.click("#redo");
  await sleep(1000);
  check("Redo moves it into Trip again", [await groupOf(pages.f2), await groupOf(pages.h2)].filter((g) => g === "Trip").length === 1);
  await popup.click("#undo");
  await sleep(1000);

  // 6. sort again, then a new travel tab is suggested for the open Trip group
  await popup.waitForSelector("#o-all:not([hidden])");
  await popup.click("#o-all");
  await sleep(1500);
  pages.f3 = await open(url("skyscanner", "trip-flights3.html"));
  await sleep(1000);
  const s2 = await msg({ type: "suggest", windowId });
  const add = s2.suggestions.find((s) => s.kind === "add");
  check("a new travel tab is suggested for the open Trip group", add && add.name === "Trip" && add.tabs.length === 1, JSON.stringify(s2.suggestions.map((s) => s.kind + ":" + s.name)));

  // 7. Not these
  await msg({ type: "dismissSuggestion", id: add.id, profileId: add.profileId, tabIds: add.tabs.map((t) => t.tabId) });
  const s3 = await msg({ type: "suggest", windowId });
  check("Not these removes that suggestion", !s3.suggestions.some((s) => s.kind === "add" && s.name === "Trip"));
  await sleep(3500); // groups are summarised 3 s after they change
  profiles = await msg({ type: "profiles" });
  const k8sProfile = profiles.find((p) => /kubernetes|deployment/i.test(p.name));
  check("the new group is remembered too", !!k8sProfile, profiles.map((p) => p.name).join(", "));

  // 8. a tab the user pulls out is never refiled
  const wId = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pages.w.url());
  await sw.evaluate((id) => chrome.tabs.ungroup(id), wId);
  await pages.w.goto(url("weather", "weather.html") + "?tomorrow");
  await sleep(1000);
  check("a tab pulled out of Unsorted stays out after navigating", (await groupOf(pages.w)) === null);

  // 9. Group tabs view: Unsorted tabs are ticked like loose tabs
  await popup.reload();
  await popup.fill("#q", "goa flights");
  await popup.waitForTimeout(900);
  const ticked = await popup.$$eval("#g-list .hit:not(.textonly) > .row", (rs) => rs.filter((r) => /deals this weekend/.test(r.textContent)).map((r) => r.querySelector("input").checked));
  check("tabs in Unsorted aren't treated as hand-made groups", ticked[0] === true, JSON.stringify(ticked));

  // 9a. raising the minimum match in Settings redraws the results at once
  const tickedNow = () => popup.$$eval("#g-list .hit:not(.textonly) > .row input", (cs) => cs.filter((c) => c.checked).length);
  const before = await tickedNow();
  await popup.click("#settings-btn");
  await popup.$eval("#g-threshold", (r) => { r.value = 100; r.dispatchEvent(new Event("input")); });
  await popup.click("#s-back");
  const after100 = await tickedNow();
  check("raising the minimum match unticks weaker results straight away", before > after100, before + " -> " + after100);
  await popup.$eval("#g-threshold", (r) => { r.value = 35; r.dispatchEvent(new Event("input")); r.dispatchEvent(new Event("change")); });

  // 9b. "Add this tab to" loads every open and remembered group, and adds a tab by group id
  const groups = await msg({ type: "groups", windowId });
  await popup.fill("#q", "");
  await popup.waitForSelector("#view-home:not([hidden]) #h-chips .chip");
  const chips = await popup.$$eval("#h-chips .chip", (cs) => cs.map((c) => c.textContent));
  check("home loads a chip for every open and remembered group, plus New", groups.length >= 2 && chips.length === groups.length + 1 && groups.every((g) => chips.some((c) => c.startsWith(g.name || "(unnamed group)"))), JSON.stringify(chips));
  check("open groups show their tab count", groups.filter((g) => g.open).every((g) => chips.includes(g.name + g.count)), JSON.stringify(groups));
  const target = groups.find((g) => g.open);
  await msg({ type: "group", tabIds: [wId], groupId: target.groupId, title: target.name, color: target.color, windowId });
  check("a tab can be added to an open group", (await sw.evaluate((id) => chrome.tabs.get(id).then((t) => t.groupId), wId)) === target.groupId);

  // 9c. the words a group is made with become a rule for new loose tabs
  await msg({ type: "group", tabIds: [wId], title: "Weather", color: "cyan", windowId, query: "weather|forecast" });
  await sleep(500);
  check("grouping with words saves them as a rule", ((await msg({ type: "profiles" })).find((p) => p.name === "Weather") || { rules: [] }).rules[0] === "weather|forecast");
  const rainy = await open(url("weather", "weather.html") + "?rain");
  await sleep(1200);
  const ruleSugg = (await msg({ type: "suggest", windowId })).suggestions.find((x) => x.name === "Weather");
  check("a new tab that follows the rule is suggested for that group", !!ruleSugg && ruleSugg.kind === "add" && /Matches your rule/.test(ruleSugg.reasons[0]), JSON.stringify(ruleSugg && ruleSugg.reasons));
  await rainy.close();
  const wp = (await msg({ type: "profiles" })).find((p) => p.name === "Weather");
  const RULE = '"weather today"|netflix';
  const edited = await msg({ type: "setRules", id: wp.id, rules: [RULE, " ", RULE] });
  check("edited rules are saved, trimmed and de-duplicated", edited.ok && edited.rules.length === 1 && edited.rules[0] === RULE, JSON.stringify(edited));
  const sunny = await open(url("weather", "weather.html") + "?sun");
  await sleep(1200);
  const editedSugg = (await msg({ type: "suggest", windowId })).suggestions.find((x) => x.name === "Weather");
  check("the edited rule (a phrase as an alternative) is used for suggestions", !!editedSugg && editedSugg.reasons[0] === "Matches your rule “" + RULE + "”", JSON.stringify(editedSugg && editedSugg.reasons));
  await sunny.close();

  // 9d. Forget sticks while the group stays open
  const k8sP = (await msg({ type: "profiles" })).find((p) => /kubernetes|deployment/i.test(p.name));
  const k1Id = await sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pages.k1.url());
  await msg({ type: "forgetProfile", id: k8sP.id });
  await sw.evaluate(async (id) => { const t = await chrome.tabs.get(id); await chrome.tabGroups.update(t.groupId, { collapsed: true }); await chrome.tabGroups.update(t.groupId, { collapsed: false }); }, k1Id);
  await sleep(3800);
  check("a forgotten group isn't learned back while it stays open", !(await msg({ type: "profiles" })).some((p) => p.name === k8sP.name));
  await msg({ type: "group", tabIds: [k1Id], title: k8sP.name, color: "blue", windowId });
  await sleep(3800);
  check("grouping under that name again with TabLens remembers it again", (await msg({ type: "profiles" })).some((p) => p.name === k8sP.name));

  // 10. group details: right-click a chip; rules as chips; colour; settings list
  await popup.reload();
  await popup.waitForSelector("#h-chips .chip");
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-home.png") });
  await popup.click("#h-chips .chip:has-text('Weather')", { button: "right" });
  await popup.waitForSelector("#view-group:not([hidden])");
  check("right-clicking a chip opens that group's details", (await popup.textContent("#d-label")) === "Weather");
  const ruleChips = () => popup.$$eval("#d-rules .chip.rule", (cs) => cs.map((c) => c.textContent));
  check("details show the group's rules as chips", (await ruleChips()).includes(RULE), JSON.stringify(await ruleChips()));
  await popup.fill("#d-rule", "hulu");
  await popup.press("#d-rule", "Enter");
  await popup.waitForFunction(() => [...document.querySelectorAll("#d-rules .chip.rule")].some((c) => c.textContent === "hulu"));
  check("a rule edit isn't added to the undo history", !/hulu/.test(await popup.getAttribute("#undo", "title")));
  check("a rule typed in details is saved", (await msg({ type: "profiles" })).find((p) => p.name === "Weather").rules.includes("hulu"));
  await popup.click("#d-rules .chip.rule:has-text('hulu') .chipx");
  await popup.waitForFunction(() => ![...document.querySelectorAll("#d-rules .chip.rule")].some((c) => c.textContent === "hulu"));
  check("× on a rule chip removes it", !(await msg({ type: "profiles" })).find((p) => p.name === "Weather").rules.includes("hulu"));
  check("details list the group's open tabs", (await popup.$$("#d-tabs li")).length >= 1);
  await popup.click("#d-tabs li .iconbtn");
  await sleep(600);
  const outNow = await sw.evaluate((id) => chrome.tabs.get(id).then((t) => t.groupId), wId);
  check("× takes a tab out of the group, with Undo offered", outNow === -1 && !(await popup.$eval("#undo", (b) => b.disabled)) && /Took/.test(await popup.textContent("#status")), await popup.textContent("#status"));
  await popup.click("#undo");
  await sleep(800);
  const backIn = await sw.evaluate(async (id) => { const t = await chrome.tabs.get(id); return t.groupId === -1 ? null : (await chrome.tabGroups.get(t.groupId)).title; }, wId);
  check("Undo puts it back in its group", backIn === "Weather", backIn);
  await popup.waitForSelector("#view-group:not([hidden])");
  await popup.click("#d-colors button[data-color=orange]");
  await sleep(500);
  const weatherLive = await sw.evaluate(async () => (await chrome.tabGroups.query({})).filter((g) => g.title === "Weather").map((g) => g.color));
  check("a colour dot in details recolours the group and its open copy", (await msg({ type: "profiles" })).find((p) => p.name === "Weather").color === "orange" && weatherLive.every((c) => c === "orange"), JSON.stringify(weatherLive));
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-details.png") });
  await popup.click("#d-back");
  await popup.click("#settings-btn");
  await popup.waitForSelector("#s-profiles li");
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-settings-p2.png") });
  check("settings list remembered groups", (await popup.$$("#s-profiles li")).length >= 2);
  const sRows = await popup.$$eval("#s-profiles .prow", (rs) => rs.map((r) => ({ name: r.querySelector(".label").textContent, meta: r.querySelector(".meta2").textContent, full: r.querySelector(".label").scrollWidth <= r.querySelector(".label").clientWidth })));
  check("settings rows show only the rule count, and labels aren't squeezed", sRows.find((r) => r.name === "Weather").meta === "1 rule" && sRows.find((r) => r.name === "Trip").meta === "" && sRows.every((r) => r.full), JSON.stringify(sRows));
  await popup.emulateMedia({ colorScheme: "dark" });
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-settings-dark.png") });
  await popup.emulateMedia({ colorScheme: "light" });
  await popup.click("#s-profiles .prow:has-text('Trip')");
  await popup.waitForSelector("#view-group:not([hidden])");
  check("a group in settings opens its details", (await popup.textContent("#d-label")) === "Trip");
  check("details say which sites the group was learned from", /^Learned from: .*skyscanner\.localhost/.test(await popup.textContent("#d-sites")), await popup.textContent("#d-sites"));
  await popup.click("#d-back");
  check("back from details returns to settings", await popup.isVisible("#panel-settings"));
  const tripP = (await msg({ type: "profiles" })).find((p) => p.name === "Trip");
  await msg({ type: "recolorProfile", id: tripP.id, color: "green" });
  const tripNow = (await msg({ type: "profiles" })).find((p) => p.name === "Trip");
  const liveTrip = await sw.evaluate(async () => (await chrome.tabGroups.query({})).filter((g) => g.title === "Trip").map((g) => g.color));
  check("recolouring a remembered group changes it and any open copy", tripNow.color === "green" && liveTrip.every((c) => c === "green"), JSON.stringify(liveTrip));
  // 10b. automatic filing by rule, with Undo that switches it off after 2
  const wP = (await msg({ type: "profiles" })).find((p) => p.name === "Weather");
  await msg({ type: "setAutoFile", id: wP.id, on: true });
  const idOf = (pg) => sw.evaluate(async (u) => (await chrome.tabs.query({ url: u }))[0].id, pg.url());
  const auto1 = await open(url("weather", "weather.html") + "?auto1");
  await sleep(2000);
  check("a new tab that matches a rule goes straight into a group set to file automatically", (await groupOf(auto1)) === "Weather", await groupOf(auto1));
  const sAuto = await msg({ type: "suggest", windowId });
  check("it is listed under Filed automatically", sAuto.autoFiled.some((a) => a.group === "Weather"), JSON.stringify(sAuto.autoFiled));
  await popup.reload();
  await popup.waitForSelector("#a-wrap:not([hidden]) #a-list .loose", { timeout: 5000 });
  await popup.click("#a-list .loose button.textbtn");
  await sleep(1000);
  check("its Undo moves it back to Unsorted", (await groupOf(auto1)) === "Unsorted", await groupOf(auto1));
  const auto2 = await open(url("weather", "weather.html") + "?auto2");
  await sleep(2000);
  const filed2 = await groupOf(auto2);
  const u2 = await msg({ type: "undoAutoFile", tabId: await idOf(auto2) });
  const wNow = (await msg({ type: "profiles" })).find((p) => p.name === "Weather");
  check("a second Undo switches automatic filing off", filed2 === "Weather" && u2.turnedOff && !wNow.autoFile, filed2 + " " + JSON.stringify(u2));
  const auto3 = await open(url("weather", "weather.html") + "?auto3");
  await sleep(2000);
  check("with it off, a matching tab waits in Unsorted again", (await groupOf(auto3)) === "Unsorted", await groupOf(auto3));

  // 10c. the toolbar icon menu sorts and undoes without the popup
  const sorted = await sw.evaluate((w) => menuAction("tl-sort", w), windowId);
  check("the icon menu's Sort moves suggested Unsorted tabs", !!sorted && sorted.ok && (await groupOf(auto3)) === "Weather", JSON.stringify(sorted));
  const menuUndo = await sw.evaluate(() => menuAction("tl-undo"));
  check("the icon menu's Undo reverts that sort", menuUndo.ok && (await groupOf(auto3)) === "Unsorted", JSON.stringify(menuUndo));
  for (const pg of [auto1, auto2, auto3]) await pg.close();

  // 11. undo history keeps the last 5 moves, and redo walks them forward again
  const where = () => sw.evaluate(async (id) => { const t = await chrome.tabs.get(id); return t.groupId === -1 ? null : (await chrome.tabGroups.get(t.groupId)).title; }, wId);
  for (let i = 1; i <= 6; i++) await msg({ type: "group", tabIds: [wId], title: "H" + i, color: "grey", windowId });
  const undos = [];
  for (let i = 0; i < 6; i++) undos.push((await msg({ type: "undo" })).ok);
  check("5 moves can be undone, the 6th is gone", undos.slice(0, 5).every(Boolean) && undos[5] === false, JSON.stringify(undos));
  check("after 5 undos the tab is back where it was 5 moves ago", (await where()) === "H1", await where());
  const redos = [];
  for (let i = 0; i < 6; i++) redos.push((await msg({ type: "redo" })).ok);
  check("redo steps forward through all 5, then stops", redos.slice(0, 5).every(Boolean) && redos[5] === false && (await where()) === "H6", JSON.stringify(redos) + " " + (await where()));
  await msg({ type: "undo" });
  await msg({ type: "group", tabIds: [wId], title: "H7", color: "grey", windowId });
  check("a new move clears what could be redone", (await msg({ type: "history" })).redoCount === 0);

  await msg({ type: "setSettings", patch: { inboxEnabled: false } });
  const late = await open(url("weather", "weather.html") + "?late");
  await sleep(1000);
  check("with Unsorted off, new tabs stay loose", (await groupOf(late)) === null);

  check("no errors in worker or popup", errors.length === 0, errors.join(" | "));
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await ctx.close();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
