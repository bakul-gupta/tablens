# TabLens (v0.2.1)

Group Chrome tabs by what they're **about**, and **find any text across all open tabs**.
Static and on-device: no AI agent, no server, no API key, no network requests.

## Install (2 minutes)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `src` folder in this repo.
4. Pin TabLens from the puzzle-piece menu.
5. Reload tabs that were already open, or just keep browsing. TabLens reads a page after it finishes loading. Tabs that were open before installing are read the first time you search.

## Use it

### Sort loose tabs (Phase 2)

- Turn on **Unsorted** (in the Sort view, or in Settings with the ⋮ button). Every new tab that isn't in a group then goes into one grey "Unsorted" group at the right end of the tab strip, once its page has loaded. The TabLens icon shows how many tabs are waiting.
- TabLens remembers each group you make that has a name and 2 or more tabs, whether you made it with TabLens or by hand in Chrome.
- The **Sort** view suggests where loose tabs go:
  - **Add** them to a group that's open now.
  - **Bring back** a group you made before, with the same name and colour.
  - **Create** a new group for tabs that are clearly about the same thing.

  Each suggestion says why ("Same sites as before", "Shared words", "Matches your rule").
- **Rules:** the words you type to make a group in **Group tabs** are remembered as rules for that group. A new loose tab that matches a rule (e.g. `flight|hotel -jobs`) is suggested for that group first. It must match in its title, address, description or headings, or at least 3 times in the page text.
- **Edit rules** in Settings: each remembered group has a box with one rule per line, saved when you click away. Use `|` between choices and quotes around words that belong together, e.g. `"amazon prime"|netflix|youtube|jiohotstar`. A space means AND, so `amazon prime|netflix` would need "amazon" **and** one of the others. **Forget** removes the group and its rules.
- Untick any tab to leave it out, rename a new group before creating it, press **Not these** to stop a suggestion, or **Sort all** to do everything at once. **Undo** reverts the last sort.
- A tab you drag out of a group yourself is never put back. Tabs restored when Chrome starts are left alone.
- Settings lists remembered groups, with a colour picker and **Forget** for each. Changing the colour also recolours the group if it's open now, and it comes back in that colour next time.

### Group tabs by keyword (`Alt+Shift+G`)

- Type a topic. Every tab that mentions it in the **title, address, description, headings or page text** appears with a 0 to 100 score and a short note on where it matched ("In title and address", "Mentioned 14 times", "Opened from a match").
- Drag **Minimum match** to choose which tabs are ticked. Click any row to tick or untick it.
- The coloured label at the bottom is a live preview of the group Chrome will draw in your tab strip. Rename it, pick one of Chrome's group colours, then press **Group N tabs** (or Enter). **Undo** puts everything back.

| Query | Meaning |
|---|---|
| `react hooks` | both words (tabs missing one rank lower) |
| `flight\|hotel\|airbnb` | any of these |
| `python -jobs` | exclude tabs mentioning "jobs" |
| `"machine learning"` | exact phrase |
| `"amazon prime"\|netflix` | the phrase or the word |
| `site:github.com auth` | only that site |

**Add this tab to a group.** The row at the top of Group tabs lists every group open in this window and every remembered group. Pick one and press **Add** to put the tab you're on into it. Picking a remembered group that isn't open brings it back with the same name and colour. **Undo** reverts it. The row is hidden for pinned tabs and when there are no groups yet.

Matching handles word forms (`classify` ≈ `classified`), one-letter typos (`cleanpu` → `cleanup`) and a few built-in abbreviations (`js`, `ts`, `py`, `ml`, `ai`, `k8s`, `db`).

### Find across all tabs (`Alt+Shift+F`)

- Type a word or phrase to search the text of every open tab. Results are grouped by tab, with match counts and highlighted snippets.
- **Click a snippet** to switch to that tab, scroll to that match and highlight it.
- On the page, a find bar styled like Chrome's own shows `2/9` with previous, next, next-tab and close buttons. Press `Enter` or `Shift+Enter` while the bar has focus, or `Esc` to clear.
- Options: **Aa** match case, **ab** whole word, **.\*** regular expression, and All windows or This window.
- **Group N tabs** turns the results into a tab group. **Copy links** copies them as Markdown, with a snippet from each.
- Sleeping tabs are searched from text saved earlier (marked "Asleep, text saved 5 min ago"). Pages Chrome won't let extensions read (`chrome://`, Web Store) are searched by title and URL only.

Shortcuts can be changed at `chrome://extensions/shortcuts`.

## Project layout

```
src/                      the extension: load this folder unpacked
  manifest.json           MV3 manifest
  background.js           service worker: indexing, scoring, grouping/undo, Find coordinator, reveal
  content/extract.js      reads title, meta, headings, visible text (injected on demand)
  content/find.js         live page scan, CSS highlights, on-page find bar
  lib/tokenize.js         words, camelCase split, stopwords, URL terms
  lib/stem.js             Porter stemmer
  lib/query.js            query parser (AND, |, -, "phrase", site:)
  lib/bm25f.js            field-weighted BM25 scorer + fuzzy + opener bonus
  lib/match.js            Find matcher (literal / whole word / regex) + snippets
  lib/store.js            IndexedDB page index
  lib/suggest.js          Phase 2: remembered groups and suggestions (pure functions)
  popup/                  popup UI (Group tabs, Find in tabs, Settings)
tests/lib.test.js         unit tests (node)
tests/suggest.test.js     Phase 2 unit tests (node)
tests/e2e/run.js          end-to-end test in real Chrome (Playwright)
tests/e2e/phase2.js       Phase 2 end-to-end test
docs/                     usage guide, idea, design decisions
```

## Tests

```bash
npm test                                   # 36 unit tests, run from the repo root, no dependencies

npm i -D playwright && npx playwright install chromium
CHROME_PATH=<path to Chrome for Testing or Chromium> npm run test:e2e   # 44 checks
```

The end-to-end test loads the extension, opens fixture pages, then checks grouping, exclusion, SPA indexing, grouping + undo, Find counts, reveal + highlight + scroll, stepping across tabs, Esc and cached search on a sleeping tab. Branded Google Chrome ignores `--load-extension`, so use Chrome for Testing or Chromium.

## Privacy

- Page text is stored only in this browser's IndexedDB. Entries for closed tabs are deleted after 7 days. **Settings (the ⋮ button), then Clear saved page text** wipes it.
- No network requests. The `<all_urls>` permission is needed only to read page text for matching.

See [decisions.md](decisions.md) for every design decision.

Remembered groups store only group names, colours, site names and about 40 key words each, in this browser.
