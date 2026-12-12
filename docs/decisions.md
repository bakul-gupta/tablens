# TabLens: decision log (v0.3.2)

Every decision taken while building the first draft from `idea.md`, with the reason and the trade-off.
Format: **Decision**, then *why*, then *trade-off / revisit when*.

---

## A. Scope of the MVP

**A1. MVP = Group-by-keyword + Find across all tabs, both complete.**
*Why:* the idea makes them one product on one text index; Find is the feature used many times a day.
*Deferred:* saved rules and auto-grouping of new tabs, a synonym editor, omnibox `tg`, side panel, duplicate finder, workspaces, stale-tab archiver, a "smart" fuzzy toggle in Find, recent-search list.

**A2. Query syntax (`|`, `-`, `"phrase"`, `site:`) shipped now instead of in v1.1.**
*Why:* the parser is ~60 lines, and `flight|hotel` / `-jobs` make grouping far more useful from day one.

**A3. Undo covers only the last grouping action.**
*Changed in v0.3.1:* the last 5 moves, with Redo (see X14).
*Why:* covers the real need ("oops, wrong tabs") without building a history stack.

---

## B. Architecture

**B1. No build step: plain JavaScript as classic scripts sharing one `globalThis.TL` namespace.**
*Why:* the same `lib/*.js` files load unchanged in the service worker (`importScripts`), in pages (`chrome.scripting` file injection) and in Node tests (`vm`). So Find's live scan, cached search and tests all use one matcher. Load-unpacked works straight from the folder.
*Trade-off:* no TypeScript or ES modules. Revisit if the codebase grows past ~3k lines.

**B2. Classic (non-module) service worker.**
*Why:* ES-module workers can't use `importScripts`, and B1 relies on it.

**B3. Page extraction runs on demand via `chrome.scripting.executeScript`, not a `content_scripts` entry on every page.**
*Why:* nothing runs on pages until they finish loading, nothing is left resident in every tab, and failures (restricted pages) are caught in one place.
*Trade-off:* each extraction costs an IPC round-trip (a few ms).

**B4. Storage split.**
- IndexedDB (`tablens/pages`, key = URL): page text and precomputed term counts.
- `chrome.storage.sync`: settings (threshold, pinned/manual-group rules, Find scope, synonyms).
- `chrome.storage.session`: undo record, last Find tab order, "open on Find" flag.
- `chrome.storage.local`: last popup mode and last Find query.

*Why:* the MV3 worker can be killed at any moment. Anything needed later must live in storage, never only in worker memory. Session storage is cleared on browser restart, which is right for undo and Find state.

**B5. Up to 200 KB of visible text stored per page (idea.md said 20 KB).**
*Why:* 20 KB is ~3,000 words. Find on a long docs page or a long thread would silently miss matches in sleeping tabs.
*Trade-off:* a 100-tab index is ~5–20 MB in IndexedDB, which is fine.

**B6. Term counts for meta, headings and body are precomputed at index time; title and URL are tokenized live.**
*Why:* scoring on every keystroke then needs only IndexedDB reads plus a tiny amount of tokenizing. The title and URL always reflect the tab's current state.

**B7. When pages are indexed.**
- After `status: complete`, with a 400 ms debounce.
- After an SPA URL change while the page stays loaded, with 1.5 s delay so the new view has rendered.
- On install and browser start: all loaded tabs, staggered.
- During a Group preview: any loaded tab not yet indexed (1.5 s timeout).
- At most 4 extractions in parallel.

*Why:* covers normal pages, SPAs and tabs that were open before install, without hammering the browser during a 50-tab session restore.

**B8. Index entries for URLs no longer open are deleted after 7 days (checked at most once a day, whenever the worker wakes).**
*Why:* bounded storage, and less page text kept on disk. Matches idea.md §10.

---

## C. Grouping and scoring

**C1. BM25F with idea.md's field weights:** title 5, URL 3, meta 3, headings 2.5, body 1, with k1 = 1.2 and b = 0.75.
*Why:* IDF stops words common to every tab from dominating, and length normalization stops long pages winning by length alone.

**C2. Porter stemmer, plus fuzzy matching for one-letter typos.**
Fuzzy matching: terms of 5+ characters match words one edit away, *including a swap of two adjacent letters*. Fuzzy matches count half.
*Finding (correction to idea.md):* Porter stems `classification` → `classif` but `classify` → `classifi`, so they don't share a stem. They are one edit apart, so fuzzy matching bridges them. The swap rule was added because the most common typo (`cleanpu`) is a swap, which plain edit distance counts as 2.

**C3. Stopwords include web noise** (`www`, `com`, `http`, `html`, `php`…).
*Why:* otherwise every URL "matches" queries containing them.

**C4. Unicode-safe tokenizer:** splits on anything that isn't a letter, combining mark or digit, splits camelCase (`useEffect` → `use` + `effect`), and only stems plain ASCII words.
*Why:* Hindi, accented and other scripts must not be broken apart or mangled. A test covers Devanagari.

**C5. AND semantics are soft.** Each query term missing from a tab halves its score, instead of removing the tab.
*Why:* `react cleanup` should still show a page that only says "React". It just ranks lower and is usually below the threshold. A note ("Has 1 of 2 words") shows the gap.
A multi-word piece from camelCase (`useEffect`) gets half credit if only some of its words appear.

**C6. Scores are normalized 0–100 against the best match. Default threshold is 35; the slider value is saved.**
*Why:* a relative scale makes the slider intuitive.
*Trade-off:* a query with only weak matches still shows a "100". Revisit with an absolute floor if users find this confusing.
*Changed in v0.3.0:* the slider moved to Settings; results show a "Weaker matches" line instead (see X4).

**C7. Research-trail bonus.** A tab opened from a strong match (`openerTabId`, parent score above the threshold) gets ×1.1 and an "Opened from a match" note.

**C8. Which tabs are pre-ticked.**
- Ticked: score ≥ threshold.
- Not ticked: tabs already in a group (manual groups are protected; setting, on by default).
- Never shown: pinned tabs (setting, on by default).
- Manual ticks are kept while the slider moves, and reset when the query changes.

**C9. Grouping works in the current window only.** Tabs in other windows are skipped and reported in the status line.
*Why:* `chrome.tabs.group` would silently move tabs between windows, which is surprising and hard to undo.

**C10. If a group with the same name exists in the window, tabs are added to it** (case-insensitive) instead of creating a duplicate.

**C11. How Undo restores tabs.** It takes the tabs out of the group, puts them back at their original positions, re-adds tabs to their original groups if those still exist, then removes any tab that got pulled into a neighbouring group by the move.
The Undo link stays visible for **5 minutes** (idea.md said 10 seconds). *Changed in v0.3.1:* Undo and Redo are buttons that stay while there is history (see X14).
*Why:* the popup often closes right after grouping, so a 10-second window would usually be missed.

**C12. A small built-in synonym list** (`js`, `ts`, `py`, `ml`, `ai`, `k8s`, `db`), stored in settings with no editor yet.

**C13. The group name defaults to the query** (e.g. `flight / hotel`, 40 chars max) and stops auto-updating once the user types a name. It resets after each grouping.

---

## D. Find across all tabs

**D1. Literal matching by default, like Ctrl+F.**
- Spaces in a query match any whitespace, including line breaks.
- Whole word uses Unicode-aware boundaries, so it works beyond English.
- Regex mode tries Unicode mode first, then plain.
- Literal queries need at least 2 characters.
- Zero-length regex matches are skipped. Invalid regex shows an inline error.

**D2. Loaded tabs are scanned live, not searched from the index.**
*Why:* SPAs (Gmail, YouTube, docs sites) change without reloading, so the cache can be stale. Highlighting also needs real DOM positions.

**D3. Which text the live scan covers.**
- It walks the page's text in order and maps every match back to exact DOM positions.
- It skips `script`, `style`, `noscript`, `template`, `svg`, media, and anything not visible.
- It inserts a line break between block elements.
- Text inside inline tags is joined, so `<b>clean</b>up` is found.

*Why:* matches should be what the user can see, and must not run across two unrelated paragraphs.

**D4. Fallback order:** live scan, then cached text ("Asleep, text saved N min ago"), then title + URL only (with a note saying why). Only the main frame is searched; iframes are not, in the MVP.

**D5. Limits:** 50 matches per page (shown as "50+"), 3 snippets per tab with 60 characters of context each, 6 tabs searched in parallel, 3 s timeout per tab.
idea.md's 500-match total cap was dropped: the per-page cap already bounds the work.

**D6. Results stream to the popup over a long-lived Port** as each tab finishes, with a "searching n/N" counter. Each search has an id, so a newer keystroke makes older replies get dropped.

**D7. Result ranking:** page matches + 5× title matches + 2× URL matches, ×1.2 for the current window, ties broken by most recently used.

**D8. Highlighting uses the CSS Custom Highlight API.** The highlight CSS is injected with `chrome.scripting.insertCSS`; no `<mark>` fallback.
*Why:*
- The page's DOM is never edited, so site scripts and layouts can't break (an e2e test verifies this).
- Injected extension CSS isn't blocked by a page's Content Security Policy.
- The API has existed since Chrome 105, so `minimum_chrome_version` is 116 and no fallback is needed.

**D9. The on-page find bar lives in a shadow root**, styled with a constructable stylesheet. Page CSS can't restyle it, and pages with strict CSP don't block its styles.

**D10. Every reveal or step re-scans the page.**
*Why:* if an SPA changed the page, highlights are never stale.
*Trade-off:* a few ms of re-scan per click.

**D11. Stepping through matches.**
- ▲ ▼ move within the page.
- Going past the last (or first) match jumps to the next (or previous) tab in the popup's ranked order, which is saved in session storage.
- Tabs with no live matches are skipped, and the old tab's highlights are cleared.
- ⏭ jumps straight to the next tab.
- `Enter`/`Shift+Enter` work while the bar has focus.
- `Esc` clears anywhere on the page.

*Why:* the popup usually closes when focus moves to the page, so the bar must be able to continue the search on its own.

**D12. Revealing a sleeping tab** activates it (Chrome reloads it), waits up to 15 s for it to load, then re-scans and highlights.

**D13. "Group these tabs" from Find** uses the query as the group name and a yellow colour, current window only (see C9). **Copy links** gives Markdown lines like `- [title](url): N matches` plus the first snippet as a quote.
*Replaced in v0.3.0:* Find and Group share one list, so the one **Group N tabs** button groups the ticked tabs, in the colour picked in the dock (see X3). Copy links copies the ticked tabs, or every tab with the text if none are ticked.

---

## E. UI (redesigned in v0.1.1)

The first draft looked generic: blue-on-grey pills, emoji, a glyph logo, middle-dot separators and a dark floating bar. The redesign makes TabLens look like part of Chrome, because that is where it lives.

**E1. Chrome's own visual language.**
- Chrome's toolbar greys (`#f1f3f4` / `#202124`) frame the popup, with white content between.
- The view switcher is a strip of Chrome-shaped tabs ("Group tabs", "Find in tabs"), including the curved corners at the foot of the active tab.
- Text uses the system font, which is what Chrome itself uses. There is no web font and no monospace.
- The search box is Chrome's rounded omnibox-style field.
- Settings sits behind Chrome's ⋮ menu icon.
- Light and dark follow the system.

**E2. One signature element: the live group label.**
The group name field *is* a copy of the label Chrome draws in the tab strip, filled with the chosen colour. That colour also marks every ticked row (a left edge, like Chrome's group underline), the checkboxes and the score meters. You see the group before you make it.
The colours are Chrome's real tab-group colours, separate sets for light and dark mode, with dark text on yellow and orange as Chrome does. The last colour used is remembered.

**E3. No pills, badges or emoji. Rows explain matches in plain words.**
For example: "In title and address", "Mentioned 14 times", "In Trip" (with that group's colour dot), "Asleep, text saved 5 min ago", "Can't read this page", "Opened from a match". Notes about limits are in grey italics.

**E4. The score is a quiet number plus a thin meter.** It's grey for unticked rows and the group colour for ticked ones.
*Changed in v0.3.0:* the number only; the meter was dropped to make room for text matches under each tab.

**E5. Find uses Chrome's find vocabulary.**
- Snippet highlights use find-in-page yellow in the popup.
- On the page, matches get Chrome's exact find colours: yellow `#ffff00` for all matches, orange `#ff9632` for the current one.
- The on-page bar copies Chrome's find bar: white, hanging from the top-right with rounded bottom corners, the query, `2/9`, then chevrons, a next-tab button and close, all as SVG icons. It switches to dark with the system.

**E6. Copy rules.**
- Sentence case, plain verbs.
- Buttons say exactly what happens ("Group 3 tabs", "Copy links", "Clear saved page text").
- Status messages repeat the action's name ("Grouped 3 tabs as “Trip”." then "Undone. The 3 tabs are back where they were.").
- Errors say what happened and what to do next ("That tab was closed. Search again to refresh the list.").
- No em dashes or middle-dot separators anywhere in the UI or docs.

**E7. Shortcuts:** `Alt+Shift+G` opens the popup; `Alt+Shift+F` opens it on Find.
Opening on Find uses `chrome.action.openPopup()`. If that isn't available, a flag makes the next popup open on Find.
*Why Alt+Shift:* `Ctrl/Cmd+Shift+F` is taken on some systems. Users can remap at `chrome://extensions/shortcuts`.
*Changed in v0.3.0:* there is no Find view any more; `Alt+Shift+F` opens the popup with the last search in the box (see X1).

**E8. Favicons come from Chrome's `_favicon` API** (`favicon` permission). This avoids network requests.

**E9. Popup details.**
- 480 px wide. *Changed in v0.3.0:* 420 px (see X1).
- Reopens on the last view used, with the last Find query and options. *Changed in v0.3.0:* always opens on Home; the find options are kept (see X1).
- The status line collapses when there is nothing to say.
- The browser's blue clear-search "×" is hidden, because Esc already clears the field.
- Keyboard focus is always visible.
- Colour transitions are off when the system asks for reduced motion.

## F. Security and privacy

**F1. No network requests anywhere.** Nothing is fetched and no analytics are collected.

**F2. Permissions:** `tabs`, `tabGroups`, `scripting`, `storage`, `favicon`, `contextMenus` (v0.3.2, see X17), and host access to `<all_urls>`.
*Why `<all_urls>`:* reading page text on any site is the core feature.
*Deferred:* an "optional host permission" mode (start with title/URL only, opt in to content) to ease Web Store review.

**F3. All page-derived text is rendered with `textContent`, never `innerHTML`**, in the popup and the bar.
*Why:* a malicious page title or text can't inject HTML or script into the extension's UI.

**F4. Extraction and Find never write to the page** except the shadow-root bar. Highlights are not DOM edits.

---

## G. Quality

**G1. Unit tests** (`tests/lib.test.js`, 27 tests, plain Node, no dependencies) cover the stemmer, tokenizer (Unicode, camelCase, URLs), query parser, scorer and Find matcher.
The scorer tests cover content-only matches, exclusion, OR, `site:`, fuzzy, AND penalty, phrase, match explanations and the opener bonus. The matcher tests cover case, whole word, whitespace, regex, invalid regex, empty matches, the cap and snippets.

**G2. End-to-end test** (`tests/e2e/run.js`, 22 checks) uses Playwright with **Chrome for Testing** in headless mode, the real extension and fixture pages.
*Why Chrome for Testing:* branded Chrome no longer honours `--load-extension`.
*Result at build time:* **27/27 unit, 22/22 e2e passing**, with no console errors in the worker or popup.

---

## H. Known limitations (to address next)

1. Iframes (e.g. embedded docs, some web apps) are not searched or indexed.
2. Shadow-DOM content inside web components isn't scanned by Find.
3. PDFs opened in Chrome's viewer can't be read; only their title and URL count.
4. On a very large page with more than 50 matches, Find steps through only the first 50.
5. Grouping needs the current window. Cross-window gathering is not done.
6. The relative 0–100 score can make a weak best match look strong (C6).
7. The synonym list is not editable in the UI yet.

---

# Phase 2 (v0.2.0): Unsorted inbox and suggested groups

Built from `phase2.md`, kept as simple as possible. The rule for this phase: ship the smallest version that does the job, and leave anything that moves tabs without asking for later.

## P. What was built, and what was left out

**P1. Built:**
- Unsorted inbox.
- Remembered groups.
- Three kinds of suggestion (add to open group, bring back, new group).
- A Sort view with Sort all, Undo and Not these.
- Remembered groups in Settings with Forget.
- A count on the icon.

**P2. Left out on purpose:**

| From phase2.md | Why it waits |
|---|---|
| Auto-file (5.3) and the fast path into open groups (3.4) | Both move tabs without asking. Build them only once suggestion quality is proven. |
| "Leave these sites alone" list | Not needed to test the idea; pinned tabs already stay put |
| Skip tabs open less than 10 s | Filing happens after load anyway; short-lived tabs close on their own |
| Pausing Unsorted when the user ungroups it | The setting is one click away; less hidden state |
| "Collapsed" and custom name/colour for Unsorted in the UI | `inboxName` exists in settings for later; grey and expanded for now |
| Merging differently named groups by similarity | Same-name merging covers the common case ("Trip" again) |
| URL path hints in scoring | Site + words were enough in testing |
| Badge turning the suggestion's colour | A plain count is clearer |
| "How sure" 3-step slider | Thresholds are fixed constants in `lib/suggest.js` until real-use data says otherwise |

## Q. Unsorted inbox

**Q1. Off by default.** It's turned on from the Sort view ("Turn on Unsorted") or in Settings.
*Why:* it changes how Chrome behaves, so the user must choose it.

**Q2. Filed once, after the first real page load.**
- A new tab is marked "pending" when created (`tabs.onCreated`).
- It is filed when its first `http(s)` or `file` page finishes loading, and the mark is then removed.

*Why:* a blank New Tab never jumps while you type. A tab is only ever considered once, so a tab the user later drags out is never refiled, with no extra tracking needed. That replaces the "remember manual moves" bookkeeping in `phase2.md`.

**Q3. Not filed:**
- pinned tabs
- incognito tabs
- non-normal windows (popups, apps)
- tabs Chrome already put in a group (links opened from a grouped tab)
- tabs created in the first 20 s after Chrome starts, which is session restore

**Q4. One grey "Unsorted" group per window, moved to the right end of the strip** each time a tab is filed. It's found by name, so renaming it by hand makes TabLens create a fresh one.

**Q5. Filing runs through a one-at-a-time queue.** Otherwise two tabs finishing loading together could each create an Unsorted group.

**Q6. Icon badge = tabs waiting in Unsorted, across windows** (grey). Shown only while Unsorted is on.

## R. Remembered groups (profiles)

**R1. Any group with a name and 2 or more web tabs is summarised 3 s after it changes.**
- The summary covers name, colour, up to 15 sites and the 40 most distinctive words.
- It is built with TF-IDF over all open tabs, reusing the v1 page index and field weights.
- It's stored in `chrome.storage.local`.

*Why groups made by hand count too:* most groups are made in Chrome's own UI.
*Why untitled groups don't count:* they can't be brought back by name.
Unsorted itself is never remembered.

**R2. Groups with the same name (ignoring case) share one profile.**
- Repeated snapshots of the same live group refine that visit.
- A new live group with an old name counts as a new visit, blended with what was known before (running average).

*Known quirk:* Undo followed by Bring back again counts as another visit, so "Used 3 times" can overcount.

**R3. Forgetting:** profiles unseen for 180 days are dropped, with at most 100 kept. Settings has Forget per group and Forget all. Profiles never include page text or full URLs.
*Changed in v0.3.1:* Forget now sticks while the group stays open (see X10).

**R4. Profile updates also run through a one-at-a-time queue**, so a snapshot and an accept/dismiss never overwrite each other.

## S. Suggestions

**S1. Which tabs are considered:** tabs in Unsorted plus ungrouped tabs in the current window (not pinned, web pages only).
*Why ungrouped too:* suggestions still work for people who leave Unsorted off.

**S2. Score of a tab against a remembered group:**
`(0.65 × word similarity + 0.35 × same-site score) × recency × feedback`.
- Recency fades from 1.0 to 0.6 over 90 days.
- Feedback is `(1 + accepted) / (1 + accepted + dismissed)`, never below 0.5.
- A tab is suggested only if it scores at least **0.40** and beats the runner-up by **0.08**; otherwise it stays where it is.

*Why:* a wrong guess costs more trust than a missed one.

**S3. Which kind of suggestion:**
- **Add** if a group with that name is open in the window (1 tab is enough).
- **Bring back** if not (needs 2 or more tabs).
- **New group** for leftover tabs where at least 2 are similar (cosine ≥ 0.30, single-link).

Shown in that order, most certain first.

**S4. Naming a new group:** the 2 most important words shared by all its tabs, shown as written in their titles (not as stems), else the shared site, else "New group". The name is editable before Create (*changed in v0.3.0:* no longer, see X2). The colour is the first Chrome group colour not already used in the window.

**S5. Reasons are plain sentences:** "Same sites as before: …" and "Shared words: …". Words are mapped back from stems to the form used in tab titles.

**S6. Suggestions are computed when the popup opens.** Nothing runs in the background except filing and snapshots.
*Why:* no wasted work, and no surprise prompts.

**S7. Accepting:**
- Add uses the open group's id.
- Bring back and Create use the name (an existing same-named group is reused).
- Accepted suggestions raise the profile's `accepted` count.
- Sort all accepts every suggestion with the current ticks.
- One Undo reverts the whole batch.

**S8. Undo can now rebuild a group that vanished.** Chrome deletes a group when its last tab leaves, which happens to Unsorted after Sort all. Undo records each tab's previous group name and colour and recreates that group if needed. This also fixes the same gap for v1 grouping.

**S9. Not these:**
- For a remembered group: those tabs won't be suggested for it again this session, and its `dismissed` count rises, which lowers its future scores.
- For a new group: that exact set of tabs isn't suggested again this session.

**S10. The words a group was made with become its rules (v0.2.2).** Grouping from the Group view saves the search (e.g. `flight|hotel -jobs`) on that remembered group, newest first, at most 10.
- Rules can be edited in Settings: one box per remembered group, one rule per line, saved when the box loses focus (trimmed, blanks and duplicates dropped). This also lets a group made by hand in Chrome get rules.
- A loose tab follows a rule when every part of it matches (same syntax as Group: `|`, `-`, quotes, `site:`), with at least one hit in the title, address, description or headings, or 3+ mentions in the page text. One word in a page footer isn't enough.
- A rule beats similarity: the tab goes to that group even if another group scores higher. The suggestion says "Matches your rule “…”".
- A rule match can bring a group back with just 1 tab (S3 needs 2 for a guess), because the user wrote the rule.
- Not these still works per tab. Forget removes the group and its rules. Rules aren't saved when "Remember my groups" is off.
- *Left out:* saving rules from Find's "Group these tabs" (a find query is not a topic).

**S11. A quoted phrase can be an alternative (v0.2.2):** `"amazon prime"|netflix|youtube` means any one of them. Before, a phrase was always its own AND part, so a rule like `amazon prime|netflix` meant "amazon" AND one of the rest, and a Netflix tab never matched. A space still means AND everywhere.

## T. UI

**T1. Sort is the first view**, with the loose-tab count in its tab. The popup opens on Sort when there are suggestions, otherwise on the last view used.
*Replaced in v0.3.0:* Sort, Group tabs and Find in tabs became one Home view and one results list (see X1, X2).

**T2. Each suggestion shows:**
- the group's label in its Chrome colour (the same live-label idea as v0.1.1)
- a one-line explanation ("from 3 weeks ago. 3 tabs look like it.")
- tick boxes per tab
- the reasons
- Not these / Add N / Bring back / Create

New groups get an editable label that grows with its text.
*Replaced in v0.3.0:* one row per loose tab with a one-click group button (see X2).

**T3. Empty states say what to do next:**
- "Every tab is in a group."
- "Nothing to suggest yet. Give a group a name and 2 or more tabs…"
- A "Turn on Unsorted" button whenever it's off.

**T4. In Group tabs, tabs sitting in Unsorted are treated like loose tabs.** They're pre-ticked, not protected as a hand-made group.

**T5. Add this tab to a group (v0.2.1).** A row at the top of Group tabs: a dropdown and an **Add** button.
- The dropdown loads every group open in this window (Unsorted excluded), then every remembered group that isn't open. Same-name matching decides "open", like R and S.
- Adding to an open group uses its id, so untitled groups work too. Adding to a remembered one goes through the same path as Bring back: a new group with the remembered name and colour.
- It reuses the `group` message (now taking an optional `groupId`) and its Undo. No new storage.
- Groups in other windows aren't listed: no cross-window moves (C9).
*Changed in v0.3.0:* the dropdown became a row of chips on Home, one click each (see X2).

**T6. Recolour a remembered group (v0.2.1).** Each row in Settings → Remembered groups has a colour dropdown (Chrome's 9 group colours).
*Changed in v0.3.0:* colour dots in the group's details page replace the dropdown (see X5).
- It sets the profile's colour, so Bring back and Add this tab use it.
- It also recolours every open group with the same name. Otherwise that group's next snapshot would write the old colour back.

## U. Quality

**U1. New pure module `lib/suggest.js`** has no `chrome.*` calls, so all scoring, profile and clustering logic is unit-tested in Node (`tests/suggest.test.js`, 9 tests).

**U2. New end-to-end test `tests/e2e/phase2.js`** has 30 checks (3 added in v0.2.1 for the add-to-group list and recolouring, 5 in v0.2.2 for rules). v0.3.0 to v0.3.2 bring it to 61 (see Y1).
- Fixture "sites" run on `*.localhost` subdomains, so each has its own host.
- It covers: filing after load, blank tabs left alone, Unsorted at the end, remembering a group, the badge count, Bring back with the right colour, a new Kubernetes group, the weather tab left alone, Sort all, Undo back into a rebuilt Unsorted, Add to an open group, Not these, pulled-out tabs staying out, and turning Unsorted off.

**U3. Results at build time:**
- Unit tests: 29/29 for v1 and 11/11 for Phase 2.
- End-to-end: 22/22 for v1 and 22/22 for Phase 2.
- No console errors.

## V. Next, when Phase 2 has been used for a while

1. Look at the accept and dismiss counts in remembered groups, then tune the 0.40 / 0.08 / 0.30 thresholds.
2. Add the "leave these sites alone" list if mail, calendar or music tabs keep landing in Unsorted.
3. Only then consider auto-filing, opt-in per group, as planned in `phase2.md` 5.3.

# Phase 3 (v0.3.0): one-box popup and group details

Plan and what's built: [phase3.md](phase3.md). Designs A1 and B3 from `docs/design/mockups.html` (kept locally, not committed) were picked.

## W. Scope

**W1. Built: Home (A1), one results list, group details (B3), a slimmer Settings.** Everything v0.2.2 could do is still reachable, in 3 clicks or fewer.
*Why:* the three tabs hid the two most common jobs (filing the current tab, sorting Unsorted) behind a choice of view.

**W2. Left out:** group cards (B1) and the side panel (C1, C2). *Revisit* the side panel if jumping between text matches closing the popup becomes the main complaint.

## X. UI

**X1. One box, no view tabs.** Empty, the popup shows Home; typing shows results; clearing the box goes back to Home. It always opens on Home (`Alt+Shift+F` restores the last search). 420 px wide, down from 480, because nothing needs the width any more.
*Why:* fewer decisions before the first click.

**X2. Home lists every loose tab, one row each.** A tab with a suggestion gets a button with the group's colour and name: one click moves just that tab (Add, Bring back). A "New: name" suggestion moves its whole cluster, since one tab alone isn't a group. **×** dismisses the suggestion for that tab. A tab with no suggestion gets a **Pick group** menu with every open and remembered group. **Sort all** accepts every suggestion. "Add this tab to" is a row of chips (open groups with their tab count, remembered ones dashed), one click each, plus **New**, which focuses the box.
*Trade-off:* renaming a new group before creating it is gone. Rename it in Chrome's tab strip; TabLens remembers the new name. Per-tab tick boxes inside a suggestion are gone too: each tab has its own button instead.

**X3. Group and Find share one list.** Each keystroke runs both. Ranked tabs come first (tick boxes, score, where it matched); the exact text matches show under the tab they belong to, and click through to the page as before. Tabs that only have the text (another window, or a regex) come last, under "Other tabs with the text", without a tick box. **Enter** groups the ticked tabs, or jumps to the first text match if none are ticked.
*Why:* the two boxes usually got the same words. *Trade-off:* every keystroke does both searches.
*Changed in v0.3.1:* the text scan waits longer and skips 1-letter queries (see X11).

**X4. "Weaker matches" line instead of the slider.** Tabs under the minimum match sit below a dashed line, unticked, with **Tick all**. The slider itself moved to Settings.

**X5. Group details page (B3).** Opened by right-clicking a chip on Home, or clicking a group in Settings. It has the label, tab count, Chrome's 9 colours as dots, rules as chips (× removes one, the box after them adds one on Enter), the group's open tabs (click to switch, × takes it out of the group), "N more tabs match · Add" when TabLens has a suggestion for this group, and Forget group.
- Only remembered groups have details, since rules and colour belong to the remembered group. An open group that isn't remembered (no name, or 1 tab) still has a chip.
- *Why right-click:* a chip's click already does the most common thing. *Revisit* if people don't find it; Settings is the visible path.
- *Changed in v0.3.0:* it also says which sites the group was learned from (see X8).

**X6. One status line and one Undo, at the bottom, for every view.** Settings is the gear next to it.
*Changed in v0.3.1:* Undo only shows next to the message of an action it can undo (see X9). *Replaced in v0.3.1* by X14.

**X8. Settings rows show only the name, the rule count and a › arrow; the sites moved to the details page.**
- Each row in "Your groups" was a label plus "2 rules · used 2 min ago · site, site, site". The label shrank when the line was long (a cut-off "telegram"), and the grey text started at a different place on every row.
- Now the label never shrinks (cut with "…" past 180 px), the rule count sits right-aligned in one column (hidden when 0), and a › says the row opens the group.
- "Used … ago" is dropped: it only drives the 180-day clean-up (R3) and nothing can be done with it here. The 3 top sites move to the details page as "Learned from: …", next to the rules they help explain. They are now sorted by how many of the group's tabs used each site.
- *Why:* the row is a way into the group, not a report.

**X9. Undo shows only with the action it undoes (v0.3.1).** Any other message (rules saved, forgot a group, a dismissed suggestion, an error) hides it.
- *Why:* "Rules saved. Undo" offered to undo a rule edit, but Undo only ever reverts the last tab move. Rule edits, Forget and dismissals have no undo.
*Replaced in v0.3.1:* Undo and Redo are now separate buttons whose tooltip names the move they change, so they no longer hang off the message (see X14).

**X10. Forget remembers the name, so an open group isn't learned straight back (v0.3.1).**
- Before, forgetting an open group and then touching it (adding a tab, collapsing it) re-created it within 3 s, without its rules.
- Now the name goes on a `forgotten` list (local storage, at most 200) that the snapshot skips. Grouping under that name again with TabLens takes it off the list and snapshots the group straight away, since Chrome sends no event when nothing moved.
- Groups made by hand in Chrome under a forgotten name are not learned until then. *Revisit* if people expect hand-made groups to come back on their own.

**X11. The text scan waits for a pause (300 ms) and needs 2 or more characters (v0.3.1).** Ranking tabs reads saved text and stays at 130 ms.
- *Why:* since the box runs both searches, every keystroke ran a script in every open tab, even when you only wanted to group. A 1-letter query matches nearly every page.

**X12. Lighter refreshes (v0.3.1).** Suggestions reuse the page data already read for comparing tabs when checking rules (it was read twice). A colour change reloads only the group chips, not the suggestions; the Unsorted rows just repaint their dots.
- Unused fields were dropped: `tabCount` from search, `lastSeenAt` on suggestions, `timesSeen` and `lastSeenAt` in the group list.

**X13. Taking a tab out of a group in details can be undone (v0.3.1).** It goes through the worker (`ungroup`), which records where the tab was, like every other move. Settings changes that decide ticks (minimum match, "Don't tick tabs already in a group") redraw the results at once.

**X14. Undo history of 5 moves, and Redo (v0.3.1).**
- Every move (grouping, Add this tab, a suggestion, Sort all, taking a tab out) is pushed onto an undo list in `storage.session`, at most 5. Undoing records where the tabs are just before, so Redo can put them back; redoing does the same in reverse. A new move empties the redo list.
- Two icon buttons sit next to the status line, greyed out when there is nothing to do. Their tooltip names the move ("Undo “Trip” (3 steps kept)"). `Cmd/Ctrl+Z` undoes and `Shift+Cmd/Ctrl+Z` or `Ctrl+Y` redoes, unless you are typing in a field that has text.
- Steps run one at a time through a queue, so fast clicks never undo the same move twice.
- History lasts until Chrome closes (session storage), with no 5-minute limit; the tooltip says what each button would change. A step whose tabs were all closed is dropped with a message.
- *Why 5:* enough to walk back a burst of sorting; each entry is a few tab positions.

**X7. `groups` returns each group's tab count and remembered-group id; `suggest` returns the list of loose tabs.** Both are needed for Home; no new storage.

**X15. New icon: a lens inside a browser tab (v0.3.1).** White on a blue rounded square. The four PNGs were rendered from an SVG that isn't kept in `src/`, since Chrome only loads the PNGs; it is in commit 799008d.
- *Why:* the old magnifier looked like any search tool. The tab outline says what TabLens searches and groups. It is the logo picked for the launch video (option A of three).
- At 16 px the lens is bigger (radius 22, not 18) and the strokes heavier (13, not 11), and at 32 px they are 19 and 12, so the ring stays open. 48 and 128 px use the drawing as is.
- *Trade-off:* the small sizes don't match the SVG exactly. *Revisit* if the 16 px icon still reads as a blob on 1× screens.

**X16. Automatic filing by rule, switched on per group (v0.3.2).** Group details has "Move new tabs that match a rule here automatically, while the group is open".
- A new tab that matches one of that group's rules (the same strict test as rule suggestions, S10) goes straight into it once its page loads, instead of into Unsorted. It works with Unsorted off too.
- Only while the group is open in that window: TabLens never creates a group silently (phase2.md 5.3).
- Each automatic move goes into the undo history and is listed on Home under "Filed automatically" for 10 minutes with its own **Undo**. That Undo puts the tab back in Unsorted, stops that group being suggested for it, and counts against the rule: 2 of them switch automatic filing off for the group.
- The switch is greyed out until the group has a rule. Off by default.
- *Changed from phase2.md 5.3:* the user turns it on in details instead of being offered it after 3 accepts, and it uses rules, not similarity scores, because rules are what the user can read and edit.

**X17. Right-click menu on the TabLens icon (v0.3.2):** "Sort Unsorted tabs (N waiting)", "Undo “…”" and "Redo “…”", greyed out when there is nothing to do.
- Sort runs every suggestion, exactly like Sort all; Undo and Redo use the same history as the popup. Titles update as the badge and history change.
- Needs the `contextMenus` permission, which shows no install warning. *Why:* when the badge says tabs are waiting and the suggestions are trusted, opening the popup is an extra step.

## Y. Quality

**Y1. Tests at build time:** unit 29/29 and 11/11 (unchanged, no pure logic changed). End-to-end 22/22 for v1 (rewritten for the one box) and 61/61 for Phase 2 and 3: 31 new checks cover chips with counts, right-click to details, adding and removing a rule chip, recolouring from details, the group's tabs, Settings to details and back, Settings rows showing only the rule count with labels not squeezed, "Learned from" on the details page, a row's button moving only its tab (and Undo), taking a tab out in details (and Undo), no Undo after a rule edit, Forget sticking while the group is open, the minimum match redrawing results, and the undo history (5 steps, the 6th gone, Redo through all 5, a new move clearing Redo, Redo from the button), automatic filing (filed, listed, Undo back to Unsorted, off after 2 undos, waits in Unsorted when off) and the icon menu (Sort, Undo). No console errors.

