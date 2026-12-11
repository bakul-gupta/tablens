// End-to-end smoke test: loads the unpacked extension in Chrome for Testing,
// opens fixture tabs, drives the popup (opened as a tab) and checks results.
const { chromium } = require(process.env.PLAYWRIGHT_PATH || "playwright");
const path = require("path");
const http = require("http");
const fs = require("fs");
const os = require("os");

const EXT = path.resolve(__dirname, "..", "..", "src");
const SITE = path.join(__dirname, "site");
const results = [];
const check = (name, ok, extra) => { results.push([name, ok]); console.log((ok ? "  PASS " : "  FAIL ") + name + (extra ? ": " + extra : "")); };

(async () => {
  const server = http.createServer((req, res) => {
    const f = path.join(SITE, req.url.split("?")[0]);
    if (!fs.existsSync(f)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    fs.createReadStream(f).pipe(res);
  }).listen(8765);
  const base = "http://localhost:8765/";

  const ctx = await chromium.launchPersistentContext("/tmp/tablens-profile-" + Date.now(), {
    executablePath: process.env.CHROME_PATH || undefined, // Chrome for Testing or Chromium (branded Chrome ignores --load-extension)
    headless: true,
    args: ["--headless=new", `--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`, "--no-sandbox"],
    viewport: { width: 1200, height: 800 }, deviceScaleFactor: 2,
  });
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 10000 });
  const extId = sw.url().split("/")[2];
  console.log("extension id", extId);
  const errors = [];
  sw.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });

  const pages = {};
  for (const n of ["react", "so", "medium", "flights", "jobs", "spa"]) {
    pages[n] = await ctx.newPage();
    await pages[n].goto(base + n + ".html");
  }
  // make "medium" look like it was opened from the react tab
  await new Promise((r) => setTimeout(r, 2500)); // let indexing run

  let indexed = await sw.evaluate(() => self.TL.store.count());
  for (let t = 0; t < 20 && indexed < 6; t++) { // slow machines need longer than 2.5 s
    await new Promise((r) => setTimeout(r, 400));
    indexed = await sw.evaluate(() => self.TL.store.count());
  }
  check("pages indexed in IndexedDB", indexed >= 6, indexed + " pages");

  const popup = await ctx.newPage();
  popup.on("pageerror", (e) => errors.push("popup: " + e.message));
  await popup.goto(`chrome-extension://${extId}/popup/popup.html`);
  await popup.waitForSelector("#q");

  // ---- Group preview
  await popup.fill("#q", "cleanup");
  await popup.waitForFunction(() => document.querySelectorAll("#g-list .hit:not(.textonly) > .row").length >= 3, null, { timeout: 5000 });
  const rows = await popup.$$eval("#g-list .hit:not(.textonly) > .row", (rs) => rs.map((r) => ({ t: r.querySelector(".title").textContent, why: r.querySelector(".why").textContent, checked: r.querySelector("input").checked })));
  console.log("   ", JSON.stringify(rows));
  check("content-only tab (Medium) found for 'cleanup'", rows.some((r) => r.t.includes("Memory leaks")));
  check("flights/jobs not matched", !rows.some((r) => /flights|jobs/i.test(r.t)));
  check("match explanation shown", rows.some((r) => /Mentioned/.test(r.why)));

  await popup.fill("#q", "react -jobs");
  await popup.waitForTimeout(800);
  const rows2 = await popup.$$eval("#g-list .hit:not(.textonly) .title", (rs) => rs.map((r) => r.textContent));
  check("exclude -jobs works", rows2.length > 0 && !rows2.some((t) => /jobs/i.test(t)), rows2.join(" | "));

  await popup.fill("#q", "kubernetes");
  await popup.waitForTimeout(800);
  const rows3 = await popup.$$eval("#g-list .hit:not(.textonly) .title", (rs) => rs.map((r) => r.textContent));
  check("SPA content indexed after render", rows3.includes("Notes app"), rows3.join(" | "));

  // ---- Group + undo
  await popup.fill("#q", "flight|hotel");
  await popup.waitForTimeout(800);
  await popup.fill("#g-name", "Trip");
  await popup.click("#g-go");
  await popup.waitForTimeout(500);
  const grp = await sw.evaluate(async () => {
    const gs = await chrome.tabGroups.query({});
    const out = [];
    for (const g of gs) out.push({ title: g.title, tabs: (await chrome.tabs.query({ groupId: g.id })).map((t) => t.title) });
    return out;
  });
  check("group 'Trip' created with flights tab", grp.some((g) => g.title === "Trip" && g.tabs.some((t) => /flights/i.test(t))), JSON.stringify(grp));
  check("status message shown", /Trip/.test(await popup.textContent("#status")));
  await popup.click("#undo");
  await popup.waitForTimeout(500);
  const grpAfter = await sw.evaluate(async () => (await chrome.tabGroups.query({})).length);
  check("undo removes the group", grpAfter === 0, "groups: " + grpAfter);

  // ---- Find
  // ---- Find (same box: text matches sit under each tab)
  const hits = () => popup.$$eval("#g-list .hit", (rs) => rs.map((r) => ({ t: r.querySelector(".title").textContent, n: parseInt((r.querySelector(".why .count") || {}).textContent, 10) || 0, snips: r.querySelectorAll(".snip").length })).filter((r) => r.n));
  await popup.fill("#q", "");
  await popup.fill("#q", "cleanup");
  await popup.waitForFunction(() => /text match/.test(document.querySelector("#r-summary").textContent) && !/searching/.test(document.querySelector("#r-summary").textContent), null, { timeout: 6000 });
  const summary = await popup.textContent("#r-summary");
  const fr = await hits();
  console.log("   ", summary, JSON.stringify(fr));
  const react = fr.find((r) => r.t.startsWith("Using the Effect"));
  check("Find counts visible matches only (react page: 2, hidden/script skipped)", react && react.n === 2, react && react.n);
  check("Find spans inline tags (<b>clean</b>up)", react && react.n === 2);
  check("Find lists 3 tabs", fr.length === 3, fr.length + "");

  await popup.click("#f-case");
  await popup.waitForTimeout(900);
  check("toggle case-sensitive still finds lowercase", (await hits()).length === 3);
  await popup.click("#f-case");

  await popup.click("#f-regex");
  await popup.fill("#q", "(unclosed");
  await popup.waitForTimeout(600);
  check("invalid regex shows error", /isn't valid/.test(await popup.textContent("#status")));
  await popup.click("#f-regex");
  await popup.fill("#q", "cleanup");
  await popup.waitForTimeout(1200);

  // reveal: click the 2nd snippet of the react tab
  const snips = await popup.$$("#g-list .hit:has-text('Using the Effect') .snip");
  await snips[1].click();
  await pages.react.waitForSelector("[data-tablens=find-bar]", { state: "attached", timeout: 5000 });
  await pages.react.waitForTimeout(300);
  const state = await pages.react.evaluate(() => ({
    hl: CSS.highlights.has("tablens-all") && CSS.highlights.get("tablens-all").size,
    active: CSS.highlights.has("tablens-active"),
    scrollY: window.scrollY,
    bar: document.querySelector("[data-tablens=find-bar]").shadowRoot.querySelector(".n").textContent,
    domIntact: document.querySelector("b").textContent === "clean",
  }));
  console.log("   ", JSON.stringify(state));
  check("reveal highlights all matches", state.hl === 2);
  check("reveal scrolls to 2nd match", state.scrollY > 1000, "scrollY " + state.scrollY);
  check("find bar shows 2/2", state.bar === "2/2");
  check("page DOM not modified by highlighting", state.domIntact);
  await pages.react.screenshot({ path: path.join(os.tmpdir(), "tablens-reveal.png") });

  // step to next tab via the bar's next button (dir +1 at last match -> next tab)
  await pages.react.evaluate(() => [...document.querySelector("[data-tablens=find-bar]").shadowRoot.querySelectorAll("button")][1].click());
  await new Promise((r) => setTimeout(r, 1500));
  const barsNow = {};
  for (const n of ["react", "so", "medium"]) barsNow[n] = await pages[n].evaluate(() => !!document.querySelector("[data-tablens=find-bar]"));
  check("▼ at last match moves to another tab and clears the old one", !barsNow.react && (barsNow.so || barsNow.medium), JSON.stringify(barsNow));

  // Esc clears
  const target = barsNow.so ? pages.so : pages.medium;
  await target.keyboard.press("Escape");
  await target.waitForTimeout(200);
  check("Esc clears highlights and bar", await target.evaluate(() => !document.querySelector("[data-tablens=find-bar]") && !CSS.highlights.has("tablens-all")));

  // cached search for a discarded tab
  const soId = await sw.evaluate(async () => (await chrome.tabs.query({ title: "How to clean up*" }))[0].id);
  await popup.bringToFront();
  await sw.evaluate(async (id) => { const all = await chrome.tabs.query({}); const other = all.find((t) => t.id !== id); await chrome.tabs.update(other.id, { active: true }); await chrome.tabs.discard(id); }, soId);
  await popup.fill("#q", "listener");
  await popup.waitForTimeout(1500);
  const cached = await popup.$$eval("#g-list .hit", (rs) => rs.map((r) => r.textContent));
  check("discarded tab searched from saved text", cached.some((t) => /Asleep, text saved/.test(t) && /Stack Overflow/.test(t)), cached.join(" || ").slice(0, 200));

  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-popup-find.png") });
  await popup.fill("#q", "react");
  await popup.waitForTimeout(900);
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-popup-group.png") });

  await popup.click("#settings-btn");
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-popup-settings.png") });
  await popup.click("#s-back");
  await popup.emulateMedia({ colorScheme: "dark" });
  await popup.fill("#q", "cleanup");
  await popup.waitForTimeout(1200);
  await popup.screenshot({ path: path.join(os.tmpdir(), "tablens-popup-find-dark.png") });
  check("no errors in worker/popup", errors.length === 0, errors.join(" | "));
  const failed = results.filter((r) => !r[1]).length;
  console.log(`\n${results.length - failed}/${results.length} passed`);
  await ctx.close();
  server.close();
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
