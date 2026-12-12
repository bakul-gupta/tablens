# TabLens (v0.3.2)

Group Chrome tabs by what they're **about**, and **find any text across all open tabs**.
Static and on-device: no AI agent, no server, no API key, no network requests.

## Install (2 minutes)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and choose the `src` folder in this repo.
4. Pin TabLens from the puzzle-piece menu.
5. Reload tabs that were already open, or just keep browsing. TabLens reads a page after it finishes loading. Tabs that were open before installing are read the first time you search.

## Use it

Open TabLens with the toolbar icon or `Alt+Shift+G`. It opens on **Home**: one search box, the groups you can add this tab to, and your Unsorted tabs. Everything is at most 3 clicks away.

### Home

- **Add this tab to:** one chip per group open in this window (with its tab count) and per remembered group that isn't open (dashed). Click a chip to put the tab you're on into it. A dashed one brings the group back with the same name and colour. **+ New** puts the cursor in the search box, to make a group from a topic. Hidden for pinned tabs.
- **Unsorted · N:** every tab that isn't in a group, one row each, with why TabLens thinks it belongs somewhere ("Same sites as before", "Shared words", "Matches your rule").
  - Click the group button to move that tab there. A **New: name** button makes a new group from all the tabs that are about the same thing.
  - **×** stops that suggestion. A tab with no suggestion gets a **Pick group** menu.
  - **Sort all** does every suggestion at once.
- **Undo** and **Redo** at the bottom step back and forward through your last 5 moves (grouping, adding a tab, suggestions, Sort all, taking a tab out). Hover to see which move each would change. `Cmd/Ctrl+Z` undoes and `Shift+Cmd/Ctrl+Z` redoes. The ⚙ button opens Settings.
- **Filed automatically:** tabs a group took by itself in the last 10 minutes (see Group details). **Undo** puts one back in Unsorted; two undos switch automatic filing off for that group.
- **Right-click the TabLens icon** to sort Unsorted tabs, or undo and redo, without opening the popup.

### Unsorted and remembered groups

- Turn on **Unsorted** (on Home, or in Settings). Every new tab that isn't in a group then goes into one grey "Unsorted" group at the right end of the tab strip, once its page has loaded. The TabLens icon shows how many tabs are waiting.
- TabLens remembers each group you make that has a name and 2 or more tabs, whether you made it with TabLens or by hand in Chrome. Suggestions come from these.
- A tab you drag out of a group yourself is never put back. Tabs restored when Chrome starts are left alone.

### Search: group by topic and find text, in one box (`Alt+Shift+G`, then type)

- Type a topic. Every tab in this window that mentions it in the **title, address, description, headings or page text** appears with a 0 to 100 score and a note on where it matched ("In title and address", "Mentioned 14 times", "Opened from a match").
- Under each tab, the **exact text** it contains (from 2 characters on), with highlighted snippets and a count. **Click a snippet** to switch to that tab, scroll to that match and highlight it. Tabs that only contain the text (for example in another window) come last, under "Other tabs with the text".
- Strong matches are ticked. Weaker ones sit under a **Weaker matches** line; **Tick all** ticks them. Click any row to tick or untick it.
- The coloured label at the bottom is a live preview of the group Chrome will draw. Rename it, pick a colour, then press **Group N tabs** (or Enter). If nothing is ticked, Enter jumps to the first text match instead. **Undo** puts everything back.
- The copy button copies the ticked tabs (or all tabs with the text) as Markdown links, with a snippet from each.
- The words you group with are remembered as a **rule** for that group: a new loose tab that matches it (e.g. `flight|hotel -jobs`) is suggested for that group first. It must match in its title, address, description or headings, or at least 3 times in the page text.

| Query | Meaning |
|---|---|
| `react hooks` | both words (tabs missing one rank lower) |
| `flight\|hotel\|airbnb` | any of these |
| `python -jobs` | exclude tabs mentioning "jobs" |
| `"machine learning"` | exact phrase |
| `"amazon prime"\|netflix` | the phrase or the word |
| `site:github.com auth` | only that site |

The **Aa** (match case), **ab** (whole word) and **.\*** (regular expression) buttons in the box, and **All windows / This window**, change only the exact-text part.

Matching handles word forms (`classify` ≈ `classified`), one-letter typos (`cleanpu` → `cleanup`) and a few built-in abbreviations (`js`, `ts`, `py`, `ml`, `ai`, `k8s`, `db`).

### Group details

Right-click a group chip on Home, or click a group in Settings:

- Click a colour dot to recolour the group, open or not. It comes back in that colour next time.
- **Learned from** lists the sites most of the group's tabs were on. Tabs from these sites are suggested for the group.
- **Rules** are chips. **×** removes one; type in the box after them and press Enter to add one. Use `|` between choices and quotes around words that belong together, e.g. `"amazon prime"|netflix|youtube|jiohotstar`. A space means AND, so `amazon prime|netflix` would need "amazon" **and** one of the others.
- **Tabs in this group:** click one to switch to it, **×** takes it out of the group (**Undo** puts it back).
- **N more tabs match · Add** appears when TabLens suggests loose tabs for this group.
- **Move new tabs that match a rule here automatically** (needs a rule): new tabs that match go straight into the group while it's open, instead of waiting in Unsorted. TabLens never creates a group by itself.
- **Forget group** removes what TabLens remembers (name, colour, sites, words, rules). The group itself stays open, and TabLens won't learn it again until you group tabs under that name with TabLens.

### On the page

- After you click a snippet, a find bar styled like Chrome's own shows `2/9` with previous, next, next-tab and close buttons. Press `Enter` or `Shift+Enter` while the bar has focus, or `Esc` to clear.
- Sleeping tabs are searched from text saved earlier (marked "Asleep, text saved 5 min ago"). Pages Chrome won't let extensions read (`chrome://`, Web Store) are searched by title and URL only.

### Settings (⚙)

The Unsorted and suggestion switches, pinned tabs, "Don't tick tabs that are already in a group", the **Minimum match** for ticking a tab, your remembered groups (name, number of rules, click to open its details), **Forget all**, and **Clear saved page text**. `Alt+Shift+F` opens TabLens with your last search.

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
  popup/                  popup UI (Home, search results, group details, Settings)
tests/lib.test.js         unit tests (node)
tests/suggest.test.js     Phase 2 unit tests (node)
tests/e2e/run.js          end-to-end test in real Chrome (Playwright)
tests/e2e/phase2.js       Phase 2 end-to-end test
docs/                     usage guide, idea, design decisions
```

## Tests

```bash
npm test                                   # 40 unit tests, run from the repo root, no dependencies

npm i -D playwright && npx playwright install chromium
CHROME_PATH=<path to Chrome for Testing or Chromium> npm run test:e2e   # 83 checks
```

The end-to-end test loads the extension, opens fixture pages, then checks grouping, exclusion, SPA indexing, grouping + undo, Find counts, reveal + highlight + scroll, stepping across tabs, Esc, cached search on a sleeping tab, sorting Unsorted from Home, and the group details page. Branded Google Chrome ignores `--load-extension`, so use Chrome for Testing or Chromium.

## Privacy

- Page text is stored only in this browser's IndexedDB. Entries for closed tabs are deleted after 7 days. **Settings (the ⋮ button), then Clear saved page text** wipes it.
- No network requests. The `<all_urls>` permission is needed only to read page text for matching.

See [decisions.md](decisions.md) for every design decision.

Remembered groups store only group names, colours, site names and about 40 key words each, in this browser.
